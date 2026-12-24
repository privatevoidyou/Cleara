import { getCurrentWindow } from '@tauri-apps/api/window';
import { api, isTauriRuntime } from '../../api';
import {
  fromPersistedChatMessages,
  mergeProposalsIntoScan,
  readExplicitChatCollapsedPref,
  shouldAutoCollapseAiPanel,
  WELCOME_CHAT,
} from '../../lib/aiSession';
import {
  normalizeLanguagePref,
  setActiveLanguagePref,
  tx,
} from '../../lib/i18n';
import { resolveActiveProvider } from '../../lib/provider';
import { applySkinToRoot, getSkinDisplay, normalizeTheme, SKIN_ORDER } from '../../lib/skins';
import type { DiskInfo, ScanResult } from '../../types';
import {
  APP_FALLBACK_VERSION,
  rt,
  type State,
  type StoreGet,
  type StoreSet,
} from '../storeShared';

export type SettingsSliceActions = Pick<
  State,
  | 'init'
  | 'relaunchAdmin'
  | 'checkForUpdates'
  | 'applyUpdate'
  | 'maybeAutoCheckUpdates'
  | 'onMainWindowOpened'
  | 'dismissUpdateBanner'
  | 'showSettings'
  | 'saveSettings'
  | 'setTheme'
  | 'setLanguage'
  | 'cycleTheme'
  | 'toast_'
  | 'clearToast'
>;

const LS_DISMISSED_UPDATE_KEY = 'cleara.dismissedUpdateTag';

async function isMainWindowVisible(): Promise<boolean> {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
    return false;
  }
  if (isTauriRuntime()) {
    try {
      return await getCurrentWindow().isVisible();
    } catch {
      return true;
    }
  }
  return true;
}

export function createSettingsSlice(set: StoreSet, get: StoreGet): SettingsSliceActions {
  return {
  async init() {
    try {
      const [settings, disks, isElevated, appMeta, cleanStats, aiSession] = await Promise.all([
        api.getSettings(),
        api.disks().catch(() => [] as DiskInfo[]),
        api.isElevated().catch(() => false),
        api
          .getAppMeta()
          .catch(() => ({ version: APP_FALLBACK_VERSION, justUpdated: false, installKind: 'portable' })),
        api.getCleanStats().catch(() => null),
        api.getAiSession().catch(() => null),
      ]);
      const theme = normalizeTheme(settings.theme);
      applySkinToRoot(theme);
      const language = normalizeLanguagePref(settings.language);
      setActiveLanguagePref(language);
      let restoredScan = get().scan;
      let restoredChecked = get().checked;
      let restoredChat = get().chat;
      if (aiSession) {
        if (aiSession.messages.length > 0 && restoredChat.length <= 1) {
          restoredChat = fromPersistedChatMessages(aiSession.messages);
        }
        if (aiSession.proposals.length > 0) {
          const merged = mergeProposalsIntoScan(restoredScan, restoredChecked, aiSession.proposals);
          restoredScan = merged.scan;
          restoredChecked = merged.checked;
        }
      }
      set({
        settings: {
          ...settings,
          customRules: settings.customRules ?? [],
          autoTrimRamCdMins: settings.autoTrimRamCdMins ?? 5,
          autoCheckUpdates: settings.autoCheckUpdates ?? true,
          lastUpdateCheckAt: settings.lastUpdateCheckAt ?? 0,
          theme,
          language,
        },
        deepDeleteMode: settings.deleteMode === 'permanent' ? 'permanent' : 'recycle',
        theme,
        disks,
        isElevated,
        appVersion: appMeta.version || APP_FALLBACK_VERSION,
        lastUpdateCheckAt: settings.lastUpdateCheckAt ?? 0,
        cleanStats,
        scan: restoredScan,
        checked: restoredChecked,
        chat: restoredChat,
      });
      if (appMeta.justUpdated) {
        get().toast_(
          tx(`已成功升级至 Cleara v${appMeta.version}`, `Updated to Cleara v${appMeta.version}`),
        );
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
          language: 'auto',
          redactPaths: true,
          scanBigFiles: true,
          minimizeToTray: true,
          autoTrimRamCdMins: 5,
          updateMirrorUrl: '',
          autoCheckUpdates: true,
          lastUpdateCheckAt: 0,
          whitelist: [],
          customRules: [],
        },
        deepDeleteMode: 'permanent',
        theme: 'frost-light',
      });
      get().toast_(
        tx('初始化配置失败，已使用默认设置', 'Failed to load settings; using defaults'),
      );
    }
    api
      .detectAgents()
      .then((agents) => {
        const active = resolveActiveProvider(get().settings, agents);
        const explicit = readExplicitChatCollapsedPref();
        const shouldFold = shouldAutoCollapseAiPanel(explicit, active.connected) && !get().sending;
        const shouldAutoOpen =
          active.connected && explicit === null && get().autoCollapsedChat && get().chatCollapsed;
        set({
          agents,
          ...(shouldFold
            ? { chatCollapsed: true, autoCollapsedChat: true }
            : shouldAutoOpen
              ? { chatCollapsed: false, autoCollapsedChat: false }
              : {}),
        });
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
      get().toast_(
        msg.includes('开发模式')
          ? msg
          : tx('已取消管理员授权', 'Administrator elevation cancelled'),
      );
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
      rt.checkedUpdateThisSession = true;
      if (res.hasUpdate) {
        const visibleNow = !silent || (await isMainWindowVisible());
        if (visibleNow) {
          if (!silent || rt.remindedUpdateTag !== res.tag) {
            rt.remindedUpdateTag = res.tag;
            get().toast_(
              silent
                ? tx(
                    `发现 Cleara 新版本 ${res.tag}，点击即可查看并一键升级`,
                    `Cleara ${res.tag} is available — click to review and upgrade`,
                  )
                : tx(
                    `发现新版本 ${res.tag}（${res.sourceLabel}）`,
                    `Update ${res.tag} available`,
                  ),
              {
                label: tx('立即升级', 'Upgrade'),
                onClick: () => get().showSettings(true, 'about'),
              },
            );
          }
        }
      } else if (!silent) {
        get().toast_(
          tx(`当前已是最新版本 v${res.currentVersion}`, `You are up to date (v${res.currentVersion})`),
        );
      }
      return res;
    } catch (e) {
      if (!silent) {
        set({ updateErr: String(e) });
      } else {
        rt.lastAutoUpdateFailAt = Math.floor(Date.now() / 1000);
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

  async maybeAutoCheckUpdates(opts) {
    const st = get();
    if (!st.settings) return;
    if (st.settings.autoCheckUpdates === false) return;
    if (st.checkingUpdate || st.applyingUpdate) return;
    // 不打扰原则：主界面未打开（例如静默常驻托盘）时不主动检查、不弹任何提醒
    if (!(await isMainWindowVisible())) return;
    const nowSec = Math.floor(Date.now() / 1000);
    const lastSec = st.lastUpdateCheckAt || st.settings.lastUpdateCheckAt || 0;
    const FAIL_COOLDOWN_SECS = 30 * 60;
    if (rt.lastAutoUpdateFailAt > 0 && nowSec - rt.lastAutoUpdateFailAt < FAIL_COOLDOWN_SECS) return;
    const minGapSecs = opts?.onOpen
      ? rt.checkedUpdateThisSession
        ? 6 * 60 * 60
        : 10 * 60
      : 24 * 60 * 60;
    if (lastSec > 0 && nowSec - lastSec < minGapSecs) return;
    await get().checkForUpdates({ silent: true });
  },

  async onMainWindowOpened() {
    if (!(await isMainWindowVisible())) return;
    const st = get();
    const upd = st.updateInfo;
    if (
      upd?.hasUpdate &&
      st.updateBannerDismissedTag !== upd.tag &&
      rt.remindedUpdateTag !== upd.tag
    ) {
      rt.remindedUpdateTag = upd.tag;
      get().toast_(
        tx(
          `发现 Cleara 新版本 ${upd.tag}，点击即可查看并一键升级`,
          `Cleara ${upd.tag} is available — click to review and upgrade`,
        ),
        {
          label: tx('立即升级', 'Upgrade'),
          onClick: () => get().showSettings(true, 'about'),
        },
      );
    }
    await get().maybeAutoCheckUpdates({ onOpen: true });
    if (!rt.weeklySnapAttempted && typeof window !== 'undefined') {
      rt.weeklySnapAttempted = true;
      window.setTimeout(() => {
        api.maybeCaptureWeeklyDiskSnapshot().catch(() => {});
      }, 5000);
    }
  },

  dismissUpdateBanner(tag) {
    set({ updateBannerDismissedTag: tag });
    try {
      if (typeof window !== 'undefined') {
        window.localStorage.setItem(LS_DISMISSED_UPDATE_KEY, tag);
      }
    } catch {
      /* ignore */
    }
  },

  showSettings(v, tab) {
    set({
      scene: v ? 'settings' : get().scanning ? 'scan' : get().scan ? 'result' : 'idle',
      settingsTab: tab ?? get().settingsTab,
    });
  },

  async saveSettings(s) {
    const prev = get().settings;
    const providerChanged =
      !!prev &&
      (prev.mode !== s.mode ||
        (prev.baseUrl ?? '').trim().toLowerCase() !== (s.baseUrl ?? '').trim().toLowerCase());
    const saved = await api.saveSettings(s);
    const theme = normalizeTheme(saved.theme);
    const language = normalizeLanguagePref(saved.language);
    applySkinToRoot(theme);
    setActiveLanguagePref(language);
    const active = resolveActiveProvider(saved, get().agents);
    const shouldAutoOpen =
      active.connected &&
      readExplicitChatCollapsedPref() === null &&
      get().autoCollapsedChat &&
      get().chatCollapsed;
    set((st) => ({
      settings: { ...saved, theme, language, customRules: saved.customRules ?? [] },
      deepDeleteMode: saved.deleteMode === 'permanent' ? 'permanent' : 'recycle',
      theme,
      ...(shouldAutoOpen ? { chatCollapsed: false, autoCollapsedChat: false } : {}),
      chat: providerChanged
        ? st.chat.map((m) => (m.images?.length ? { ...m, noForwardImages: true } : m))
        : st.chat,
    }));
    void get().refreshModels();
    return { ...saved, theme };
  },

  async setTheme(t) {
    const mySeq = ++rt.themeSeq;
    applySkinToRoot(t);
    set({ theme: t });
    const s = get().settings;
    if (s) {
      set({ settings: { ...s, theme: t } });
      try {
        const fresh = await api.patchUiPrefs({ theme: t });
        if (mySeq !== rt.themeSeq) return;
        set({ settings: { ...fresh, theme: normalizeTheme(fresh.theme) } });
      } catch {
        /* ignore */
      }
    }
  },

  async setLanguage(lang) {
    const mySeq = ++rt.langSeq;
    const norm = normalizeLanguagePref(lang);
    setActiveLanguagePref(norm);
    const s = get().settings;
    if (s) {
      set({ settings: { ...s, language: norm } });
      try {
        const fresh = await api.patchUiPrefs({ language: norm });
        if (mySeq !== rt.langSeq) return;
        const freshLang = normalizeLanguagePref(fresh.language);
        setActiveLanguagePref(freshLang);
        set({ settings: { ...fresh, theme: normalizeTheme(fresh.theme), language: freshLang } });
      } catch {
        /* ignore */
      }
    }
  },

  async cycleTheme() {
    const cur = normalizeTheme(get().theme);
    const next = SKIN_ORDER[(SKIN_ORDER.indexOf(cur) + 1) % SKIN_ORDER.length];
    await get().setTheme(next);
    const disp = getSkinDisplay(next);
    get().toast_(tx(`已切换皮肤：${disp.short}`, `Theme switched: ${disp.short}`));
  },

  toast_(t, action) {
    set({ toast: { message: t, action } });
    window.clearTimeout(rt.toastTimer);
    rt.toastTimer = window.setTimeout(() => set({ toast: null }), action ? 6200 : 4000);
  },

  clearToast() {
    window.clearTimeout(rt.toastTimer);
    set({ toast: null });
  },

  };
}
