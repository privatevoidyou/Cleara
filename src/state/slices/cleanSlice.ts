import { api } from '../../api';
import { LOCKED_CATS, recalcScanTotals } from '../../lib/aiSession';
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
      get().toast_('当前所选条目在所选时间范围内没有可清理文件');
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
        name: supportsAge && ageDays > 0 ? `${it.name}（${ageDays} 天前）` : it.name,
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
        itemName: jobItems[0]?.name ?? '准备核对',
        files: 0,
        bytes: 0,
      },
      plan: null,
      error: null,
    });
    try {
      const plan = await api.planCleanup(jobItems, mode);
      if (mySeq !== rt.planSeq) return;
      if (plan.files === 0 || !plan.planId) {
        set({ planning: false, planProgress: null, plan: null, pendingQueuedItems: null });
        const reason = plan.blocked.length > 0 ? plan.blocked[0][1] : '所选项目当前已无需清理';
        get().toast_(reason);
        return;
      }
      // 深度清理始终弹出确认核对窗，让用户看清文件数、空间与回收站/彻底删除模式后再执行
      set({ plan, planning: false, planProgress: null, sheet: true });
    } catch (e) {
      if (mySeq !== rt.planSeq) return;
      set({ planning: false, planProgress: null, plan: null, pendingQueuedItems: null });
      const msg = String(e);
      if (!msg.includes('已取消')) {
        get().toast_(`核对失败：${msg}`);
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
    get().toast_('已取消本次核对');
  },

  async openConfirm(modeOverride) {
    if (get().planning || get().cleaning || get().scanning) return;
    const scope: 'quick' | 'agent' = get().cat === 'agent' ? 'agent' : 'quick';
    const selected = collectCheckedItems(get(), scope);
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
        itemName: items[0]?.name ?? '准备核对',
        files: 0,
        bytes: 0,
      },
      plan: null,
      error: null,
    });
    try {
      const plan = await api.planCleanup(items, modeOverride ?? null);
      if (mySeq !== rt.planSeq) return;
      if (plan.files === 0 || !plan.planId) {
        set({ planning: false, planProgress: null, plan: null, pendingQueuedItems: null });
        const reason = plan.blocked.length > 0 ? plan.blocked[0][1] : '所选项目当前已无需清理';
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
        set({ plan, planning: false, planProgress: null, sheet: true });
      } else {
        set({ plan, planning: false, planProgress: null, sheet: false });
        void get().startClean(false);
      }
    } catch (e) {
      if (mySeq !== rt.planSeq) return;
      set({ planning: false, planProgress: null, plan: null, pendingQueuedItems: null });
      const msg = String(e);
      if (!msg.includes('已取消')) {
        get().toast_(`核对失败：${msg}`);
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
      if (freshPlan.files === 0 || !freshPlan.planId) {
        set({
          planning: false,
          sheet: false,
          plan: null,
          pendingQueuedItems: null,
        });
        get().toast_('占用程序关闭后，当前所选项目已无需清理');
        return;
      }
      set({ plan: freshPlan, planning: false });
    } catch (e) {
      if (mySeq !== rt.planSeq) return;
      set({ planning: false });
      get().toast_(`重新核对失败：${String(e)}`);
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
      get().toast_(`已从本次清单移出「${removed.name}」`);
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
        get().toast_('剩余条目当前已无需清理');
        return;
      }
      set({ plan: freshPlan, planning: false });
      get().toast_(`已从本次清单移出「${removed.name}」`);
    } catch (e) {
      if (mySeq !== rt.planSeq) return;
      set({ planning: false });
      get().toast_(`重新核对失败：${String(e)}`);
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
          ? '已切为「移入回收站」（仅本次生效，删后可随时还原）'
          : '已切为「彻底删除」（仅本次生效，立即释放磁盘空间）',
      );
    } catch (e) {
      if (mySeq === rt.planSeq) set({ planning: false });
      get().toast_(`切换清理方式失败：${String(e)}`);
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
    get().toast_('正在停止清理，当前文件处理完毕后即刻中止…');
  },

  async startClean(acknowledged) {
    const plan = get().plan;
    if (!plan || !plan.planId || rt.cleaningLock || get().cleaning) return;
    rt.cleaningLock = true;
    const myClean = ++rt.cleanSeq;
    window.clearTimeout(rt.catFollowTimer);
    rt.userPickedCatDuringClean = false;

    const cFreeBeforeGb = get().disks.find((d) => d.drive.toUpperCase() === 'C:')?.freeGb;
    const queued = get().pendingQueuedItems ?? [];
    const queuedIds = queued.map((i) => i.id);
    const source = get().cleanSource;
    const isDeep = source === 'deep';
    const firstCat: NavSection = isDeep
      ? 'deep'
      : source === 'agent'
        ? 'agent'
        : queued.length > 0
          ? normalizeNavCat(queued[0].cat as NavSection)
          : normalizeNavCat(get().cat);

    set({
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
        itemName: queued[0]?.name ?? '准备清理',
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
            ? '已停止清理'
            : failedCount > 0 || partialRemainMap.size > 0
              ? '部分清理完成'
              : '清理完成',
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
      const nextChecked = { ...get().checked };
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
          ? '部分大文件超过该盘回收站容量上限，已安全保留（可切彻底删除）'
          : result.skippedInUse > 0
            ? result.lockedBy.length > 0
              ? `部分文件正被 ${result.lockedBy.slice(0, 3).join('、')} 占用，已跳过`
              : '部分文件正被程序使用，已跳过'
            : result.skippedNoPermission > 0
              ? '部分文件受系统权限保护，已跳过'
              : wasCancelled
                ? '已中途停止清理，剩余文件保留'
                : '部分文件在清理前发生变动，已安全跳过';
      if (curScan && !isDeep) {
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
      if (curDeep && isDeep) {
        const ageDays = get().deepAgeDays;
        const nextItems = curDeep.items
          .map((it) => {
            const supportsAge = it.kind === 'chat_media' || it.kind === 'ai_data';
            const part = partialRemainMap.get(it.id);
            if (part) {
              const nextBuckets = it.ageBuckets
                ? {
                    ...it.ageBuckets,
                    allBytes: Math.max(0, it.ageBuckets.allBytes - part.freedBytes),
                    allFiles: Math.max(0, it.ageBuckets.allFiles - part.freedFiles),
                    d90Bytes:
                      supportsAge && ageDays > 0 && ageDays <= 90
                        ? Math.max(0, it.ageBuckets.d90Bytes - part.freedBytes)
                        : it.ageBuckets.d90Bytes,
                    d90Files:
                      supportsAge && ageDays > 0 && ageDays <= 90
                        ? Math.max(0, it.ageBuckets.d90Files - part.freedFiles)
                        : it.ageBuckets.d90Files,
                    d180Bytes:
                      supportsAge && ageDays > 0 && ageDays <= 180
                        ? Math.max(0, it.ageBuckets.d180Bytes - part.freedBytes)
                        : it.ageBuckets.d180Bytes,
                    d180Files:
                      supportsAge && ageDays > 0 && ageDays <= 180
                        ? Math.max(0, it.ageBuckets.d180Files - part.freedFiles)
                        : it.ageBuckets.d180Files,
                    d365Bytes:
                      supportsAge && ageDays > 0 && ageDays <= 365
                        ? Math.max(0, it.ageBuckets.d365Bytes - part.freedBytes)
                        : it.ageBuckets.d365Bytes,
                    d365Files:
                      supportsAge && ageDays > 0 && ageDays <= 365
                        ? Math.max(0, it.ageBuckets.d365Files - part.freedFiles)
                        : it.ageBuckets.d365Files,
                  }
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
              if (ageDays <= 90) {
                b.d90Bytes = 0;
                b.d90Files = 0;
              }
              if (ageDays <= 180) {
                b.d180Bytes = 0;
                b.d180Files = 0;
              }
              if (ageDays <= 365) {
                b.d365Bytes = 0;
                b.d365Files = 0;
              }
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

      // 跨视图同步：一键清理清完的目录从深度清理快照同步剔除，反之亦然
      if (!isDeep && nextDeep && fullyCleanedRoots.length > 0) {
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
      } else if (isDeep && nextScan && fullyCleanedRoots.length > 0) {
        let scanChanged = false;
        const syncedCats = nextScan.categories.map((c) => {
          if (LOCKED_CATS.has(c.id)) return c;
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

      window.clearTimeout(rt.catFollowTimer);
      const nextCat = isDeep
        ? ('deep' as NavSection)
        : source === 'agent'
          ? ('agent' as NavSection)
          : !rt.userPickedCatDuringClean &&
              (nextScan?.categories.find((c) => c.id === 'sys')?.items.length ?? 0) === 0
            ? ('sys' as NavSection)
            : get().cat;
      const freshDisks = await api.disks().catch(() => null);
      const cFreeAfterGb = freshDisks?.find((d) => d.drive.toUpperCase() === 'C:')?.freeGb;
      set({
        ...(freshDisks ? { disks: freshDisks } : {}),
        scan: nextScan,
        deepScan: nextDeep,
        checked: nextChecked,
        deepChecked: nextDeepChecked,
        deepUnlocked: nextDeepUnlocked,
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
      const verb = plan.deleteMode === 'recycle' ? '已移入回收站' : '已释放';
      if (wasCancelled) {
        get().toast_(
          result.deletedFiles > 0
            ? `已中途停止清理：已处理 ${result.deletedFiles.toLocaleString()} 个文件（${verb} ${fmtBytes(result.deletedBytes)}），剩余文件已保留`
            : '已停止清理，所有文件均已保留',
        );
      } else if (failedCount > 0) {
        const lockHint =
          result.lockedBy.length > 0 ? `（可能被 ${result.lockedBy.slice(0, 3).join('、')} 占用）` : '';
        get().toast_(`有 ${failedCount} 个文件未删掉${lockHint}，详见清理结果或历史记录`);
      } else if (recycleLimitCount > 0) {
        get().toast_(
          `${result.deletedBytes > 0 ? `${verb} ${fmtBytes(result.deletedBytes)}；` : ''}有 ${recycleLimitCount} 个大文件超过该盘回收站上限（或该盘已关闭回收站），已安全保留未永久删，可改用「彻底删除」清理`,
        );
      } else if (partialRemainMap.size > 0 && skippedCount > 0) {
        const skipReason =
          result.skippedInUse > 0
            ? result.lockedBy.length > 0
              ? `另有文件正被 ${result.lockedBy.slice(0, 3).join('、')} 占用已安全跳过`
              : '另有部分文件正被程序使用已安全跳过（关闭对应软件后可继续清理）'
            : result.skippedNoPermission > 0
              ? '另有部分文件受系统权限保护已安全跳过'
              : '另有部分文件在清理前刚变动已安全跳过（重新核对即可继续）';
        get().toast_(`${verb} ${fmtBytes(result.deletedBytes)}；${skipReason}`);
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
    get().toast_('详细清理记录已清空（累计释放统计保留）');
  },

  async whitelistItem(opts) {
    const targets = extractWhitelistTargets(opts.path, opts.roots);
    if (targets.length === 0) {
      get().toast_('该项目不支持加入路径白名单');
      return;
    }
    const prevScan = get().scan;
    const prevDeep = get().deepScan;
    const prevScanSeq = rt.scanSeq;
    const prevDeepSeq = rt.deepScanSeq;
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
        `已将「${opts.name}」加入白名单，以后不再提示`,
        added.length > 0
          ? {
              label: '撤销',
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
                      scan: rt.scanSeq === prevScanSeq && prevScan ? prevScan : cur.scan,
                      deepScan: rt.deepScanSeq === prevDeepSeq && prevDeep ? prevDeep : cur.deepScan,
                    }));
                    get().toast_(`已撤销，移出白名单：${opts.name}`);
                  })
                  .catch((err) => get().toast_(`撤销失败：${String(err)}`));
              },
            }
          : undefined,
      );
    } catch (e) {
      get().toast_(`加入白名单失败：${String(e)}`);
    }
  },

  };
}
