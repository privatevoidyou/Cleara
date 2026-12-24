import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { BoosterView } from './components/BoosterView';
import { ChatPanel } from './components/ChatPanel';
import { ConfirmSheet } from './components/ConfirmSheet';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Icon } from './components/Icons';
import { Main } from './components/Main';
import { SettingsPage } from './components/SettingsPage';
import { Sidebar } from './components/Sidebar';
import { TitleBar } from './components/TitleBar';
import { ToastHost } from './components/ToastHost';
import { normalizeLanguagePref, setActiveLanguagePref, useI18n } from './lib/i18n';
import { prefersReducedMotion } from './lib/motion';
import { applySkinToRoot, normalizeTheme } from './lib/skins';
import { useStore } from './state/store';
import type { ThemeId } from './types';

function readSavedChatWidth(): number {
  const maxW =
    window.innerWidth <= 1120
      ? Math.min(310, Math.max(260, window.innerWidth - 620))
      : Math.min(580, Math.max(280, window.innerWidth - 580));
  const fallback = window.innerWidth <= 1120 ? 290 : 376;
  try {
    const saved = Number(window.localStorage.getItem('cleaner.chatWidth'));
    if (Number.isFinite(saved) && saved >= 260) {
      return Math.round(Math.min(maxW, Math.max(260, saved)));
    }
  } catch {
    /* ignore */
  }
  return Math.round(Math.min(maxW, fallback));
}

function shouldAllowNativeContextMenu(target: EventTarget | null): boolean {
  if (target instanceof HTMLElement) {
    if (target.closest('input, textarea, [contenteditable="true"]')) {
      return true;
    }
  }
  const sel = window.getSelection()?.toString().trim();
  return !!sel;
}

function useSuppressNativeContextMenu() {
  useEffect(() => {
    const onCtx = (e: MouseEvent) => {
      if (!shouldAllowNativeContextMenu(e.target)) {
        e.preventDefault();
      }
    };
    window.addEventListener('contextmenu', onCtx);
    return () => window.removeEventListener('contextmenu', onCtx);
  }, []);
}

function BoosterPopupApp() {
  const [theme, setTheme] = useState<ThemeId>('frost-light');
  useSuppressNativeContextMenu();

  useEffect(() => {
    let alive = true;
    api
      .getTheme()
      .then((raw) => {
        if (!alive) return;
        const t = normalizeTheme(raw);
        setTheme(t);
        applySkinToRoot(t);
      })
      .catch(() => applySkinToRoot('frost-light'));
    let unsub: (() => void) | undefined;
    let unsubLang: (() => void) | undefined;
    api
      .getLanguage()
      .then((raw) => {
        if (!alive) return;
        setActiveLanguagePref(normalizeLanguagePref(raw));
      })
      .catch(() => {});
    api
      .onThemeChanged((raw) => {
        if (!alive) return;
        const t = normalizeTheme(raw);
        setTheme(t);
        applySkinToRoot(t);
      })
      .then((fn) => {
        if (!alive) {
          fn();
        } else {
          unsub = fn;
        }
      })
      .catch(() => {});
    api
      .onLanguageChanged((raw) => {
        if (!alive) return;
        setActiveLanguagePref(normalizeLanguagePref(raw));
      })
      .then((fn) => {
        if (!alive) {
          fn();
        } else {
          unsubLang = fn;
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
      unsub?.();
      unsubLang?.();
    };
  }, []);

  return (
    <ErrorBoundary scope="booster-popup">
      <div className="app-root popup-mode">
        <div className="app-backdrop" aria-hidden="true" />
        <div className="app-window popup-window">
          <BoosterView variant="popup" themeOverride={theme} />
        </div>
      </div>
    </ErrorBoundary>
  );
}

const IS_BOOSTER_POPUP =
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).get('mode') === 'booster';

export default function App() {
  if (IS_BOOSTER_POPUP) {
    return <BoosterPopupApp />;
  }
  return <MainApp />;
}

function MainApp() {
  const { t } = useI18n();
  const init = useStore((s) => s.init);
  const theme = useStore((s) => s.theme);
  const hasOverlay = useStore((s) => s.scene === 'settings' || s.sheet);
  const chatCollapsed = useStore((s) => s.chatCollapsed);
  const setChatCollapsed = useStore((s) => s.setChatCollapsed);
  const toggleChatCollapsed = useStore((s) => s.toggleChatCollapsed);
  const unreadProposals = useStore((s) => s.unreadProposals);
  const sending = useStore((s) => s.sending);
  const updateInfo = useStore((s) => s.updateInfo);
  const updateBannerDismissedTag = useStore((s) => s.updateBannerDismissedTag);
  const dismissUpdateBanner = useStore((s) => s.dismissUpdateBanner);
  const showSettings = useStore((s) => s.showSettings);
  const scene = useStore((s) => s.scene);
  const started = useRef(false);
  const chatMountedRef = useRef(false);
  const chatSpringRafRef = useRef<number | null>(null);
  useSuppressNativeContextMenu();

  useEffect(() => {
    applySkinToRoot(theme);
  }, [theme]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'j') {
        const st = useStore.getState();
        if (st.scene === 'settings' || st.sheet) return;
        e.preventDefault();
        toggleChatCollapsed();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [toggleChatCollapsed]);

  // 手动拖拽 AI 分割线时立即中止正在进行的展开/收起弹簧动画，避免抢宽度
  useEffect(() => {
    const cancelSpring = () => {
      if (chatSpringRafRef.current !== null) {
        cancelAnimationFrame(chatSpringRafRef.current);
        chatSpringRafRef.current = null;
      }
    };
    window.addEventListener('cleara:chat-drag-start', cancelSpring);
    return () => window.removeEventListener('cleara:chat-drag-start', cancelSpring);
  }, []);

  // 120fps 阻尼弹簧驱动右侧 AI 面板折叠 / 展开宽度
  useEffect(() => {
    const root = document.documentElement;
    const target = chatCollapsed ? 0 : readSavedChatWidth();
    if (chatSpringRafRef.current !== null) {
      cancelAnimationFrame(chatSpringRafRef.current);
      chatSpringRafRef.current = null;
    }
    if (!chatMountedRef.current || prefersReducedMotion()) {
      chatMountedRef.current = true;
      root.style.setProperty('--chat-w', `${target}px`);
      return;
    }
    const rawCur = parseFloat(getComputedStyle(root).getPropertyValue('--chat-w'));
    let cur = Number.isFinite(rawCur) ? rawCur : chatCollapsed ? readSavedChatWidth() : 0;
    let vel = 0;
    let last = performance.now();
    const stiffness = 280;
    const damping = 26;
    const step = (now: number) => {
      const dt = Math.min(0.032, (now - last) / 1000 || 0.016);
      last = now;
      const force = (target - cur) * stiffness;
      vel = (vel + force * dt) * Math.exp(-damping * dt);
      cur = Math.max(0, cur + vel * dt);
      if (Math.abs(target - cur) < 0.6 && Math.abs(vel) < 1.2) {
        root.style.setProperty('--chat-w', `${target}px`);
        chatSpringRafRef.current = null;
        return;
      }
      root.style.setProperty('--chat-w', `${cur.toFixed(1)}px`);
      chatSpringRafRef.current = requestAnimationFrame(step);
    };
    chatSpringRafRef.current = requestAnimationFrame(step);
    return () => {
      if (chatSpringRafRef.current !== null) {
        cancelAnimationFrame(chatSpringRafRef.current);
        chatSpringRafRef.current = null;
      }
    };
  }, [chatCollapsed]);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void init();
  }, [init]);

  useEffect(() => {
    let disposed = false;
    const unsubs: (() => void)[] = [];
    const sub = (p: Promise<() => void>) => {
      p.then((fn) => {
        if (disposed) {
          fn();
        } else {
          unsubs.push(fn);
        }
      }).catch(() => {});
    };
    sub(api.onProgress((p) => useStore.setState({ progress: p })));
    sub(api.onDeepProgress((p) => useStore.setState({ deepProgress: p })));
    sub(api.onPlanProgress((p) => useStore.setState({ planProgress: p })));
    sub(api.onCleanProgress((p) => useStore.getState().handleCleanProgress(p)));
    sub(api.onChatStream((ev) => useStore.getState().handleStreamEvent(ev)));
    sub(api.onDiagnoseProgress((p) => useStore.setState({ diagnoseProgress: p })));
    sub(api.onBoosterChanged(() => void useStore.getState().refreshMem()));
    sub(
      api.onThemeChanged((raw) => {
        const next = normalizeTheme(raw);
        if (useStore.getState().theme !== next) {
          applySkinToRoot(next);
          useStore.setState({ theme: next });
        }
      }),
    );
    sub(
      api.onLanguageChanged((raw) => {
        const nextLang = normalizeLanguagePref(raw);
        setActiveLanguagePref(nextLang);
        const st = useStore.getState().settings;
        if (st && st.language !== nextLang) {
          useStore.setState({ settings: { ...st, language: nextLang } });
        }
      }),
    );
    sub(
      api.onAutoTrimChanged((mins) => {
        const norm: 0 | 5 | 10 = mins === 0 ? 0 : mins <= 7 ? 5 : 10;
        const st = useStore.getState().settings;
        if (st && st.autoTrimRamCdMins !== norm) {
          useStore.setState({ settings: { ...st, autoTrimRamCdMins: norm } });
        }
      }),
    );
    sub(api.onAppBusy((msg) => useStore.getState().toast_(msg)));
    sub(api.onUpdateProgress((p) => useStore.setState({ updateProg: p })));
    // 不主动骚扰原则：仅在用户打开/唤出主界面时才静默检测新版并在主界面内轻提醒，常驻托盘时完全不打扰
    const initTimer = window.setTimeout(() => {
      void useStore.getState().onMainWindowOpened();
    }, 2600);
    sub(
      api.onMainShown(() => {
        window.setTimeout(() => {
          void useStore.getState().onMainWindowOpened();
        }, 350);
      }),
    );
    const onVisChange = () => {
      if (document.visibilityState === 'visible') {
        void useStore.getState().onMainWindowOpened();
      }
    };
    document.addEventListener('visibilitychange', onVisChange);
    return () => {
      disposed = true;
      window.clearTimeout(initTimer);
      document.removeEventListener('visibilitychange', onVisChange);
      unsubs.forEach((fn) => fn());
    };
  }, []);

  const showUpdateBanner =
    !!updateInfo?.hasUpdate &&
    scene !== 'settings' &&
    updateBannerDismissedTag !== updateInfo.tag;
  const updateSummary = (() => {
    const raw = (updateInfo?.notes || '').trim();
    if (!raw) {
      return t(
        '包含安全加固与体验优化，支持 SHA-256 校验一键原地热更新',
        'Includes fixes and improvements with SHA-256 verified in-place upgrade',
      );
    }
    const firstLine = raw
      .split(/\r?\n/)
      .map((s) => s.replace(/^[•\-*]\s*/, '').trim())
      .find(Boolean);
    return firstLine || raw;
  })();

  return (
    <ErrorBoundary scope="main-app">
      <div className="app-root">
        <div className="app-backdrop" aria-hidden="true" />
        <div className={`app-window ${hasOverlay ? 'has-overlay' : ''}`}>
          <TitleBar />
          {showUpdateBanner && updateInfo ? (
            <div className="update-notice-bar" role="status">
              <div className="update-notice-copy">
                <i className="update-notice-dot" aria-hidden="true" />
                <b>{t(`发现新版本 ${updateInfo.tag}`, `New version ${updateInfo.tag} available`)}</b>
                <span title={updateSummary}>{updateSummary}</span>
              </div>
              <div className="update-notice-acts">
                <button
                  type="button"
                  className="update-notice-btn primary"
                  onClick={() => showSettings(true, 'about')}
                >
                  {t('查看并一键升级', 'Review & Upgrade')}
                </button>
                <button
                  type="button"
                  className="update-notice-close"
                  onClick={() => dismissUpdateBanner(updateInfo.tag)}
                  title={t('暂不提醒此版本', 'Dismiss for this version')}
                  aria-label={t('暂不提醒此版本', 'Dismiss update notice')}
                >
                  <Icon name="close" />
                </button>
              </div>
            </div>
          ) : null}
          <div className={`app-body ${chatCollapsed ? 'chat-collapsed' : ''}`}>
            <Sidebar />
            <ErrorBoundary scope="main-view">
              <Main />
            </ErrorBoundary>
            <ErrorBoundary scope="chat-panel">
              <ChatPanel />
            </ErrorBoundary>
            <button
              type="button"
              className={`chat-reopen-pill ${chatCollapsed ? 'show' : ''}`}
              onClick={() => setChatCollapsed(false)}
              title={t('展开右侧 AI 清理顾问 (Ctrl+J)', 'Show AI Advisor (Ctrl+J)')}
              aria-hidden={!chatCollapsed}
              tabIndex={chatCollapsed ? 0 : -1}
            >
              <Icon name="spark" />
              <span className="chat-reopen-txt">{t('AI 顾问', 'AI Advisor')}</span>
              {sending ? (
                <span className="chat-reopen-badge live">{t('分析中', 'Thinking')}</span>
              ) : unreadProposals > 0 ? (
                <span className="chat-reopen-badge">+{unreadProposals}</span>
              ) : null}
            </button>
          </div>
        </div>
        <ConfirmSheet />
        <SettingsPage />
        <ToastHost />
      </div>
    </ErrorBoundary>
  );
}
