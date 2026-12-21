import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { BoosterView } from './components/BoosterView';
import { ChatPanel } from './components/ChatPanel';
import { ConfirmSheet } from './components/ConfirmSheet';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Main } from './components/Main';
import { SettingsPage } from './components/SettingsPage';
import { Sidebar } from './components/Sidebar';
import { TitleBar } from './components/TitleBar';
import { ToastHost } from './components/ToastHost';
import { applySkinToRoot, normalizeTheme } from './lib/skins';
import { useStore } from './state/store';
import type { ThemeId } from './types';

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
    return () => {
      alive = false;
      unsub?.();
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
  const init = useStore((s) => s.init);
  const theme = useStore((s) => s.theme);
  const hasOverlay = useStore((s) => s.scene === 'settings' || s.sheet);
  const started = useRef(false);
  useSuppressNativeContextMenu();

  useEffect(() => {
    applySkinToRoot(theme);
  }, [theme]);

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
    sub(api.onAppBusy((msg) => useStore.getState().toast_(msg)));
    return () => {
      disposed = true;
      unsubs.forEach((fn) => fn());
    };
  }, []);

  return (
    <ErrorBoundary scope="main-app">
      <div className="app-root">
        <div className="app-backdrop" aria-hidden="true" />
        <div className={`app-window ${hasOverlay ? 'has-overlay' : ''}`}>
          <TitleBar />
          <div className="app-body">
            <Sidebar />
            <ErrorBoundary scope="main-view">
              <Main />
            </ErrorBoundary>
            <ErrorBoundary scope="chat-panel">
              <ChatPanel />
            </ErrorBoundary>
          </div>
        </div>
        <ConfirmSheet />
        <SettingsPage />
        <ToastHost />
      </div>
    </ErrorBoundary>
  );
}
