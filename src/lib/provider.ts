import type { AgentInfo, Settings } from '../types';
import { tx } from './i18n.ts';

export const OLLAMA_URL = 'http://127.0.0.1:11434/v1';
export const LMSTUDIO_URL = 'http://127.0.0.1:1234/v1';
export const MAGPIE_URL = 'http://127.0.0.1:3425/v1';
export const CCSWITCH_URL = 'http://127.0.0.1:15721/v1';

export interface ActiveProvider {
  id:
    | 'antigravity'
    | 'codex'
    | 'claude'
    | 'opencode'
    | 'workbuddy'
    | 'magpie'
    | 'ccswitch'
    | 'ollama'
    | 'lmstudio'
    | 'custom'
    | 'offline'
    | 'none';
  kind: 'http' | 'cli' | 'none';
  label: string;
  connected: boolean;
  endpoint: string;
}

function isLocalHttpEndpoint(ep: string): boolean {
  const low = ep.trim().toLowerCase();
  return (
    low.startsWith('http://127.0.0.1') ||
    low.startsWith('http://localhost') ||
    low.startsWith('http://[::1]')
  );
}

/** 与后端 agents::resolve_provider 顺位一致：Antigravity CLI → Codex → Claude → OpenCode → WorkBuddy → Magpie → CC Switch → Ollama → LM Studio → 已配云模型 */
export function resolveActiveProvider(
  settings:
    | (Pick<Settings, 'mode' | 'baseUrl'> &
        Partial<Pick<Settings, 'apiKey' | 'hasApiKey' | 'clearApiKey'>>)
    | null,
  agents: AgentInfo[],
): ActiveProvider {
  const rawMode = (settings?.mode as string | undefined) ?? 'auto';
  const known = new Set([
    'auto',
    'antigravity',
    'codex',
    'claude',
    'opencode',
    'workbuddy',
    'magpie',
    'ccswitch',
    'ollama',
    'lmstudio',
    'custom',
    'offline',
  ]);
  const mode = known.has(rawMode) ? rawMode : settings?.baseUrl?.trim() ? 'custom' : 'auto';
  const findAgent = (id: string) => agents.find((a) => a.id === id);
  const has = (id: string) => !!findAgent(id)?.found;
  if (mode === 'offline') {
    return { id: 'offline', kind: 'none', label: tx('已离线', 'Offline'), connected: false, endpoint: '' };
  }
  if (mode === 'antigravity') {
    return {
      id: 'antigravity',
      kind: 'cli',
      label: 'Antigravity',
      connected: has('antigravity'),
      endpoint: '',
    };
  }
  if (mode === 'opencode') {
    return {
      id: 'opencode',
      kind: 'cli',
      label: 'OpenCode',
      connected: has('opencode'),
      endpoint: '',
    };
  }
  if (mode === 'magpie') {
    const defEp = findAgent('magpie')?.endpoint || MAGPIE_URL;
    const ep = settings?.baseUrl?.trim() || defEp;
    return {
      id: 'magpie',
      kind: 'http',
      label: 'Magpie',
      connected: has('magpie') || ep !== defEp,
      endpoint: ep,
    };
  }
  if (mode === 'ccswitch') {
    const defEp = findAgent('ccswitch')?.endpoint || CCSWITCH_URL;
    const ep = settings?.baseUrl?.trim() || defEp;
    return {
      id: 'ccswitch',
      kind: 'http',
      label: 'CC Switch',
      connected: has('ccswitch') || ep !== defEp,
      endpoint: ep,
    };
  }
  if (mode === 'ollama') {
    const ep = settings?.baseUrl?.trim() || OLLAMA_URL;
    return {
      id: 'ollama',
      kind: 'http',
      label: 'Ollama',
      connected: has('ollama') || ep !== OLLAMA_URL,
      endpoint: ep,
    };
  }
  if (mode === 'lmstudio') {
    const ep = settings?.baseUrl?.trim() || LMSTUDIO_URL;
    return {
      id: 'lmstudio',
      kind: 'http',
      label: 'LM Studio',
      connected: has('lmstudio') || ep !== LMSTUDIO_URL,
      endpoint: ep,
    };
  }
  if (mode === 'codex') {
    return { id: 'codex', kind: 'cli', label: 'Codex', connected: has('codex'), endpoint: '' };
  }
  if (mode === 'claude') {
    return { id: 'claude', kind: 'cli', label: 'Claude', connected: has('claude'), endpoint: '' };
  }
  if (mode === 'workbuddy') {
    return {
      id: 'workbuddy',
      kind: 'cli',
      label: 'WorkBuddy',
      connected: has('workbuddy'),
      endpoint: '',
    };
  }
  const hasCustomKey =
    !!settings?.apiKey?.trim() || (!!settings?.hasApiKey && !settings?.clearApiKey);
  if (mode === 'custom') {
    const ep = settings?.baseUrl?.trim() || '';
    const low = ep.toLowerCase();
    const label = low.includes('volces.com')
      ? tx('豆包 (火山方舟)', 'Doubao (Volcengine)')
      : low.includes('siliconflow')
        ? tx('硅基流动', 'SiliconFlow')
        : low.includes('deepseek')
          ? 'DeepSeek'
          : low.includes('dashscope')
            ? tx('通义千问', 'Qwen (DashScope)')
            : low.includes('bigmodel.cn')
              ? tx('智谱 GLM', 'Zhipu GLM')
              : low.includes('moonshot')
                ? 'Kimi'
                : low.includes('minimaxi')
                  ? 'MiniMax'
                  : low.includes('openrouter')
                    ? 'OpenRouter'
                    : tx('云端模型', 'Cloud API');
    const connected = !!ep && (isLocalHttpEndpoint(ep) || hasCustomKey);
    return { id: 'custom', kind: 'http', label, connected, endpoint: ep };
  }
  if (has('antigravity')) {
    return { id: 'antigravity', kind: 'cli', label: 'Antigravity', connected: true, endpoint: '' };
  }
  if (has('codex')) {
    return { id: 'codex', kind: 'cli', label: 'Codex', connected: true, endpoint: '' };
  }
  if (has('claude')) {
    return { id: 'claude', kind: 'cli', label: 'Claude', connected: true, endpoint: '' };
  }
  if (has('opencode')) {
    return { id: 'opencode', kind: 'cli', label: 'OpenCode', connected: true, endpoint: '' };
  }
  if (has('workbuddy')) {
    return { id: 'workbuddy', kind: 'cli', label: 'WorkBuddy', connected: true, endpoint: '' };
  }
  if (has('magpie')) {
    const ep = findAgent('magpie')?.endpoint || MAGPIE_URL;
    return { id: 'magpie', kind: 'http', label: 'Magpie', connected: true, endpoint: ep };
  }
  if (has('ccswitch')) {
    const ep = findAgent('ccswitch')?.endpoint || CCSWITCH_URL;
    return { id: 'ccswitch', kind: 'http', label: 'CC Switch', connected: true, endpoint: ep };
  }
  if (has('ollama')) {
    return { id: 'ollama', kind: 'http', label: 'Ollama', connected: true, endpoint: OLLAMA_URL };
  }
  if (has('lmstudio')) {
    return {
      id: 'lmstudio',
      kind: 'http',
      label: 'LM Studio',
      connected: true,
      endpoint: LMSTUDIO_URL,
    };
  }
  const ep = settings?.baseUrl?.trim() || '';
  if (ep && (isLocalHttpEndpoint(ep) || hasCustomKey)) {
    return { id: 'custom', kind: 'http', label: tx('云端模型', 'Cloud API'), connected: true, endpoint: ep };
  }
  return { id: 'none', kind: 'none', label: tx('未连接', 'Not connected'), connected: false, endpoint: '' };
}

export function providerSupportsImages(prov: {
  id: string;
  kind: string;
  connected: boolean;
}): boolean {
  if (!prov.connected) return false;
  return prov.id !== 'offline' && prov.id !== 'none';
}
