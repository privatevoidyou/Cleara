import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { tx, useI18n } from '../lib/i18n';
import { locStartupHint, locStartupProtectedReason } from '../lib/localizeData';
import { normalizeTheme, SKINS } from '../lib/skins';
import { resolveActiveProvider, useStore } from '../state/store';
import type { StartupItem } from '../types';
import { Icon } from './Icons';
import { LiquidButton, LiquidSwitch } from './LiquidKit';

type StartupFilter = 'all' | 'enabled' | 'can_disable' | 'security' | 'orphan';

function getStartupFilters(t: (zh: string, en: string) => string): { id: StartupFilter; label: string }[] {
  return [
    { id: 'all', label: t('全部启动项', 'All') },
    { id: 'enabled', label: t('已开启', 'Enabled') },
    { id: 'can_disable', label: t('建议可关', 'Suggested Off') },
    { id: 'security', label: t('安全与驱动', 'Security & Drivers') },
    { id: 'orphan', label: t('失效残留', 'Broken Leftovers') },
  ];
}

function getStartupCatLabel(cat: string, t: (zh: string, en: string) => string): { label: string; cls: string } {
  switch (cat) {
    case 'security':
      return { label: t('安全与驱动', 'Security / Driver'), cls: 'pill-ok' };
    case 'updater':
      return { label: t('更新/后台', 'Updater'), cls: 'pill-warn' };
    case 'orphan':
      return { label: t('已卸载残留', 'Orphaned'), cls: 'pill-bad' };
    default:
      return { label: t('常用软件', 'App'), cls: 'pill-muted' };
  }
}

function monogramOf(name: string): string {
  const src = (name || '?').trim();
  const ch = Array.from(src).find((c) => /[\p{L}\p{N}]/u.test(c)) ?? src[0] ?? '?';
  return ch.toUpperCase();
}

function hashColor(name: string, palette: string[]): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return palette[h % palette.length] || 'var(--w-accent)';
}

export function StartupView() {
  const { t, isEn } = useI18n();
  const startupFilters = getStartupFilters(t);
  const theme = useStore((s) => s.theme);
  const sendChat = useStore((s) => s.sendChat);
  const toast_ = useStore((s) => s.toast_);
  const isElevated = useStore((s) => s.isElevated);
  const relaunchAdmin = useStore((s) => s.relaunchAdmin);
  const settings = useStore((s) => s.settings);
  const agents = useStore((s) => s.agents);
  const aiConnected = resolveActiveProvider(settings, agents).connected;
  const palette = SKINS[normalizeTheme(theme)].treePalette;

  const [items, setItems] = useState<StartupItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<StartupFilter>('all');
  const [query, setQuery] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [confirmClearOrphans, setConfirmClearOrphans] = useState(false);
  const confirmTimerRef = useRef<number | undefined>(undefined);
  const [ctxMenu, setCtxMenu] = useState<{ item: StartupItem; left: number; top: number } | null>(null);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      window.clearTimeout(confirmTimerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCtxMenu(null);
    };
    window.addEventListener('click', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [ctxMenu]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const list = await api.listStartupItems();
      if (aliveRef.current) setItems(list);
    } catch (e) {
      if (aliveRef.current) toast_(tx(`读取启动项失败：${String(e)}`, `Failed to load startup items: ${String(e)}`));
    } finally {
      if (aliveRef.current) setLoading(false);
    }
  }, [toast_]);

  useEffect(() => {
    void load();
  }, [load]);

  const toggle = async (item: StartupItem, next: boolean) => {
    if (busyId !== null) return;
    if (!next && item.protected) {
      toast_(
        locStartupProtectedReason(item.protectedReason, isEn) ||
          t('系统安全或核心驱动组件，已保护不可关闭', 'System security/driver entry is protected'),
      );
      return;
    }
    setBusyId(item.id);
    try {
      const updated = await api.setStartupEnabled(item.id, next);
      if (!aliveRef.current) return;
      setItems((prev) => prev.map((x) => (x.id === item.id ? updated : x)));
      toast_(
        next
          ? t(`已启用「${item.displayName || item.name}」`, `Enabled "${item.displayName || item.name}"`)
          : t(`已禁用「${item.displayName || item.name}」`, `Disabled "${item.displayName || item.name}"`),
      );
    } catch (e) {
      if (aliveRef.current) toast_(t(`修改失败：${String(e)}`, `Failed: ${String(e)}`));
    } finally {
      if (aliveRef.current) setBusyId(null);
    }
  };

  const deleteOrphan = async (item: StartupItem) => {
    if (busyId !== null) return;
    if (item.needsAdmin) {
      toast_(
        t(
          '该失效残留属于所有用户系统级启动项，请先点右上角「按需提权」后再清除',
          'This system-wide orphan requires Administrator elevation (click Elevate above)',
        ),
      );
      return;
    }
    setBusyId(item.id);
    try {
      const msg = await api.deleteStartupOrphan(item.id);
      if (!aliveRef.current) return;
      setItems((prev) => prev.filter((x) => x.id !== item.id));
      toast_(isEn ? `Removed orphaned startup entry "${item.displayName || item.name}"` : msg);
    } catch (e) {
      if (aliveRef.current) toast_(t(`清除失败：${String(e)}`, `Failed to remove: ${String(e)}`));
    } finally {
      if (aliveRef.current) setBusyId(null);
    }
  };

  const deleteAllOrphans = async () => {
    if (busyId !== null) return;
    if (!confirmClearOrphans) {
      setConfirmClearOrphans(true);
      window.clearTimeout(confirmTimerRef.current);
      confirmTimerRef.current = window.setTimeout(() => setConfirmClearOrphans(false), 3500);
      return;
    }
    window.clearTimeout(confirmTimerRef.current);
    setConfirmClearOrphans(false);
    setBusyId('__clear_orphans__');
    try {
      const res = await api.deleteAllStartupOrphans();
      if (!aliveRef.current) return;
      const list = await api.listStartupItems();
      if (aliveRef.current) setItems(list);
      toast_(
        isEn
          ? res.deletedCount > 0
            ? `Removed ${res.deletedCount} orphaned startup entry${res.deletedCount > 1 ? 's' : ''}`
            : res.skippedAdminCount > 0
              ? `${res.skippedAdminCount} system-wide orphan(s) require Admin elevation`
              : 'No removable orphans found'
          : res.message,
      );
    } catch (e) {
      if (aliveRef.current) toast_(t(`批量清除失败：${String(e)}`, `Failed: ${String(e)}`));
    } finally {
      if (aliveRef.current) setBusyId(null);
    }
  };

  const disableRecommended = async () => {
    if (busyId !== null) return;
    const targets = items.filter(isCanDisable);
    if (targets.length === 0) return;
    setBusyId('__disable_rec__');
    let okCount = 0;
    let adminSkip = 0;
    try {
      for (const it of targets) {
        if (it.needsAdmin) {
          adminSkip += 1;
          continue;
        }
        try {
          await api.setStartupEnabled(it.id, false);
          okCount += 1;
        } catch {
          /* ignore single failure */
        }
      }
      if (!aliveRef.current) return;
      const list = await api.listStartupItems();
      if (aliveRef.current) setItems(list);
      if (okCount > 0 && adminSkip > 0) {
        toast_(
          t(
            `已关闭 ${okCount} 项建议可关自启软件；另有 ${adminSkip} 项需点击「按需提权」`,
            `Disabled ${okCount} startup item(s); ${adminSkip} system item(s) need Admin elevation`,
          ),
        );
      } else if (okCount > 0) {
        toast_(
          t(
            `已一键关闭 ${okCount} 项非必要开机自启软件（随时可重新打开）`,
            `Disabled ${okCount} non-essential startup item(s) (re-enable anytime)`,
          ),
        );
      } else if (adminSkip > 0) {
        toast_(
          t(
            `这 ${adminSkip} 项属于系统级启动项，请先点右上角「按需提权」`,
            `${adminSkip} system-wide item(s) require Admin elevation`,
          ),
        );
      }
    } finally {
      if (aliveRef.current) setBusyId(null);
    }
  };

  const isCanDisable = (it: StartupItem) =>
    it.enabled && !it.protected && (it.category === 'updater' || it.category === 'app' || it.duplicate || !it.targetExists);

  const filterCounts = useMemo(() => {
    const m: Record<StartupFilter, number> = {
      all: items.length,
      enabled: 0,
      can_disable: 0,
      security: 0,
      orphan: 0,
    };
    for (const it of items) {
      if (it.enabled) m.enabled += 1;
      if (isCanDisable(it)) m.can_disable += 1;
      if (it.category === 'security' || it.protected) m.security += 1;
      if (!it.targetExists || it.category === 'orphan') m.orphan += 1;
    }
    return m;
  }, [items]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter((it) => {
      if (filter === 'enabled' && !it.enabled) return false;
      if (filter === 'can_disable' && !isCanDisable(it)) return false;
      if (filter === 'security' && !(it.category === 'security' || it.protected)) return false;
      if (filter === 'orphan' && !(!it.targetExists || it.category === 'orphan')) return false;
      if (q) {
        const hit =
          it.name.toLowerCase().includes(q) ||
          (it.displayName || '').toLowerCase().includes(q) ||
          (it.exePath || '').toLowerCase().includes(q) ||
          it.command.toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [items, filter, query]);

  const openCtx = (e: React.MouseEvent, item: StartupItem) => {
    e.preventDefault();
    e.stopPropagation();
    const pad = 8;
    setCtxMenu({
      item,
      left: Math.max(pad, Math.min(e.clientX, window.innerWidth - 240 - pad)),
      top: Math.max(pad, Math.min(e.clientY, window.innerHeight - 210 - pad)),
    });
  };

  return (
    <div className="view-pad">
      <div className="view-head glass-card">
        <div className="view-head-copy">
          <h2>
            {t('开机启动项', 'Startup Manager')}
            <span className="view-stat">
              {t(`已启用 ${filterCounts.enabled} / ${items.length}`, `${filterCounts.enabled} / ${items.length} enabled`)}
            </span>
          </h2>
          <p>
            {t(
              '与 Windows 任务管理器同步的开机启动开关，帮你关掉拖慢开机的后台程序、彻底清理已卸载软件的残留项。',
              'Synced non-destructively with Windows Task Manager. Disable slow boot apps and remove broken leftovers.',
            )}
          </p>
        </div>
        <div className="view-head-acts">
          {filterCounts.can_disable > 0 ? (
            <LiquidButton
              variant="glass"
              size="sm"
              disabled={loading || busyId !== null}
              onClick={() => void disableRecommended()}
              title={t('一键关闭非核心的更新器、重复项与已卸载残留自启开关（随时可恢复）', 'Disable non-essential startup apps (re-enable anytime)')}
            >
              {busyId === '__disable_rec__'
                ? t('关闭中…', 'Disabling…')
                : t(`一键关闭建议项 (${filterCounts.can_disable})`, `Disable Suggested (${filterCounts.can_disable})`)}
            </LiquidButton>
          ) : null}
          {filterCounts.orphan > 0 ? (
            <LiquidButton
              variant="danger"
              size="sm"
              disabled={loading || busyId !== null}
              onClick={() => void deleteAllOrphans()}
              title={t('从启动项列表与系统登记表中彻底移除程序已不存在的失效残留', 'Remove orphaned entries whose executable no longer exists')}
            >
              {busyId === '__clear_orphans__'
                ? t('清除中…', 'Removing…')
                : confirmClearOrphans
                  ? t(`再次点击确认清除 (${filterCounts.orphan})`, `Click again to confirm (${filterCounts.orphan})`)
                  : t(`一键清除失效残留 (${filterCounts.orphan})`, `Remove Orphans (${filterCounts.orphan})`)}
            </LiquidButton>
          ) : null}
          {!isElevated && items.some((i) => i.scope === 'machine') ? (
            <LiquidButton
              variant="glass"
              size="sm"
              onClick={() => void relaunchAdmin()}
              title={t('仅用于修改系统级开机启动项；文件删除引擎依然硬封死 C:\\Windows', 'Elevate only to toggle system-wide startup entries; OS file redlines remain locked')}
            >
              <Icon name="shield" />
              {t('按需提权', 'Elevate')}
            </LiquidButton>
          ) : null}
          <LiquidButton variant="glass" size="sm" onClick={load} disabled={loading || busyId !== null}>
            <Icon name="refresh" />
            {loading ? t('刷新中…', 'Refreshing…') : t('刷新', 'Refresh')}
          </LiquidButton>
        </div>
      </div>

      <div className="glass-card filter-bar-card">
        <div className="deep-group-pills">
          {startupFilters
            .filter((f) => f.id === 'all' || f.id === 'enabled' || filterCounts[f.id] > 0)
            .map((f) => (
              <button
                key={f.id}
                type="button"
                className={`deep-gpill ${filter === f.id ? 'on' : ''}`}
                onClick={() => setFilter(f.id)}
              >
                <span>{f.label}</span>
                <em>{filterCounts[f.id]}</em>
              </button>
            ))}
        </div>
        <div className="search-pill glass-card">
          <Icon name="search" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('搜索开机自启软件名称或路径…', 'Search startup item or path…')}
          />
          {query ? (
            <button type="button" className="boost-clr" onClick={() => setQuery('')}>
              <Icon name="close" />
            </button>
          ) : null}
        </div>
      </div>

      {loading && items.length === 0 ? (
        <div className="empty-glass glass-card">
          <span className="spin" />
          <b>{t('正在检查开机自启软件…', 'Checking startup entries…')}</b>
        </div>
      ) : visible.length === 0 ? (
        <div className="empty-glass glass-card">
          <b>{t('没有找到匹配的启动项', 'No matching startup entries')}</b>
          <p>{t('可以清空搜索词或切换上方分类查看全部开机自启项。', 'Clear search or switch filters above.')}</p>
        </div>
      ) : (
        <div className="list-stack">
          {visible.map((it) => {
            const title = (it.displayName || it.name).trim();
            const showRawKey = title.toLowerCase() !== it.name.trim().toLowerCase();
            const rawCmd = (it.command || '').trim();
            const exePath =
              (it.exePath || '').trim() ||
              (() => {
                const qm = rawCmd.match(/^"([^"]+)"/);
                return qm
                  ? qm[1]
                  : (rawCmd.split(/\s+(?=[-/])/)[0] || rawCmd).replace(/^"|"$/g, '');
              })();
            const parts = exePath.replace(/\//g, '\\').split('\\').filter(Boolean);
            const exeBase = parts[parts.length - 1] || rawCmd;
            const parentHint =
              parts.length >= 3
                ? parts.slice(Math.max(0, parts.length - 3), parts.length - 1).join(' / ')
                : '';
            const catMeta = getStartupCatLabel(it.category || 'app', t);
            const hasLocalPath = /^[a-zA-Z]:[\\/]/.test(exePath.trim());
            const isOrphan = !it.targetExists || it.category === 'orphan';
            const impactText = locStartupHint(it, isEn).trim();
            const techMeta = parentHint
              ? `${exeBase} · ${parentHint}${showRawKey ? ` · ${it.name}` : ''}`
              : `${exeBase}${showRawKey ? ` · ${it.name}` : ''}`;
            const friendlySummary = isOrphan
              ? impactText || t(`程序文件已不存在（${exeBase}），可放心彻底清除`, `Executable missing (${exeBase}); safe to remove`)
              : it.protected && it.protectedReason
                ? locStartupProtectedReason(it.protectedReason, isEn)
                : impactText || techMeta;

            return (
              <div
                className="app-row glass-card"
                key={it.id}
                onContextMenu={(e) => openCtx(e, it)}
                title={t(
                  `登记位置：${it.location}\n登记键名：${it.name}\n完整命令：${it.command}\n右键可打开程序目录`,
                  `Location: ${it.location}\nKey: ${it.name}\nCommand: ${it.command}\nRight-click for more options`,
                )}
              >
                {it.iconData ? (
                  <span className="boost-ico img app-list-ico" aria-hidden="true">
                    <img src={it.iconData} alt="" loading="lazy" />
                  </span>
                ) : (
                  <span
                    className="boost-ico app-list-ico"
                    style={{ background: hashColor(title, palette) }}
                    aria-hidden="true"
                  >
                    {monogramOf(title)}
                  </span>
                )}
                <div className="app-row-main">
                  <div className="app-row-title">
                    <b>{title}</b>
                    <em className={catMeta.cls}>{catMeta.label}</em>
                    {it.duplicate ? <em className="pill-warn">{t('重复启动项', 'Duplicate')}</em> : null}
                    {it.protected ? <em className="pill-ok">{t('系统保护', 'Protected')}</em> : null}
                    {it.scope === 'machine' ? (
                      <em className={it.needsAdmin ? 'pill-warn' : 'pill-muted'}>
                        {it.needsAdmin ? t('所有用户 · 需授权', 'All Users · Admin') : t('所有用户', 'All Users')}
                      </em>
                    ) : null}
                    {it.kind === 'folder' ? <em className="pill-muted">{t('启动文件夹', 'Startup Folder')}</em> : null}
                  </div>
                  <div className="app-row-why">{friendlySummary}</div>
                  {!isOrphan && impactText ? (
                    <div className="startup-sub-meta">{techMeta}</div>
                  ) : null}
                </div>
                <div className="app-row-right horizontal">
                  {hasLocalPath && it.targetExists ? (
                    <button
                      type="button"
                      className="mini-glass"
                      onClick={() => api.openInExplorer(exePath).catch((e) => toast_(String(e)))}
                      title={t('打开程序所在文件夹', 'Open executable folder')}
                    >
                      {t('定位', 'Locate')}
                    </button>
                  ) : null}
                  {aiConnected ? (
                    <button
                      type="button"
                      className="mini-glass"
                      onClick={() =>
                        sendChat(
                          t(
                            `开机启动项「${title}」（键名：${it.name}，路径：${exePath || it.command}）是干什么的？关掉会影响平时使用吗？`,
                            `What is the startup entry "${title}" (key: ${it.name}, path: ${exePath || it.command}), and is it safe to disable?`,
                          ),
                        )
                      }
                    >
                      {t('问 AI', 'Ask AI')}
                    </button>
                  ) : null}
                  {it.protected ? (
                    <span
                      className="startup-lock-pill"
                      title={
                        locStartupProtectedReason(it.protectedReason, isEn) ||
                        t('系统安全或核心驱动组件，默认受保护', 'System security or driver entry (protected)')
                      }
                    >
                      <Icon name="shield" />
                      {t('受保护', 'Protected')}
                    </span>
                  ) : isOrphan ? (
                    <>
                      {it.enabled ? (
                        <LiquidSwitch
                          checked={it.enabled}
                          disabled={busyId !== null}
                          label={t(`切换 ${title}`, `Toggle ${title}`)}
                          onChange={(v) => toggle(it, v)}
                        />
                      ) : null}
                      <button
                        type="button"
                        className="mini-danger"
                        disabled={busyId !== null}
                        onClick={() => void deleteOrphan(it)}
                        title={
                          it.needsAdmin
                            ? t('系统级失效残留，点击右上角「按需提权」后可彻底移除', 'System-wide orphan — click Elevate above to remove')
                            : t('彻底清除该已卸载软件残留的无效启动项', 'Remove this orphaned startup entry')
                        }
                      >
                        {busyId === it.id
                          ? t('清除中…', 'Removing…')
                          : it.needsAdmin
                            ? t('需提权清除', 'Needs Admin')
                            : t('清除残留', 'Remove')}
                      </button>
                    </>
                  ) : (
                    <LiquidSwitch
                      checked={it.enabled}
                      disabled={busyId !== null}
                      label={t(`切换 ${title}`, `Toggle ${title}`)}
                      onChange={(v) => toggle(it, v)}
                    />
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {ctxMenu ? (
        <div
          className="ctx-menu"
          role="menu"
          style={{ left: ctxMenu.left, top: ctxMenu.top }}
          onClick={(e) => e.stopPropagation()}
        >
          {/^[a-zA-Z]:[\\/]/.test((ctxMenu.item.exePath || '').trim()) && ctxMenu.item.targetExists ? (
            <button
              type="button"
              role="menuitem"
              className="ctx-item"
              onClick={() => {
                const p = ctxMenu.item.exePath || '';
                setCtxMenu(null);
                api.openInExplorer(p).catch((e) => toast_(String(e)));
              }}
            >
              <Icon name="folder" />
              <span>{t('打开程序所在位置', 'Open Program Folder')}</span>
            </button>
          ) : null}
          <button
            type="button"
            role="menuitem"
            className="ctx-item"
            onClick={() => {
              const p = ctxMenu.item.exePath || ctxMenu.item.command;
              setCtxMenu(null);
              navigator.clipboard
                .writeText(p)
                .then(() => toast_(t('已复制启动路径', 'Copied startup command')))
                .catch(() => toast_(t('复制失败', 'Copy failed')));
            }}
          >
            <Icon name="copy" />
            <span>{t('复制启动命令/路径', 'Copy Startup Command')}</span>
          </button>
          <div className="ctx-sep" />
          <button
            type="button"
            role="menuitem"
            className="ctx-item"
            onClick={() => {
              const it = ctxMenu.item;
              setCtxMenu(null);
              sendChat(
                t(
                  `开机启动项「${it.displayName || it.name}」（路径：${it.exePath || it.command}）是干什么的？平时关掉会有什么影响？`,
                  `What does startup entry "${it.displayName || it.name}" (${it.exePath || it.command}) do, and is it safe to disable?`,
                ),
              );
            }}
          >
            <Icon name="spark" />
            <span>{t('问 AI 能不能关', 'Ask AI if Safe to Disable')}</span>
          </button>
          {(!ctxMenu.item.targetExists || ctxMenu.item.category === 'orphan') && !ctxMenu.item.protected ? (
            <>
              <div className="ctx-sep" />
              <button
                type="button"
                role="menuitem"
                className="ctx-item danger"
                onClick={() => {
                  const it = ctxMenu.item;
                  setCtxMenu(null);
                  void deleteOrphan(it);
                }}
              >
                <Icon name="trash" />
                <span>{t('彻底清除该失效残留', 'Remove Orphaned Entry')}</span>
              </button>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
