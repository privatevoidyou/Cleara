import { useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useStore } from '../state/store';
import { fmtBytes } from '../types';
import { Icon } from './Icons';
import { LiquidButton } from './LiquidKit';

/** 勾选大文件 / AI 推荐 / 谨慎项 / 聊天媒体 / 回收站 / 自定义规则时弹出的高警示确认窗；把知情选择权清晰交给用户 */
export function ConfirmSheet() {
  const {
    sheet,
    plan,
    pendingQueuedItems,
    cleaning,
    planning,
    error,
    setSheet,
    startClean,
    replanPendingAsRecycle,
  } = useStore(
    useShallow((s) => ({
      sheet: s.sheet,
      plan: s.plan,
      pendingQueuedItems: s.pendingQueuedItems,
      cleaning: s.cleaning,
      planning: s.planning,
      error: s.error,
      setSheet: s.setSheet,
      startClean: s.startClean,
      replanPendingAsRecycle: s.replanPendingAsRecycle,
    })),
  );
  const [ack, setAck] = useState(false);

  useEffect(() => {
    if (sheet) setAck(false);
  }, [sheet, plan?.planId]);

  useEffect(() => {
    if (!sheet || cleaning) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSheet(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sheet, cleaning, setSheet]);

  if (!sheet || !plan || cleaning) return null;

  const permanent = plan.deleteMode === 'permanent';
  const bigCount = plan.bigCount;
  const mediaCount = plan.mediaCount ?? 0;

  const targetList = (pendingQueuedItems ?? []).map((it) => ({
    id: it.id,
    name: it.name,
    path: it.path,
    why: it.why,
    cat: it.cat,
    risk: it.risk,
    highlight:
      it.id === 'sys_recycle' ||
      it.cat === 'agent' ||
      it.cat === 'big' ||
      it.cat === 'deep_media' ||
      it.risk === 'caution' ||
      !it.defaultOn,
  }));
  const rawHasRecycle = targetList.some((it) => it.id === 'sys_recycle');
  const recycleBlockedByMode =
    rawHasRecycle && !permanent && targetList.some((it) => it.id !== 'sys_recycle');
  const hasRecycleBin = rawHasRecycle && !recycleBlockedByMode;
  const hasAgentOrCaution = targetList.some((it) => it.cat === 'agent' || it.risk === 'caution');
  const shownTargets = targetList.filter(
    (it) => it.highlight && !(recycleBlockedByMode && it.id === 'sys_recycle'),
  );
  const needAck =
    plan.requiresAck || bigCount > 0 || mediaCount > 0 || hasRecycleBin || hasAgentOrCaution;

  return (
    <div className="sheet on" onClick={() => setSheet(false)}>
      <div
        className="panel popover-surface"
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="panel-head">
          <h3>即将清理 {fmtBytes(plan.bytes)}</h3>
          <div className="sub">
            共 {plan.files.toLocaleString()} 个文件 ·{' '}
            {hasRecycleBin
              ? '清空回收站（不可还原）'
              : permanent
                ? '彻底删除并立即释放空间'
                : '移入回收站'}
          </div>
        </div>

        <div className="panel-body">
          <div className="summary">
            <div>
              <span>预计释放</span>
              <b>{fmtBytes(plan.bytes)}</b>
            </div>
            <div>
              <span>涉及文件</span>
              <b>{plan.files.toLocaleString()} 个</b>
            </div>
            <div>
              <span>安全边界</span>
              <b>不碰 Windows 系统与个人文档</b>
            </div>
          </div>

          {shownTargets.length > 0 ? (
            <div className="sheet-targets">
              <div className="sheet-targets-head">
                请逐项核对用途与影响（共 {shownTargets.length} 项 · 删除选择权完全由你决定）
              </div>
              <ul>
                {shownTargets.slice(0, 10).map((it) => (
                  <li key={`${it.id}-${it.path}`}>
                    <b>{it.name}</b>
                    {it.why ? <span className="sheet-target-why">{it.why}</span> : null}
                    {it.path ? <code title={it.path}>{it.path}</code> : null}
                  </li>
                ))}
                {shownTargets.length > 10 ? (
                  <li className="more">另有 {shownTargets.length - 10} 项未展开…</li>
                ) : null}
              </ul>
            </div>
          ) : null}

          <ul className="sheet-list">
            {hasRecycleBin ? (
              <li className="warn">
                <Icon name="warn" />
                <span>
                  本次包含<b>清空系统回收站</b>，将永久移除当前所有磁盘回收站中的全部文件（含刚才新放入的），<b>无法恢复</b>。
                </span>
              </li>
            ) : permanent ? (
              <li className="warn">
                <Icon name="warn" />
                <span>
                  当前为<b>彻底删除</b>模式，删除后立即释放空间且<b>无法从回收站还原</b>。
                  {hasAgentOrCaution || bigCount > 0 || mediaCount > 0 ? (
                    <>
                      {' '}
                      <button
                        type="button"
                        className="inline-link"
                        disabled={planning}
                        onClick={() => void replanPendingAsRecycle()}
                      >
                        改用移入回收站（可后悔找回）→
                      </button>
                    </>
                  ) : null}
                </span>
              </li>
            ) : (
              <li>
                <Icon name="check" />
                <span>
                  文件将<b>移入系统回收站</b>，确认无误后再清空，随时可以后悔还原。
                  {recycleBlockedByMode
                    ? '（为保护本次移入的可找回文件，系统回收站本次不会一并清空）'
                    : ''}
                </span>
              </li>
            )}
            {mediaCount > 0 ? (
              <li className="warn">
                <Icon name="shield" />
                <span>
                  本次包含 <b>{mediaCount}</b> 项聊天图片/视频/接收文件或 AI 历史记忆；核心数据库与登录凭据已硬锁定绝不删除。
                </span>
              </li>
            ) : null}
            <li>
              <Icon name="check" />
              <span>已硬封死 C:\Windows、Windows 内置组件与 SSH/DPAPI 凭据；占用文件自动跳过，绝不导致蓝屏。</span>
            </li>
            {plan.blocked.length > 0 ? (
              <li className="warn">
                <Icon name="shield" />
                <span>
                  已有 <b>{plan.blocked.length}</b> 项被安全策略拦截跳过：{plan.blocked[0][1]}
                  {plan.blocked.length > 1 ? ` 等 ${plan.blocked.length} 项` : ''}
                </span>
              </li>
            ) : null}
            {plan.unsupported.length > 0 ? (
              <li>
                <Icon name="info" />
                <span>另有 {plan.unsupported.length} 项仅作展示，本次不会改动。</span>
              </li>
            ) : null}
          </ul>

          {needAck ? (
            <button type="button" className={`ack ${ack ? 'on' : ''}`} onClick={() => setAck((v) => !v)}>
              <span className="ack-box">
                <Icon name="check" />
              </span>
              <span>
                {hasRecycleBin ? (
                  <>我确认永久清空系统回收站中的全部文件，且不需要从中恢复任何数据。</>
                ) : mediaCount > 0 ? (
                  <>
                    我已核对上方 <b>{mediaCount}</b> 项聊天媒体/历史记录
                    {bigCount > 0 ? `及 ${bigCount} 项大文件/旧安装包` : ''}的用途与影响，确认执行
                    {permanent ? '彻底删除' : '移入回收站'}。
                  </>
                ) : bigCount > 0 ? (
                  <>
                    我确认删除 <b>{bigCount}</b> 个大文件或旧安装包，已核对用途与影响。
                  </>
                ) : (
                  <>我已看清上方每一项的用途说明与路径，确认自愿执行{permanent ? '彻底删除' : '移入回收站'}。</>
                )}
              </span>
            </button>
          ) : null}

          {error ? <div className="errbar">{error}</div> : null}
        </div>

        <div className="row2">
          <LiquidButton variant="glass" onClick={() => setSheet(false)}>
            取消
          </LiquidButton>
          <LiquidButton
            variant={permanent || hasRecycleBin ? 'danger' : 'primary'}
            sheen={plan.files > 0 && !!plan.planId && (!needAck || ack)}
            onClick={() => startClean(ack)}
            disabled={plan.files === 0 || !plan.planId || (needAck && !ack)}
          >
            {hasRecycleBin ? '确认清空' : permanent ? '开始清理' : '移入回收站'}
          </LiquidButton>
        </div>
      </div>
    </div>
  );
}
