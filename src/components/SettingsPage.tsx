import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useI18n } from '../lib/i18n';
import { prefersReducedMotion, stepSpring, stretchFromVelocity } from '../lib/motion';
import { normalizeTheme } from '../lib/skins';
import { useStore } from '../state/store';
import type { Settings, SettingsTab as Tab } from '../types';
import { Icon } from './Icons';
import { AgentTab } from './settings/AgentTab';
import { AppearanceTab } from './settings/AppearanceTab';
import { CustomRulesTab, PrivacyTab, ScanWhitelistTab } from './settings/CleanSafetyTabs';
import {
  DEFAULTS,
  getTabGroups,
  isLikelyValidUrl,
  isValidHttpsMirror,
} from './settings/shared';
import { AboutTab, GeneralTab, HistoryTab } from './settings/SystemAboutTabs';

export function SettingsPage() {
  const { t, isEn } = useI18n();
  const tabGroups = getTabGroups(isEn);
  const allTabs = tabGroups.flatMap((g) => g.items);
  const {
    scene,
    settingsTab,
    showSettings,
    settings,
    theme,
    saveSettings,
    refreshAgents,
    updateInfo,
    toast_,
  } = useStore(
    useShallow((s) => ({
      scene: s.scene,
      settingsTab: s.settingsTab,
      showSettings: s.showSettings,
      settings: s.settings,
      theme: s.theme,
      saveSettings: s.saveSettings,
      refreshAgents: s.refreshAgents,
      updateInfo: s.updateInfo,
      toast_: s.toast_,
    })),
  );
  const on = scene === 'settings';
  const [tab, setTab] = useState<Tab>(settingsTab);
  const [form, setForm] = useState<Settings>(settings ?? DEFAULTS);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [saveErr, setSaveErr] = useState<string | null>(null);

  // 自动保存队列与防抖状态
  const formRef = useRef<Settings>(form);
  formRef.current = form;
  const saveChainRef = useRef<Promise<void>>(Promise.resolve());
  const saveVerRef = useRef(0);
  const debounceRef = useRef<number | undefined>(undefined);
  const savedBadgeTimerRef = useRef<number | undefined>(undefined);
  const dirtyTextRef = useRef(false);

  // 设置侧栏弹簧浮标
  const tabsNavRef = useRef<HTMLDivElement>(null);
  const tabPillRef = useRef<HTMLSpanElement>(null);
  const tabBtnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const tabSpringRef = useRef({ pos: 0, vel: 0, target: 0, ready: false });
  const tabRafRef = useRef<number | null>(null);

  const persistNow = useCallback(
    (
      next: Settings,
      opts?: { silentError?: boolean; scope?: 'all' | 'mirror' | 'ai' | 'other' },
    ): Promise<boolean> => {
      window.clearTimeout(debounceRef.current);
      dirtyTextRef.current = false;
      const scope = opts?.scope ?? 'all';
      const savedBase = settings ?? DEFAULTS;

      // 局部校验：若用户正在其他 Tab 修改无关开关（如托盘/删除方式/白名单），绝不被另一个 Tab 未填完的 URL 阻塞
      const sanitized: Settings = { ...next };
      if (!isValidHttpsMirror(sanitized.updateMirrorUrl)) {
        if (scope === 'other' || scope === 'ai') {
          sanitized.updateMirrorUrl = savedBase.updateMirrorUrl ?? '';
        } else {
          const msg = t(
            '加速镜像地址格式无效，请输入完整的 https:// 域名（或留空）',
            'Invalid mirror URL — enter a valid https:// origin or leave blank',
          );
          setSaveState('error');
          setSaveErr(msg);
          if (!opts?.silentError) {
            toast_(t(`保存失败：${msg}`, `Save failed: ${msg}`));
          }
          return Promise.resolve(false);
        }
      }

      if (sanitized.mode === 'custom' && !isLikelyValidUrl(sanitized.baseUrl)) {
        if (scope === 'other' || scope === 'mirror') {
          sanitized.mode = savedBase.mode;
          sanitized.baseUrl = savedBase.baseUrl;
        } else {
          const msg = sanitized.baseUrl.trim()
            ? t('请输入完整的 https:// 或本机 http://127.0.0.1 地址', 'Enter a valid https:// or local http://127.0.0.1 URL')
            : t('请填写完整的 AI 接口地址，或切回自动推荐模式', 'Enter an API endpoint URL or switch back to Auto mode');
          setSaveState(opts?.silentError ? 'idle' : 'error');
          setSaveErr(sanitized.baseUrl.trim() || !opts?.silentError ? msg : null);
          if (!opts?.silentError) {
            toast_(t(`未保存：${msg}`, `Not saved: ${msg}`));
          }
          return Promise.resolve(false);
        }
      }
      if (
        (sanitized.mode === 'magpie' ||
          sanitized.mode === 'ccswitch' ||
          sanitized.mode === 'ollama' ||
          sanitized.mode === 'lmstudio') &&
        sanitized.baseUrl.trim() &&
        !isLikelyValidUrl(sanitized.baseUrl)
      ) {
        if (scope === 'other' || scope === 'mirror') {
          sanitized.baseUrl = savedBase.baseUrl;
        } else {
          const msg = t(
            '本机网关地址格式有误，请输入完整地址或留空使用默认端口',
            'Invalid local gateway URL — enter a full URL or leave blank for default port',
          );
          setSaveState(opts?.silentError ? 'idle' : 'error');
          setSaveErr(msg);
          if (!opts?.silentError) {
            toast_(t(`未保存：${msg}`, `Not saved: ${msg}`));
          }
          return Promise.resolve(false);
        }
      }

      formRef.current = next;
      setForm(next);

      const myVer = ++saveVerRef.current;
      setSaveState('saving');
      setSaveErr(null);

      let outcome = false;
      const job = saveChainRef.current.then(async () => {
        try {
          const saved = await saveSettings(sanitized);
          outcome = true;
          if (myVer === saveVerRef.current) {
            setForm((cur) => {
              const merged: Settings = {
                ...cur,
                hasApiKey: saved.hasApiKey,
                apiKeyHint: saved.apiKeyHint,
                apiKey: cur.apiKey === sanitized.apiKey ? '' : cur.apiKey,
                clearApiKey: false,
                theme: normalizeTheme(saved.theme),
              };
              formRef.current = merged;
              return merged;
            });
            setSaveState('saved');
            window.clearTimeout(savedBadgeTimerRef.current);
            savedBadgeTimerRef.current = window.setTimeout(() => {
              setSaveState((cur) => (cur === 'saved' ? 'idle' : cur));
            }, 2200);
          }
        } catch (e) {
          outcome = false;
          if (myVer === saveVerRef.current) {
            const msg = String(e);
            setSaveState('error');
            setSaveErr(msg);
            if (!opts?.silentError) {
              toast_(t(`保存失败：${msg}`, `Save failed: ${msg}`));
            }
          }
        }
      });
      saveChainRef.current = job;
      return job.then(() => outcome);
    },
    [saveSettings, settings, toast_, t],
  );

  const scheduleTextPersist = useCallback(
    (next: Settings) => {
      formRef.current = next;
      setForm(next);
      dirtyTextRef.current = true;
      window.clearTimeout(debounceRef.current);
      debounceRef.current = window.setTimeout(() => {
        void persistNow(formRef.current, { silentError: true });
      }, 480);
    },
    [persistNow],
  );

  const flushPendingText = useCallback((): Promise<boolean> => {
    if (!dirtyTextRef.current) return Promise.resolve(true);
    window.clearTimeout(debounceRef.current);
    return persistNow(formRef.current, { silentError: false });
  }, [persistNow]);

  const updateAndSave = useCallback(
    <K extends keyof Settings>(k: K, v: Settings[K]): Promise<boolean> => {
      const scope =
        k === 'updateMirrorUrl'
          ? 'mirror'
          : k === 'mode' ||
              k === 'baseUrl' ||
              k === 'apiKey' ||
              k === 'model' ||
              k === 'reasoningEffort'
            ? 'ai'
            : 'other';
      return persistNow({ ...formRef.current, [k]: v }, { scope });
    },
    [persistNow],
  );

  const handleClose = useCallback(() => {
    if (dirtyTextRef.current) {
      void flushPendingText().then((ok) => {
        if (ok) {
          showSettings(false);
        }
      });
      return;
    }
    if (saveState === 'error' || saveErr) {
      toast_(t('未通过校验的修改未保存，已保留上次有效配置', 'Invalid changes were discarded; previous settings kept'));
    }
    showSettings(false);
  }, [flushPendingText, saveErr, saveState, showSettings, toast_, t]);
  const handleCloseRef = useRef(handleClose);
  handleCloseRef.current = handleClose;

  useEffect(() => {
    if (!on) {
      tabSpringRef.current.ready = false;
      return;
    }
    if (settings) {
      const initForm: Settings = {
        ...DEFAULTS,
        ...settings,
        theme: normalizeTheme(settings.theme),
        minimizeToTray: settings.minimizeToTray ?? true,
        autoTrimRamCdMins: settings.autoTrimRamCdMins ?? 5,
        updateMirrorUrl: settings.updateMirrorUrl ?? '',
        autoCheckUpdates: settings.autoCheckUpdates ?? true,
        lastUpdateCheckAt: settings.lastUpdateCheckAt ?? 0,
        customRules: settings.customRules ?? [],
      };
      formRef.current = initForm;
      setForm(initForm);
    }
    setSaveState('idle');
    setSaveErr(null);
    dirtyTextRef.current = false;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on]);

  useEffect(() => {
    if (!on) return;
    setForm((f) => {
      if (f.theme === theme) return f;
      const next = { ...f, theme };
      formRef.current = next;
      return next;
    });
  }, [on, theme]);

  useEffect(() => {
    if (!on || settings?.autoTrimRamCdMins === undefined) return;
    setForm((f) => {
      if (f.autoTrimRamCdMins === settings.autoTrimRamCdMins) return f;
      const next = { ...f, autoTrimRamCdMins: settings.autoTrimRamCdMins };
      formRef.current = next;
      return next;
    });
  }, [on, settings?.autoTrimRamCdMins]);

  // 仅在设置弹窗打开或外部显式指定 settingsTab 变更时初始化页签与探测
  useEffect(() => {
    if (!on) return;
    setTab(settingsTab);
    void refreshAgents();
  }, [on, settingsTab, refreshAgents]);

  // 独立监听 Escape 关闭与弹窗关闭/卸载时清理定时器
  useEffect(() => {
    if (!on) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (document.querySelector('.mp-pop, .eff-card')) return;
      handleCloseRef.current();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      window.clearTimeout(debounceRef.current);
      window.clearTimeout(savedBadgeTimerRef.current);
    };
  }, [on]);

  // 左侧导航弹簧滑块：基于 offsetTop 布局坐标计算
  useLayoutEffect(() => {
    if (!on) return;
    const nav = tabsNavRef.current;
    const pill = tabPillRef.current;
    const btn = tabBtnRefs.current[tab];
    if (!nav || !pill || !btn) return;
    let targetY = 0;
    let el: HTMLElement | null = btn;
    while (el && el !== nav) {
      targetY += el.offsetTop;
      el = el.offsetParent as HTMLElement | null;
    }
    const h = btn.offsetHeight || 34;
    const st = tabSpringRef.current;
    st.target = targetY;
    pill.style.height = `${h}px`;
    pill.style.opacity = '1';

    if (!st.ready || prefersReducedMotion()) {
      st.pos = targetY;
      st.vel = 0;
      st.ready = true;
      pill.style.transform = `translate3d(0, ${targetY.toFixed(1)}px, 0)`;
      return;
    }

    let last = performance.now();
    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      const next = stepSpring(st, st.target, dt, 460, 32);
      st.pos = next.pos;
      st.vel = next.vel;
      const { sx: stretchY, sy: squashX } = stretchFromVelocity(next.vel / 55, 0.13);
      pill.style.transform = `translate3d(0, ${next.pos.toFixed(2)}px, 0) scaleY(${stretchY.toFixed(4)}) scaleX(${squashX.toFixed(4)})`;
      if (!next.settled) {
        tabRafRef.current = requestAnimationFrame(tick);
      } else {
        pill.style.transform = `translate3d(0, ${st.target.toFixed(1)}px, 0)`;
        tabRafRef.current = null;
      }
    };
    if (tabRafRef.current === null) {
      tabRafRef.current = requestAnimationFrame(tick);
    }
    return () => {
      if (tabRafRef.current !== null) {
        cancelAnimationFrame(tabRafRef.current);
        tabRafRef.current = null;
      }
    };
  }, [on, tab]);

  if (!on) return null;

  const activeTabInfo = allTabs.find((x) => x.id === tab) ?? allTabs[0];

  return (
    <div className="modal-mask" onClick={handleClose}>
      <div
        className="settings-frame popover-surface"
        role="dialog"
        aria-modal="true"
        aria-label={t('设置', 'Settings')}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sbody">
          <aside className="stabs-wrap">
            <div className="stabs-brand">
              <h2>{t('设置', 'Settings')}</h2>
              <span className="stabs-sub">{t('修改即刻生效', 'Auto-saved')}</span>
            </div>

            <div className="stabs" ref={tabsNavRef}>
              <span className="stabs-pill" ref={tabPillRef} aria-hidden="true" />
              {tabGroups.map((grp) => (
                <div className="stabs-group" key={grp.cap}>
                  <div className="stabs-cap">{grp.cap}</div>
                  {grp.items.map((tb) => (
                    <button
                      key={tb.id}
                      ref={(el) => {
                        tabBtnRefs.current[tb.id] = el;
                      }}
                      type="button"
                      className={tab === tb.id ? 'on' : ''}
                      onClick={() => {
                        void flushPendingText();
                        setSaveErr(null);
                        setTab(tb.id);
                      }}
                    >
                      <Icon name={tb.icon} />
                      <span>{tb.name}</span>
                      {tb.id === 'about' && updateInfo?.hasUpdate ? (
                        <i className="stab-dot" aria-label={t('有新版本', 'Update available')} />
                      ) : null}
                    </button>
                  ))}
                </div>
              ))}
            </div>
          </aside>

          <div className="smain">
            <div className="shead">
              <div className="stitle">
                <h3>{activeTabInfo.name}</h3>
                <span>{activeTabInfo.desc}</span>
              </div>
              <div className="shead-acts">
                <span
                  className={`autosave-pill ${saveState}`}
                  title={saveErr ?? t('所有更改自动即时保存', 'All changes save automatically')}
                >
                  <i className="autosave-dot" />
                  {saveState === 'saving'
                    ? t('保存中…', 'Saving…')
                    : saveState === 'saved'
                      ? t('已自动保存', 'Saved')
                      : saveState === 'error'
                        ? t('待修正', 'Check input')
                        : t('实时自动保存', 'Auto-save')}
                </span>
                <button
                  type="button"
                  className="sclose-btn"
                  onClick={handleClose}
                  title={t('关闭设置 (Esc)', 'Close Settings (Esc)')}
                  aria-label={t('关闭设置', 'Close Settings')}
                >
                  <Icon name="close" />
                </button>
              </div>
            </div>

            {saveErr ? <div className="s-inline-warn">{saveErr}</div> : null}

            <div className="spage" key={tab}>
              {tab === 'appearance' ? (
                <AppearanceTab formRef={formRef} setForm={setForm} saveChainRef={saveChainRef} />
              ) : null}
              {tab === 'agent' ? (
                <AgentTab
                  form={form}
                  formRef={formRef}
                  persistNow={persistNow}
                  scheduleTextPersist={scheduleTextPersist}
                  flushPendingText={flushPendingText}
                />
              ) : null}
              {tab === 'scan' ? (
                <ScanWhitelistTab form={form} updateAndSave={updateAndSave} />
              ) : null}
              {tab === 'rules' ? (
                <CustomRulesTab
                  form={form}
                  setForm={setForm}
                  formRef={formRef}
                  updateAndSave={updateAndSave}
                />
              ) : null}
              {tab === 'privacy' ? (
                <PrivacyTab form={form} updateAndSave={updateAndSave} />
              ) : null}
              {tab === 'history' ? <HistoryTab /> : null}
              {tab === 'general' ? (
                <GeneralTab
                  form={form}
                  setForm={setForm}
                  formRef={formRef}
                  saveChainRef={saveChainRef}
                  updateAndSave={updateAndSave}
                />
              ) : null}
              {tab === 'about' ? (
                <AboutTab
                  form={form}
                  formRef={formRef}
                  scheduleTextPersist={scheduleTextPersist}
                  flushPendingText={flushPendingText}
                  updateAndSave={updateAndSave}
                />
              ) : null}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
