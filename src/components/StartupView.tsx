import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { normalizeTheme, SKINS } from '../lib/skins';
import { useStore } from '../state/store';
import type { StartupItem } from '../types';
import { Icon } from './Icons';
import { LiquidButton, LiquidSwitch } from './LiquidKit';

type StartupFilter = 'all' | 'enabled' | 'can_disable' | 'security' | 'orphan';

const STARTUP_FILTERS: { id: StartupFilter; label: string }[] = [
  { id: 'all', label: '全部启动项' },
  { id: 'enabled', label: '已开启' },
  { id: 'can_disable', label: '建议可关' },
  { id: 'security', label: '安全与驱动' },
  { id: 'orphan', label: '失效残留' },
];

const STARTUP_CAT_LABEL: Record<string, { label: string; cls: string }> = {
  security: { label: '安全与驱动', cls: 'pill-ok' },
  updater: { label: '更新/后台', cls: 'pill-warn' },
  app: { label: '常用软件', cls: 'pill-muted' },
  orphan: { label: '已卸载残留', cls: 'pill-bad' },
};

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
  const theme = useStore((s) => s.theme);
  const sendChat = useStore((s) => s.sendChat);
  const toast_ = useStore((s) => s.toast_);
  const isElevated = useStore((s) => s.isElevated);
  const relaunchAdmin = useStore((s) => s.relaunchAdmin);
  const palette = SKINS[normalizeTheme(theme)].treePalette;

  const [items, setItems] = useState<StartupItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<StartupFilter>('all');
  const [query, setQuery] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ item: StartupItem; left: number; top: number } | null>(null);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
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
      if (aliveRef.current) toast_(`读取启动项失败：${String(e)}`);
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
      toast_(item.protectedReason || '系统安全或核心驱动组件，已保护不可关闭');
      return;
    }
    setBusyId(item.id);
    try {
      const updated = await api.setStartupEnabled(item.id, next);
      if (!aliveRef.current) return;
      setItems((prev) => prev.map((x) => (x.id === item.id ? updated : x)));
      toast_(`已${next ? '启用' : '禁用'}「${item.displayName || item.name}」`);
    } catch (e) {
      if (aliveRef.current) toast_(`修改失败：${String(e)}`);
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
            开机启动项
            <span className="view-stat">
              已启用 {filterCounts.enabled} / {items.length}
            </span>
          </h2>
          <p>与 Windows 任务管理器同步的无损开机启动开关，自动识别本地图标、中文程序名与重复/核心驱动保护项。</p>
        </div>
        <div className="view-head-acts">
          {!isElevated && items.some((i) => i.scope === 'machine') ? (
            <LiquidButton
              variant="glass"
              size="sm"
              onClick={() => void relaunchAdmin()}
              title="仅用于修改系统级开机启动项；文件删除引擎依然硬封死 C:\Windows"
            >
              <Icon name="shield" />
              按需提权
            </LiquidButton>
          ) : null}
          <LiquidButton variant="glass" size="sm" onClick={load} disabled={loading || busyId !== null}>
            <Icon name="refresh" />
            刷新
          </LiquidButton>
        </div>
      </div>

      <div className="glass-card filter-bar-card">
        <div className="deep-group-pills">
          {STARTUP_FILTERS.filter((f) => f.id === 'all' || f.id === 'enabled' || filterCounts[f.id] > 0).map(
            (f) => (
              <button
                key={f.id}
                type="button"
                className={`deep-gpill ${filter === f.id ? 'on' : ''}`}
                onClick={() => setFilter(f.id)}
              >
                <span>{f.label}</span>
                <em>{filterCounts[f.id]}</em>
              </button>
            ),
          )}
        </div>
        <div className="search-pill glass-card">
          <Icon name="search" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索开机自启软件名称或路径…"
          />
          {query ? (
            <button type="button" className="boost-clr" onClick={() => setQuery('')}>
              <Icon name="close" />
            </button>
          ) : null}
        </div>
      </div>

      {loading ? (
        <div className="empty-glass glass-card">
          <span className="spin" />
          <b>正在检查开机自启软件…</b>
        </div>
      ) : visible.length === 0 ? (
        <div className="empty-glass glass-card">
          <b>没有找到匹配的启动项</b>
          <p>可以清空搜索词或切换上方分类查看全部开机自启项。</p>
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
            const catMeta = STARTUP_CAT_LABEL[it.category || 'app'] ?? STARTUP_CAT_LABEL.app;
            const hasLocalPath = /^[a-zA-Z]:[\\/]/.test(exePath.trim());
            const friendlySummary = !it.targetExists
              ? `程序文件已不存在（${exeBase}），可放心关闭`
              : it.protected && it.protectedReason
                ? it.protectedReason
                : parentHint
                  ? `${exeBase}（位于 ${parentHint}）${showRawKey ? ` · 登记名 ${it.name}` : ''}`
                  : `${exeBase}${showRawKey ? ` · 登记名 ${it.name}` : ''}`;

            return (
              <div
                className="app-row glass-card"
                key={it.id}
                onContextMenu={(e) => openCtx(e, it)}
                title={`登记位置：${it.location}\n登记键名：${it.name}\n完整命令：${it.command}\n右键可打开程序目录`}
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
                    {it.duplicate ? <em className="pill-warn">重复启动项</em> : null}
                    {it.protected ? <em className="pill-ok">系统保护</em> : null}
                    {it.scope === 'machine' ? (
                      <em className={it.needsAdmin ? 'pill-warn' : 'pill-muted'}>
                        {it.needsAdmin ? '所有用户 · 需授权' : '所有用户'}
                      </em>
                    ) : null}
                    {it.kind === 'folder' ? <em className="pill-muted">启动文件夹</em> : null}
                  </div>
                  <div className="app-row-why">{friendlySummary}</div>
                </div>
                <div className="app-row-right horizontal">
                  {hasLocalPath && it.targetExists ? (
                    <button
                      type="button"
                      className="mini-glass"
                      onClick={() => api.openInExplorer(exePath).catch((e) => toast_(String(e)))}
                      title="打开程序所在文件夹"
                    >
                      定位
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="mini-glass"
                    onClick={() =>
                      sendChat(
                        `开机启动项「${title}」（键名：${it.name}，路径：${exePath || it.command}）是干什么的？关掉会影响平时使用吗？`,
                      )
                    }
                  >
                    问 AI
                  </button>
                  {it.protected ? (
                    <span
                      className="startup-lock-pill"
                      title={it.protectedReason || '系统安全或核心驱动组件，默认受保护'}
                    >
                      <Icon name="shield" />
                      受保护
                    </span>
                  ) : (
                    <LiquidSwitch
                      checked={it.enabled}
                      disabled={busyId !== null}
                      label={`切换 ${title}`}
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
              <span>打开程序所在位置</span>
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
                .then(() => toast_('已复制启动路径'))
                .catch(() => toast_('复制失败'));
            }}
          >
            <Icon name="copy" />
            <span>复制启动命令/路径</span>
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
                `开机启动项「${it.displayName || it.name}」（路径：${it.exePath || it.command}）是干什么的？平时关掉会有什么影响？`,
              );
            }}
          >
            <Icon name="spark" />
            <span>问 AI 能不能关</span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
