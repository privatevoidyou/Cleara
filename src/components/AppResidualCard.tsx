import { useCallback, useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { api } from '../api';
import { tx, useI18n } from '../lib/i18n';
import { locResidualKind } from '../lib/localizeData';
import { resolveActiveProvider, useStore } from '../state/store';
import { fmtBytes, type AppInfo, type AppResidualDir } from '../types';
import { Icon } from './Icons';
import { LiquidButton } from './LiquidKit';

export function AppResidualCard({
  app,
  apps,
  onReloadApps,
  onDismiss,
}: {
  app: AppInfo;
  apps: AppInfo[];
  onReloadApps: () => void;
  onDismiss: () => void;
}) {
  const { t, isEn } = useI18n();
  const { settings, agents, sendChat, toast_, refreshDisks, loadCleanStats } = useStore(
    useShallow((s) => ({
      settings: s.settings,
      agents: s.agents,
      sendChat: s.sendChat,
      toast_: s.toast_,
      refreshDisks: s.refreshDisks,
      loadCleanStats: s.loadCleanStats,
    })),
  );
  const aiConnected = resolveActiveProvider(settings, agents).connected;

  const [phase, setPhase] = useState<'waiting' | 'scanning' | 'found' | 'clean' | 'done'>('waiting');
  const [residuals, setResiduals] = useState<AppResidualDir[]>([]);
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const [deleteMode, setDeleteMode] = useState<'recycle' | 'permanent'>('recycle');
  const [cleaning, setCleaning] = useState(false);
  const [doneMsg, setDoneMsg] = useState('');
  const autoScannedRef = useRef(false);

  const runScan = useCallback(async () => {
    setPhase('scanning');
    try {
      const list = await api.scanAppResiduals(app.name, app.publisher || '', app.location || '');
      setResiduals(list);
      const nextChecked: Record<string, boolean> = {};
      for (const r of list) nextChecked[r.id] = true;
      setChecked(nextChecked);
      setPhase(list.length > 0 ? 'found' : 'clean');
    } catch (e) {
      toast_(tx(`扫描残留目录失败：${String(e)}`, `Residual scan failed: ${String(e)}`));
      setPhase('waiting');
    }
  }, [app.location, app.name, app.publisher, toast_]);

  useEffect(() => {
    autoScannedRef.current = false;
    setPhase('waiting');
    setResiduals([]);
    setChecked({});
    setDoneMsg('');
  }, [app.id]);

  useEffect(() => {
    if (autoScannedRef.current) return;
    const stillInstalled = apps.some((a) => a.id === app.id);
    if (!stillInstalled && apps.length > 0) {
      autoScannedRef.current = true;
      void runScan();
    }
  }, [apps, app.id, runScan]);

  const selectedDirs = residuals.filter((r) => checked[r.id]);
  const selectedBytes = selectedDirs.reduce((sum, r) => sum + r.sizeBytes, 0);

  const handleClean = async () => {
    if (cleaning || selectedDirs.length === 0) return;
    setCleaning(true);
    try {
      const res = await api.cleanAppResiduals(
        selectedDirs.map((d) => d.path),
        deleteMode,
        app.name,
      );
      const msg = isEn
        ? res.deletedFiles > 0
          ? `${res.deleteMode === 'recycle' ? 'Moved to Recycle Bin' : 'Freed'} ${fmtBytes(res.freedBytes)} (${res.deletedFiles.toLocaleString()} files)`
          : 'Leftover folders cleaned'
        : res.message;
      setDoneMsg(msg);
      setPhase('done');
      void refreshDisks();
      void loadCleanStats();
      toast_(
        msg,
        res.deleteMode === 'recycle' && res.deletedFiles > 0
          ? {
              label: t('打开回收站', 'Open Recycle Bin'),
              onClick: () => {
                api
                  .openRecycleBin()
                  .catch((err) => toast_(t(`打开失败：${String(err)}`, `Failed to open: ${String(err)}`)));
              },
            }
          : undefined,
      );
    } catch (e) {
      toast_(t(`清理残留失败：${String(e)}`, `Failed to clean leftovers: ${String(e)}`));
    } finally {
      setCleaning(false);
    }
  };

  return (
    <div className="residual-card glass-card">
      <div className="residual-head">
        <div className="residual-copy">
          <b>
            {phase === 'scanning'
              ? t(`正在检查「${app.name}」的磁盘残留目录…`, `Scanning leftover folders for "${app.name}"…`)
              : phase === 'found'
                ? t(
                    `发现「${app.name}」遗留了 ${residuals.length} 个残留目录`,
                    `Found ${residuals.length} leftover folder${residuals.length > 1 ? 's' : ''} for "${app.name}"`,
                  )
                : phase === 'clean'
                  ? t(`「${app.name}」卸载得很干净，没有发现磁盘残留`, `"${app.name}" uninstalled cleanly — no leftover folders found`)
                  : phase === 'done'
                    ? t(`已完成「${app.name}」的残留清理`, `Finished cleaning leftovers for "${app.name}"`)
                    : t(`已启动「${app.name}」官方卸载向导`, `Launched official uninstaller for "${app.name}"`)}
          </b>
          <span>
            {phase === 'waiting'
              ? t(
                  '卸载向导走完后，切回这里会自动追扫残留文件夹，也可以现在手动点一下「卸载完了，扫残留」。',
                  'After the uninstaller finishes, return here to auto-scan leftover folders — or click "Scan Leftovers" below.',
                )
              : phase === 'scanning'
                ? t(
                    '仅精准核对原安装目录及同名软件缓存目录，绝不波及其他仍在使用的软件…',
                    'Checking exact install & app-specific cache folders while excluding active apps…',
                  )
                : phase === 'found'
                  ? t(
                      '已确认当前没有其他在用软件占用这些目录；默认移入回收站，随时可反悔还原。',
                      'Verified no active app uses these folders; moves to Recycle Bin by default so you can restore anytime.',
                    )
                  : phase === 'clean'
                    ? t('原安装目录与常见软件缓存目录均已清空，无需额外处理。', 'Original install and cache folders are already empty.')
                    : doneMsg}
          </span>
        </div>

        <div className="app-row-btns">
          {phase === 'waiting' ? (
            <>
              <LiquidButton
                variant="primary"
                size="sm"
                onClick={() => {
                  onReloadApps();
                  void runScan();
                }}
              >
                <Icon name="search" />
                {t('卸载完了，扫残留', 'Scan Leftovers')}
              </LiquidButton>
              <LiquidButton variant="glass" size="sm" onClick={onReloadApps}>
                {t('刷新列表', 'Refresh')}
              </LiquidButton>
            </>
          ) : phase === 'found' ? (
            <LiquidButton variant="glass" size="sm" onClick={() => void runScan()} disabled={cleaning}>
              {t('重新检查', 'Rescan')}
            </LiquidButton>
          ) : null}

          {aiConnected && phase !== 'scanning' ? (
            <button
              type="button"
              className="mini-glass"
              onClick={() => {
                if (phase === 'found' && residuals.length > 0) {
                  const summary = residuals
                    .slice(0, 8)
                    .map(
                      (r) =>
                        `- ${r.path}（${locResidualKind(r, isEn)}，${r.sizeText}${
                          r.files > 0 ? `，${r.files} 个文件` : ''
                        }）`,
                    )
                    .join('\n');
                  sendChat(
                    t(
                      `我刚卸载了「${app.name}」（厂商：${app.publisher || '未知'}），Cleara 追扫出以下 ${residuals.length} 个疑似残留目录，请帮我逐项判断哪些可以放心删、哪些可能留着个人设置/存档需要留意，确认安全可删的也可以顺带放入左侧「AI 推荐」：\n${summary}`,
                      `I just uninstalled "${app.name}" (publisher: ${app.publisher || 'unknown'}). Cleara found ${residuals.length} leftover folder(s). Please review each one in plain English — tell me what is safe to delete vs may hold user settings/saves, and queue safe ones into AI Picks:\n${summary}`,
                    ),
                  );
                } else {
                  sendChat(
                    t(
                      `我刚卸载了「${app.name}」（厂商：${app.publisher || '未知'}），请帮我再查一下 C 盘还有没有隐藏的残留缓存目录，安全可删的放到左侧「AI 推荐」。`,
                      `I just uninstalled "${app.name}" (publisher: ${app.publisher || 'unknown'}). Check my C: drive for any hidden leftover cache folders and add safe ones to AI Picks.`,
                    ),
                  );
                }
              }}
            >
              {phase === 'found' && residuals.length > 0
                ? t('交给 AI 逐项核对', 'Review with AI')
                : t('让 AI 复查', 'Ask AI')}
            </button>
          ) : null}

          <button
            type="button"
            className="boost-clr"
            aria-label={t('收起提示', 'Dismiss')}
            title={t('收起提示', 'Dismiss')}
            onClick={onDismiss}
          >
            <Icon name="close" />
          </button>
        </div>
      </div>

      {phase === 'found' && residuals.length > 0 ? (
        <div className="residual-body">
          <div className="residual-list">
            {residuals.map((r) => {
              const on = !!checked[r.id];
              return (
                <div className={`residual-row ${on ? 'on' : ''}`} key={r.id}>
                  <button
                    type="button"
                    className="cb-hit"
                    disabled={cleaning}
                    aria-label={t(`勾选 ${r.path}`, `Select ${r.path}`)}
                    aria-pressed={on}
                    onClick={() => setChecked((prev) => ({ ...prev, [r.id]: !prev[r.id] }))}
                  >
                    <span className={`cb ${on ? 'checked' : ''}`}>
                      <Icon name="check" />
                    </span>
                  </button>
                  <div className="residual-meta">
                    <div className="residual-title">
                      <span className="pill-warn">{locResidualKind(r, isEn)}</span>
                      <b>{r.sizeText}</b>
                      {r.files > 0 ? (
                        <em>{t(`${r.files.toLocaleString()} 个文件`, `${r.files.toLocaleString()} files`)}</em>
                      ) : null}
                    </div>
                    <code className="residual-path">{r.path}</code>
                  </div>
                  <div className="app-row-btns">
                    {aiConnected ? (
                      <button
                        type="button"
                        className="mini-glass"
                        onClick={() =>
                          sendChat(
                            t(
                              `我刚卸载了「${app.name}」，这是追扫出的残留目录「${r.path}」（${r.sizeText}），请帮我看看里面是什么、删掉安不安全？`,
                              `I just uninstalled "${app.name}". Please inspect leftover folder "${r.path}" (${r.sizeText}) and tell me if it is safe to delete.`,
                            ),
                          )
                        }
                      >
                        {t('问 AI', 'Ask AI')}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className="mini-glass"
                      onClick={() => api.openInExplorer(r.path).catch((e) => toast_(String(e)))}
                      title={t('在资源管理器中核对内容', 'Inspect folder in Explorer')}
                    >
                      {t('打开', 'Open')}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="residual-foot">
            <label className="residual-mode">
              <input
                type="checkbox"
                checked={deleteMode === 'permanent'}
                disabled={cleaning}
                onChange={(e) => setDeleteMode(e.target.checked ? 'permanent' : 'recycle')}
              />
              <span>
                {t(
                  '改为彻底删除（不经过回收站，直接腾出空间）',
                  'Delete permanently (skip Recycle Bin)',
                )}
              </span>
            </label>
            <LiquidButton
              variant="primary"
              size="sm"
              disabled={cleaning || selectedDirs.length === 0}
              onClick={() => void handleClean()}
            >
              <Icon name="trash" />
              {cleaning
                ? t('正在清理残留…', 'Cleaning…')
                : deleteMode === 'recycle'
                  ? t(
                      `移入回收站清理${selectedBytes > 0 ? `（${fmtBytes(selectedBytes)}）` : ''}`,
                      `Move to Bin${selectedBytes > 0 ? ` (${fmtBytes(selectedBytes)})` : ''}`,
                    )
                  : t(
                      `彻底清理所选${selectedBytes > 0 ? `（${fmtBytes(selectedBytes)}）` : ''}`,
                      `Delete Permanently${selectedBytes > 0 ? ` (${fmtBytes(selectedBytes)})` : ''}`,
                    )}
            </LiquidButton>
          </div>
        </div>
      ) : null}
    </div>
  );
}
