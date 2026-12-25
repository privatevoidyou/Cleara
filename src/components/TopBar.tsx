import { useShallow } from 'zustand/react/shallow';
import { api } from '../api';
import { useCountUp } from '../hooks';
import { filterAgentItemsByDrive, normalizeAgentDriveFilter } from '../lib/aiSession';
import { computeUnifiedSummary } from '../lib/cleanHub';
import { useI18n } from '../lib/i18n';
import { hasQuickScanResult, itemCleanedMb, LOCKED_CATS, QUICK_CLEAN_CATS, useStore } from '../state/store';
import { fmtBytes, fmtSize } from '../types';
import { LiquidButton } from './LiquidKit';

export function TopBar() {
  const { t } = useI18n();
  const {
    cat,
    scan,
    deepScan,
    deepScanning,
    deepProgress,
    checked,
    deepChecked,
    deepUnlocked,
    deepAgeDays,
    agentDriveFilter,
    progress,
    scanning,
    planning,
    planProgress,
    cleaning,
    cleanCancelling,
    cleanProgress,
    cleanDoneIds,
    cleanItemStats,
    lastClean,
    settings,
    startScan,
    resetDefault,
    openConfirm,
    cancelPlan,
    cancelClean,
    toast_,
  } = useStore(
    useShallow((s) => ({
      cat: s.cat,
      scan: s.scan,
      deepScan: s.deepScan,
      deepScanning: s.deepScanning,
      deepProgress: s.deepProgress,
      checked: s.checked,
      deepChecked: s.deepChecked,
      deepUnlocked: s.deepUnlocked,
      deepAgeDays: s.deepAgeDays,
      agentDriveFilter: s.agentDriveFilter,
      progress: s.progress,
      scanning: s.scanning,
      planning: s.planning,
      planProgress: s.planProgress,
      cleaning: s.cleaning,
      cleanCancelling: s.cleanCancelling,
      cleanProgress: s.cleanProgress,
      cleanDoneIds: s.cleanDoneIds,
      cleanItemStats: s.cleanItemStats,
      lastClean: s.lastClean,
      settings: s.settings,
      startScan: s.startScan,
      resetDefault: s.resetDefault,
      openConfirm: s.openConfirm,
      cancelPlan: s.cancelPlan,
      cancelClean: s.cancelClean,
      toast_: s.toast_,
    })),
  );

  const isAgentView = cat === 'agent';
  const normAgentDrive = normalizeAgentDriveFilter(agentDriveFilter);
  const scopeCats = scan
    ? scan.categories.filter((c) =>
        isAgentView ? c.id === 'agent' : QUICK_CLEAN_CATS.has(c.id) && !LOCKED_CATS.has(c.id),
      )
    : [];
  const rawAgentEditable = scopeCats.flatMap((c) => c.items).filter((i) => !i.pending);
  const allAgentEditable = isAgentView
    ? filterAgentItemsByDrive(rawAgentEditable, normAgentDrive)
    : rawAgentEditable;
  const agentCheckedItems = allAgentEditable.filter((i) => checked[i.id]);

  const unified = computeUnifiedSummary({
    scan,
    deepScan,
    checked,
    deepChecked,
    deepUnlocked,
    deepAgeDays,
  });

  const doneSet = cleaning ? new Set(cleanDoneIds) : null;
  const quickLiveSelMb = (isAgentView ? agentCheckedItems : unified.selectedQuickItems).reduce((s, i) => {
    if (!doneSet) return s + i.mb;
    return s + Math.max(0, i.mb - itemCleanedMb(i, doneSet, cleanItemStats[i.id]));
  }, 0);
  const deepLiveSelMb = isAgentView
    ? 0
    : unified.selectedDeepItems.reduce((s, it) => {
        const effMb =
          (it.kind === 'chat_media' || it.kind === 'ai_data') && it.ageBuckets
            ? (deepAgeDays === 90
                ? it.ageBuckets.d90Bytes
                : deepAgeDays === 180
                  ? it.ageBuckets.d180Bytes
                  : deepAgeDays === 365
                    ? it.ageBuckets.d365Bytes
                    : it.ageBuckets.allBytes) / 1_048_576
            : it.mb;
        if (!doneSet) return s + effMb;
        const stat = cleanItemStats[it.id];
        const doneMb = doneSet.has(it.id)
          ? effMb
          : stat
            ? Math.min(effMb, stat.freedBytes / 1_048_576)
            : 0;
        return s + Math.max(0, effMb - doneMb);
      }, 0);

  const rawSelMb = quickLiveSelMb + deepLiveSelMb;
  const totalEditableCount = isAgentView
    ? allAgentEditable.length
    : unified.quickItems.length + (deepScan ? deepScan.items.filter((i) => !i.readOnly).length : 0);
  const scopeTotalMb = isAgentView
    ? allAgentEditable.reduce((s, i) => s + i.mb, 0)
    : unified.totalCleanableMb;
  const hasAnyJunk = totalEditableCount > 0;
  const hasDefaultItem = !isAgentView && unified.safeSelectableCount > 0;

  const bigSelCount = isAgentView
    ? agentCheckedItems.filter((i) => i.cat === 'big').length
    : unified.selectedQuickItems.filter((i) => i.cat === 'big').length +
      unified.selectedDeepItems.filter((i) => i.kind === 'big_file').length;
  const count = isAgentView ? agentCheckedItems.length : unified.selectedCount;
  const isIdle = isAgentView
    ? !scan && !scanning
    : !hasQuickScanResult(scan) && !deepScan && !scanning && !deepScanning;
  const isCleanDone = !isIdle && !scanning && !cleaning && !!lastClean && count === 0;

  const shownMb = useCountUp(isIdle || scanning ? 0 : rawSelMb, cleaning ? 180 : 300);
  const clampedMb = shownMb < 0.05 ? 0 : shownMb;
  const useGb = clampedMb >= 1024;
  const heroText = useGb
    ? (clampedMb / 1024).toFixed(2)
    : clampedMb > 0 && clampedMb < 10
      ? clampedMb.toFixed(1)
      : Math.round(clampedMb).toString();
  const permanent = (settings?.deleteMode ?? 'permanent') === 'permanent';

  const busy = scanning || planning || cleaning || (!isAgentView && deepScanning);
  const hasPlanPct = planning && !!planProgress && planProgress.totalItems > 0;
  const indeterminate =
    (planning && !hasPlanPct) ||
    (cleaning &&
      (!cleanProgress ||
        cleanProgress.phase === 'elevating' ||
        cleanProgress.totalFiles === 0));
  const deepPct =
    deepProgress.total > 0 ? Math.min(100, Math.round((deepProgress.done / deepProgress.total) * 100)) : 12;
  let pct = 0;
  if (cleaning && cleanProgress && cleanProgress.totalFiles > 0) {
    pct = (cleanProgress.doneFiles / cleanProgress.totalFiles) * 100;
  } else if (hasPlanPct && planProgress) {
    pct = (planProgress.doneItems / planProgress.totalItems) * 100;
  } else if (scanning) {
    pct = progress.total > 0 ? (progress.done / progress.total) * 100 : 12;
  } else if (!isAgentView && deepScanning) {
    pct = deepPct;
  }

  let kicker = isAgentView
    ? t('AI 推荐可释放空间', 'AI-Suggested Space')
    : deepScanning
      ? t('常规垃圾已就绪 · 正在全盘深挖…', 'Quick Junk Ready · Deep Scanning…')
      : t('已选可释放空间', 'Selected to Free');
  let kickerCls = 'hero-kicker';
  if (isIdle) kicker = t('准备就绪', 'Ready');
  else if (scanning) kicker = t('第 1 阶段 · 快速扫描中…', 'Phase 1 · Quick Scanning…');
  else if (planning) kicker = t('正在核对清理项…', 'Verifying items…');
  else if (cleaning) {
    kicker =
      cleanProgress?.phase === 'elevating'
        ? t('等待管理员授权…', 'Waiting for admin approval…')
        : t('正在清理垃圾…', 'Cleaning…');
  } else if (isCleanDone) {
    kicker = t('清理完成', 'Clean Complete');
    kickerCls = 'hero-kicker done';
  }

  const showScanAsPrimary =
    !isAgentView &&
    !cleaning &&
    !planning &&
    (isIdle || (count === 0 && (!!lastClean || !hasAnyJunk)));

  return (
    <>
      <div className="hero">
        <div className="hero-left">
          <div className={kickerCls}>{kicker}</div>
          {isIdle ? (
            <div className="hero-title">{t('等待开始扫描', 'Ready to Scan')}</div>
          ) : scanning ? (
            <div className="hero-num">
              <b>{Math.round(pct)}</b>
              <span>%</span>
            </div>
          ) : (
            <div className={`hero-num ${cleaning ? 'counting' : ''}`}>
              <b>{heroText}</b>
              <span>{useGb ? 'GB' : 'MB'}</span>
            </div>
          )}
          <div className="hero-sub">
            {isIdle ? (
              t(
                '点一次扫描：前 2 秒先出常规垃圾可立即清理，随后后台自动补全 C/D/E/F 全盘微信/QQ、旧安装包与大缓存',
                'One scan: quick caches appear in 2 seconds while full-drive chat media, installers & large caches load seamlessly below.',
              )
            ) : scanning ? (
              <>
                {t(
                  `正在检查：${progress.name || '准备中'}（${progress.done} / ${progress.total}）`,
                  `Checking (${progress.done} / ${progress.total})…`,
                )}
              </>
            ) : planning ? (
              planProgress && planProgress.totalItems > 0 ? (
                <>
                  {t(
                    `正在核对：${planProgress.itemName || '准备中'}（${planProgress.doneItems} / ${planProgress.totalItems} 项${planProgress.files > 0 ? ` · 已统计 ${planProgress.files.toLocaleString()} 个文件` : ''}）`,
                    `Verifying (${planProgress.doneItems} / ${planProgress.totalItems}${planProgress.files > 0 ? ` · ${planProgress.files.toLocaleString()} files` : ''})`,
                  )}
                </>
              ) : (
                t('正在核对所选清理路径与文件列表…', 'Verifying selected paths and file list…')
              )
            ) : cleaning ? (
              cleanProgress?.phase === 'elevating' ? (
                t('请在系统授权弹窗中点击「是」继续清理', 'Click "Yes" on the Windows prompt to continue')
              ) : (
                <>
                  {t(
                    `正在清理：${cleanProgress?.itemName || '处理中'}`,
                    `Cleaning: ${cleanProgress?.itemName || 'Working'}`,
                  )}
                  {cleanProgress && cleanProgress.totalFiles > 0
                    ? ` (${Math.min(cleanProgress.doneFiles, cleanProgress.totalFiles).toLocaleString()} / ${cleanProgress.totalFiles.toLocaleString()})`
                    : ''}
                </>
              )
            ) : isCleanDone && lastClean && !hasAnyJunk ? (
              lastClean.deletedFiles > 0 ? (
                <>
                  {`${
                    lastClean.deleteMode === 'recycle'
                      ? t('刚刚已移入回收站', 'Moved to Recycle Bin')
                      : t('刚刚已释放', 'Freed')
                  } ${fmtBytes(lastClean.freedBytes)} (${t(
                    `共处理 ${lastClean.deletedFiles.toLocaleString()} 个文件`,
                    `${lastClean.deletedFiles.toLocaleString()} files`,
                  )})${
                    lastClean.deleteMode !== 'recycle' &&
                    lastClean.cFreeBeforeGb !== undefined &&
                    lastClean.cFreeAfterGb !== undefined &&
                    lastClean.cFreeAfterGb - lastClean.cFreeBeforeGb >= 0.05
                      ? t(
                          ` · C 盘可用 ${lastClean.cFreeBeforeGb} GB → ${lastClean.cFreeAfterGb} GB`,
                          ` · C: free ${lastClean.cFreeBeforeGb} GB → ${lastClean.cFreeAfterGb} GB`,
                        )
                      : ''
                  }${t(' · 明细可在「设置 → 清理记录」查看', ' · Details in Settings → History')}`}
                  {lastClean.deleteMode === 'recycle' ? (
                    <>
                      {' · '}
                      <button
                        type="button"
                        className="inline-link"
                        onClick={() =>
                          api
                            .openRecycleBin()
                            .catch((err) =>
                              toast_(t(`打开回收站失败：${String(err)}`, `Failed to open Recycle Bin: ${String(err)}`)),
                            )
                        }
                      >
                        {t('打开回收站还原 →', 'Open Recycle Bin →')}
                      </button>
                    </>
                  ) : null}
                </>
              ) : (
                t('可安全清理的垃圾已全部清空', 'All safe junk items have been cleaned')
              )
            ) : scan || deepScan || deepScanning ? (
              <>
                {lastClean && lastClean.deletedFiles > 0 ? (
                  <>
                    {`${
                      lastClean.deleteMode === 'recycle'
                        ? t('刚刚已移入回收站', 'Moved to Recycle Bin')
                        : t('刚刚已释放', 'Freed')
                    } ${fmtBytes(lastClean.freedBytes)}${
                      lastClean.deleteMode !== 'recycle' &&
                      lastClean.cFreeBeforeGb !== undefined &&
                      lastClean.cFreeAfterGb !== undefined &&
                      lastClean.cFreeAfterGb - lastClean.cFreeBeforeGb >= 0.05
                        ? t(
                            `（C 盘可用 ${lastClean.cFreeBeforeGb} → ${lastClean.cFreeAfterGb} GB）`,
                            ` (C: free ${lastClean.cFreeBeforeGb} → ${lastClean.cFreeAfterGb} GB)`,
                          )
                        : ''
                    }`}
                    {lastClean.deleteMode === 'recycle' ? (
                      <>
                        {' '}
                        <button
                          type="button"
                          className="inline-link"
                          onClick={() =>
                            api
                              .openRecycleBin()
                              .catch((err) =>
                                toast_(t(`打开回收站失败：${String(err)}`, `Failed to open Recycle Bin: ${String(err)}`)),
                              )
                          }
                        >
                          {t('打开回收站还原', 'Open Recycle Bin')}
                        </button>
                      </>
                    ) : null}
                    {' · '}
                  </>
                ) : null}
                {count > 0
                  ? t(
                      `已勾选 ${count} 项（${isAgentView && normAgentDrive !== 'ALL' ? `${normAgentDrive.replace(':', '')} 盘共 ` : '全盘共 '}${totalEditableCount} 项 · ${fmtSize(scopeTotalMb)}）`,
                      `${count} of ${totalEditableCount} ${isAgentView && normAgentDrive !== 'ALL' ? `${normAgentDrive} ` : ''}selected (${fmtSize(scopeTotalMb)} total)`,
                    )
                  : hasAnyJunk
                    ? isAgentView
                      ? t(
                          `${normAgentDrive !== 'ALL' ? `${normAgentDrive.replace(':', '')} 盘 · ` : ''}共 ${totalEditableCount} 条 AI 建议（合计 ${fmtSize(scopeTotalMb)}），勾选需要清理的项目`,
                          `${normAgentDrive !== 'ALL' ? `Drive ${normAgentDrive} · ` : ''}${totalEditableCount} AI suggestions (${fmtSize(scopeTotalMb)}) — select items to clean`,
                        )
                      : t(
                          `全盘共发现 ${fmtSize(scopeTotalMb)}，勾选需要清理的项目`,
                          `Found ${fmtSize(scopeTotalMb)} across drives — select items to clean`,
                        )
                    : isAgentView
                      ? t('当前暂无 AI 推荐项', 'No AI suggestions yet')
                      : t('未发现需要清理的垃圾文件', 'No junk files found')}
                {!isAgentView && deepScanning
                  ? t(` · 全盘深挖 ${deepPct}%`, ` · Deep scan ${deepPct}%`)
                  : ''}
                {bigSelCount > 0 ? t(` · 含 ${bigSelCount} 个大文件`, ` · ${bigSelCount} large files`) : ''}
                {count > 0
                  ? ` · ${permanent ? t('直接清理释放空间', 'Permanent delete') : t('移入回收站', 'Move to Recycle Bin')}`
                  : ''}
              </>
            ) : null}
          </div>
        </div>

        <div className="hero-acts">
          {planning ? (
            <LiquidButton variant="glass" size="md" onClick={cancelPlan}>
              {t('取消核对', 'Cancel')}
            </LiquidButton>
          ) : null}
          {cleaning ? (
            <LiquidButton
              variant="danger"
              size="md"
              disabled={cleanCancelling}
              onClick={cancelClean}
            >
              {cleanCancelling ? t('正在停止…', 'Stopping…') : t('停止清理', 'Stop Clean')}
            </LiquidButton>
          ) : null}
          {!isIdle && !scanning && !cleaning && !planning && hasDefaultItem ? (
            <LiquidButton variant="glass" size="md" onClick={resetDefault}>
              {t('恢复默认', 'Defaults')}
            </LiquidButton>
          ) : null}
          {!isAgentView && !showScanAsPrimary && !scanning && !deepScanning && !cleaning && !planning ? (
            <LiquidButton variant="glass" size="md" onClick={() => startScan()}>
              {t('重新扫描', 'Rescan')}
            </LiquidButton>
          ) : null}
          {scanning ? (
            <LiquidButton variant="primary" size="md" disabled>
              {t('扫描中…', 'Scanning…')}
            </LiquidButton>
          ) : showScanAsPrimary ? (
            <LiquidButton variant="primary" size="md" sheen onClick={() => startScan()}>
              {isIdle ? t('开始全盘扫描', 'Start Full Scan') : t('重新扫描', 'Rescan')}
            </LiquidButton>
          ) : (
            <LiquidButton
              variant="primary"
              size="md"
              sheen={count > 0 && !planning && !cleaning}
              onClick={() => openConfirm()}
              disabled={!count || planning || cleaning}
            >
              {planning
                ? t('核对中…', 'Verifying…')
                : cleaning
                  ? t('清理中…', 'Cleaning…')
                  : t('清理所选', 'Clean Selected')}
            </LiquidButton>
          )}
        </div>
      </div>

      <div className={`thin-progress ${busy ? 'busy' : ''} ${indeterminate ? 'indet' : ''}`} aria-hidden={!busy}>
        <i style={indeterminate ? undefined : { width: `${Math.max(busy ? 4 : 0, Math.min(100, pct)).toFixed(1)}%` }} />
      </div>
    </>
  );
}
