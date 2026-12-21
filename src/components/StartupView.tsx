import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { useStore } from '../state/store';
import type { StartupItem } from '../types';
import { Icon } from './Icons';
import { LiquidButton, LiquidSwitch } from './LiquidKit';

export function StartupView() {
  const sendChat = useStore((s) => s.sendChat);
  const toast_ = useStore((s) => s.toast_);
  const isElevated = useStore((s) => s.isElevated);
  const relaunchAdmin = useStore((s) => s.relaunchAdmin);
  const [items, setItems] = useState<StartupItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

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
    setBusyId(item.id);
    try {
      const updated = await api.setStartupEnabled(item.id, next);
      if (!aliveRef.current) return;
      setItems((prev) => prev.map((x) => (x.id === item.id ? updated : x)));
      toast_(`已${next ? '启用' : '禁用'}「${item.name}」`);
    } catch (e) {
      if (aliveRef.current) toast_(`修改失败：${String(e)}`);
    } finally {
      if (aliveRef.current) setBusyId(null);
    }
  };

  const enabledCount = items.filter((i) => i.enabled).length;
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (i) => i.name.toLowerCase().includes(q) || i.command.toLowerCase().includes(q),
    );
  }, [items, query]);

  return (
    <div className="view-pad">
      <div className="view-head glass-card">
        <div className="view-head-copy">
          <h2>
            开机启动项
            <span className="view-stat">
              已启用 {enabledCount} / {items.length}
            </span>
          </h2>
          <p>与 Windows 任务管理器同步的无损开机启动开关，不删除原始记录，随时一键恢复。</p>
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

      <div className="search-pill glass-card">
        <Icon name="search" />
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="搜索开机自启软件名称…"
        />
      </div>

      {loading ? (
        <div className="empty-glass glass-card">
          <span className="spin" />
          <b>正在检查开机自启软件…</b>
        </div>
      ) : visible.length === 0 ? (
        <div className="empty-glass glass-card">
          <b>没有找到匹配的启动项</b>
          <p>可以清空搜索词查看全部开机自启项。</p>
        </div>
      ) : (
        <div className="list-stack">
          {visible.map((it) => {
            const rawCmd = (it.command || '').trim();
            const quotedMatch = rawCmd.match(/^"([^"]+)"/);
            const exePath = quotedMatch
              ? quotedMatch[1]
              : (rawCmd.split(/\s+(?=[-/])/)[0] || rawCmd).replace(/^"|"$/g, '');
            const parts = exePath.replace(/\//g, '\\').split('\\').filter(Boolean);
            const exeBase = parts[parts.length - 1] || rawCmd;
            const parentHint =
              parts.length >= 3
                ? parts.slice(Math.max(0, parts.length - 3), parts.length - 1).join(' / ')
                : '';
            const friendlySource =
              it.kind === 'folder' || it.location.includes('文件夹')
                ? '启动文件夹'
                : '系统登记自启';
            const friendlySummary = !it.targetExists
              ? `程序文件已不存在（${exeBase}），建议关闭`
              : parentHint
                ? `启动程序：${exeBase}（位于 ${parentHint}）`
                : `启动程序：${exeBase}`;
            return (
              <div
                className="app-row glass-card"
                key={it.id}
                title={`登记位置：${it.location}\n完整命令：${it.command}`}
              >
                <div className="app-row-main">
                  <div className="app-row-title">
                    <b>{it.name}</b>
                    <em
                      className={
                        it.scope === 'machine'
                          ? it.needsAdmin
                            ? 'pill-warn'
                            : 'pill-muted'
                          : 'pill-muted'
                      }
                    >
                      {it.scope === 'machine'
                        ? it.needsAdmin
                          ? '所有用户 · 需授权'
                          : '所有用户'
                        : '当前账号'}
                    </em>
                    <em className="pill-muted">{friendlySource}</em>
                    {!it.targetExists ? <em className="pill-bad">程序已卸载残留</em> : null}
                  </div>
                  <div className="app-row-why">{friendlySummary}</div>
                </div>
                <div className="app-row-right horizontal">
                  <button
                    type="button"
                    className="mini-glass"
                    onClick={() =>
                      sendChat(
                        `开机启动项「${it.name}」（命令：${it.command}）是干什么的？关掉会影响平时使用吗？`,
                      )
                    }
                  >
                    问 AI
                  </button>
                  <LiquidSwitch
                    checked={it.enabled}
                    disabled={busyId !== null}
                    label={`切换 ${it.name}`}
                    onChange={(v) => toggle(it, v)}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
