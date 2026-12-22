import { useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { api } from '../../api';
import {
  CLOUD_PRESETS,
  matchCloudPresetByUrl,
  resolveProviderModelControls,
  sanitizeEffortForLevels,
  type CloudPreset,
} from '../../lib/aiModels';
import { useI18n } from '../../lib/i18n';
import { locAgentDetail, locCloudPreset } from '../../lib/localizeData';
import { applyPointerGlow } from '../../lib/motion';
import {
  CCSWITCH_URL,
  LMSTUDIO_URL,
  MAGPIE_URL,
  OLLAMA_URL,
  resolveActiveProvider,
  useStore,
} from '../../state/store';
import type { AiMode, ModelInfo, Settings } from '../../types';
import { EffortControl } from '../EffortControl';
import { Icon } from '../Icons';
import { LiquidButton } from '../LiquidKit';
import { ModelPicker } from '../ModelPicker';
import type { SettingsFormBridge } from './shared';

export function AgentTab({
  form,
  formRef,
  persistNow,
  scheduleTextPersist,
  flushPendingText,
}: Pick<
  SettingsFormBridge,
  'form' | 'formRef' | 'persistNow' | 'scheduleTextPersist' | 'flushPendingText'
>) {
  const { t, isEn } = useI18n();
  const { settings, agents, models, refreshAgents, toast_ } = useStore(
    useShallow((s) => ({
      settings: s.settings,
      agents: s.agents,
      models: s.models,
      refreshAgents: s.refreshAgents,
      toast_: s.toast_,
    })),
  );

  const [probe, setProbe] = useState<{ ok: boolean; text: string } | null>(null);
  const [probedModels, setProbedModels] = useState<ModelInfo[] | null>(null);
  const [testing, setTesting] = useState(false);
  const [refreshingAgents, setRefreshingAgents] = useState(false);
  const [showUnavailable, setShowUnavailable] = useState(false);

  const handleRefreshAgents = async () => {
    if (refreshingAgents) return;
    setRefreshingAgents(true);
    try {
      await refreshAgents();
      toast_(t('已重新探测本机 AI 工具与模型档位', 'Refreshed local AI tools & models'));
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
              : t(
                  `连接成功 · 共 ${r.models.length} 个模型，其中 ${withTools} 个支持工具调用`,
                  `Connected · ${r.models.length} models (${withTools} with tool calls)`,
                ),
        });
      } else {
        setProbedModels([]);
        setProbe({
          ok: false,
          text: r.error || t(`连接失败（HTTP ${r.status}）`, `Connection failed (HTTP ${r.status})`),
        });
      }
    } catch (e) {
      setProbe({ ok: false, text: t(`测试失败：${String(e)}`, `Test failed: ${String(e)}`) });
    } finally {
      setTesting(false);
    }
  };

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
    void persistNow(next);
  };

  const pickModel = (id: string) => {
    const nextCtrl = resolveProviderModelControls(formActive, agents, httpPool, id);
    const cleanId = id ? nextCtrl.canonicalModelId || id : '';
    const nextEff = sanitizeEffortForLevels(formRef.current.reasoningEffort, nextCtrl.effortLevels);
    void persistNow({
      ...formRef.current,
      model: cleanId,
      reasoningEffort: nextEff,
    });
  };

  const pickEffort = (eff: string) => {
    void persistNow({ ...formRef.current, reasoningEffort: eff });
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
    void persistNow({
      ...cur,
      mode: 'custom',
      baseUrl: preset.baseUrl,
      model: preset.defaultModel || (hostChanged ? '' : cur.model),
      reasoningEffort: hostChanged ? '' : cur.reasoningEffort,
      apiKey: hostChanged ? '' : cur.apiKey,
      clearApiKey: hostChanged && cur.hasApiKey ? true : cur.clearApiKey,
    });
    toast_(
      t(
        `已切换至「${preset.name}」，贴入 API Key 后自动生效`,
        `Switched to ${locCloudPreset(preset, true).name} — paste your API key to activate`,
      ),
    );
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
  const activePresetLoc = activePreset ? locCloudPreset(activePreset, isEn) : null;

  return (
    <>
      <section className="ssec glass-sheet ai-hero-card">
        <div className="ai-hero-top">
          <div className="ai-hero-status">
            <span className={`ai-status-dot ${formActive.connected ? 'on' : ''}`} />
            <div>
              <div className="ai-hero-title">
                <b>
                  {form.mode === 'offline'
                    ? t('AI 助手已关闭（纯离线）', 'AI Advisor Disabled (Offline)')
                    : formActive.connected
                      ? formActive.label
                      : t('暂未连接可用 AI', 'No AI Connected')}
                </b>
                {form.mode === 'auto' && formActive.connected ? (
                  <span className="ai-hero-pill">{t('自动接管', 'Auto')}</span>
                ) : null}
                {currentAgentObj && (currentAgentObj.catalog?.length ?? 0) > 0 ? (
                  <span className="ai-hero-pill subtle">
                    {t(
                      `已同步 ${currentAgentObj.catalog?.length} 个本机模型`,
                      `${currentAgentObj.catalog?.length} local models synced`,
                    )}
                  </span>
                ) : null}
              </div>
              <p className="ai-hero-sub">
                {form.mode === 'offline'
                  ? t(
                      '全部本地扫描、深度清理、软件卸载与内存加速 100% 照常可用',
                      'All local scanning, Deep Clean, Uninstaller, and Memory Booster features work 100% offline.',
                    )
                  : formActive.connected
                    ? t(
                        '只读顾问模式 · 已自动读取本机配置与各模型真实推理强度档位',
                        'Read-only advisor · Local config and reasoning effort tiers synced automatically.',
                      )
                    : t(
                        '请在下方选择本机已就绪工具，或一键启用豆包 / DeepSeek / 硅基流动等云端模型',
                        'Pick a local AI tool below, or configure an OpenAI-compatible cloud API preset.',
                      )}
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
            {refreshingAgents ? t('探测中…', 'Detecting…') : t('刷新检测', 'Re-detect')}
          </LiquidButton>
        </div>

        {showModelRow ? (
          <div className="ai-hero-controls">
            <div className="ai-ctrl-lbl">{t('当前模型与推理强度', 'Model & Reasoning Effort')}</div>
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
                <span className="eff-na-tag" title={t('当前模型无多档推理强度配置', 'Fixed reasoning effort for this model')}>
                  {t('固定推理', 'Fixed Effort')}
                </span>
              )}
            </div>
          </div>
        ) : null}
      </section>

      <section className="ssec glass-sheet">
        <div className="ssec-head">
          <div>
            <h4>{t('本机 AI 工具与本地网关', 'Local AI Tools & Gateways')}</h4>
            <p className="desc">
              {t(
                '点击即刻切换并自动保存；只读沙箱调用，绝不修改或删除你电脑中的任何文件。',
                'Click to switch and auto-save. Runs strictly read-only — never edits or deletes any file on your PC.',
              )}
            </p>
          </div>
          <span className="ssec-meta">
            {t(`已就绪 ${readyAgents.length} / ${agents.length}`, `${readyAgents.length} / ${agents.length} ready`)}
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
              <span>{t('自动选择（推荐）', 'Auto Select (Recommended)')}</span>
              {form.mode === 'auto' ? <em>{t('使用中', 'Active')}</em> : null}
            </div>
            <div className="d">
              {autoTarget.connected
                ? t(
                    `自动接管：${autoTarget.label} · 优先复用本机已登录 AI 工具，其次本地网关与已配云模型`,
                    `Active: ${autoTarget.label} · Reuses local AI tools first, then local gateways and cloud API`,
                  )
                : t(
                    '暂未检测到本机 AI 工具或运行中的本地网关，可在下方点选国产大模型一键预设',
                    'No local AI tool or gateway detected. Pick a cloud API preset below to connect.',
                  )}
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
                  {selected ? <em>{t('使用中', 'Active')}</em> : null}
                </div>
                <div className="d">{locAgentDetail(a, isEn)}</div>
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
              <span>{t('关闭 AI 助手（纯离线）', 'Disable AI Advisor (Offline)')}</span>
              {form.mode === 'offline' ? <em>{t('使用中', 'Active')}</em> : null}
            </div>
            <div className="d">
              {t(
                '不连接任何 AI，扫描、深度清理、软件卸载与内存加速 100% 照常可用',
                'No AI connection. Scanning, Deep Clean, Uninstaller & Memory Booster work 100% locally.',
              )}
            </div>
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
                {t(
                  `未检测到或未启动的本机工具与网关（${offlineAgents.length}）`,
                  `Not detected or not running (${offlineAgents.length})`,
                )}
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
                        {selected ? <em>{t('已选', 'Selected')}</em> : null}
                      </div>
                      <div className="d">{locAgentDetail(a, isEn)}</div>
                    </button>
                  );
                })}
              </div>
            ) : null}
          </div>
        ) : null}
      </section>

      {form.mode === 'magpie' ||
      form.mode === 'ccswitch' ||
      form.mode === 'ollama' ||
      form.mode === 'lmstudio' ? (
        <section className="ssec glass-sheet">
          <div className="ssec-head">
            <div>
              <h4>
                {form.mode === 'magpie'
                  ? t('Magpie 本地网关 · 连接设置', 'Magpie Local Gateway · Connection')
                  : form.mode === 'ccswitch'
                    ? t('CC Switch 本地代理 · 连接设置', 'CC Switch Local Proxy · Connection')
                    : form.mode === 'ollama'
                      ? t('Ollama 本地模型 · 连接设置', 'Ollama Local Models · Connection')
                      : t('LM Studio 本地模型 · 连接设置', 'LM Studio Local Server · Connection')}
              </h4>
              <p className="desc">
                {form.mode === 'magpie'
                  ? t(
                      '已自动读取本机 Magpie 监听端口；留空令牌默认使用 magpie。',
                      'Auto-detected Magpie port. Leave token blank to use default "magpie".',
                    )
                  : form.mode === 'ccswitch'
                    ? t(
                        '已自动读取 CC Switch 本地代理端口；留空令牌默认由代理自动接管。',
                        'Auto-detected CC Switch port. Leave token blank to let the proxy manage auth.',
                      )
                    : form.mode === 'ollama'
                      ? t(
                          '默认连接 http://127.0.0.1:11434/v1；如修改过端口可在此自定义并测试。',
                          'Connects to http://127.0.0.1:11434/v1 by default; customize and test below.',
                        )
                      : t(
                          '默认连接 http://127.0.0.1:1234/v1；请先在 LM Studio 中开启 Local Server。',
                          'Connects to http://127.0.0.1:1234/v1 by default; enable Local Server in LM Studio first.',
                        )}
              </p>
            </div>
          </div>
          <div className="field-grid2">
            <div className="field">
              <label>{t('本机网关地址（Base URL）', 'Local Base URL')}</label>
              <input
                className="finp"
                value={form.baseUrl}
                onChange={(e) =>
                  scheduleTextPersist({ ...formRef.current, baseUrl: e.target.value })
                }
                onBlur={() => void flushPendingText()}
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
                <label
                  title={t(
                    '使用 Windows 当前系统账户加密保存，不以明文落盘',
                    'Encrypted with your Windows user account — never stored in plaintext',
                  )}
                >
                  {t('访问令牌（可选 · 本机账户加密保存）', 'Access Token (Optional · Encrypted)')}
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
                    onBlur={() => void flushPendingText()}
                    placeholder={
                      form.hasApiKey && !form.clearApiKey
                        ? t(
                            `已加密保存（${form.apiKeyHint || '受账户保护'}）`,
                            `Saved securely (${form.apiKeyHint || 'account encrypted'})`,
                          )
                        : form.mode === 'magpie'
                          ? t('留空默认用 magpie', 'Leave blank for default "magpie"')
                          : t('留空默认用 PROXY_MANAGED', 'Leave blank for PROXY_MANAGED')
                    }
                  />
                  {form.hasApiKey && !form.clearApiKey ? (
                    <LiquidButton
                      variant="glass"
                      size="sm"
                      onClick={() => {
                        void persistNow({ ...formRef.current, apiKey: '', clearApiKey: true });
                        toast_(t('已清除访问令牌', 'Access token cleared'));
                      }}
                    >
                      {t('清除', 'Clear')}
                    </LiquidButton>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
          <div className="probe">
            <LiquidButton variant="glass" size="sm" onClick={() => void test()} disabled={testing}>
              <Icon name="plug" />
              {testing ? t('测试中…', 'Testing…') : t('测试连接并刷新模型', 'Test & Fetch Models')}
            </LiquidButton>
            {probe ? (
              <span className={probe.ok ? 'ok' : 'bad'}>{probe.text}</span>
            ) : (
              <span>{t('可即时拉取该本地服务全部可用模型', 'Fetch available models from this local service')}</span>
            )}
          </div>
        </section>
      ) : null}

      <section className="ssec glass-sheet">
        <div className="ssec-head">
          <div>
            <h4>{t('国产与主流云端模型', 'Cloud API Presets')}</h4>
            <p className="desc">
              {t(
                '一键填入兼容 OpenAI 格式的官方接口与推荐模型，贴入 API Key 自动加密保存。',
                'Pre-fills official OpenAI-compatible endpoints and recommended models. Keys are encrypted locally.',
              )}
            </p>
          </div>
        </div>
        <div className="preset-grid compact">
          {CLOUD_PRESETS.map((p) => {
            const selected = form.mode === 'custom' && activePreset?.id === p.id;
            const loc = locCloudPreset(p, isEn);
            return (
              <button
                key={p.id}
                type="button"
                className={`preset-card glow-card ${selected ? 'selected' : ''}`}
                onClick={() => pickPreset(p)}
                onPointerMove={(e) => applyPointerGlow(e.currentTarget, e.clientX, e.clientY)}
              >
                <div className="preset-top">
                  <b>{loc.name}</b>
                  {loc.badge ? <em>{loc.badge}</em> : null}
                </div>
                <span>{loc.desc}</span>
              </button>
            );
          })}
        </div>

        {form.mode === 'custom' ? (
          <div className="cloud-cfg-box">
            <div className="preset-cfg-head">
              <div>
                <b>
                  {activePresetLoc
                    ? t(`${activePresetLoc.name} · 接口配置`, `${activePresetLoc.name} · Endpoint`)
                    : t('自定义 OpenAI 兼容接口', 'Custom OpenAI-Compatible Endpoint')}
                </b>
                <p className="desc" style={{ marginBottom: 0 }}>
                  {activePresetLoc
                    ? activePresetLoc.modelHint
                    : t(
                        '远程地址需使用 HTTPS，本机代理支持 http://127.0.0.1。',
                        'Remote hosts must use HTTPS; local proxies support http://127.0.0.1.',
                      )}
                </p>
              </div>
              {activePreset?.keyUrl ? (
                <LiquidButton
                  variant="glass"
                  size="sm"
                  onClick={() =>
                    api.openExternalUrl(activePreset.keyUrl).catch((e) => toast_(String(e)))
                  }
                >
                  <Icon name="external" />
                  {t('获取 API Key', 'Get API Key')}
                </LiquidButton>
              ) : null}
            </div>

            <div className="field-grid2">
              <div className="field">
                <label>{t('接口地址（Base URL）', 'Base URL')}</label>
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
                      toast_(
                        t(
                          '接口域名已变更，已自动清空旧 API Key 以防误发',
                          'Host changed — cleared old API key for safety',
                        ),
                      );
                    } else {
                      void flushPendingText();
                    }
                  }}
                  placeholder="https://api.deepseek.com/v1"
                />
              </div>
              <div className="field">
                <label
                  title={t(
                    '使用 Windows 当前系统账户加密保存，绝不以明文存储',
                    'Encrypted with your Windows account — never stored in plaintext',
                  )}
                >
                  {t('API Key（本机账户加密保存）', 'API Key (Encrypted Locally)')}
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
                    onBlur={() => void flushPendingText()}
                    placeholder={
                      form.hasApiKey && !form.clearApiKey
                        ? t(
                            `已加密保存（${form.apiKeyHint || '受账户保护'}）`,
                            `Saved securely (${form.apiKeyHint || 'account encrypted'})`,
                          )
                        : t('粘贴 API Key，输入后自动保存', 'Paste API key — auto-saves')
                    }
                  />
                  {form.hasApiKey && !form.clearApiKey ? (
                    <LiquidButton
                      variant="glass"
                      size="sm"
                      onClick={() => {
                        void persistNow({ ...formRef.current, apiKey: '', clearApiKey: true });
                        toast_(t('已清除 API Key', 'API key cleared'));
                      }}
                    >
                      {t('清除', 'Clear')}
                    </LiquidButton>
                  ) : null}
                </div>
              </div>
            </div>

            <div className="probe">
              <LiquidButton variant="glass" size="sm" onClick={() => void test()} disabled={testing}>
                <Icon name="plug" />
                {testing ? t('测试中…', 'Testing…') : t('测试连接并拉取模型', 'Test & Fetch Models')}
              </LiquidButton>
              {probe ? (
                <span className={probe.ok ? 'ok' : 'bad'}>{probe.text}</span>
              ) : (
                <span>
                  {activePreset?.id === 'doubao'
                    ? t(
                        '豆包火山方舟可在上方模型框直接输入接入点 ID（ep-...）',
                        'For Volcengine Ark, you can type an endpoint ID (ep-...) in the model box above',
                      )
                    : t(
                        '填入 API Key 后点击即可校验连接并拉取模型列表',
                        'Paste your API key and click to verify and list models',
                      )}
                </span>
              )}
            </div>
          </div>
        ) : null}
      </section>
    </>
  );
}
