import { useCallback, useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { api } from '../api';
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
      toast_(`扫描残留目录失败：${String(e)}`);
      setPhase('waiting');
    }
  }, [app.location, app.name, app.publisher, toast_]);

  // 当用户换到目标软件，重置扫描状态
  useEffect(() => {
    autoScannedRef.current = false;
    setPhase('waiting');
    setResiduals([]);
    setChecked({});
    setDoneMsg('');
  }, [app.id]);

  // 监测已安装软件列表：一旦该软件已从系统卸载列表中消失，自动静默追扫磁盘残留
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
      setDoneMsg(res.message);
      setPhase('done');
      void refreshDisks();
      void loadCleanStats();
      toast_(
        res.message,
        res.deleteMode === 'recycle' && res.deletedFiles > 0
          ? {
              label: '打开回收站',
              onClick: () => {
                api.openRecycleBin().catch((err) => toast_(`打开失败：${String(err)}`));
              },
            }
          : undefined,
      );
    } catch (e) {
      toast_(`清理残留失败：${String(e)}`);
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
              ? `正在检查「${app.name}」的磁盘残留目录…`
              : phase === 'found'
                ? `发现「${app.name}」遗留了 ${residuals.length} 个残留目录`
                : phase === 'clean'
                  ? `「${app.name}」卸载得很干净，没有发现磁盘残留`
                  : phase === 'done'
                    ? `已完成「${app.name}」的残留清理`
                    : `已启动「${app.name}」官方卸载向导`}
          </b>
          <span>
            {phase === 'waiting'
              ? '卸载向导走完后，切回这里会自动追扫残留文件夹，也可以现在手动点一下「卸载完了，扫残留」。'
              : phase === 'scanning'
                ? '仅精准核对原安装目录及同名软件缓存目录，绝不波及其他仍在使用的软件…'
                : phase === 'found'
                  ? '已确认当前没有其他在用软件占用这些目录；默认移入回收站，随时可反悔还原。'
                  : phase === 'clean'
                    ? '原安装目录与常见软件缓存目录均已清空，无需额外处理。'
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
                卸载完了，扫残留
              </LiquidButton>
              <LiquidButton variant="glass" size="sm" onClick={onReloadApps}>
                刷新列表
              </LiquidButton>
            </>
          ) : phase === 'found' ? (
            <LiquidButton variant="glass" size="sm" onClick={() => void runScan()} disabled={cleaning}>
              重新检查
            </LiquidButton>
          ) : null}

          {aiConnected && phase !== 'scanning' ? (
            <button
              type="button"
              className="mini-glass"
              onClick={() =>
                sendChat(
                  `我刚卸载了「${app.name}」（厂商：${app.publisher || '未知'}），请帮我再查一下 C 盘还有没有隐藏的残留缓存目录，安全可删的放到左侧「AI 推荐」。`,
                )
              }
            >
              让 AI 复查
            </button>
          ) : null}

          <button
            type="button"
            className="boost-clr"
            aria-label="收起提示"
            title="收起提示"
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
                    aria-label={`勾选 ${r.path}`}
                    aria-pressed={on}
                    onClick={() => setChecked((prev) => ({ ...prev, [r.id]: !prev[r.id] }))}
                  >
                    <span className={`cb ${on ? 'checked' : ''}`}>
                      <Icon name="check" />
                    </span>
                  </button>
                  <div className="residual-meta">
                    <div className="residual-title">
                      <span className="pill-warn">{r.kindLabel}</span>
                      <b>{r.sizeText}</b>
                      {r.files > 0 ? <em>{r.files.toLocaleString()} 个文件</em> : null}
                    </div>
                    <code className="residual-path">{r.path}</code>
                  </div>
                  <button
                    type="button"
                    className="mini-glass"
                    onClick={() => api.openInExplorer(r.path).catch((e) => toast_(String(e)))}
                    title="在资源管理器中核对内容"
                  >
                    打开
                  </button>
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
              <span>改为彻底删除（不经过回收站，直接腾出空间）</span>
            </label>
            <LiquidButton
              variant="primary"
              size="sm"
              disabled={cleaning || selectedDirs.length === 0}
              onClick={() => void handleClean()}
            >
              <Icon name="trash" />
              {cleaning
                ? '正在清理残留…'
                : deleteMode === 'recycle'
                  ? `移入回收站清理${selectedBytes > 0 ? `（${fmtBytes(selectedBytes)}）` : ''}`
                  : `彻底清理所选${selectedBytes > 0 ? `（${fmtBytes(selectedBytes)}）` : ''}`}
            </LiquidButton>
          </div>
        </div>
      ) : null}
    </div>
  );
}
