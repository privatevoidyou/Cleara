import type { StateCreator } from 'zustand';
import { driveOfPath, LOCKED_CATS, normalizeAgentDriveFilter } from '../lib/aiSession';
import type {
  AgentInfo,
  AppInfo,
  ChatEntry,
  ChatStreamEvent,
  CleanItemStat,
  CleanProgress,
  CleanStats,
  DeepAgeFilter,
  DeepCleanItem,
  DeepScanResult,
  DiskDiagnoseResult,
  DiskInfo,
  JobItem,
  JournalEntry,
  LastCleanSummary,
  MemStatus,
  ModelInfo,
  NavSection,
  Plan,
  PlanProgress,
  ScanItem,
  ScanProgress,
  ScanResult,
  Settings,
  SettingsTab,
  ThemeId,
  ToastAction,
  ToastState,
  UninstallLeftover,
  UpdateCheckResult,
  UpdateProgress,
} from '../types';
import { fmtSize } from '../types';
export const APP_FALLBACK_VERSION = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : '0.8.6';

/** 区分「用户已运行过一键扫描」与「仅启动恢复了持久化 AI 推荐」 */
export function hasQuickScanResult(scan: ScanResult | null): boolean {
  if (!scan) return false;
  return (
    scan.scannedPaths > 0 ||
    scan.categories.some((c) => c.id !== 'agent' && (QUICK_CLEAN_CATS.has(c.id) || c.id === 'reg'))
  );
}

export function pendingItemsToJobItems(
  items: readonly ScanItem[],
  ageDays: DeepAgeFilter,
  unlockedMap: Readonly<Record<string, boolean>>,
): JobItem[] {
  return items.map((it) => {
    const isDeep =
      it.cat === 'deep' ||
      it.cat === 'deep_media' ||
      it.cat === 'deep_chat_db' ||
      it.cat === 'deep_ai_data' ||
      it.cat === 'deep_model_cache' ||
      it.cat === 'deep_mobile_backup' ||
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
}

export interface State {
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
  cleanSource: 'quick' | 'agent' | 'deep' | 'unified';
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
  agentDriveFilter: string;
  chatCollapsed: boolean;
  autoCollapsedChat: boolean;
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
  updateBannerDismissedTag: string | null;
  checkingUpdate: boolean;
  applyingUpdate: boolean;
  updateProg: UpdateProgress | null;
  updateErr: string | null;
  lastUpdateCheckAt: number;
  journal: JournalEntry[];
  cleanStats: CleanStats | null;
  toast: ToastState | null;
  error: string | null;

  init: () => Promise<void>;
  relaunchAdmin: () => Promise<void>;
  checkForUpdates: (opts?: { silent?: boolean; mirrorOverride?: string }) => Promise<UpdateCheckResult | null>;
  applyUpdate: (mirrorOverride?: string) => Promise<void>;
  maybeAutoCheckUpdates: (opts?: { onOpen?: boolean }) => Promise<void>;
  onMainWindowOpened: () => Promise<void>;
  dismissUpdateBanner: (tag: string) => void;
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
  selectUnifiedSafeOnly: (scopeDrive?: string) => void;
  selectAgentSafeOnly: () => void;
  clearDeepChecked: () => void;
  clearUnifiedChecked: () => void;
  setDeepAgeDays: (days: DeepAgeFilter) => void;
  setDeepDeleteMode: (mode: 'recycle' | 'permanent') => void;
  openDeepConfirm: (modeOverride?: 'recycle' | 'permanent') => Promise<void>;
  openUnifiedConfirm: (modeOverride?: 'recycle' | 'permanent') => Promise<void>;
  setCat: (c: NavSection) => void;
  toggle: (id: string) => void;
  toggleAllInCat: (catId: string, on: boolean) => void;
  toggleOpen: (id: string) => void;
  resetDefault: () => void;
  setSheet: (v: boolean) => void;
  cancelPlan: () => void;
  openConfirm: (modeOverride?: 'recycle' | 'permanent') => Promise<void>;
  replanAfterCloseApps: () => Promise<void>;
  removeItemFromPendingPlan: (itemId: string) => Promise<void>;
  switchPlanDeleteMode: (mode: 'recycle' | 'permanent') => Promise<void>;
  replanPendingAsRecycle: () => Promise<void>;
  handleCleanProgress: (p: CleanProgress) => void;
  startClean: (acknowledged: boolean) => Promise<void>;
  cancelClean: () => void;
  loadJournal: () => Promise<void>;
  loadCleanStats: () => Promise<void>;
  clearJournal: () => Promise<void>;
  whitelistItem: (opts: {
    name: string;
    path: string;
    roots?: string[];
    itemId?: string;
  }) => Promise<void>;
  syncUninstallLeftovers: (remaining: UninstallLeftover[]) => void;
  showSettings: (v: boolean, tab?: SettingsTab) => void;
  handleStreamEvent: (ev: ChatStreamEvent) => void;
  sendChat: (text: string, images?: string[]) => Promise<void>;
  stopChat: () => void;
  deleteChatMessage: (msgId: string) => void;
  retryChatMessage: (aiMsgId: string) => Promise<void>;
  clearChat: () => void;
  setChatCollapsed: (v: boolean) => void;
  toggleChatCollapsed: () => void;
  extractProposalsForMessage: (msgId: string) => Promise<void>;
  setAgentDriveFilter: (drive: string) => void;
  clearAgentProposals: (scopeDrive?: string) => void;
  saveSettings: (s: Settings) => Promise<Settings>;
  setTheme: (t: ThemeId) => Promise<void>;
  setLanguage: (lang: NonNullable<Settings['language']>) => Promise<void>;
  cycleTheme: () => Promise<void>;
  refreshAgents: () => Promise<void>;
  refreshModels: () => Promise<void>;
  setModel: (id: string) => Promise<void>;
  setEffort: (e: string) => Promise<void>;
  toast_: (t: string, action?: ToastAction) => void;
  clearToast: () => void;
}

export const QUICK_CLEAN_CATS = new Set<string>(['sys', 'app', 'lnk', 'big']);
export const CLEAN_LIST_CATS = new Set<NavSection>(['sys', 'app', 'lnk', 'agent', 'big']);
export const TOOL_CATS = new Set<NavSection>(['diagnose', 'booster', 'apps', 'startup']);

export function normalizeNavCat(c: NavSection): NavSection {
  if (c === 'app' || c === 'lnk' || c === 'reg' || c === 'big' || c === 'deep') return 'sys';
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

export function recalcDeepTotals(ds: DeepScanResult): DeepScanResult {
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
        it.kind === 'mobile_backup' ||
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
          it.kind === 'mobile_backup' ||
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

export const ROW_EXIT_MS = 380;
export const CAT_FOLLOW_DELAY_MS = 260;

export function defaultChecked(scan: ScanResult | null): Record<string, boolean> {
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

export function collectCheckedItems(
  s: {
    scan: ScanResult | null;
    checked: Record<string, boolean>;
  },
  scope: 'quick' | 'agent' = 'quick',
  agentDriveFilter = 'ALL',
): ScanItem[] {
  const out: ScanItem[] = [];
  if (!s.scan) return out;
  const normDrive = normalizeAgentDriveFilter(agentDriveFilter);
  for (const c of s.scan.categories) {
    if (LOCKED_CATS.has(c.id)) continue;
    if (scope === 'agent' && c.id !== 'agent') continue;
    if (scope === 'quick' && !QUICK_CLEAN_CATS.has(c.id)) continue;
    for (const i of c.items) {
      if (scope === 'agent' && normDrive !== 'ALL' && driveOfPath(i.path) !== normDrive) {
        continue;
      }
      if (s.checked[i.id] && !i.pending) {
        out.push(i);
      }
    }
  }
  return out;
}

/** 勾选了回收站、大文件、AI 推荐、谨慎项或非默认推荐项（含自定义规则）时必须弹确认窗 */
export function itemRequiresConfirm(item: ScanItem): boolean {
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
export type StoreSet = Parameters<StateCreator<State>>[0];
export type StoreGet = Parameters<StateCreator<State>>[1];

/** 跨 slice 共享的轻量防竞态序号与定时器上下文（不触发 React 重渲染） */
export const rt = {
  toastTimer: undefined as number | undefined,
  catFollowTimer: undefined as number | undefined,
  scanSeq: 0,
  deepScanSeq: 0,
  agentGen: 0,
  planSeq: 0,
  cleanSeq: 0,
  modelsSeq: 0,
  themeSeq: 0,
  langSeq: 0,
  modelPrefSeq: 0,
  effortPrefSeq: 0,
  chatSeq: 0,
  extractSeq: 0,
  cleaningLock: false,
  userPickedCatDuringClean: false,
  lastAutoUpdateFailAt: 0,
  checkedUpdateThisSession: false,
  remindedUpdateTag: '',
  weeklySnapAttempted: false,
};
