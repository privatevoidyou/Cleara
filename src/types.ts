export type Risk = 'safe' | 'suggest' | 'caution' | 'ban';
export type LanguagePref = 'auto' | 'zh-CN' | 'en-US';
export type ResolvedLang = 'zh-CN' | 'en-US';
export type ThemeId =
  | 'frost-light'
  | 'smoked-dark'
  | 'warm-sand'
  | 'glacier-dark'
  | 'glacier-light'
  | 'lacquer-gold'
  | 'industrial-alu';
export type NavSection =
  | 'sys'
  | 'app'
  | 'deep'
  | 'reg'
  | 'lnk'
  | 'agent'
  | 'big'
  | 'diagnose'
  | 'booster'
  | 'apps'
  | 'startup';

export type DeepAgeFilter = 0 | 90 | 180 | 365;

export interface DeepAgeBuckets {
  allBytes: number;
  allFiles: number;
  d90Bytes: number;
  d90Files: number;
  d180Bytes: number;
  d180Files: number;
  d365Bytes: number;
  d365Files: number;
}

export interface DeepRootStat {
  path: string;
  label: string;
  bytes: number;
  files: number;
  sizeText: string;
}

export interface DeepCleanItem {
  id: string;
  group: 'social' | 'browser' | 'media' | 'game' | 'netdisk' | 'dev' | 'other_app' | 'big' | string;
  appName: string;
  kind:
    | 'cache'
    | 'chat_media'
    | 'chat_db'
    | 'ai_data'
    | 'model_cache'
    | 'mobile_backup'
    | 'web_data'
    | 'installer'
    | 'big_file'
    | 'protected_db'
    | 'game_body'
    | string;
  drive: string;
  name: string;
  tot: string;
  mb: number;
  files: number;
  risk: Risk;
  path: string;
  roots: string[];
  rootStats?: DeepRootStat[];
  parentGroup?: string;
  extensions: string[];
  baseMinAgeDays: number;
  acc: string;
  why: string;
  readOnly: boolean;
  preferRecycle: boolean;
  guide: string;
  ageBuckets?: DeepAgeBuckets | null;
  samples: string[];
}

export interface DeepDriveSummary {
  drive: string;
  fs: string;
  totalGb: number;
  freeGb: number;
  usedGb: number;
  cleanableMb: number;
  safeMb: number;
  mediaMb: number;
  bigMb: number;
  protectedDbMb: number;
  itemCount: number;
}

export interface DeepGroupSummary {
  id: string;
  name: string;
  cleanableMb: number;
  protectedDbMb: number;
  itemCount: number;
}

export interface DeepScanResult {
  items: DeepCleanItem[];
  drives: DeepDriveSummary[];
  groups: DeepGroupSummary[];
  totalCleanableMb: number;
  safeCacheMb: number;
  chatMediaMb: number;
  bigFilesMb: number;
  protectedDbMb: number;
  elapsedMs: number;
  truncated: boolean;
}

export interface ScanItem {
  id: string;
  cat: string;
  name: string;
  tot: string;
  mb: number;
  files: number;
  risk: Risk;
  path: string;
  acc: string;
  lock: string;
  why: string;
  defaultOn: boolean;
  pending: boolean;
  source?: 'rule' | 'agent';
  samples?: string[];
}

export interface Category {
  id: string;
  name: string;
  icon: string;
  group: number;
  items: ScanItem[];
}

export interface ScanResult {
  categories: Category[];
  totalMb: number;
  defaultMb: number;
  elapsedMs: number;
  scannedPaths: number;
  truncated: boolean;
}

export interface ScanProgress {
  done: number;
  total: number;
  name: string;
}

export interface PlanProgress {
  doneItems: number;
  totalItems: number;
  itemName: string;
  files: number;
  bytes: number;
}

export interface DiskInfo {
  drive: string;
  fs: string;
  totalGb: number;
  freeGb: number;
  usedGb: number;
}

export interface AppInfo {
  id: string;
  name: string;
  publisher: string;
  version?: string;
  location: string;
  sizeMb: number;
  sizeText: string;
  drive: string;
  canUninstall: boolean;
  uninstallHint?: string;
  reason: string;
  source: string;
  estimated: boolean;
  iconData?: string;
  category?: 'game' | 'social' | 'media' | 'dev' | 'system' | 'tool' | string;
}

export interface DirMeasure {
  path: string;
  bytes: number;
  files: number;
  sizeMb: number;
  sizeText: string;
}

export interface AgentInfo {
  id: string;
  name: string;
  kind: string;
  found: boolean;
  detail: string;
  endpoint: string;
  models: string[];
  catalog?: ModelInfo[];
  defaultModel?: string;
  defaultEffort?: string;
}

export interface ModelInfo {
  id: string;
  label: string;
  tools: boolean;
  context: number;
  reasoning: boolean;
  reasoningLevels: string[];
  defaultReasoningLevel?: string;
}

export interface ProbeResult {
  ok: boolean;
  status: number;
  models: ModelInfo[];
  error: string;
}

export interface CustomRule {
  id: string;
  name: string;
  cat: 'sys' | 'app';
  risk: 'safe' | 'suggest' | 'caution';
  patterns: string[];
  olderThanDays: number;
  nameContains: string;
  why: string;
  enabled: boolean;
}

export type AiMode =
  | 'auto'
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
  | 'offline';
export type SettingsTab = 'appearance' | 'agent' | 'scan' | 'rules' | 'privacy' | 'general' | 'history' | 'about';

export interface Settings {
  mode: AiMode;
  baseUrl: string;
  apiKey: string;
  hasApiKey?: boolean;
  apiKeyHint?: string;
  clearApiKey?: boolean;
  model: string;
  reasoningEffort: string;
  deleteMode: 'permanent' | 'recycle';
  whitelist: string[];
  redactPaths: boolean;
  scanBigFiles: boolean;
  customRules: CustomRule[];
  theme: ThemeId;
  language?: LanguagePref;
  minimizeToTray?: boolean;
  trayRamIcon?: boolean;
  trayDoubleClick?: 'quick_trim' | 'open_main' | 'disabled';
  autoTrimRamCdMins?: 0 | 5 | 10;
  updateMirrorUrl?: string;
  autoCheckUpdates?: boolean;
  lastUpdateCheckAt?: number;
}

export interface AppMeta {
  version: string;
  justUpdated: boolean;
  installKind: 'portable' | 'setup' | string;
}

export interface ChatMsg {
  role: 'user' | 'assistant';
  content: string;
  images?: string[];
}

export interface Proposal {
  id: string;
  name: string;
  path: string;
  tot: string;
  mb: number;
  files: number;
  risk: Risk;
  why: string;
}

export interface UninstallProposal {
  appId: string;
  name: string;
  publisher: string;
  sizeText: string;
  source: string;
  location: string;
  canUninstall: boolean;
  uninstallHint?: string;
  reason: string;
}

export interface ChatReply {
  content: string;
  tools: string[];
  offline: boolean;
  model: string;
  provider?: string;
  proposals: Proposal[];
  uninstallProposals?: UninstallProposal[];
  focusDrives?: string[];
  updatedScan?: ScanResult;
  updatedDeepScan?: DeepScanResult;
}

export interface ExtractProposalsResult {
  proposals: Proposal[];
  rejectedCount: number;
  rejectedReasons?: string[];
  hasAppRoot?: boolean;
  message: string;
}

export interface ChatStreamEvent {
  requestId: string;
  kind: 'delta' | 'tool' | 'status' | 'done' | 'error';
  text: string;
  tool: string;
  model: string;
}

export interface JournalEntry {
  batchId: string;
  time: number;
  itemId: string;
  itemName: string;
  cat: string;
  files: number;
  bytes: number;
  skipped?: number;
  failed: number;
  elevated: boolean;
  deleteMode?: string;
  sample: string[];
  failedSample?: string[];
}

export interface JobItem {
  id: string;
  name: string;
  cat: string;
  path: string;
  minAgeDays?: number;
  allowLocked?: boolean;
}

export interface SkipEntry {
  path: string;
  reason: string;
  kind: 'in_use' | 'no_permission' | 'changed' | 'recycle_limit';
}

export interface CleanProgress {
  phase: 'elevating' | 'recycle' | 'cleaning' | 'locks' | 'done';
  itemId: string;
  itemName: string;
  itemDoneFiles: number;
  itemTotalFiles: number;
  itemFreedBytes: number;
  completedIds: string[];
  doneFiles: number;
  totalFiles: number;
  freedBytes: number;
  skippedFiles: number;
  currentFile: string;
}

export interface CleanItemStat {
  freedBytes: number;
  doneFiles: number;
  totalFiles: number;
}

export interface LastCleanSummary {
  freedBytes: number;
  deletedFiles: number;
  deleteMode?: 'permanent' | 'recycle';
  failedCount?: number;
  skippedCount?: number;
  skippedRecycleLimit?: number;
  cancelled?: boolean;
  failedItems?: [string, string][];
  lockedBy?: string[];
  cFreeBeforeGb?: number;
  cFreeAfterGb?: number;
  at: number;
}

export interface JobResult {
  batchId: string;
  entries: JournalEntry[];
  deletedFiles: number;
  deletedBytes: number;
  skippedInUse: number;
  skippedNoPermission: number;
  skippedChanged: number;
  skippedRecycleLimit?: number;
  cancelled?: boolean;
  skippedItems: SkipEntry[];
  failed: [string, string][];
  lockedBy: string[];
  elevated: boolean;
  error: string;
  syncedProposals?: Proposal[];
}

export interface BlockingApp {
  id: string;
  name: string;
  exeNames: string[];
  pidCount: number;
}

export interface CloseAppsResult {
  closedProcs: number;
  deniedCount: number;
  freedBytes: number;
  remainingExes: string[];
  message: string;
}

export interface Plan {
  planId: string;
  deleteMode: 'permanent' | 'recycle';
  files: number;
  bytes: number;
  needsAdmin: boolean;
  requiresAck: boolean;
  bigCount: number;
  mediaCount?: number;
  chatDbCount?: number;
  aiDataCount?: number;
  modelCacheCount?: number;
  mobileBackupCount?: number;
  lockedUnlockCount?: number;
  highRiskItemIds?: string[];
  runningChatApps?: string[];
  blockingApps?: BlockingApp[];
  blocked: [string, string][];
  unsupported: string[];
  emptyItemIds?: string[];
}

export interface StartupItem {
  id: string;
  name: string;
  displayName?: string;
  exePath?: string;
  iconData?: string;
  category?: 'security' | 'updater' | 'app' | 'orphan' | string;
  protected?: boolean;
  protectedReason?: string;
  duplicate?: boolean;
  command: string;
  location: string;
  scope: 'user' | 'machine';
  kind: 'registry' | 'folder';
  enabled: boolean;
  needsAdmin: boolean;
  targetExists: boolean;
  impactHint?: string;
}

export interface DiagnoseEntry {
  name: string;
  path: string;
  bytes: number;
  sizeText: string;
  recent7dBytes: number;
  recent30dBytes: number;
  deltaBytes?: number | null;
  tag: string;
  note: string;
  canOpen: boolean;
  locked: boolean;
  hardlinkNote: boolean;
  groupId: string;
}

export interface DiagnoseGroup {
  id: string;
  name: string;
  summary: string;
  bytes: number;
  sizeText: string;
  share: number;
  recent30dBytes: number;
  deltaBytes?: number | null;
  items: DiagnoseEntry[];
}

export interface DiagnoseAction {
  id: string;
  title: string;
  priorityLabel: string;
  priority: 'high' | 'medium' | 'low';
  estimateText: string;
  estimateBytes: number;
  why: string;
  steps: string[];
  actionKind:
    | 'virtual_memory'
    | 'system_protection'
    | 'cleanmgr'
    | 'storage_sense'
    | 'installed_apps'
    | 'nav'
    | 'open_path'
    | 'ask_ai'
    | 'none';
  actionLabel: string;
  actionTarget: string;
  command: string;
  commandHint: string;
}

export interface SnapshotDiffSummary {
  baselineTime: number;
  baselineLabel: string;
  baselineUsedBytes: number;
  usedDeltaBytes: number;
  growers: DiagnoseEntry[];
}

export interface VirtualMemoryInfo {
  autoManaged: boolean;
  configuredEntries: string[];
  activeEntries: string[];
  cPagefileBytes: number;
  pagefileOnOsVolume: boolean;
  hiberbootEnabled: boolean;
  ramTotalMb: number;
  commitUsedMb: number;
  commitLimitMb: number;
  pendingReboot: boolean;
  orphanPagefiles: [string, number][];
  altDrives: [string, number][];
}

export interface DiskDiagnoseResult {
  drive: string;
  scannedAt: number;
  elapsedMs: number;
  elevated: boolean;
  truncated: boolean;
  totalBytes: number;
  usedBytes: number;
  freeBytes: number;
  accountedBytes: number;
  otherBytes: number;
  pagefileBytes: number;
  hiberfilBytes: number;
  bestAltDrive: string;
  bestAltFreeGb: number;
  snapshotCount: number;
  shadowReadable: boolean;
  virtualMemory?: VirtualMemoryInfo | null;
  duplicateDriverBytes?: number;
  duplicateDriverGroups?: number;
  caveats: string[];
  groups: DiagnoseGroup[];
  recentGrowers: DiagnoseEntry[];
  vsPrev?: SnapshotDiffSummary | null;
  vsFirst?: SnapshotDiffSummary | null;
  actions: DiagnoseAction[];
}

export interface BoosterConfig {
  checked: string[];
  whitelist: string[];
  trimMemory: boolean;
  killTree: boolean;
  deepTrim: boolean;
}

export interface MemStatus {
  percent: number;
  totalBytes: number;
  usedBytes: number;
  availBytes: number;
}

export interface BoosterGroup {
  key: string;
  name: string;
  windowTitle: string;
  exeName: string;
  path: string;
  kind: 'foreground' | 'tray' | 'background';
  iconData: string;
  processCount: number;
  privateBytes: number;
  workingSetBytes: number;
  sizeText: string;
  childrenNames: string[];
  ports: number[];
  checked: boolean;
  trimExemptReason?: string;
}

export interface ListeningPort {
  pid: number;
  created100ns: string;
  port: number;
  protocol: string;
  localAddr: string;
  scope: string;
  name: string;
  exeName: string;
  path: string;
  parentName: string;
  iconData: string;
  privateBytes: number;
  sizeText: string;
  protected: boolean;
  protectedReason: string;
  whitelisted: boolean;
}

export interface BoosterSnapshot {
  memory: MemStatus;
  elevated: boolean;
  appCount: number;
  bgCount: number;
  bgGroupCount: number;
  portCount: number;
  groups: BoosterGroup[];
  ports: ListeningPort[];
  whitelist: string[];
  config: BoosterConfig;
  autoTrimRamCdMins?: number;
}

export interface BoostReport {
  closedGroups: number;
  closedProcs: number;
  closedBytes: number;
  retainedGroups: number;
  trimmedProcs: number;
  trimmedBytes: number;
  deepTrimmed: boolean;
  deniedCount: number;
  realAvailGain: number;
  beforePercent: number;
  afterPercent: number;
  summary: string;
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string;
  tag: string;
  hasUpdate: boolean;
  source: 'github' | 'cloudflare' | string;
  sourceLabel: string;
  installKind: 'setup' | 'portable' | string;
  fileName: string;
  downloadUrl: string;
  sizeBytes: number;
  sha256: string;
  notes: string;
  publishedAt: string;
  releasePage: string;
  fallbackUsed: boolean;
}

export interface UpdateProgress {
  phase: 'downloading' | 'verifying' | 'ready' | string;
  downloadedBytes: number;
  totalBytes: number;
  percent: number;
}

export interface UpdateApplyResult {
  launched: boolean;
  shouldExit: boolean;
  savedPath: string;
  message: string;
}

export interface PersistedChatMsg {
  id: string;
  role: 'me' | 'ai';
  content: string;
  tools?: string[];
  model?: string;
  imageCount?: number;
  proposals?: Proposal[];
  uninstallProposals?: UninstallProposal[];
  error?: boolean;
}

export interface AiSessionSnapshot {
  version: number;
  updatedAt: number;
  messages: PersistedChatMsg[];
  proposals: Proposal[];
}

export interface CleanStats {
  totalBytes: number;
  totalFiles: number;
  totalBatches: number;
  permanentBytes: number;
  recycleBytes: number;
  firstCleanAt: number;
  lastCleanAt: number;
}

export interface WhitelistUpdateResult {
  settings: Settings;
  added: string[];
}

export interface ChatEntry {
  id: string;
  role: 'me' | 'ai';
  content: string;
  images?: string[];
  /** 历史恢复时记录原消息曾附带的图片数量（不将 Base64 落盘） */
  imageCount?: number;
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

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastState {
  message: string;
  action?: ToastAction;
}

export interface UninstallLeftover {
  id: string;
  name: string;
  location: string;
  uninstallCmd: string;
  scope: 'user' | 'machine' | string;
  locationLabel: string;
  needsAdmin: boolean;
}

export interface CleanLeftoversResult {
  deletedCount: number;
  skippedAdminCount: number;
  failed: [string, string][];
  remaining: UninstallLeftover[];
  message: string;
}

export interface StartupCleanupResult {
  deletedCount: number;
  skippedAdminCount: number;
  failed: [string, string][];
  message: string;
}

export interface AppResidualDir {
  id: string;
  path: string;
  kind: 'install_dir' | 'appdata_cache' | 'program_data' | string;
  kindLabel: string;
  sizeBytes: number;
  sizeText: string;
  files: number;
  reason: string;
}

export interface CleanAppResidualsResult {
  deletedFiles: number;
  freedBytes: number;
  removedDirs: number;
  skippedCount: number;
  failedCount: number;
  deleteMode: 'recycle' | 'permanent' | string;
  message: string;
}

export const RISK_LABEL: Record<Risk, string> = {
  safe: '安全',
  suggest: '建议清理',
  caution: '谨慎清理',
  ban: '禁止',
};

export function fmtGB(mb: number): string {
  return (mb / 1024).toFixed(2);
}

export function fmtSize(mb: number): string {
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  if (mb >= 1) return `${mb.toFixed(1)} MB`;
  if (mb > 0) return `${(mb * 1024).toFixed(1)} KB`;
  return '0 B';
}

export function fmtBytes(n: number): string {
  if (n >= 1073741824) return `${(n / 1073741824).toFixed(2)} GB`;
  if (n >= 1048576) return `${(n / 1048576).toFixed(1)} MB`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${n} B`;
}
