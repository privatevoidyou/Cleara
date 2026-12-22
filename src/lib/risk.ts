import type { ScanItem } from '../types';

/**
 * 统一高影响个人数据路径判定（前端单一事实源，供列表行与确认弹窗复用）：
 * 命中后以红叹号明示删后后果，绝不剥夺用户勾选权，但要求知情二次确认。
 */
export function isHighRiskPath(p: string): boolean {
  const low = (p || '').replace(/\//g, '\\').toLowerCase();
  return (
    low.endsWith('.vhdx') ||
    low.endsWith('.vhd') ||
    low.endsWith('.vmdk') ||
    low.endsWith('.vdi') ||
    low.endsWith('.qcow2') ||
    low.includes('\\db_storage') ||
    low.includes('\\nt_db') ||
    low.includes('\\micromsg') ||
    low.includes('\\msg3.0.db') ||
    low.includes('\\.claude\\') ||
    low.includes('\\.codex\\') ||
    low.includes('\\.gemini\\antigravity\\brain') ||
    low.includes('\\.workbuddy\\') ||
    low.includes('\\.workbuddy-ai\\') ||
    low.includes('\\.cache\\') ||
    low.endsWith('\\.cache') ||
    low.includes('\\.ollama\\models') ||
    low.includes('\\.lmstudio\\models') ||
    low.includes('\\mobilesync\\backup') ||
    low.includes('\\hisuite\\backup') ||
    low.includes('\\miphoneassistant\\backup')
  );
}

/** 综合后端冻结文件反推结果、分类标识与路径特征判断该条目是否属高影响项 */
export function isHighRiskScanItem(
  item: Pick<ScanItem, 'id' | 'cat' | 'path'>,
  frozenHighSet?: ReadonlySet<string>,
): boolean {
  return (
    !!frozenHighSet?.has(item.id) ||
    item.cat === 'deep_chat_db' ||
    item.cat === 'deep_ai_data' ||
    item.cat === 'deep_model_cache' ||
    item.cat === 'deep_mobile_backup' ||
    item.cat === 'deep_locked' ||
    isHighRiskPath(item.path)
  );
}

/** 规范化单条 Windows 路径以便前端做白名单前缀过滤 */
export function normalizeWinPathForMatch(raw: string): string {
  let s = (raw || '').trim().replace(/\//g, '\\');
  const arrow = s.indexOf('→');
  if (arrow >= 0) s = s.slice(0, arrow).trim();
  const star = s.indexOf('*');
  if (star >= 0) s = s.slice(0, star);
  while (s.length > 3 && s.endsWith('\\')) s = s.slice(0, -1);
  return s.toLowerCase();
}

/** 判断某条扫描路径是否已被白名单前缀覆盖（按路径组件边界匹配） */
export function isPathCoveredByWhitelist(rawPath: string, whitelist: readonly string[]): boolean {
  const target = normalizeWinPathForMatch(rawPath);
  if (!target || target.length < 3) return false;
  for (const w of whitelist) {
    const pref = normalizeWinPathForMatch(w);
    if (!pref || pref.length < 3) continue;
    if (target === pref) return true;
    const prefixWithSlash = pref.endsWith('\\') ? pref : `${pref}\\`;
    if (target.startsWith(prefixWithSlash)) return true;
  }
  return false;
}

/** 从扫描条目或深度清理条目提取可加入白名单的真实路径列表（过滤回收站/注册表/占位符） */
export function extractWhitelistTargets(rawPath: string, roots?: readonly string[]): string[] {
  const candidates = roots && roots.length > 0 ? [...roots] : [rawPath];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const c of candidates) {
    let s = (c || '').trim().replace(/\//g, '\\');
    const arrow = s.indexOf('→');
    if (arrow >= 0) s = s.slice(0, arrow).trim();
    const star = s.indexOf('*');
    if (star >= 0) s = s.slice(0, star).trim();
    while (s.length > 3 && s.endsWith('\\')) s = s.slice(0, -1);
    if (!s || s === '—' || s === '-' || s.includes(';') || s.includes(',')) continue;
    const looksDrive = /^[A-Za-z]:\\/.test(s);
    const looksEnv = /^%[^%]+%/.test(s);
    if (!looksDrive && !looksEnv) continue;
    const key = s.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(s);
    }
  }
  return out;
}
