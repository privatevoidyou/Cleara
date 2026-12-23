import type { DeepAgeFilter, DeepCleanItem, DeepScanResult, ScanItem, ScanResult } from '../types.ts';

function normRootPath(raw: string): string {
  let s = (raw || '').trim().replace(/\//g, '\\').toLowerCase();
  const star = s.indexOf('*');
  if (star >= 0) s = s.slice(0, star);
  while (s.length > 3 && s.endsWith('\\')) s = s.slice(0, -1);
  return s;
}

function splitQuickPaths(raw: string): string[] {
  if (!raw || raw === '—') return [];
  return raw
    .split(/[;；]/)
    .map((part) => (part.includes('→') ? part.split('→')[0] : part))
    .map(normRootPath)
    .filter((p) => p.length >= 4 && !p.includes(','));
}

function isPathCovered(path: string, roots: string[]): boolean {
  return roots.some((r) => path === r || (path.length > r.length && path.startsWith(`${r}\\`)));
}

/** 快速扫描 app 条目与深度清理 cache 条目的已知等价覆盖映射（深度扫描就绪后平滑交接，绝不重复计费） */
const QUICK_TO_DEEP_SUPERSEDE: Record<string, string[]> = {
  app_edge: ['deep_browser_cache'],
  app_chrome: ['deep_browser_cache'],
  app_firefox: ['deep_browser_cache'],
  app_brave: ['deep_browser_cache'],
  app_quark: ['deep_browser_cache'],
  app_wechat: ['deep_wechat_cache'],
  app_qq: ['deep_qq_cache'],
  app_feishu: ['deep_feishu_cache'],
  app_dingtalk: ['deep_dingtalk_cache'],
  app_vscode: ['deep_dev_cache', 'deep_vscode_cache'],
  app_npm: ['deep_dev_cache', 'deep_pkg_cache'],
  app_pip: ['deep_dev_cache', 'deep_pkg_cache'],
  app_yarn: ['deep_dev_cache', 'deep_pkg_cache'],
  app_pnpm: ['deep_dev_cache', 'deep_pkg_cache'],
  app_nvidia: ['deep_gpu_cache', 'deep_gpu_drivers'],
  app_amd: ['deep_gpu_cache', 'deep_gpu_drivers'],
  app_discord: ['deep_discord_cache'],
  app_telegram: ['deep_telegram_cache'],
};

/**
 * 渐进合一视图去重：
 * - 第 1 阶段（deepScan 尚未到达）：完整保留全部快速扫描条目，确保 2 秒内立即可看可清；
 * - 第 2 阶段（deepScan 已就绪）：保留全部系统垃圾（sys）、快捷方式（lnk）、卸载残留（reg）与自定义规则，
 *   将与深度清理重叠的软件缓存（app）与旧大文件（big）平滑交接给全盘深度清理卡片，彻底杜绝重复统计与重复清理。
 */
export function filterQuickItemsForUnified(
  quickItems: ScanItem[],
  deepScan: DeepScanResult | null,
): ScanItem[] {
  if (!deepScan || deepScan.items.length === 0) {
    return quickItems;
  }

  const deepIdList = deepScan.items.map((d) => d.id);
  const deepRoots: string[] = [];
  for (const d of deepScan.items) {
    if (d.readOnly) continue;
    for (const r of d.roots?.length ? d.roots : [d.path]) {
      const nr = normRootPath(r);
      if (nr.length >= 4) deepRoots.push(nr);
    }
  }

  return quickItems.filter((it) => {
    if (it.id.startsWith('custom_')) return true;
    if (it.cat === 'sys' || it.cat === 'lnk' || it.cat === 'reg') return true;
    // 深度清理已有按目录归组的 >= 200 MB 全盘大文件分区，隐藏旧版 500 MB 扁平大文件避免重复
    if (it.cat === 'big') return false;
    if (it.cat === 'app') {
      const candidates = QUICK_TO_DEEP_SUPERSEDE[it.id];
      if (
        candidates &&
        candidates.some((cid) => deepIdList.some((did) => did === cid || did.startsWith(`${cid}_`)))
      ) {
        return false;
      }
      const qPaths = splitQuickPaths(it.path);
      if (qPaths.length > 0 && qPaths.every((qp) => isPathCovered(qp, deepRoots))) {
        return false;
      }
    }
    return true;
  });
}

export function getVisibleQuickItems(
  scan: ScanResult | null,
  deepScan: DeepScanResult | null,
): ScanItem[] {
  if (!scan) return [];
  const raw = scan.categories
    .filter((c) => c.id === 'sys' || c.id === 'app' || c.id === 'lnk' || c.id === 'big')
    .flatMap((c) => c.items)
    .filter((it) => !it.pending);
  return filterQuickItemsForUnified(raw, deepScan);
}

export function deepItemEffectiveMb(it: DeepCleanItem, ageDays: DeepAgeFilter): { mb: number; files: number } {
  if ((it.kind === 'chat_media' || it.kind === 'ai_data') && it.ageBuckets) {
    const b = it.ageBuckets;
    const bytes =
      ageDays === 90
        ? b.d90Bytes
        : ageDays === 180
          ? b.d180Bytes
          : ageDays === 365
            ? b.d365Bytes
            : b.allBytes;
    const files =
      ageDays === 90
        ? b.d90Files
        : ageDays === 180
          ? b.d180Files
          : ageDays === 365
            ? b.d365Files
            : b.allFiles;
    return { mb: bytes / 1_048_576, files };
  }
  return { mb: it.mb, files: it.files };
}

export function computeUnifiedSummary(params: {
  scan: ScanResult | null;
  deepScan: DeepScanResult | null;
  checked: Record<string, boolean>;
  deepChecked: Record<string, boolean>;
  deepUnlocked: Record<string, boolean>;
  deepAgeDays: DeepAgeFilter;
}): {
  quickItems: ScanItem[];
  selectedQuickItems: ScanItem[];
  selectedDeepItems: DeepCleanItem[];
  totalCleanableMb: number;
  selectedMb: number;
  selectedCount: number;
  safeSelectableCount: number;
} {
  const { scan, deepScan, checked, deepChecked, deepUnlocked, deepAgeDays } = params;
  const quickItems = getVisibleQuickItems(scan, deepScan);
  const selectedQuickItems = quickItems.filter((it) => !!checked[it.id]);

  let totalCleanableMb = quickItems.reduce((s, it) => s + it.mb, 0);
  let selectedMb = selectedQuickItems.reduce((s, it) => s + it.mb, 0);
  let safeSelectableCount = quickItems.filter(
    (it) => it.defaultOn || it.risk === 'safe' || it.risk === 'suggest',
  ).length;

  const selectedDeepItems: DeepCleanItem[] = [];
  if (deepScan) {
    for (const it of deepScan.items) {
      const unlocked = !it.readOnly || !!deepUnlocked[it.id];
      const eff = deepItemEffectiveMb(it, deepAgeDays);
      if (unlocked && eff.files > 0) {
        totalCleanableMb += eff.mb;
      }
      if (!it.readOnly && it.kind === 'cache' && (it.risk === 'safe' || it.risk === 'suggest')) {
        safeSelectableCount += 1;
      }
      if (unlocked && deepChecked[it.id] && eff.files > 0 && eff.mb > 0) {
        selectedDeepItems.push(it);
        selectedMb += eff.mb;
      }
    }
  }

  return {
    quickItems,
    selectedQuickItems,
    selectedDeepItems,
    totalCleanableMb,
    selectedMb,
    selectedCount: selectedQuickItems.length + selectedDeepItems.length,
    safeSelectableCount,
  };
}
