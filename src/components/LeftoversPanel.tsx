import { useEffect, useState } from 'react';
import { api } from '../api';
import { tx, useI18n } from '../lib/i18n';
import { useStore } from '../state/store';
import type { UninstallLeftover } from '../types';
import { Icon } from './Icons';
import { LiquidButton } from './LiquidKit';

/** 一键清理页的「已卸载软件残留记录」可清理面板（严格核验目录与卸载程序均不存在后安全移除） */
export function LeftoversPanel({ count }: { count: number }) {
  const { t, isEn } = useI18n();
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
        toast_(tx(`读取卸载残留失败：${String(e)}`, `Failed to load leftovers: ${String(e)}`));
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
      toast_(
        isEn
          ? res.deletedCount > 0
            ? `Removed ${res.deletedCount} leftover uninstall record${res.deletedCount > 1 ? 's' : ''}`
            : res.skippedAdminCount > 0
              ? `${res.skippedAdminCount} system-wide record(s) require Administrator elevation`
              : 'No removable records found'
          : res.message,
      );
    } catch (e) {
      toast_(t(`清理残留失败：${String(e)}`, `Failed to remove leftovers: ${String(e)}`));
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
          {t(
            `发现 ${shownCount} 项已卸载软件残留记录（原目录与卸载程序均已不存在，展开可安全清除）`,
            `Found ${shownCount} orphaned uninstall record${shownCount > 1 ? 's' : ''} (folder & uninstaller missing — expand to remove)`,
          )}
        </span>
        <Icon name="chev" className="reg-chev" />
      </button>

      {open ? (
        <div className="glass-sheet leftover-sheet">
          <div className="leftover-bar">
            <span className="leftover-hint">
              {t(
                '已排除系统组件、运行库与有效软件，仅列出确认已卸载后的孤儿安装记录',
                'System components, runtimes, and active apps are excluded; only verified orphaned records are listed.',
              )}
            </span>
            <div className="leftover-acts">
              {!isElevated && hasAdminItems ? (
                <LiquidButton
                  variant="glass"
                  size="sm"
                  onClick={() => void relaunchAdmin()}
                  title={t('系统级安装记录需要管理员权限才能移除', 'System-wide records require Administrator permission')}
                >
                  <Icon name="shield" />
                  {t('按需提权', 'Elevate')}
                </LiquidButton>
              ) : null}
              <LiquidButton
                variant="danger"
                size="sm"
                disabled={loading || busyId !== null || cleanableCount === 0}
                onClick={() => void handleClean([], '__all__')}
              >
                {busyId === '__all__'
                  ? t('清除中…', 'Removing…')
                  : cleanableCount > 0
                    ? t(`一键清除 (${cleanableCount})`, `Remove All (${cleanableCount})`)
                    : t('需提权后清除', 'Admin Required')}
              </LiquidButton>
            </div>
          </div>

          {loading ? (
            <div className="leftover-empty">{t('正在核对失效安装记录…', 'Checking orphaned uninstall records…')}</div>
          ) : !items || items.length === 0 ? (
            <div className="leftover-empty">{t('当前已无失效卸载残留记录。', 'No orphaned uninstall records remaining.')}</div>
          ) : (
            <div className="leftover-list">
              {items.map((it) => (
                <div className="leftover-row" key={it.id}>
                  <div className="leftover-copy">
                    <div className="leftover-title">
                      <b>{it.name}</b>
                      <em className={it.needsAdmin ? 'pill-warn' : 'pill-muted'}>
                        {it.needsAdmin ? t('系统级 · 需提权', 'System · Admin') : it.locationLabel}
                      </em>
                    </div>
                    <code title={it.location}>
                      {t('原安装目录已不存在：', 'Original folder missing: ')}
                      {it.location}
                    </code>
                  </div>
                  {it.needsAdmin ? (
                    <button
                      type="button"
                      className="mini-glass"
                      disabled={busyId !== null}
                      onClick={() => void relaunchAdmin()}
                    >
                      {t('提权清理', 'Elevate')}
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="mini-danger"
                      disabled={busyId !== null}
                      onClick={() => void handleClean([it.id], it.id)}
                    >
                      {busyId === it.id ? t('清除中…', 'Removing…') : t('清除', 'Remove')}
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
