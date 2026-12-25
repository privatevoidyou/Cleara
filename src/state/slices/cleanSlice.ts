import { api } from '../../api';
import {
  filterAgentItemsByDrive,
  LOCKED_CATS,
  pruneEmptyItemsFromScan,
  recalcScanTotals,
  syncAgentProposalsInScan,
} from '../../lib/aiSession';
import { getVisibleQuickItems } from '../../lib/cleanHub';
import { isEnglish, tx } from '../../lib/i18n';
import { locDeepItemName, locItemNameForConfirm } from '../../lib/localizeData';
import { extractWhitelistTargets, isPathCoveredByWhitelist } from '../../lib/risk';
import { normalizeTheme } from '../../lib/skins';
import {
  fmtBytes,
  fmtSize,
  type CleanItemStat,
  type DeepCleanItem,
  type JobItem,
  type NavSection,
  type ScanItem,
} from '../../types';
import {
  CAT_FOLLOW_DELAY_MS,
  CLEAN_LIST_CATS,
  collectCheckedItems,
  deepItemMetrics,
  itemRequiresConfirm,
  normalizeNavCat,
  pendingItemsToJobItems,
  QUICK_CLEAN_CATS,
  recalcDeepTotals,
  ROW_EXIT_MS,
  rt,
  type State,
  type StoreGet,
  type StoreSet,
} from '../storeShared';

export type CleanSliceActions = Pick<
  State,
  | 'openDeepConfirm'
  | 'openUnifiedConfirm'
  | 'setSheet'
  | 'cancelPlan'
  | 'openConfirm'
  | 'replanAfterCloseApps'
  | 'removeItemFromPendingPlan'
  | 'switchPlanDeleteMode'
  | 'replanPendingAsRecycle'
  | 'handleCleanProgress'
  | 'cancelClean'
  | 'startClean'
  | 'loadJournal'
  | 'loadCleanStats'
  | 'clearJournal'
  | 'whitelistItem'
>;

export function createCleanSlice(set: StoreSet, get: StoreGet): CleanSliceActions {
  const pruneEmptyIdsFromStore = (emptyIds: readonly string[]): number => {
    if (!emptyIds || emptyIds.length === 0) return 0;
    const emptySet = new Set(emptyIds);
    const st = get();
    const scanRes = pruneEmptyItemsFromScan(st.scan, st.checked, emptyIds);
    let nextDeep = st.deepScan;
    const nextDeepChecked = { ...st.deepChecked };
    const nextDeepUnlocked = { ...st.deepUnlocked };
    let deepRemoved = 0;
    if (nextDeep) {
      const kept = nextDeep.items.filter((it) => {
        if (emptySet.has(it.id)) {
          deepRemoved += 1;
          delete nextDeepChecked[it.id];
          delete nextDeepUnlocked[it.id];
          return false;
        }
        return true;
      });
      if (deepRemoved > 0) {
        nextDeep = recalcDeepTotals({ ...nextDeep, items: kept });
      }
    }
    const totalRemoved = scanRes.removedCount + deepRemoved;
    if (totalRemoved > 0) {
      const remainingAgentItems =
        scanRes.scan?.categories.find((c) => c.id === 'agent')?.items ?? [];
      const remainingAgent = remainingAgentItems.length;
      const nextAgentDriveFilter =
        st.agentDriveFilter !== 'ALL' &&
        filterAgentItemsByDrive(remainingAgentItems, st.agentDriveFilter).length === 0
          ? 'ALL'
          : st.agentDriveFilter;
      set({
        scan: scanRes.scan,
        deepScan: nextDeep,
        checked: scanRes.checked,
        deepChecked: nextDeepChecked,
        deepUnlocked: nextDeepUnlocked,
        unreadProposals: Math.min(st.unreadProposals, remainingAgent),
        agentDriveFilter: nextAgentDriveFilter,
      });
    }
    return totalRemoved;
  };

  return {
  async openDeepConfirm(modeOverride) {
    if (get().planning || get().cleaning || get().deepScanning) return;
    const ds = get().deepScan;
    if (!ds) return;
    const ageDays = get().deepAgeDays;
    const checkedMap = get().deepChecked;
    const unlockedMap = get().deepUnlocked;
    const selectedDeep = ds.items.filter((it) => {
      if (!checkedMap[it.id]) return false;
      if (it.readOnly && !unlockedMap[it.id]) return false;
      const m = deepItemMetrics(it, ageDays);
      return m.files > 0 && m.bytes > 0;
    });
    if (selectedDeep.length === 0) {
      get().toast_(
        tx(
          '当前所选条目在所选时间范围内没有可清理文件',
          'No cleanable files match the selected time filter',
        ),
      );
      return;
    }
    const jobItems: JobItem[] = selectedDeep.map((it) => {
      const supportsAge = it.kind === 'chat_media' || it.kind === 'ai_data';
      return {
        id: it.id,
        name: it.name,
        cat: supportsAge ? 'deep_media' : 'deep',
        path: it.path,
        minAgeDays: supportsAge ? ageDays : 0,
        allowLocked: !!(it.readOnly && unlockedMap[it.id]),
      };
    });
    const pendingAsScan: ScanItem[] = selectedDeep.map((it) => {
      const m = deepItemMetrics(it, ageDays);
      const supportsAge = it.kind === 'chat_media' || it.kind === 'ai_data';
      return {
        id: it.id,
        cat:
          it.kind === 'chat_media'
            ? 'deep_media'
            : it.kind === 'chat_db'
              ? 'deep_chat_db'
              : it.kind === 'ai_data'
                ? 'deep_ai_data'
                : it.kind === 'model_cache'
                  ? 'deep_model_cache'
                  : it.kind === 'mobile_backup'
                    ? 'deep_mobile_backup'
                    : it.readOnly
                      ? 'deep_locked'
                      : 'deep',
        name:
          supportsAge && ageDays > 0
            ? tx(`${it.name}（${ageDays} 天前）`, `${locDeepItemName(it, true)} (>${ageDays}d)`)
            : it.name,
        tot: m.sizeText,
        mb: m.mb,
        files: m.files,
        risk: it.risk,
        path: it.path,
        acc: it.acc,
        lock: '—',
        why: it.why,
        defaultOn: it.kind === 'cache' && it.risk === 'safe',
        pending: false,
      };
    });
    const mode = modeOverride ?? get().settings?.deleteMode ?? get().deepDeleteMode;
    const mySeq = ++rt.planSeq;
    set({
      sheet: false,
      cleanSource: 'deep',
      pendingQueuedItems: pendingAsScan,
      planning: true,
      planProgress: {
        doneItems: 0,
        totalItems: jobItems.length,
        itemName: jobItems[0]?.name ?? tx('准备核对', 'Preparing'),
        files: 0,
        bytes: 0,
      },
      plan: null,
      error: null,
    });
    try {
      const plan = await api.planCleanup(jobItems, mode);
      if (mySeq !== rt.planSeq) return;
      const emptyIds = plan.emptyItemIds ?? [];
      if (emptyIds.length > 0) {
        pruneEmptyIdsFromStore(emptyIds);
      }
      const emptySet = new Set(emptyIds);
      const activePending =
        emptyIds.length > 0
          ? pendingAsScan.filter((it) => !emptySet.has(it.id))
          : pendingAsScan;
      if (plan.files === 0 || !plan.planId) {
        set({ planning: false, planProgress: null, plan: null, pendingQueuedItems: null });
        const reason =
          plan.blocked.length > 0
            ? plan.blocked[0][1]
            : emptyIds.length > 0
              ? tx(
                  `所选的 ${emptyIds.length} 项此前已清理完毕，已自动从列表移除`,
                  `Removed ${emptyIds.length} already-cleaned item(s) from the list`,
                )
              : tx('所选项目当前已无需清理', 'Nothing left to clean for the selected items');
        get().toast_(reason);
        return;
      }
      // 深度清理始终弹出确认核对窗，让用户看清文件数、空间与回收站/彻底删除模式后再执行
      set({
        plan,
        pendingQueuedItems: activePending,
        planning: false,
        planProgress: null,
        sheet: true,
      });
    } catch (e) {
      if (mySeq !== rt.planSeq) return;
      set({ planning: false, planProgress: null, plan: null, pendingQueuedItems: null });
      const msg = String(e);
      if (!msg.includes('已取消')) {
        get().toast_(tx(`核对失败：${msg}`, `Verification failed: ${msg}`));
      }
    }
  },

  setSheet(v) {
    if (!v) rt.planSeq++;
    set({
      sheet: v,
      planning: v ? get().planning : false,
      planProgress: v ? get().planProgress : null,
      plan: v ? get().plan : null,
      pendingQueuedItems: v ? get().pendingQueuedItems : null,
    });
  },

  cancelPlan() {
    if (!get().planning) return;
    rt.planSeq++;
    void api.cancelPlan();
    set({
      planning: false,
      planProgress: null,
      plan: null,
      pendingQueuedItems: null,
    });
    get().toast_(tx('已取消本次核对', 'Verification cancelled'));
  },

  async openUnifiedConfirm(modeOverride) {
    if (get().planning || get().cleaning || get().scanning) return;
    const scan = get().scan;
    const ds = get().deepScan;
    const checkedMap = get().checked;
    const deepCheckedMap = get().deepChecked;
    const unlockedMap = get().deepUnlocked;
    const ageDays = get().deepAgeDays;

    const selectedQuick = getVisibleQuickItems(scan, ds).filter((it) => !!checkedMap[it.id]);
    const selectedDeep = (ds?.items ?? []).filter((it) => {
      if (!deepCheckedMap[it.id]) return false;
      if (it.readOnly && !unlockedMap[it.id]) return false;
      const m = deepItemMetrics(it, ageDays);
      return m.files > 0 && m.bytes > 0;
    });

    if (selectedQuick.length === 0 && selectedDeep.length === 0) {
      get().toast_(tx('请先勾选至少一项要清理的内容', 'Select at least one item to clean'));
      return;
    }

    const jobItems: JobItem[] = [
      ...selectedQuick.map((i) => ({
        id: i.id,
        name: i.name,
        cat: i.cat,
        path: i.path,
      })),
      ...selectedDeep.map((it) => {
        const supportsAge = it.kind === 'chat_media' || it.kind === 'ai_data';
        return {
          id: it.id,
          name: it.name,
          cat: supportsAge ? 'deep_media' : 'deep',
          path: it.path,
          minAgeDays: supportsAge ? ageDays : 0,
          allowLocked: !!(it.readOnly && unlockedMap[it.id]),
        };
      }),
    ];

    const pendingDeepAsScan: ScanItem[] = selectedDeep.map((it) => {
      const m = deepItemMetrics(it, ageDays);
      const supportsAge = it.kind === 'chat_media' || it.kind === 'ai_data';
      return {
        id: it.id,
        cat:
          it.kind === 'chat_media'
            ? 'deep_media'
            : it.kind === 'chat_db'
              ? 'deep_chat_db'
              : it.kind === 'ai_data'
                ? 'deep_ai_data'
                : it.kind === 'model_cache'
                  ? 'deep_model_cache'
                  : it.kind === 'mobile_backup'
                    ? 'deep_mobile_backup'
                    : it.readOnly
                      ? 'deep_locked'
                      : 'deep',
        name:
          supportsAge && ageDays > 0
            ? tx(`${it.name}（${ageDays} 天前）`, `${locDeepItemName(it, true)} (>${ageDays}d)`)
            : it.name,
        tot: m.sizeText,
        mb: m.mb,
        files: m.files,
        risk: it.risk,
        path: it.path,
        acc: it.acc,
        lock: '—',
        why: it.why,
        defaultOn: it.kind === 'cache' && it.risk === 'safe',
        pending: false,
      };
    });

    const pendingCombined = [...selectedQuick, ...pendingDeepAsScan];
    const mode = modeOverride ?? get().settings?.deleteMode ?? get().deepDeleteMode;
    const mySeq = ++rt.planSeq;
    set({
      sheet: false,
      cleanSource: 'unified',
      pendingQueuedItems: pendingCombined,
      planning: true,
      planProgress: {
        doneItems: 0,
        totalItems: jobItems.length,
        itemName: jobItems[0]?.name ?? tx('准备核对', 'Preparing'),
        files: 0,
        bytes: 0,
      },
      plan: null,
      error: null,
    });
    try {
      const plan = await api.planCleanup(jobItems, mode);
      if (mySeq !== rt.planSeq) return;
      const emptyIds = plan.emptyItemIds ?? [];
      if (emptyIds.length > 0) {
        pruneEmptyIdsFromStore(emptyIds);
      }
      const emptySet = new Set(emptyIds);
      const activePending =
        emptyIds.length > 0
          ? pendingCombined.filter((it) => !emptySet.has(it.id))
          : pendingCombined;
      if (plan.files === 0 || !plan.planId) {
        set({ planning: false, planProgress: null, plan: null, pendingQueuedItems: null });
        const reason =
          plan.blocked.length > 0
            ? plan.blocked[0][1]
            : emptyIds.length > 0
              ? tx(
                  `所选的 ${emptyIds.length} 项此前已清理完毕，已自动从列表移除`,
                  `Removed ${emptyIds.length} already-cleaned item(s) from the list`,
                )
              : tx('所选项目当前已无需清理', 'Nothing left to clean for the selected items');
        get().toast_(reason);
        return;
      }
      set({
        plan,
        pendingQueuedItems: activePending,
        planning: false,
        planProgress: null,
        sheet: true,
      });
    } catch (e) {
      if (mySeq !== rt.planSeq) return;
      set({ planning: false, planProgress: null, plan: null, pendingQueuedItems: null });
      const msg = String(e);
      if (!msg.includes('已取消')) {
        get().toast_(tx(`核对失败：${msg}`, `Verification failed: ${msg}`));
      }
    }
  },

  async openConfirm(modeOverride) {
    if (get().cat !== 'agent') {
      return get().openUnifiedConfirm(modeOverride);
    }
    if (get().planning || get().cleaning || get().scanning) return;
    const scope: 'quick' | 'agent' = 'agent';
    const selected = collectCheckedItems(get(), scope, get().agentDriveFilter);
    if (selected.length === 0) return;
    const items: JobItem[] = selected.map((i) => ({
      id: i.id,
      name: i.name,
      cat: i.cat,
      path: i.path,
    }));
    const hasRiskySelected = selected.some(itemRequiresConfirm);
    const mySeq = ++rt.planSeq;
    set({
      sheet: false,
      cleanSource: scope,
      pendingQueuedItems: selected,
      planning: true,
      planProgress: {
        doneItems: 0,
        totalItems: items.length,
        itemName: items[0]?.name ?? tx('准备核对', 'Preparing'),
        files: 0,
        bytes: 0,
      },
      plan: null,
      error: null,
    });
    try {
      const plan = await api.planCleanup(items, modeOverride ?? null);
      if (mySeq !== rt.planSeq) return;
      const emptyIds = plan.emptyItemIds ?? [];
      if (emptyIds.length > 0) {
        pruneEmptyIdsFromStore(emptyIds);
      }
      const emptySet = new Set(emptyIds);
      const activePending =
        emptyIds.length > 0
          ? selected.filter((it) => !emptySet.has(it.id))
          : selected;
      if (plan.files === 0 || !plan.planId) {
        set({ planning: false, planProgress: null, plan: null, pendingQueuedItems: null });
        const reason =
          plan.blocked.length > 0
            ? plan.blocked[0][1]
            : emptyIds.length > 0
              ? tx(
                  `所选的 ${emptyIds.length} 项此前已清理完毕，已自动从列表移除`,
                  `Removed ${emptyIds.length} already-cleaned item(s) from the list`,
                )
              : tx('所选项目当前已无需清理', 'Nothing left to clean for the selected items');
        get().toast_(reason);
        return;
      }
      const mustConfirm =
        hasRiskySelected ||
        plan.requiresAck ||
        plan.bigCount > 0 ||
        (plan.chatDbCount ?? 0) > 0 ||
        (plan.aiDataCount ?? 0) > 0 ||
        (plan.modelCacheCount ?? 0) > 0 ||
        (plan.mobileBackupCount ?? 0) > 0 ||
        (plan.lockedUnlockCount ?? 0) > 0;
      if (mustConfirm) {
        set({
          plan,
          pendingQueuedItems: activePending,
          planning: false,
          planProgress: null,
          sheet: true,
        });
      } else {
        set({
          plan,
          pendingQueuedItems: activePending,
          planning: false,
          planProgress: null,
          sheet: false,
        });
        void get().startClean(false);
      }
    } catch (e) {
      if (mySeq !== rt.planSeq) return;
      set({ planning: false, planProgress: null, plan: null, pendingQueuedItems: null });
      const msg = String(e);
      if (!msg.includes('已取消')) {
        get().toast_(tx(`核对失败：${msg}`, `Verification failed: ${msg}`));
      }
    }
  },

  async replanAfterCloseApps() {
    const st = get();
    if (!st.sheet || !st.plan || !st.pendingQueuedItems || st.planning || st.cleaning) return;
    const mode = st.plan.deleteMode;
    const items = pendingItemsToJobItems(st.pendingQueuedItems, st.deepAgeDays, st.deepUnlocked);
    const mySeq = ++rt.planSeq;
    set({ planning: true, error: null });
    try {
      const freshPlan = await api.planCleanup(items, mode);
      if (mySeq !== rt.planSeq) return;
      const emptyIds = freshPlan.emptyItemIds ?? [];
      if (emptyIds.length > 0) {
        pruneEmptyIdsFromStore(emptyIds);
      }
      const emptySet = new Set(emptyIds);
      const nextPending =
        emptyIds.length > 0
          ? st.pendingQueuedItems.filter((it) => !emptySet.has(it.id))
          : st.pendingQueuedItems;
      if (freshPlan.files === 0 || !freshPlan.planId) {
        set({
          planning: false,
          sheet: false,
          plan: null,
          pendingQueuedItems: null,
        });
        get().toast_(
          tx(
            '占用程序关闭后，当前所选项目已无需清理',
            'Nothing left to clean after closing the running apps',
          ),
        );
        return;
      }
      set({ plan: freshPlan, pendingQueuedItems: nextPending, planning: false });
    } catch (e) {
      if (mySeq !== rt.planSeq) return;
      set({ planning: false });
      get().toast_(tx(`重新核对失败：${String(e)}`, `Re-verification failed: ${String(e)}`));
    }
  },

  async removeItemFromPendingPlan(itemId) {
    const st = get();
    if (!st.sheet || !st.plan || !st.pendingQueuedItems || st.planning || st.cleaning) return;
    const removed = st.pendingQueuedItems.find((it) => it.id === itemId);
    if (!removed) return;
    const nextPending = st.pendingQueuedItems.filter((it) => it.id !== itemId);
    const nextChecked = { ...st.checked };
    const nextDeepChecked = { ...st.deepChecked };
    const nextDeepUnlocked = { ...st.deepUnlocked };
    delete nextChecked[itemId];
    delete nextDeepChecked[itemId];
    delete nextDeepUnlocked[itemId];

    if (nextPending.length === 0) {
      rt.planSeq++;
      set({
        sheet: false,
        planning: false,
        planProgress: null,
        plan: null,
        pendingQueuedItems: null,
        checked: nextChecked,
        deepChecked: nextDeepChecked,
        deepUnlocked: nextDeepUnlocked,
      });
      const dispRemoved = locItemNameForConfirm(removed, isEnglish());
      get().toast_(tx(`已从本次清单移出「${removed.name}」`, `Removed "${dispRemoved}" from this batch`));
      return;
    }

    const mode = st.plan.deleteMode;
    const items = pendingItemsToJobItems(nextPending, st.deepAgeDays, nextDeepUnlocked);
    const mySeq = ++rt.planSeq;
    set({
      pendingQueuedItems: nextPending,
      checked: nextChecked,
      deepChecked: nextDeepChecked,
      deepUnlocked: nextDeepUnlocked,
      planning: true,
      error: null,
    });
    try {
      const freshPlan = await api.planCleanup(items, mode);
      if (mySeq !== rt.planSeq) return;
      if (freshPlan.files === 0 || !freshPlan.planId) {
        set({
          planning: false,
          sheet: false,
          plan: null,
          pendingQueuedItems: null,
        });
        get().toast_(tx('剩余条目当前已无需清理', 'No cleanable files left in remaining items'));
        return;
      }
      set({ plan: freshPlan, planning: false });
      const dispRemoved = locItemNameForConfirm(removed, isEnglish());
      get().toast_(tx(`已从本次清单移出「${removed.name}」`, `Removed "${dispRemoved}" from this batch`));
    } catch (e) {
      if (mySeq !== rt.planSeq) return;
      set({ planning: false });
      get().toast_(tx(`重新核对失败：${String(e)}`, `Re-verification failed: ${String(e)}`));
    }
  },

  async switchPlanDeleteMode(mode) {
    const cur = get().plan;
    if (!cur || !cur.planId || get().planning || get().cleaning) return;
    if (cur.deleteMode === mode) return;
    const mySeq = ++rt.planSeq;
    set({ planning: true, error: null });
    try {
      const updated = await api.setPlanDeleteMode(cur.planId, mode);
      if (mySeq !== rt.planSeq || !get().sheet) {
        if (mySeq === rt.planSeq) set({ planning: false });
        return;
      }
      set({ plan: updated, planning: false });
      get().toast_(
        mode === 'recycle'
          ? tx(
              '已切为「移入回收站」（仅本次生效，删后可随时还原）',
              'Switched to Recycle Bin for this batch (recoverable)',
            )
          : tx(
              '已切为「彻底删除」（仅本次生效，立即释放磁盘空间）',
              'Switched to Permanent Delete for this batch',
            ),
      );
    } catch (e) {
      if (mySeq === rt.planSeq) set({ planning: false });
      get().toast_(tx(`切换清理方式失败：${String(e)}`, `Failed to switch delete mode: ${String(e)}`));
    }
  },

  async replanPendingAsRecycle() {
    await get().switchPlanDeleteMode('recycle');
  },

  handleCleanProgress(p) {
    const st = get();
    if (!st.cleaning) return;
    const mergedDone = Array.from(new Set([...st.cleanDoneIds, ...(p.completedIds ?? [])]));
    const doneSet = new Set(mergedDone);
    const nextStats = { ...st.cleanItemStats };
    if (p.itemId) {
      nextStats[p.itemId] = {
        freedBytes: p.itemFreedBytes ?? 0,
        doneFiles: p.itemDoneFiles ?? 0,
        totalFiles: p.itemTotalFiles ?? 0,
      };
    }
    const nextActive = p.itemId && !doneSet.has(p.itemId) ? p.itemId : null;
    set({
      cleanProgress: p,
      cleanDoneIds: mergedDone,
      cleanActiveId: nextActive,
      cleanItemStats: nextStats,
    });

    if (!rt.userPickedCatDuringClean && nextActive && st.scan) {
      const rawCat = st.scan.categories.find((c) =>
        c.items.some((it) => it.id === nextActive),
      )?.id as NavSection | undefined;
      const targetCat = rawCat ? normalizeNavCat(rawCat) : undefined;
      if (targetCat && targetCat !== st.cat && CLEAN_LIST_CATS.has(targetCat)) {
        const queuedSet = new Set(st.cleanQueuedIds);
        const curItems =
          st.cat === 'sys'
            ? st.scan.categories
                .filter((c) => QUICK_CLEAN_CATS.has(c.id))
                .flatMap((c) => c.items)
            : st.scan.categories.find((c) => c.id === st.cat)?.items ?? [];
        const curRemaining = curItems.some((it) => queuedSet.has(it.id) && !doneSet.has(it.id));
        if (!curRemaining) {
          const myClean = rt.cleanSeq;
          window.clearTimeout(rt.catFollowTimer);
          rt.catFollowTimer = window.setTimeout(() => {
            const latest = get();
            if (myClean === rt.cleanSeq && latest.cleaning && !rt.userPickedCatDuringClean) {
              set({ cat: targetCat });
            }
          }, CAT_FOLLOW_DELAY_MS);
        }
      }
    }
  },

  cancelClean() {
    if (!get().cleaning || get().cleanCancelling) return;
    set({ cleanCancelling: true });
    void api.cancelClean();
    get().toast_(tx('正在停止清理，当前文件处理完毕后即刻中止…', 'Stopping clean after the current file finishes…'));
  },

  async startClean(acknowledged) {
    const plan = get().plan;
    if (!plan || !plan.planId || rt.cleaningLock || get().cleaning) return;
    rt.cleaningLock = true;
    const myClean = ++rt.cleanSeq;
    window.clearTimeout(rt.catFollowTimer);
    rt.userPickedCatDuringClean = false;
    // 若第 2 阶段全盘深挖仍在后台扫盘，立即作废该次清理前快照，避免清完后被旧扫描结果覆写
    const cancelInflightDeep = get().deepScanning;
    if (cancelInflightDeep) {
      rt.deepScanSeq++;
    }

    const cFreeBeforeGb = get().disks.find((d) => d.drive.toUpperCase() === 'C:')?.freeGb;
    const queued = get().pendingQueuedItems ?? [];
    const queuedIds = queued.map((i) => i.id);
    const source = get().cleanSource;
    const isDeep = source === 'deep';
    const cleanQuick = source === 'quick' || source === 'agent' || source === 'unified';
    const cleanDeep = source === 'deep' || source === 'unified';
    const firstCat: NavSection =
      source === 'agent' ? 'agent' : 'sys';

    set({
      ...(cancelInflightDeep ? { deepScanning: false } : {}),
      sheet: false,
      open: {},
      cleaning: true,
      cleanCancelling: false,
      lastClean: null,
      cat: firstCat,
      cleanQueuedIds: queuedIds,
      cleanActiveId: queuedIds[0] ?? null,
      cleanDoneIds: [],
      cleanItemStats: {},
      cleanProgress: {
        phase: 'cleaning',
        itemId: queuedIds[0] ?? '',
        itemName: queued[0]
          ? locItemNameForConfirm(queued[0], isEnglish())
          : tx('准备清理', 'Preparing…'),
        itemDoneFiles: 0,
        itemTotalFiles: queued[0]?.files ?? 0,
        itemFreedBytes: 0,
        completedIds: [],
        doneFiles: 0,
        totalFiles: plan.files,
        freedBytes: 0,
        skippedFiles: 0,
        currentFile: '',
      },
    });

    const resetInline = () => {
      window.clearTimeout(rt.catFollowTimer);
      set({
        cleaning: false,
        cleanCancelling: false,
        plan: null,
        pendingQueuedItems: null,
        cleanProgress: null,
        cleanQueuedIds: [],
        cleanActiveId: null,
        cleanDoneIds: [],
        cleanItemStats: {},
      });
    };

    try {
      const result = await api.runCleanup(plan.planId, acknowledged);
      if (result.error) {
        resetInline();
        get().toast_(result.error);
        return;
      }

      const failedCount = result.failed.length;
      const recycleLimitCount = result.skippedRecycleLimit ?? 0;
      const wasCancelled = Boolean(result.cancelled);
      const skippedCount =
        result.skippedInUse +
        result.skippedNoPermission +
        result.skippedChanged +
        recycleLimitCount;
      const entryMap = new Map(result.entries.map((e) => [e.itemId, e]));
      const queuedMetaMap = new Map(queued.map((q) => [q.id, q]));
      const partialRemainMap = new Map<
        string,
        { remMb: number; remFiles: number; freedBytes: number; freedFiles: number }
      >();
      const completedQueuedIds: string[] = [];

      for (const id of queuedIds) {
        if (id === 'sys_recycle' && !entryMap.has('sys_recycle')) {
          // 移入回收站模式下与其他条目同批勾选时，回收站已被安全跳过，保持原状不移除
          continue;
        }
        const e = entryMap.get(id);
        const q = queuedMetaMap.get(id);
        if (!e) {
          // 中途取消时尚未开始处理的条目必须保留在列表中
          if (!wasCancelled) {
            completedQueuedIds.push(id);
          }
          continue;
        }
        const skippedForEntry = e.skipped ?? 0;
        const freedMb = e.bytes / 1_048_576;
        const baseMb = q?.mb ?? freedMb;
        const baseFiles = q?.files ?? e.files + skippedForEntry + e.failed;
        const remMb = Math.max(0, baseMb - freedMb);
        const remFiles = Math.max(0, baseFiles - e.files);
        if (
          e.failed > 0 ||
          (wasCancelled && remFiles > 0) ||
          (skippedForEntry > 0 && remMb >= 1.0 && remFiles > 0)
        ) {
          partialRemainMap.set(id, {
            remMb,
            remFiles: Math.max(1, remFiles),
            freedBytes: e.bytes,
            freedFiles: e.files,
          });
        } else {
          completedQueuedIds.push(id);
        }
      }

      set({
        cleanActiveId: null,
        cleanDoneIds: completedQueuedIds,
        cleanProgress: {
          phase: 'done',
          itemId: '',
          itemName: wasCancelled
            ? tx('已停止清理', 'Cleaning stopped')
            : failedCount > 0 || partialRemainMap.size > 0
              ? tx('部分清理完成', 'Partially cleaned')
              : tx('清理完成', 'Clean complete'),
          itemDoneFiles: 0,
          itemTotalFiles: 0,
          itemFreedBytes: 0,
          completedIds: completedQueuedIds,
          doneFiles: plan.files,
          totalFiles: plan.files,
          freedBytes: result.deletedBytes,
          skippedFiles: skippedCount,
          currentFile: '',
        },
      });
      await new Promise((r) => window.setTimeout(r, ROW_EXIT_MS));
      if (myClean !== rt.cleanSeq) return;

      const normCleanRoot = (raw: string): string => {
        let s = (raw || '').trim().replace(/\//g, '\\').toLowerCase();
        const star = s.indexOf('*');
        if (star >= 0) s = s.slice(0, star);
        while (s.length > 3 && s.endsWith('\\')) s = s.slice(0, -1);
        return s;
      };
      const isCoveredByRoots = (p: string, roots: string[]): boolean => {
        if (!p || p.length < 4 || p.includes(';') || p.includes(',')) return false;
        return roots.some(
          (r) => p === r || (p.length > r.length && p.startsWith(`${r}\\`)),
        );
      };

      const curScan = get().scan;
      const curDeep = get().deepScan;
      const removedSet = new Set(completedQueuedIds);
      let nextChecked = { ...get().checked };
      const nextDeepChecked = { ...get().deepChecked };
      const nextDeepUnlocked = { ...get().deepUnlocked };
      for (const id of [...completedQueuedIds, ...Array.from(partialRemainMap.keys())]) {
        delete nextChecked[id];
        delete nextDeepChecked[id];
        delete nextDeepUnlocked[id];
      }

      const fullyCleanedRoots: string[] = [];
      let nextScan = curScan;
      const lockRemainHint =
        recycleLimitCount > 0
          ? tx(
              '部分大文件超过该盘回收站容量上限，已安全保留（可切彻底删除）',
              'Some large files exceeded the Recycle Bin limit and were kept safe (switch to Permanent Delete if intended)',
            )
          : result.skippedInUse > 0
            ? result.lockedBy.length > 0
              ? tx(
                  `部分文件正被 ${result.lockedBy.slice(0, 3).join('、')} 占用，已跳过`,
                  `Some files are in use by ${result.lockedBy.slice(0, 3).join(', ')} (skipped)`,
                )
              : tx('部分文件正被程序使用，已跳过', 'Some files are in use by another app (skipped)')
            : result.skippedNoPermission > 0
              ? tx('部分文件受系统权限保护，已跳过', 'Some files are protected by system permissions (skipped)')
              : wasCancelled
                ? tx('已中途停止清理，剩余文件保留', 'Stopped mid-clean — remaining files kept')
                : tx('部分文件在清理前发生变动，已安全跳过', 'Some files changed before cleanup (safely skipped)');
      if (curScan && cleanQuick) {
        const categories = curScan.categories.map((c) => {
          if (LOCKED_CATS.has(c.id)) return c;
          const items: ScanItem[] = [];
          for (const it of c.items) {
            if (removedSet.has(it.id)) {
              const nr = normCleanRoot(it.path);
              if (nr.length >= 4 && !nr.includes(';') && !nr.includes(',')) {
                fullyCleanedRoots.push(nr);
              }
              continue;
            }
            const part = partialRemainMap.get(it.id);
            if (part) {
              items.push({
                ...it,
                mb: part.remMb,
                files: part.remFiles,
                tot: fmtSize(part.remMb),
                lock: lockRemainHint,
              });
              continue;
            }
            items.push(it);
          }
          return { ...c, items };
        });
        nextScan = recalcScanTotals({ ...curScan, categories });
      }

      let nextDeep = curDeep;
      if (curDeep && cleanDeep) {
        const ageDays = get().deepAgeDays;
        const nextItems = curDeep.items
          .map((it) => {
            const supportsAge = it.kind === 'chat_media' || it.kind === 'ai_data';
            const part = partialRemainMap.get(it.id);
            if (part) {
              // 嵌套时间桶不变量：d365 ⊆ d180 ⊆ d90 ⊆ all
              const nextBuckets = it.ageBuckets
                ? (() => {
                    const b = { ...it.ageBuckets };
                    b.allBytes = Math.max(0, b.allBytes - part.freedBytes);
                    b.allFiles = Math.max(0, b.allFiles - part.freedFiles);
                    if (supportsAge && ageDays === 90) {
                      b.d90Bytes = Math.max(0, b.d90Bytes - part.freedBytes);
                      b.d90Files = Math.max(0, b.d90Files - part.freedFiles);
                    } else if (supportsAge && ageDays === 180) {
                      b.d90Bytes = Math.max(0, b.d90Bytes - part.freedBytes);
                      b.d90Files = Math.max(0, b.d90Files - part.freedFiles);
                      b.d180Bytes = Math.max(0, b.d180Bytes - part.freedBytes);
                      b.d180Files = Math.max(0, b.d180Files - part.freedFiles);
                    } else if (supportsAge && ageDays === 365) {
                      b.d90Bytes = Math.max(0, b.d90Bytes - part.freedBytes);
                      b.d90Files = Math.max(0, b.d90Files - part.freedFiles);
                      b.d180Bytes = Math.max(0, b.d180Bytes - part.freedBytes);
                      b.d180Files = Math.max(0, b.d180Files - part.freedFiles);
                      b.d365Bytes = Math.max(0, b.d365Bytes - part.freedBytes);
                      b.d365Files = Math.max(0, b.d365Files - part.freedFiles);
                    }
                    b.d90Bytes = Math.min(b.d90Bytes, b.allBytes);
                    b.d90Files = Math.min(b.d90Files, b.allFiles);
                    b.d180Bytes = Math.min(b.d180Bytes, b.d90Bytes);
                    b.d180Files = Math.min(b.d180Files, b.d90Files);
                    b.d365Bytes = Math.min(b.d365Bytes, b.d180Bytes);
                    b.d365Files = Math.min(b.d365Files, b.d180Files);
                    return b;
                  })()
                : it.ageBuckets;
              const remMb = nextBuckets ? nextBuckets.allBytes / 1_048_576 : part.remMb;
              const remFiles = nextBuckets ? nextBuckets.allFiles : part.remFiles;
              return {
                ...it,
                mb: remMb,
                files: Math.max(1, remFiles),
                tot: fmtSize(remMb),
                ageBuckets: nextBuckets,
              };
            }
            if (!removedSet.has(it.id)) return it;
            if (supportsAge && ageDays > 0 && it.ageBuckets) {
              const e = entryMap.get(it.id);
              const freedBytes = e?.bytes ?? 0;
              const freedFiles = e?.files ?? 0;
              const b = { ...it.ageBuckets };
              b.allBytes = Math.max(0, b.allBytes - freedBytes);
              b.allFiles = Math.max(0, b.allFiles - freedFiles);
              if (ageDays === 90) {
                b.d90Bytes = 0;
                b.d90Files = 0;
                b.d180Bytes = 0;
                b.d180Files = 0;
                b.d365Bytes = 0;
                b.d365Files = 0;
              } else if (ageDays === 180) {
                b.d90Bytes = Math.max(0, b.d90Bytes - freedBytes);
                b.d90Files = Math.max(0, b.d90Files - freedFiles);
                b.d180Bytes = 0;
                b.d180Files = 0;
                b.d365Bytes = 0;
                b.d365Files = 0;
              } else if (ageDays === 365) {
                b.d90Bytes = Math.max(0, b.d90Bytes - freedBytes);
                b.d90Files = Math.max(0, b.d90Files - freedFiles);
                b.d180Bytes = Math.max(0, b.d180Bytes - freedBytes);
                b.d180Files = Math.max(0, b.d180Files - freedFiles);
                b.d365Bytes = 0;
                b.d365Files = 0;
              }
              b.d90Bytes = Math.min(b.d90Bytes, b.allBytes);
              b.d90Files = Math.min(b.d90Files, b.allFiles);
              b.d180Bytes = Math.min(b.d180Bytes, b.d90Bytes);
              b.d180Files = Math.min(b.d180Files, b.d90Files);
              b.d365Bytes = Math.min(b.d365Bytes, b.d180Bytes);
              b.d365Files = Math.min(b.d365Files, b.d180Files);
              const remMb = b.allBytes / 1_048_576;
              return {
                ...it,
                mb: remMb,
                files: b.allFiles,
                tot: fmtSize(remMb),
                ageBuckets: b,
              };
            }
            if (!supportsAge || ageDays === 0) {
              for (const r of it.roots?.length ? it.roots : [it.path]) {
                const nr = normCleanRoot(r);
                if (nr.length >= 4 && !nr.includes(';') && !nr.includes(',')) {
                  fullyCleanedRoots.push(nr);
                }
              }
            }
            return null;
          })
          .filter((x): x is DeepCleanItem => x !== null && (x.readOnly || x.files > 0));
        nextDeep = recalcDeepTotals({ ...curDeep, items: nextItems });
      }

      // 跨视图同步：本次清完的目录同时从另一侧快照同步剔除
      if (nextDeep && fullyCleanedRoots.length > 0) {
        const syncedDeepItems = nextDeep.items.filter((it) => {
          if (it.readOnly) return true;
          const roots = (it.roots?.length ? it.roots : [it.path]).map(normCleanRoot);
          const covered =
            roots.length > 0 && roots.every((r) => isCoveredByRoots(r, fullyCleanedRoots));
          if (covered) delete nextDeepChecked[it.id];
          return !covered;
        });
        if (syncedDeepItems.length !== nextDeep.items.length) {
          nextDeep = recalcDeepTotals({ ...nextDeep, items: syncedDeepItems });
        }
      }
      if (nextScan && fullyCleanedRoots.length > 0) {
        let scanChanged = false;
        const hasAuthoritativeProposals = Array.isArray(result.syncedProposals);
        const syncedCats = nextScan.categories.map((c) => {
          if (LOCKED_CATS.has(c.id)) return c;
          if (hasAuthoritativeProposals && c.id === 'agent') return c;
          const items = c.items.filter((it) => {
            const covered = isCoveredByRoots(normCleanRoot(it.path), fullyCleanedRoots);
            if (covered) {
              scanChanged = true;
              delete nextChecked[it.id];
            }
            return !covered;
          });
          return items.length === c.items.length ? c : { ...c, items };
        });
        if (scanChanged) {
          nextScan = recalcScanTotals({ ...nextScan, categories: syncedCats });
        }
      }

      // 按后端实盘复检结果权威同步左侧「AI 推荐」：空间清理已清掉的重合项立即剔除，缩减项实时更新真实体积
      let nextUnreadProposals = get().unreadProposals;
      if (Array.isArray(result.syncedProposals)) {
        const synced = syncAgentProposalsInScan(nextScan, nextChecked, result.syncedProposals);
        nextScan = synced.scan;
        nextChecked = synced.checked;
        nextUnreadProposals = Math.min(nextUnreadProposals, result.syncedProposals.length);
      }
      const curAgentDrive = get().agentDriveFilter;
      const remainingAgentAfter =
        nextScan?.categories.find((c) => c.id === 'agent')?.items ?? [];
      const nextAgentDriveFilter =
        curAgentDrive !== 'ALL' &&
        filterAgentItemsByDrive(remainingAgentAfter, curAgentDrive).length === 0
          ? 'ALL'
          : curAgentDrive;

      window.clearTimeout(rt.catFollowTimer);
      const nextCat: NavSection =
        source === 'agent' ? 'agent' : isDeep || source === 'unified' ? 'sys' : get().cat;
      const freshDisks = await api.disks().catch(() => null);
      const cFreeAfterGb = freshDisks?.find((d) => d.drive.toUpperCase() === 'C:')?.freeGb;
      set({
        ...(freshDisks ? { disks: freshDisks } : {}),
        scan: nextScan,
        deepScan: nextDeep,
        checked: nextChecked,
        deepChecked: nextDeepChecked,
        deepUnlocked: nextDeepUnlocked,
        unreadProposals: nextUnreadProposals,
        agentDriveFilter: nextAgentDriveFilter,
        cat: nextCat,
        cleaning: false,
        cleanCancelling: false,
        plan: null,
        pendingQueuedItems: null,
        cleanProgress: null,
        cleanQueuedIds: [],
        cleanActiveId: null,
        cleanDoneIds: [],
        cleanItemStats: {},
        lastClean: {
          freedBytes: result.deletedBytes,
          deletedFiles: result.deletedFiles,
          deleteMode: plan.deleteMode,
          failedCount,
          skippedCount,
          skippedRecycleLimit: recycleLimitCount,
          cancelled: wasCancelled,
          failedItems: result.failed.slice(0, 10),
          lockedBy: result.lockedBy.slice(0, 6),
          cFreeBeforeGb,
          cFreeAfterGb,
          at: Date.now(),
        },
      });
      const verb =
        plan.deleteMode === 'recycle' ? tx('已移入回收站', 'Moved to Recycle Bin') : tx('已释放', 'Freed');
      if (wasCancelled) {
        get().toast_(
          result.deletedFiles > 0
            ? tx(
                `已中途停止清理：已处理 ${result.deletedFiles.toLocaleString()} 个文件（${verb} ${fmtBytes(result.deletedBytes)}），剩余文件已保留`,
                `Stopped: ${result.deletedFiles.toLocaleString()} files processed (${verb} ${fmtBytes(result.deletedBytes)}); rest kept`,
              )
            : tx('已停止清理，所有文件均已保留', 'Stopped — all files kept'),
        );
      } else if (failedCount > 0) {
        const sep = isEnglish() ? ', ' : '、';
        const lockHint =
          result.lockedBy.length > 0
            ? tx(
                `（可能被 ${result.lockedBy.slice(0, 3).join(sep)} 占用）`,
                ` (possibly locked by ${result.lockedBy.slice(0, 3).join(sep)})`,
              )
            : '';
        get().toast_(
          tx(
            `有 ${failedCount} 个文件未删掉${lockHint}，详见清理结果或历史记录`,
            `${failedCount} file(s) failed${lockHint} — see History for details`,
          ),
        );
      } else if (recycleLimitCount > 0) {
        get().toast_(
          tx(
            `${result.deletedBytes > 0 ? `${verb} ${fmtBytes(result.deletedBytes)}；` : ''}有 ${recycleLimitCount} 个大文件超过该盘回收站上限（或该盘已关闭回收站），已安全保留未永久删，可改用「彻底删除」清理`,
            `${result.deletedBytes > 0 ? `${verb} ${fmtBytes(result.deletedBytes)}; ` : ''}${recycleLimitCount} large file(s) exceeded Recycle Bin limit and were kept safe. Use Permanent Delete to remove.`,
          ),
        );
      } else if (partialRemainMap.size > 0 && skippedCount > 0) {
        const sep = isEnglish() ? ', ' : '、';
        const skipReason =
          result.skippedInUse > 0
            ? result.lockedBy.length > 0
              ? tx(
                  `另有文件正被 ${result.lockedBy.slice(0, 3).join(sep)} 占用已安全跳过`,
                  `some files locked by ${result.lockedBy.slice(0, 3).join(sep)} were skipped`,
                )
              : tx(
                  '另有部分文件正被程序使用已安全跳过（关闭对应软件后可继续清理）',
                  'some files in use were safely skipped',
                )
            : result.skippedNoPermission > 0
              ? tx('另有部分文件受系统权限保护已安全跳过', 'some system-protected files were skipped')
              : tx(
                  '另有部分文件在清理前刚变动已安全跳过（重新核对即可继续）',
                  'some files changed before deletion and were skipped',
                );
        get().toast_(`${verb} ${fmtBytes(result.deletedBytes)}${isEnglish() ? '; ' : '；'}${skipReason}`);
      }
      void get().loadJournal();
      void get().loadCleanStats();
      if (!freshDisks) void get().refreshDisks();
    } catch (e) {
      resetInline();
      get().toast_(String(e));
    } finally {
      rt.cleaningLock = false;
    }
  },

  async loadJournal() {
    try {
      const [journal, cleanStats] = await Promise.all([
        api.listJournal(),
        api.getCleanStats().catch(() => get().cleanStats),
      ]);
      set({ journal, cleanStats });
    } catch {
      set({ journal: [] });
    }
  },

  async loadCleanStats() {
    try {
      set({ cleanStats: await api.getCleanStats() });
    } catch {
      /* ignore */
    }
  },

  async clearJournal() {
    await api.clearJournal();
    const cleanStats = await api.getCleanStats().catch(() => get().cleanStats);
    set({ journal: [], cleanStats });
    get().toast_(tx('详细清理记录已清空（累计释放统计保留）', 'Cleanup log cleared (total stats kept)'));
  },

  async whitelistItem(opts) {
    const targets = extractWhitelistTargets(opts.path, opts.roots);
    if (targets.length === 0) {
      get().toast_(tx('该项目不支持加入路径白名单', 'This item cannot be added to path whitelist'));
      return;
    }
    const prevScan = get().scan;
    const prevDeep = get().deepScan;
    const prevScanSeq = rt.scanSeq;
    const prevDeepSeq = rt.deepScanSeq;
    const prevCleanSeq = rt.cleanSeq;
    try {
      const res = await api.addWhitelistPaths(targets);
      const saved = res.settings;
      const wl = saved.whitelist;
      const theme = normalizeTheme(saved.theme);

      let nextScan = get().scan;
      const nextChecked = { ...get().checked };
      const nextOpen = { ...get().open };
      if (nextScan) {
        let changed = false;
        const nextCats = nextScan.categories.map((c) => {
          if (LOCKED_CATS.has(c.id)) return c;
          const kept = c.items.filter((it) => {
            const hit =
              (opts.itemId && it.id === opts.itemId) || isPathCoveredByWhitelist(it.path, wl);
            if (hit) {
              changed = true;
              delete nextChecked[it.id];
              delete nextOpen[it.id];
            }
            return !hit;
          });
          return kept.length === c.items.length ? c : { ...c, items: kept };
        });
        if (changed) {
          nextScan = recalcScanTotals({ ...nextScan, categories: nextCats });
        }
      }

      let nextDeep = get().deepScan;
      const nextDeepChecked = { ...get().deepChecked };
      const nextDeepUnlocked = { ...get().deepUnlocked };
      if (nextDeep) {
        const kept = nextDeep.items.filter((it) => {
          const itemRoots = it.roots?.length ? it.roots : [it.path];
          const hit =
            (opts.itemId && it.id === opts.itemId) ||
            (itemRoots.length > 0 && itemRoots.every((r) => isPathCoveredByWhitelist(r, wl)));
          if (hit) {
            delete nextDeepChecked[it.id];
            delete nextDeepUnlocked[it.id];
          }
          return !hit;
        });
        if (kept.length !== nextDeep.items.length) {
          nextDeep = recalcDeepTotals({ ...nextDeep, items: kept });
        }
      }

      const nextCat =
        get().cat === 'agent' && (nextScan?.categories.find((c) => c.id === 'agent')?.items.length ?? 0) === 0
          ? ('sys' as NavSection)
          : get().cat;

      set({
        settings: { ...saved, theme, customRules: saved.customRules ?? [] },
        scan: nextScan,
        deepScan: nextDeep,
        checked: nextChecked,
        open: nextOpen,
        deepChecked: nextDeepChecked,
        deepUnlocked: nextDeepUnlocked,
        cat: nextCat,
      });

      const added = res.added;
      get().toast_(
        tx(`已将「${opts.name}」加入白名单，以后不再提示`, `Whitelisted "${opts.name}" — will be skipped in future scans`),
        added.length > 0
          ? {
              label: tx('撤销', 'Undo'),
              onClick: () => {
                void api
                  .removeWhitelistPaths(added)
                  .then((restored) => {
                    const restoredTheme = normalizeTheme(restored.theme);
                    set((cur) => ({
                      settings: {
                        ...restored,
                        theme: restoredTheme,
                        customRules: restored.customRules ?? [],
                      },
                      scan:
                        rt.scanSeq === prevScanSeq && rt.cleanSeq === prevCleanSeq && prevScan
                          ? prevScan
                          : cur.scan,
                      deepScan:
                        rt.deepScanSeq === prevDeepSeq && rt.cleanSeq === prevCleanSeq && prevDeep
                          ? prevDeep
                          : cur.deepScan,
                    }));
                    get().toast_(tx(`已撤销，移出白名单：${opts.name}`, `Removed from whitelist: ${opts.name}`));
                  })
                  .catch((err) => get().toast_(tx(`撤销失败：${String(err)}`, `Undo failed: ${String(err)}`)));
              },
            }
          : undefined,
      );
    } catch (e) {
      get().toast_(tx(`加入白名单失败：${String(e)}`, `Failed to whitelist: ${String(e)}`));
    }
  },

  };
}
