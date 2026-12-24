import type { Dispatch, MutableRefObject, SetStateAction } from 'react';
import { dateLocale, isEnglish } from '../../lib/i18n';
import type { JournalEntry, Settings, SettingsTab as Tab } from '../../types';

export const DEFAULTS: Settings = {
  mode: 'auto',
  baseUrl: '',
  apiKey: '',
  model: '',
  reasoningEffort: '',
  deleteMode: 'permanent',
  whitelist: [],
  redactPaths: true,
  scanBigFiles: true,
  customRules: [],
  theme: 'frost-light',
  language: 'auto',
  minimizeToTray: true,
  autoTrimRamCdMins: 5,
  updateMirrorUrl: '',
  autoCheckUpdates: true,
  lastUpdateCheckAt: 0,
};

export function formatLastChecked(tsSec: number, en = isEnglish()): string {
  if (!tsSec || tsSec <= 0) return en ? 'Never' : '尚未检查';
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - tsSec);
  if (diff < 60) return en ? 'Just now' : '刚刚';
  if (diff < 3600) {
    const m = Math.floor(diff / 60);
    return en ? `${m}m ago` : `${m} 分钟前`;
  }
  if (diff < 86400) {
    const h = Math.floor(diff / 3600);
    return en ? `${h}h ago` : `${h} 小时前`;
  }
  return new Date(tsSec * 1000).toLocaleString(dateLocale(), {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export interface TabGroup {
  cap: string;
  items: { id: Tab; name: string; icon: string; desc: string }[];
}

export function getTabGroups(en = isEnglish()): TabGroup[] {
  if (en) {
    return [
      {
        cap: 'Personalization & AI',
        items: [
          { id: 'appearance', name: 'Appearance', icon: 'palette', desc: 'Switch between 7 frosted themes for main window and tray popover' },
          { id: 'agent', name: 'AI Advisor', icon: 'spark', desc: 'Connect local AI tools, gateways, or cloud APIs (strictly read-only)' },
        ],
      },
      {
        cap: 'Cleanup & Safety',
        items: [
          { id: 'scan', name: 'Cleanup & Whitelist', icon: 'trash', desc: 'Default delete mode, large file scan, and protected path whitelist' },
          { id: 'rules', name: 'Custom Rules', icon: 'plus', desc: 'Add extra app cache paths to include in Quick Clean' },
          { id: 'privacy', name: 'Privacy & Safety', icon: 'shield', desc: 'Username redaction and engine-level OS protection redlines' },
        ],
      },
      {
        cap: 'System & About',
        items: [
          { id: 'general', name: 'General', icon: 'gear', desc: 'Language, system tray, startup behavior, elevation, and logs' },
          { id: 'history', name: 'Cleanup History', icon: 'archive', desc: 'Inspect past cleanup batches and cumulative freed space' },
          { id: 'about', name: 'About & Updates', icon: 'harddrive', desc: 'Check updates, support open source, and inspect local drives' },
        ],
      },
    ];
  }
  return [
    {
      cap: '个性化与智能',
      items: [
        { id: 'appearance', name: '外观主题', icon: 'palette', desc: '切换 7 套高阶材质皮肤，即刻应用到主窗与悬浮窗' },
        { id: 'agent', name: 'AI 助手', icon: 'spark', desc: '接管本机 AI 工具 / 网关或国产大模型，只读不删文件' },
      ],
    },
    {
      cap: '清理与安全',
      items: [
        { id: 'scan', name: '清理与白名单', icon: 'trash', desc: '配置删除方式、大文件扫描及永不触碰的白名单' },
        { id: 'rules', name: '自定义规则', icon: 'plus', desc: '补充常用软件缓存路径，自动纳入扫描清单' },
        { id: 'privacy', name: '隐私与安全', icon: 'shield', desc: '用户名脱敏与底层系统红线保护机制' },
      ],
    },
    {
      cap: '系统与关于',
      items: [
        { id: 'general', name: '通用设置', icon: 'gear', desc: '界面语言、托盘常驻、开机启动、权限模式与数据目录' },
        { id: 'history', name: '清理记录', icon: 'archive', desc: '按批次查看释放明细与历史操作日志' },
        { id: 'about', name: '关于与更新', icon: 'harddrive', desc: '检查更新（GitHub / Cloudflare 双源）、赞赏支持与本机磁盘' },
      ],
    },
  ];
}

export function isLikelyValidUrl(raw: string): boolean {
  const s = raw.trim();
  if (!s) return false;
  try {
    const u = new URL(s);
    if (u.protocol === 'https:') return Boolean(u.hostname);
    if (u.protocol === 'http:') {
      const h = u.hostname.toLowerCase();
      return h === '127.0.0.1' || h === 'localhost' || h === '[::1]';
    }
    return false;
  } catch {
    return false;
  }
}

export function isValidHttpsMirror(raw?: string): boolean {
  const s = (raw ?? '').trim();
  if (!s) return true;
  try {
    const u = new URL(s);
    return u.protocol === 'https:' && !u.username && !u.password && !!u.hostname;
  } catch {
    return false;
  }
}

export interface BatchGroup {
  batchId: string;
  time: number;
  totalBytes: number;
  totalFiles: number;
  totalFailed: number;
  elevated: boolean;
  deleteMode: string;
  entries: JournalEntry[];
}

export interface SettingsFormBridge {
  form: Settings;
  setForm: Dispatch<SetStateAction<Settings>>;
  formRef: MutableRefObject<Settings>;
  saveChainRef: MutableRefObject<Promise<void>>;
  persistNow: (
    next: Settings,
    opts?: { silentError?: boolean; scope?: 'all' | 'mirror' | 'ai' | 'other' },
  ) => Promise<boolean>;
  scheduleTextPersist: (next: Settings) => void;
  flushPendingText: () => Promise<boolean>;
  updateAndSave: <K extends keyof Settings>(k: K, v: Settings[K]) => Promise<boolean>;
}
