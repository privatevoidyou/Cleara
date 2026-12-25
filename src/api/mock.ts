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
  ProbeResult,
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
import type { CleanerApi } from './tauri';

const GB = 1073741824;
let previewLastPlan: Plan | null = null;

let previewSettings: Settings = {
  mode: 'auto',
  baseUrl: '',
  apiKey: '',
  hasApiKey: false,
  apiKeyHint: '',
  model: 'gemini-4-neon',
  reasoningEffort: 'high',
  deleteMode: 'permanent',
  whitelist: [],
  redactPaths: true,
  scanBigFiles: true,
  customRules: [],
  theme: 'frost-light',
  language: 'auto',
  minimizeToTray: true,
  autoTrimRamCdMins: 5,
};
let previewAutostart = false;
let previewAiSession: AiSessionSnapshot = {
  version: 1,
  updatedAt: 0,
  messages: [],
  proposals: [],
};
let previewCleanStats: CleanStats = {
  totalBytes: 0,
  totalFiles: 0,
  totalBatches: 0,
  permanentBytes: 0,
  recycleBytes: 0,
  firstCleanAt: 0,
  lastCleanAt: 0,
};
let previewMemPct = 76;
let previewBoosterCfg: BoosterConfig = {
  checked: [],
  whitelist: ['obs64.exe'],
  trimMemory: true,
  killTree: true,
  deepTrim: false,
};

let previewStartup: StartupItem[] = [
  {
    id: 'reg:hkcu:Steam',
    name: 'Steam',
    command: '"D:\\Steam\\steam.exe" -silent',
    location: 'HKCU\\...\\Run',
    scope: 'user',
    kind: 'registry',
    enabled: false,
    needsAdmin: false,
    targetExists: true,
  },
  {
    id: 'reg:hkcu:WeChat',
    name: 'WeChat',
    command: '"C:\\Program Files\\Tencent\\Weixin\\Weixin.exe"',
    location: 'HKCU\\...\\Run',
    scope: 'user',
    kind: 'registry',
    enabled: true,
    needsAdmin: false,
    targetExists: true,
  },
];

const previewStreamListeners = new Set<(e: ChatStreamEvent) => void>();
const previewCleanListeners = new Set<(p: CleanProgress) => void>();
const previewBoosterCfgListeners = new Set<(cfg: BoosterConfig) => void>();
const previewAutoTrimListeners = new Set<(mins: number) => void>();
const previewUpdateListeners = new Set<(p: UpdateProgress) => void>();
const cancelledReqs = new Set<string>();

const PREVIEW_SCAN: ScanResult = {
  totalMb: 3120.5,
  defaultMb: 2810.5,
  elapsedMs: 1240,
  scannedPaths: 16,
  truncated: false,
  categories: [
    {
      id: 'sys',
      name: '系统垃圾',
      icon: 'sys',
      group: 1,
      items: [
        {
          id: 'sys_recycle',
          cat: 'sys',
          name: '回收站垃圾',
          tot: '1.20 GB',
          mb: 1228.8,
          files: 42,
          risk: 'safe',
          path: '系统回收站（全部磁盘）',
          acc: '—',
          lock: '—',
          why: '你之前删进回收站的文件，清空后立即释放空间',
          defaultOn: true,
          pending: false,
        },
        {
          id: 'sys_temp',
          cat: 'sys',
          name: '系统与软件临时文件',
          tot: '740.0 MB',
          mb: 740.0,
          files: 860,
          risk: 'safe',
          path: 'C:\\Users\\User\\AppData\\Local\\Temp',
          acc: '今天',
          lock: '展开后实时检测',
          why: '软件安装和运行留下的临时文件（自动跳过最近 2 小时内新建项与正在使用的文件）',
          defaultOn: true,
          pending: false,
        },
      ],
    },
    {
      id: 'app',
      name: '软件缓存',
      icon: 'app',
      group: 1,
      items: [
        {
          id: 'app_chrome',
          cat: 'app',
          name: 'Chrome 缓存',
          tot: '841.7 MB',
          mb: 841.7,
          files: 3200,
          risk: 'safe',
          path: 'C:\\Users\\User\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Cache',
          acc: '今天',
          lock: '展开后实时检测',
          why: '仅缓存目录，不含登录态与书签',
          defaultOn: true,
          pending: false,
        },
      ],
    },
    { id: 'lnk', name: '无效快捷方式', icon: 'lnk', group: 1, items: [] },
    { id: 'reg', name: '注册表残留', icon: 'reg', group: 1, items: [] },
    { id: 'big', name: '大文件', icon: 'big', group: 2, items: [] },
  ],
};

const PREVIEW_APPS: AppInfo[] = [
  {
    id: 'reg:hklm64:PotPlayer',
    name: 'PotPlayer',
    publisher: 'Kakao Corp.',
    version: '24.12',
    location: 'C:\\Program Files\\DAUM\\PotPlayer',
    sizeMb: 118,
    sizeText: '118.0 MB',
    drive: 'C:',
    canUninstall: true,
    uninstallHint: '将启动该软件自带的官方卸载程序',
    reason: '已安装软件',
    source: 'registry',
    estimated: true,
  },
];

const PREVIEW_DISKS: DiskInfo[] = [
  { drive: 'C:', fs: 'NTFS', totalGb: 248.5, freeGb: 67.9, usedGb: 180.6 },
  { drive: 'D:', fs: 'NTFS', totalGb: 512.0, freeGb: 180.4, usedGb: 331.6 },
];

const PREVIEW_DEEP: DeepScanResult = {
  totalCleanableMb: 8420.5,
  safeCacheMb: 2150.2,
  chatMediaMb: 4820.3,
  bigFilesMb: 1450.0,
  protectedDbMb: 1280.0,
  elapsedMs: 1420,
  truncated: false,
  drives: [
    {
      drive: 'C:',
      fs: 'NTFS',
      totalGb: 248.5,
      freeGb: 67.9,
      usedGb: 180.6,
      cleanableMb: 2150.2,
      safeMb: 2150.2,
      mediaMb: 0,
      bigMb: 0,
      protectedDbMb: 0,
      itemCount: 2,
    },
    {
      drive: 'D:',
      fs: 'NTFS',
      totalGb: 512.0,
      freeGb: 180.4,
      usedGb: 331.6,
      cleanableMb: 6270.3,
      safeMb: 0,
      mediaMb: 4820.3,
      bigMb: 1450.0,
      protectedDbMb: 1280.0,
      itemCount: 3,
    },
  ],
  groups: [
    { id: 'social', name: '社交与办公', cleanableMb: 4820.3, protectedDbMb: 1280.0, itemCount: 2 },
    { id: 'browser', name: '浏览器缓存', cleanableMb: 1240.0, protectedDbMb: 0, itemCount: 1 },
    { id: 'media', name: '影音与创作', cleanableMb: 910.2, protectedDbMb: 0, itemCount: 1 },
    { id: 'game', name: '游戏与显卡', cleanableMb: 0, protectedDbMb: 0, itemCount: 0 },
    { id: 'netdisk', name: '网盘与下载', cleanableMb: 0, protectedDbMb: 0, itemCount: 0 },
    { id: 'dev', name: '开发与 AI', cleanableMb: 0, protectedDbMb: 0, itemCount: 0 },
    { id: 'other_app', name: '其他软件', cleanableMb: 0, protectedDbMb: 0, itemCount: 0 },
    { id: 'big', name: '全盘大文件', cleanableMb: 1450.0, protectedDbMb: 0, itemCount: 1 },
  ],
  items: [
    {
      id: 'deep_wechat_video_d',
      group: 'social',
      appName: '微信',
      kind: 'chat_media',
      drive: 'D:',
      name: '微信聊天视频（Video）',
      tot: '4.71 GB',
      mb: 4820.3,
      files: 612,
      risk: 'caution',
      path: 'D:\\WeChat Files\\wxid_demo\\FileStorage\\Video',
      roots: ['D:\\WeChat Files\\wxid_demo\\FileStorage\\Video'],
      extensions: [],
      baseMinAgeDays: 0,
      acc: '今天',
      why: '聊天中查看和缓存的短视频文件（支持按时间筛选；默认移入回收站）',
      readOnly: false,
      preferRecycle: true,
      guide: '重要视频请先点击「打开文件夹」核对，或按 90/180/365 天前筛选。',
      ageBuckets: {
        allBytes: 5054449254,
        allFiles: 612,
        d90Bytes: 3420000000,
        d90Files: 410,
        d180Bytes: 2150000000,
        d180Files: 255,
        d365Bytes: 980000000,
        d365Files: 112,
      },
      rootStats: [
        {
          path: 'D:\\WeChat Files\\wxid_demo\\FileStorage\\Video',
          label: 'wxid_demo\\FileStorage\\Video',
          bytes: 5054449254,
          files: 612,
          sizeText: '4.71 GB',
        },
      ],
      samples: [
        '2025-10\\年会4K全程回顾.mp4 (684.2 MB)',
        '2025-08\\产品实拍素材原片.mp4 (412.5 MB)',
      ],
    },
    {
      id: 'deep_wechat_db_d',
      group: 'social',
      appName: '微信',
      kind: 'protected_db',
      drive: 'D:',
      name: '微信聊天核心数据库（只读保护）',
      tot: '1.25 GB',
      mb: 1280.0,
      files: 18,
      risk: 'ban',
      path: 'D:\\WeChat Files\\wxid_demo\\Msg',
      roots: ['D:\\WeChat Files\\wxid_demo\\Msg'],
      extensions: [],
      baseMinAgeDays: 0,
      acc: '今天',
      why: '存放文字聊天记录的核心 SQLite 数据库，已硬锁定禁止外部直接删除',
      readOnly: true,
      preferRecycle: true,
      guide: '请打开微信 → 设置 → 通用设置 → 存储空间 → 管理 安全清理文字记录。',
      ageBuckets: null,
      samples: [],
    },
    {
      id: 'deep_edge_c',
      group: 'browser',
      appName: 'Microsoft Edge',
      kind: 'cache',
      drive: 'C:',
      name: 'Edge 浏览器网页与脚本缓存',
      tot: '1.21 GB',
      mb: 1240.0,
      files: 4800,
      risk: 'safe',
      path: 'C:\\Users\\User\\AppData\\Local\\Microsoft\\Edge\\User Data\\Default\\Cache',
      roots: ['C:\\Users\\User\\AppData\\Local\\Microsoft\\Edge\\User Data\\Default\\Cache'],
      extensions: [],
      baseMinAgeDays: 0,
      acc: '今天',
      why: '仅清理网页与脚本缓存，绝不影响登录态与收藏夹',
      readOnly: false,
      preferRecycle: false,
      guide: '',
      ageBuckets: null,
      samples: [],
    },
    {
      id: 'deep_adobe_cache_c',
      group: 'media',
      appName: 'Adobe 创意套件',
      kind: 'cache',
      drive: 'C:',
      name: 'Adobe Premiere / AE / PS 媒体与波形缓存',
      tot: '910.2 MB',
      mb: 910.2,
      files: 340,
      risk: 'suggest',
      path: 'C:\\Users\\User\\AppData\\Roaming\\Adobe\\Common\\Media Cache Files',
      roots: ['C:\\Users\\User\\AppData\\Roaming\\Adobe\\Common\\Media Cache Files'],
      extensions: [],
      baseMinAgeDays: 0,
      acc: '2 天前',
      why: '剪辑渲染缓存，打开工程时会自动重建',
      readOnly: false,
      preferRecycle: false,
      guide: '',
      ageBuckets: null,
      samples: [],
    },
    {
      id: 'deep_big_d_0',
      group: 'big',
      appName: 'Videos',
      kind: 'big_file',
      drive: 'D:',
      name: 'raw_capture_2025.mp4',
      tot: '1.42 GB',
      mb: 1450.0,
      files: 1,
      risk: 'caution',
      path: 'D:\\Videos\\raw_capture_2025.mp4',
      roots: ['D:\\Videos\\raw_capture_2025.mp4'],
      parentGroup: 'D:\\Videos',
      extensions: [],
      baseMinAgeDays: 0,
      acc: '3 个月前',
      why: 'D: 盘超过 200 MB 的本地大文件，确认不再需要后再勾选',
      readOnly: false,
      preferRecycle: true,
      guide: '建议先点「打开文件夹」核对来源。',
      ageBuckets: null,
      samples: ['raw_capture_2025.mp4 (1.42 GB)'],
    },
    {
      id: 'deep_gamebody_d_0',
      group: 'game',
      appName: '英雄联盟',
      kind: 'game_body',
      drive: 'D:',
      name: '英雄联盟 · 游戏 / 软件核心资源包（已保护）',
      tot: '14.80 GB',
      mb: 15155.2,
      files: 38,
      risk: 'ban',
      path: 'D:\\英雄联盟\\LOL(26)',
      roots: ['D:\\英雄联盟\\LOL(26)'],
      extensions: [],
      baseMinAgeDays: 0,
      acc: '昨天',
      why: '已自动识别为游戏核心资源包（.wad.client），直接删除会导致游戏损坏，Cleara 已锁定防误勾',
      readOnly: true,
      preferRecycle: true,
      guide: '如不再游玩，请前往左侧「软件卸载」或对应游戏平台完整卸载。',
      ageBuckets: null,
      samples: ['Game\\DATA\\FINAL\\Map11.wad.client (1.82 GB)'],
    },
  ],
};

export const mockApi: CleanerApi = {
  log: () => Promise.resolve(),
  logDir: () => Promise.resolve('C:\\Users\\User\\AppData\\Local\\cleaner\\logs'),
  openLogDir: () => Promise.resolve(),

  isElevated: () => Promise.resolve(true),
  relaunchAsAdmin: () => Promise.resolve(),

  getAutostart: () => Promise.resolve(previewAutostart),
  setAutostart: (enabled: boolean) => {
    previewAutostart = enabled;
    return Promise.resolve(previewAutostart);
  },
  getAppMeta: (): Promise<AppMeta> =>
    Promise.resolve({ version: '0.7.0', justUpdated: false, installKind: 'portable' }),
  checkUpdate: async (mirrorOverride?: string): Promise<UpdateCheckResult> => {
    await new Promise((r) => setTimeout(r, 450));
    const useCf = !!mirrorOverride?.trim();
    const base = (mirrorOverride?.trim() || 'https://cleara-app.pages.dev').replace(/\/+$/, '');
    return {
      currentVersion: '0.7.0',
      latestVersion: '0.7.1',
      tag: 'v0.7.1',
      hasUpdate: true,
      source: useCf ? 'cloudflare' : 'github',
      sourceLabel: useCf ? 'Cloudflare 国内极速镜像（自动切换）' : 'GitHub Releases 直连',
      installKind: 'portable',
      fileName: 'Cleara-v0.7.1-windows-x64-portable.exe',
      downloadUrl: useCf
        ? `${base}/releases/latest/Cleara-windows-x64-portable.exe`
        : 'https://github.com/privatevoidyou/Cleara/releases/download/v0.7.1/Cleara-v0.7.1-windows-x64-portable.exe',
      sizeBytes: 12_184_064,
      sha256: '177e2d56bf5fc0d196e295af4bef5071b4fc3f76c19e0aa9fed82b4cdb1c7a1f',
      notes: '• 全新四层深度清理分区、游戏核心包硬保护与多账号拆分\n• 内存加速 1:1 父子进程去重与无损整理\n• 支持 GitHub / Cloudflare 双源自动更新与便携版原地热升级',
      publishedAt: '2026-12-21T14:00:00Z',
      releasePage: 'https://github.com/privatevoidyou/Cleara/releases',
      fallbackUsed: useCf,
    };
  },
  downloadAndApplyUpdate: async (): Promise<UpdateApplyResult> => {
    for (const pct of [18, 46, 78, 100]) {
      previewUpdateListeners.forEach((fn) =>
        fn({
          phase: pct < 100 ? 'downloading' : 'verifying',
          downloadedBytes: Math.round((12_184_064 * pct) / 100),
          totalBytes: 12_184_064,
          percent: pct,
        }),
      );
      await new Promise((r) => setTimeout(r, 180));
    }
    previewUpdateListeners.forEach((fn) =>
      fn({ phase: 'ready', downloadedBytes: 12_184_064, totalBytes: 12_184_064, percent: 100 }),
    );
    return {
      launched: false,
      shouldExit: false,
      savedPath: 'C:\\Users\\User\\AppData\\Local\\Cleara\\Cleara.exe',
      message: '预览模式：已模拟下载并通过 SHA-256 完整性校验',
    };
  },

  scanAll: () => Promise.resolve(structuredClone(PREVIEW_SCAN)),
  lastScan: () => Promise.resolve(structuredClone(PREVIEW_SCAN)),
  scanDeep: () => Promise.resolve(structuredClone(PREVIEW_DEEP)),
  lastDeepScan: () => Promise.resolve(structuredClone(PREVIEW_DEEP)),
  disks: () => Promise.resolve(PREVIEW_DISKS),
  listInstalledApps: () => Promise.resolve(PREVIEW_APPS),
  uninstallApp: () => Promise.resolve('预览模式：真实桌面版会在此启动该软件的官方卸载向导。'),
  measureDir: (path: string): Promise<DirMeasure> =>
    Promise.resolve({ path, bytes: 1_200_000_000, files: 1200, sizeMb: 1144.4, sizeText: '1.12 GB' }),
  openInExplorer: () => Promise.resolve(),

  detectAgents: (): Promise<AgentInfo[]> =>
    Promise.resolve([
      {
        id: 'antigravity',
        name: 'Antigravity CLI (agy)',
        kind: 'cli',
        found: true,
        detail: '已就绪 · 已读取 8 个本机模型与档位（只读沙箱）',
        endpoint: '',
        models: ['gemini-4-neon', 'gemini-4-carbon', 'claude-opus-5-5', 'gemini-pro-orchestrator-neon'],
        defaultModel: 'gemini-4-neon',
        defaultEffort: 'high',
        catalog: [
          {
            id: 'gemini-4-neon',
            label: 'Gemini Neon',
            tools: true,
            context: 0,
            reasoning: true,
            reasoningLevels: ['low', 'medium', 'high', 'xhigh'],
            defaultReasoningLevel: 'high',
          },
          {
            id: 'gemini-4-carbon',
            label: 'Gemini Carbon',
            tools: true,
            context: 0,
            reasoning: true,
            reasoningLevels: ['low', 'medium', 'high'],
            defaultReasoningLevel: 'medium',
          },
          {
            id: 'gemini-helium',
            label: 'Gemini Helium',
            tools: true,
            context: 0,
            reasoning: true,
            reasoningLevels: ['low', 'medium', 'high', 'xhigh'],
            defaultReasoningLevel: 'high',
          },
          {
            id: 'claude-opus-5-5',
            label: 'Claude Opus 5.5',
            tools: true,
            context: 0,
            reasoning: true,
            reasoningLevels: ['low', 'medium', 'high'],
            defaultReasoningLevel: 'high',
          },
          {
            id: 'gemini-pro-orchestrator-neon',
            label: 'Orchestrator (Neon)',
            tools: true,
            context: 0,
            reasoning: false,
            reasoningLevels: [],
          },
        ],
      },
      {
        id: 'codex',
        name: 'Codex CLI',
        kind: 'cli',
        found: true,
        detail: '已就绪 · 默认 gpt-6.3-astra · 已同步 4 个模型档位（只读）',
        endpoint: '',
        models: ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6-luna'],
        defaultModel: 'gpt-6.3-astra',
        defaultEffort: 'ultra',
        catalog: [
          {
            id: 'gpt-6.3-astra',
            label: 'GPT-6.3-Astra',
            tools: true,
            context: 272000,
            reasoning: true,
            reasoningLevels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent'],
            defaultReasoningLevel: 'medium',
          },
          {
            id: 'gpt-6.2-sol',
            label: 'GPT-6.2-Sol',
            tools: true,
            context: 500000,
            reasoning: true,
            reasoningLevels: ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
            defaultReasoningLevel: 'low',
          },
          {
            id: 'gpt-6-luna',
            label: 'GPT-6-Luna',
            tools: true,
            context: 272000,
            reasoning: true,
            reasoningLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
            defaultReasoningLevel: 'medium',
          },
        ],
      },
      {
        id: 'magpie',
        name: 'Magpie 本地网关',
        kind: 'gateway',
        found: true,
        detail: '运行中 · 4 个聚合模型（支持 Antigravity/Claude/Codex/GLM 等）',
        endpoint: 'http://127.0.0.1:3425/v1',
        models: ['truesota/claude-opus-5-5', 'openai/gpt-6.3-astra'],
        defaultModel: 'truesota/claude-opus-5-5',
        catalog: [
          {
            id: 'truesota/claude-opus-5-5',
            label: 'Claude Opus 5.5 · TrueSOTA',
            tools: true,
            context: 1000000,
            reasoning: true,
            reasoningLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
          },
          {
            id: 'openai/gpt-6.3-astra',
            label: 'GPT-6.3 Astra · OpenAI',
            tools: true,
            context: 922000,
            reasoning: true,
            reasoningLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
          },
        ],
      },
      {
        id: 'claude',
        name: 'Claude Code',
        kind: 'cli',
        found: false,
        detail: '找到配置目录，但未检测到可执行的 claude 命令',
        endpoint: '',
        models: [],
      },
      {
        id: 'opencode',
        name: 'OpenCode CLI',
        kind: 'cli',
        found: false,
        detail: '找到 OpenCode 配置目录，未在 PATH 检测到 opencode 命令',
        endpoint: '',
        models: [],
      },
      {
        id: 'ollama',
        name: 'Ollama 本地模型',
        kind: 'local',
        found: false,
        detail: '未运行 · 启动本地 Ollama 后可自动连上',
        endpoint: 'http://127.0.0.1:11434/v1',
        models: [],
      },
      {
        id: 'lmstudio',
        name: 'LM Studio 本地服务',
        kind: 'local',
        found: false,
        detail: '未运行 · 开启 Local Server (1234 端口) 可自动连上',
        endpoint: 'http://127.0.0.1:1234/v1',
        models: [],
      },
    ]),

  probe: (): Promise<ProbeResult> =>
    Promise.resolve({ ok: true, status: 200, error: '', models: [] }),

  getSettings: () => Promise.resolve({ ...previewSettings }),
  getTheme: () => Promise.resolve(previewSettings.theme),
  getLanguage: () => Promise.resolve(previewSettings.language ?? 'auto'),
  settingsPath: () => Promise.resolve('C:\\Users\\User\\AppData\\Roaming\\cleaner\\settings.json'),
  saveSettings: (s: Settings) => {
    const hasKey = s.clearApiKey ? false : Boolean(s.apiKey.trim() || previewSettings.hasApiKey);
    previewSettings = {
      ...s,
      apiKey: '',
      hasApiKey: hasKey,
      apiKeyHint: hasKey ? 'sk-...****' : '',
      clearApiKey: false,
    };
    if (typeof s.autoTrimRamCdMins === 'number') {
      previewAutoTrimListeners.forEach((fn) => fn(s.autoTrimRamCdMins ?? 5));
    }
    return Promise.resolve({ ...previewSettings });
  },
  setAutoTrimRamCd: (mins: 0 | 5 | 10) => {
    previewSettings = { ...previewSettings, autoTrimRamCdMins: mins };
    previewAutoTrimListeners.forEach((fn) => fn(mins));
    return Promise.resolve(mins);
  },
  patchUiPrefs: (patch) => {
    previewSettings = { ...previewSettings, ...patch };
    return Promise.resolve({ ...previewSettings });
  },
  addWhitelistPaths: (paths: string[]): Promise<WhitelistUpdateResult> => {
    const added: string[] = [];
    const existing = new Set(previewSettings.whitelist.map((w) => w.toLowerCase()));
    const next = [...previewSettings.whitelist];
    for (const p of paths) {
      const clean = p.trim();
      if (clean && !existing.has(clean.toLowerCase())) {
        existing.add(clean.toLowerCase());
        next.push(clean);
        added.push(clean);
      }
    }
    previewSettings = { ...previewSettings, whitelist: next };
    return Promise.resolve({ settings: { ...previewSettings }, added });
  },
  removeWhitelistPaths: (paths: string[]): Promise<Settings> => {
    const rm = new Set(paths.map((p) => p.trim().toLowerCase()));
    previewSettings = {
      ...previewSettings,
      whitelist: previewSettings.whitelist.filter((w) => !rm.has(w.toLowerCase())),
    };
    return Promise.resolve({ ...previewSettings });
  },

  clearAgentProposals: (drive?: string) => {
    const norm = drive ? drive.trim().replace(/[\\/]+$/, '').toUpperCase() : '';
    const nextProps = norm
      ? previewAiSession.proposals.filter(
          (p) => !p.path.trim().replace(/\//g, '\\').toUpperCase().startsWith(`${norm}\\`),
        )
      : [];
    previewAiSession = { ...previewAiSession, proposals: nextProps };
    return Promise.resolve();
  },
  getAiSession: (): Promise<AiSessionSnapshot> => Promise.resolve({ ...previewAiSession }),
  saveAiChatHistory: (messages: PersistedChatMsg[]) => {
    previewAiSession = { ...previewAiSession, messages, updatedAt: Math.floor(Date.now() / 1000) };
    return Promise.resolve();
  },
  clearAiChatHistory: () => {
    previewAiSession = { ...previewAiSession, messages: [] };
    return Promise.resolve();
  },
  chatCancel: (requestId: string) => {
    cancelledReqs.add(requestId);
    return Promise.resolve();
  },
  chatStream: async (requestId: string, _messages: ChatMsg[]): Promise<ChatReply> => {
    cancelledReqs.delete(requestId);
    const emit = (e: ChatStreamEvent) => previewStreamListeners.forEach((fn) => fn(e));
    emit({ requestId, kind: 'tool', text: '', tool: 'cli_snapshot', model: 'Gemini Neon' });
    emit({ requestId, kind: 'status', text: '正在读取目录与磁盘占用…', tool: '', model: 'Gemini Neon' });
    await new Promise((r) => setTimeout(r, 900));
    if (cancelledReqs.has(requestId)) throw new Error('已停止生成');
    emit({ requestId, kind: 'tool', text: '', tool: 'antigravity_cli', model: 'Gemini Neon' });
    emit({ requestId, kind: 'status', text: 'AI 正在分析哪些能放心删、哪些别碰…', tool: '', model: 'Gemini Neon' });
    await new Promise((r) => setTimeout(r, 1100));
    if (cancelledReqs.has(requestId)) throw new Error('已停止生成');

    const reply = [
      '**🟢 放心删**',
      '- **npm 下载缓存**（109 MB）— 删后不影响已装工具，下次需要会自动重下。',
      '- **用户临时文件与显卡缓存**（268 MB）— 纯运行垃圾，放心清理。',
      '',
      '**🟡 建议删（看你需要）**',
      '- **`<用户目录>\\.codex\\sessions`**（6.44 GB）— 删后只清旧聊天记录，不影响登录。',
      '',
      '**🔴 别乱删**',
      '- **已安装软件目录**（2.04 GB）— 这是软件本体，想删请用下方官方卸载卡片。',
    ].join('\n');
    for (let i = 0; i < reply.length; i += 10) {
      if (cancelledReqs.has(requestId)) {
        throw new Error('已停止生成');
      }
      emit({ requestId, kind: 'delta', text: reply.slice(i, i + 10), tool: '', model: 'Gemini Neon' });
      await new Promise((r) => setTimeout(r, 20));
    }
    emit({ requestId, kind: 'done', text: '', tool: '', model: 'Gemini Neon' });
    return {
      content: reply,
      tools: ['cli_snapshot', 'antigravity_cli'],
      offline: false,
      model: 'Gemini Neon',
      proposals: [],
      uninstallProposals: [],
    };
  },
  extractChatProposals: (): Promise<ExtractProposalsResult> =>
    Promise.resolve({
      proposals: [],
      rejectedCount: 0,
      rejectedReasons: [],
      hasAppRoot: false,
      message: '预览模式：未提取到可清理路径',
    }),

  planCleanup: async (
    items: JobItem[],
    deleteModeOverride?: 'permanent' | 'recycle' | null,
  ): Promise<Plan> => {
    const plan: Plan = {
      planId: `pl_preview_${Date.now()}`,
      deleteMode: deleteModeOverride ?? previewSettings.deleteMode,
      files: items.length * 100,
      bytes: items.length * 200_000_000,
      needsAdmin: false,
      requiresAck: items.some(
        (i) => i.cat === 'big' || i.cat === 'deep_media' || i.id === 'sys_recycle' || !!i.allowLocked,
      ),
      bigCount: items.filter((i) => i.cat === 'big').length,
      mediaCount: items.filter((i) => i.cat === 'deep_media').length,
      chatDbCount: items.filter((i) => i.id.includes('_db')).length,
      lockedUnlockCount: items.filter((i) => !!i.allowLocked).length,
      runningChatApps: [],
      blocked: [],
      unsupported: [],
      emptyItemIds: [],
    };
    previewLastPlan = plan;
    return plan;
  },

  cancelPlan: () => Promise.resolve(),
  cancelClean: () => Promise.resolve(),
  setPlanDeleteMode: async (planId: string, deleteMode: 'permanent' | 'recycle'): Promise<Plan> => {
    if (previewLastPlan && previewLastPlan.planId === planId) {
      previewLastPlan = { ...previewLastPlan, deleteMode };
      return previewLastPlan;
    }
    return {
      planId,
      deleteMode,
      files: 100,
      bytes: 200_000_000,
      needsAdmin: false,
      requiresAck: true,
      bigCount: 0,
      mediaCount: 0,
      chatDbCount: 0,
      lockedUnlockCount: 0,
      runningChatApps: [],
      blocked: [],
      unsupported: [],
      emptyItemIds: [],
    };
  },

  runCleanup: async (): Promise<JobResult> => {
    const emit = (p: CleanProgress) => previewCleanListeners.forEach((fn) => fn(p));
    emit({
      phase: 'done',
      itemId: '',
      itemName: '清理完成',
      itemDoneFiles: 100,
      itemTotalFiles: 100,
      itemFreedBytes: 200_000_000,
      completedIds: ['sys_temp'],
      doneFiles: 100,
      totalFiles: 100,
      freedBytes: 200_000_000,
      skippedFiles: 0,
      currentFile: '',
    });
    return {
      batchId: String(Math.floor(Date.now() / 1000)),
      entries: [],
      deletedFiles: 100,
      deletedBytes: 200_000_000,
      skippedInUse: 0,
      skippedNoPermission: 0,
      skippedChanged: 0,
      skippedItems: [],
      failed: [],
      lockedBy: [],
      elevated: true,
      error: '',
    };
  },

  listJournal: (): Promise<JournalEntry[]> => Promise.resolve([]),
  getCleanStats: (): Promise<CleanStats> => Promise.resolve({ ...previewCleanStats }),
  clearJournal: () => Promise.resolve(),
  journalPath: () => Promise.resolve('C:\\Users\\User\\AppData\\Roaming\\cleaner\\journal.jsonl'),
  openRecycleBin: () => Promise.resolve(),
  locksForItem: () => Promise.resolve([]),

  listStartupItems: () => Promise.resolve([...previewStartup]),
  setStartupEnabled: (id: string, enabled: boolean) => {
    previewStartup = previewStartup.map((s) => (s.id === id ? { ...s, enabled } : s));
    return Promise.resolve(previewStartup.find((s) => s.id === id)!);
  },
  deleteStartupOrphan: (id: string) => {
    previewStartup = previewStartup.filter((s) => s.id !== id);
    return Promise.resolve('预览模式：已清除该失效残留启动项');
  },
  deleteAllStartupOrphans: (): Promise<StartupCleanupResult> => {
    const before = previewStartup.length;
    previewStartup = previewStartup.filter((s) => s.targetExists);
    const removed = before - previewStartup.length;
    return Promise.resolve({
      deletedCount: removed,
      skippedAdminCount: 0,
      failed: [],
      message: removed > 0 ? `预览模式：已清除 ${removed} 项失效残留` : '当前没有失效残留',
    });
  },
  listUninstallLeftovers: (): Promise<UninstallLeftover[]> => Promise.resolve([]),
  cleanUninstallLeftovers: (): Promise<CleanLeftoversResult> =>
    Promise.resolve({
      deletedCount: 0,
      skippedAdminCount: 0,
      failed: [],
      remaining: [],
      message: '预览模式：已清除失效卸载残留',
    }),
  scanAppResiduals: (appName: string, _publisher: string, installLocation: string): Promise<AppResidualDir[]> =>
    Promise.resolve(
      installLocation
        ? [
            {
              id: 'res_0',
              path: installLocation,
              kind: 'install_dir',
              kindLabel: '原安装目录残留',
              sizeBytes: 38 * 1024 * 1024,
              sizeText: '38.0 MB',
              files: 124,
              reason: `「${appName}」卸载后遗留的原安装目录`,
            },
          ]
        : [],
    ),
  cleanAppResiduals: (paths: string[], deleteMode: 'recycle' | 'permanent'): Promise<CleanAppResidualsResult> =>
    Promise.resolve({
      deletedFiles: paths.length * 10,
      freedBytes: paths.length * 12 * 1024 * 1024,
      removedDirs: paths.length,
      skippedCount: 0,
      failedCount: 0,
      deleteMode,
      message:
        deleteMode === 'recycle'
          ? '预览模式：已将勾选的残留目录安全移入回收站'
          : '预览模式：已彻底清理勾选的残留目录',
    }),

  diagnoseCDrive: (): Promise<DiskDiagnoseResult> =>
    Promise.resolve({
      drive: 'C:',
      scannedAt: Math.floor(Date.now() / 1000),
      elapsedMs: 600,
      elevated: true,
      truncated: false,
      totalBytes: Math.round(248.5 * GB),
      usedBytes: Math.round(180.6 * GB),
      freeBytes: Math.round(67.9 * GB),
      accountedBytes: Math.round(110 * GB),
      otherBytes: Math.round(70.6 * GB),
      pagefileBytes: Math.round(16 * GB),
      hiberfilBytes: 0,
      bestAltDrive: 'D:',
      bestAltFreeGb: 80.9,
      snapshotCount: 1,
      shadowReadable: true,
      virtualMemory: {
        autoManaged: true,
        configuredEntries: ['?:\\pagefile.sys'],
        activeEntries: ['C:\\pagefile.sys'],
        cPagefileBytes: Math.round(16 * GB),
        pagefileOnOsVolume: true,
        hiberbootEnabled: true,
        ramTotalMb: 16384,
        commitUsedMb: 1200,
        commitLimitMb: 32768,
        pendingReboot: false,
        orphanPagefiles: [],
        altDrives: [['D:', 80.9]],
      },
      duplicateDriverBytes: 0,
      duplicateDriverGroups: 0,
      caveats: [],
      groups: [],
      recentGrowers: [],
      vsPrev: null,
      vsFirst: null,
      actions: [],
    }),

  getVirtualMemoryInfo: (): Promise<VirtualMemoryInfo> =>
    Promise.resolve({
      autoManaged: true,
      configuredEntries: ['?:\\pagefile.sys'],
      activeEntries: ['C:\\pagefile.sys'],
      cPagefileBytes: Math.round(16 * GB),
      pagefileOnOsVolume: true,
      hiberbootEnabled: true,
      ramTotalMb: 16384,
      commitUsedMb: 1200,
      commitLimitMb: 32768,
      pendingReboot: false,
      orphanPagefiles: [],
      altDrives: [['D:', 80.9]],
    }),

  configureVirtualMemory: (mode, targetDrive): Promise<VirtualMemoryInfo> =>
    Promise.resolve({
      autoManaged: mode === 'auto',
      configuredEntries:
        mode === 'auto'
          ? ['?:\\pagefile.sys']
          : mode === 'move_off_c'
            ? [`${targetDrive || 'D:'}\\pagefile.sys 0 0`]
            : ['C:\\pagefile.sys 1024 2048', `${targetDrive || 'D:'}\\pagefile.sys 0 0`],
      activeEntries: ['C:\\pagefile.sys'],
      cPagefileBytes: Math.round(16 * GB),
      pagefileOnOsVolume: mode !== 'move_off_c',
      hiberbootEnabled: true,
      ramTotalMb: 16384,
      commitUsedMb: 1200,
      commitLimitMb: 32768,
      pendingReboot: mode !== 'auto',
      orphanPagefiles: [],
      altDrives: [['D:', 80.9]],
    }),

  openSystemTool: () => Promise.resolve('预览模式：真实桌面版会打开对应 Windows 工具'),
  openExternalUrl: (url: string) => {
    if (/^https?:\/\//i.test(url)) window.open(url, '_blank', 'noopener,noreferrer');
    return Promise.resolve();
  },

  boosterMem: (): Promise<MemStatus> =>
    Promise.resolve({
      percent: previewMemPct,
      totalBytes: 32 * GB,
      usedBytes: Math.round(((32 * previewMemPct) / 100) * GB),
      availBytes: Math.round(((32 * (100 - previewMemPct)) / 100) * GB),
    }),

  boosterScan: (): Promise<BoosterSnapshot> =>
    Promise.resolve({
      memory: {
        percent: previewMemPct,
        totalBytes: 32 * GB,
        usedBytes: Math.round(((32 * previewMemPct) / 100) * GB),
        availBytes: Math.round(((32 * (100 - previewMemPct)) / 100) * GB),
      },
      elevated: true,
      appCount: 1,
      bgCount: 8,
      bgGroupCount: 0,
      portCount: 0,
      groups: [
        {
          key: 'c:\\program files\\google\\chrome\\application\\chrome.exe',
          name: 'Google Chrome',
          windowTitle: 'Chrome',
          exeName: 'chrome.exe',
          path: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          kind: 'foreground',
          iconData: '',
          processCount: 8,
          privateBytes: Math.round(1.2 * GB),
          workingSetBytes: Math.round(1.0 * GB),
          sizeText: '1.20 GB',
          childrenNames: [],
          ports: [],
          checked: previewBoosterCfg.checked.includes('c:\\program files\\google\\chrome\\application\\chrome.exe'),
        },
      ],
      ports: [],
      whitelist: [...previewBoosterCfg.whitelist],
      config: { ...previewBoosterCfg },
      autoTrimRamCdMins: previewSettings.autoTrimRamCdMins ?? 5,
    }),

  boosterTrimGroup: () => Promise.resolve('预览模式：已整理该进程组内存'),
  boosterKillPort: (_pid, _c, port) => Promise.resolve(`预览模式：已释放端口 :${port}`),
  boosterSetChecked: (key: string, checked: boolean) => {
    const k = key.toLowerCase();
    previewBoosterCfg = {
      ...previewBoosterCfg,
      checked: checked
        ? Array.from(new Set([...previewBoosterCfg.checked, k]))
        : previewBoosterCfg.checked.filter((x) => x !== k),
    };
    previewBoosterCfgListeners.forEach((fn) => fn({ ...previewBoosterCfg }));
    return Promise.resolve({ ...previewBoosterCfg });
  },
  boosterUpdateWhitelist: (key: string, add: boolean) => {
    const k = key.toLowerCase();
    previewBoosterCfg = {
      ...previewBoosterCfg,
      whitelist: add
        ? Array.from(new Set([...previewBoosterCfg.whitelist, k]))
        : previewBoosterCfg.whitelist.filter((x) => x !== k),
      checked: add ? previewBoosterCfg.checked.filter((x) => x !== k) : previewBoosterCfg.checked,
    };
    previewBoosterCfgListeners.forEach((fn) => fn({ ...previewBoosterCfg }));
    return Promise.resolve({ ...previewBoosterCfg });
  },
  boosterSaveConfig: (cfg: BoosterConfig) => {
    previewBoosterCfg = { ...cfg };
    previewBoosterCfgListeners.forEach((fn) => fn({ ...previewBoosterCfg }));
    return Promise.resolve({ ...previewBoosterCfg });
  },
  boosterPatchOptions: (trimMemory: boolean, killTree: boolean, deepTrim: boolean) => {
    previewBoosterCfg = { ...previewBoosterCfg, trimMemory, killTree, deepTrim };
    previewBoosterCfgListeners.forEach((fn) => fn({ ...previewBoosterCfg }));
    return Promise.resolve({ ...previewBoosterCfg });
  },
  boosterRun: (): Promise<BoostReport> => {
    const before = previewMemPct;
    previewMemPct = Math.max(48, before - 6);
    return Promise.resolve({
      closedGroups: 0,
      closedProcs: 0,
      closedBytes: 0,
      retainedGroups: 0,
      trimmedProcs: 8,
      trimmedBytes: 320_000_000,
      deepTrimmed: false,
      deniedCount: 0,
      realAvailGain: Math.round(((before - previewMemPct) * 32 * GB) / 100),
      beforePercent: before,
      afterPercent: previewMemPct,
      summary: '预览模式：已整理后台内存',
    });
  },
  closeBlockingApps: (exeNames: string[]): Promise<CloseAppsResult> =>
    Promise.resolve({
      closedProcs: exeNames.length,
      deniedCount: 0,
      freedBytes: 260_000_000,
      remainingExes: [],
      message: '预览模式：已安全关闭占用程序',
    }),

  toggleBoosterPopup: () => Promise.resolve(),
  showMainWindow: () => Promise.resolve(),
  maybeCaptureWeeklyDiskSnapshot: () => Promise.resolve(false),
  quitApp: () => Promise.resolve(),

  onProgress: () => Promise.resolve(() => {}),
  onDeepProgress: () => Promise.resolve(() => {}),
  onChatStream: (cb) => {
    previewStreamListeners.add(cb);
    return Promise.resolve(() => {
      previewStreamListeners.delete(cb);
    });
  },
  onCleanProgress: (cb) => {
    previewCleanListeners.add(cb);
    return Promise.resolve(() => {
      previewCleanListeners.delete(cb);
    });
  },
  onPlanProgress: () => Promise.resolve(() => {}),
  onDiagnoseProgress: () => Promise.resolve(() => {}),
  onBoosterOpened: () => Promise.resolve(() => {}),
  onMainShown: () => Promise.resolve(() => {}),
  onBoosterChanged: () => Promise.resolve(() => {}),
  onBoosterConfigChanged: (cb) => {
    previewBoosterCfgListeners.add(cb);
    return Promise.resolve(() => {
      previewBoosterCfgListeners.delete(cb);
    });
  },
  onAutoTrimChanged: (cb) => {
    previewAutoTrimListeners.add(cb);
    return Promise.resolve(() => {
      previewAutoTrimListeners.delete(cb);
    });
  },
  onThemeChanged: () => Promise.resolve(() => {}),
  onLanguageChanged: () => Promise.resolve(() => {}),
  onAppBusy: () => Promise.resolve(() => {}),
  onUpdateProgress: (cb) => {
    previewUpdateListeners.add(cb);
    return Promise.resolve(() => {
      previewUpdateListeners.delete(cb);
    });
  },
};
