import { useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { api } from '../api';
import { isHighRiskScanItem } from '../lib/risk';
import { useStore } from '../state/store';
import { fmtBytes, type BlockingApp } from '../types';
import { Icon } from './Icons';
import { LiquidButton } from './LiquidKit';

/** 勾选大文件 / AI 推荐 / 谨慎项 / 聊天记录与媒体 / 回收站 / 自定义规则 / 解锁保护项时弹出的高警示确认窗；把知情选择权清晰交给用户 */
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
    replanAfterCloseApps,
    removeItemFromPendingPlan,
    switchPlanDeleteMode,
    toast_,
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
      replanAfterCloseApps: s.replanAfterCloseApps,
      removeItemFromPendingPlan: s.removeItemFromPendingPlan,
      switchPlanDeleteMode: s.switchPlanDeleteMode,
      toast_: s.toast_,
    })),
  );
  const [ack, setAck] = useState(false);
  const [blockingApps, setBlockingApps] = useState<BlockingApp[]>([]);
  const [closedNames, setClosedNames] = useState<string[]>([]);
  const [closingId, setClosingId] = useState<string | null>(null);
  const [expandHigh, setExpandHigh] = useState(false);
  const [expandOther, setExpandOther] = useState(false);
  const [expandRegular, setExpandRegular] = useState(false);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    const justOpened = sheet && !wasOpenRef.current;
    wasOpenRef.current = sheet;
    if (justOpened) {
      setAck(false);
      setClosedNames([]);
      setClosingId(null);
      setExpandHigh(false);
      setExpandOther(false);
      setExpandRegular(false);
    }
    if (sheet) {
      setBlockingApps(plan?.blockingApps ?? []);
    }
  }, [sheet, plan?.planId, plan?.blockingApps]);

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
  const chatDbCount = plan.chatDbCount ?? 0;
  const aiDataCount = plan.aiDataCount ?? 0;
  const modelCacheCount = plan.modelCacheCount ?? 0;
  const mobileBackupCount = plan.mobileBackupCount ?? 0;
  const lockedUnlockCount = plan.lockedUnlockCount ?? 0;
  const runningChatApps = plan.runningChatApps ?? [];
  const handleCloseBlocking = async (targets: BlockingApp[], key: string) => {
    if (closingId !== null || targets.length === 0) return;
    const exes = Array.from(new Set(targets.flatMap((t) => t.exeNames)));
    if (exes.length === 0) return;
    setClosingId(key);
    try {
      const res = await api.closeBlockingApps(exes);
      const remainSet = new Set(res.remainingExes.map((e) => e.toLowerCase()));
      const newlyClosed: string[] = [];
      const nextBlocking = blockingApps.filter((app) => {
        const wasTargeted = targets.some((t) => t.id === app.id);
        if (!wasTargeted) return true;
        const stillAlive = app.exeNames.some((e) => remainSet.has(e.toLowerCase()));
        if (!stillAlive) {
          newlyClosed.push(app.name);
          return false;
        }
        return true;
      });
      setBlockingApps(nextBlocking);
      if (newlyClosed.length > 0) {
        setClosedNames((prev) => Array.from(new Set([...prev, ...newlyClosed])));
        // 程序退出时会落盘刷写缓存/数据库，原地重新冻结文件身份，防止清理时被当成“刚变动”跳过
        await replanAfterCloseApps();
      }
      toast_(res.message);
    } catch (e) {
      toast_(`关闭失败：${String(e)}`);
    } finally {
      setClosingId(null);
    }
  };

  const frozenHighSet = new Set(plan.highRiskItemIds ?? []);
  const targetList = (pendingQueuedItems ?? []).map((it) => {
    const highRisk = isHighRiskScanItem(it, frozenHighSet);
    return {
      id: it.id,
      name: it.name,
      tot: it.tot,
      path: it.path,
      why: it.why,
      cat: it.cat,
      risk: it.risk,
      highRisk,
      highlight:
        highRisk ||
        it.id === 'sys_recycle' ||
        it.cat === 'agent' ||
        it.cat === 'big' ||
        it.cat === 'deep_media' ||
        it.risk === 'caution' ||
        it.risk === 'ban' ||
        !it.defaultOn,
    };
  });
  const rawHasRecycle = targetList.some((it) => it.id === 'sys_recycle');
  const hasNonRecycleTargets = targetList.some((it) => it.id !== 'sys_recycle');
  const recycleBlockedByMode = rawHasRecycle && !permanent && hasNonRecycleTargets;
  const hasRecycleBin = rawHasRecycle && !recycleBlockedByMode;
  const onlyRecycleBin = hasRecycleBin && !hasNonRecycleTargets;
  const canSwitchToRecycle = permanent && hasNonRecycleTargets;
  const hasAgentOrCaution = targetList.some(
    (it) => it.cat === 'agent' || it.risk === 'caution' || it.risk === 'ban',
  );
  const activeTargets = targetList.filter((it) => !(recycleBlockedByMode && it.id === 'sys_recycle'));
  const shownTargets = activeTargets
    .filter((it) => it.highlight)
    .sort((a, b) => Number(b.highRisk) - Number(a.highRisk));
  const highRiskTargets = shownTargets.filter((it) => it.highRisk);
  const otherTargets = shownTargets.filter((it) => !it.highRisk);
  const regularTargets = activeTargets.filter((it) => !it.highlight);
  const hasHighlightedTargets = highRiskTargets.length > 0 || otherTargets.length > 0;
  const visibleHighTargets = expandHigh ? highRiskTargets : highRiskTargets.slice(0, 8);
  const visibleOtherTargets = expandOther ? otherTargets : otherTargets.slice(0, 8);
  const visibleRegularTargets = expandRegular
    ? regularTargets
    : hasHighlightedTargets
      ? []
      : regularTargets.slice(0, 8);
  const hasHighRisk =
    highRiskTargets.length > 0 ||
    chatDbCount > 0 ||
    aiDataCount > 0 ||
    modelCacheCount > 0 ||
    mobileBackupCount > 0 ||
    lockedUnlockCount > 0;
  const needAck =
    plan.requiresAck ||
    bigCount > 0 ||
    mediaCount > 0 ||
    hasHighRisk ||
    hasRecycleBin ||
    hasAgentOrCaution;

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
            {onlyRecycleBin
              ? '清空回收站（不可还原）'
              : hasRecycleBin
                ? '彻底删除所选文件并清空回收站（不可还原）'
                : permanent
                  ? '彻底删除并立即释放空间'
                  : '移入回收站（可还原）'}
          </div>
        </div>

        <div className="panel-body">
          <div className="summary">
            <div>
              <span>{permanent || hasRecycleBin ? '预计释放' : '即将移入回收站'}</span>
              <b>{fmtBytes(plan.bytes)}</b>
            </div>
            <div>
              <span>涉及文件</span>
              <b>{plan.files.toLocaleString()} 个</b>
            </div>
            <div>
              <span>安全边界</span>
              <b>不碰 Windows 系统与登录凭据</b>
            </div>
          </div>

          {highRiskTargets.length > 0 ? (
            <div className="confirm-high-tray">
              <div className="confirm-high-tray-head">
                <Icon name="alert" />
                <span>
                  包含 {highRiskTargets.length} 项高影响个人数据，请逐项确认删后后果（可点右侧 × 临时移出）
                </span>
              </div>
              <ul>
                {visibleHighTargets.map((it) => (
                  <li key={`hr-${it.id}-${it.path}`} className="sheet-target-row">
                    <div className="sheet-target-copy">
                      <b>
                        <span className="risk-excl" title="高影响项：请确认删后后果">
                          <Icon name="alert" />
                        </span>
                        <span>{it.name}</span>
                        {it.tot ? <em className="sheet-target-size">{it.tot}</em> : null}
                      </b>
                      {it.why ? <span className="sheet-target-why">{it.why}</span> : null}
                      {it.path ? <code title={it.path}>{it.path}</code> : null}
                    </div>
                    <button
                      type="button"
                      className="sheet-remove-btn"
                      disabled={planning || closingId !== null}
                      onClick={() => void removeItemFromPendingPlan(it.id)}
                      title="仅本次移出待清理清单（同步取消勾选）"
                      aria-label={`从本次清单移出 ${it.name}`}
                    >
                      <Icon name="close" />
                    </button>
                  </li>
                ))}
                {highRiskTargets.length > 8 ? (
                  <li className="more">
                    <button
                      type="button"
                      className="sheet-more-btn"
                      onClick={() => setExpandHigh((v) => !v)}
                    >
                      {expandHigh
                        ? '收起高影响清单'
                        : `展开全部 ${highRiskTargets.length} 项高影响条目（另有 ${highRiskTargets.length - 8} 项）`}
                    </button>
                  </li>
                ) : null}
              </ul>
            </div>
          ) : null}

          {otherTargets.length > 0 ? (
            <div className="sheet-targets">
              <div className="sheet-targets-head">
                <span>其余需核对条目（共 {otherTargets.length} 项）</span>
                {otherTargets.length > 8 ? (
                  <button
                    type="button"
                    className="sheet-more-btn"
                    onClick={() => setExpandOther((v) => !v)}
                  >
                    {expandOther ? '收起' : `展开全部 ${otherTargets.length} 项`}
                  </button>
                ) : null}
              </div>
              <ul>
                {visibleOtherTargets.map((it) => (
                  <li key={`${it.id}-${it.path}`} className="sheet-target-row">
                    <div className="sheet-target-copy">
                      <b>
                        <span>{it.name}</span>
                        {it.tot ? <em className="sheet-target-size">{it.tot}</em> : null}
                      </b>
                      {it.why ? <span className="sheet-target-why">{it.why}</span> : null}
                      {it.path ? <code title={it.path}>{it.path}</code> : null}
                    </div>
                    <button
                      type="button"
                      className="sheet-remove-btn"
                      disabled={planning || closingId !== null}
                      onClick={() => void removeItemFromPendingPlan(it.id)}
                      title="仅本次移出待清理清单（同步取消勾选）"
                      aria-label={`从本次清单移出 ${it.name}`}
                    >
                      <Icon name="close" />
                    </button>
                  </li>
                ))}
                {!expandOther && otherTargets.length > 8 ? (
                  <li className="more">
                    <button
                      type="button"
                      className="sheet-more-btn"
                      onClick={() => setExpandOther(true)}
                    >
                      展开全部 {otherTargets.length} 项（另有 {otherTargets.length - 8} 项未展开）
                    </button>
                  </li>
                ) : null}
              </ul>
            </div>
          ) : null}

          {regularTargets.length > 0 ? (
            <div className="sheet-targets sheet-regular-box">
              <div className="sheet-targets-head">
                <span>
                  {hasHighlightedTargets
                    ? `常规缓存条目（共 ${regularTargets.length} 项）`
                    : `本次待清理条目（共 ${regularTargets.length} 项）`}
                </span>
                {(hasHighlightedTargets || regularTargets.length > 8) ? (
                  <button
                    type="button"
                    className="sheet-more-btn"
                    onClick={() => setExpandRegular((v) => !v)}
                  >
                    {expandRegular
                      ? '收起'
                      : hasHighlightedTargets
                        ? `展开查看全部 ${regularTargets.length} 项`
                        : `展开全部 ${regularTargets.length} 项`}
                  </button>
                ) : null}
              </div>
              {visibleRegularTargets.length > 0 ? (
                <ul>
                  {visibleRegularTargets.map((it) => (
                    <li key={`reg-${it.id}-${it.path}`} className="sheet-target-row">
                      <div className="sheet-target-copy">
                        <b>
                          <span>{it.name}</span>
                          {it.tot ? <em className="sheet-target-size">{it.tot}</em> : null}
                        </b>
                        {it.path ? <code title={it.path}>{it.path}</code> : null}
                      </div>
                      <button
                        type="button"
                        className="sheet-remove-btn"
                        disabled={planning || closingId !== null}
                        onClick={() => void removeItemFromPendingPlan(it.id)}
                        title="仅本次移出待清理清单（同步取消勾选）"
                        aria-label={`从本次清单移出 ${it.name}`}
                      >
                        <Icon name="close" />
                      </button>
                    </li>
                  ))}
                  {!expandRegular && !hasHighlightedTargets && regularTargets.length > 8 ? (
                    <li className="more">
                      <button
                        type="button"
                        className="sheet-more-btn"
                        onClick={() => setExpandRegular(true)}
                      >
                        展开全部 {regularTargets.length} 项（另有 {regularTargets.length - 8} 项未展开）
                      </button>
                    </li>
                  ) : null}
                </ul>
              ) : null}
            </div>
          ) : null}

          <ul className="sheet-list">
            {hasRecycleBin ? (
              <li className="warn">
                <Icon name="warn" />
                <span>
                  本次包含<b>清空系统回收站</b>
                  {hasNonRecycleTargets ? '与彻底删除所选其他项目' : ''}，将永久移除且<b>无法恢复</b>。
                  {canSwitchToRecycle ? (
                    <>
                      {' '}
                      <button
                        type="button"
                        className="inline-link"
                        disabled={planning || closingId !== null}
                        onClick={() => void switchPlanDeleteMode('recycle')}
                      >
                        仅本次改用移入回收站（暂不清空回收站）→
                      </button>
                    </>
                  ) : null}
                </span>
              </li>
            ) : permanent ? (
              <li className="warn">
                <Icon name="warn" />
                <span>
                  当前为<b>彻底删除</b>模式，删除后立即释放空间且<b>无法从回收站还原</b>。{' '}
                  <button
                    type="button"
                    className="inline-link"
                    disabled={planning || closingId !== null}
                    onClick={() => void switchPlanDeleteMode('recycle')}
                  >
                    仅本次改用移入回收站（可后悔找回）→
                  </button>
                </span>
              </li>
            ) : (
              <li>
                <Icon name="check" />
                <span>
                  文件将<b>移入系统回收站</b>，确认无误后再清空，随时可以后悔还原。
                  {recycleBlockedByMode
                    ? '（为保护本次移入的可找回文件，系统回收站本次不会一并清空）'
                    : ''}{' '}
                  <button
                    type="button"
                    className="inline-link"
                    disabled={planning || closingId !== null}
                    onClick={() => void switchPlanDeleteMode('permanent')}
                  >
                    仅本次改用彻底删除（立即释放空间）→
                  </button>
                </span>
              </li>
            )}
            {blockingApps.length > 0 ? (
              <li className="warn">
                <Icon name="warn" />
                <div className="sheet-block-wrap">
                  <span>
                    检测到 <b>{blockingApps.map((a) => a.name).join('、')}</b> 正在运行：缓存或聊天数据库可能被程序占用导致跳过，可直接一键关闭再清理。
                  </span>
                  <div className="sheet-block-acts">
                    {blockingApps.length > 1 ? (
                      <button
                        type="button"
                        className="sheet-block-btn primary"
                        disabled={closingId !== null}
                        onClick={() => void handleCloseBlocking(blockingApps, '__all__')}
                      >
                        {closingId === '__all__'
                          ? '正在关闭…'
                          : `一键关闭这 ${blockingApps.length} 个程序`}
                      </button>
                    ) : null}
                    {blockingApps.map((app) => (
                      <button
                        key={app.id}
                        type="button"
                        className={`sheet-block-btn ${blockingApps.length === 1 ? 'primary' : ''}`}
                        disabled={closingId !== null}
                        onClick={() => void handleCloseBlocking([app], app.id)}
                        title={`温和退出 ${app.name}（${app.pidCount} 个关联进程）以释放文件占用`}
                      >
                        {closingId === app.id ? `关闭 ${app.name} 中…` : `关闭 ${app.name}`}
                      </button>
                    ))}
                  </div>
                </div>
              </li>
            ) : closedNames.length > 0 ? (
              <li>
                <Icon name="check" />
                <span>
                  已安全关闭 <b>{closedNames.join('、')}</b>，对应缓存与数据库占用已释放，现在可以顺畅清理。
                </span>
              </li>
            ) : runningChatApps.length > 0 ? (
              <li className="warn">
                <Icon name="warn" />
                <span>
                  检测到 <b>{runningChatApps.join('、')}</b> 正在运行：聊天记录数据库或缓存可能被程序占用导致跳过，建议先完全退出对应软件再点开始清理。
                </span>
              </li>
            ) : null}
            {chatDbCount > 0 ? (
              <li className="bad">
                <Icon name="alert" />
                <span>
                  高影响提醒：本次包含 <b>{chatDbCount}</b> 项<b>文字聊天记录数据库</b>，清理后会清空对应账号的本地文字聊天记录（不影响好友列表与账号本身），重要记录请先备份。
                </span>
              </li>
            ) : null}
            {aiDataCount > 0 ? (
              <li className="bad">
                <Icon name="alert" />
                <span>
                  高影响提醒：本次包含 <b>{aiDataCount}</b> 项<b>AI 工具项目记忆或历史会话</b>（如 Claude Code 项目记忆 / Codex 会话 / Antigravity 任务产物），清理后对应历史上下文将无法找回（登录凭据不会被删）。
                </span>
              </li>
            ) : null}
            {modelCacheCount > 0 ? (
              <li className="bad">
                <Icon name="alert" />
                <span>
                  高影响提醒：本次包含 <b>{modelCacheCount}</b> 项<b>本地大模型/通用缓存（.cache）</b>，其中可能含体积巨大的 HuggingFace / PyTorch 模型权重，删除后需要重新下载。
                </span>
              </li>
            ) : null}
            {mobileBackupCount > 0 ? (
              <li className="bad">
                <Icon name="alert" />
                <span>
                  高影响提醒：本次包含 <b>{mobileBackupCount}</b> 项<b>手机整机备份（iPhone / 华为 / 小米电脑端备份）</b>，删除后将无法从这台电脑恢复该备份中的照片、通讯录与应用资料，请先确认手机数据安全或已有云备份。
                </span>
              </li>
            ) : null}
            {lockedUnlockCount > 0 ? (
              <li className="bad">
                <Icon name="alert" />
                <span>
                  高影响提醒：本次包含 <b>{lockedUnlockCount}</b> 项<b>游戏核心资源包或虚拟磁盘镜像</b>（仅删除识别出的目标文件，不牵连同目录其他文件），删除后对应游戏或虚拟机将无法启动。
                </span>
              </li>
            ) : null}
            {mediaCount > 0 ? (
              <li className="warn">
                <Icon name="shield" />
                <span>
                  本次包含 <b>{mediaCount}</b> 项聊天图片/视频/接收文件；请确认重要文件已另存归档。
                </span>
              </li>
            ) : null}
            <li>
              <Icon name="check" />
              <span>已硬封死 C:\Windows、Windows 内置组件与系统加密凭据/SSH 密钥；占用文件自动跳过，绝不导致蓝屏。</span>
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
            <button
              type="button"
              className={`ack ${ack ? 'on' : ''} ${hasHighRisk ? 'is-high' : ''}`}
              onClick={() => setAck((v) => !v)}
            >
              <span className="ack-box">
                <Icon name="check" />
              </span>
              <span>
                {onlyRecycleBin ? (
                  <>我确认永久清空系统回收站中的全部文件，且不需要从中恢复任何数据。</>
                ) : chatDbCount > 0 || aiDataCount > 0 || modelCacheCount > 0 || mobileBackupCount > 0 || lockedUnlockCount > 0 ? (
                  <>
                    我已看清上方红色感叹号高影响项（
                    {[
                      chatDbCount > 0 ? `${chatDbCount} 项文字聊天库` : '',
                      mobileBackupCount > 0 ? `${mobileBackupCount} 项手机整机备份` : '',
                      aiDataCount > 0 ? `${aiDataCount} 项 AI 记忆/会话` : '',
                      modelCacheCount > 0 ? `${modelCacheCount} 项大模型缓存` : '',
                      lockedUnlockCount > 0 ? `${lockedUnlockCount} 项游戏包/虚拟盘` : '',
                      hasRecycleBin ? '及清空系统回收站' : '',
                    ]
                      .filter(Boolean)
                      .join('、')}
                    ）的删后后果，确认自愿执行{permanent ? '彻底删除' : '移入回收站'}。
                  </>
                ) : mediaCount > 0 ? (
                  <>
                    我已核对上方 <b>{mediaCount}</b> 项聊天媒体/历史记录
                    {bigCount > 0 ? `、${bigCount} 项大文件/旧安装包` : ''}
                    {hasRecycleBin ? '及清空系统回收站' : ''}的用途与影响，确认执行
                    {permanent ? '彻底删除' : '移入回收站'}。
                  </>
                ) : bigCount > 0 ? (
                  <>
                    我确认删除 <b>{bigCount}</b> 个大文件或旧安装包
                    {hasRecycleBin ? '并永久清空系统回收站' : ''}，已核对用途与影响。
                  </>
                ) : hasRecycleBin ? (
                  <>我确认彻底删除上方所选项目并永久清空系统回收站（均无法恢复）。</>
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
          {canSwitchToRecycle && needAck ? (
            <LiquidButton
              variant="glass"
              disabled={planning || closingId !== null}
              onClick={() => void switchPlanDeleteMode('recycle')}
              title="仅本次改用系统回收站（不修改全局默认设置，删除后可随时在回收站找回）"
            >
              秒切移入回收站
            </LiquidButton>
          ) : null}
          <LiquidButton
            variant={permanent || hasRecycleBin ? 'danger' : 'primary'}
            sheen={!planning && closingId === null && plan.files > 0 && !!plan.planId && (!needAck || ack)}
            onClick={() => startClean(ack)}
            disabled={planning || closingId !== null || plan.files === 0 || !plan.planId || (needAck && !ack)}
          >
            {planning ? '核对中…' : onlyRecycleBin ? '确认清空' : permanent ? '开始清理' : '移入回收站'}
          </LiquidButton>
        </div>
      </div>
    </div>
  );
}
