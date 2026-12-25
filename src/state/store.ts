import { create } from 'zustand';
import {
  LOCKED_CATS,
  readExplicitChatCollapsedPref,
  WELCOME_CHAT,
} from '../lib/aiSession';
import {
  type ActiveProvider,
  CCSWITCH_URL,
  LMSTUDIO_URL,
  MAGPIE_URL,
  OLLAMA_URL,
  providerSupportsImages,
  resolveActiveProvider,
} from '../lib/provider';
import type { ChatEntry } from '../types';
import { createChatSlice } from './slices/chatSlice';
import { createCleanSlice } from './slices/cleanSlice';
import { createScanSlice } from './slices/scanSlice';
import { createSettingsSlice } from './slices/settingsSlice';
import {
  APP_FALLBACK_VERSION,
  CLEAN_LIST_CATS,
  deepItemMetrics,
  hasQuickScanResult,
  itemCleanedMb,
  normalizeNavCat,
  QUICK_CLEAN_CATS,
  type State,
} from './storeShared';

export {
  type ActiveProvider,
  CCSWITCH_URL,
  type ChatEntry,
  CLEAN_LIST_CATS,
  deepItemMetrics,
  hasQuickScanResult,
  itemCleanedMb,
  LMSTUDIO_URL,
  LOCKED_CATS,
  MAGPIE_URL,
  normalizeNavCat,
  OLLAMA_URL,
  providerSupportsImages,
  QUICK_CLEAN_CATS,
  resolveActiveProvider,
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
  deepDeleteMode: 'permanent',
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
  agentDriveFilter: 'ALL',
  chatCollapsed: readExplicitChatCollapsedPref() ?? false,
  autoCollapsedChat: false,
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
  appVersion: APP_FALLBACK_VERSION,
  updateInfo: null,
  updateBannerDismissedTag: (() => {
    try {
      return typeof window !== 'undefined'
        ? window.localStorage.getItem('cleara.dismissedUpdateTag')
        : null;
    } catch {
      return null;
    }
  })(),
  checkingUpdate: false,
  applyingUpdate: false,
  updateProg: null,
  updateErr: null,
  lastUpdateCheckAt: 0,
  journal: [],
  cleanStats: null,
  toast: null,
  error: null,

  ...createSettingsSlice(set, get),
  ...createScanSlice(set, get),
  ...createCleanSlice(set, get),
  ...createChatSlice(set, get),
}));
