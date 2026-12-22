import { useEffect, useState } from 'react';
import { api } from '../api';
import { useStore } from '../state/store';
import type { UninstallLeftover } from '../types';
import { Icon } from './Icons';
import { LiquidButton } from './LiquidKit';

/** 一键清理页的「已卸载软件残留记录」可清理面板（严格核验目录与卸载程序均不存在后安全移除） */
export function LeftoversPanel({ count }: { count: number }) {
  const isElevated = useStore((s) => s.isElevated);
  const relaunchAdmin = useStore((s) => s.relaunchAdmin);
  const syncUninstallLeftovers = useStore((s) => s.syncUninstallLeftovers);
  const toast_ = useStore((s) => s.toast_);

  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [items, setItems] = useState<UninstallLeftover[] | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  useEffect(() => {
    if (!open || items !== null) return;
    let alive = true;
    setLoading(true);
    api
      .listUninstallLeftovers()
      .then((list) => {
        if (!alive) return;
        setItems(list);
        syncUninstallLeftovers(list);
      })
      .catch((e) => {
        if (!alive) return;
        setItems([]);
        toast_(`读取卸载残留失败：${String(e)}`);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [open, items, syncUninstallLeftovers, toast_]);

  const handleClean = async (ids: string[], key: string) => {
    if (busyId !== null) return;
    setBusyId(key);
    try {
      const res = await api.cleanUninstallLeftovers(ids);
      setItems(res.remaining);
      syncUninstallLeftovers(res.remaining);
      toast_(res.message);
    } catch (e) {
      toast_(`清理残留失败：${String(e)}`);
    } finally {
      setBusyId(null);
    }
  };

  const shownCount = items ? items.length : count;
  if (shownCount === 0) return null;
  const hasAdminItems = (items ?? []).some((x) => x.needsAdmin);
  const cleanableCount = items ? items.filter((x) => !x.needsAdmin).length : shownCount;

  return (
    <div className="reg-disclosure">
      <button
        type="button"
        className={`reg-disclosure-btn ${open ? 'open' : ''}`}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        <span>
          发现 {shownCount} 项已卸载软件残留记录（原目录与卸载程序均已不存在，展开可安全清除）
        </span>
        <Icon name="chev" className="reg-chev" />
      </button>

      {open ? (
        <div className="glass-sheet leftover-sheet">
          <div className="leftover-bar">
            <span className="leftover-hint">
              已排除系统组件、运行库与有效软件，仅列出确认已卸载后的孤儿安装记录
            </span>
            <div className="leftover-acts">
              {!isElevated && hasAdminItems ? (
                <LiquidButton
                  variant="glass"
                  size="sm"
                  onClick={() => void relaunchAdmin()}
                  title="系统级安装记录需要管理员权限才能移除"
                >
                  <Icon name="shield" />
                  按需提权
                </LiquidButton>
              ) : null}
              <LiquidButton
                variant="danger"
                size="sm"
                disabled={loading || busyId !== null || cleanableCount === 0}
                onClick={() => void handleClean([], '__all__')}
              >
                {busyId === '__all__'
                  ? '清除中…'
                  : cleanableCount > 0
                    ? `一键清除 (${cleanableCount})`
                    : '需提权后清除'}
              </LiquidButton>
            </div>
          </div>

          {loading ? (
            <div className="leftover-empty">正在核对失效安装记录…</div>
          ) : !items || items.length === 0 ? (
            <div className="leftover-empty">当前已无失效卸载残留记录。</div>
          ) : (
            <div className="leftover-list">
              {items.map((it) => (
                <div className="leftover-row" key={it.id}>
                  <div className="leftover-copy">
                    <div className="leftover-title">
                      <b>{it.name}</b>
                      <em className={it.needsAdmin ? 'pill-warn' : 'pill-muted'}>
                        {it.needsAdmin ? '系统级 · 需提权' : it.locationLabel}
                      </em>
                    </div>
                    <code title={it.location}>原安装目录已不存在：{it.location}</code>
                  </div>
                  {it.needsAdmin ? (
                    <button
                      type="button"
                      className="mini-glass"
                      disabled={busyId !== null}
                      onClick={() => void relaunchAdmin()}
                    >
                      提权清理
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="mini-danger"
                      disabled={busyId !== null}
                      onClick={() => void handleClean([it.id], it.id)}
                    >
                      {busyId === it.id ? '清除中…' : '清除'}
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
