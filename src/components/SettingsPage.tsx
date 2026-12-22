import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { api } from '../api';
import {
  CLOUD_PRESETS,
  matchCloudPresetByUrl,
  resolveProviderModelControls,
  sanitizeEffortForLevels,
  type CloudPreset,
} from '../lib/aiModels';
import { applyPointerGlow, prefersReducedMotion, stepSpring, stretchFromVelocity } from '../lib/motion';
import { normalizeTheme, SKIN_ORDER, SKINS } from '../lib/skins';
import {
  CCSWITCH_URL,
  LMSTUDIO_URL,
  MAGPIE_URL,
  OLLAMA_URL,
  resolveActiveProvider,
  useStore,
} from '../state/store';
import {
  fmtBytes,
  type AiMode,
  type CustomRule,
  type JournalEntry,
  type ModelInfo,
  type Settings,
  type SettingsTab as Tab,
} from '../types';
import { EffortControl } from './EffortControl';
import { BrandMark, Icon } from './Icons';
import { HoloFoilCard, LiquidButton, LiquidSegmented, LiquidSwitch } from './LiquidKit';
import { ModelPicker } from './ModelPicker';

const DEFAULTS: Settings = {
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
  minimizeToTray: true,
  updateMirrorUrl: '',
  autoCheckUpdates: true,
  lastUpdateCheckAt: 0,
};

function formatLastChecked(tsSec: number): string {
  if (!tsSec || tsSec <= 0) return '尚未检查';
  const diff = Math.max(0, Math.floor(Date.now() / 1000) - tsSec);
  if (diff < 60) return '刚刚';
  if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
  return new Date(tsSec * 1000).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

interface TabGroup {
  cap: string;
  items: { id: Tab; name: string; icon: string; desc: string }[];
}

const TAB_GROUPS: TabGroup[] = [
  {
    cap: '个性化与智能',
    items: [
      { id: 'appearance', name: '外观主题', icon: 'palette', desc: '切换 7 套高阶材质皮肤，即刻应用到主窗与悬浮窗' },
      { id: 'agent', name: 'AI 助手', icon: 'spark', desc: '接管本机 CLI / 网关或国产大模型，只读不删文件' },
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
      { id: 'general', name: '通用设置', icon: 'gear', desc: '托盘常驻、开机启动、权限模式与数据目录' },
      { id: 'history', name: '清理记录', icon: 'archive', desc: '按批次查看释放明细与历史操作日志' },
      { id: 'about', name: '关于与更新', icon: 'harddrive', desc: '检查更新（GitHub / Cloudflare 双源）、官网与本机磁盘' },
    ],
  },
];

const ALL_TABS = TAB_GROUPS.flatMap((g) => g.items);

function isLikelyValidUrl(raw: string): boolean {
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

interface BatchGroup {
  batchId: string;
  time: number;
  totalBytes: number;
  totalFiles: number;
  totalFailed: number;
  elevated: boolean;
  deleteMode: string;
  entries: JournalEntry[];
}

export function SettingsPage() {
  const {
    scene,
    settingsTab,
    showSettings,
    settings,
    theme,
    agents,
    models,
    disks,
    journal,
    cleanStats,
    isElevated,
    relaunchAdmin,
    saveSettings,
    setTheme,
    refreshAgents,
    loadJournal,
    clearJournal,
    appVersion,
    updateInfo,
    checkingUpdate,
    applyingUpdate,
    updateProg,
    updateErr,
    lastUpdateCheckAt,
    checkForUpdates,
    applyUpdate,
    toast_,
  } = useStore(
    useShallow((s) => ({
      scene: s.scene,
      settingsTab: s.settingsTab,
      showSettings: s.showSettings,
      settings: s.settings,
      theme: s.theme,
      agents: s.agents,
      models: s.models,
      disks: s.disks,
      journal: s.journal,
      cleanStats: s.cleanStats,
      isElevated: s.isElevated,
      relaunchAdmin: s.relaunchAdmin,
      saveSettings: s.saveSettings,
      setTheme: s.setTheme,
      refreshAgents: s.refreshAgents,
      loadJournal: s.loadJournal,
      clearJournal: s.clearJournal,
      appVersion: s.appVersion,
      updateInfo: s.updateInfo,
      checkingUpdate: s.checkingUpdate,
      applyingUpdate: s.applyingUpdate,
      updateProg: s.updateProg,
      updateErr: s.updateErr,
      lastUpdateCheckAt: s.lastUpdateCheckAt,
      checkForUpdates: s.checkForUpdates,
      applyUpdate: s.applyUpdate,
      toast_: s.toast_,
    })),
  );
  const on = scene === 'settings';
  const [tab, setTab] = useState<Tab>(settingsTab);
  const [form, setForm] = useState<Settings>(settings ?? DEFAULTS);
  const [probe, setProbe] = useState<{ ok: boolean; text: string } | null>(null);
  const [probedModels, setProbedModels] = useState<ModelInfo[] | null>(null);
  const [testing, setTesting] = useState(false);
  const [refreshingAgents, setRefreshingAgents] = useState(false);
  const [showUnavailable, setShowUnavailable] = useState(false);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [saveErr, setSaveErr] = useState<string | null>(null);
  const [autostart, setAutostart] = useState(false);
  const [autostartBusy, setAutostartBusy] = useState(false);
  const [cfgPath, setCfgPath] = useState('');
  const [jPath, setJPath] = useState('');
  const [lDir, setLDir] = useState('');
  const [wlInput, setWlInput] = useState('');
  const [openBatch, setOpenBatch] = useState<Record<string, boolean>>({});
  const [showMirrorCfg, setShowMirrorCfg] = useState(false);
  const [confirmClearLog, setConfirmClearLog] = useState(false);
  const clearLogTimerRef = useRef<number | undefined>(undefined);

  const [rName, setRName] = useState('');
  const [rPattern, setRPattern] = useState('');
  const [rCat, setRCat] = useState<'sys' | 'app'>('app');
  const [rRisk, setRRisk] = useState<'safe' | 'suggest' | 'caution'>('caution');
  const [rDays, setRDays] = useState('0');
  const [rContains, setRContains] = useState('');
  const [rWhy, setRWhy] = useState('');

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

  const isValidHttpsMirror = (raw?: string): boolean => {
    const s = (raw ?? '').trim();
    if (!s) return true;
    try {
      const u = new URL(s);
      return u.protocol === 'https:' && !u.username && !u.password && !!u.hostname;
    } catch {
      return false;
    }
  };

  const persistNow = useCallback(
    (next: Settings, opts?: { silentError?: boolean; scope?: 'all' | 'mirror' | 'ai' | 'other' }): Promise<boolean> => {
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
          const msg = '加速镜像地址格式无效，请输入完整的 https:// 域名（或留空）';
          setSaveState('error');
          setSaveErr(msg);
          if (!opts?.silentError) {
            toast_(`保存失败：${msg}`);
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
            ? '请输入完整的 https:// 或本机 http://127.0.0.1 地址'
            : '请填写完整的 AI 接口地址，或切回自动推荐模式';
          setSaveState(opts?.silentError ? 'idle' : 'error');
          setSaveErr(sanitized.baseUrl.trim() || !opts?.silentError ? msg : null);
          if (!opts?.silentError) {
            toast_(`未保存：${msg}`);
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
          const msg = '本机网关地址格式有误，请输入完整地址或留空使用默认端口';
          setSaveState(opts?.silentError ? 'idle' : 'error');
          setSaveErr(msg);
          if (!opts?.silentError) {
            toast_(`未保存：${msg}`);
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
              toast_(`保存失败：${msg}`);
            }
          }
        }
      });
      saveChainRef.current = job;
      return job.then(() => outcome);
    },
    [saveSettings, settings, toast_],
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
      toast_('未通过校验的修改未保存，已保留上次有效配置');
    }
    showSettings(false);
  }, [flushPendingText, saveErr, saveState, showSettings, toast_]);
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
        updateMirrorUrl: settings.updateMirrorUrl ?? '',
        autoCheckUpdates: settings.autoCheckUpdates ?? true,
        lastUpdateCheckAt: settings.lastUpdateCheckAt ?? 0,
        customRules: settings.customRules ?? [],
      };
      formRef.current = initForm;
      setForm(initForm);
    }
    setProbe(null);
    setProbedModels(null);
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

  // 仅在设置弹窗打开或外部显式指定 settingsTab 变更时初始化页签与探测（绝不因自动保存/saveState 变化重置页签或重跑探测）
  useEffect(() => {
    if (!on) return;
    setTab(settingsTab);
    void refreshAgents();
    api.settingsPath().then(setCfgPath).catch(() => {});
    api.logDir().then(setLDir).catch(() => {});
    api.getAutostart().then(setAutostart).catch(() => {});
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
      window.clearTimeout(clearLogTimerRef.current);
    };
  }, [on]);

  useEffect(() => {
    if (!on || tab !== 'history') return;
    loadJournal();
    api.journalPath().then(setJPath).catch(() => {});
  }, [on, tab, loadJournal]);

  // 左侧导航弹簧滑块：基于 offsetTop 布局坐标计算，彻底免疫弹窗入场 scale() 缩放动画导致的位移偏移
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

  const handleCheckUpdate = async () => {
    if (checkingUpdate || applyingUpdate) return;
    await flushPendingText();
    await checkForUpdates({
      silent: false,
      mirrorOverride: formRef.current.updateMirrorUrl?.trim() || undefined,
    });
  };

  const handleApplyUpdate = async () => {
    if (!updateInfo || !updateInfo.downloadUrl || applyingUpdate) return;
    await flushPendingText();
    await applyUpdate(formRef.current.updateMirrorUrl?.trim() || undefined);
  };

  const updateAndSave = <K extends keyof Settings>(k: K, v: Settings[K]): Promise<boolean> => {
    const scope =
      k === 'updateMirrorUrl'
        ? 'mirror'
        : k === 'mode' || k === 'baseUrl' || k === 'apiKey' || k === 'model' || k === 'reasoningEffort'
          ? 'ai'
          : 'other';
    return persistNow({ ...formRef.current, [k]: v }, { scope });
  };

  const addWhitelist = () => {
    const v = wlInput.trim().replace(/^"|"$/g, '');
    if (!v || form.whitelist.some((x) => x.toLowerCase() === v.toLowerCase())) return;
    void updateAndSave('whitelist', [...form.whitelist, v]);
    setWlInput('');
  };

  const addCustomRule = async () => {
    const name = rName.trim();
    const patterns = rPattern
      .split(/[;\n]+/)
      .map((s) => s.trim().replace(/^"|"$/g, ''))
      .filter(Boolean);
    if (!name || patterns.length === 0) {
      toast_('请填写规则名称与至少一条路径模式');
      return;
    }
    const prevRules = formRef.current.customRules;
    const rule: CustomRule = {
      id: `custom_${Date.now()}`,
      name,
      cat: rCat,
      risk: rRisk,
      patterns,
      olderThanDays: Math.max(0, Number.parseInt(rDays, 10) || 0),
      nameContains: rContains.trim(),
      why: rWhy.trim(),
      enabled: true,
    };
    const ok = await updateAndSave('customRules', [...prevRules, rule]);
    if (!ok) {
      const reverted = { ...formRef.current, customRules: prevRules };
      formRef.current = reverted;
      setForm(reverted);
      return;
    }
    setRName('');
    setRPattern('');
    setRDays('0');
    setRContains('');
    setRWhy('');
    toast_('规则已自动保存，重新扫描即可生效');
  };

  const handleRefreshAgents = async () => {
    if (refreshingAgents) return;
    setRefreshingAgents(true);
    try {
      await refreshAgents();
      toast_('已重新探测本机 AI 工具与模型档位');
    } finally {
      setRefreshingAgents(false);
    }
  };

  const test = async () => {
    const flushed = await flushPendingText();
    if (!flushed) return;
    setTesting(true);
    setProbe(null);
    try {
      const cur = formRef.current;
      const targetUrl =
        cur.baseUrl.trim() ||
        (cur.mode === 'magpie'
          ? agents.find((a) => a.id === 'magpie')?.endpoint || MAGPIE_URL
          : cur.mode === 'ccswitch'
            ? agents.find((a) => a.id === 'ccswitch')?.endpoint || CCSWITCH_URL
            : cur.mode === 'ollama'
              ? OLLAMA_URL
              : cur.mode === 'lmstudio'
                ? LMSTUDIO_URL
                : '');
      const hasSaved = !!cur.hasApiKey && !cur.clearApiKey;
      const effectiveKey =
        cur.apiKey.trim() ||
        (hasSaved
          ? ''
          : cur.mode === 'magpie'
            ? 'magpie'
            : cur.mode === 'ccswitch'
              ? 'PROXY_MANAGED'
              : '');
      const r = await api.probe(targetUrl, effectiveKey);
      if (r.ok) {
        setProbedModels(r.models);
        const withTools = r.models.filter((m) => m.tools).length;
        setProbe({
          ok: true,
          text:
            r.models.length === 0 && r.error
              ? r.error
              : `连接成功 · 共 ${r.models.length} 个模型，其中 ${withTools} 个支持工具调用`,
        });
      } else {
        setProbedModels([]);
        setProbe({ ok: false, text: r.error || `连接失败（HTTP ${r.status}）` });
      }
    } catch (e) {
      setProbe({ ok: false, text: `测试失败：${String(e)}` });
    } finally {
      setTesting(false);
    }
  };

  const toggleAutostart = async (next: boolean) => {
    if (autostartBusy) return;
    setAutostartBusy(true);
    try {
      const actual = await api.setAutostart(next);
      setAutostart(actual);
      toast_(
        actual
          ? '已开启开机静默自启：下次开机自动驻留托盘，不弹窗'
          : '已关闭开机自动启动',
      );
    } catch (e) {
      toast_(String(e));
    } finally {
      setAutostartBusy(false);
    }
  };

  const batches = useMemo<BatchGroup[]>(() => {
    const map = new Map<string, BatchGroup>();
    for (const e of journal) {
      const mode = e.deleteMode || 'permanent';
      const cur = map.get(e.batchId) ?? {
        batchId: e.batchId,
        time: e.time,
        totalBytes: 0,
        totalFiles: 0,
        totalFailed: 0,
        elevated: e.elevated,
        deleteMode: mode,
        entries: [],
      };
      if (cur.deleteMode !== mode) {
        cur.deleteMode = 'mixed';
      }
      cur.totalBytes += e.bytes;
      cur.totalFiles += e.files;
      cur.totalFailed += e.failed;
      cur.elevated = cur.elevated || e.elevated;
      cur.time = Math.max(cur.time, e.time);
      cur.entries.push(e);
      map.set(e.batchId, cur);
    }
    return Array.from(map.values()).sort((a, b) => b.time - a.time);
  }, [journal]);

  if (!on) return null;

  const activeTabInfo = ALL_TABS.find((t) => t.id === tab) ?? ALL_TABS[0];

  return (
    <div className="modal-mask" onClick={handleClose}>
      <div
        className="settings-frame popover-surface"
        role="dialog"
        aria-modal="true"
        aria-label="设置"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sbody">
          <aside className="stabs-wrap">
            <div className="stabs-brand">
              <h2>设置</h2>
              <span className="stabs-sub">修改即刻生效</span>
            </div>

            <div className="stabs" ref={tabsNavRef}>
              <span className="stabs-pill" ref={tabPillRef} aria-hidden="true" />
              {TAB_GROUPS.map((grp) => (
                <div className="stabs-group" key={grp.cap}>
                  <div className="stabs-cap">{grp.cap}</div>
                  {grp.items.map((t) => (
                    <button
                      key={t.id}
                      ref={(el) => {
                        tabBtnRefs.current[t.id] = el;
                      }}
                      type="button"
                      className={tab === t.id ? 'on' : ''}
                      onClick={() => {
                        void flushPendingText();
                        setSaveErr(null);
                        setTab(t.id);
                      }}
                    >
                      <Icon name={t.icon} />
                      <span>{t.name}</span>
                      {t.id === 'about' && updateInfo?.hasUpdate ? (
                        <i className="stab-dot" aria-label="有新版本" />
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
                <span className={`autosave-pill ${saveState}`} title={saveErr ?? '所有更改自动即时保存'}>
                  <i className="autosave-dot" />
                  {saveState === 'saving'
                    ? '保存中…'
                    : saveState === 'saved'
                      ? '已自动保存'
                      : saveState === 'error'
                        ? '待修正'
                        : '实时自动保存'}
                </span>
                <button
                  type="button"
                  className="sclose-btn"
                  onClick={handleClose}
                  title="关闭设置 (Esc)"
                  aria-label="关闭设置"
                >
                  <Icon name="close" />
                </button>
              </div>
            </div>

            {saveErr ? <div className="s-inline-warn">{saveErr}</div> : null}

            <div className="spage" key={tab}>
              {tab === 'appearance' ? (
                <>
                  <section className="ssec glass-sheet">
                    <div className="ssec-head">
                      <div>
                        <h4>材质皮肤</h4>
                        <p className="desc">点击即刻切换，覆盖主窗、弹窗与悬浮内存加速窗。</p>
                      </div>
                      <span className="ssec-meta">{SKIN_ORDER.length} 套主题</span>
                    </div>
                    <div className="skin-grid">
                      {SKIN_ORDER.map((id) => {
                        const sk = SKINS[id];
                        const active = theme === id;
                        return (
                          <HoloFoilCard
                            key={id}
                            as="button"
                            maxDeg={2.8}
                            foil={id === 'lacquer-gold' ? 'gold' : 'subtle'}
                            className={`skin-thumb ${active ? 'on' : ''}`}
                            onClick={() => {
                              const next = { ...formRef.current, theme: id };
                              formRef.current = next;
                              setForm(next);
                              saveChainRef.current = saveChainRef.current.then(() =>
                                setTheme(id).catch(() => {}),
                              );
                            }}
                          >
                            <div className="skin-stage" style={{ background: sk.previewBg }}>
                              <div
                                className="skin-mini-win"
                                style={{
                                  background: sk.previewWinBg,
                                  border: `1px solid ${sk.previewBorder}`,
                                }}
                              >
                                <div
                                  style={{
                                    background: sk.previewSideBg,
                                    borderRight: `1px solid ${sk.previewLine}`,
                                    padding: 6,
                                  }}
                                >
                                  <div
                                    style={{
                                      height: 5,
                                      borderRadius: 2,
                                      background: sk.previewMainBg,
                                      marginBottom: 4,
                                    }}
                                  />
                                  <div
                                    style={{
                                      height: 3.5,
                                      width: '72%',
                                      borderRadius: 2,
                                      background: sk.previewLine,
                                      marginBottom: 3,
                                    }}
                                  />
                                  <div
                                    style={{
                                      height: 3.5,
                                      width: '55%',
                                      borderRadius: 2,
                                      background: sk.previewLine,
                                    }}
                                  />
                                </div>
                                <div style={{ background: sk.previewMainBg, padding: 6 }}>
                                  <div
                                    style={{
                                      display: 'flex',
                                      justifyContent: 'space-between',
                                      marginBottom: 5,
                                    }}
                                  >
                                    <div
                                      style={{
                                        height: 7,
                                        width: '38%',
                                        borderRadius: 2,
                                        background: sk.previewAccent,
                                      }}
                                    />
                                    <div
                                      style={{
                                        height: 7,
                                        width: '24%',
                                        borderRadius: 3,
                                        background: sk.previewAccent,
                                      }}
                                    />
                                  </div>
                                  <div
                                    style={{
                                      height: 30,
                                      borderRadius: 4,
                                      border: `1px solid ${sk.previewLine}`,
                                    }}
                                  />
                                </div>
                                <div
                                  style={{
                                    background: sk.previewSideBg,
                                    borderLeft: `1px solid ${sk.previewLine}`,
                                  }}
                                />
                              </div>
                            </div>
                            <div className="skin-meta">
                              <div className="skin-meta-top">
                                <b>
                                  {sk.code} · {sk.name}
                                </b>
                                {active ? <em>使用中</em> : null}
                              </div>
                              <span>{sk.desc}</span>
                            </div>
                          </HoloFoilCard>
                        );
                      })}
                    </div>
                  </section>
                </>
              ) : null}

              {tab === 'agent' ? (
                (() => {
                  const autoTarget = resolveActiveProvider(
                    {
                      mode: 'auto',
                      baseUrl: form.baseUrl,
                      apiKey: form.apiKey,
                      hasApiKey: form.hasApiKey,
                      clearApiKey: form.clearApiKey,
                    },
                    agents,
                  );
                  const formActive = resolveActiveProvider(form, agents);
                  const httpPool = probedModels ?? (settings?.mode === form.mode ? models : []);
                  const controls = resolveProviderModelControls(formActive, agents, httpPool, form.model);
                  const activePreset = matchCloudPresetByUrl(form.baseUrl);
                  const readyAgents = agents.filter((a) => a.found);
                  const offlineAgents = agents.filter((a) => !a.found);

                  const pickMode = (mode: AiMode) => {
                    setProbe(null);
                    setProbedModels(null);
                    const magEp = agents.find((a) => a.id === 'magpie')?.endpoint || MAGPIE_URL;
                    const ccsEp = agents.find((a) => a.id === 'ccswitch')?.endpoint || CCSWITCH_URL;
                    const cur = formRef.current;
                    const changed = mode !== cur.mode;
                    const next: Settings = {
                      ...cur,
                      mode,
                      baseUrl:
                        mode === 'magpie'
                          ? magEp
                          : mode === 'ccswitch'
                            ? ccsEp
                            : mode === 'ollama'
                              ? OLLAMA_URL
                              : mode === 'lmstudio'
                                ? LMSTUDIO_URL
                                : cur.baseUrl,
                      model: changed ? '' : cur.model,
                      reasoningEffort: changed ? '' : cur.reasoningEffort,
                    };
                    persistNow(next);
                  };

                  const pickModel = (id: string) => {
                    const nextCtrl = resolveProviderModelControls(formActive, agents, httpPool, id);
                    const cleanId = id ? nextCtrl.canonicalModelId || id : '';
                    const nextEff = sanitizeEffortForLevels(formRef.current.reasoningEffort, nextCtrl.effortLevels);
                    persistNow({
                      ...formRef.current,
                      model: cleanId,
                      reasoningEffort: nextEff,
                    });
                  };

                  const pickEffort = (eff: string) => {
                    persistNow({ ...formRef.current, reasoningEffort: eff });
                  };

                  const pickPreset = (preset: CloudPreset) => {
                    const cur = formRef.current;
                    let hostChanged = cur.mode !== 'custom' || !cur.baseUrl.trim();
                    if (!hostChanged) {
                      try {
                        hostChanged =
                          new URL(cur.baseUrl.trim()).origin.toLowerCase() !==
                          new URL(preset.baseUrl).origin.toLowerCase();
                      } catch {
                        hostChanged = true;
                      }
                    }
                    setProbe(null);
                    setProbedModels(null);
                    persistNow({
                      ...cur,
                      mode: 'custom',
                      baseUrl: preset.baseUrl,
                      model: preset.defaultModel || (hostChanged ? '' : cur.model),
                      reasoningEffort: hostChanged ? '' : cur.reasoningEffort,
                      apiKey: hostChanged ? '' : cur.apiKey,
                      clearApiKey: hostChanged && cur.hasApiKey ? true : cur.clearApiKey,
                    });
                    toast_(`已切换至「${preset.name}」，贴入 API Key 后自动生效`);
                  };

                  const showModelRow =
                    formActive.connected &&
                    formActive.id !== 'offline' &&
                    formActive.id !== 'none' &&
                    (controls.models.length > 0 ||
                      (controls.presets?.length ?? 0) > 0 ||
                      formActive.id === 'custom' ||
                      formActive.id === 'opencode');

                  const currentAgentObj = agents.find((a) => a.id === formActive.id);

                  return (
                    <>
                      {/* 顶部激活概览卡：一眼看清当前接管的 AI 引擎 + 直接切换模型和推理强度 */}
                      <section className="ssec glass-sheet ai-hero-card">
                        <div className="ai-hero-top">
                          <div className="ai-hero-status">
                            <span className={`ai-status-dot ${formActive.connected ? 'on' : ''}`} />
                            <div>
                              <div className="ai-hero-title">
                                <b>
                                  {form.mode === 'offline'
                                    ? 'AI 助手已关闭（纯离线）'
                                    : formActive.connected
                                      ? formActive.label
                                      : '暂未连接可用 AI'}
                                </b>
                                {form.mode === 'auto' && formActive.connected ? (
                                  <span className="ai-hero-pill">自动接管</span>
                                ) : null}
                                {currentAgentObj && (currentAgentObj.catalog?.length ?? 0) > 0 ? (
                                  <span className="ai-hero-pill subtle">
                                    已同步 {currentAgentObj.catalog?.length} 个本机模型
                                  </span>
                                ) : null}
                              </div>
                              <p className="ai-hero-sub">
                                {form.mode === 'offline'
                                  ? '全部本地扫描、深度清理、软件卸载与内存加速 100% 照常可用'
                                  : formActive.connected
                                    ? '只读顾问模式 · 已自动读取本机配置与各模型真实推理强度档位'
                                    : '请在下方选择本机已就绪工具，或一键启用豆包 / DeepSeek / 硅基流动等云端模型'}
                              </p>
                            </div>
                          </div>
                          <LiquidButton
                            variant="glass"
                            size="sm"
                            disabled={refreshingAgents}
                            onClick={() => void handleRefreshAgents()}
                          >
                            <Icon name="refresh" />
                            {refreshingAgents ? '探测中…' : '刷新检测'}
                          </LiquidButton>
                        </div>

                        {showModelRow ? (
                          <div className="ai-hero-controls">
                            <div className="ai-ctrl-lbl">当前模型与推理强度</div>
                            <div className="modelrow wide">
                              <ModelPicker
                                value={controls.canonicalModelId}
                                models={controls.models}
                                defaultLabel={controls.effortModelLabel}
                                presets={controls.presets}
                                onChange={pickModel}
                              />
                              {controls.effortLevels.length > 0 ? (
                                <EffortControl
                                  levels={controls.effortLevels}
                                  value={
                                    sanitizeEffortForLevels(form.reasoningEffort, controls.effortLevels) ||
                                    sanitizeEffortForLevels(controls.impliedEffort, controls.effortLevels)
                                  }
                                  defaultLevel={controls.defaultEffort}
                                  modelLabel={controls.effortModelLabel}
                                  onChange={pickEffort}
                                />
                              ) : (
                                <span className="eff-na-tag" title="当前模型无多档推理强度配置">
                                  固定推理
                                </span>
                              )}
                            </div>
                          </div>
                        ) : null}
                      </section>

                      {/* 本机工具与网关：优先突出已就绪项，未就绪项折叠收纳，告别杂乱卡片墙 */}
                      <section className="ssec glass-sheet">
                        <div className="ssec-head">
                          <div>
                            <h4>本机 AI 工具与本地网关</h4>
                            <p className="desc">
                              点击即刻切换并自动保存；只读沙箱调用，绝不修改或删除你电脑中的任何文件。
                            </p>
                          </div>
                          <span className="ssec-meta">
                            已就绪 {readyAgents.length} / {agents.length}
                          </span>
                        </div>

                        <div className="agents">
                          <button
                            type="button"
                            className={`acard glow-card span2 ${autoTarget.connected ? 'found' : ''} ${form.mode === 'auto' ? 'selected' : ''}`}
                            onClick={() => pickMode('auto')}
                            onPointerMove={(e) => applyPointerGlow(e.currentTarget, e.clientX, e.clientY)}
                          >
                            <div className="t">
                              <i />
                              <span>自动选择（推荐）</span>
                              {form.mode === 'auto' ? <em>使用中</em> : null}
                            </div>
                            <div className="d">
                              {autoTarget.connected
                                ? `自动接管：${autoTarget.label} · 优先复用本机已登录 CLI，其次本地网关与已配云模型`
                                : '暂未检测到本机 CLI 或运行中的本地网关，可在下方点选国产大模型一键预设'}
                            </div>
                          </button>

                          {readyAgents.map((a) => {
                            const selected = form.mode === a.id;
                            return (
                              <button
                                key={a.id}
                                type="button"
                                className={`acard glow-card found ${selected ? 'selected' : ''}`}
                                onClick={() => pickMode(a.id as AiMode)}
                                onPointerMove={(e) => applyPointerGlow(e.currentTarget, e.clientX, e.clientY)}
                              >
                                <div className="t">
                                  <i />
                                  <span>{a.name}</span>
                                  {selected ? <em>使用中</em> : null}
                                </div>
                                <div className="d">{a.detail}</div>
                              </button>
                            );
                          })}

                          <button
                            type="button"
                            className={`acard glow-card ${form.mode === 'offline' ? 'selected' : ''}`}
                            onClick={() => pickMode('offline')}
                            onPointerMove={(e) => applyPointerGlow(e.currentTarget, e.clientX, e.clientY)}
                          >
                            <div className="t">
                              <i />
                              <span>关闭 AI 助手（纯离线）</span>
                              {form.mode === 'offline' ? <em>使用中</em> : null}
                            </div>
                            <div className="d">不连接任何 AI，扫描、深度清理、软件卸载与内存加速 100% 照常可用</div>
                          </button>
                        </div>

                        {offlineAgents.length > 0 ? (
                          <div className="unavail-fold">
                            <button
                              type="button"
                              className="unavail-toggle"
                              onClick={() => setShowUnavailable((v) => !v)}
                            >
                              <span>
                                未检测到或未启动的本机工具与网关（{offlineAgents.length}）
                              </span>
                              <Icon name="chev" className={showUnavailable ? 'rot-up' : ''} />
                            </button>
                            {showUnavailable ? (
                              <div className="agents unavail-grid">
                                {offlineAgents.map((a) => {
                                  const selected = form.mode === a.id;
                                  return (
                                    <button
                                      key={a.id}
                                      type="button"
                                      className={`acard muted ${selected ? 'selected' : ''}`}
                                      onClick={() => pickMode(a.id as AiMode)}
                                    >
                                      <div className="t">
                                        <i />
                                        <span>{a.name}</span>
                                        {selected ? <em>已选</em> : null}
                                      </div>
                                      <div className="d">{a.detail}</div>
                                    </button>
                                  );
                                })}
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                      </section>

                      {/* 本地网关连接参数（Magpie / CC Switch / Ollama / LM Studio 均支持自定义端口与连通性测试） */}
                      {form.mode === 'magpie' ||
                      form.mode === 'ccswitch' ||
                      form.mode === 'ollama' ||
                      form.mode === 'lmstudio' ? (
                        <section className="ssec glass-sheet">
                          <div className="ssec-head">
                            <div>
                              <h4>
                                {form.mode === 'magpie'
                                  ? 'Magpie 本地网关 · 连接设置'
                                  : form.mode === 'ccswitch'
                                    ? 'CC Switch 本地代理 · 连接设置'
                                    : form.mode === 'ollama'
                                      ? 'Ollama 本地模型 · 连接设置'
                                      : 'LM Studio 本地模型 · 连接设置'}
                              </h4>
                              <p className="desc">
                                {form.mode === 'magpie'
                                  ? '已自动读取本机 Magpie 监听端口；留空令牌默认使用 magpie。'
                                  : form.mode === 'ccswitch'
                                    ? '已自动读取 CC Switch 本地代理端口；留空令牌默认由代理自动接管。'
                                    : form.mode === 'ollama'
                                      ? '默认连接 http://127.0.0.1:11434/v1；如修改过端口可在此自定义并测试。'
                                      : '默认连接 http://127.0.0.1:1234/v1；请先在 LM Studio 中开启 Local Server。'}
                              </p>
                            </div>
                          </div>
                          <div className="field-grid2">
                            <div className="field">
                              <label>本机网关地址（Base URL）</label>
                              <input
                                className="finp"
                                value={form.baseUrl}
                                onChange={(e) =>
                                  scheduleTextPersist({ ...formRef.current, baseUrl: e.target.value })
                                }
                                onBlur={flushPendingText}
                                placeholder={
                                  form.mode === 'magpie'
                                    ? MAGPIE_URL
                                    : form.mode === 'ccswitch'
                                      ? CCSWITCH_URL
                                      : form.mode === 'ollama'
                                        ? OLLAMA_URL
                                        : LMSTUDIO_URL
                                }
                              />
                            </div>
                            {form.mode === 'magpie' || form.mode === 'ccswitch' ? (
                              <div className="field">
                                <label title="使用 Windows 当前系统账户加密保存，不以明文落盘">
                                  访问令牌（可选 · 本机账户加密保存）
                                </label>
                                <div className="api-key-row">
                                  <input
                                    className="finp"
                                    type="password"
                                    value={form.apiKey}
                                    onChange={(e) =>
                                      scheduleTextPersist({
                                        ...formRef.current,
                                        apiKey: e.target.value,
                                        clearApiKey: false,
                                      })
                                    }
                                    onBlur={flushPendingText}
                                    placeholder={
                                      form.hasApiKey && !form.clearApiKey
                                        ? `已加密保存（${form.apiKeyHint || '受账户保护'}）`
                                        : form.mode === 'magpie'
                                          ? '留空默认用 magpie'
                                          : '留空默认用 PROXY_MANAGED'
                                    }
                                  />
                                  {form.hasApiKey && !form.clearApiKey ? (
                                    <LiquidButton
                                      variant="glass"
                                      size="sm"
                                      onClick={() => {
                                        persistNow({ ...formRef.current, apiKey: '', clearApiKey: true });
                                        toast_('已清除访问令牌');
                                      }}
                                    >
                                      清除
                                    </LiquidButton>
                                  ) : null}
                                </div>
                              </div>
                            ) : null}
                          </div>
                          <div className="probe">
                            <LiquidButton variant="glass" size="sm" onClick={test} disabled={testing}>
                              <Icon name="plug" />
                              {testing ? '测试中…' : '测试连接并刷新模型'}
                            </LiquidButton>
                            {probe ? (
                              <span className={probe.ok ? 'ok' : 'bad'}>{probe.text}</span>
                            ) : (
                              <span>可即时拉取该本地服务全部可用模型</span>
                            )}
                          </div>
                        </section>
                      ) : null}

                      {/* 国产与主流云端模型预设 */}
                      <section className="ssec glass-sheet">
                        <div className="ssec-head">
                          <div>
                            <h4>国产与主流云端模型</h4>
                            <p className="desc">
                              一键填入兼容 OpenAI 格式的官方接口与推荐模型，贴入 API Key 自动加密保存。
                            </p>
                          </div>
                        </div>
                        <div className="preset-grid compact">
                          {CLOUD_PRESETS.map((p) => {
                            const selected = form.mode === 'custom' && activePreset?.id === p.id;
                            return (
                              <button
                                key={p.id}
                                type="button"
                                className={`preset-card glow-card ${selected ? 'selected' : ''}`}
                                onClick={() => pickPreset(p)}
                                onPointerMove={(e) => applyPointerGlow(e.currentTarget, e.clientX, e.clientY)}
                              >
                                <div className="preset-top">
                                  <b>{p.name}</b>
                                  {p.badge ? <em>{p.badge}</em> : null}
                                </div>
                                <span>{p.desc}</span>
                              </button>
                            );
                          })}
                        </div>

                        {form.mode === 'custom' ? (
                          <div className="cloud-cfg-box">
                            <div className="preset-cfg-head">
                              <div>
                                <b>{activePreset ? `${activePreset.name} · 接口配置` : '自定义 OpenAI 兼容接口'}</b>
                                <p className="desc" style={{ marginBottom: 0 }}>
                                  {activePreset
                                    ? activePreset.modelHint
                                    : '远程地址需使用 HTTPS，本机代理支持 http://127.0.0.1。'}
                                </p>
                              </div>
                              {activePreset?.keyUrl ? (
                                <LiquidButton
                                  variant="glass"
                                  size="sm"
                                  onClick={() =>
                                    api
                                      .openExternalUrl(activePreset.keyUrl)
                                      .catch((e) => toast_(String(e)))
                                  }
                                >
                                  <Icon name="external" />
                                  获取 API Key
                                </LiquidButton>
                              ) : null}
                            </div>

                            <div className="field-grid2">
                              <div className="field">
                                <label>接口地址（Base URL）</label>
                                <input
                                  className="finp"
                                  value={form.baseUrl}
                                  onChange={(e) => {
                                    scheduleTextPersist({
                                      ...formRef.current,
                                      baseUrl: e.target.value,
                                    });
                                  }}
                                  onBlur={() => {
                                    // 仅在失去焦点确认完成编辑后核对域名变化，防止打字改错别字瞬间误清空已存 API Key
                                    let hostChanged = false;
                                    try {
                                      const savedUrl = (settings?.baseUrl ?? '').trim();
                                      const curUrl = formRef.current.baseUrl.trim();
                                      if (savedUrl && curUrl) {
                                        hostChanged =
                                          new URL(savedUrl).origin.toLowerCase() !==
                                          new URL(curUrl).origin.toLowerCase();
                                      }
                                    } catch {
                                      /* 地址未完整 */
                                    }
                                    if (hostChanged && (formRef.current.apiKey || formRef.current.hasApiKey)) {
                                      setProbe(null);
                                      setProbedModels(null);
                                      void persistNow(
                                        {
                                          ...formRef.current,
                                          apiKey: '',
                                          clearApiKey: true,
                                        },
                                        { scope: 'ai' },
                                      );
                                      toast_('接口域名已变更，已自动清空旧 API Key 以防误发');
                                    } else {
                                      void flushPendingText();
                                    }
                                  }}
                                  placeholder="https://api.deepseek.com/v1"
                                />
                              </div>
                              <div className="field">
                                <label title="使用 Windows 当前系统账户加密保存，绝不以明文存储">
                                  API Key（本机账户加密保存）
                                </label>
                                <div className="api-key-row">
                                  <input
                                    className="finp"
                                    type="password"
                                    value={form.apiKey}
                                    onChange={(e) =>
                                      scheduleTextPersist({
                                        ...formRef.current,
                                        apiKey: e.target.value,
                                        clearApiKey: false,
                                      })
                                    }
                                    onBlur={flushPendingText}
                                    placeholder={
                                      form.hasApiKey && !form.clearApiKey
                                        ? `已加密保存（${form.apiKeyHint || '受账户保护'}）`
                                        : '粘贴 API Key，输入后自动保存'
                                    }
                                  />
                                  {form.hasApiKey && !form.clearApiKey ? (
                                    <LiquidButton
                                      variant="glass"
                                      size="sm"
                                      onClick={() => {
                                        persistNow({ ...formRef.current, apiKey: '', clearApiKey: true });
                                        toast_('已清除 API Key');
                                      }}
                                    >
                                      清除
                                    </LiquidButton>
                                  ) : null}
                                </div>
                              </div>
                            </div>

                            <div className="probe">
                              <LiquidButton variant="glass" size="sm" onClick={test} disabled={testing}>
                                <Icon name="plug" />
                                {testing ? '测试中…' : '测试连接并拉取模型'}
                              </LiquidButton>
                              {probe ? (
                                <span className={probe.ok ? 'ok' : 'bad'}>{probe.text}</span>
                              ) : (
                                <span>
                                  {activePreset?.id === 'doubao'
                                    ? '豆包火山方舟可在上方模型框直接输入接入点 ID（ep-...）'
                                    : '填入 API Key 后点击即可校验连接并拉取模型列表'}
                                </span>
                              )}
                            </div>
                          </div>
                        ) : null}
                      </section>
                    </>
                  );
                })()
              ) : null}

              {tab === 'scan' ? (
                <>
                  <section className="ssec glass-sheet setting-group">
                    <div className="sg-row">
                      <div className="sg-copy">
                        <b>默认删除方式</b>
                        <span>彻底删除会立即释放空间且不可还原；移入回收站可在清空前随时找回</span>
                      </div>
                      <div style={{ width: 210, flexShrink: 0 }}>
                        <LiquidSegmented
                          height={32}
                          fullWidth
                          value={form.deleteMode}
                          onChange={(m) => updateAndSave('deleteMode', m)}
                          options={[
                            { value: 'permanent', label: '彻底删除' },
                            { value: 'recycle', label: '移入回收站' },
                          ]}
                        />
                      </div>
                    </div>
                    <div className="sg-row">
                      <div className="sg-copy">
                        <b>顺便找出超过 500 MB 的大文件</b>
                        <span>快速发现遗忘的大安装包、压缩包与视频（仅展示，绝不自动勾选）</span>
                      </div>
                      <LiquidSwitch
                        checked={form.scanBigFiles}
                        onChange={(v) => updateAndSave('scanBigFiles', v)}
                        label="扫描大文件"
                      />
                    </div>
                  </section>

                  <section className="ssec glass-sheet">
                    <div className="ssec-head">
                      <div>
                        <h4>路径白名单</h4>
                        <p className="desc">命中白名单的目录与文件永不被扫描或删除（支持 %APPDATA% 等环境变量）。</p>
                      </div>
                      <span className="ssec-meta">{form.whitelist.length} 条</span>
                    </div>
                    <div className="inline-row">
                      <input
                        className="finp sm"
                        value={wlInput}
                        onChange={(e) => setWlInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') addWhitelist();
                        }}
                        placeholder="输入完整目录路径，例如 D:\重要资料，回车添加"
                      />
                      <LiquidButton variant="glass" size="sm" onClick={addWhitelist}>
                        添加
                      </LiquidButton>
                    </div>
                    <div className="wl-list">
                      {form.whitelist.length === 0 ? (
                        <span className="muted-txt">暂无白名单路径</span>
                      ) : (
                        form.whitelist.map((w) => (
                          <div className="wlitem" key={w}>
                            <code>{w}</code>
                            <button
                              type="button"
                              className="mini-btn"
                              onClick={() =>
                                updateAndSave(
                                  'whitelist',
                                  form.whitelist.filter((x) => x !== w),
                                )
                              }
                            >
                              移除
                            </button>
                          </div>
                        ))
                      )}
                    </div>
                  </section>
                </>
              ) : null}

              {tab === 'rules' ? (
                <>
                  <section className="ssec glass-sheet">
                    <div className="ssec-head">
                      <div>
                        <h4>添加自定义清理目录</h4>
                        <p className="desc">
                          补充常用软件的缓存路径；为防误删，需至少 4 级绝对路径且不允许指向盘符根目录或个人库根目录，默认不自动勾选。
                        </p>
                      </div>
                    </div>
                    <div className="rule-grid">
                      <div className="rule-field">
                        <label>规则名称</label>
                        <input
                          className="finp sm"
                          value={rName}
                          onChange={(e) => setRName(e.target.value)}
                          placeholder="例如 某播放器缓存"
                        />
                      </div>
                      <div className="rule-field">
                        <label>所属分类</label>
                        <select
                          className="finp sm"
                          value={rCat}
                          onChange={(e) => setRCat(e.target.value as 'sys' | 'app')}
                        >
                          <option value="app">软件缓存</option>
                          <option value="sys">系统垃圾</option>
                        </select>
                      </div>
                      <div className="rule-field">
                        <label>提醒等级</label>
                        <select
                          className="finp sm"
                          value={rRisk === 'suggest' ? 'suggest' : 'caution'}
                          onChange={(e) => setRRisk(e.target.value as 'suggest' | 'caution')}
                        >
                          <option value="caution">谨慎清理</option>
                          <option value="suggest">建议清理</option>
                        </select>
                      </div>
                    </div>
                    <div className="field" style={{ marginTop: 10 }}>
                      <label>文件夹路径（多条用分号或换行隔开）</label>
                      <input
                        className="finp sm"
                        value={rPattern}
                        onChange={(e) => setRPattern(e.target.value)}
                        placeholder="例如 D:\Tools\MyApp\Cache（至少 4 级路径）"
                      />
                    </div>
                    <div className="rule-grid" style={{ marginTop: 10 }}>
                      <div className="rule-field">
                        <label>仅清理几天前（0 表示不限）</label>
                        <input
                          className="finp sm"
                          type="number"
                          min={0}
                          value={rDays}
                          onChange={(e) => setRDays(e.target.value)}
                          placeholder="0"
                        />
                      </div>
                      <div className="rule-field">
                        <label>文件名包含（可选）</label>
                        <input
                          className="finp sm"
                          value={rContains}
                          onChange={(e) => setRContains(e.target.value)}
                          placeholder="例如 .log 或 .tmp"
                        />
                      </div>
                      <div className="rule-field">
                        <label>备注说明（可选）</label>
                        <input
                          className="finp sm"
                          value={rWhy}
                          onChange={(e) => setRWhy(e.target.value)}
                          placeholder="例如 播放留下的临时缓冲"
                        />
                      </div>
                    </div>
                    <div style={{ marginTop: 14 }}>
                      <LiquidButton variant="primary" size="sm" onClick={addCustomRule}>
                        <Icon name="plus" />
                        添加并立即保存
                      </LiquidButton>
                    </div>
                  </section>

                  <section className="ssec glass-sheet">
                    <div className="ssec-head">
                      <h4>已添加规则</h4>
                      <span className="ssec-meta">{form.customRules.length} 条</span>
                    </div>
                    {form.customRules.length === 0 ? (
                      <span className="muted-txt">暂未添加自定义规则，当前使用内置安全清理规则。</span>
                    ) : (
                      <div className="wl-list">
                        {form.customRules.map((r) => (
                          <div className="wlitem" key={r.id}>
                            <div className="rule-meta">
                              <b>{r.name}</b>
                              <code>{r.patterns.join(' ; ')}</code>
                            </div>
                            <div className="row-btns">
                              <LiquidSwitch
                                checked={r.enabled}
                                onChange={(v) =>
                                  updateAndSave(
                                    'customRules',
                                    form.customRules.map((x) =>
                                      x.id === r.id ? { ...x, enabled: v } : x,
                                    ),
                                  )
                                }
                                label={r.name}
                              />
                              <button
                                type="button"
                                className="mini-btn"
                                onClick={() =>
                                  updateAndSave(
                                    'customRules',
                                    form.customRules.filter((x) => x.id !== r.id),
                                  )
                                }
                              >
                                删除
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </section>
                </>
              ) : null}

              {tab === 'privacy' ? (
                <>
                  <section className="ssec glass-sheet setting-group">
                    <div className="sg-row">
                      <div className="sg-copy">
                        <b>隐藏电脑用户名</b>
                        <span>向 AI 助手提问时，自动将路径里的 Windows 用户名替换为「用户」</span>
                      </div>
                      <LiquidSwitch
                        checked={form.redactPaths}
                        onChange={(v) => updateAndSave('redactPaths', v)}
                        label="隐藏电脑用户名"
                      />
                    </div>
                  </section>

                  <section className="ssec glass-sheet">
                    <div className="ssec-head">
                      <div>
                        <h4>底层安全红线</h4>
                        <p className="desc">由 Rust 后端强制校验，无法被界面或 AI 绕过。</p>
                      </div>
                    </div>
                    <div className="safety-grid">
                      <div className="safety-card">
                        <span className="safety-ico">
                          <Icon name="shield" />
                        </span>
                        <b>铁律零崩溃底线</b>
                        <p>
                          默认以普通用户运行，硬封死 <code>C:\Windows</code>、内置系统组件与系统凭据目录，绝不导致蓝屏。
                        </p>
                      </div>
                      <div className="safety-card">
                        <span className="safety-ico">
                          <Icon name="alert" />
                        </span>
                        <b>非系统数据选择权归你（红叹号警示）</b>
                        <p>
                          微信 / QQ 文字聊天库、AI 项目记忆、本地大模型权重与游戏大包默认绝不勾选，并标红感叹号明示后果，经你二次确认后才清理。
                        </p>
                      </div>
                      <div className="safety-card">
                        <span className="safety-ico">
                          <Icon name="check" />
                        </span>
                        <b>逐文件身份冻结校验</b>
                        <p>
                          删除前核验每个普通文件唯一身份，自动跳过快捷链接、OneDrive 同步盘与正在被占用的文件。
                        </p>
                      </div>
                      <div className="safety-card">
                        <span className="safety-ico">
                          <Icon name="spark" />
                        </span>
                        <b>AI 只读顾问原则</b>
                        <p>
                          AI 没有任何写盘或删除权限，所有建议条目默认不勾选，最终清理决定权完全归你。
                        </p>
                      </div>
                    </div>
                  </section>
                </>
              ) : null}

              {tab === 'history' ? (
                <section className="ssec glass-sheet">
                  <div className="hist-head">
                    <div>
                      <h4>清理历史（按批次聚合）</h4>
                      <p className="desc">
                        <code>{jPath || '读取中…'}</code>
                      </p>
                    </div>
                    <div className="row-btns">
                      <LiquidButton
                        variant="glass"
                        size="sm"
                        onClick={() => api.openRecycleBin().catch(() => {})}
                      >
                        打开回收站
                      </LiquidButton>
                      <LiquidButton
                        variant="danger"
                        size="sm"
                        disabled={journal.length === 0}
                        onClick={() => {
                          if (!confirmClearLog) {
                            setConfirmClearLog(true);
                            window.clearTimeout(clearLogTimerRef.current);
                            clearLogTimerRef.current = window.setTimeout(
                              () => setConfirmClearLog(false),
                              3500,
                            );
                            return;
                          }
                          window.clearTimeout(clearLogTimerRef.current);
                          setConfirmClearLog(false);
                          void clearJournal();
                        }}
                      >
                        {confirmClearLog ? '再次点击确认清空' : '清空日志'}
                      </LiquidButton>
                    </div>
                  </div>
                  {cleanStats && cleanStats.totalBytes > 0 ? (
                    <div className="stats-banner">
                      <div className="stats-cell">
                        <span>累计已释放空间</span>
                        <b>{fmtBytes(cleanStats.totalBytes)}</b>
                      </div>
                      <div className="stats-cell">
                        <span>累计处理文件</span>
                        <b>{cleanStats.totalFiles.toLocaleString()} 个</b>
                      </div>
                      <div className="stats-cell">
                        <span>累计清理批次</span>
                        <b>{cleanStats.totalBatches.toLocaleString()} 次</b>
                      </div>
                      {cleanStats.recycleBytes > 0 && cleanStats.permanentBytes > 0 ? (
                        <div className="stats-cell subtle">
                          <span>方式分布</span>
                          <b>
                            彻底 {fmtBytes(cleanStats.permanentBytes)} · 回收站{' '}
                            {fmtBytes(cleanStats.recycleBytes)}
                          </b>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                  {batches.length === 0 ? (
                    <span className="muted-txt">暂无清理记录。</span>
                  ) : (
                    <div className="batch-list">
                      {batches.map((b) => {
                        const expanded = !!openBatch[b.batchId];
                        return (
                          <div className="batch-card" key={b.batchId}>
                            <button
                              type="button"
                              className="batch-head"
                              onClick={() =>
                                setOpenBatch((p) => ({ ...p, [b.batchId]: !expanded }))
                              }
                            >
                              <div>
                                <b>{new Date(b.time * 1000).toLocaleString('zh-CN')}</b>
                                <span>
                                  批次 #{b.batchId} · {b.entries.length} 条目 · {b.totalFiles} 文件
                                  {b.totalFailed > 0 ? ` · 失败 ${b.totalFailed}` : ''}
                                </span>
                              </div>
                              <div className="row-btns">
                                <span
                                  className={`tag ${
                                    b.deleteMode === 'recycle'
                                      ? 'safe'
                                      : b.deleteMode === 'mixed'
                                        ? 'suggest'
                                        : 'caution'
                                  }`}
                                >
                                  {b.deleteMode === 'recycle'
                                    ? '回收站'
                                    : b.deleteMode === 'mixed'
                                      ? '混合模式'
                                      : '彻底删除'}
                                </span>
                                <b>{fmtBytes(b.totalBytes)}</b>
                              </div>
                            </button>
                            {expanded ? (
                              <div className="batch-body">
                                {b.deleteMode === 'recycle' || b.deleteMode === 'mixed' ? (
                                  <div className="batch-restore-bar">
                                    <span>该批次包含移入回收站的文件，清空回收站前均可直接还原</span>
                                    <LiquidButton
                                      variant="glass"
                                      size="sm"
                                      onClick={() =>
                                        api
                                          .openRecycleBin()
                                          .catch((err) => toast_(`打开回收站失败：${String(err)}`))
                                      }
                                    >
                                      <Icon name="undo" />
                                      打开回收站还原
                                    </LiquidButton>
                                  </div>
                                ) : null}
                                {b.entries.map((e, idx) => (
                                  <div className="jitem" key={idx}>
                                    <div className="jt">
                                      <b>{e.itemName}</b>
                                      <span>
                                        {b.deleteMode === 'mixed'
                                          ? `${e.deleteMode === 'recycle' ? '回收站' : '彻底删除'} · `
                                          : ''}
                                        {e.files} 文件 · {fmtBytes(e.bytes)}
                                        {e.skipped ? ` · 跳过 ${e.skipped}` : ''}
                                        {e.failed ? ` · 异常 ${e.failed}` : ''}
                                      </span>
                                    </div>
                                    {e.sample.slice(0, 3).map((s) => (
                                      <code key={s}>{s}</code>
                                    ))}
                                    {e.failedSample && e.failedSample.length > 0 ? (
                                      <div className="jitem-fail">
                                        <span>失败明细：</span>
                                        {e.failedSample.slice(0, 3).map((fs, fi) => (
                                          <code key={fi}>{fs}</code>
                                        ))}
                                      </div>
                                    ) : null}
                                  </div>
                                ))}
                              </div>
                            ) : null}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              ) : null}

              {tab === 'general' ? (
                <>
                  <section className="ssec glass-sheet setting-group">
                    <div className="sg-row">
                      <div className="sg-copy">
                        <b>关闭主窗口时隐藏到系统托盘</b>
                        <span>保持「内存加速」常驻任务栏托盘，左键托盘秒弹悬浮窗，右键可彻底退出</span>
                      </div>
                      <LiquidSwitch
                        label="关闭主窗口时隐藏到系统托盘"
                        checked={form.minimizeToTray ?? true}
                        onChange={(v) => updateAndSave('minimizeToTray', v)}
                      />
                    </div>
                    <div className="sg-row">
                      <div className="sg-copy">
                        <b>开机自动启动（后台静默驻留托盘）</b>
                        <span>无需管理员权限，开机后在右下角静默待命，不弹窗、随时一点就清内存</span>
                      </div>
                      <LiquidSwitch
                        label="开机自动启动（后台静默驻留托盘）"
                        checked={autostart}
                        disabled={autostartBusy}
                        onChange={(v) => void toggleAutostart(v)}
                      />
                    </div>
                  </section>

                  <section className="ssec glass-sheet setting-group">
                    <div className="sg-row">
                      <div className="sg-copy">
                        <b>当前运行权限</b>
                        <span>
                          {isElevated
                            ? '当前处于管理员模式，修改系统级启动项、虚拟内存与深度内存回收无需重复授权（文件清理仍硬封死 C:\\Windows）'
                            : '默认以普通用户运行（零 UAC 弹窗）；仅在修改系统启动项、虚拟内存或深度回收内存时按需提权，文件删除永不提权'}
                        </span>
                      </div>
                      {isElevated ? (
                        <span className="tag safe">管理员模式</span>
                      ) : (
                        <LiquidButton variant="glass" size="sm" onClick={() => void relaunchAdmin()}>
                          切换管理员模式
                        </LiquidButton>
                      )}
                    </div>
                    <div className="sg-row">
                      <div className="sg-copy">
                        <b>配置文件路径</b>
                        <code>{cfgPath || '读取中…'}</code>
                      </div>
                    </div>
                    <div className="sg-row">
                      <div className="sg-copy">
                        <b>运行日志目录</b>
                        <code>{lDir || '读取中…'}</code>
                      </div>
                      <LiquidButton
                        variant="glass"
                        size="sm"
                        onClick={() => api.openLogDir().catch((e) => toast_(String(e)))}
                      >
                        打开目录
                      </LiquidButton>
                    </div>
                  </section>
                </>
              ) : null}

              {tab === 'about' ? (
                <>
                  <section className="ssec glass-sheet upd-hero">
                    <div className="upd-top">
                      <div className="upd-brand">
                        <span className="upd-logo" aria-hidden="true">
                          <BrandMark size={26} />
                        </span>
                        <div>
                          <div className="upd-title-row">
                            <h4>Cleara</h4>
                            <span className="ssec-meta">v{appVersion}</span>
                            <span className="tag safe">开源免费 · MIT</span>
                          </div>
                          <p className="desc">
                            不删系统盘、零广告的 Windows 全盘清理、深度诊断与托盘加速工具
                          </p>
                        </div>
                      </div>
                      <LiquidButton
                        variant="primary"
                        size="sm"
                        sheen={!checkingUpdate && !applyingUpdate}
                        disabled={checkingUpdate || applyingUpdate}
                        onClick={() => void handleCheckUpdate()}
                      >
                        {checkingUpdate ? '正在检查…' : '检查更新'}
                      </LiquidButton>
                    </div>

                    <div className="upd-channel-note">
                      <Icon name="shield" />
                      <span>
                        双源并发更新：同时探测 GitHub Releases 与 Cloudflare / CNB 国内镜像，自动选用最新版本并强制 64 位 SHA-256 校验。
                      </span>
                    </div>

                    <div className="upd-auto-row">
                      <div className="sg-copy">
                        <b>每 24 小时自动检查更新</b>
                        <span>
                          后台静默检测新版本（上次检查：{formatLastChecked(lastUpdateCheckAt)}），仅在发现新版时在顶部轻提示，绝不自动下载或弹窗打扰
                        </span>
                      </div>
                      <LiquidSwitch
                        label="每 24 小时自动检查更新"
                        checked={form.autoCheckUpdates ?? true}
                        onChange={(v) => updateAndSave('autoCheckUpdates', v)}
                      />
                    </div>

                    {updateInfo ? (
                      <div className={`upd-result ${updateInfo.hasUpdate ? 'has-new' : 'up-to-date'}`}>
                        <div className="upd-result-head">
                          <div>
                            <b>
                              {updateInfo.hasUpdate
                                ? `发现新版本 ${updateInfo.tag}`
                                : `当前已是最新版本 (v${updateInfo.currentVersion})`}
                            </b>
                            <span className="upd-src-tag">{updateInfo.sourceLabel}</span>
                          </div>
                          {updateInfo.hasUpdate && updateInfo.sizeBytes > 0 ? (
                            <span className="ssec-meta">
                              {fmtBytes(updateInfo.sizeBytes)} ·{' '}
                              {updateInfo.installKind === 'setup' ? '安装版' : '便携版'}
                            </span>
                          ) : null}
                        </div>

                        {updateInfo.hasUpdate && updateInfo.notes ? (
                          <pre className="upd-notes">{updateInfo.notes}</pre>
                        ) : null}

                        {updateProg ? (
                          <div className="upd-prog">
                            <div className="upd-prog-row">
                              <span>
                                {updateProg.phase === 'verifying'
                                  ? '正在校验 SHA-256 完整性…'
                                  : updateProg.phase === 'ready'
                                    ? '校验通过，准备完成升级'
                                    : `正在下载更新包… ${updateProg.percent}%`}
                              </span>
                              {updateProg.totalBytes > 0 ? (
                                <span>
                                  {fmtBytes(updateProg.downloadedBytes)} / {fmtBytes(updateProg.totalBytes)}
                                </span>
                              ) : null}
                            </div>
                            <div className="meter">
                              <i style={{ width: `${Math.min(100, Math.max(4, updateProg.percent))}%` }} />
                            </div>
                          </div>
                        ) : null}

                        {updateInfo.hasUpdate ? (
                          <div className="upd-acts">
                            <LiquidButton
                              variant="primary"
                              size="sm"
                              disabled={applyingUpdate || !updateInfo.downloadUrl}
                              onClick={() => void handleApplyUpdate()}
                            >
                              {applyingUpdate
                                ? '正在下载并校验…'
                                : updateProg?.phase === 'ready'
                                  ? '已下载校验完成（点击重试）'
                                  : '立即下载并升级'}
                            </LiquidButton>
                            <LiquidButton
                              variant="glass"
                              size="sm"
                              onClick={() =>
                                api
                                  .openExternalUrl(updateInfo.releasePage || 'https://github.com/privatevoidyou/Cleara/releases')
                                  .catch((e) => toast_(String(e)))
                              }
                            >
                              浏览器打开下载页
                            </LiquidButton>
                          </div>
                        ) : null}
                      </div>
                    ) : null}

                    {updateErr ? (
                      <div className="upd-err">
                        <span>{updateErr}</span>
                        <button
                          type="button"
                          className="inline-link"
                          onClick={() =>
                            api
                              .openExternalUrl('https://cleara-app.pages.dev')
                              .catch((e) => toast_(String(e)))
                          }
                        >
                          在浏览器打开官方下载站 →
                        </button>
                      </div>
                    ) : null}

                    <div className="upd-mirror-wrap">
                      <button
                        type="button"
                        className={`upd-mirror-toggle ${showMirrorCfg ? 'open' : ''}`}
                        onClick={() => setShowMirrorCfg((v) => !v)}
                      >
                        <span>
                          Cloudflare 镜像源配置
                          {form.updateMirrorUrl?.trim() ? ' · 已自定义' : '（已内置官方国内镜像 · 可自定义）'}
                        </span>
                        <Icon name="chev" className="reg-chev" />
                      </button>
                      {showMirrorCfg ? (
                        <div className="upd-mirror-body">
                          <input
                            className="glass-inp"
                            value={form.updateMirrorUrl ?? ''}
                            placeholder="留空默认使用 https://cleara-app.pages.dev（也可填入你的自定义 HTTPS 域名）"
                            onChange={(e) =>
                              scheduleTextPersist({ ...formRef.current, updateMirrorUrl: e.target.value })
                            }
                            onBlur={flushPendingText}
                          />
                          <p className="desc">
                            默认已内置官方 Cloudflare 镜像（<code>https://cleara-app.pages.dev</code>）；当 GitHub 无法直连时会自动读取{' '}
                            <code>/releases/latest/latest.json</code> 拉取新版并原地升级。
                          </p>
                        </div>
                      ) : null}
                    </div>

                    <div className="upd-links">
                      <button
                        type="button"
                        className="inline-link"
                        onClick={() =>
                          api
                            .openExternalUrl('https://cleara-app.pages.dev')
                            .catch((e) => toast_(String(e)))
                        }
                      >
                        Cleara 官方网站 →
                      </button>
                      <button
                        type="button"
                        className="inline-link"
                        onClick={() =>
                          api
                            .openExternalUrl('https://github.com/privatevoidyou/Cleara')
                            .catch((e) => toast_(String(e)))
                        }
                      >
                        GitHub 开源仓库 →
                      </button>
                      <button
                        type="button"
                        className="inline-link"
                        onClick={() =>
                          api
                            .openExternalUrl('https://github.com/privatevoidyou/Cleara/releases')
                            .catch((e) => toast_(String(e)))
                        }
                      >
                        全部发行版本 →
                      </button>
                    </div>
                  </section>

                  <section className="ssec glass-sheet">
                    <div className="ssec-head">
                      <h4>本地固定磁盘</h4>
                      <span className="ssec-meta">{disks.length} 个分区</span>
                    </div>
                    <div className="disk-list">
                      {disks.map((d) => {
                        const pct = d.totalGb > 0 ? (d.usedGb / d.totalGb) * 100 : 0;
                        return (
                          <div className="disk-item" key={d.drive}>
                            <div className="disk-card-row">
                              <span>
                                <b>{d.drive}</b> <em className="muted-txt">{d.fs || '未知'}</em>
                              </span>
                              <span>
                                已用 {d.usedGb} GB / {d.totalGb} GB · 可用 {d.freeGb} GB
                              </span>
                            </div>
                            <div className="meter">
                              <i className={pct > 85 ? 'warn' : ''} style={{ width: `${pct.toFixed(1)}%` }} />
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                </>
              ) : null}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
