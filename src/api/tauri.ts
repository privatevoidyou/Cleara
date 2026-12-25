import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import type {
  AgentInfo,
  AiSessionSnapshot,
  AppInfo,
  AppMeta,
  AppResidualDir,
  BoosterConfig,
  BoosterSnapshot,
  BoostReport,
  ChatMsg,
  ChatReply,
  ChatStreamEvent,
  CleanAppResidualsResult,
  CleanLeftoversResult,
  CleanProgress,
  CleanStats,
  CloseAppsResult,
  DeepScanResult,
  DirMeasure,
  DiskDiagnoseResult,
  DiskInfo,
  ExtractProposalsResult,
  JobItem,
  JobResult,
  JournalEntry,
  MemStatus,
  PersistedChatMsg,
  Plan,
  PlanProgress,
  ProbeResult,
  ScanProgress,
  ScanResult,
  Settings,
  StartupCleanupResult,
  StartupItem,
  UninstallLeftover,
  UpdateApplyResult,
  UpdateCheckResult,
  UpdateProgress,
  VirtualMemoryInfo,
  WhitelistUpdateResult,
} from '../types';

export const isTauriRuntime = () =>
  typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

export const tauriApi = {
  log: (msg: string) => invoke<void>('frontend_log', { msg }).catch(() => {}),
  logDir: () => invoke<string>('log_dir'),
  openLogDir: () => invoke<void>('open_log_dir'),

  isElevated: () => invoke<boolean>('is_elevated').catch(() => false),
  relaunchAsAdmin: () => invoke<void>('relaunch_as_admin'),

  getAutostart: () => invoke<boolean>('get_autostart').catch(() => false),
  setAutostart: (enabled: boolean) => invoke<boolean>('set_autostart', { enabled }),

  getAppMeta: () => invoke<AppMeta>('get_app_meta'),
  checkUpdate: (mirrorOverride?: string) =>
    invoke<UpdateCheckResult>('check_update', { mirrorOverride: mirrorOverride ?? null }),
  downloadAndApplyUpdate: (params: {
    downloadUrl: string;
    expectedSha256: string;
    fileName: string;
    installKind: string;
    mirrorOverride?: string;
  }) =>
    invoke<UpdateApplyResult>('download_and_apply_update', {
      downloadUrl: params.downloadUrl,
      expectedSha256: params.expectedSha256,
      fileName: params.fileName,
      installKind: params.installKind,
      mirrorOverride: params.mirrorOverride ?? null,
    }),

  scanAll: () => invoke<ScanResult>('scan_all'),
  lastScan: () => invoke<ScanResult | null>('get_last_scan'),
  scanDeep: () => invoke<DeepScanResult>('scan_deep'),
  lastDeepScan: () => invoke<DeepScanResult | null>('get_last_deep_scan'),
  disks: () => invoke<DiskInfo[]>('list_disks'),
  listInstalledApps: () => invoke<AppInfo[]>('list_installed_apps'),
  uninstallApp: (appId: string) => invoke<string>('uninstall_app', { appId }),
  measureDir: (path: string) => invoke<DirMeasure>('measure_dir', { path }),
  openInExplorer: (path: string) => invoke<void>('open_in_explorer', { path }),

  detectAgents: () => invoke<AgentInfo[]>('detect_agents'),
  probe: (baseUrl: string, apiKey: string) =>
    invoke<ProbeResult>('probe_endpoint', { baseUrl, apiKey }),

  getSettings: () => invoke<Settings>('get_settings'),
  getTheme: () => invoke<string>('get_theme'),
  getLanguage: () => invoke<string>('get_language').catch(() => 'auto'),
  settingsPath: () => invoke<string>('settings_path'),
  saveSettings: (settings: Settings) => invoke<Settings>('save_settings', { s: settings }),
  setAutoTrimRamCd: (mins: 0 | 5 | 10) => invoke<number>('set_auto_trim_ram_cd', { mins }),
  patchUiPrefs: (patch: {
    theme?: Settings['theme'];
    language?: Settings['language'];
    model?: string;
    reasoningEffort?: string;
  }) =>
    invoke<Settings>('patch_ui_prefs', {
      theme: patch.theme ?? null,
      language: patch.language ?? null,
      model: patch.model ?? null,
      reasoningEffort: patch.reasoningEffort ?? null,
    }),
  addWhitelistPaths: (paths: string[]) =>
    invoke<WhitelistUpdateResult>('add_whitelist_paths', { paths }),
  removeWhitelistPaths: (paths: string[]) =>
    invoke<Settings>('remove_whitelist_paths', { paths }),

  clearAgentProposals: (drive?: string) =>
    invoke<void>('clear_agent_proposals', drive ? { drive } : {}).catch(() => {}),
  getAiSession: () => invoke<AiSessionSnapshot>('get_ai_session'),
  saveAiChatHistory: (messages: PersistedChatMsg[]) =>
    invoke<void>('save_ai_chat_history', { messages }).catch(() => {}),
  clearAiChatHistory: () => invoke<void>('clear_ai_chat_history').catch(() => {}),
  chatStream: (requestId: string, messages: ChatMsg[]) =>
    invoke<ChatReply>('chat_send_stream', { requestId, messages }),
  chatCancel: (requestId: string) => invoke<void>('chat_cancel', { requestId }).catch(() => {}),
  extractChatProposals: (replyText: string) =>
    invoke<ExtractProposalsResult>('extract_chat_proposals', { replyText }),

  planCleanup: (items: JobItem[], deleteModeOverride?: 'permanent' | 'recycle' | null) =>
    invoke<Plan>('plan_cleanup', {
      items,
      deleteModeOverride: deleteModeOverride ?? null,
    }),
  cancelPlan: () => invoke<void>('cancel_plan').catch(() => {}),
  setPlanDeleteMode: (planId: string, deleteMode: 'permanent' | 'recycle') =>
    invoke<Plan>('set_plan_delete_mode', { planId, deleteMode }),
  runCleanup: (planId: string, acknowledged: boolean) =>
    invoke<JobResult>('run_cleanup', { planId, acknowledged }),
  cancelClean: () => invoke<void>('cancel_clean').catch(() => {}),

  listJournal: () => invoke<JournalEntry[]>('list_journal'),
  getCleanStats: () => invoke<CleanStats>('get_clean_stats'),
  clearJournal: () => invoke<void>('clear_journal'),
  journalPath: () => invoke<string>('journal_path'),
  openRecycleBin: () => invoke<void>('open_recycle_bin'),
  locksForItem: (id: string, cat: string, path: string) =>
    invoke<string[]>('locks_for_item', { id, cat, path }),

  listStartupItems: () => invoke<StartupItem[]>('list_startup_items'),
  setStartupEnabled: (id: string, enabled: boolean) =>
    invoke<StartupItem>('set_startup_enabled', { id, enabled }),
  deleteStartupOrphan: (id: string) => invoke<string>('delete_startup_orphan', { id }),
  deleteAllStartupOrphans: () => invoke<StartupCleanupResult>('delete_all_startup_orphans'),
  listUninstallLeftovers: () => invoke<UninstallLeftover[]>('list_uninstall_leftovers'),
  cleanUninstallLeftovers: (ids: string[]) =>
    invoke<CleanLeftoversResult>('clean_uninstall_leftovers', { ids }),
  scanAppResiduals: (appName: string, publisher: string, installLocation: string) =>
    invoke<AppResidualDir[]>('scan_app_residuals', { appName, publisher, installLocation }),
  cleanAppResiduals: (paths: string[], deleteMode: 'recycle' | 'permanent', appName: string) =>
    invoke<CleanAppResidualsResult>('clean_app_residuals', { paths, deleteMode, appName }),

  diagnoseCDrive: () => invoke<DiskDiagnoseResult>('diagnose_c_drive'),
  getVirtualMemoryInfo: () => invoke<VirtualMemoryInfo>('get_virtual_memory_info'),
  configureVirtualMemory: (mode: 'c_small_alt_auto' | 'move_off_c' | 'auto', targetDrive?: string | null) =>
    invoke<VirtualMemoryInfo>('configure_virtual_memory', {
      mode,
      targetDrive: targetDrive ?? null,
    }),
  openSystemTool: (toolId: string) => invoke<string>('open_system_tool', { toolId }),
  openExternalUrl: (url: string) => invoke<void>('open_external_url', { url }),

  boosterMem: () => invoke<MemStatus>('booster_mem'),
  boosterScan: () => invoke<BoosterSnapshot>('booster_scan'),
  boosterTrimGroup: (key: string) => invoke<string>('booster_trim_group', { key }),
  boosterKillPort: (pid: number, created100ns: string, port: number, killChildren: boolean) =>
    invoke<string>('booster_kill_port', { pid, created100ns, port, killChildren }),
  closeBlockingApps: (exeNames: string[]) =>
    invoke<CloseAppsResult>('close_blocking_apps', { exeNames }),
  boosterSetChecked: (key: string, checked: boolean) =>
    invoke<BoosterConfig>('booster_set_checked', { key, checked }),
  boosterUpdateWhitelist: (key: string, add: boolean) =>
    invoke<BoosterConfig>('booster_update_whitelist', { key, add }),
  boosterSaveConfig: (cfg: BoosterConfig) => invoke<BoosterConfig>('booster_save_config', { cfg }),
  boosterPatchOptions: (trimMemory: boolean, killTree: boolean, deepTrim: boolean) =>
    invoke<BoosterConfig>('booster_patch_options', { trimMemory, killTree, deepTrim }),
  boosterRun: (
    selectedKeys: string[] | null,
    trimBg: boolean,
    killTree: boolean,
    deepTrim: boolean,
  ) => invoke<BoostReport>('booster_run', { selectedKeys, trimBg, killTree, deepTrim }),

  toggleBoosterPopup: () => invoke<void>('toggle_booster_popup'),
  showMainWindow: () => invoke<void>('show_main_window'),
  maybeCaptureWeeklyDiskSnapshot: () => invoke<boolean>('maybe_capture_weekly_disk_snapshot'),
  quitApp: () => invoke<void>('quit_app'),

  // 事件订阅
  onProgress: (cb: (p: ScanProgress) => void) =>
    listen<ScanProgress>('scan-progress', (e) => cb(e.payload)),
  onDeepProgress: (cb: (p: ScanProgress) => void) =>
    listen<ScanProgress>('deep-scan-progress', (e) => cb(e.payload)),
  onChatStream: (cb: (e: ChatStreamEvent) => void) =>
    listen<ChatStreamEvent>('chat-stream', (e) => cb(e.payload)),
  onCleanProgress: (cb: (p: CleanProgress) => void) =>
    listen<CleanProgress>('clean-progress', (e) => cb(e.payload)),
  onPlanProgress: (cb: (p: PlanProgress) => void) =>
    listen<PlanProgress>('plan-progress', (e) => cb(e.payload)),
  onDiagnoseProgress: (cb: (p: ScanProgress) => void) =>
    listen<ScanProgress>('diagnose-progress', (e) => cb(e.payload)),
  onBoosterOpened: (cb: () => void) => listen<void>('booster-opened', () => cb()),
  onMainShown: (cb: () => void) => listen<void>('main-shown', () => cb()),
  onBoosterChanged: (cb: () => void) => listen<void>('booster-changed', () => cb()),
  onBoosterConfigChanged: (cb: (cfg: BoosterConfig) => void) =>
    listen<BoosterConfig>('booster-config-changed', (e) => cb(e.payload)),
  onAutoTrimChanged: (cb: (mins: number) => void) =>
    listen<number>('auto-trim-changed', (e) => cb(e.payload)),
  onThemeChanged: (cb: (theme: string) => void) =>
    listen<string>('theme-changed', (e) => cb(e.payload)),
  onLanguageChanged: (cb: (lang: string) => void) =>
    listen<string>('language-changed', (e) => cb(e.payload)),
  onAppBusy: (cb: (msg: string) => void) =>
    listen<string>('app-busy', (e) => cb(e.payload)),
  onUpdateProgress: (cb: (p: UpdateProgress) => void) =>
    listen<UpdateProgress>('update-progress', (e) => cb(e.payload)),
};

export type CleanerApi = typeof tauriApi;
