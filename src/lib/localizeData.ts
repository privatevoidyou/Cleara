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

// 与 src-tauri/src/scan.rs + mass_rules.rs 全部真实规则 ID 1:1 对齐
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
  sys_wer: {
    name: 'App Crash Dumps',
    why: 'User-level crash dump files generated when apps quit unexpectedly (never touches C:\\Windows). Safe to remove.',
  },
  sys_inet: {
    name: 'System Web Temp Cache',
    why: 'Temporary web assets cached by built-in Windows web components. Safe to clear.',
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
    why: 'Web images and script caches only. Passwords, cookies, bookmarks, and history stay untouched.',
  },
  app_chrome: {
    name: 'Google Chrome Cache',
    why: 'Web images and script caches only. Passwords, cookies, bookmarks, and history stay untouched.',
  },
  app_firefox: {
    name: 'Firefox Cache',
    why: 'Offline web cache only. Logins and bookmarks stay untouched.',
  },
  app_other_browsers: {
    name: 'Other Browser Caches (Brave / Opera / Quark / 360 / QQ)',
    why: 'Web and script caches only. Logins, passwords, and bookmarks stay untouched.',
  },
  app_qq_cache: {
    name: 'QQ / Tencent Meeting / WeGame Runtime Cache',
    why: 'Runtime logs, old updaters, and embedded web caches only. Chat history, photos, files, and games stay untouched.',
  },
  app_office_chat: {
    name: 'DingTalk / Feishu (Lark) Runtime Cache',
    why: 'UI caches and runtime logs only. Messages and login sessions stay untouched.',
  },
  app_wps_cache: {
    name: 'WPS Office Cache & Logs',
    why: 'Temp caches and logs only. Documents, cloud files, and auto-backups stay untouched.',
  },
  app_music_cache: {
    name: 'Music Streaming Caches',
    why: 'Online streaming buffers for NetEase, QQ Music, and Kugou (downloaded tracks and Spotify offline playlists stay untouched).',
  },
  app_media_cache: {
    name: 'Video & Editing App Caches',
    why: 'UI and preview effect caches for Bilibili, Douyin, and CapCut/Jianying (draft projects and exported videos stay untouched).',
  },
  app_netdisk_cache: {
    name: 'Cloud Drive & Downloader UI Cache',
    why: 'Logs and web caches for Baidu Netdisk, Quark Cloud, and Thunder. Cloud and local downloads stay untouched.',
  },
  app_social_global: {
    name: 'Notion / Discord / Desktop App UI Caches',
    why: 'Embedded browser, shader, and partition caches only. Accounts and workspace content stay untouched.',
  },
  app_epic_cache: {
    name: 'Epic Games Launcher Cache',
    why: 'Storefront web cache and launcher logs. Installed games and saves stay untouched.',
  },
  app_desktop_tools: {
    name: 'Editor & Notes Built-in Caches',
    why: 'Old extension packages and UI caches for VS Code, Cursor, Windsurf, and Obsidian. Settings, plugins, and files stay untouched.',
  },
  app_npm: {
    name: 'npm / Yarn / pnpm / Cargo Download Cache',
    why: 'Downloaded package archives (excludes pnpm hard-link store). Re-downloads automatically when needed.',
  },
  app_pip_uv: {
    name: 'Python pip / Unity Cache',
    why: 'pip download cache and Unity local asset caches (excludes uv hard-link store). Rebuilds automatically when needed.',
  },
  app_electron_updaters: {
    name: 'Leftover App Auto-Update Installers',
    why: 'Old installer packages left on C: after desktop apps finished updating. Removing them does not affect installed apps.',
  },
  app_wechat_cache: {
    name: 'WeChat Runtime Cache & Logs',
    why: 'Runtime caches and logs only. Chat messages, photos, videos, and received files stay untouched.',
  },
  app_steam_cache: {
    name: 'Steam Store Web Cache & Logs',
    why: 'Built-in Steam browser cache and logs. Installed games and saves stay untouched.',
  },
  app_steam: {
    name: 'Steam Incomplete Download Cache',
    why: 'Paused or leftover Steam game download fragments. Verify no game is currently downloading or updating before cleaning.',
  },
  app_generic_electron: {
    name: 'Other Desktop App UI & Shader Caches',
    why: 'Auto-discovered third-party desktop app web/GPU caches (unchecked by default; review before cleaning).',
  },
  app_cn_ai_office: {
    name: 'AI & Office App Caches (Doubao / Yuanbao / Kimi / Teams / TIM)',
    why: 'Embedded web and UI caches only. Accounts, cloud history, and documents stay untouched.',
  },
  app_cn_media_extra: {
    name: 'Editing & Streaming App Caches (CapCut / Bcut / Mango TV)',
    why: 'Extended preview caches, streaming buffers, and UI caches. Draft projects, downloaded tracks, and offline playlists stay untouched.',
  },
  app_cn_game_boosters: {
    name: 'Game Web Caches & Accelerator Logs',
    why: 'In-game web event caches and network accelerator logs (Battle.net / miHoYo / Kuro / UU / Leigod). Games and saves stay untouched.',
  },
  app_ime_remote_logs: {
    name: 'IME & Remote Desktop Logs',
    why: 'Runtime logs and crash reports for Sogou / WeType IME, ToDesk, and Sunlogin. Personal dictionaries and device lists stay untouched.',
  },
  app_uwp_temp: {
    name: 'Microsoft Store App Temp Cache',
    why: 'Temporary caches older than 2 hours from Microsoft Store apps. App settings and user data stay untouched.',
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

const DEEP_APP_EN: Record<string, string> = {
  微信: 'WeChat',
  微信旧版插件: 'WeChat Legacy Plugin',
  企业微信: 'WeCom',
  飞书: 'Feishu / Lark',
  钉钉: 'DingTalk',
  办公与会议: 'Chat & Meetings',
  手机整机备份: 'Phone Backup',
  国民AI与办公软件: 'AI & Office Apps',
  '国民 AI 与办公软件': 'AI & Office Apps',
  其他浏览器: 'Other Browsers',
  国产浏览器补充: 'More Browsers',
  'Edge / Chrome / 夸克': 'Edge / Chrome / Quark',
  剪映专业版: 'Jianying / CapCut',
  '剪映 / CapCut / 必剪': 'Jianying / CapCut / Bcut',
  'Adobe 创意套件': 'Adobe Creative Suite',
  视频客户端: 'Video Apps',
  音乐软件: 'Music Apps',
  音乐与视频直播: 'Music & Live Apps',
  达芬奇剪辑: 'DaVinci Resolve',
  'Unity / 游戏引擎': 'Unity / Game Engine',
  游戏启动器: 'Game Launchers',
  显卡着色器: 'GPU Shaders',
  显卡旧驱动安装包: 'Old GPU Drivers',
  热门游戏与加速器: 'Games & Accelerators',
  网盘与下载器: 'Cloud & Downloaders',
  主流网盘补充: 'More Cloud Drives',
  下载目录旧安装包: 'Old Installers',
  重复下载安装包: 'Duplicate Installers',
  编辑器与笔记: 'Editors & Notes',
  '本地模型与工具缓存（.cache）': 'Local Models & .cache',
  独立浏览器内核: 'Standalone Browsers',
  开发包管理器: 'Package Managers',
  桌面软件旧更新包: 'Old App Updaters',
  系统用户临时区: 'User Temp Area',
  输入法与远程工具: 'IME & Remote Tools',
  微软商店应用: 'Microsoft Store Apps',
  其他应用: 'Other Apps',
  虚拟磁盘镜像: 'Virtual Disk Image',
  全盘大文件: 'Large Files',
};

const DEEP_ITEM_EN: Record<string, string> = {
  deep_wechat_cache: 'WeChat Runtime Cache, Updaters & Logs',
  deep_wechat_v3_xplugin: 'Legacy WeChat 3.x Mini-Program Plugin (RadiumWMPF)',
  deep_wechat_img: 'WeChat Chat Photos & Thumbnails',
  deep_wechat_video: 'WeChat Chat Videos',
  deep_wechat_file: 'WeChat Received Files & Archives',
  deep_wechat_sns: 'WeChat Moments Media Cache',
  deep_wechat_db: 'WeChat Local Text Chat Database',
  deep_qq_cache: 'QQ / QQNT Runtime Cache, Thumbnails & Logs',
  deep_qq_img: 'QQ Chat Photos & Audio Cache',
  deep_qq_video: 'QQ Chat Videos',
  deep_qq_file: 'QQ Received Files (FileRecv)',
  deep_qq_db: 'QQ / QQNT Local Chat Database',
  deep_qq_classic_db: 'Classic QQ Local Chat Database (Msg3.0.db)',
  deep_feishu_cache: 'Feishu / Lark UI Cache, Shaders & Logs',
  deep_feishu_media: 'Feishu / Lark Cached Photos, Videos & Downloads',
  deep_wxwork_cache: 'WeCom Logs & Temp Web Cache',
  deep_wxwork_media: 'WeCom Cached Photos, Videos & Files',
  deep_wxwork_db: 'WeCom Local Chat Database',
  deep_dingtalk_cache: 'DingTalk Runtime Cache & Logs',
  deep_dingtalk_media: 'DingTalk Local Media & Received Files',
  deep_global_chat: 'Discord / Slack / Tencent Meeting Runtime Cache',
  deep_office_wps: 'WPS / Microsoft Office Runtime Cache & Logs',
  deep_mobile_backups: 'iPhone / Huawei / Xiaomi PC Phone Backups',
  deep_cn_ai_office_apps: 'Doubao / Yuanbao / Kimi / TIM / Teams / Docs Cache',
  deep_office_file_cache: 'Microsoft Office Cloud File Local Cache',
  deep_edge: 'Microsoft Edge Web & Script Cache',
  deep_chrome: 'Google Chrome Web & Script Cache',
  deep_firefox: 'Firefox Offline Cache',
  deep_cn_browsers: 'Brave / Opera / Vivaldi / Quark / 360 / QQ Browser Cache',
  deep_cn_browsers_extra: 'Additional Browser Rendering Caches',
  deep_browser_webdata: 'Browser Offline Site Data (Video & Web Apps)',
  deep_jianying: 'Jianying Pro Effects & Material Cache',
  deep_jianying_extra: 'CapCut / Jianying / Bcut / Filmora Render & Temp Cache',
  deep_davinci_cacheclip: 'DaVinci Resolve Render Cache (CacheClip)',
  deep_adobe_cache: 'Adobe Premiere / AE / PS Media & Peak Cache',
  deep_video_apps: 'Video Client UI & Playback Buffer Cache',
  deep_music_apps: 'Music App Streaming Cache & Logs',
  deep_cn_media_streaming: 'Spotify UI / NetEase / Kuwo / Mango TV / Live Cache',
  deep_spotify_storage: 'Spotify Audio Stream & Offline Playlist Cache',
  deep_unity_cache: 'Unity Local Render & Asset Cache',
  deep_creative_tools: 'Figma & OBS Caches & Old Logs',
  deep_steam_cache: 'Steam Store Web Cache & Logs',
  deep_steam_dl: 'Steam Incomplete Downloads (downloading)',
  deep_game_launchers: 'Game Launcher Caches & Logs (Epic / Battle.net / Riot / EA / WeGame)',
  deep_gpu_shader: 'GPU Shader Cache & Old NVIDIA Downloads',
  deep_gpu_driver_unpack: 'Old NVIDIA / AMD Unpacked Driver Installers',
  deep_cn_gaming_ecosystem: 'Battle.net / miHoYo / Kuro / Accelerator & Emulator Logs',
  deep_netdisk: 'Cloud Drive & Downloader UI Cache & Logs',
  deep_cn_netdisk_extra: 'Cloud Drive Updaters & Caches (Baidu / 123Pan / Motrix)',
  deep_old_installers: 'Old Downloaded Installers & ISOs (30+ days)',
  deep_dup_installers: 'Duplicate Downloaded Installer Copies',
  deep_ai_editors: 'Code Editor, AI Client & Notes Caches (VS Code / Cursor / Obsidian / Notion)',
  deep_ai_agent_history: 'AI Coding Assistant Sessions & Project History (.codex / .claude)',
  deep_antigravity_brain: 'Antigravity Task History, Screenshots & Artifacts',
  deep_dot_cache: 'Local LLM Weights & Shared Cache (%USERPROFILE%\\.cache)',
  deep_playwright_browsers: 'Standalone Automation Browser Binaries (Playwright / Chromium)',
  deep_jetbrains: 'JetBrains IDE Indexes & Runtime Logs',
  deep_pkg_caches: 'Developer Package Manager Caches (npm / Yarn / pip / Go / Cargo)',
  deep_electron_updaters: 'Leftover Desktop App Auto-Update Installers',
  deep_user_temp: 'User Temp Files & Crash Dumps (2+ hours old)',
  deep_ime_and_remote: 'IME & Remote Tool Logs (Sogou / WeType / ToDesk / Sunlogin)',
  deep_uwp_store_cache: 'Microsoft Store App Temp Cache (2+ hours old)',
};

const DIAGNOSE_GROUP_EN: Record<string, { name: string; summary: string }> = {
  mem: {
    name: 'Virtual Memory & Hibernation',
    summary: 'Windows pagefile.sys, hiberfil.sys, and swapfile.sys reserved by Windows.',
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
    summary: 'System updates, driver packages, and System Protection restore points.',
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

const DIAGNOSE_ACTION_EN: Record<
  string,
  { title: string; label?: string; steps?: string[]; cmdHint?: string }
> = {
  act_pagefile: {
    title: 'Move or cap C: virtual memory (pagefile.sys)',
    label: 'Open Virtual Memory',
    steps: [
      'Use the built-in quick config above (or open Windows Virtual Memory settings).',
      'Keep a small 1–2 GB pagefile on C: and let another drive with plenty of free space handle the rest, then reboot.',
    ],
  },
  act_hiberfil: {
    title: 'Disable Hibernation if unused (hiberfil.sys)',
    steps: [
      'Desktop PCs that never hibernate can safely turn this off; laptops should keep hibernation enabled.',
      'Right-click Start → Terminal (Admin) and run the command below.',
    ],
    cmdHint: 'Run "powercfg /h on" anytime to turn hibernation back on.',
  },
  act_win_update: {
    title: 'Clean old Windows Updates & drivers via Disk Cleanup',
    label: 'Open Disk Cleanup',
    steps: [
      'Click "Open Disk Cleanup" below, then click "Clean up system files" in the bottom-left.',
      'Check "Previous Windows installation(s)", "Windows Update Cleanup", and "Device driver packages", then click OK.',
    ],
    cmdHint: 'Optional advanced command in Terminal (Admin) to compact old update packages (takes a few minutes).',
  },
  act_shadow: {
    title: 'Tighten System Restore point size limit',
    label: 'Open System Protection',
    steps: [
      'Click "Open System Protection" below, select Local Disk (C:), and click "Configure".',
      'Lower the "Max Usage" slider and click Apply (deleting older restore points cannot be undone).',
    ],
  },
  act_chat_browser: {
    title: 'Trim large chat & browser data on C:',
    label: 'Open Largest Folder',
    steps: [
      'Move WeChat / QQ / video editor storage paths to another drive inside each app\'s Settings.',
      'Use Quick Clean or Deep Clean on the left to safely clear browser and app caches.',
    ],
  },
  act_user_hidden: {
    title: 'Inspect growing AppData & hidden folders',
    label: 'Ask AI to Inspect',
    steps: [
      'Switch to the "Growing Fast" or "Space Breakdown" tab to inspect top folders.',
      'Click below to let the read-only AI advisor check subfolders and queue safe caches into AI Picks.',
    ],
  },
  act_uninstall_apps: {
    title: 'Uninstall large unused programs on C:',
    label: 'Open Uninstaller',
    steps: ['Go to Uninstaller on the left, sort by size, and remove apps or games you no longer use.'],
  },
  act_downloads: {
    title: 'Clean large files piled up in Downloads',
    label: 'Open Downloads Folder',
    steps: ['Open Downloads, sort by size, and remove old installers or archives you no longer need.'],
  },
  act_quick_clean: {
    title: 'Run Quick Clean for temp files & caches',
    label: 'Go to Quick Clean',
    steps: ['Click "Go to Quick Clean" to scan and clear safe temp files, browser caches, and shader caches.'],
  },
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
  ['界面与运行缓存', 'UI & Runtime Cache'],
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
  ['展开后实时检测', 'Checks on expand'],
  ['正在检测占用…', 'Checking locks…'],
  ['系统回收站（全部磁盘）', 'Windows Recycle Bin (all drives)'],
  ['虚拟内存（pagefile.sys）', 'Virtual Memory (pagefile.sys)'],
  ['休眠文件（hiberfil.sys）', 'Hibernation File (hiberfil.sys)'],
  ['系统交换文件（swapfile.sys）', 'Swap File (swapfile.sys)'],
  ['系统还原点 / 卷影存储', 'System Restore / Shadow Storage'],
  ['系统组件库（WinSxS，含硬链接参考值）', 'Windows Component Store (WinSxS, reference)'],
  ['系统驱动库（DriverStore）', 'Windows Driver Store'],
  ['旧版 Windows 备份（Windows.old）', 'Previous Windows Backup (Windows.old)'],
  ['系统更新下载缓存', 'Windows Update Download Cache'],
  ['自定义规则 · ', 'Custom Rule · '],
  ['桌面（Desktop）', 'Desktop'],
  ['下载（Downloads）', 'Downloads'],
  ['文档（Documents）', 'Documents'],
  ['视频（Videos）', 'Videos'],
  ['图片（Pictures）', 'Pictures'],
  ['音乐（Music）', 'Music'],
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

/** 规范化深度清理条目 ID（去掉盘符后缀如 `_c` / `_d`） */
function baseDeepId(id: string): string {
  return id.replace(/_[a-z]$/i, '');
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

export function locScanItemPath(path: string, en = isEnglish()): string {
  if (!en || !path) return path;
  if (path === '系统回收站（全部磁盘）') return 'Windows Recycle Bin (all drives)';
  return path;
}

export function locScanItemLock(lock: string, en = isEnglish()): string {
  if (!en) return lock;
  if (lock === '展开后实时检测') return 'Checks on expand';
  if (lock === '未占用') return 'Not in use';
  if (lock === '只读检查') return 'Read-only check';
  if (lock.includes('回收站容量上限')) return 'Skipped (exceeded Recycle Bin limit)';
  if (lock.includes('受系统权限保护')) return 'Skipped (protected by permissions)';
  if (lock.includes('已中途停止清理')) return 'Stopped mid-clean (remaining files kept)';
  if (lock.includes('清理前发生变动')) return 'Skipped (file changed before delete)';
  if (lock.startsWith('部分文件正被')) {
    return lock
      .replace(/^部分文件正被\s*/, 'In use by ')
      .replace(/\s*占用，已跳过$/, ' (skipped)')
      .replace(/^部分文件正被程序使用，已跳过$/, 'In use by another app (skipped)');
  }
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

export function locDeepAppName(appName: string, en = isEnglish()): string {
  if (!en || !appName) return appName;
  return DEEP_APP_EN[appName] ?? translateKnownPhrases(appName);
}

export function locDeepItemName(
  item: Pick<DeepCleanItem, 'id' | 'name' | 'appName' | 'kind'>,
  en = isEnglish(),
): string {
  if (!en) return item.name;
  const base = baseDeepId(item.id);
  const direct = DEEP_ITEM_EN[item.id] ?? DEEP_ITEM_EN[base];
  if (direct) return direct;
  if (item.id.startsWith('deep_auto_') && item.name.endsWith('界面与运行缓存')) {
    const app = locDeepAppName(item.appName, true);
    return `${app} UI & Runtime Cache`;
  }
  if (item.kind === 'big_file' && !/[一-龥]/.test(item.name)) {
    return item.name;
  }
  if (item.kind === 'game_body') {
    const app = locDeepAppName(item.appName, true);
    if (item.name.includes('虚拟磁盘')) return `${app} Virtual Disk Image`;
    if (item.name.includes('游戏')) return `${app} Core Game Assets`;
  }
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
      return 'Local AI coding assistant session logs or project history. Deleting removes past transcripts (credentials stay protected).';
    case 'model_cache':
      return 'Downloaded local AI model weights or shared cache. Deleting requires re-downloading large model files.';
    case 'mobile_backup':
      return 'Full phone backup stored on your PC. Deleting permanently erases this device backup—verify before removing.';
    case 'web_data':
      return 'Offline website or app workspace storage. Clearing does not erase saved browser passwords or bookmarks.';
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
  switch (item.kind) {
    case 'chat_db':
      return 'Close the chat app before cleaning, or export/back up important chats inside the app first.';
    case 'chat_media':
      return 'Close the chat app first to avoid locked files, or use the age filter (90 / 180 / 365+ days) to keep recent media.';
    case 'mobile_backup':
      return 'Confirm you have another backup on your phone or iCloud/cloud before removing PC backups.';
    case 'game_body':
      return 'Prefer uninstalling the game via Steam / Epic / Uninstaller rather than deleting raw asset files.';
    case 'ai_data':
      return 'Use the age filter to clear older sessions only, or switch to Recycle Bin in the confirmation sheet.';
    case 'model_cache':
      return 'Open the folder first if you only want to delete specific large models instead of the entire .cache directory.';
    case 'web_data':
      return 'Close the app or browser before cleaning so active files are not skipped.';
    case 'installer':
      return 'Open the folder first if you want to keep portable apps or archived installers.';
    default:
      return translateKnownPhrases(item.guide);
  }
}

function inferDeepKindFromScanCat(cat: string): DeepCleanItem['kind'] | null {
  switch (cat) {
    case 'deep_media':
      return 'chat_media';
    case 'deep_chat_db':
      return 'chat_db';
    case 'deep_ai_data':
      return 'ai_data';
    case 'deep_model_cache':
      return 'model_cache';
    case 'deep_mobile_backup':
      return 'mobile_backup';
    case 'deep_locked':
      return 'game_body';
    case 'deep':
      return 'cache';
    default:
      return null;
  }
}

/** 确认弹窗内统一本地化（同时兼容一键清理 ScanItem 与深度清理映射项） */
export function locItemNameForConfirm(
  item: Pick<ScanItem, 'id' | 'cat' | 'name'>,
  en = isEnglish(),
): string {
  if (!en) return item.name;
  const deepKind = inferDeepKindFromScanCat(item.cat);
  if (deepKind || item.id.startsWith('deep_')) {
    return locDeepItemName(
      { id: item.id, name: item.name, appName: '', kind: deepKind ?? 'cache' },
      true,
    );
  }
  return locScanItemName(item, true);
}

export function locItemWhyForConfirm(
  item: Pick<ScanItem, 'id' | 'cat' | 'why'>,
  en = isEnglish(),
): string {
  if (!en) return item.why;
  const deepKind = inferDeepKindFromScanCat(item.cat);
  if (deepKind) {
    return locDeepItemWhy({ kind: deepKind, why: item.why }, true);
  }
  return locScanItemWhy(item, true);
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

export function locDiagnoseAction(
  a: DiagnoseAction,
  en = isEnglish(),
): { title: string; label: string; prio: string; steps: string[]; cmdHint: string } {
  if (!en) {
    return {
      title: a.title,
      label: a.actionLabel,
      prio: a.priorityLabel,
      steps: a.steps,
      cmdHint: a.commandHint,
    };
  }
  const hit = DIAGNOSE_ACTION_EN[a.id];
  const prio = a.priority === 'high' ? 'High impact' : a.priority === 'medium' ? 'Recommended' : 'Optional';
  return {
    title: hit?.title ?? translateKnownPhrases(a.title),
    label: hit?.label ?? translateKnownPhrases(a.actionLabel),
    prio,
    steps: hit?.steps ?? [],
    cmdHint: hit?.cmdHint ?? '',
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
  if (agent.kind === 'cli') return 'Not installed locally';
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
  if (est === '清临时缓存') return 'Temp & Caches';
  const movedMatch = est.match(/^C 盘 0 B · 当前由 (.+) 盘承载$/);
  if (movedMatch) return `C: 0 B · Active on ${movedMatch[1]}`;
  return est
    .replace(/^预计可释放\s*/, 'Est. ')
    .replace(/^预计可释\s*/, 'Est. ')
    .replace(/^预计可省\s*/, 'Save ~')
    .replace(/^通常可省\s*/, 'Typically ')
    .replace(/^可立即释放\s*/, 'Free ')
    .replace(/^当前已占\s*/, 'Using ')
    .replace(/^当前占用\s*/, 'Using ')
    .replace(/^当前占\s*/, 'Using ')
    .replace(/^当前约\s*/, '~')
    .replace(/^该类共占\s*/, 'Total ')
    .replace(/^软件目录共\s*/, 'Apps ')
    .replace(/（视负载与内存而定）/g, '')
    .replace(/（视设定上限而定）/g, '')
    .replace(/左右$/, '')
    .trim();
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
      return 'Old Windows Update packages and leftover driver packages can only be removed safely by Windows Disk Cleanup — never delete C:\\Windows manually.';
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
  if (text.includes('WinSxS') || text.includes('硬链接') || text.includes('系统组件库')) {
    return 'Windows component files share disk storage with system binaries and are not double-counted.';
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
  if (scope === '仅本机' || scope === '本机') return 'Local only';
  if (scope === '全网卡') return 'All IPs';
  if (scope === '指定地址') return 'Specific IP';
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
