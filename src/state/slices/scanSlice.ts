import { api } from '../../api';
import {
  driveOfPath,
  LOCKED_CATS,
  normalizeAgentDriveFilter,
  recalcScanTotals,
} from '../../lib/aiSession';
import { getVisibleQuickItems } from '../../lib/cleanHub';
import { tx } from '../../lib/i18n';
import { locDeepItemName } from '../../lib/localizeData';
import { fmtSize, type DiskInfo, type NavSection, type ScanItem } from '../../types';
import {
  defaultChecked,
  normalizeNavCat,
  QUICK_CLEAN_CATS,
  rt,
  TOOL_CATS,
  type State,
  type StoreGet,
  type StoreSet,
} from '../storeShared';

export type ScanSliceActions = Pick<
  State,
  | 'refreshDisks'
  | 'refreshApps'
  | 'refreshMem'
  | 'runDiagnose'
  | 'startScan'
  | 'startDeepScan'
  | 'toggleDeep'
  | 'toggleDeepUnlock'
  | 'toggleAllDeepVisible'
  | 'selectDeepSafeOnly'
  | 'selectUnifiedSafeOnly'
  | 'selectAgentSafeOnly'
  | 'clearDeepChecked'
  | 'clearUnifiedChecked'
  | 'setDeepAgeDays'
  | 'setDeepDeleteMode'
  | 'setCat'
  | 'toggle'
  | 'toggleAllInCat'
  | 'toggleOpen'
  | 'resetDefault'
  | 'syncUninstallLeftovers'
>;

export function createScanSlice(set: StoreSet, get: StoreGet): ScanSliceActions {
  return {
  async refreshDisks() {
    try {
      set({ disks: await api.disks() });
    } catch {
      /* ignore */
    }
  },

  async refreshApps() {
    try {
      const [apps, disks] = await Promise.all([api.listInstalledApps(), api.disks()]);
      set({ apps, disks });
    } catch {
      /* ignore */
    }
  },

  async startScan() {
    if (get().cleaning || get().planning) return;
    const myScanSeq = ++rt.scanSeq;
    const myAgentGen = rt.agentGen;
    const prevAgentCat = get().scan?.categories.find((c) => c.id === 'agent');
    const curCat = get().cat;
    set({
      scene: 'scan',
      scanning: true,
      lastClean: null,
      error: null,
      cat: TOOL_CATS.has(curCat) ? curCat : 'sys',
      progress: { done: 0, total: 1, name: tx('准备中', 'Preparing') },
    });
    try {
      const scan = await api.scanAll();
      if (myScanSeq !== rt.scanSeq) return;
      if (myAgentGen === rt.agentGen && prevAgentCat && prevAgentCat.items.length > 0) {
        const idx = scan.categories.findIndex((c) => c.group === 2);
        scan.categories =
          idx >= 0
            ? [...scan.categories.slice(0, idx), prevAgentCat, ...scan.categories.slice(idx)]
            : [...scan.categories, prevAgentCat];
      }
      const finalScan = recalcScanTotals(scan);
      const nowCat = get().cat;
      const nextCat: NavSection = TOOL_CATS.has(nowCat) ? nowCat : 'sys';
      const curScene = get().scene;
      set({
        scan: finalScan,
        scanning: false,
        scene: curScene === 'settings' ? 'settings' : 'result',
        checked: defaultChecked(finalScan),
        open: {},
        cat: nextCat,
      });
      void get().refreshDisks();
      // 方案 A 渐进合一：第 1 阶段 2 秒出常规结果后，立即在同页后台自动衔接第 2 阶段全盘深挖
      if (!get().deepScanning) {
        void get().startDeepScan();
      }
    } catch (e) {
      if (myScanSeq !== rt.scanSeq) return;
      api.log(`scan failed: ${String(e)}`);
      const curScene = get().scene;
      set({
        scanning: false,
        error: String(e),
        scene: curScene === 'settings' ? 'settings' : get().scan ? 'result' : 'idle',
      });
    }
  },

  async startDeepScan() {
    if (get().cleaning || get().planning || get().deepScanning) return;
    const mySeq = ++rt.deepScanSeq;
    set({
      deepScanning: true,
      deepError: null,
      deepProgress: { done: 0, total: 1, name: tx('准备扫描全盘应用缓存…', 'Preparing full-drive deep scan…') },
    });
    try {
      const res = await api.scanDeep();
      if (mySeq !== rt.deepScanSeq) return;
      // 默认仅预选 100% 安全的纯运行缓存；聊天媒体、大文件与旧安装包默认绝不勾选
      const initChecked: Record<string, boolean> = {};
      for (const it of res.items) {
        if (!it.readOnly && it.kind === 'cache' && it.risk === 'safe') {
          initChecked[it.id] = true;
        }
      }
      // 同步清理被全盘深度清理平滑接管的重复快速扫描勾选，确保绝不重复统计或重复清理
      const curScan = get().scan;
      const nextQuickChecked = { ...get().checked };
      if (curScan) {
        const visibleQuickIds = new Set(getVisibleQuickItems(curScan, res).map((x) => x.id));
        for (const c of curScan.categories) {
          if (!QUICK_CLEAN_CATS.has(c.id)) continue;
          for (const it of c.items) {
            if (!visibleQuickIds.has(it.id)) {
              delete nextQuickChecked[it.id];
            }
          }
        }
      }
      set({
        deepScan: res,
        deepScanning: false,
        checked: nextQuickChecked,
        deepChecked: initChecked,
        deepUnlocked: {},
        deepError: null,
      });
      void get().refreshDisks();
    } catch (e) {
      if (mySeq !== rt.deepScanSeq) return;
      api.log(`deep scan failed: ${String(e)}`);
      set({ deepScanning: false, deepError: String(e) });
    }
  },

  toggleDeep(id) {
    const it = get().deepScan?.items.find((x) => x.id === id);
    if (!it) return;
    if (it.readOnly && !get().deepUnlocked[id]) return;
    const next = { ...get().deepChecked };
    if (next[id]) delete next[id];
    else next[id] = true;
    set({ deepChecked: next });
  },

  toggleDeepUnlock(id) {
    const it = get().deepScan?.items.find((x) => x.id === id);
    if (!it || !it.readOnly) return;
    const nextUnlocked = { ...get().deepUnlocked };
    const nextChecked = { ...get().deepChecked };
    if (nextUnlocked[id]) {
      delete nextUnlocked[id];
      delete nextChecked[id];
      set({ deepUnlocked: nextUnlocked, deepChecked: nextChecked });
    } else {
      nextUnlocked[id] = true;
      set({ deepUnlocked: nextUnlocked });
      get().toast_(
        tx(
          `已临时解锁「${it.name}」，确认无误后可手动勾选清理`,
          `Unlocked "${locDeepItemName(it)}" — review carefully before selecting`,
        ),
      );
    }
  },

  toggleAllDeepVisible(ids, on) {
    const map = new Map((get().deepScan?.items ?? []).map((x) => [x.id, x]));
    const next = { ...get().deepChecked };
    for (const id of ids) {
      const it = map.get(id);
      if (!it || it.readOnly) continue;
      if (on) next[id] = true;
      else delete next[id];
    }
    set({ deepChecked: next });
  },

  selectDeepSafeOnly(scopeDrive?: string) {
    const ds = get().deepScan;
    if (!ds) return;
    const normScope = scopeDrive && scopeDrive !== 'ALL' ? scopeDrive.toUpperCase() : null;
    const next: Record<string, boolean> = {};
    let cnt = 0;
    let totalMb = 0;
    for (const it of ds.items) {
      if (normScope && it.drive.toUpperCase() !== normScope) continue;
      if (!it.readOnly && it.kind === 'cache' && (it.risk === 'safe' || it.risk === 'suggest')) {
        next[it.id] = true;
        cnt += 1;
        totalMb += it.mb;
      }
    }
    set({ deepChecked: next });
    const scopeLabel = normScope
      ? tx(`${normScope.replace(/:$/, '')} 盘`, `Drive ${normScope}`)
      : tx('全部', 'All drives');
    get().toast_(
      cnt > 0
        ? tx(
            `已一键勾选 ${scopeLabel} ${cnt} 项安全与建议缓存（约 ${fmtSize(totalMb)}，未勾聊天记录、网页离线数据与大文件）`,
            `Selected ${cnt} safe/suggested caches on ${scopeLabel} (${fmtSize(totalMb)}; chat, web data & large files untouched)`,
          )
        : tx(
            `${scopeLabel}当前没有可勾选的纯软件缓存`,
            `No pure app caches available on ${scopeLabel}`,
          ),
    );
  },

  selectAgentSafeOnly() {
    const agentCat = get().scan?.categories.find((c) => c.id === 'agent');
    if (!agentCat) return;
    const normDrive = normalizeAgentDriveFilter(get().agentDriveFilter);
    const next = { ...get().checked };
    let cnt = 0;
    let totalMb = 0;
    for (const it of agentCat.items) {
      if (it.pending) continue;
      if (normDrive !== 'ALL' && driveOfPath(it.path) !== normDrive) {
        delete next[it.id];
        continue;
      }
      if (it.risk === 'safe' || it.risk === 'suggest') {
        next[it.id] = true;
        cnt += 1;
        totalMb += it.mb;
      } else {
        delete next[it.id];
      }
    }
    set({ checked: next });
    const drvZh = normDrive !== 'ALL' ? `${normDrive.replace(':', '')} 盘 ` : '';
    const drvEn = normDrive !== 'ALL' ? `${normDrive} ` : '';
    get().toast_(
      cnt > 0
        ? tx(
            `已勾选 ${drvZh}${cnt} 项放心/建议清理项（约 ${fmtSize(totalMb)}，谨慎项仍留给你单独核对）`,
            `Selected ${cnt} safe/suggested ${drvEn}items (${fmtSize(totalMb)}; caution items left for manual review)`,
          )
        : tx(
            `当前${drvZh}AI 推荐均为需谨慎核对项，请逐项确认后勾选`,
            `All ${drvEn}AI suggestions require manual review — check each item individually`,
          ),
    );
  },

  selectUnifiedSafeOnly(scopeDrive?: string) {
    const curScan = get().scan;
    const ds = get().deepScan;
    const normScope = scopeDrive && scopeDrive !== 'ALL' ? scopeDrive.toUpperCase() : null;
    const nextQuick = { ...get().checked };
    let cnt = 0;
    let totalMb = 0;
    if (curScan) {
      const visibleQuick = getVisibleQuickItems(curScan, ds);
      for (const c of curScan.categories) {
        if (!QUICK_CLEAN_CATS.has(c.id)) continue;
        for (const it of c.items) {
          delete nextQuick[it.id];
        }
      }
      if (!normScope || normScope === 'C:') {
        for (const it of visibleQuick) {
          if (it.defaultOn || it.risk === 'safe' || it.risk === 'suggest') {
            nextQuick[it.id] = true;
            cnt += 1;
            totalMb += it.mb;
          }
        }
      }
    }
    const nextDeep: Record<string, boolean> = {};
    if (ds) {
      for (const it of ds.items) {
        if (normScope && it.drive.toUpperCase() !== normScope) continue;
        if (!it.readOnly && it.kind === 'cache' && (it.risk === 'safe' || it.risk === 'suggest')) {
          nextDeep[it.id] = true;
          cnt += 1;
          totalMb += it.mb;
        }
      }
    }
    set({ checked: nextQuick, deepChecked: nextDeep });
    const scopeLabel = normScope
      ? tx(`${normScope.replace(/:$/, '')} 盘`, `Drive ${normScope}`)
      : tx('全盘', 'All drives');
    get().toast_(
      cnt > 0
        ? tx(
            `已勾选 ${scopeLabel} ${cnt} 项放心与建议缓存（约 ${fmtSize(totalMb)}，未勾聊天记录与高影响数据）`,
            `Selected ${cnt} safe/suggested caches on ${scopeLabel} (${fmtSize(totalMb)}; personal data untouched)`,
          )
        : tx(`${scopeLabel}当前没有可勾选的纯缓存项`, `No pure caches available on ${scopeLabel}`),
    );
  },

  clearDeepChecked() {
    set({ deepChecked: {} });
  },

  clearUnifiedChecked() {
    const curScan = get().scan;
    const nextQuick = { ...get().checked };
    if (curScan) {
      for (const c of curScan.categories) {
        if (!QUICK_CLEAN_CATS.has(c.id)) continue;
        for (const it of c.items) delete nextQuick[it.id];
      }
    }
    set({ checked: nextQuick, deepChecked: {} });
  },

  setDeepAgeDays(days) {
    set({ deepAgeDays: days });
  },

  setDeepDeleteMode(mode) {
    set({ deepDeleteMode: mode });
  },

  setCat(c) {
    const target = normalizeNavCat(c);
    if (get().cleaning) {
      rt.userPickedCatDuringClean = true;
      window.clearTimeout(rt.catFollowTimer);
    }
    if (target === get().cat) return;
    set({
      cat: target,
      unreadProposals: target === 'agent' ? 0 : get().unreadProposals,
    });
  },

  toggle(id) {
    const checked = { ...get().checked };
    if (checked[id]) delete checked[id];
    else checked[id] = true;
    set({ checked });
  },

  toggleAllInCat(catId, on) {
    if (LOCKED_CATS.has(catId)) return;
    const scan = get().scan;
    const cat = scan?.categories.find((c) => c.id === catId);
    if (!scan || !cat) return;
    const normAgentDrive = catId === 'agent' ? normalizeAgentDriveFilter(get().agentDriveFilter) : 'ALL';
    const visibleIds =
      catId === 'agent'
        ? null
        : new Set(getVisibleQuickItems(scan, get().deepScan).map((x) => x.id));
    const checked = { ...get().checked };
    for (const item of cat.items) {
      if (item.pending) continue;
      if (catId === 'agent' && normAgentDrive !== 'ALL' && driveOfPath(item.path) !== normAgentDrive) {
        delete checked[item.id];
        continue;
      }
      if (visibleIds && !visibleIds.has(item.id)) {
        delete checked[item.id];
        continue;
      }
      if (on) checked[item.id] = true;
      else delete checked[item.id];
    }
    set({ checked });
  },

  toggleOpen(id) {
    const open = { ...get().open };
    if (open[id]) delete open[id];
    else open[id] = true;
    set({ open });
  },

  resetDefault() {
    const scan = get().scan;
    const ds = get().deepScan;
    const next = { ...get().checked };
    if (scan) {
      const visibleIds = new Set(getVisibleQuickItems(scan, ds).map((x) => x.id));
      for (const c of scan.categories) {
        if (!QUICK_CLEAN_CATS.has(c.id)) continue;
        for (const i of c.items) {
          if (visibleIds.has(i.id) && i.defaultOn && !i.pending) next[i.id] = true;
          else delete next[i.id];
        }
      }
    }
    const nextDeep: Record<string, boolean> = {};
    if (ds) {
      for (const it of ds.items) {
        if (!it.readOnly && it.kind === 'cache' && it.risk === 'safe') {
          nextDeep[it.id] = true;
        }
      }
    }
    set({ checked: next, deepChecked: nextDeep });
    get().toast_(
      tx(
        '已恢复默认放心推荐勾选（不影响聊天记录与重要文件）',
        'Restored default safe selections (chat & personal files untouched)',
      ),
    );
  },

  syncUninstallLeftovers(remaining) {
    const cur = get().scan;
    if (!cur) return;
    const nextCats = cur.categories.map((c) => {
      if (c.id !== 'reg') return c;
      if (remaining.length === 0) return { ...c, items: [] };
      const samples = remaining.slice(0, 12).map((x) => `${x.name} → ${x.location}`);
      const nextItems = c.items.map((it) =>
        it.id === 'reg_leftover'
          ? {
              ...it,
              files: remaining.length,
              tot: `${remaining.length} 项`,
              path: samples[0] ?? it.path,
              samples,
            }
          : it,
      );
      return { ...c, items: nextItems };
    });
    set({ scan: { ...cur, categories: nextCats } });
  },

  async refreshMem() {
    try {
      const mem = await api.boosterMem();
      set({ mem });
    } catch {
      /* ignore */
    }
  },

  async runDiagnose() {
    if (get().diagnosing) return;
    set({
      diagnosing: true,
      diagnoseError: null,
      diagnoseProgress: { done: 0, total: 10, name: tx('准备体检 C 盘…', 'Preparing C: drive check…') },
    });
    try {
      const res = await api.diagnoseCDrive();
      set({ diagnose: res, diagnosing: false, diagnoseProgress: null, diagnoseError: null });
      void get().refreshDisks();
    } catch (e) {
      const msg = String(e);
      api.log(`diagnose failed: ${msg}`);
      set({ diagnosing: false, diagnoseProgress: null, diagnoseError: msg });
      get().toast_(tx(`C 盘体检失败：${msg}`, `C: drive check failed: ${msg}`));
    }
  },
  };
}
