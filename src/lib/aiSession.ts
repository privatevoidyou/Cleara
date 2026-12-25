import type { ChatEntry, PersistedChatMsg, Proposal, ScanItem, ScanResult } from '../types';

export const CHAT_COLLAPSED_KEY = 'cleaner.chatCollapsed';
export const MAX_PERSISTED_CHAT_MESSAGES = 40;
export const LOCKED_CATS = new Set(['reg']);

export const WELCOME_CHAT: ChatEntry = {
  id: 'welcome',
  role: 'ai',
  content:
    '你好！我可以帮你看哪些缓存放心删、为什么 C 盘满了，或者哪些不常用的软件可以安全卸载。我只提供建议，不会自动删改你电脑里的文件。',
};

/** 读取用户显式设置的 AI 侧栏折叠偏好；未手动切换过返回 null（供首次无 AI 自动折叠判定） */
export function readExplicitChatCollapsedPref(): boolean | null {
  try {
    if (typeof window === 'undefined') return null;
    const raw = window.localStorage.getItem(CHAT_COLLAPSED_KEY);
    if (raw === '1') return true;
    if (raw === '0') return false;
    return null;
  } catch {
    return null;
  }
}

export function writeExplicitChatCollapsedPref(collapsed: boolean): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(CHAT_COLLAPSED_KEY, collapsed ? '1' : '0');
    }
  } catch {
    /* ignore */
  }
}

/** 仅当用户从未手动展开/折叠过且当前未连接任何本机/云端 AI 时，自动温和折叠右侧 AI 栏 */
export function shouldAutoCollapseAiPanel(explicitPref: boolean | null, connected: boolean): boolean {
  return explicitPref === null && !connected;
}

/** 将前端对话记录转为可落盘的轻量结构（跳过欢迎语与流式占位、不存图片 Base64、上限 40 条） */
export function toPersistedChatMessages(chat: readonly ChatEntry[]): PersistedChatMsg[] {
  const out: PersistedChatMsg[] = [];
  for (const m of chat) {
    if (m.id === 'welcome' || m.streaming) continue;
    const content = m.content.trim();
    const imageCount = m.images?.length ?? m.imageCount ?? 0;
    const hasCards = (m.proposals?.length ?? 0) > 0 || (m.uninstallProposals?.length ?? 0) > 0;
    if (!content && imageCount === 0 && !hasCards) continue;
    out.push({
      id: m.id,
      role: m.role,
      content,
      tools: m.tools && m.tools.length > 0 ? m.tools.slice(0, 24) : [],
      model: m.model ?? '',
      imageCount,
      proposals: m.proposals && m.proposals.length > 0 ? m.proposals : [],
      uninstallProposals:
        m.uninstallProposals && m.uninstallProposals.length > 0 ? m.uninstallProposals : [],
      error: !!m.error,
    });
  }
  if (out.length > MAX_PERSISTED_CHAT_MESSAGES) {
    return out.slice(out.length - MAX_PERSISTED_CHAT_MESSAGES);
  }
  return out;
}

/** 从对话记录中删除单条非欢迎、非流式消息（始终保留顶部欢迎语） */
export function removeChatMessage(chat: readonly ChatEntry[], msgId: string): ChatEntry[] {
  if (!msgId || msgId === 'welcome') return [...chat];
  const next = chat.filter((m) => !(m.id === msgId && m.id !== 'welcome' && !m.streaming));
  return next.length > 0 ? next : [WELCOME_CHAT];
}

/** 重试失败/已中止的 AI 回复前，先移除该条失败回复及其紧邻的重复提问，避免对话里堆积红框和重复提问 */
export function removeChatTurnForRetry(chat: readonly ChatEntry[], aiMsgId: string): ChatEntry[] {
  const idx = chat.findIndex((m) => m.id === aiMsgId && m.role === 'ai' && !m.streaming);
  if (idx < 0) return [...chat];
  const dropIds = new Set<string>([aiMsgId]);
  if (idx > 0 && chat[idx - 1]?.role === 'me' && chat[idx - 1]?.id !== 'welcome') {
    dropIds.add(chat[idx - 1].id);
  }
  const next = chat.filter((m) => !dropIds.has(m.id));
  return next.length > 0 ? next : [WELCOME_CHAT];
}

/** 将落盘的轻量对话记录还原为前端 ChatEntry 列表（始终保留欢迎语在顶部） */
export function fromPersistedChatMessages(saved: readonly PersistedChatMsg[]): ChatEntry[] {
  if (!saved || saved.length === 0) return [WELCOME_CHAT];
  const entries: ChatEntry[] = [WELCOME_CHAT];
  for (const m of saved) {
    if (!m || m.id === 'welcome') continue;
    const role: 'me' | 'ai' = m.role === 'me' ? 'me' : 'ai';
    entries.push({
      id: m.id || `hist_${entries.length}`,
      role,
      content: m.content ?? '',
      imageCount: m.imageCount && m.imageCount > 0 ? m.imageCount : undefined,
      noForwardImages: (m.imageCount ?? 0) > 0 ? true : undefined,
      tools: m.tools && m.tools.length > 0 ? m.tools : undefined,
      model: m.model || undefined,
      proposals: m.proposals && m.proposals.length > 0 ? m.proposals : undefined,
      uninstallProposals:
        m.uninstallProposals && m.uninstallProposals.length > 0 ? m.uninstallProposals : undefined,
      error: !!m.error,
    });
  }
  return entries;
}

export function recalcScanTotals(scan: ScanResult): ScanResult {
  // 一键清理总计仅统计 sys / app / lnk（不包含独立页面「AI 推荐」），避免顶部数字与侧栏错位
  const junkItems = scan.categories
    .filter((c) => c.group === 1 && c.id !== 'agent' && !LOCKED_CATS.has(c.id))
    .flatMap((c) => c.items)
    .filter((it) => !it.pending);
  const totalMb = junkItems.reduce((s, it) => s + it.mb, 0);
  const defaultMb = junkItems.filter((it) => it.defaultOn).reduce((s, it) => s + it.mb, 0);
  return { ...scan, totalMb, defaultMb };
}

export function driveOfPath(path: string): string {
  const s = (path || '').trim();
  if (s.length >= 2 && /^[a-zA-Z]:/.test(s)) {
    return `${s[0].toUpperCase()}:`;
  }
  return '';
}

export function normalizeAgentDriveFilter(drive?: string | null): string {
  const raw = (drive || '').trim().replace(/[\\/]+$/, '').toUpperCase();
  if (!raw || raw === 'ALL') return 'ALL';
  if (/^[A-Z]:$/.test(raw)) return raw;
  if (/^[A-Z]$/.test(raw)) return `${raw}:`;
  return 'ALL';
}

export function filterAgentItemsByDrive<T extends { path: string }>(
  items: readonly T[],
  driveFilter: string,
): T[] {
  const norm = normalizeAgentDriveFilter(driveFilter);
  if (norm === 'ALL') return [...items];
  return items.filter((it) => driveOfPath(it.path) === norm);
}

export function collectAgentDrives(
  items: readonly Pick<ScanItem, 'path' | 'mb'>[],
): { drive: string; count: number; mb: number }[] {
  const map = new Map<string, { drive: string; count: number; mb: number }>();
  for (const it of items) {
    const drv = driveOfPath(it.path);
    if (!drv) continue;
    const cur = map.get(drv);
    if (cur) {
      cur.count += 1;
      cur.mb += it.mb;
    } else {
      map.set(drv, { drive: drv, count: 1, mb: it.mb });
    }
  }
  return Array.from(map.values()).sort((a, b) => a.drive.localeCompare(b.drive));
}

export function resolveAutoAgentDriveFilter(
  focusDrives: readonly string[] | undefined,
  proposals: readonly Pick<Proposal, 'path'>[],
  currentFilter: string,
): string {
  const normFocus = (focusDrives ?? [])
    .map((d) => normalizeAgentDriveFilter(d))
    .filter((d) => d !== 'ALL');
  if (normFocus.length === 1) {
    return normFocus[0];
  }
  if (normFocus.length > 1) {
    return 'ALL';
  }
  const normCur = normalizeAgentDriveFilter(currentFilter);
  if (proposals.length === 0) return normCur;
  const propDrives = Array.from(
    new Set(proposals.map((p) => driveOfPath(p.path)).filter((d) => d.length === 2)),
  );
  if (normCur !== 'ALL' && !propDrives.includes(normCur)) {
    return propDrives.length === 1 ? propDrives[0] : 'ALL';
  }
  return normCur;
}

export function mergeProposalsIntoScan(
  curScan: ScanResult | null,
  curChecked: Record<string, boolean>,
  proposals: Proposal[],
): { scan: ScanResult; checked: Record<string, boolean>; addedCount: number } {
  const baseScan: ScanResult = curScan ?? {
    categories: [],
    totalMb: 0,
    defaultMb: 0,
    elapsedMs: 0,
    scannedPaths: 0,
    truncated: false,
  };
  const existing = baseScan.categories.find((c) => c.id === 'agent')?.items ?? [];
  const checked = { ...curChecked };
  const existingByPath = new Map<string, ScanItem>();
  for (const it of existing) {
    existingByPath.set(it.path.toLowerCase(), it);
  }
  const freshBatch: ScanItem[] = [];
  const freshPathSet = new Set<string>();
  let addedCount = 0;

  for (const p of proposals) {
    const key = p.path.toLowerCase();
    const freshItem: ScanItem = {
      id: p.id,
      cat: 'agent',
      name: p.name,
      tot: p.tot,
      mb: p.mb,
      files: p.files,
      risk: p.risk,
      path: p.path,
      acc: '—',
      lock: '展开后实时检测',
      why: p.why,
      defaultOn: false,
      pending: false,
      source: 'agent' as const,
    };
    const prev = existingByPath.get(key);
    if (prev) {
      // 后端同路径覆盖了新 ID，前端同步更新为最新 ID 与体积，避免清理时快照 ID 失配报错
      if (prev.id !== p.id) {
        delete checked[prev.id];
      }
    } else if (!freshPathSet.has(key)) {
      addedCount += 1;
    }
    if (freshPathSet.has(key)) {
      const idx = freshBatch.findIndex((x) => x.path.toLowerCase() === key);
      if (idx >= 0) freshBatch[idx] = freshItem;
    } else {
      freshPathSet.add(key);
      freshBatch.push(freshItem);
    }
    delete checked[p.id];
  }
  // 本轮新推荐置顶展示，历史其他盘建议顺延在后，避免新结果被埋在旧列表底部
  const remainingOld = existing
    .filter((it) => !freshPathSet.has(it.path.toLowerCase()))
    .map((it) => ({ ...it }));
  const merged = [...freshBatch, ...remainingOld];
  const agentCat = {
    id: 'agent',
    name: 'AI 推荐',
    icon: 'spark',
    group: 1,
    items: merged,
  };
  const rest = baseScan.categories.filter((c) => c.id !== 'agent');
  const idx = rest.findIndex((c) => c.group === 2);
  const categories =
    idx >= 0 ? [...rest.slice(0, idx), agentCat, ...rest.slice(idx)] : [...rest, agentCat];
  return { scan: recalcScanTotals({ ...baseScan, categories }), checked, addedCount };
}

/**
 * 按后端实盘复检结果权威同步左侧「AI 推荐」列表：
 * - 自动移除已在空间清理或外部清理中清空的重合项
 * - 实时刷新部分缩减项的剩余体积与文件数
 * - 同步清理已被移除项的勾选状态，保持保留项原有勾选不丢失
 */
export function syncAgentProposalsInScan(
  curScan: ScanResult | null,
  curChecked: Record<string, boolean>,
  syncedProposals: readonly Proposal[],
): {
  scan: ScanResult | null;
  checked: Record<string, boolean>;
  removedCount: number;
  updatedCount: number;
} {
  if (!curScan && syncedProposals.length === 0) {
    return { scan: curScan, checked: curChecked, removedCount: 0, updatedCount: 0 };
  }
  const baseScan: ScanResult = curScan ?? {
    categories: [],
    totalMb: 0,
    defaultMb: 0,
    elapsedMs: 0,
    scannedPaths: 0,
    truncated: false,
  };
  const prevAgentItems = baseScan.categories.find((c) => c.id === 'agent')?.items ?? [];
  const prevById = new Map(prevAgentItems.map((it) => [it.id, it]));
  const nextIds = new Set(syncedProposals.map((p) => p.id));
  const checked = { ...curChecked };

  let removedCount = 0;
  for (const prev of prevAgentItems) {
    if (!nextIds.has(prev.id)) {
      removedCount += 1;
      delete checked[prev.id];
    }
  }

  let updatedCount = 0;
  const nextItems: ScanItem[] = syncedProposals.map((p) => {
    const prev = prevById.get(p.id);
    if (prev && (prev.files !== p.files || Math.abs(prev.mb - p.mb) > 0.05)) {
      updatedCount += 1;
    }
    return {
      id: p.id,
      cat: 'agent',
      name: p.name,
      tot: p.tot,
      mb: p.mb,
      files: p.files,
      risk: p.risk,
      path: p.path,
      acc: prev?.acc ?? '—',
      lock: prev?.lock ?? '展开后实时检测',
      why: p.why,
      defaultOn: false,
      pending: false,
      source: 'agent' as const,
    };
  });

  const rest = baseScan.categories.filter((c) => c.id !== 'agent');
  if (nextItems.length === 0) {
    return {
      scan: recalcScanTotals({ ...baseScan, categories: rest }),
      checked,
      removedCount,
      updatedCount,
    };
  }
  const agentCat = {
    id: 'agent',
    name: 'AI 推荐',
    icon: 'spark',
    group: 1,
    items: nextItems,
  };
  const idx = rest.findIndex((c) => c.group === 2);
  const categories =
    idx >= 0 ? [...rest.slice(0, idx), agentCat, ...rest.slice(idx)] : [...rest, agentCat];
  return {
    scan: recalcScanTotals({ ...baseScan, categories }),
    checked,
    removedCount,
    updatedCount,
  };
}

/** 从当前扫描结果中移除核对阶段发现已为空（0 文件）的条目，避免幽灵条目残留或反复弹空清理提示 */
export function pruneEmptyItemsFromScan(
  curScan: ScanResult | null,
  curChecked: Record<string, boolean>,
  emptyIds: readonly string[],
): { scan: ScanResult | null; checked: Record<string, boolean>; removedCount: number } {
  if (!curScan || emptyIds.length === 0) {
    return { scan: curScan, checked: curChecked, removedCount: 0 };
  }
  const emptySet = new Set(emptyIds);
  const checked = { ...curChecked };
  let removedCount = 0;
  const nextCats = curScan.categories
    .map((c) => {
      if (LOCKED_CATS.has(c.id)) return c;
      const kept = c.items.filter((it) => {
        if (emptySet.has(it.id)) {
          removedCount += 1;
          delete checked[it.id];
          return false;
        }
        return true;
      });
      return kept.length === c.items.length ? c : { ...c, items: kept };
    })
    .filter((c) => !(c.id === 'agent' && c.items.length === 0));
  if (removedCount === 0) {
    return { scan: curScan, checked: curChecked, removedCount: 0 };
  }
  return {
    scan: recalcScanTotals({ ...curScan, categories: nextCats }),
    checked,
    removedCount,
  };
}
