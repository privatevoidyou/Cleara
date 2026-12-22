import { useEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { api } from '../api';
import { useI18n } from '../lib/i18n';
import { locItemNameForConfirm, locItemWhyForConfirm } from '../lib/localizeData';
import { isHighRiskScanItem } from '../lib/risk';
import { useStore } from '../state/store';
import { fmtBytes, type BlockingApp } from '../types';
import { Icon } from './Icons';
import { LiquidButton } from './LiquidKit';

/** 勾选大文件 / AI 推荐 / 谨慎项 / 聊天记录与媒体 / 回收站 / 自定义规则 / 解锁保护项时弹出的高警示确认窗；把知情选择权清晰交给用户 */
export function ConfirmSheet() {
  const { t, isEn } = useI18n();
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
      toast_(
        isEn
          ? newlyClosed.length > 0
            ? `Closed ${newlyClosed.join(', ')}`
            : 'App stayed open — please close it manually to release locked files'
          : res.message,
      );
    } catch (e) {
      toast_(t(`关闭失败：${String(e)}`, `Failed to close: ${String(e)}`));
    } finally {
      setClosingId(null);
    }
  };

  const frozenHighSet = new Set(plan.highRiskItemIds ?? []);
  const targetList = (pendingQueuedItems ?? []).map((it) => {
    const highRisk = isHighRiskScanItem(it, frozenHighSet);
    return {
      id: it.id,
      name: locItemNameForConfirm(it, isEn),
      tot: it.tot,
      path: it.path,
      why: locItemWhyForConfirm(it, isEn),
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
          <h3>{t(`即将清理 ${fmtBytes(plan.bytes)}`, `Ready to Clean ${fmtBytes(plan.bytes)}`)}</h3>
          <div className="sub">
            {t(`共 ${plan.files.toLocaleString()} 个文件`, `${plan.files.toLocaleString()} files`)} ·{' '}
            {onlyRecycleBin
              ? t('清空回收站（不可还原）', 'Empty Recycle Bin (permanent)')
              : hasRecycleBin
                ? t('彻底删除所选文件并清空回收站（不可还原）', 'Permanently delete selected items & empty Recycle Bin')
                : permanent
                  ? t('彻底删除并立即释放空间', 'Permanent delete (frees space immediately)')
                  : t('移入回收站（可还原）', 'Move to Recycle Bin (recoverable)')}
          </div>
        </div>

        <div className="panel-body">
          <div className="summary">
            <div>
              <span>
                {permanent || hasRecycleBin
                  ? t('预计释放', 'Space to Free')
                  : t('即将移入回收站', 'To Recycle Bin')}
              </span>
              <b>{fmtBytes(plan.bytes)}</b>
            </div>
            <div>
              <span>{t('涉及文件', 'Files')}</span>
              <b>{t(`${plan.files.toLocaleString()} 个`, plan.files.toLocaleString())}</b>
            </div>
            <div>
              <span>{t('安全边界', 'Safety Guard')}</span>
              <b>{t('不碰 Windows 系统与登录凭据', 'Windows OS & credentials hard-locked')}</b>
            </div>
          </div>

          {highRiskTargets.length > 0 ? (
            <div className="confirm-high-tray">
              <div className="confirm-high-tray-head">
                <Icon name="alert" />
                <span>
                  {t(
                    `包含 ${highRiskTargets.length} 项高影响个人数据，请逐项确认删后后果（可点右侧 × 临时移出）`,
                    `Contains ${highRiskTargets.length} high-impact item(s) — review carefully (click × to exclude)`,
                  )}
                </span>
              </div>
              <ul>
                {visibleHighTargets.map((it) => (
                  <li key={`hr-${it.id}-${it.path}`} className="sheet-target-row">
                    <div className="sheet-target-copy">
                      <b>
                        <span className="risk-excl" title={t('高影响项：请确认删后后果', 'High-impact item: verify before deleting')}>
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
                      title={t('仅本次移出待清理清单（同步取消勾选）', 'Remove from this cleanup batch')}
                      aria-label={t(`从本次清单移出 ${it.name}`, `Remove ${it.name}`)}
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
                        ? t('收起高影响清单', 'Collapse')
                        : t(
                            `展开全部 ${highRiskTargets.length} 项高影响条目（另有 ${highRiskTargets.length - 8} 项）`,
                            `Show all ${highRiskTargets.length} high-impact items (+${highRiskTargets.length - 8} more)`,
                          )}
                    </button>
                  </li>
                ) : null}
              </ul>
            </div>
          ) : null}

          {otherTargets.length > 0 ? (
            <div className="sheet-targets">
              <div className="sheet-targets-head">
                <span>
                  {t(`其余需核对条目（共 ${otherTargets.length} 项）`, `Other items to review (${otherTargets.length})`)}
                </span>
                {otherTargets.length > 8 ? (
                  <button
                    type="button"
                    className="sheet-more-btn"
                    onClick={() => setExpandOther((v) => !v)}
                  >
                    {expandOther ? t('收起', 'Collapse') : t(`展开全部 ${otherTargets.length} 项`, `Show all ${otherTargets.length}`)}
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
                      title={t('仅本次移出待清理清单（同步取消勾选）', 'Remove from this cleanup batch')}
                      aria-label={t(`从本次清单移出 ${it.name}`, `Remove ${it.name}`)}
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
                      {t(
                        `展开全部 ${otherTargets.length} 项（另有 ${otherTargets.length - 8} 项未展开）`,
                        `Show all ${otherTargets.length} items (+${otherTargets.length - 8} more)`,
                      )}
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
                    ? t(`常规缓存条目（共 ${regularTargets.length} 项）`, `Regular caches (${regularTargets.length})`)
                    : t(`本次待清理条目（共 ${regularTargets.length} 项）`, `Items to clean (${regularTargets.length})`)}
                </span>
                {(hasHighlightedTargets || regularTargets.length > 8) ? (
                  <button
                    type="button"
                    className="sheet-more-btn"
                    onClick={() => setExpandRegular((v) => !v)}
                  >
                    {expandRegular
                      ? t('收起', 'Collapse')
                      : t(`展开全部 ${regularTargets.length} 项`, `Show all ${regularTargets.length}`)}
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
                        title={t('仅本次移出待清理清单（同步取消勾选）', 'Remove from this cleanup batch')}
                        aria-label={t(`从本次清单移出 ${it.name}`, `Remove ${it.name}`)}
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
                        {t(
                          `展开全部 ${regularTargets.length} 项（另有 ${regularTargets.length - 8} 项未展开）`,
                          `Show all ${regularTargets.length} items (+${regularTargets.length - 8} more)`,
                        )}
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
                  {t('本次包含', 'This batch will ')}
                  <b>{t('清空系统回收站', 'empty the Recycle Bin')}</b>
                  {hasNonRecycleTargets
                    ? t('与彻底删除所选其他项目', ' and permanently delete other selected items')
                    : ''}
                  {t('，将永久移除且', ' — files will be permanently removed and ')}
                  <b>{t('无法恢复', 'cannot be restored')}</b>
                  {t('。', '.')}
                  {canSwitchToRecycle ? (
                    <>
                      {' '}
                      <button
                        type="button"
                        className="inline-link"
                        disabled={planning || closingId !== null}
                        onClick={() => void switchPlanDeleteMode('recycle')}
                      >
                        {t('仅本次改用移入回收站（暂不清空回收站）→', 'Switch to Recycle Bin for this batch →')}
                      </button>
                    </>
                  ) : null}
                </span>
              </li>
            ) : permanent ? (
              <li className="warn">
                <Icon name="warn" />
                <span>
                  {t('当前为', 'Mode: ')}
                  <b>{t('彻底删除', 'Permanent Delete')}</b>
                  {t('模式，删除后立即释放空间且', ' — frees disk space right away and ')}
                  <b>{t('无法从回收站还原', 'cannot be restored from Recycle Bin')}</b>
                  {t('。', '.')}{' '}
                  <button
                    type="button"
                    className="inline-link"
                    disabled={planning || closingId !== null}
                    onClick={() => void switchPlanDeleteMode('recycle')}
                  >
                    {t('仅本次改用移入回收站（可后悔找回）→', 'Use Recycle Bin for this batch instead →')}
                  </button>
                </span>
              </li>
            ) : (
              <li>
                <Icon name="check" />
                <span>
                  {t('文件将', 'Files will be ')}
                  <b>{t('移入系统回收站', 'moved to the Recycle Bin')}</b>
                  {t('，确认无误后再清空，随时可以后悔还原。', ' so you can restore them anytime before emptying.')}
                  {recycleBlockedByMode
                    ? t(
                        '（为保护本次移入的可找回文件，系统回收站本次不会一并清空）',
                        ' (Recycle Bin itself will not be emptied in this mode.)',
                      )
                    : ''}{' '}
                  <button
                    type="button"
                    className="inline-link"
                    disabled={planning || closingId !== null}
                    onClick={() => void switchPlanDeleteMode('permanent')}
                  >
                    {t('仅本次改用彻底删除（立即释放空间）→', 'Switch to Permanent Delete for this batch →')}
                  </button>
                </span>
              </li>
            )}
            {blockingApps.length > 0 ? (
              <li className="warn">
                <Icon name="warn" />
                <div className="sheet-block-wrap">
                  <span>
                    {t('检测到 ', 'Detected ')}
                    <b>{blockingApps.map((a) => a.name).join(isEn ? ', ' : '、')}</b>
                    {t(
                      ' 正在运行：缓存或聊天数据库可能被程序占用导致跳过，可直接一键关闭再清理。',
                      ' running — locked cache/database files may be skipped. Close them first for a thorough clean.',
                    )}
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
                          ? t('正在关闭…', 'Closing…')
                          : t(`一键关闭这 ${blockingApps.length} 个程序`, `Close All (${blockingApps.length})`)}
                      </button>
                    ) : null}
                    {blockingApps.map((app) => (
                      <button
                        key={app.id}
                        type="button"
                        className={`sheet-block-btn ${blockingApps.length === 1 ? 'primary' : ''}`}
                        disabled={closingId !== null}
                        onClick={() => void handleCloseBlocking([app], app.id)}
                        title={t(
                          `温和退出 ${app.name}（${app.pidCount} 个关联进程）以释放文件占用`,
                          `Gracefully close ${app.name} (${app.pidCount} processes)`,
                        )}
                      >
                        {closingId === app.id
                          ? t(`关闭 ${app.name} 中…`, `Closing ${app.name}…`)
                          : t(`关闭 ${app.name}`, `Close ${app.name}`)}
                      </button>
                    ))}
                  </div>
                </div>
              </li>
            ) : closedNames.length > 0 ? (
              <li>
                <Icon name="check" />
                <span>
                  {t('已安全关闭 ', 'Closed ')}
                  <b>{closedNames.join(isEn ? ', ' : '、')}</b>
                  {t('，对应缓存与数据库占用已释放，现在可以顺畅清理。', ' — file locks released and ready to clean.')}
                </span>
              </li>
            ) : runningChatApps.length > 0 ? (
              <li className="warn">
                <Icon name="warn" />
                <span>
                  {t('检测到 ', 'Detected ')}
                  <b>{runningChatApps.join(isEn ? ', ' : '、')}</b>
                  {t(
                    ' 正在运行：聊天记录数据库或缓存可能被程序占用导致跳过，建议先完全退出对应软件再点开始清理。',
                    ' running — exit them first to avoid skipped chat databases or caches.',
                  )}
                </span>
              </li>
            ) : null}
            {chatDbCount > 0 ? (
              <li className="bad">
                <Icon name="alert" />
                <span>
                  {t(
                    `高影响提醒：本次包含 ${chatDbCount} 项文字聊天记录数据库，清理后会清空对应账号的本地文字聊天记录（不影响好友列表与账号本身），重要记录请先备份。`,
                    `High-Impact: includes ${chatDbCount} chat message database(s). Deleting permanently clears local message history (back up important chats first).`,
                  )}
                </span>
              </li>
            ) : null}
            {aiDataCount > 0 ? (
              <li className="bad">
                <Icon name="alert" />
                <span>
                  {t(
                    `高影响提醒：本次包含 ${aiDataCount} 项 AI 工具项目记忆或历史会话（如 Claude Code 项目记忆 / Codex 会话 / Antigravity 任务产物），清理后对应历史上下文将无法找回（登录凭据不会被删）。`,
                    `High-Impact: includes ${aiDataCount} AI assistant session/memory item(s). Past transcripts will be removed (login credentials stay protected).`,
                  )}
                </span>
              </li>
            ) : null}
            {modelCacheCount > 0 ? (
              <li className="bad">
                <Icon name="alert" />
                <span>
                  {t(
                    `高影响提醒：本次包含 ${modelCacheCount} 项本地大模型/通用缓存（.cache），其中可能含体积巨大的 HuggingFace / PyTorch 模型权重，删除后需要重新下载。`,
                    `High-Impact: includes ${modelCacheCount} local model/.cache folder(s) which may contain large model weights that must be re-downloaded.`,
                  )}
                </span>
              </li>
            ) : null}
            {mobileBackupCount > 0 ? (
              <li className="bad">
                <Icon name="alert" />
                <span>
                  {t(
                    `高影响提醒：本次包含 ${mobileBackupCount} 项手机整机备份（iPhone / 华为 / 小米电脑端备份），删除后将无法从这台电脑恢复该备份中的照片、通讯录与应用资料，请先确认手机数据安全或已有云备份。`,
                    `High-Impact: includes ${mobileBackupCount} PC mobile backup(s) (iPhone / Huawei / Xiaomi). Ensure your phone or cloud backup is safe before deleting.`,
                  )}
                </span>
              </li>
            ) : null}
            {lockedUnlockCount > 0 ? (
              <li className="bad">
                <Icon name="alert" />
                <span>
                  {t(
                    `高影响提醒：本次包含 ${lockedUnlockCount} 项游戏核心资源包或虚拟磁盘镜像（仅删除识别出的目标文件，不牵连同目录其他文件），删除后对应游戏或虚拟机将无法启动。`,
                    `High-Impact: includes ${lockedUnlockCount} unlocked game asset or virtual disk file(s). Removing them will prevent that game or VM from launching.`,
                  )}
                </span>
              </li>
            ) : null}
            {mediaCount > 0 ? (
              <li className="warn">
                <Icon name="shield" />
                <span>
                  {t(
                    `本次包含 ${mediaCount} 项聊天图片/视频/接收文件；请确认重要文件已另存归档。`,
                    `Includes ${mediaCount} chat photo/video/file item(s) — ensure important media is saved elsewhere.`,
                  )}
                </span>
              </li>
            ) : null}
            <li>
              <Icon name="check" />
              <span>
                {t(
                  '已硬封死 C:\\Windows、Windows 内置组件与系统加密凭据/SSH 密钥；占用文件自动跳过，绝不导致蓝屏。',
                  'C:\\Windows, built-in OS components, and credentials/SSH keys are hard-locked; files in use are safely skipped.',
                )}
              </span>
            </li>
            {plan.blocked.length > 0 ? (
              <li className="warn">
                <Icon name="shield" />
                <span>
                  {t(
                    `已有 ${plan.blocked.length} 项被安全策略拦截跳过：${plan.blocked[0][1]}${plan.blocked.length > 1 ? ` 等 ${plan.blocked.length} 项` : ''}`,
                    `${plan.blocked.length} item(s) blocked by safety policy: ${plan.blocked[0][1]}`,
                  )}
                </span>
              </li>
            ) : null}
            {plan.unsupported.length > 0 ? (
              <li>
                <Icon name="info" />
                <span>
                  {t(
                    `另有 ${plan.unsupported.length} 项仅作展示，本次不会改动。`,
                    `${plan.unsupported.length} display-only item(s) will not be modified.`,
                  )}
                </span>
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
                {isEn ? (
                  onlyRecycleBin ? (
                    <>I confirm permanently emptying the Windows Recycle Bin (cannot be undone).</>
                  ) : hasHighRisk ? (
                    <>
                      I have reviewed the red high-impact item(s) above and understand the consequences of{' '}
                      {permanent ? 'permanently deleting them' : 'moving them to the Recycle Bin'}.
                    </>
                  ) : (
                    <>
                      I have reviewed the selected items and paths above and confirm{' '}
                      {permanent ? 'permanent deletion' : 'moving them to the Recycle Bin'}.
                    </>
                  )
                ) : onlyRecycleBin ? (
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
            {t('取消', 'Cancel')}
          </LiquidButton>
          {canSwitchToRecycle && needAck ? (
            <LiquidButton
              variant="glass"
              disabled={planning || closingId !== null}
              onClick={() => void switchPlanDeleteMode('recycle')}
              title={t(
                '仅本次改用系统回收站（不修改全局默认设置，删除后可随时在回收站找回）',
                'Temporarily use Recycle Bin for this batch without changing global settings',
              )}
            >
              {t('秒切移入回收站', 'Use Recycle Bin')}
            </LiquidButton>
          ) : null}
          <LiquidButton
            variant={permanent || hasRecycleBin ? 'danger' : 'primary'}
            sheen={!planning && closingId === null && plan.files > 0 && !!plan.planId && (!needAck || ack)}
            onClick={() => startClean(ack)}
            disabled={planning || closingId !== null || plan.files === 0 || !plan.planId || (needAck && !ack)}
          >
            {planning
              ? t('核对中…', 'Verifying…')
              : onlyRecycleBin
                ? t('确认清空', 'Empty Bin')
                : permanent
                  ? t('开始清理', 'Delete Now')
                  : t('移入回收站', 'Move to Bin')}
          </LiquidButton>
        </div>
      </div>
    </div>
  );
}
