import type { AgentInfo, ModelInfo } from '../types';
import type { ActiveProvider } from '../state/store';

export interface CloudPreset {
  id: string;
  name: string;
  badge?: string;
  desc: string;
  baseUrl: string;
  defaultModel: string;
  keyUrl: string;
  modelHint: string;
  models: { id: string; label: string }[];
}

export const CLOUD_PRESETS: CloudPreset[] = [
  {
    id: 'doubao',
    name: '豆包（火山方舟）',
    badge: '国内常用',
    desc: '字节跳动火山方舟 OpenAI 兼容接口',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    defaultModel: 'doubao-seed-1-6-250615',
    keyUrl: 'https://console.volcengine.com/ark',
    modelHint: '可填预置模型名，或直接输入你的推理接入点 ID（ep-...）',
    models: [
      { id: 'doubao-seed-1-6-250615', label: 'Doubao Seed 1.6（识图+工具）' },
      { id: 'doubao-1-5-pro-32k-250115', label: 'Doubao 1.5 Pro 32K' },
      { id: 'doubao-1-5-vision-pro-32k-250115', label: 'Doubao 1.5 Vision Pro' },
    ],
  },
  {
    id: 'siliconflow',
    name: '硅基流动 SiliconFlow',
    badge: '含免费额度',
    desc: '一站聚合 DeepSeek / Qwen / GLM 等国产开源模型',
    baseUrl: 'https://api.siliconflow.cn/v1',
    defaultModel: 'deepseek-ai/DeepSeek-V3',
    keyUrl: 'https://cloud.siliconflow.cn/',
    modelHint: '支持一键拉取全部模型，推荐 DeepSeek-V3 或 Qwen2.5-72B',
    models: [
      { id: 'deepseek-ai/DeepSeek-V3', label: 'DeepSeek-V3' },
      { id: 'Qwen/Qwen2.5-72B-Instruct', label: 'Qwen2.5-72B-Instruct' },
      { id: 'THUDM/glm-4-9b-chat', label: 'GLM-4-9B（免费）' },
    ],
  },
  {
    id: 'deepseek',
    name: 'DeepSeek 官方',
    badge: '高性价比',
    desc: '深度求索官方 API，推理与工具调用表现稳定',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    modelHint: '推荐 deepseek-chat（工具调用极稳）',
    models: [
      { id: 'deepseek-chat', label: 'DeepSeek Chat (V3)' },
      { id: 'deepseek-reasoner', label: 'DeepSeek Reasoner (R1)' },
    ],
  },
  {
    id: 'zhipu',
    name: '智谱 GLM / ZCode',
    badge: '含免费模型',
    desc: '智谱 BigModel 开放平台，与 ZCode 同源',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    defaultModel: 'glm-4-flash',
    keyUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
    modelHint: 'glm-4-flash 免费可用，也支持 glm-4-plus / glm-4v-flash',
    models: [
      { id: 'glm-4-flash', label: 'GLM-4-Flash（免费）' },
      { id: 'glm-4-plus', label: 'GLM-4-Plus' },
      { id: 'glm-4v-flash', label: 'GLM-4V-Flash（识图免费）' },
    ],
  },
  {
    id: 'dashscope',
    name: '通义千问（百炼）',
    desc: '阿里云百炼 DashScope OpenAI 兼容接口',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
    keyUrl: 'https://bailian.console.aliyun.com/',
    modelHint: '推荐 qwen-plus / qwen-turbo / qwen-vl-plus（识图）',
    models: [
      { id: 'qwen-plus', label: 'Qwen-Plus（综合推荐）' },
      { id: 'qwen-turbo', label: 'Qwen-Turbo（极速低价）' },
      { id: 'qwen-vl-plus', label: 'Qwen-VL-Plus（支持识图）' },
    ],
  },
  {
    id: 'kimi',
    name: 'Kimi（月之暗面）',
    desc: 'Moonshot 官方接口，长上下文整理能力出色',
    baseUrl: 'https://api.moonshot.cn/v1',
    defaultModel: 'moonshot-v1-auto',
    keyUrl: 'https://platform.moonshot.cn/console/api-keys',
    modelHint: '推荐 moonshot-v1-auto 自动匹配上下文',
    models: [
      { id: 'moonshot-v1-auto', label: 'Moonshot v1 Auto' },
      { id: 'moonshot-v1-32k', label: 'Moonshot v1 32K' },
    ],
  },
  {
    id: 'minimax',
    name: 'MiniMax',
    desc: 'MiniMax 官方 OpenAI 兼容接口',
    baseUrl: 'https://api.minimaxi.com/v1',
    defaultModel: 'MiniMax-Text-01',
    keyUrl: 'https://platform.minimaxi.com/',
    modelHint: '推荐 MiniMax-Text-01',
    models: [{ id: 'MiniMax-Text-01', label: 'MiniMax-Text-01' }],
  },
  {
    id: 'openrouter',
    name: 'OpenRouter / 自定义网关',
    desc: '聚合海外全模型，也支持 WorkBuddy 代理与任意中转站',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: '',
    keyUrl: 'https://openrouter.ai/keys',
    modelHint: '可改成任意兼容 OpenAI 格式的 HTTPS 地址或本地代理',
    models: [
      { id: 'anthropic/claude-sonnet-4', label: 'Claude Sonnet 4' },
      { id: 'openai/gpt-4.1-mini', label: 'GPT-4.1 Mini' },
      { id: 'google/gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
    ],
  },
];

export const NEON_EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh'];
export const CARBON_EFFORT_LEVELS = ['low', 'medium', 'high'];
export const CLAUDE_EFFORT_LEVELS = ['low', 'medium', 'high'];
export const CODEX_EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh'];
export const DEFAULT_HTTP_EFFORT_LEVELS = ['low', 'medium', 'high'];

const NO_HTTP_EFFORT_HOSTS = [
  'volces.com',
  'ark.',
  'bigmodel.cn',
  'minimaxi.com',
  'moonshot.cn',
  'api.deepseek.com',
];

/** 仅当本机 CLI 尚未探测到模型列表时的兜底预设（实际运行时优先采用 Rust 读取到的真实本机配置） */
export const AGY_MODEL_PRESETS: ModelInfo[] = [
  {
    id: 'gemini-4-neon',
    label: 'Gemini Neon',
    tools: true,
    context: 0,
    reasoning: true,
    reasoningLevels: NEON_EFFORT_LEVELS,
    defaultReasoningLevel: 'high',
  },
  {
    id: 'gemini-4-carbon',
    label: 'Gemini Carbon',
    tools: true,
    context: 0,
    reasoning: true,
    reasoningLevels: CARBON_EFFORT_LEVELS,
    defaultReasoningLevel: 'medium',
  },
  {
    id: 'gemini-helium',
    label: 'Gemini Helium',
    tools: true,
    context: 0,
    reasoning: true,
    reasoningLevels: NEON_EFFORT_LEVELS,
    defaultReasoningLevel: 'high',
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini Hydrogen',
    tools: true,
    context: 0,
    reasoning: true,
    reasoningLevels: NEON_EFFORT_LEVELS,
    defaultReasoningLevel: 'high',
  },
  {
    id: 'gemini-pro-orchestrator-neon',
    label: 'Orchestrator (Neon)',
    tools: true,
    context: 0,
    reasoning: false,
    reasoningLevels: [],
  },
  {
    id: 'gemini-pro-orchestrator',
    label: 'Orchestrator (Carbon)',
    tools: true,
    context: 0,
    reasoning: false,
    reasoningLevels: [],
  },
  {
    id: 'claude-opus-5-5',
    label: 'Claude Opus 5.5',
    tools: true,
    context: 0,
    reasoning: true,
    reasoningLevels: CLAUDE_EFFORT_LEVELS,
    defaultReasoningLevel: 'high',
  },
  {
    id: 'claude-sonnet-5-5',
    label: 'Claude Sonnet 5.5',
    tools: true,
    context: 0,
    reasoning: true,
    reasoningLevels: CLAUDE_EFFORT_LEVELS,
    defaultReasoningLevel: 'high',
  },
];

export const CODEX_MODEL_PRESETS: ModelInfo[] = [
  {
    id: 'gpt-5.4',
    label: 'GPT-5.4',
    tools: true,
    context: 0,
    reasoning: true,
    reasoningLevels: CODEX_EFFORT_LEVELS,
    defaultReasoningLevel: 'medium',
  },
  {
    id: 'gpt-5.3-codex',
    label: 'GPT-5.3 Codex',
    tools: true,
    context: 0,
    reasoning: true,
    reasoningLevels: CODEX_EFFORT_LEVELS,
    defaultReasoningLevel: 'medium',
  },
  {
    id: 'o3',
    label: 'o3',
    tools: true,
    context: 0,
    reasoning: true,
    reasoningLevels: CODEX_EFFORT_LEVELS,
    defaultReasoningLevel: 'medium',
  },
];

export const CLAUDE_MODEL_PRESETS: ModelInfo[] = [
  {
    id: 'claude-sonnet-4-6',
    label: 'Claude Sonnet 4.6',
    tools: true,
    context: 0,
    reasoning: true,
    reasoningLevels: ['low', 'medium', 'high'],
    defaultReasoningLevel: 'high',
  },
  {
    id: 'claude-opus-4-6',
    label: 'Claude Opus 4.6',
    tools: true,
    context: 0,
    reasoning: true,
    reasoningLevels: ['low', 'medium', 'high', 'max'],
    defaultReasoningLevel: 'high',
  },
  {
    id: 'claude-haiku-4-5',
    label: 'Claude Haiku 4.5',
    tools: true,
    context: 0,
    reasoning: false,
    reasoningLevels: [],
  },
];

export const OPENCODE_MODEL_PRESETS: ModelInfo[] = [
  { id: 'anthropic/claude-sonnet-4-6', label: 'anthropic/claude-sonnet-4-6', tools: true, context: 0, reasoning: false, reasoningLevels: [] },
  { id: 'openai/gpt-4.1', label: 'openai/gpt-4.1', tools: true, context: 0, reasoning: false, reasoningLevels: [] },
  { id: 'google/gemini-2.5-pro', label: 'google/gemini-2.5-pro', tools: true, context: 0, reasoning: false, reasoningLevels: [] },
];

const EFFORT_SUFFIX_RE = /-(none|minimal|low|medium|high|xhigh|max|ultra|persistent)$/i;

function bareSlug(id: string): string {
  const t = id.trim().toLowerCase();
  const idx = t.lastIndexOf('/');
  return idx >= 0 ? t.slice(idx + 1) : t;
}

/** 将旧版带档位后缀的 agy 模型 ID（如 gemini-4-neon-high）或带厂商前缀的 ID 归一化到真实模型族 ID */
export function normalizeModelSelection(
  providerId: string,
  rawModelId: string,
  catalog: ModelInfo[],
): { canonicalId: string; impliedEffort: string } {
  const trimmed = rawModelId.trim();
  if (!trimmed) return { canonicalId: '', impliedEffort: '' };
  const exact = catalog.find((m) => m.id.toLowerCase() === trimmed.toLowerCase());
  if (exact) return { canonicalId: exact.id, impliedEffort: '' };
  const bare = bareSlug(trimmed);
  const byBare = catalog.find((m) => bareSlug(m.id) === bare);
  if (byBare) return { canonicalId: byBare.id, impliedEffort: '' };
  if (providerId === 'antigravity') {
    const m = trimmed.match(EFFORT_SUFFIX_RE);
    if (m) {
      const base = trimmed.slice(0, trimmed.length - m[0].length);
      const fam = catalog.find((x) => x.id.toLowerCase() === base.toLowerCase());
      if (fam) {
        return { canonicalId: fam.id, impliedEffort: m[1].toLowerCase() };
      }
    }
  }
  return { canonicalId: trimmed, impliedEffort: '' };
}

/** 校验推理强度是否在当前模型支持的档位中；不在则返回空（恢复该模型默认） */
export function sanitizeEffortForLevels(effort: string, levels: string[]): string {
  const e = effort.trim().toLowerCase();
  if (!e || levels.length === 0) return '';
  return levels.includes(e) ? e : '';
}

export function matchCloudPresetByUrl(url: string): CloudPreset | undefined {
  const low = url.trim().toLowerCase();
  if (!low) return undefined;
  return CLOUD_PRESETS.find((p) => {
    try {
      const host = new URL(p.baseUrl).hostname.toLowerCase();
      return low.includes(host);
    } catch {
      return false;
    }
  });
}

function mergeCatalogWithFallbacks(
  liveCatalog: ModelInfo[],
  detectedIds: string[],
  fallbackBase: ModelInfo[],
): ModelInfo[] {
  if (liveCatalog.length > 0) {
    return liveCatalog;
  }
  const seen = new Set<string>();
  const out: ModelInfo[] = [];
  for (const id of detectedIds) {
    if (!id) continue;
    const key = id.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    const matched = fallbackBase.find((m) => m.id.toLowerCase() === key);
    out.push(
      matched ?? {
        id,
        label: id,
        tools: true,
        context: 0,
        reasoning: false,
        reasoningLevels: [],
      },
    );
  }
  for (const m of fallbackBase) {
    const key = m.id.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(m);
  }
  return out;
}

export interface ProviderModelControls {
  models: ModelInfo[];
  presets?: { id: string; label: string }[];
  canonicalModelId: string;
  impliedEffort: string;
  effortLevels: string[];
  defaultEffort: string;
  effortModelLabel: string;
}

/** 根据当前激活的 AI 来源（CLI 或 HTTP），返回右侧栏与设置页统一的真实本机模型清单与精确单模型推理强度档位 */
export function resolveProviderModelControls(
  active: ActiveProvider,
  agents: AgentInfo[],
  httpModels: ModelInfo[],
  currentModelId: string,
): ProviderModelControls {
  const agent = agents.find((a) => a.id === active.id);
  const liveCatalog = agent?.catalog ?? [];
  const detectedIds = agent?.models ?? [];

  const resolveCli = (fallbackBase: ModelInfo[], fallbackLabel: string): ProviderModelControls => {
    const list = mergeCatalogWithFallbacks(liveCatalog, detectedIds, fallbackBase);
    const { canonicalId, impliedEffort } = normalizeModelSelection(active.id, currentModelId, list);
    const defaultId = agent?.defaultModel
      ? normalizeModelSelection(active.id, agent.defaultModel, list).canonicalId
      : '';
    const cur =
      (canonicalId ? list.find((m) => m.id.toLowerCase() === canonicalId.toLowerCase()) : undefined) ??
      (defaultId ? list.find((m) => m.id.toLowerCase() === defaultId.toLowerCase()) : undefined) ??
      list[0];
    const levels = cur?.reasoningLevels ?? [];
    const defEff = cur?.defaultReasoningLevel || agent?.defaultEffort || '';
    return {
      models: list,
      canonicalModelId: canonicalId,
      impliedEffort,
      effortLevels: levels,
      defaultEffort: sanitizeEffortForLevels(defEff, levels),
      effortModelLabel: cur?.label ?? (canonicalId || defaultId || fallbackLabel),
    };
  };

  if (active.id === 'antigravity') {
    return resolveCli(AGY_MODEL_PRESETS, 'Antigravity 默认模型');
  }
  if (active.id === 'codex') {
    return resolveCli(CODEX_MODEL_PRESETS, 'Codex 默认模型');
  }
  if (active.id === 'claude') {
    return resolveCli(CLAUDE_MODEL_PRESETS, 'Claude Code');
  }
  if (active.id === 'opencode') {
    return resolveCli(OPENCODE_MODEL_PRESETS, 'OpenCode');
  }
  if (active.id === 'workbuddy') {
    return {
      models: liveCatalog,
      canonicalModelId: currentModelId.trim(),
      impliedEffort: '',
      effortLevels: [],
      defaultEffort: '',
      effortModelLabel: 'WorkBuddy',
    };
  }

  // HTTP 后端（Magpie / CC Switch / Ollama / LM Studio / 国产云模型预设）
  // 默认模型优先匹配支持工具调用的模型（与后端 chat.rs::pick_model 完全对齐）
  const cloudPreset = active.id === 'custom' ? matchCloudPresetByUrl(active.endpoint) : undefined;
  const mergedHttp = httpModels.length > 0 ? httpModels : liveCatalog;
  const trimmedId = currentModelId.trim();
  const cur = trimmedId
    ? mergedHttp.find((m) => m.id.toLowerCase() === trimmedId.toLowerCase())
    : (mergedHttp.find((m) => m.tools) ?? mergedHttp[0]);
  const epLow = active.endpoint.toLowerCase();
  const hostSupportsEffort = !NO_HTTP_EFFORT_HOSTS.some((h) => epLow.includes(h));
  const levels =
    cur && cur.reasoningLevels.length > 0
      ? cur.reasoningLevels
      : cur && !cur.reasoning
        ? []
        : mergedHttp.length === 0 && active.id === 'custom' && hostSupportsEffort
          ? DEFAULT_HTTP_EFFORT_LEVELS
          : [];
  const defEff = sanitizeEffortForLevels(cur?.defaultReasoningLevel ?? '', levels);
  return {
    models: mergedHttp,
    presets: cloudPreset?.models,
    canonicalModelId: cur?.id ?? trimmedId,
    impliedEffort: '',
    effortLevels: levels,
    defaultEffort: defEff,
    effortModelLabel: cur?.label ?? (trimmedId || active.label),
  };
}
