import { useSyncExternalStore } from 'react';
import type { LanguagePref, ResolvedLang } from '../types';

const LS_LANG_KEY = 'cleara.langPref';

let currentPref: LanguagePref = readInitialPref();
let currentLang: ResolvedLang = resolveLanguage(currentPref);
const listeners = new Set<() => void>();

export function normalizeLanguagePref(raw?: string | null): LanguagePref {
  const v = (raw ?? '').trim().toLowerCase();
  if (v === 'en' || v === 'en-us' || v === 'en_us' || v === 'english') return 'en-US';
  if (v === 'zh' || v === 'zh-cn' || v === 'zh_cn' || v === 'zh-hans' || v === 'chinese') {
    return 'zh-CN';
  }
  return 'auto';
}

export function detectSystemLanguage(): ResolvedLang {
  try {
    if (typeof navigator !== 'undefined') {
      const candidates = [
        ...(Array.isArray(navigator.languages) ? navigator.languages : []),
        navigator.language,
      ].filter(Boolean);
      const first = (candidates[0] ?? '').toLowerCase();
      if (first) {
        return first.startsWith('zh') ? 'zh-CN' : 'en-US';
      }
    }
  } catch {
    /* ignore */
  }
  return 'zh-CN';
}

export function resolveLanguage(pref?: string | null): ResolvedLang {
  const norm = normalizeLanguagePref(pref);
  if (norm === 'en-US') return 'en-US';
  if (norm === 'zh-CN') return 'zh-CN';
  return detectSystemLanguage();
}

function readInitialPref(): LanguagePref {
  try {
    if (typeof window !== 'undefined') {
      const saved = window.localStorage.getItem(LS_LANG_KEY);
      if (saved) return normalizeLanguagePref(saved);
    }
  } catch {
    /* ignore */
  }
  return 'auto';
}

function applyLangToDom(lang: ResolvedLang) {
  if (typeof document === 'undefined') return;
  document.documentElement.lang = lang;
  document.documentElement.dataset.lang = lang;
}

applyLangToDom(currentLang);

export function getLangPref(): LanguagePref {
  return currentPref;
}

export function getLang(): ResolvedLang {
  return currentLang;
}

export function isEnglish(): boolean {
  return currentLang === 'en-US';
}

export function setActiveLanguagePref(pref?: string | null): ResolvedLang {
  const norm = normalizeLanguagePref(pref);
  const resolved = resolveLanguage(norm);
  const changed = norm !== currentPref || resolved !== currentLang;
  currentPref = norm;
  currentLang = resolved;
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(LS_LANG_KEY, norm);
    }
  } catch {
    /* ignore */
  }
  applyLangToDom(resolved);
  if (changed) {
    listeners.forEach((fn) => fn());
  }
  return resolved;
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

function getSnapshot(): string {
  return `${currentPref}|${currentLang}`;
}

/** 轻量无依赖双语选择函数（供非组件逻辑、Store Slice、Toast 提示使用） */
export function tx(zh: string, en: string): string {
  return currentLang === 'en-US' ? en : zh;
}

const tZh = (zh: string, _en: string): string => zh;
const tEn = (_zh: string, en: string): string => en;

/** React Hook：在主窗口与托盘悬浮窗中响应语言实时切换（t 函数引用稳定，避免触发 useCallback/useEffect 死循环） */
export function useI18n(): {
  pref: LanguagePref;
  lang: ResolvedLang;
  isEn: boolean;
  t: (zh: string, en: string) => string;
} {
  useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const isEn = currentLang === 'en-US';
  return {
    pref: currentPref,
    lang: currentLang,
    isEn,
    t: isEn ? tEn : tZh,
  };
}

export function dateLocale(): string {
  return currentLang === 'en-US' ? 'en-US' : 'zh-CN';
}

export function riskLabel(risk: string, en = isEnglish()): string {
  if (!en) {
    if (risk === 'safe') return '放心删';
    if (risk === 'suggest') return '建议删';
    if (risk === 'caution') return '谨慎';
    return '禁止';
  }
  if (risk === 'safe') return 'Safe';
  if (risk === 'suggest') return 'Suggested';
  if (risk === 'caution') return 'Caution';
  return 'Blocked';
}
