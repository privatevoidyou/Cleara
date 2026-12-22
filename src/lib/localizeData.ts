import type {
  AgentInfo,
  AppInfo,
  AppResidualDir,
  DeepCleanItem,
  DiagnoseAction,
  DiagnoseEntry,
  DiagnoseGroup,
  ScanItem,
  StartupItem,
} from '../types';
import { isEnglish } from './i18n.ts';

const QUICK_CAT_EN: Record<string, string> = {
  sys: 'System Junk',
  app: 'App Caches',
  lnk: 'Broken Shortcuts',
  reg: 'Uninstall Leftovers',
  big: 'Large Files',
  agent: 'AI Picks',
};

const QUICK_ITEM_EN: Record<string, { name: string; why: string }> = {
  sys_temp: {
    name: 'User & App Temp Files',
    why: 'Temporary installer and runtime files under your user profile (never touches C:\\Windows; skips files modified within 2 hours or in use).',
  },
  sys_thumb: {
    name: 'Thumbnail Cache',
    why: 'Folder preview thumbnails. Windows rebuilds them automatically when you open folders.',
  },
  sys_shader: {
    name: 'GPU Shader Cache',
    why: 'DirectX / NVIDIA / AMD / Intel shader caches. Games rebuild them automatically as needed.',
  },
  sys_win_update: {
    name: 'Windows Update Download Cache',
    why: 'Downloaded update installer caches safe to clear after updates finish.',
  },
  sys_crash: {
    name: 'App Crash Dumps',
    why: 'Diagnostic dump files generated when apps crash. Safe to remove unless actively debugging.',
  },
  sys_wer: {
    name: 'Windows Error Reports',
    why: 'Historical Windows error reporting queues and archives. Safe to clear.',
  },
  sys_logs: {
    name: 'System & App Log Files',
    why: 'Diagnostic logs created by apps and services. Safe to clear.',
  },
  sys_font: {
    name: 'Font & Icon Cache',
    why: 'Rebuilt automatically by Windows on next launch.',
  },
  sys_recycle: {
    name: 'Recycle Bin',
    why: 'Files currently in your Windows Recycle Bin across all drives. Review before emptying.',
  },
  reg_leftover: {
    name: 'Uninstall Registry Leftovers',
    why: 'Orphaned uninstall records whose program folder and uninstaller no longer exist.',
  },
  lnk_broken: {
    name: 'Broken Shortcuts',
    why: 'Desktop and Start Menu shortcuts pointing to targets that no longer exist.',
  },
  app_edge: {
    name: 'Microsoft Edge Cache',
    why: 'Browser web cache only. Passwords, bookmarks, history, and cookies are untouched.',
  },
  app_chrome: {
    name: 'Google Chrome Cache',
    why: 'Browser web cache only. Passwords, bookmarks, history, and cookies are untouched.',
  },
  app_firefox: {
    name: 'Firefox Cache',
    why: 'Browser web cache only. Passwords, bookmarks, history, and cookies are untouched.',
  },
  app_brave: {
    name: 'Brave Browser Cache',
    why: 'Browser web cache only. Passwords, bookmarks, history, and cookies are untouched.',
  },
  app_wechat: {
    name: 'WeChat Runtime Cache & Logs',
    why: 'Runtime webview caches, patches, and logs only. Chat messages, photos, and videos are untouched.',
  },
  app_qq: {
    name: 'QQ / QQNT Runtime Cache',
    why: 'Runtime cache and logs only. Chat databases and received files are untouched.',
  },
  app_feishu: {
    name: 'Feishu / Lark Cache',
    why: 'App webview cache and logs. Rebuilt automatically on next launch.',
  },
  app_dingtalk: {
    name: 'DingTalk Cache',
    why: 'App webview cache and logs. Rebuilt automatically on next launch.',
  },
  app_wps: {
    name: 'WPS Office Cache',
    why: 'Template and runtime cache only. Your documents and cloud files are untouched.',
  },
  app_netease: {
    name: 'NetEase Cloud Music Cache',
    why: 'Cached streaming audio and cover art. Re-downloads automatically when played.',
  },
  app_jianying: {
    name: 'CapCut / Jianying Temp Cache',
    why: 'Temporary runtime cache only. Draft projects and source videos are untouched.',
  },
  app_steam: {
    name: 'Steam Browser Cache & Logs',
    why: 'Steam store web cache and client logs. Installed games and saves are untouched.',
  },
  app_epic: {
    name: 'Epic Games Launcher Cache',
    why: 'Launcher web cache and logs. Installed games are untouched.',
  },
  app_vscode: {
    name: 'VS Code / Cursor Cache',
    why: 'Editor GPU/web cache and logs. Extensions, settings, and workspaces are untouched.',
  },
  app_electron_updater: {
    name: 'Desktop App Leftover Updaters',
    why: 'Downloaded installer packages left behind after Electron/desktop apps finished updating.',
  },
  app_electron_extra: {
    name: 'Other Desktop App Web Caches',
    why: 'Auto-discovered Chromium/Electron/WebView2 runtime caches across installed desktop apps.',
  },
};

const DEEP_GROUP_EN: Record<string, string> = {
  social: 'Chat & Office',
  browser: 'Browsers',
  media: 'Media & Creative',
  game: 'Games & GPU',
  netdisk: 'Cloud & Downloads',
  dev: 'Dev & AI Tools',
  other_app: 'Other Apps',
  big: 'Large Files',
};

const DIAGNOSE_GROUP_EN: Record<string, { name: string; summary: string }> = {
  mem: {
    name: 'Virtual Memory & Hibernation',
    summary: 'Windows pagefile.sys, hiberfil.sys, and swapfile.sys locked by the OS kernel.',
  },
  chat_browser: {
    name: 'Chat & Browser Data',
    summary: 'Messaging media/databases and browser profile caches stored on C:.',
  },
  user_app: {
    name: 'AppData & Hidden User Folders',
    summary: 'App caches, AI tool histories, and dot-folders under your user directory.',
  },
  sys_grow: {
    name: 'Windows Updates, Drivers & Restore Points',
    summary: 'System updates, driver store packages, and System Protection shadow copies.',
  },
  apps: {
    name: 'Installed Programs',
    summary: 'Large applications installed under Program Files or user app folders.',
  },
  personal: {
    name: 'Personal Libraries',
    summary: 'Desktop, Downloads, Documents, Videos, and Pictures on C:.',
  },
};

const DIAGNOSE_ACTION_EN: Record<string, { title: string; label?: string }> = {
  act_pagefile: { title: 'Move or shrink C: virtual memory (pagefile.sys)' },
  act_hiberfil: { title: 'Review hibernation file (hiberfil.sys)' },
  act_win_update: { title: 'Clean Windows Update & system files via Disk Cleanup', label: 'Open Disk Cleanup' },
  act_shadow: { title: 'Adjust System Restore shadow copy limit', label: 'System Protection' },
  act_chat_browser: { title: 'Clean chat & browser caches in Deep Clean', label: 'Open Deep Clean' },
  act_user_hidden: { title: 'Inspect large AppData & hidden dot-folders', label: 'Ask AI / Deep Clean' },
  act_uninstall_apps: { title: 'Uninstall large unused programs', label: 'Open Uninstaller' },
  act_downloads: { title: 'Review large files in Downloads / Desktop', label: 'Open Folder' },
  act_quick_clean: { title: 'Run Quick Clean for temp files & caches', label: 'Go to Quick Clean' },
};

const COMMON_PHRASE_MAP: Array<[string, string]> = [
  ['系统临时垃圾', 'System Temp Junk'],
  ['应用运行缓存', 'App Runtime Caches'],
  ['系统与软件缓存', 'System & App Caches'],
  ['浏览器缓存', 'Browser Caches'],
  ['微信', 'WeChat'],
  ['企业微信', 'WeCom'],
  ['飞书', 'Feishu / Lark'],
  ['钉钉', 'DingTalk'],
  ['剪映', 'Jianying / CapCut'],
  ['网易云音乐', 'NetEase Cloud Music'],
  ['QQ 音乐', 'QQ Music'],
  ['酷狗音乐', 'Kugou Music'],
  ['酷我音乐', 'Kuwo Music'],
  ['汽水音乐', 'Soda Music'],
  ['腾讯会议', 'Tencent Meeting'],
  ['腾讯视频', 'Tencent Video'],
  ['爱奇艺', 'iQIYI'],
  ['优酷', 'Youku'],
  ['芒果 TV', 'Mango TV'],
  ['哔哩哔哩', 'Bilibili'],
  ['抖音', 'Douyin'],
  ['百度网盘', 'Baidu Netdisk'],
  ['夸克网盘', 'Quark Cloud'],
  ['阿里云盘', 'Aliyun Drive'],
  ['迅雷', 'Thunder'],
  ['米哈游', 'miHoYo'],
  ['战网', 'Battle.net'],
  ['手机整机备份', 'Phone Full Backup'],
  ['显卡驱动旧解压包', 'Old GPU Driver Unpack'],
  ['重复下载的安装包副本', 'Duplicate Downloaded Installers'],
  ['30 天前旧安装包', 'Old Installers (30+ days)'],
  ['聊天图片与视频', 'Chat Photos & Videos'],
  ['聊天接收文件', 'Chat Received Files'],
  ['聊天文字数据库', 'Chat Message Database'],
  ['朋友圈与缓存', 'Moments & Media Cache'],
  ['运行缓存', 'Runtime Cache'],
  ['网页缓存', 'Web Cache'],
  ['界面缓存', 'UI Cache'],
  ['媒体缓存', 'Media Cache'],
  ['日志与临时文件', 'Logs & Temp Files'],
  ['旧更新安装包', 'Old Update Installers'],
  ['游戏资源大包', 'Game Asset Package'],
  ['虚拟磁盘镜像', 'Virtual Disk Image'],
  ['本地大模型权重', 'Local LLM Model Weights'],
  ['AI 会话与项目记录', 'AI Session & Project History'],
  ['大文件目录', 'Large Files Folder'],
  ['全盘大文件', 'Large Files'],
  ['（全部）', ' (All)'],
  ['未占用', 'Not locked'],
  ['展开后实时检测', 'Check on expand'],
  ['正在检测占用…', 'Checking locks…'],
  ['系统回收站（全部磁盘）', 'Windows Recycle Bin (all drives)'],
];

function translateKnownPhrases(raw: string): string {
  let out = raw;
  for (const [zh, en] of COMMON_PHRASE_MAP) {
    if (out.includes(zh)) {
      out = out.split(zh).join(en);
    }
  }
  return out;
}

export function locCatName(id: string, fallback: string, en = isEnglish()): string {
  if (!en) return fallback;
  return QUICK_CAT_EN[id] ?? translateKnownPhrases(fallback);
}

export function locScanItemName(item: Pick<ScanItem, 'id' | 'name'>, en = isEnglish()): string {
  if (!en) return item.name;
  const hit = QUICK_ITEM_EN[item.id];
  if (hit) return hit.name;
  return translateKnownPhrases(item.name);
}

export function locScanItemWhy(item: Pick<ScanItem, 'id' | 'why'>, en = isEnglish()): string {
  if (!en) return item.why;
  const hit = QUICK_ITEM_EN[item.id];
  if (hit) return hit.why;
  if (/[一-龥]/.test(item.why)) {
    return translateKnownPhrases(item.why);
  }
  return item.why;
}

export function locScanItemLock(lock: string, en = isEnglish()): string {
  if (!en) return lock;
  if (lock === '展开后实时检测') return 'Checks on expand';
  if (lock === '未占用') return 'Not in use';
  if (lock === '只读检查') return 'Read-only check';
  if (lock.startsWith('正在被')) return lock.replace('正在被', 'In use by ').replace('占用', '');
  return translateKnownPhrases(lock);
}

export function locRelTime(raw: string, en = isEnglish()): string {
  if (!en || !raw) return raw;
  if (raw === '刚刚') return 'Just now';
  if (raw === '今天') return 'Today';
  if (raw === '昨天') return 'Yesterday';
  const mMin = raw.match(/^(\d+)\s*分钟前$/);
  if (mMin) return `${mMin[1]}m ago`;
  const mHr = raw.match(/^(\d+)\s*小时前$/);
  if (mHr) return `${mHr[1]}h ago`;
  const mDay = raw.match(/^(\d+)\s*天前$/);
  if (mDay) return `${mDay[1]}d ago`;
  const mMo = raw.match(/^(\d+)\s*个月前$/);
  if (mMo) return `${mMo[1]}mo ago`;
  if (raw.includes('30 天以上')) return '30+ days ago';
  if (raw.includes('1 年以上') || raw.includes('超过 1 年')) return '1+ year ago';
  return raw;
}

export function locDeepGroupName(id: string, fallback: string, en = isEnglish()): string {
  if (!en) return fallback;
  return DEEP_GROUP_EN[id] ?? translateKnownPhrases(fallback);
}

export function locDeepItemName(item: Pick<DeepCleanItem, 'id' | 'name' | 'appName' | 'kind'>, en = isEnglish()): string {
  if (!en) return item.name;
  if (item.id === 'deep_dup_installers') return 'Duplicate Downloaded Installers';
  if (item.id === 'deep_old_installers') return 'Old Downloaded Installers (30+ days)';
  return translateKnownPhrases(item.name);
}

export function locDeepItemWhy(item: Pick<DeepCleanItem, 'kind' | 'why'>, en = isEnglish()): string {
  if (!en) return item.why;
  if (!/[一-龥]/.test(item.why)) return item.why;
  switch (item.kind) {
    case 'cache':
      return 'Re-creatable app cache or temporary data. Safe to clear; the app rebuilds it automatically if needed.';
    case 'chat_media':
      return 'Cached chat photos, videos, or received files. Clearing frees space; expired cloud files cannot be re-downloaded.';
    case 'chat_db':
      return 'Local chat message database. Deleting permanently removes local message history—back up first if needed.';
    case 'ai_data':
      return 'Local AI coding assistant session logs or project history. Deleting removes past transcripts.';
    case 'model_cache':
      return 'Downloaded local AI model weights or shared cache. Deleting requires re-downloading large model files.';
    case 'mobile_backup':
      return 'Full phone backup stored on your PC. Deleting permanently erases this device backup—verify before removing.';
    case 'web_data':
      return 'Offline website storage (IndexedDB / CacheStorage). Clearing does not erase saved browser passwords or bookmarks.';
    case 'installer':
      return 'Downloaded installer files (.exe / .msi / .iso) or duplicate copies that are usually no longer needed after installation.';
    case 'game_body':
      return 'Core game asset package or virtual disk image (locked by default). Unlock only if you intentionally want to remove these files.';
    case 'big_file':
      return 'Large files (≥ 200 MB) grouped by folder. Inspect samples before deleting.';
    default:
      return translateKnownPhrases(item.why);
  }
}

export function locDeepItemGuide(item: Pick<DeepCleanItem, 'kind' | 'guide'>, en = isEnglish()): string {
  if (!en || !item.guide) return item.guide;
  if (!/[一-龥]/.test(item.guide)) return item.guide;
  if (item.kind === 'chat_db') {
    return 'Close the chat app before cleaning, or export/back up important chats inside the app first.';
  }
  if (item.kind === 'mobile_backup') {
    return 'Confirm you have another backup on your phone or iCloud/cloud before removing PC backups.';
  }
  if (item.kind === 'game_body') {
    return 'Prefer uninstalling the game via Steam / Epic / Uninstaller rather than deleting raw asset files.';
  }
  return translateKnownPhrases(item.guide);
}

export function locStartupHint(item: StartupItem, en = isEnglish()): string {
  if (!en) {
    return item.impactHint || (item.targetExists ? '' : '原软件可能已卸载，但残留了无效自启记录，可放心清除');
  }
  if (!item.targetExists) {
    return 'Target executable no longer exists (likely already uninstalled). Safe to remove this leftover entry.';
  }
  if (item.protected) {
    return 'Core Windows, security, or hardware driver component. Recommended to keep enabled.';
  }
  if (item.duplicate) {
    return 'Duplicate startup entry for the same app. Keeping only one enabled is enough.';
  }
  if (item.category === 'security') {
    return 'Security guard or hardware driver tray utility. Usually best kept enabled.';
  }
  const text = `${item.name} ${item.displayName ?? ''} ${item.exePath ?? ''} ${item.command}`.toLowerCase();
  if (text.includes('cleara')) {
    return 'Keeps Cleara Memory Booster quietly ready in the tray. Disabling only stops auto-start.';
  }
  if (item.category === 'updater') {
    return 'Background auto-updater. Disabling speeds up boot without affecting the app itself.';
  }
  if (/(onedrive|baidunetdisk|quark|alidrive|123pan|icloud|dropbox|google drive|jianguoyun)/.test(text)) {
    return 'Stops auto cloud sync on boot; files will still sync whenever you open the app manually.';
  }
  if (/(wechat|weixin|qq|tim|feishu|lark|dingtalk|wxwork|telegram|discord|slack)/.test(text)) {
    return 'Stops auto-launching chat on boot for a faster login; open manually when needed.';
  }
  if (/(steam|epic|wegame|battle\.net|riot|mihoyo|uu|leigod|xunyou|qiyou|biubiu)/.test(text)) {
    return 'Game launchers use noticeable RAM at startup. Safe to disable and launch before gaming.';
  }
  if (/(cloudmusic|qqmusic|kugou|kuwo|spotify|bilibili|iqiyi|youku|qqlive|edge|chrome)/.test(text)) {
    return 'Does not affect playback or browsing; simply disables auto-launch on Windows startup.';
  }
  if (/(sogou|wetype|iflytek|baiduime|logi|lghub|razer|corsair)/.test(text)) {
    return 'Peripheral or IME companion tray. Keep on if you use custom hotkeys/lighting; otherwise optional.';
  }
  return 'Only disables auto-start at boot; the app continues working normally when opened manually.';
}

export function locStartupProtectedReason(reason?: string, en = isEnglish()): string {
  if (!en || !reason) return reason ?? '';
  if (!/[一-龥]/.test(reason)) return reason;
  return 'System / security / hardware driver protected entry';
}

export function locDiagnoseGroup(g: DiagnoseGroup, en = isEnglish()): { name: string; summary: string } {
  if (!en) return { name: g.name, summary: g.summary };
  const hit = DIAGNOSE_GROUP_EN[g.id];
  if (hit) return hit;
  return { name: translateKnownPhrases(g.name), summary: translateKnownPhrases(g.summary) };
}

export function locDiagnoseEntryName(e: DiagnoseEntry, en = isEnglish()): string {
  if (!en) return e.name;
  return translateKnownPhrases(e.name);
}

export function locDiagnoseAction(a: DiagnoseAction, en = isEnglish()): { title: string; label: string; prio: string } {
  if (!en) return { title: a.title, label: a.actionLabel, prio: a.priorityLabel };
  const hit = DIAGNOSE_ACTION_EN[a.id];
  const prio = a.priority === 'high' ? 'High impact' : a.priority === 'medium' ? 'Recommended' : 'Optional';
  return {
    title: hit?.title ?? translateKnownPhrases(a.title),
    label: hit?.label ?? translateKnownPhrases(a.actionLabel),
    prio,
  };
}

export function locResidualKind(d: AppResidualDir, en = isEnglish()): string {
  if (!en) return d.kindLabel;
  if (d.kind === 'install_dir') return 'Install Dir Leftover';
  if (d.kind === 'appdata_cache') return 'AppData Cache Leftover';
  if (d.kind === 'program_data') return 'ProgramData Leftover';
  return d.kindLabel;
}

export function locResidualReason(d: AppResidualDir, en = isEnglish()): string {
  if (!en) return d.reason;
  if (d.kind === 'install_dir') {
    return 'Original installation folder still remains on disk after uninstallation.';
  }
  if (d.kind === 'appdata_cache') {
    return 'App-specific cache/config folder under AppData matching the uninstalled app.';
  }
  return 'Leftover folder under ProgramData matching the uninstalled app.';
}

export function locAppCategory(cat?: string, en = isEnglish()): string {
  if (!en) {
    switch (cat) {
      case 'game': return '游戏';
      case 'social': return '社交办公';
      case 'media': return '影音创作';
      case 'dev': return '开发工具';
      case 'system': return '运行库/系统';
      default: return '常用工具';
    }
  }
  switch (cat) {
    case 'game': return 'Games';
    case 'social': return 'Chat & Office';
    case 'media': return 'Media';
    case 'dev': return 'Developer';
    case 'system': return 'Runtime / System';
    default: return 'Utilities';
  }
}

export function locAppReason(app: Pick<AppInfo, 'category' | 'reason'>, en = isEnglish()): string {
  if (!en || !app.reason) return app.reason;
  if (!/[一-龥]/.test(app.reason)) return app.reason;
  if (app.category === 'system') return 'System runtime or driver component — usually best kept installed.';
  if (app.category === 'game') return 'Installed game — safe to uninstall via official launcher if no longer played.';
  return translateKnownPhrases(app.reason);
}

export function locAgentDetail(agent: AgentInfo, en = isEnglish()): string {
  if (!en) return agent.detail;
  if (!/[一-龥]/.test(agent.detail)) return agent.detail;
  if (agent.found) {
    return agent.kind === 'cli'
      ? `Detected locally (${agent.models.length > 0 ? `${agent.models.length} models` : 'ready'})`
      : `Connected at ${agent.endpoint || 'localhost'}`;
  }
  if (agent.kind === 'cli') return 'Not detected in PATH';
  return `Not running (${agent.endpoint || 'local service'})`;
}

export function locUpdateSource(label: string, en = isEnglish()): string {
  if (!en) return label;
  if (label.includes('Cloudflare')) return 'Cloudflare Mirror';
  if (label.includes('CNB')) return 'CNB Mirror';
  if (label.includes('GitHub')) return 'GitHub Releases';
  return label;
}

export function locToolName(tool: string, en = isEnglish()): string {
  const zhMap: Record<string, string> = {
    get_deep_scan_summary: '全盘深度雷达',
    get_scan_summary: '扫描结果',
    inspect_directory: '目录占用',
    get_item_detail: '条目详情',
    list_installed_apps: '已装软件',
    disk_usage: '磁盘空间',
    list_startup_items: '开机启动项',
    propose_cleanup_items: '整理建议',
    propose_uninstall_apps: '核对卸载入口',
    cli_snapshot: '全盘雷达快照',
    antigravity_cli: 'Antigravity 分析',
    codex_cli: 'Codex 分析',
    claude_cli: 'Claude 分析',
    opencode_cli: 'OpenCode 分析',
    workbuddy_cli: 'WorkBuddy 分析',
  };
  const enMap: Record<string, string> = {
    get_deep_scan_summary: 'Full-drive summary',
    get_scan_summary: 'Scan results',
    inspect_directory: 'Directory size',
    get_item_detail: 'Item details',
    list_installed_apps: 'Installed apps',
    disk_usage: 'Disk usage',
    list_startup_items: 'Startup items',
    propose_cleanup_items: 'Queue suggestions',
    propose_uninstall_apps: 'Verify uninstallers',
    cli_snapshot: 'Read-only snapshot',
    antigravity_cli: 'Antigravity analysis',
    codex_cli: 'Codex analysis',
    claude_cli: 'Claude analysis',
    opencode_cli: 'OpenCode analysis',
    workbuddy_cli: 'WorkBuddy analysis',
  };
  return (en ? enMap[tool] : zhMap[tool]) ?? (en ? 'disk info' : '信息');
}

const CLOUD_PRESET_EN: Record<
  string,
  { name: string; badge?: string; desc: string; modelHint: string }
> = {
  doubao: {
    name: 'Doubao (Volcengine Ark)',
    badge: 'CN Popular',
    desc: 'ByteDance Volcengine Ark OpenAI-compatible API',
    modelHint: 'Enter a preset model name or your inference endpoint ID (ep-...)',
  },
  siliconflow: {
    name: 'SiliconFlow',
    badge: 'Free Tier',
    desc: 'Unified gateway for DeepSeek, Qwen, GLM & open-source models',
    modelHint: 'Fetch all models with one click; DeepSeek-V3 or Qwen2.5-72B recommended',
  },
  deepseek: {
    name: 'DeepSeek Official',
    badge: 'Best Value',
    desc: 'Official DeepSeek API with strong reasoning and tool-calling',
    modelHint: 'deepseek-chat recommended for reliable read-only tool calls',
  },
  zhipu: {
    name: 'Zhipu GLM / ZCode',
    badge: 'Free Models',
    desc: 'Zhipu BigModel open platform (same backend as ZCode)',
    modelHint: 'glm-4-flash is free to use; also supports glm-4-plus / glm-4v-flash',
  },
  dashscope: {
    name: 'Qwen (Alibaba Bailian)',
    desc: 'Alibaba Cloud DashScope OpenAI-compatible endpoint',
    modelHint: 'Recommended: qwen-plus / qwen-turbo / qwen-vl-plus (vision)',
  },
  kimi: {
    name: 'Kimi (Moonshot)',
    desc: 'Official Moonshot API with strong long-context summaries',
    modelHint: 'Recommended: moonshot-v1-auto for automatic context sizing',
  },
  minimax: {
    name: 'MiniMax',
    desc: 'Official MiniMax OpenAI-compatible API',
    modelHint: 'Recommended: MiniMax-Text-01',
  },
  openrouter: {
    name: 'OpenRouter / Custom Gateway',
    desc: 'Aggregates global models, or connect any OpenAI-compatible proxy',
    modelHint: 'Use any OpenAI-compatible HTTPS endpoint or local proxy',
  },
};

export function locCloudPreset<
  T extends { id: string; name: string; badge?: string; desc: string; modelHint: string },
>(preset: T, en = isEnglish()): { name: string; badge?: string; desc: string; modelHint: string } {
  if (!en) {
    return {
      name: preset.name,
      badge: preset.badge,
      desc: preset.desc,
      modelHint: preset.modelHint,
    };
  }
  const hit = CLOUD_PRESET_EN[preset.id];
  return hit ?? {
    name: preset.name,
    badge: preset.badge,
    desc: preset.desc,
    modelHint: preset.modelHint,
  };
}

const DIAG_TAG_EN: Record<string, string> = {
  聊天数据: 'Chat Data',
  个人文件: 'Personal Files',
  隐藏工具目录: 'Hidden Dot-Folder',
  用户目录: 'User Folder',
  动态伸缩: 'Dynamic Size',
  系统保护: 'System Protected',
  受权限保护: 'Admin Only',
  系统维护: 'System',
  浏览器: 'Browser',
  开发缓存: 'Dev Cache',
  系统组件: 'OS Core',
  游戏数据: 'Games',
};

export function locDiagnoseTag(tag: string, en = isEnglish()): string {
  if (!en || !tag) return tag;
  return DIAG_TAG_EN[tag] ?? translateKnownPhrases(tag);
}

export function locDiagnoseEstimate(est: string, en = isEnglish()): string {
  if (!en || !est) return est;
  return est
    .replace(/^预计可释\s*/, 'Est. ')
    .replace(/^预计可释放\s*/, 'Est. ')
    .replace(/^当前占用\s*/, 'Using ')
    .replace(/^当前约\s*/, '~')
    .replace(/左右$/, '');
}

export function locDiagnoseActionWhy(a: Pick<DiagnoseAction, 'id' | 'why'>, en = isEnglish()): string {
  if (!en) return a.why;
  if (!/[一-龥]/.test(a.why)) return a.why;
  switch (a.id) {
    case 'act_pagefile':
      return 'Windows expands C:\\pagefile.sys automatically under heavy RAM load, which can shrink free C: space by 10–30 GB. Cap C: at 1–2 GB and let another drive handle the rest (reboot required).';
    case 'act_hiberfil':
      return 'C:\\hiberfil.sys reserves space for Hibernation and Fast Startup. Desktop PCs that never hibernate can disable it to reclaim space; laptops should keep it enabled.';
    case 'act_win_update':
      return 'Old Windows Update packages and WinSxS leftovers can only be removed safely by Windows Disk Cleanup (cleanmgr) — never delete C:\\Windows manually.';
    case 'act_shadow':
      return 'System Restore points grow silently over time. Reduce the max disk usage slider in Windows System Protection to reclaim space safely.';
    case 'act_chat_browser':
      return 'Chat clients and browsers store large offline caches and media on C:. Use Deep Clean to clean safe caches while keeping passwords, bookmarks, and important chats.';
    case 'act_user_hidden':
      return 'AppData and hidden dot-folders under your user profile hold app caches, AI tool logs, and SDKs. Inspect with Deep Clean or the AI Advisor before removing.';
    case 'act_uninstall_apps':
      return 'Large rarely-used apps on C: can be removed via their official uninstallers in the Uninstaller tab, along with any leftover cache folders.';
    case 'act_downloads':
      return 'Old installers, archives, and media files often accumulate in Downloads or Desktop. Open the folder to review and archive or remove what you no longer need.';
    case 'act_quick_clean':
      return 'Run Quick Clean to sweep safe user temp files, GPU shader caches, and app caches in one click.';
    default:
      return translateKnownPhrases(a.why);
  }
}

export function locDiagnoseBaselineLabel(label: string, en = isEnglish()): string {
  if (!en || !label) return label;
  return locRelTime(label, true);
}

export function locDiagnoseCaveat(text: string, en = isEnglish()): string {
  if (!en || !text) return text;
  if (text.includes('OneDrive')) {
    return 'Cloud-only OneDrive placeholder files are excluded automatically so they never inflate C: disk usage.';
  }
  if (text.includes('快速抽样截止')) {
    return 'A few folders with huge file counts were fast-sampled to keep scanning snappy; the remainder is grouped under Other System Files.';
  }
  if (text.includes('管理员') && text.includes('还原点')) {
    return 'Run as Administrator to read System Volume Information (Restore Points) size accurately.';
  }
  if (text.includes('WinSxS') || text.includes('硬链接')) {
    return 'WinSxS uses NTFS hard links, so its apparent size overlaps with system binaries and is not double-counted.';
  }
  return translateKnownPhrases(text);
}

export function locBoostExempt(reason: string, en = isEnglish()): string {
  if (!en || !reason) return reason;
  if (reason.includes('放音中')) return 'Playing audio · Protected';
  if (reason.includes('正在使用')) return 'Active window · Protected';
  if (reason.includes('音视频')) return 'Media app · Protected';
  if (reason.includes('前台关联')) return 'Foreground · Protected';
  return 'Protected';
}

export function locPortScope(scope: string, en = isEnglish()): string {
  if (!en || !scope) return scope;
  if (scope === '本机') return 'Local';
  if (scope === '全网卡') return 'All IPs';
  if (scope === '局域网') return 'LAN';
  return scope;
}

export function locPortProtectedReason(reason: string, en = isEnglish()): string {
  if (!en || !reason) return reason;
  const map: Record<string, string> = {
    'Cleara 自身': 'Cleara itself',
    '系统关键进程': 'Critical OS process',
    '系统/驱动/输入法核心组件': 'OS / driver / IME core',
    '系统服务/其他会话': 'System service / other session',
    '系统受保护进程': 'Protected OS process',
    'Windows 系统组件': 'Windows system component',
    '系统默认能力/硬件驱动组件': 'System / hardware driver',
    '受权限保护': 'Protected (admin)',
  };
  return map[reason] ?? 'Protected';
}

export function locBoostReportSummary(
  rep: {
    closedGroups: number;
    closedProcs: number;
    retainedGroups: number;
    trimmedProcs: number;
    trimmedBytes: number;
    realAvailGain: number;
    summary: string;
  },
  fmtBytesFn: (b: number) => string,
  en = isEnglish(),
): string {
  if (!en) return rep.summary;
  if (!/[一-龥]/.test(rep.summary)) return rep.summary;
  const parts: string[] = [];
  if (rep.closedGroups > 0) {
    parts.push(`Closed ${rep.closedGroups} app${rep.closedGroups > 1 ? 's' : ''} (${rep.closedProcs} proc)`);
  }
  if (rep.retainedGroups > 0) {
    parts.push(`Kept ${rep.retainedGroups} with unsaved work`);
  }
  if (rep.trimmedProcs > 0) {
    parts.push(
      rep.trimmedBytes >= 8 * 1024 * 1024
        ? `Trimmed ${rep.trimmedProcs} idle procs (${fmtBytesFn(rep.trimmedBytes)} cache)`
        : `Trimmed ${rep.trimmedProcs} idle procs`,
    );
  }
  if (parts.length === 0) {
    return 'Memory is already tidy — active window and audio apps were untouched.';
  }
  return parts.join(' · ');
}
