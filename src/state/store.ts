import { create } from 'zustand';
import { api } from '../api';
import { resolveProviderModelControls, sanitizeEffortForLevels } from '../lib/aiModels';
import { applySkinToRoot, normalizeTheme, SKIN_ORDER, SKINS } from '../lib/skins';
import {
  type AgentInfo,
  type AppInfo,
  type ChatMsg,
  type ChatStreamEvent,
  type CleanItemStat,
  type CleanProgress,
  type DeepAgeFilter,
  type DeepCleanItem,
  type DeepScanResult,
  type DiskDiagnoseResult,
  type DiskInfo,
  fmtBytes,
  fmtSize,
  type JobItem,
  type JournalEntry,
  type LastCleanSummary,
  type MemStatus,
  type ModelInfo,
  type NavSection,
  type Plan,
  type PlanProgress,
  type Proposal,
  type ScanItem,
  type ScanProgress,
  type ScanResult,
  type Settings,
  type SettingsTab,
  type ThemeId,
  type UninstallProposal,
  type UpdateCheckResult,
  type UpdateProgress,
} from '../types';

export const OLLAMA_URL = 'http://127.0.0.1:11434/v1';
export const LMSTUDIO_URL = 'http://127.0.0.1:1234/v1';
export const MAGPIE_URL = 'http://127.0.0.1:3425/v1';
export const CCSWITCH_URL = 'http://127.0.0.1:15721/v1';

export interface ActiveProvider {
  id:
    | 'antigravity'
    | 'codex'
    | 'claude'
    | 'opencode'
    | 'workbuddy'
    | 'magpie'
    | 'ccswitch'
    | 'ollama'
    | 'lmstudio'
    | 'custom'
    | 'offline'
    | 'none';
  kind: 'http' | 'cli' | 'none';
  label: string;
  connected: boolean;
  endpoint: string;
}

function isLocalHttpEndpoint(ep: string): boolean {
  const low = ep.trim().toLowerCase();
  return (
    low.startsWith('http://127.0.0.1') ||
    low.startsWith('http://localhost') ||
    low.startsWith('http://[::1]')
  );
}

/** 与后端 agents::resolve_provider 顺位一致：Antigravity CLI → Codex → Claude → OpenCode → WorkBuddy → Magpie → CC Switch → Ollama → LM Studio → 已配云模型 */
export function resolveActiveProvider(
  settings:
    | (Pick<Settings, 'mode' | 'baseUrl'> &
        Partial<Pick<Settings, 'apiKey' | 'hasApiKey' | 'clearApiKey'>>)
    | null,
  agents: AgentInfo[],
): ActiveProvider {
  const rawMode = (settings?.mode as string | undefined) ?? 'auto';
  const known = new Set([
    'auto',
    'antigravity',
    'codex',
    'claude',
    'opencode',
    'workbuddy',
    'magpie',
    'ccswitch',
    'ollama',
    'lmstudio',
    'custom',
    'offline',
  ]);
  const mode = known.has(rawMode) ? rawMode : settings?.baseUrl?.trim() ? 'custom' : 'auto';
  const findAgent = (id: string) => agents.find((a) => a.id === id);
  const has = (id: string) => !!findAgent(id)?.found;
  if (mode === 'offline') {
    return { id: 'offline', kind: 'none', label: '已离线', connected: false, endpoint: '' };
  }
  if (mode === 'antigravity') {
    return {
      id: 'antigravity',
      kind: 'cli',
      label: 'Antigravity',
      connected: has('antigravity'),
      endpoint: '',
    };
  }
  if (mode === 'opencode') {
    return {
      id: 'opencode',
      kind: 'cli',
      label: 'OpenCode',
      connected: has('opencode'),
      endpoint: '',
    };
  }
  if (mode === 'magpie') {
    const defEp = findAgent('magpie')?.endpoint || MAGPIE_URL;
    const ep = settings?.baseUrl?.trim() || defEp;
    return {
      id: 'magpie',
      kind: 'http',
      label: 'Magpie',
      connected: has('magpie') || ep !== defEp,
      endpoint: ep,
    };
  }
  if (mode === 'ccswitch') {
    const defEp = findAgent('ccswitch')?.endpoint || CCSWITCH_URL;
    const ep = settings?.baseUrl?.trim() || defEp;
    return {
      id: 'ccswitch',
      kind: 'http',
      label: 'CC Switch',
      connected: has('ccswitch') || ep !== defEp,
      endpoint: ep,
    };
  }
  if (mode === 'ollama') {
    const ep = settings?.baseUrl?.trim() || OLLAMA_URL;
    return { id: 'ollama', kind: 'http', label: 'Ollama', connected: has('ollama') || ep !== OLLAMA_URL, endpoint: ep };
  }
  if (mode === 'lmstudio') {
    const ep = settings?.baseUrl?.trim() || LMSTUDIO_URL;
    return {
      id: 'lmstudio',
      kind: 'http',
      label: 'LM Studio',
      connected: has('lmstudio') || ep !== LMSTUDIO_URL,
      endpoint: ep,
    };
  }
  if (mode === 'codex') {
    return { id: 'codex', kind: 'cli', label: 'Codex', connected: has('codex'), endpoint: '' };
  }
  if (mode === 'claude') {
    return { id: 'claude', kind: 'cli', label: 'Claude', connected: has('claude'), endpoint: '' };
  }
  if (mode === 'workbuddy') {
    return {
      id: 'workbuddy',
      kind: 'cli',
      label: 'WorkBuddy',
      connected: has('workbuddy'),
      endpoint: '',
    };
  }
  const hasCustomKey =
    !!settings?.apiKey?.trim() || (!!settings?.hasApiKey && !settings?.clearApiKey);
  if (mode === 'custom') {
    const ep = settings?.baseUrl?.trim() || '';
    const low = ep.toLowerCase();
    const label = low.includes('volces.com')
      ? '豆包 (火山方舟)'
      : low.includes('siliconflow')
        ? '硅基流动'
        : low.includes('deepseek')
          ? 'DeepSeek'
          : low.includes('dashscope')
            ? '通义千问'
            : low.includes('bigmodel.cn')
              ? '智谱 GLM'
              : low.includes('moonshot')
                ? 'Kimi'
                : low.includes('minimaxi')
                  ? 'MiniMax'
                  : low.includes('openrouter')
                    ? 'OpenRouter'
                    : '云端模型';
    const connected = !!ep && (isLocalHttpEndpoint(ep) || hasCustomKey);
    return { id: 'custom', kind: 'http', label, connected, endpoint: ep };
  }
  if (has('antigravity')) {
    return { id: 'antigravity', kind: 'cli', label: 'Antigravity', connected: true, endpoint: '' };
  }
  if (has('codex')) {
    return { id: 'codex', kind: 'cli', label: 'Codex', connected: true, endpoint: '' };
  }
  if (has('claude')) {
    return { id: 'claude', kind: 'cli', label: 'Claude', connected: true, endpoint: '' };
  }
  if (has('opencode')) {
    return { id: 'opencode', kind: 'cli', label: 'OpenCode', connected: true, endpoint: '' };
  }
  if (has('workbuddy')) {
    return { id: 'workbuddy', kind: 'cli', label: 'WorkBuddy', connected: true, endpoint: '' };
  }
  if (has('magpie')) {
    const ep = findAgent('magpie')?.endpoint || MAGPIE_URL;
    return { id: 'magpie', kind: 'http', label: 'Magpie', connected: true, endpoint: ep };
  }
  if (has('ccswitch')) {
    const ep = findAgent('ccswitch')?.endpoint || CCSWITCH_URL;
    return { id: 'ccswitch', kind: 'http', label: 'CC Switch', connected: true, endpoint: ep };
  }
  if (has('ollama')) {
    return { id: 'ollama', kind: 'http', label: 'Ollama', connected: true, endpoint: OLLAMA_URL };
  }
  if (has('lmstudio')) {
    return { id: 'lmstudio', kind: 'http', label: 'LM Studio', connected: true, endpoint: LMSTUDIO_URL };
  }
  const ep = settings?.baseUrl?.trim() || '';
  if (ep && (isLocalHttpEndpoint(ep) || hasCustomKey)) {
    return { id: 'custom', kind: 'http', label: '云端模型', connected: true, endpoint: ep };
  }
  return { id: 'none', kind: 'none', label: '未连接', connected: false, endpoint: '' };
}

export function providerSupportsImages(prov: {
  id: string;
  kind: string;
  connected: boolean;
}): boolean {
  if (!prov.connected) return false;
  return prov.kind === 'http' || prov.id === 'codex';
}

function recalcScanTotals(scan: ScanResult): ScanResult {
  // 一键清理总计仅统计 sys / app / lnk（不包含独立页面「AI 推荐」），避免顶部数字与侧栏错位
  const junkItems = scan.categories
    .filter((c) => c.group === 1 && c.id !== 'agent' && !LOCKED_CATS.has(c.id))
    .flatMap((c) => c.items)
    .filter((it) => !it.pending);
  const totalMb = junkItems.reduce((s, it) => s + it.mb, 0);
  const defaultMb = junkItems.filter((it) => it.defaultOn).reduce((s, it) => s + it.mb, 0);
  return { ...scan, totalMb, defaultMb };
}

function mergeProposalsIntoScan(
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
  const merged = existing.map((it) => ({ ...it }));
  const indexByPath = new Map<string, number>();
  merged.forEach((x, idx) => indexByPath.set(x.path.toLowerCase(), idx));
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
    const hitIdx = indexByPath.get(key);
    if (hitIdx !== undefined) {
      // 后端同路径覆盖了新 ID，前端同步更新为最新 ID 与体积，避免清理时快照 ID 失配报错
      const oldId = merged[hitIdx].id;
      if (oldId !== p.id) {
        delete checked[oldId];
      }
      merged[hitIdx] = freshItem;
    } else {
      indexByPath.set(key, merged.length);
      merged.push(freshItem);
      addedCount += 1;
    }
    delete checked[p.id];
  }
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

export interface ChatEntry {
  id: string;
  role: 'me' | 'ai';
  content: string;
  images?: string[];
  /** 离线/不支持图片的提供商或切换端点前的截图，绝不自动转发给后续新端点 */
  noForwardImages?: boolean;
  tools?: string[];
  model?: string;
  proposals?: Proposal[];
  uninstallProposals?: UninstallProposal[];
  extractNote?: string;
  extractReasons?: string[];
  suggestApps?: boolean;
  streaming?: boolean;
  error?: boolean;
}

interface State {
  scene: 'idle' | 'scan' | 'result' | 'settings';
  settingsTab: SettingsTab;
  cat: NavSection;
  scan: ScanResult | null;
  progress: ScanProgress;
  scanning: boolean;
  deepScan: DeepScanResult | null;
  deepScanning: boolean;
  deepProgress: ScanProgress;
  deepError: string | null;
  deepChecked: Record<string, boolean>;
  deepUnlocked: Record<string, boolean>;
  deepAgeDays: DeepAgeFilter;
  deepDeleteMode: 'recycle' | 'permanent';
  cleanSource: 'quick' | 'agent' | 'deep';
  checked: Record<string, boolean>;
  open: Record<string, boolean>;
  settings: Settings | null;
  theme: ThemeId;
  agents: AgentInfo[];
  models: ModelInfo[];
  disks: DiskInfo[];
  mem: MemStatus | null;
  apps: AppInfo[];
  diagnose: DiskDiagnoseResult | null;
  diagnosing: boolean;
  diagnoseProgress: ScanProgress | null;
  diagnoseError: string | null;
  chat: ChatEntry[];
  sending: boolean;
  activeChatReqId: string | null;
  extractingMsgId: string | null;
  activeTool: string | null;
  activeStatus: string | null;
  unreadProposals: number;
  chatCollapsed: boolean;
  sheet: boolean;
  pendingQueuedItems: ScanItem[] | null;
  planning: boolean;
  planProgress: PlanProgress | null;
  plan: Plan | null;
  cleaning: boolean;
  cleanCancelling: boolean;
  cleanProgress: CleanProgress | null;
  cleanQueuedIds: string[];
  cleanActiveId: string | null;
  cleanDoneIds: string[];
  cleanItemStats: Record<string, CleanItemStat>;
  lastClean: LastCleanSummary | null;
  isElevated: boolean;
  appVersion: string;
  updateInfo: UpdateCheckResult | null;
  checkingUpdate: boolean;
  applyingUpdate: boolean;
  updateProg: UpdateProgress | null;
  updateErr: string | null;
  lastUpdateCheckAt: number;
  journal: JournalEntry[];
  toast: string | null;
  error: string | null;

  init: () => Promise<void>;
  relaunchAdmin: () => Promise<void>;
  checkForUpdates: (opts?: { silent?: boolean; mirrorOverride?: string }) => Promise<UpdateCheckResult | null>;
  applyUpdate: (mirrorOverride?: string) => Promise<void>;
  maybeAutoCheckUpdates: () => Promise<void>;
  refreshDisks: () => Promise<void>;
  refreshMem: () => Promise<void>;
  refreshApps: () => Promise<void>;
  runDiagnose: () => Promise<void>;
  startScan: () => Promise<void>;
  startDeepScan: () => Promise<void>;
  toggleDeep: (id: string) => void;
  toggleDeepUnlock: (id: string) => void;
  toggleAllDeepVisible: (ids: string[], on: boolean) => void;
  selectDeepSafeOnly: (scopeDrive?: string) => void;
  selectAgentSafeOnly: () => void;
  clearDeepChecked: () => void;
  setDeepAgeDays: (days: DeepAgeFilter) => void;
  setDeepDeleteMode: (mode: 'recycle' | 'permanent') => void;
  openDeepConfirm: (modeOverride?: 'recycle' | 'permanent') => Promise<void>;
  setCat: (c: NavSection) => void;
  toggle: (id: string) => void;
  toggleAllInCat: (catId: string, on: boolean) => void;
  toggleOpen: (id: string) => void;
  resetDefault: () => void;
  setSheet: (v: boolean) => void;
  cancelPlan: () => void;
  openConfirm: (modeOverride?: 'recycle' | 'permanent') => Promise<void>;
  replanAfterCloseApps: () => Promise<void>;
  switchPlanDeleteMode: (mode: 'recycle' | 'permanent') => Promise<void>;
  replanPendingAsRecycle: () => Promise<void>;
  handleCleanProgress: (p: CleanProgress) => void;
  startClean: (acknowledged: boolean) => Promise<void>;
  cancelClean: () => void;
  loadJournal: () => Promise<void>;
  clearJournal: () => Promise<void>;
  showSettings: (v: boolean, tab?: SettingsTab) => void;
  handleStreamEvent: (ev: ChatStreamEvent) => void;
  sendChat: (text: string, images?: string[]) => Promise<void>;
  stopChat: () => void;
  clearChat: () => void;
  setChatCollapsed: (v: boolean) => void;
  toggleChatCollapsed: () => void;
  extractProposalsForMessage: (msgId: string) => Promise<void>;
  clearAgentProposals: () => void;
  saveSettings: (s: Settings) => Promise<Settings>;
  setTheme: (t: ThemeId) => Promise<void>;
  cycleTheme: () => Promise<void>;
  refreshAgents: () => Promise<void>;
  refreshModels: () => Promise<void>;
  setModel: (id: string) => Promise<void>;
  setEffort: (e: string) => Promise<void>;
  toast_: (t: string) => void;
  clearToast: () => void;
}

export const LOCKED_CATS = new Set(['reg']);
export const QUICK_CLEAN_CATS = new Set<string>(['sys', 'app', 'lnk', 'big']);
export const CLEAN_LIST_CATS = new Set<NavSection>(['sys', 'app', 'lnk', 'agent', 'big']);
const TOOL_CATS = new Set<NavSection>(['deep', 'diagnose', 'booster', 'apps', 'startup']);

export function normalizeNavCat(c: NavSection): NavSection {
  if (c === 'app' || c === 'lnk' || c === 'reg' || c === 'big') return 'sys';
  return c;
}

/** 根据深度清理时间筛选（全部 / 90天 / 180天 / 365天）计算单条目的实时展示体积与文件数 */
export function deepItemMetrics(
  item: DeepCleanItem,
  ageDays: DeepAgeFilter,
): { bytes: number; mb: number; files: number; sizeText: string } {
  if ((item.kind === 'chat_media' || item.kind === 'ai_data') && item.ageBuckets) {
    const b = item.ageBuckets;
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
    const mb = bytes / 1_048_576;
    return { bytes, mb, files, sizeText: fmtSize(mb) };
  }
  const bytes = Math.round(item.mb * 1_048_576);
  return { bytes, mb: item.mb, files: item.files, sizeText: item.tot };
}

function recalcDeepTotals(ds: DeepScanResult): DeepScanResult {
  const driveMap = new Map(
    ds.drives.map((d) => [
      d.drive.toUpperCase(),
      { ...d, cleanableMb: 0, safeMb: 0, mediaMb: 0, bigMb: 0, protectedDbMb: 0, itemCount: 0 },
    ]),
  );
  const groupMap = new Map(
    ds.groups.map((g) => [g.id, { ...g, cleanableMb: 0, protectedDbMb: 0, itemCount: 0 }]),
  );
  let totalCleanableMb = 0;
  let safeCacheMb = 0;
  let chatMediaMb = 0;
  let bigFilesMb = 0;
  let protectedDbMb = 0;
  for (const it of ds.items) {
    if (it.readOnly) {
      protectedDbMb += it.mb;
    } else {
      totalCleanableMb += it.mb;
      if (
        it.kind === 'chat_media' ||
        it.kind === 'chat_db' ||
        it.kind === 'ai_data' ||
        it.kind === 'model_cache' ||
        it.kind === 'web_data'
      )
        chatMediaMb += it.mb;
      else if (it.kind === 'big_file' || it.kind === 'installer') bigFilesMb += it.mb;
      else safeCacheMb += it.mb;
    }
    const dm = driveMap.get(it.drive.toUpperCase());
    if (dm) {
      dm.itemCount += 1;
      if (it.readOnly) dm.protectedDbMb += it.mb;
      else {
        dm.cleanableMb += it.mb;
        if (
          it.kind === 'chat_media' ||
          it.kind === 'chat_db' ||
          it.kind === 'ai_data' ||
          it.kind === 'model_cache' ||
          it.kind === 'web_data'
        )
          dm.mediaMb += it.mb;
        else if (it.kind === 'big_file' || it.kind === 'installer') dm.bigMb += it.mb;
        else dm.safeMb += it.mb;
      }
    }
    const gm = groupMap.get(it.group);
    if (gm) {
      gm.itemCount += 1;
      if (it.readOnly) gm.protectedDbMb += it.mb;
      else gm.cleanableMb += it.mb;
    }
  }
  return {
    ...ds,
    drives: ds.drives.map((d) => driveMap.get(d.drive.toUpperCase()) ?? d),
    groups: ds.groups.map((g) => groupMap.get(g.id) ?? g),
    totalCleanableMb,
    safeCacheMb,
    chatMediaMb,
    bigFilesMb,
    protectedDbMb,
  };
}

/** 计算清理动画中单个条目已消减的展示体积（MB），保证条目与顶部数字平滑同步递减 */
export function itemCleanedMb(
  item: ScanItem,
  doneSet: Set<string>,
  stat?: CleanItemStat,
): number {
  if (doneSet.has(item.id)) return item.mb;
  if (!stat) return 0;
  const byBytes = stat.freedBytes / 1_048_576;
  const byRatio = stat.totalFiles > 0 ? item.mb * (stat.doneFiles / stat.totalFiles) : 0;
  return Math.min(item.mb, Math.max(byBytes, byRatio));
}

const ROW_EXIT_MS = 380;
const CAT_FOLLOW_DELAY_MS = 260;

function defaultChecked(scan: ScanResult | null): Record<string, boolean> {
  const m: Record<string, boolean> = {};
  if (!scan) return m;
  for (const c of scan.categories) {
    if (LOCKED_CATS.has(c.id)) continue;
    for (const i of c.items) {
      if (i.defaultOn && !i.pending) m[i.id] = true;
    }
  }
  return m;
}

function collectCheckedItems(
  s: {
    scan: ScanResult | null;
    checked: Record<string, boolean>;
  },
  scope: 'quick' | 'agent' = 'quick',
): ScanItem[] {
  const out: ScanItem[] = [];
  if (!s.scan) return out;
  for (const c of s.scan.categories) {
    if (LOCKED_CATS.has(c.id)) continue;
    if (scope === 'agent' && c.id !== 'agent') continue;
    if (scope === 'quick' && !QUICK_CLEAN_CATS.has(c.id)) continue;
    for (const i of c.items) {
      if (s.checked[i.id] && !i.pending) {
        out.push(i);
      }
    }
  }
  return out;
}

/** 勾选了回收站、大文件、AI 推荐、谨慎项或非默认推荐项（含自定义规则）时必须弹确认窗 */
function itemRequiresConfirm(item: ScanItem): boolean {
  return (
    item.id === 'sys_recycle' ||
    item.cat === 'big' ||
    item.cat === 'agent' ||
    item.source === 'agent' ||
    item.risk === 'caution' ||
    item.risk === 'ban' ||
    !item.defaultOn
  );
}

let toastTimer: number | undefined;
let catFollowTimer: number | undefined;
let scanSeq = 0;
let deepScanSeq = 0;
let agentGen = 0;
let planSeq = 0;
let cleanSeq = 0;
let modelsSeq = 0;
let themeSeq = 0;
let modelPrefSeq = 0;
let effortPrefSeq = 0;
let chatSeq = 0;
let extractSeq = 0;
let cleaningLock = false;
let userPickedCatDuringClean = false;
let lastAutoUpdateFailAt = 0;

const WELCOME_CHAT: ChatEntry = {
  id: 'welcome',
  role: 'ai',
  content:
    '你好！我可以帮你看哪些缓存放心删、为什么 C 盘满了，或者哪些不常用的软件可以安全卸载。我只提供建议，不会自动删改你电脑里的文件。',
};

export const useStore = create<State>((set, get) => ({
  scene: 'idle',
  settingsTab: 'appearance',
  cat: 'sys',
  scan: null,
  progress: { done: 0, total: 1, name: '' },
  scanning: false,
  deepScan: null,
  deepScanning: false,
  deepProgress: { done: 0, total: 1, name: '' },
  deepError: null,
  deepChecked: {},
  deepUnlocked: {},
  deepAgeDays: 0,
  deepDeleteMode: 'recycle',
  cleanSource: 'quick',
  checked: {},
  open: {},
  settings: null,
  theme: 'frost-light',
  agents: [],
  models: [],
  disks: [],
  mem: null,
  apps: [],
  diagnose: null,
  diagnosing: false,
  diagnoseProgress: null,
  diagnoseError: null,
  chat: [WELCOME_CHAT],
  sending: false,
  activeChatReqId: null,
  extractingMsgId: null,
  activeTool: null,
  activeStatus: null,
  unreadProposals: 0,
  chatCollapsed: (() => {
    try {
      return typeof window !== 'undefined' && window.localStorage.getItem('cleaner.chatCollapsed') === '1';
    } catch {
      return false;
    }
  })(),
  sheet: false,
  pendingQueuedItems: null,
  planning: false,
  planProgress: null,
  plan: null,
  cleaning: false,
  cleanCancelling: false,
  cleanProgress: null,
  cleanQueuedIds: [],
  cleanActiveId: null,
  cleanDoneIds: [],
  cleanItemStats: {},
  lastClean: null,
  isElevated: false,
  appVersion: '0.7.4',
  updateInfo: null,
  checkingUpdate: false,
  applyingUpdate: false,
  updateProg: null,
  updateErr: null,
  lastUpdateCheckAt: 0,
  journal: [],
  toast: null,
  error: null,

  async init() {
    try {
      const [settings, disks, isElevated, appMeta] = await Promise.all([
        api.getSettings(),
        api.disks().catch(() => [] as DiskInfo[]),
        api.isElevated().catch(() => false),
        api.getAppMeta().catch(() => ({ version: '0.7.4', justUpdated: false, installKind: 'portable' })),
      ]);
      const theme = normalizeTheme(settings.theme);
      applySkinToRoot(theme);
      set({
        settings: {
          ...settings,
          customRules: settings.customRules ?? [],
          autoCheckUpdates: settings.autoCheckUpdates ?? true,
          lastUpdateCheckAt: settings.lastUpdateCheckAt ?? 0,
          theme,
        },
        deepDeleteMode: settings.deleteMode === 'permanent' ? 'permanent' : 'recycle',
        theme,
        disks,
        isElevated,
        appVersion: appMeta.version || '0.7.4',
        lastUpdateCheckAt: settings.lastUpdateCheckAt ?? 0,
      });
      if (appMeta.justUpdated) {
        get().toast_(`已成功升级至 Cleara v${appMeta.version}`);
      }
    } catch (e) {
      api.log(`init failed: ${String(e)}`);
      applySkinToRoot('frost-light');
      set({
        settings: {
          mode: 'auto',
          baseUrl: '',
          apiKey: '',
          hasApiKey: false,
          apiKeyHint: '',
          model: '',
          reasoningEffort: '',
          deleteMode: 'permanent',
          theme: 'frost-light',
          redactPaths: true,
          scanBigFiles: true,
          minimizeToTray: true,
          updateMirrorUrl: '',
          autoCheckUpdates: true,
          lastUpdateCheckAt: 0,
          whitelist: [],
          customRules: [],
        },
        theme: 'frost-light',
      });
      get().toast_('初始化配置失败，已使用默认设置');
    }
    api
      .detectAgents()
      .then((agents) => {
        set({ agents });
        void get().refreshModels();
      })
      .catch(() => {});
    api.listInstalledApps().then((apps) => set({ apps })).catch(() => {});
  },

  async relaunchAdmin() {
    try {
      await api.relaunchAsAdmin();
    } catch (e) {
      const msg = String(e);
      get().toast_(msg.includes('开发模式') ? msg : '已取消管理员授权');
    }
  },

  async checkForUpdates(opts) {
    const silent = !!opts?.silent;
    if (get().checkingUpdate || get().applyingUpdate) return null;
    set({
      checkingUpdate: true,
      updateErr: silent ? get().updateErr : null,
      updateProg: silent ? get().updateProg : null,
    });
    try {
      const mirror = opts?.mirrorOverride?.trim() || get().settings?.updateMirrorUrl?.trim() || undefined;
      const res = await api.checkUpdate(mirror);
      const nowSec = Math.floor(Date.now() / 1000);
      const prevSettings = get().settings;
      set({
        updateInfo: res,
        updateErr: null,
        lastUpdateCheckAt: nowSec,
        appVersion: res.currentVersion || get().appVersion,
        settings: prevSettings ? { ...prevSettings, lastUpdateCheckAt: nowSec } : prevSettings,
      });
      if (res.hasUpdate) {
        get().toast_(
          silent
            ? `发现新版本 ${res.tag}，点击右上角「新版 ${res.tag}」即可一键升级`
            : `发现新版本 ${res.tag}（${res.sourceLabel}）`,
        );
      } else if (!silent) {
        get().toast_(`当前已是最新版本 v${res.currentVersion}`);
      }
      return res;
    } catch (e) {
      if (!silent) {
        set({ updateErr: String(e) });
      } else {
        lastAutoUpdateFailAt = Math.floor(Date.now() / 1000);
        api.log(`auto check update skipped/failed: ${String(e)}`);
      }
      return null;
    } finally {
      set({ checkingUpdate: false });
    }
  },

  async applyUpdate(mirrorOverride) {
    const info = get().updateInfo;
    if (!info || !info.downloadUrl || get().applyingUpdate) return;
    set({
      applyingUpdate: true,
      updateErr: null,
      updateProg: { phase: 'downloading', downloadedBytes: 0, totalBytes: info.sizeBytes, percent: 0 },
    });
    try {
      const res = await api.downloadAndApplyUpdate({
        downloadUrl: info.downloadUrl,
        expectedSha256: info.sha256,
        fileName: info.fileName,
        installKind: info.installKind,
        mirrorOverride: mirrorOverride?.trim() || get().settings?.updateMirrorUrl?.trim() || undefined,
      });
      get().toast_(res.message);
    } catch (e) {
      set({ updateErr: String(e), updateProg: null });
    } finally {
      set({ applyingUpdate: false });
    }
  },

  async maybeAutoCheckUpdates() {
    const st = get();
    if (!st.settings) return;
    if (st.settings.autoCheckUpdates === false) return;
    if (st.checkingUpdate || st.applyingUpdate) return;
    const nowSec = Math.floor(Date.now() / 1000);
    const lastSec = st.lastUpdateCheckAt || st.settings.lastUpdateCheckAt || 0;
    const INTERVAL_SECS = 24 * 60 * 60;
    const FAIL_COOLDOWN_SECS = 30 * 60;
    if (lastSec > 0 && nowSec - lastSec < INTERVAL_SECS) return;
    if (lastAutoUpdateFailAt > 0 && nowSec - lastAutoUpdateFailAt < FAIL_COOLDOWN_SECS) return;
    await get().checkForUpdates({ silent: true });
  },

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
    const myScanSeq = ++scanSeq;
    const myAgentGen = agentGen;
    const prevAgentCat = get().scan?.categories.find((c) => c.id === 'agent');
    const curCat = get().cat;
    set({
      scene: 'scan',
      scanning: true,
      lastClean: null,
      error: null,
      cat: TOOL_CATS.has(curCat) ? curCat : 'sys',
      progress: { done: 0, total: 1, name: '准备中' },
    });
    try {
      const scan = await api.scanAll();
      if (myScanSeq !== scanSeq) return;
      if (myAgentGen === agentGen && prevAgentCat && prevAgentCat.items.length > 0) {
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
    } catch (e) {
      if (myScanSeq !== scanSeq) return;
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
    const mySeq = ++deepScanSeq;
    set({
      deepScanning: true,
      deepError: null,
      deepProgress: { done: 0, total: 1, name: '准备扫描全盘应用缓存…' },
    });
    try {
      const res = await api.scanDeep();
      if (mySeq !== deepScanSeq) return;
      // 默认仅预选 100% 安全的纯运行缓存；聊天媒体、大文件与旧安装包默认绝不勾选
      const initChecked: Record<string, boolean> = {};
      for (const it of res.items) {
        if (!it.readOnly && it.kind === 'cache' && it.risk === 'safe') {
          initChecked[it.id] = true;
        }
      }
      set({
        deepScan: res,
        deepScanning: false,
        deepChecked: initChecked,
        deepUnlocked: {},
        deepError: null,
      });
      void get().refreshDisks();
    } catch (e) {
      if (mySeq !== deepScanSeq) return;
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
      get().toast_(`已临时解锁「${it.name}」，确认无误后可手动勾选清理`);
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
    const scopeLabel = normScope ? `${normScope.replace(/:$/, '')} 盘` : '全部';
    get().toast_(
      cnt > 0
        ? `已一键勾选 ${scopeLabel} ${cnt} 项安全与建议缓存（约 ${fmtSize(totalMb)}，未勾聊天记录、网页离线数据与大文件）`
        : `${scopeLabel}当前没有可勾选的纯软件缓存`,
    );
  },

  selectAgentSafeOnly() {
    const agentCat = get().scan?.categories.find((c) => c.id === 'agent');
    if (!agentCat) return;
    const next = { ...get().checked };
    let cnt = 0;
    let totalMb = 0;
    for (const it of agentCat.items) {
      if (it.pending) continue;
      if (it.risk === 'safe' || it.risk === 'suggest') {
        next[it.id] = true;
        cnt += 1;
        totalMb += it.mb;
      } else {
        delete next[it.id];
      }
    }
    set({ checked: next });
    get().toast_(
      cnt > 0
        ? `已勾选 ${cnt} 项放心/建议清理项（约 ${fmtSize(totalMb)}，谨慎项仍留给你单独核对）`
        : '当前 AI 推荐均为需谨慎核对项，请逐项确认后勾选',
    );
  },

  clearDeepChecked() {
    set({ deepChecked: {} });
  },

  setDeepAgeDays(days) {
    set({ deepAgeDays: days });
  },

  setDeepDeleteMode(mode) {
    set({ deepDeleteMode: mode });
  },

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
    const mySeq = ++planSeq;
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
      if (mySeq !== planSeq) return;
      if (plan.files === 0 || !plan.planId) {
        set({ planning: false, planProgress: null, plan: null, pendingQueuedItems: null });
        const reason = plan.blocked.length > 0 ? plan.blocked[0][1] : '所选项目当前已无需清理';
        get().toast_(reason);
        return;
      }
      // 深度清理始终弹出确认核对窗，让用户看清文件数、空间与回收站/彻底删除模式后再执行
      set({ plan, planning: false, planProgress: null, sheet: true });
    } catch (e) {
      if (mySeq !== planSeq) return;
      set({ planning: false, planProgress: null, plan: null, pendingQueuedItems: null });
      const msg = String(e);
      if (!msg.includes('已取消')) {
        get().toast_(`核对失败：${msg}`);
      }
    }
  },

  setCat(c) {
    const target = normalizeNavCat(c);
    if (get().cleaning) {
      userPickedCatDuringClean = true;
      window.clearTimeout(catFollowTimer);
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
    const cat = get().scan?.categories.find((c) => c.id === catId);
    if (!cat) return;
    const checked = { ...get().checked };
    for (const item of cat.items) {
      if (item.pending) continue;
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
    const next = { ...get().checked };
    if (scan) {
      for (const c of scan.categories) {
        if (!QUICK_CLEAN_CATS.has(c.id)) continue;
        for (const i of c.items) {
          if (i.defaultOn && !i.pending) next[i.id] = true;
          else delete next[i.id];
        }
      }
    }
    set({ checked: next });
    get().toast_('已恢复默认推荐勾选（不影响聊天记录与重要文件）');
  },

  setSheet(v) {
    if (!v) planSeq++;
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
    planSeq++;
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
    const mySeq = ++planSeq;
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
      if (mySeq !== planSeq) return;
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
        (plan.lockedUnlockCount ?? 0) > 0;
      if (mustConfirm) {
        set({ plan, planning: false, planProgress: null, sheet: true });
      } else {
        set({ plan, planning: false, planProgress: null, sheet: false });
        void get().startClean(false);
      }
    } catch (e) {
      if (mySeq !== planSeq) return;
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
    const ageDays = st.deepAgeDays;
    const unlockedMap = st.deepUnlocked;
    const items: JobItem[] = st.pendingQueuedItems.map((it) => {
      const isDeep =
        it.cat === 'deep' ||
        it.cat === 'deep_media' ||
        it.cat === 'deep_chat_db' ||
        it.cat === 'deep_ai_data' ||
        it.cat === 'deep_model_cache' ||
        it.cat === 'deep_locked';
      const supportsAge = it.cat === 'deep_media' || it.cat === 'deep_ai_data';
      return {
        id: it.id,
        name: it.name,
        cat: isDeep ? (supportsAge ? 'deep_media' : 'deep') : it.cat,
        path: it.path,
        minAgeDays: supportsAge ? ageDays : 0,
        allowLocked: it.cat === 'deep_locked' ? !!unlockedMap[it.id] : false,
      };
    });
    const mySeq = ++planSeq;
    set({ planning: true, error: null });
    try {
      const freshPlan = await api.planCleanup(items, mode);
      if (mySeq !== planSeq) return;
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
      if (mySeq !== planSeq) return;
      set({ planning: false });
      get().toast_(`重新核对失败：${String(e)}`);
    }
  },

  async switchPlanDeleteMode(mode) {
    const cur = get().plan;
    if (!cur || !cur.planId || get().planning || get().cleaning) return;
    if (cur.deleteMode === mode) return;
    const mySeq = ++planSeq;
    set({ planning: true, error: null });
    try {
      const updated = await api.setPlanDeleteMode(cur.planId, mode);
      if (mySeq !== planSeq || !get().sheet) {
        if (mySeq === planSeq) set({ planning: false });
        return;
      }
      set({ plan: updated, planning: false });
      get().toast_(
        mode === 'recycle'
          ? '已切为「移入回收站」（仅本次生效，删后可随时还原）'
          : '已切为「彻底删除」（仅本次生效，立即释放磁盘空间）',
      );
    } catch (e) {
      if (mySeq === planSeq) set({ planning: false });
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

    if (!userPickedCatDuringClean && nextActive && st.scan) {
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
          const myClean = cleanSeq;
          window.clearTimeout(catFollowTimer);
          catFollowTimer = window.setTimeout(() => {
            const latest = get();
            if (myClean === cleanSeq && latest.cleaning && !userPickedCatDuringClean) {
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
    if (!plan || !plan.planId || cleaningLock || get().cleaning) return;
    cleaningLock = true;
    const myClean = ++cleanSeq;
    window.clearTimeout(catFollowTimer);
    userPickedCatDuringClean = false;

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
      window.clearTimeout(catFollowTimer);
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
      if (myClean !== cleanSeq) return;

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

      window.clearTimeout(catFollowTimer);
      const nextCat = isDeep
        ? ('deep' as NavSection)
        : source === 'agent'
          ? ('agent' as NavSection)
          : !userPickedCatDuringClean &&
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
      if (!freshDisks) void get().refreshDisks();
    } catch (e) {
      resetInline();
      get().toast_(String(e));
    } finally {
      cleaningLock = false;
    }
  },

  async loadJournal() {
    try {
      set({ journal: await api.listJournal() });
    } catch {
      set({ journal: [] });
    }
  },

  async clearJournal() {
    await api.clearJournal();
    set({ journal: [] });
    get().toast_('清理记录已清空');
  },

  showSettings(v, tab) {
    set({
      scene: v ? 'settings' : get().scanning ? 'scan' : get().scan ? 'result' : 'idle',
      settingsTab: tab ?? get().settingsTab,
    });
  },

  handleStreamEvent(ev) {
    if (ev.requestId !== get().activeChatReqId) return;
    if (ev.kind === 'tool') {
      set((st) => ({
        activeTool: ev.tool,
        chat: st.chat.map((m) =>
          m.id === ev.requestId
            ? { ...m, tools: [...(m.tools ?? []), ev.tool], model: ev.model || m.model }
            : m,
        ),
      }));
    } else if (ev.kind === 'status') {
      set({ activeStatus: ev.text || null });
    } else if (ev.kind === 'delta' && ev.text) {
      set((st) => ({
        activeTool: null,
        activeStatus: null,
        chat: st.chat.map((m) =>
          m.id === ev.requestId
            ? { ...m, content: m.content + ev.text, model: ev.model || m.model }
            : m,
        ),
      }));
    } else if (ev.kind === 'done') {
      set({ activeTool: null, activeStatus: null });
    }
  },

  stopChat() {
    const reqId = get().activeChatReqId;
    if (!reqId) return;
    void api.chatCancel(reqId);
  },

  setChatCollapsed(v) {
    set({ chatCollapsed: v });
    try {
      window.localStorage.setItem('cleaner.chatCollapsed', v ? '1' : '0');
    } catch {
      /* ignore */
    }
  },

  toggleChatCollapsed() {
    get().setChatCollapsed(!get().chatCollapsed);
  },

  async sendChat(text, images = []) {
    if (get().chatCollapsed) {
      get().setChatCollapsed(false);
    }
    const imgs = images.filter((u) => typeof u === 'string' && u.startsWith('data:image/')).slice(0, 4);
    const t =
      text.trim() ||
      (imgs.length > 0
        ? '请分析这些截图里哪些目录或网站数据可以安全清理，核实真实路径后帮我加入左侧「AI 推荐」。'
        : '');
    if ((!t && imgs.length === 0) || get().sending) return;

    const myChatSeq = ++chatSeq;
    const activeProv = resolveActiveProvider(get().settings, get().agents);
    const curSupportsImages = providerSupportsImages(activeProv);

    const validEntries = get().chat.filter(
      (c) => !c.error && !c.streaming && (c.content.trim().length > 0 || (c.images?.length ?? 0) > 0),
    );
    let remainingImgSlots = imgs.length > 0 ? 1 : 2;
    const keepImgIds = new Set<string>();
    if (curSupportsImages) {
      for (let i = validEntries.length - 1; i >= 0 && remainingImgSlots > 0; i -= 1) {
        const e = validEntries[i];
        if (e.role === 'me' && !e.noForwardImages && e.images && e.images.length > 0) {
          keepImgIds.add(e.id);
          remainingImgSlots -= 1;
        }
      }
    }
    const history: ChatMsg[] = validEntries.map((c) =>
      c.role === 'me' && keepImgIds.has(c.id) && c.images?.length
        ? { role: 'user', content: c.content, images: c.images }
        : { role: c.role === 'me' ? 'user' : 'assistant', content: c.content },
    );

    const reqId = `req_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    set({
      chat: [
        ...get().chat,
        {
          id: `u_${reqId}`,
          role: 'me',
          content: t,
          images: imgs.length > 0 ? imgs : undefined,
          noForwardImages: imgs.length > 0 && !curSupportsImages,
        },
        { id: reqId, role: 'ai', content: '', tools: [], streaming: true },
      ],
      sending: true,
      activeChatReqId: reqId,
      activeTool: null,
      activeStatus: '正在连接 AI 助手…',
    });

    try {
      const curMsg: ChatMsg = imgs.length > 0 ? { role: 'user', content: t, images: imgs } : { role: 'user', content: t };
      const r = await api.chatStream(reqId, [...history, curMsg]);
      if (myChatSeq !== chatSeq) return;
      const proposals = r.proposals ?? [];
      const uninstallProposals = r.uninstallProposals ?? [];
      let newlyAddedProposals = 0;
      set((st) => {
        let nextScan = st.scan;
        let nextChecked = st.checked;
        let nextScene = st.scene;
        let nextCat = st.cat;
        let nextLastClean = st.lastClean;

        if (r.updatedScan && !st.scanning && !st.cleaning) {
          const prevAgentCat = st.scan?.categories.find((c) => c.id === 'agent');
          const fresh: ScanResult = { ...r.updatedScan, categories: [...r.updatedScan.categories] };
          if (prevAgentCat && prevAgentCat.items.length > 0) {
            const idx = fresh.categories.findIndex((c) => c.group === 2);
            fresh.categories =
              idx >= 0
                ? [...fresh.categories.slice(0, idx), prevAgentCat, ...fresh.categories.slice(idx)]
                : [...fresh.categories, prevAgentCat];
          }
          nextScan = recalcScanTotals(fresh);
          const freshChecked = defaultChecked(nextScan);
          if (st.scan) {
            const prevIds = new Set(st.scan.categories.flatMap((c) => c.items.map((it) => it.id)));
            for (const id of prevIds) {
              if (!st.checked[id]) {
                delete freshChecked[id];
              }
            }
          }
          nextChecked = freshChecked;
          nextLastClean = null;
          if (nextScene === 'idle') nextScene = 'result';
          if (!TOOL_CATS.has(nextCat) && nextCat !== 'agent') {
            nextCat = 'sys';
          }
        }

        let unread = st.unreadProposals;
        if (proposals.length > 0) {
          const merged = mergeProposalsIntoScan(nextScan, nextChecked, proposals);
          nextScan = merged.scan;
          nextChecked = merged.checked;
          newlyAddedProposals = merged.addedCount;
          if (nextScene === 'idle') nextScene = 'result';
          unread = nextCat === 'agent' ? 0 : unread + merged.addedCount;
        }

        const nextDeepScan =
          !st.deepScanning && !st.cleaning && r.updatedDeepScan ? r.updatedDeepScan : st.deepScan;
        let nextDeepChecked = st.deepChecked;
        let nextDeepUnlocked = st.deepUnlocked;
        if (nextDeepScan !== st.deepScan && nextDeepScan) {
          const validIds = new Set(nextDeepScan.items.map((it) => it.id));
          nextDeepChecked = Object.fromEntries(
            Object.entries(st.deepChecked).filter(([k]) => validIds.has(k)),
          );
          nextDeepUnlocked = Object.fromEntries(
            Object.entries(st.deepUnlocked).filter(([k]) => validIds.has(k)),
          );
        }

        return {
          scan: nextScan,
          deepScan: nextDeepScan,
          deepChecked: nextDeepChecked,
          deepUnlocked: nextDeepUnlocked,
          checked: nextChecked,
          scene: nextScene,
          cat: nextCat,
          lastClean: nextLastClean,
          unreadProposals: unread,
          chat: st.chat.map((m) =>
            m.id === reqId
              ? {
                  ...m,
                  content: r.content,
                  tools: r.tools,
                  model: r.model,
                  proposals,
                  uninstallProposals,
                  streaming: false,
                }
              : m,
          ),
          sending: false,
          activeChatReqId: null,
          activeTool: null,
          activeStatus: null,
        };
      });

      if (r.updatedScan) {
        void get().refreshDisks();
      }
      if (proposals.length > 0) {
        get().toast_(
          newlyAddedProposals > 0
            ? `已加入 ${newlyAddedProposals} 条到左侧「AI 推荐」（默认未勾选，点击查看）`
            : `已更新左侧「AI 推荐」中的 ${proposals.length} 条建议（默认未勾选）`,
        );
      }
    } catch (e) {
      if (myChatSeq !== chatSeq) return;
      const errText = String(e);
      const cancelled = errText.includes('已停止生成');
      set((st) => ({
        chat: st.chat.map((m) =>
          m.id === reqId
            ? {
                ...m,
                content: cancelled
                  ? m.content
                    ? `${m.content}\n\n（已停止生成）`
                    : '已停止生成。'
                  : m.content
                    ? `${m.content}\n\n（生成中断：${errText}）`
                    : `出错了：${errText}`,
                error: !cancelled,
                streaming: false,
              }
            : m.id === `u_${reqId}`
              ? { ...m, error: !cancelled }
              : m,
        ),
        sending: false,
        activeChatReqId: null,
        activeTool: null,
        activeStatus: null,
      }));
    }
  },

  clearChat() {
    if (get().sending) return;
    chatSeq++;
    extractSeq++;
    set({
      chat: [WELCOME_CHAT],
      activeTool: null,
      activeStatus: null,
      activeChatReqId: null,
      extractingMsgId: null,
    });
    get().toast_('对话记录已清空');
  },

  async extractProposalsForMessage(msgId) {
    if (get().extractingMsgId || get().sending) return;
    const msg = get().chat.find((m) => m.id === msgId);
    if (!msg || !msg.content.trim()) return;
    const myExtractSeq = ++extractSeq;
    set((st) => ({
      extractingMsgId: msgId,
      chat: st.chat.map((m) =>
        m.id === msgId
          ? { ...m, extractNote: undefined, extractReasons: undefined, suggestApps: false }
          : m,
      ),
    }));
    try {
      const res = await api.extractChatProposals(msg.content);
      if (myExtractSeq !== extractSeq) return;
      const proposals = res.proposals ?? [];
      if (proposals.length > 0) {
        set((st) => {
          const { scan, checked } = mergeProposalsIntoScan(st.scan, st.checked, proposals);
          return {
            scan,
            scene: st.scene === 'idle' ? 'result' : st.scene,
            checked,
            cat: 'agent',
            unreadProposals: 0,
            extractingMsgId: null,
            chat: st.chat.map((m) =>
              m.id === msgId
                ? { ...m, proposals, extractNote: undefined, extractReasons: undefined, suggestApps: false }
                : m,
            ),
          };
        });
      } else {
        set((st) => ({
          extractingMsgId: null,
          chat: st.chat.map((m) =>
            m.id === msgId
              ? {
                  ...m,
                  extractNote: res.message,
                  extractReasons: res.rejectedReasons ?? [],
                  suggestApps: !!res.hasAppRoot,
                }
              : m,
          ),
        }));
      }
      get().toast_(res.message);
    } catch (e) {
      if (myExtractSeq !== extractSeq) return;
      const errText = `提取失败：${String(e)}`;
      set((st) => ({
        extractingMsgId: null,
        chat: st.chat.map((m) => (m.id === msgId ? { ...m, extractNote: errText } : m)),
      }));
      get().toast_(errText);
    }
  },

  clearAgentProposals() {
    agentGen++;
    void api.clearAgentProposals();
    const scan = get().scan;
    if (!scan) return;
    const checked = { ...get().checked };
    for (const item of scan.categories.find((c) => c.id === 'agent')?.items ?? []) {
      delete checked[item.id];
    }
    set((st) => ({
      scan: recalcScanTotals({ ...scan, categories: scan.categories.filter((c) => c.id !== 'agent') }),
      checked,
      unreadProposals: 0,
      cat: st.cat === 'agent' ? 'sys' : st.cat,
      chat: st.chat.map((m) => (m.proposals?.length ? { ...m, proposals: undefined } : m)),
    }));
    get().toast_('已清空 AI 推荐列表');
  },

  async saveSettings(s) {
    const prev = get().settings;
    const providerChanged =
      !!prev &&
      (prev.mode !== s.mode ||
        (prev.baseUrl ?? '').trim().toLowerCase() !== (s.baseUrl ?? '').trim().toLowerCase());
    const saved = await api.saveSettings(s);
    const theme = normalizeTheme(saved.theme);
    applySkinToRoot(theme);
    set((st) => ({
      settings: { ...saved, theme, customRules: saved.customRules ?? [] },
      deepDeleteMode: saved.deleteMode === 'permanent' ? 'permanent' : 'recycle',
      theme,
      chat: providerChanged
        ? st.chat.map((m) => (m.images?.length ? { ...m, noForwardImages: true } : m))
        : st.chat,
    }));
    void get().refreshModels();
    return { ...saved, theme };
  },

  async setTheme(t) {
    const mySeq = ++themeSeq;
    applySkinToRoot(t);
    set({ theme: t });
    const s = get().settings;
    if (s) {
      set({ settings: { ...s, theme: t } });
      try {
        const fresh = await api.patchUiPrefs({ theme: t });
        if (mySeq !== themeSeq) return;
        set({ settings: { ...fresh, theme: normalizeTheme(fresh.theme) } });
      } catch {
        /* ignore */
      }
    }
  },

  async cycleTheme() {
    const cur = normalizeTheme(get().theme);
    const next = SKIN_ORDER[(SKIN_ORDER.indexOf(cur) + 1) % SKIN_ORDER.length];
    await get().setTheme(next);
    get().toast_(`已切换皮肤：${SKINS[next].short}`);
  },

  async refreshAgents() {
    try {
      const agents = await api.detectAgents();
      set({ agents });
      await get().refreshModels();
    } catch {
      /* ignore */
    }
  },

  async refreshModels() {
    const mySeq = ++modelsSeq;
    const { settings, agents } = get();
    const active = resolveActiveProvider(settings, agents);
    if (active.kind !== 'http' || !active.endpoint) {
      if (mySeq === modelsSeq) set({ models: [] });
      return;
    }
    try {
      const hasSaved = !!settings?.hasApiKey && !settings?.clearApiKey;
      const key =
        active.id === 'custom'
          ? (settings?.apiKey ?? '')
          : active.id === 'magpie'
            ? settings?.apiKey?.trim() || (hasSaved ? '' : 'magpie')
            : active.id === 'ccswitch'
              ? settings?.apiKey?.trim() || (hasSaved ? '' : 'PROXY_MANAGED')
              : '';
      const r = await api.probe(active.endpoint, key);
      if (mySeq !== modelsSeq) return;
      set({ models: r.ok ? r.models : [] });
    } catch {
      if (mySeq === modelsSeq) set({ models: [] });
    }
  },

  async setModel(id) {
    const s = get().settings;
    if (!s) return;
    const mySeq = ++modelPrefSeq;
    const prevSettings = s;
    const active = resolveActiveProvider(s, get().agents);
    const resolved = resolveProviderModelControls(active, get().agents, get().models, id);
    const cleanId = id ? resolved.canonicalModelId || id : '';
    const nextEffort = sanitizeEffortForLevels(s.reasoningEffort ?? '', resolved.effortLevels);
    const effortChanged = nextEffort !== (s.reasoningEffort ?? '');
    set({
      settings: {
        ...s,
        model: cleanId,
        reasoningEffort: effortChanged ? nextEffort : s.reasoningEffort,
      },
    });
    try {
      const fresh = await api.patchUiPrefs(
        effortChanged ? { model: cleanId, reasoningEffort: nextEffort } : { model: cleanId },
      );
      if (mySeq !== modelPrefSeq) return;
      set({ settings: { ...fresh, theme: normalizeTheme(fresh.theme) } });
      const m = resolved.models.find((x) => x.id === cleanId);
      get().toast_(`已切换模型：${m ? m.label : cleanId || '自动选择'}`);
    } catch (e) {
      if (mySeq === modelPrefSeq) {
        set({ settings: prevSettings });
        get().toast_(`切换模型失败：${String(e)}`);
      }
    }
  },

  async setEffort(eff) {
    const s = get().settings;
    if (!s) return;
    const mySeq = ++effortPrefSeq;
    const prevSettings = s;
    // 若用户点击「恢复默认」且旧模型名自带后缀档位（如 gemini-4-neon-xhigh），同步规范化为干净模型 ID 避免隐式档位立即反弹
    let normalizedModel = s.model;
    if (!eff && s.model) {
      const active = resolveActiveProvider(s, get().agents);
      const resolved = resolveProviderModelControls(active, get().agents, get().models, s.model);
      if (resolved.impliedEffort && resolved.canonicalModelId && resolved.canonicalModelId !== s.model) {
        normalizedModel = resolved.canonicalModelId;
      }
    }
    const modelChanged = normalizedModel !== s.model;
    set({
      settings: {
        ...s,
        model: normalizedModel,
        reasoningEffort: eff,
      },
    });
    try {
      const fresh = await api.patchUiPrefs(
        modelChanged ? { model: normalizedModel, reasoningEffort: eff } : { reasoningEffort: eff },
      );
      if (mySeq !== effortPrefSeq) return;
      set({ settings: { ...fresh, theme: normalizeTheme(fresh.theme) } });
    } catch (e) {
      if (mySeq === effortPrefSeq) {
        set({ settings: prevSettings });
        get().toast_(`保存思考深度失败：${String(e)}`);
      }
    }
  },

  toast_(t) {
    set({ toast: t });
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => set({ toast: null }), 4000);
  },

  clearToast() {
    window.clearTimeout(toastTimer);
    set({ toast: null });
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
      diagnoseProgress: { done: 0, total: 10, name: '准备体检 C 盘…' },
    });
    try {
      const res = await api.diagnoseCDrive();
      set({ diagnose: res, diagnosing: false, diagnoseProgress: null, diagnoseError: null });
      void get().refreshDisks();
    } catch (e) {
      const msg = String(e);
      api.log(`diagnose failed: ${msg}`);
      set({ diagnosing: false, diagnoseProgress: null, diagnoseError: msg });
      get().toast_(`C 盘体检失败：${msg}`);
    }
  },
}));
