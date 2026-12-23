import { useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { api } from '../api';
import { useI18n } from '../lib/i18n';
import {
  locDiagnoseAction,
  locDiagnoseActionWhy,
  locDiagnoseBaselineLabel,
  locDiagnoseCaveat,
  locDiagnoseEntryName,
  locDiagnoseEstimate,
  locDiagnoseGroup,
  locDiagnoseTag,
} from '../lib/localizeData';
import { normalizeTheme, SKINS } from '../lib/skins';
import { resolveActiveProvider, useStore } from '../state/store';
import {
  fmtBytes,
  type DiagnoseAction,
  type DiagnoseEntry,
  type NavSection,
  type VirtualMemoryInfo,
} from '../types';
import { Icon } from './Icons';
import { LiquidButton, LiquidSegmented } from './LiquidKit';

type SubTab = 'actions' | 'breakdown' | 'growth';
type GrowthMode = 'recent' | 'snapshot';
type SnapBase = 'prev' | 'first';
type VmPresetMode = 'c_small_alt_auto' | 'move_off_c' | 'auto';

interface ParsedVmConfig {
  mode: VmPresetMode | 'custom';
  drive: string | null;
  activeAltDrive: string | null;
}

function extractDriveFromEntry(raw: string): string | null {
  const first = raw.trim().split(/\s+/)[0] || '';
  if (first.length >= 2 && first[1] === ':') {
    return first.slice(0, 2).toUpperCase();
  }
  return null;
}

function parseVmConfig(vm: VirtualMemoryInfo | null): ParsedVmConfig {
  if (!vm) return { mode: 'auto', drive: null, activeAltDrive: null };
  let activeAltDrive: string | null = null;
  for (const act of vm.activeEntries) {
    const drv = extractDriveFromEntry(act);
    if (drv && drv !== 'C:') {
      activeAltDrive = drv;
      break;
    }
  }
  if (vm.autoManaged) {
    return { mode: 'auto', drive: null, activeAltDrive };
  }
  let hasC = false;
  let cCapped = false;
  let altDrive: string | null = null;
  for (const raw of vm.configuredEntries) {
    const parts = raw.trim().split(/\s+/);
    const drv = extractDriveFromEntry(raw);
    if (!drv) continue;
    if (drv === 'C:') {
      hasC = true;
      const minMb = Number(parts[1] ?? '0');
      const maxMb = Number(parts[2] ?? '0');
      if (minMb > 0 && maxMb > 0 && maxMb <= 4096) cCapped = true;
    } else if (!altDrive) {
      altDrive = drv;
    }
  }
  if (!hasC && altDrive) {
    return { mode: 'move_off_c', drive: altDrive, activeAltDrive };
  }
  if (hasC && cCapped && altDrive) {
    return { mode: 'c_small_alt_auto', drive: altDrive, activeAltDrive };
  }
  return { mode: 'custom', drive: altDrive, activeAltDrive };
}

function fmtSignedBytes(delta: number): string {
  const abs = Math.abs(delta);
  const sign = delta > 0 ? '+' : delta < 0 ? '-' : '';
  return `${sign}${fmtBytes(abs)}`;
}

function fmtPct(bytes: number, total: number): string {
  if (total <= 0 || bytes <= 0) return '0%';
  const p = (bytes / total) * 100;
  if (p < 0.1) return '<0.1%';
  return p >= 10 ? `${p.toFixed(0)}%` : `${p.toFixed(1)}%`;
}

function GrowthRow({
  entry,
  mode,
  maxMetric,
  groupName,
  onOpen,
  onAsk,
}: {
  entry: DiagnoseEntry;
  mode: GrowthMode;
  maxMetric: number;
  groupName: string;
  onOpen: (path: string) => void;
  onAsk: (e: DiagnoseEntry) => void;
}) {
  const { t, isEn } = useI18n();
  const metric = mode === 'snapshot' ? Math.max(0, entry.deltaBytes ?? 0) : entry.recent30dBytes;
  const barW = maxMetric > 0 ? Math.max(4, Math.min(100, (metric / maxMetric) * 100)) : 0;
  const entryName = locDiagnoseEntryName(entry, isEn);

  return (
    <div className="diag-item">
      <div className="diag-item-main">
        <div className="diag-item-top">
          <span className="diag-item-name" title={entryName}>
            {entryName}
          </span>
          {groupName ? <span className="badge-soft">{groupName}</span> : null}
          {entry.tag ? <span className="diag-tag">{locDiagnoseTag(entry.tag, isEn)}</span> : null}
        </div>
        <div className="diag-item-path" title={entry.path}>
          {entry.path}
        </div>
        <div className="diag-mini-bar" aria-hidden="true">
          <i style={{ width: `${barW.toFixed(1)}%` }} />
        </div>
        <div className="diag-item-meta">
          <span>{t(`当前总计 ${entry.sizeText}`, `Total ${entry.sizeText}`)}</span>
          {mode === 'recent' && entry.recent7dBytes >= 10 * 1024 * 1024 ? (
            <span>
              {t(`近 7 天修改占用 ${fmtBytes(entry.recent7dBytes)}`, `7d modified: ${fmtBytes(entry.recent7dBytes)}`)}
            </span>
          ) : null}
        </div>
      </div>

      <div className="diag-item-right">
        <span className="diag-delta up">
          {mode === 'snapshot'
            ? fmtSignedBytes(entry.deltaBytes ?? 0)
            : `+${fmtBytes(entry.recent30dBytes)}`}
        </span>
        <span className="diag-delta-cap">
          {mode === 'snapshot' ? t('净增加', 'Net growth') : t('近 30 天修改占用', '30d modified')}
        </span>
        <div className="diag-row-acts">
          {entry.canOpen ? (
            <button type="button" className="mini-glass" onClick={() => onOpen(entry.path)}>
              {t('打开', 'Open')}
            </button>
          ) : null}
          <button type="button" className="mini-glass" onClick={() => onAsk(entry)}>
            {t('问 AI', 'Ask AI')}
          </button>
        </div>
      </div>
    </div>
  );
}

export function DiagnoseView() {
  const { t, isEn } = useI18n();
  const {
    diagnose,
    diagnosing,
    diagnoseProgress,
    diagnoseError,
    isElevated,
    theme,
    scan,
    deepScan,
    deepScanning,
    settings,
    agents,
    runDiagnose,
    relaunchAdmin,
    setCat,
    startScan,
    startDeepScan,
    sendChat,
    toast_,
  } = useStore(
    useShallow((s) => ({
      diagnose: s.diagnose,
      diagnosing: s.diagnosing,
      diagnoseProgress: s.diagnoseProgress,
      diagnoseError: s.diagnoseError,
      isElevated: s.isElevated,
      theme: s.theme,
      scan: s.scan,
      deepScan: s.deepScan,
      deepScanning: s.deepScanning,
      settings: s.settings,
      agents: s.agents,
      runDiagnose: s.runDiagnose,
      relaunchAdmin: s.relaunchAdmin,
      setCat: s.setCat,
      startScan: s.startScan,
      startDeepScan: s.startDeepScan,
      sendChat: s.sendChat,
      toast_: s.toast_,
    })),
  );
  const aiConnected = resolveActiveProvider(settings, agents).connected;

  const [tab, setTab] = useState<SubTab>('actions');
  const [growthMode, setGrowthMode] = useState<GrowthMode>('recent');
  const [snapBase, setSnapBase] = useState<SnapBase>('prev');
  const [hoverSeg, setHoverSeg] = useState<string | null>(null);
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [vmState, setVmState] = useState<VirtualMemoryInfo | null>(null);
  const [vmDrive, setVmDrive] = useState<string>('');
  const [vmBusyMode, setVmBusyMode] = useState<VmPresetMode | null>(null);

  const vmInfo = vmState ?? diagnose?.virtualMemory ?? null;
  const parsedVm = useMemo(() => parseVmConfig(vmInfo), [vmInfo]);
  const vmBusy = vmBusyMode !== null;

  useEffect(() => {
    const src = diagnose?.virtualMemory ?? null;
    if (src) {
      setVmState(src);
      const parsed = parseVmConfig(src);
      const preferredDrive =
        (parsed.drive && src.altDrives.some(([d]) => d === parsed.drive) && parsed.drive) ||
        (parsed.activeAltDrive &&
          src.altDrives.some(([d]) => d === parsed.activeAltDrive) &&
          parsed.activeAltDrive) ||
        src.altDrives[0]?.[0] ||
        '';
      setVmDrive((cur) =>
        cur && src.altDrives.some(([d]) => d === cur) ? cur : preferredDrive,
      );
    }
  }, [diagnose?.virtualMemory]);

  const applyVmPreset = async (mode: VmPresetMode) => {
    if (vmBusy) return;
    const chosen = vmDrive || vmInfo?.altDrives?.[0]?.[0] || diagnose?.bestAltDrive || null;
    const alreadySelected =
      mode === 'auto'
        ? parsedVm.mode === 'auto'
        : parsedVm.mode === mode && !!chosen && parsedVm.drive === chosen;
    if (alreadySelected) {
      toast_(
        vmInfo?.pendingReboot
          ? t(
              '当前已选定该方案，点击开始菜单「重启」（非关机）即可生效',
              'This preset is already saved — click Restart (not Shut down) to apply.',
            )
          : t('当前已处于该虚拟内存方案，无需重复写入', 'This virtual memory preset is already active.'),
      );
      return;
    }
    setVmBusyMode(mode);
    try {
      const next = await api.configureVirtualMemory(mode, mode === 'auto' ? null : chosen);
      setVmState(next);
      if (mode !== 'auto' && chosen) {
        setVmDrive(chosen);
      }
      toast_(
        mode === 'auto'
          ? t(
              '已恢复 Windows 自动管理虚拟内存，请点击开始菜单「重启」生效',
              'Restored Windows automatic pagefile management. Restart your PC to apply.',
            )
          : mode === 'move_off_c'
            ? t(
                `已配置虚拟内存迁至 ${chosen} 盘并解除 C 盘保底，请点开始菜单「重启」（非关机）立即生效`,
                `Moved pagefile to ${chosen} and cleared C: reserve. Click Restart (not Shut down) to apply.`,
              )
            : t(
                `已锁定 C 盘分页文件 1～2 GB 并由 ${chosen} 盘分担，请点开始菜单「重启」（非关机）立即生效`,
                `Capped C: pagefile at 1–2 GB and offloaded overflow to ${chosen}. Click Restart (not Shut down) to apply.`,
              ),
      );
    } catch (e) {
      toast_(String(e));
    } finally {
      setVmBusyMode(null);
    }
  };

  useEffect(() => {
    if (!diagnose && !diagnosing && !diagnoseError) {
      runDiagnose();
    }
  }, [diagnose, diagnosing, diagnoseError, runDiagnose]);

  useEffect(() => {
    if (diagnose && diagnose.groups.length > 0 && Object.keys(openGroups).length === 0) {
      setOpenGroups({ [diagnose.groups[0].id]: true });
    }
  }, [diagnose, openGroups]);

  const skin = SKINS[normalizeTheme(theme)];
  const palette = skin.treePalette;

  const segments = useMemo(() => {
    if (!diagnose || diagnose.totalBytes <= 0) return [];
    const list = diagnose.groups.map((g, idx) => ({
      id: g.id,
      name: locDiagnoseGroup(g, isEn).name,
      bytes: g.bytes,
      share: (g.bytes / diagnose.totalBytes) * 100,
      color: palette[idx % palette.length],
      clickable: true,
    }));
    if (diagnose.otherBytes > 0) {
      list.push({
        id: 'other',
        name: t('其他系统文件', 'Other System Files'),
        bytes: diagnose.otherBytes,
        share: (diagnose.otherBytes / diagnose.totalBytes) * 100,
        color: 'var(--w-scroll-hover)',
        clickable: false,
      });
    }
    return list;
  }, [diagnose, palette, isEn, t]);

  const groupNameMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const g of diagnose?.groups ?? []) {
      m.set(g.id, locDiagnoseGroup(g, isEn).name);
    }
    return m;
  }, [diagnose, isEn]);

  const openPath = (path: string) => {
    api.openInExplorer(path).catch((err) => toast_(t(`打开失败：${String(err)}`, `Failed to open: ${String(err)}`)));
  };

  const askAboutEntry = (e: DiagnoseEntry) => {
    const name = locDiagnoseEntryName(e, isEn);
    const extra = isEn
      ? e.recent30dBytes >= 50 * 1024 * 1024
        ? ` (currently ${e.sizeText}, ${fmtBytes(e.recent30dBytes)} modified in last 30 days)`
        : ` (currently ${e.sizeText})`
      : e.recent30dBytes >= 50 * 1024 * 1024
        ? `（当前 ${e.sizeText}，近 30 天修改文件占用 ${fmtBytes(e.recent30dBytes)}）`
        : `（当前 ${e.sizeText}）`;
    sendChat(
      t(
        `请用大白话精简告诉我 C 盘里的「${e.name}」（路径：${e.path}）${extra}里哪些放心删、哪些建议删、哪些别碰，能删的直接放到左侧「AI 推荐」。`,
        `In plain English, explain what "${name}" (${e.path})${extra} is on drive C:, what is safe to delete vs keep, and queue safe cleanup candidates into "AI Picks".`,
      ),
    );
  };

  const runAction = async (act: DiagnoseAction) => {
    try {
      if (
        act.actionKind === 'virtual_memory' ||
        act.actionKind === 'system_protection' ||
        act.actionKind === 'cleanmgr' ||
        act.actionKind === 'storage_sense' ||
        act.actionKind === 'installed_apps'
      ) {
        const msg = await api.openSystemTool(act.actionTarget || act.actionKind);
        toast_(msg);
      } else if (act.actionKind === 'nav') {
        const raw = act.actionTarget === 'move' ? 'apps' : act.actionTarget;
        const target = raw as NavSection;
        setCat(target);
        if ((target === 'sys' || target === 'deep') && !scan && !deepScan && !deepScanning) {
          void startScan();
        } else if (target === 'deep' && !deepScan && !deepScanning) {
          void startDeepScan();
        }
      } else if (act.actionKind === 'open_path' && act.actionTarget) {
        await api.openInExplorer(act.actionTarget);
      } else if (act.actionKind === 'ask_ai' && act.actionTarget) {
        if (isEn && act.id === 'act_user_hidden') {
          const pathPart = act.actionTarget.split('：').slice(1).join('：');
          sendChat(
            `Please inspect these large C: folders in plain English and tell me what is Safe, Suggested, or Keep. Queue safe items into AI Picks: ${pathPart || act.actionTarget}`,
          );
        } else {
          sendChat(act.actionTarget);
        }
      }
    } catch (e) {
      toast_(String(e));
    }
  };

  const copyCommand = async (id: string, cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedId(id);
      toast_(
        t(
          '命令已复制，请右键开始菜单打开「终端（管理员）」后粘贴运行',
          'Command copied — right-click Start → Terminal (Admin) and paste to run',
        ),
      );
      window.setTimeout(() => {
        setCopiedId((cur) => (cur === id ? null : cur));
      }, 2200);
    } catch {
      toast_(t('复制失败，请手动选中命令复制', 'Copy failed — please select and copy manually'));
    }
  };

  const jumpToGroup = (id: string) => {
    setTab('breakdown');
    setOpenGroups((prev) => ({ ...prev, [id]: true }));
  };

  const usedPct =
    diagnose && diagnose.totalBytes > 0
      ? Math.min(100, (diagnose.usedBytes / diagnose.totalBytes) * 100)
      : 0;
  const activeDiff =
    diagnose && snapBase === 'first' && diagnose.vsFirst ? diagnose.vsFirst : diagnose?.vsPrev ?? null;
  const hasSnapshotDiff = !!diagnose?.vsPrev;
  const effectiveGrowthMode: GrowthMode =
    growthMode === 'snapshot' && hasSnapshotDiff ? 'snapshot' : 'recent';
  const growthList =
    effectiveGrowthMode === 'snapshot'
      ? activeDiff?.growers ?? []
      : diagnose?.recentGrowers ?? [];
  const maxGrowthMetric = growthList.reduce((m, e) => {
    const v = effectiveGrowthMode === 'snapshot' ? Math.max(0, e.deltaBytes ?? 0) : e.recent30dBytes;
    return Math.max(m, v);
  }, 0);

  const progPct =
    diagnoseProgress && diagnoseProgress.total > 0
      ? Math.max(8, Math.min(100, (diagnoseProgress.done / diagnoseProgress.total) * 100))
      : 16;

  return (
    <div className="view-pad">
      <div className="view-head glass-card">
        <div className="view-head-copy">
          <h2>
            {t('C 盘空间体检', 'C: Drive Diagnostics')}
            {diagnose ? (
              <span className="view-stat">
                {t(`已用 ${usedPct.toFixed(0)}%`, `${usedPct.toFixed(0)}% used`)}
              </span>
            ) : null}
          </h2>
          <p>
            {t(
              '把普通垃圾清理看不见的虚拟内存、隐藏目录、社交与浏览器离线膨胀、系统更新一并拆清楚，并记录快照追踪空间变化。',
              'Breaks down what regular cleaners miss — pagefile, hibernation, hidden dot-folders, chat/browser bloat & Windows updates — with snapshot diff tracking.',
            )}
          </p>
        </div>
        <div className="view-head-acts">
          <LiquidButton
            variant="glass"
            size="sm"
            onClick={() =>
              api.openSystemTool('storage_sense').then(toast_).catch((e) => toast_(String(e)))
            }
          >
            <Icon name="external" />
            {t('存储感知', 'Storage Sense')}
          </LiquidButton>
          <LiquidButton variant="primary" size="sm" disabled={diagnosing} onClick={runDiagnose}>
            <Icon name="refresh" />
            {diagnosing ? t('体检中…', 'Analyzing…') : t('重新体检', 'Re-analyze')}
          </LiquidButton>
        </div>
      </div>

      {diagnosing && !diagnose ? (
        <div className="glass-sheet diag-loading">
          <div className="diag-loading-top">
            <b>
              {t(
                '正在深入分析 C 盘空间去向与近期修改文件占用…',
                'Analyzing C: drive storage breakdown & recent growth…',
              )}
            </b>
            <span>{Math.round(progPct)}%</span>
          </div>
          <div className="diag-prog">
            <i style={{ width: `${progPct.toFixed(1)}%` }} />
          </div>
          <div className="muted-txt">
            {t(
              `当前检查：${diagnoseProgress?.name || '读取目录信息'}（全程只读，不会改动任何文件）`,
              `Inspecting: ${diagnoseProgress?.name || 'reading folders'} (strictly read-only)`,
            )}
          </div>
        </div>
      ) : diagnoseError && !diagnose ? (
        <div className="empty-sheet glass-sheet">
          <b>{t('体检未能完成', 'Analysis Failed')}</b>
          <p>{diagnoseError}</p>
          <LiquidButton variant="primary" size="sm" onClick={runDiagnose}>
            {t('重试体检', 'Retry')}
          </LiquidButton>
        </div>
      ) : diagnose ? (
        <>
          {diagnoseError ? (
            <div className="errbar">
              {t(`重新体检失败：${diagnoseError}`, `Re-analysis failed: ${diagnoseError}`)}
            </div>
          ) : null}
          <div className="glass-card diag-summary">
            {diagnosing ? (
              <div className="diag-prog diag-prog-slim" aria-label={t('正在刷新体检', 'Refreshing diagnostics')}>
                <i style={{ width: `${progPct.toFixed(1)}%` }} />
              </div>
            ) : null}

            <div className="diag-cap-row">
              <div className="diag-cap-main">
                <span className="diag-cap-kicker">{t('本地磁盘 (C:) 当前可用', 'Local Disk (C:) Free Space')}</span>
                <div className="diag-cap-num">
                  <b>{fmtBytes(diagnose.freeBytes)}</b>
                  <span>
                    {t(
                      `已用 ${fmtBytes(diagnose.usedBytes)} · 共 ${fmtBytes(diagnose.totalBytes)}`,
                      `${fmtBytes(diagnose.usedBytes)} used · ${fmtBytes(diagnose.totalBytes)} total`,
                    )}
                  </span>
                </div>
              </div>
              <div className="diag-cap-badges">
                {diagnose.vsPrev ? (
                  <span
                    className={`diag-pill ${
                      diagnose.vsPrev.usedDeltaBytes > 20 * 1024 * 1024
                        ? 'up'
                        : diagnose.vsPrev.usedDeltaBytes < -20 * 1024 * 1024
                          ? 'down'
                          : ''
                    }`}
                  >
                    {t(
                      `较 ${diagnose.vsPrev.baselineLabel} 已用 ${fmtSignedBytes(diagnose.vsPrev.usedDeltaBytes)}`,
                      `vs ${locDiagnoseBaselineLabel(diagnose.vsPrev.baselineLabel, true)}: ${fmtSignedBytes(diagnose.vsPrev.usedDeltaBytes)}`,
                    )}
                  </span>
                ) : (
                  <span className="diag-pill">
                    {t(
                      '已建立第 1 份基准快照 · 下次可对比净增长',
                      'Baseline snapshot #1 saved — re-run later to diff net growth',
                    )}
                  </span>
                )}
                {!isElevated && !diagnose.shadowReadable ? (
                  <button
                    type="button"
                    className="mini-glass"
                    onClick={() => relaunchAdmin()}
                  >
                    {t('管理员重启看还原点', 'Admin to Read Restore Points')}
                  </button>
                ) : null}
              </div>
            </div>

            <div className="diag-stack" role="img" aria-label={t('C 盘空间构成比例', 'C: drive space breakdown')}>
              {segments.map((seg) => (
                <button
                  key={seg.id}
                  type="button"
                  disabled={!seg.clickable}
                  className={`diag-seg ${hoverSeg && hoverSeg !== seg.id ? 'dim' : ''}`}
                  style={{
                    width: `${Math.max(0.8, seg.share).toFixed(2)}%`,
                    background: seg.color,
                  }}
                  title={`${seg.name}: ${fmtBytes(seg.bytes)} (${fmtPct(seg.bytes, diagnose.totalBytes)})`}
                  onMouseEnter={() => setHoverSeg(seg.id)}
                  onMouseLeave={() => setHoverSeg(null)}
                  onClick={() => seg.clickable && jumpToGroup(seg.id)}
                />
              ))}
            </div>

            <div className="diag-legend">
              {segments.map((seg) => (
                <button
                  key={seg.id}
                  type="button"
                  disabled={!seg.clickable}
                  className={`diag-leg-item ${hoverSeg === seg.id ? 'on' : ''}`}
                  onMouseEnter={() => setHoverSeg(seg.id)}
                  onMouseLeave={() => setHoverSeg(null)}
                  onClick={() => seg.clickable && jumpToGroup(seg.id)}
                >
                  <i style={{ background: seg.color }} aria-hidden="true" />
                  <span>{seg.name}</span>
                  <b>{fmtBytes(seg.bytes)}</b>
                  <em>{fmtPct(seg.bytes, diagnose.totalBytes)}</em>
                </button>
              ))}
              <span className="diag-leg-item free">
                <i aria-hidden="true" />
                <span>{t('可用空间', 'Free Space')}</span>
                <b>{fmtBytes(diagnose.freeBytes)}</b>
                <em>{fmtPct(diagnose.freeBytes, diagnose.totalBytes)}</em>
              </span>
            </div>
          </div>

          <div className="diag-tab-row">
            <LiquidSegmented
              theme={theme}
              width={isEn ? 380 : 340}
              height={34}
              value={tab}
              onChange={setTab}
              options={[
                { value: 'actions', label: t(`恢复建议 (${diagnose.actions.length})`, `Actions (${diagnose.actions.length})`) },
                { value: 'breakdown', label: t(`空间去哪了 (${diagnose.groups.length})`, `Breakdown (${diagnose.groups.length})`) },
                { value: 'growth', label: t('谁在悄悄涨', 'Growth Tracker') },
              ]}
            />
            <span className="muted-txt">
              {t(
                `耗时 ${(diagnose.elapsedMs / 1000).toFixed(1)} 秒 · 已存 ${diagnose.snapshotCount} 份快照`,
                `${(diagnose.elapsedMs / 1000).toFixed(1)}s · ${diagnose.snapshotCount} snapshot${diagnose.snapshotCount === 1 ? '' : 's'}`,
              )}
            </span>
          </div>

          {tab === 'actions' ? (
            <div className="diag-actions">
              {diagnose.actions.map((act) => {
                const locAct = locDiagnoseAction(act, isEn);
                return (
                <div key={act.id} className="glass-card diag-act-card">
                  <div className="diag-act-head">
                    <div className="diag-act-title-wrap">
                      <span className={`tag ${act.priority === 'high' ? 'safe' : act.priority === 'medium' ? 'suggest' : 'mute'}`}>
                        {locAct.prio}
                      </span>
                      <h3>{locAct.title}</h3>
                    </div>
                    <span className="diag-act-est">{locDiagnoseEstimate(act.estimateText, isEn)}</span>
                  </div>
                  <p className="diag-act-why">{locDiagnoseActionWhy(act, isEn)}</p>
                  {act.id === 'act_pagefile' && vmInfo ? (
                    <div className="vm-box">
                      <div className="vm-status-row">
                        <span className={`vm-pill ${vmInfo.pendingReboot ? 'ok' : vmInfo.autoManaged ? 'warn' : 'ok'}`}>
                          {vmInfo.pendingReboot
                            ? t('新配置已写入 · 重启后生效', 'Saved · Restart to Apply')
                            : vmInfo.autoManaged
                              ? t('当前状态：系统自动管理', 'Status: Windows Auto-Managed')
                              : t('当前状态：已手动配置', 'Status: Custom Configured')}
                        </span>
                        {vmInfo.ramTotalMb > 0 ? (
                          <span className="vm-pill">
                            {t(
                              `物理内存 ${(vmInfo.ramTotalMb / 1024).toFixed(0)} GB · 已提交 ${(vmInfo.commitUsedMb / 1024).toFixed(1)} GB`,
                              `RAM ${(vmInfo.ramTotalMb / 1024).toFixed(0)} GB · Commit ${(vmInfo.commitUsedMb / 1024).toFixed(1)} GB`,
                            )}
                          </span>
                        ) : null}
                        {vmInfo.pagefileOnOsVolume ? (
                          <span
                            className="vm-pill warn"
                            title={t(
                              'Windows 当前开启了系统盘强制保底策略，会阻止手动将 C 盘设为无分页文件（点下方一键迁离会自动解除）',
                              'Windows currently enforces a reserve pagefile on C: (cleared automatically when moving completely off C:)',
                            )}
                          >
                            {t('系统盘强制保底已开', 'OS Reserve Enforced')}
                          </span>
                        ) : null}
                        {vmInfo.hiberbootEnabled ? (
                          <span
                            className="vm-pill"
                            title={t(
                              '快速启动开启时，「关机」不会重置分页文件，必须点「重启」',
                              'With Fast Startup enabled, Shut down will not reset pagefile — use Restart',
                            )}
                          >
                            {t('须点「重启」（勿选关机）', 'Use Restart (Not Shut Down)')}
                          </span>
                        ) : null}
                      </div>

                      {vmInfo.activeEntries.length > 0 ? (
                        <div className="vm-meta-line">
                          <span>{t('当前生效：', 'Active now: ')}</span>
                          <code>{vmInfo.activeEntries.join('  |  ')}</code>
                        </div>
                      ) : null}

                      {vmInfo.configuredEntries.length > 0 ? (
                        <div className="vm-meta-line">
                          <span>
                            {vmInfo.pendingReboot
                              ? t('重启后生效：', 'After restart: ')
                              : t('已登记规则：', 'Saved rule: ')}
                          </span>
                          <code>{vmInfo.configuredEntries.join('  |  ')}</code>
                        </div>
                      ) : null}

                      {vmInfo.orphanPagefiles.length > 0 ? (
                        <div className="vm-orphan-note">
                          {t(
                            `检测到其他盘存在历史废弃分页文件（未激活）：${vmInfo.orphanPagefiles.map(([p, sz]) => `${p} (${fmtBytes(sz)})`).join('、')}。`,
                            `Inactive legacy pagefiles found on other drives: ${vmInfo.orphanPagefiles.map(([p, sz]) => `${p} (${fmtBytes(sz)})`).join(', ')}.`,
                          )}
                        </div>
                      ) : null}

                      {vmInfo.altDrives.length > 0 || !vmInfo.autoManaged ? (
                        <div className="vm-controls">
                          {vmInfo.altDrives.length > 0 ? (
                            <div className="vm-drive-pick">
                              <span>{t('分担分区：', 'Target drive: ')}</span>
                              {vmInfo.altDrives.map(([drv, freeGb]) => {
                                const selectedDrv = vmDrive || vmInfo.altDrives[0][0];
                                const isSavedDrive = !vmInfo.autoManaged && parsedVm.drive === drv;
                                return (
                                  <button
                                    key={drv}
                                    type="button"
                                    className={`deep-gpill ${selectedDrv === drv ? 'on' : ''}`}
                                    disabled={vmBusy}
                                    onClick={() => setVmDrive(drv)}
                                    title={
                                      isSavedDrive
                                        ? t('当前方案已配置到此分区', 'Currently configured target drive')
                                        : undefined
                                    }
                                  >
                                    {isSavedDrive ? <i className="vm-drv-dot" aria-hidden="true" /> : null}
                                    <span>{t(`${drv.replace(/:$/, '')} 盘`, `Drive ${drv.replace(/:$/, '')}:`)}</span>
                                    <em>{t(`剩 ${freeGb.toFixed(0)} GB`, `${freeGb.toFixed(0)} GB free`)}</em>
                                  </button>
                                );
                              })}
                            </div>
                          ) : null}
                          {(() => {
                            const selectedDrv = vmDrive || vmInfo.altDrives[0]?.[0] || '';
                            const drvLetter = selectedDrv.replace(/:$/, '');
                            const isHybridActive =
                              parsedVm.mode === 'c_small_alt_auto' &&
                              !!selectedDrv &&
                              parsedVm.drive === selectedDrv;
                            const isMoveOffActive =
                              parsedVm.mode === 'move_off_c' &&
                              !!selectedDrv &&
                              parsedVm.drive === selectedDrv;
                            const isAutoActive = parsedVm.mode === 'auto';
                            const savedOnOtherDrive =
                              !vmInfo.autoManaged &&
                              !!parsedVm.drive &&
                              !!selectedDrv &&
                              parsedVm.drive !== selectedDrv;
                            const activeBadgeText = vmInfo.pendingReboot
                              ? t('已写入 · 重启生效', 'Saved · Restart')
                              : t('当前生效', 'Active');

                            return (
                              <>
                                {savedOnOtherDrive ? (
                                  <div className="vm-drive-hint">
                                    {t(
                                      `当前已配置在 ${parsedVm.drive?.replace(/:$/, '')} 盘；点击下方对应方案即可改迁至 ${drvLetter} 盘`,
                                      `Currently configured on ${parsedVm.drive}; click a preset below to switch to ${selectedDrv}`,
                                    )}
                                  </div>
                                ) : null}
                                {isElevated ? (
                                  <div className="vm-mode-grid" role="radiogroup" aria-label={t('虚拟内存配置方案', 'Virtual memory preset')}>
                                    {vmInfo.altDrives.length > 0 ? (
                                      <>
                                        <button
                                          type="button"
                                          role="radio"
                                          aria-checked={isHybridActive}
                                          className={`vm-mode-btn ${isHybridActive ? 'active' : ''}`}
                                          disabled={vmBusy}
                                          onClick={() => void applyVmPreset('c_small_alt_auto')}
                                        >
                                          <div className="vm-mode-top">
                                            <b>
                                              {t(
                                                `C 盘限 1~2 GB + ${drvLetter} 盘分担`,
                                                `Cap C: 1–2 GB + ${drvLetter}: Offload`,
                                              )}
                                            </b>
                                            {vmBusyMode === 'c_small_alt_auto' ? (
                                              <span className="vm-mode-badge">{t('写入中…', 'Applying…')}</span>
                                            ) : isHybridActive ? (
                                              <span className="vm-mode-badge on">
                                                <Icon name="check" />
                                                {activeBadgeText}
                                              </span>
                                            ) : (
                                              <span className="vm-mode-badge rec">{t('推荐', 'Best')}</span>
                                            )}
                                          </div>
                                          <span className="vm-mode-sub">
                                            {t('兼顾 C 盘省空间与系统蓝屏排错日志', 'Saves C: space while keeping crash dumps')}
                                          </span>
                                        </button>

                                        <button
                                          type="button"
                                          role="radio"
                                          aria-checked={isMoveOffActive}
                                          className={`vm-mode-btn ${isMoveOffActive ? 'active' : ''}`}
                                          disabled={vmBusy}
                                          onClick={() => void applyVmPreset('move_off_c')}
                                          title={
                                            vmInfo.pagefileOnOsVolume
                                              ? t(
                                                  '将 C 盘设为无分页文件并关闭系统强制保底（注意：若 C 盘开启了 BitLocker 而目标盘未加密，换出内存页将落在未加密分区，且不保存蓝屏转储）',
                                                  'Removes pagefile from C: completely (crash dumps disabled; check BitLocker if moving to an unencrypted drive)',
                                                )
                                              : t(
                                                  '将 C 盘设为无分页文件（将不保存蓝屏转储）',
                                                  'Removes pagefile from C: completely (BSOD crash dumps disabled)',
                                                )
                                          }
                                        >
                                          <div className="vm-mode-top">
                                            <b>
                                              {t(
                                                `彻底迁离 C 盘（仅用 ${drvLetter} 盘）`,
                                                `Move Completely to ${drvLetter}:`,
                                              )}
                                            </b>
                                            {vmBusyMode === 'move_off_c' ? (
                                              <span className="vm-mode-badge">{t('写入中…', 'Applying…')}</span>
                                            ) : isMoveOffActive ? (
                                              <span className="vm-mode-badge on">
                                                <Icon name="check" />
                                                {activeBadgeText}
                                              </span>
                                            ) : null}
                                          </div>
                                          <span className="vm-mode-sub">
                                            {t('C 盘零分页占用（不保存蓝屏转储）', 'Zero C: pagefile (disables BSOD crash dumps)')}
                                          </span>
                                        </button>
                                      </>
                                    ) : null}

                                    <button
                                      type="button"
                                      role="radio"
                                      aria-checked={isAutoActive}
                                      className={`vm-mode-btn ${isAutoActive ? 'active' : ''}`}
                                      disabled={vmBusy}
                                      onClick={() => void applyVmPreset('auto')}
                                    >
                                      <div className="vm-mode-top">
                                        <b>{t('恢复系统自动管理', 'Windows Auto-Manage')}</b>
                                        {vmBusyMode === 'auto' ? (
                                          <span className="vm-mode-badge">{t('写入中…', 'Applying…')}</span>
                                        ) : isAutoActive ? (
                                          <span className="vm-mode-badge on">
                                            <Icon name="check" />
                                            {activeBadgeText}
                                          </span>
                                        ) : null}
                                      </div>
                                      <span className="vm-mode-sub">
                                        {t('交还 Windows 默认自动分配各盘分页', 'Default automatic sizing by Windows')}
                                      </span>
                                    </button>
                                  </div>
                                ) : (
                                  <div className="vm-btn-row">
                                    <LiquidButton
                                      variant="primary"
                                      size="sm"
                                      onClick={() => void relaunchAdmin()}
                                    >
                                      <Icon name="shield" />
                                      {t('以管理员重启后一键配置（避开系统老弹窗）', 'Relaunch as Admin for One-Click Setup')}
                                    </LiquidButton>
                                  </div>
                                )}
                              </>
                            );
                          })()}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                  {act.command ? (
                    <details className="diag-adv-details">
                      <summary>
                        {t(
                          '进阶手动命令行操作（普通用户无需操作，点击展开）',
                          'Advanced manual command (optional — click to expand)',
                        )}
                      </summary>
                      <div className="diag-adv-body">
                        {act.command.toLowerCase().includes('powercfg') ? (
                          <div className="diag-cmd-warn">
                            {t(
                              '温馨提示：笔记本电脑建议保留休眠功能；关闭后合盖长时间放置可能增加耗电，且快速启动将一并停用。',
                              'Tip: Keep hibernation enabled on laptops. Disabling it also turns off Fast Startup and may drain battery when sleeping.',
                            )}
                          </div>
                        ) : null}
                        {locAct.steps.length > 0 ? (
                          <ol className="diag-steps">
                            {locAct.steps.map((s, idx) => (
                              <li key={idx}>{s}</li>
                            ))}
                          </ol>
                        ) : null}
                        <div className="diag-cmd-box">
                          <code>{act.command}</code>
                          <button
                            type="button"
                            className="mini-glass"
                            onClick={() => copyCommand(act.id, act.command)}
                          >
                            <Icon name={copiedId === act.id ? 'check' : 'copy'} />
                            {copiedId === act.id ? t('已复制', 'Copied') : t('复制命令', 'Copy')}
                          </button>
                        </div>
                        {locAct.cmdHint ? (
                          <div className="diag-cmd-hint">{locAct.cmdHint}</div>
                        ) : null}
                      </div>
                    </details>
                  ) : (
                    <>
                      {locAct.steps.length > 0 ? (
                        <ol className="diag-steps">
                          {locAct.steps.map((s, idx) => (
                            <li key={idx}>{s}</li>
                          ))}
                        </ol>
                      ) : null}
                      {locAct.cmdHint ? (
                        <div className="diag-cmd-hint">{locAct.cmdHint}</div>
                      ) : null}
                    </>
                  )}
                  {act.actionKind !== 'none' && act.actionLabel ? (
                    <div className="diag-act-foot">
                      <LiquidButton
                        variant={act.priority === 'high' ? 'primary' : 'glass'}
                        size="sm"
                        onClick={() => runAction(act)}
                      >
                        {locAct.label}
                      </LiquidButton>
                      {aiConnected && act.id === 'act_chat_browser' && act.actionTarget ? (
                        <LiquidButton
                          variant="glass"
                          size="sm"
                          onClick={() => {
                            const isBrowser =
                              act.actionTarget.toLowerCase().includes('edge\\user data') ||
                              act.actionTarget.toLowerCase().includes('chrome\\user data');
                            const prompt = isBrowser
                              ? t(
                                  `请帮我检查「${act.actionTarget}」里哪些网页缓存可以放心删，用大白话精简告诉我结论，能删的直接放到左侧「AI 推荐」（绝不碰书签、密码和登录态）。`,
                                  `Inspect "${act.actionTarget}" and tell me in plain English which browser caches are safe to clear without touching bookmarks, passwords, or logins. Queue safe items into "AI Picks".`,
                                )
                              : t(
                                  `请帮我检查「${act.actionTarget}」里哪些缓存或旧更新包能删，用大白话精简告诉我哪些放心删、哪些别碰，能删的直接放到左侧「AI 推荐」。`,
                                  `Inspect "${act.actionTarget}" and tell me in plain English which caches or old updaters are safe to delete vs keep. Queue safe items into "AI Picks".`,
                                );
                            sendChat(prompt);
                          }}
                        >
                          {act.actionTarget.toLowerCase().includes('edge\\user data') ||
                          act.actionTarget.toLowerCase().includes('chrome\\user data')
                            ? t('让 AI 查旧站点与子目录', 'Ask AI to Inspect Profile')
                            : t('让 AI 查缓存子目录', 'Ask AI to Inspect Caches')}
                        </LiquidButton>
                      ) : null}
                    </div>
                  ) : null}
                </div>
                );
              })}
            </div>
          ) : null}

          {tab === 'breakdown' ? (
            <div className="diag-groups">
              {diagnose.groups.map((g, idx) => {
                const isOpen = !!openGroups[g.id];
                const color = palette[idx % palette.length];
                const locG = locDiagnoseGroup(g, isEn);
                const maxItem = g.items.reduce(
                  (m, it) => (it.hardlinkNote ? m : Math.max(m, it.bytes)),
                  0,
                );
                return (
                  <div key={g.id} className="glass-sheet diag-group">
                    <button
                      type="button"
                      className="diag-group-head"
                      aria-expanded={isOpen}
                      onClick={() =>
                        setOpenGroups((prev) => ({ ...prev, [g.id]: !prev[g.id] }))
                      }
                    >
                      <span className="diag-dot" style={{ background: color }} aria-hidden="true" />
                      <div className="diag-group-copy">
                        <div className="diag-group-title">
                          <b>{locG.name}</b>
                          {g.recent30dBytes >= 150 * 1024 * 1024 ? (
                            <span className="diag-chip">
                              {t(`近 30 天修改占用 ${fmtBytes(g.recent30dBytes)}`, `30d modified ${fmtBytes(g.recent30dBytes)}`)}
                            </span>
                          ) : null}
                          {g.deltaBytes ? (
                            <span className={`diag-chip ${g.deltaBytes > 0 ? 'up' : 'down'}`}>
                              {t(`较上次 ${fmtSignedBytes(g.deltaBytes)}`, `Delta ${fmtSignedBytes(g.deltaBytes)}`)}
                            </span>
                          ) : null}
                        </div>
                        <p>{locG.summary}</p>
                      </div>
                      <div className="diag-group-size">
                        <b>{g.sizeText}</b>
                        <span>{fmtPct(g.bytes, diagnose.totalBytes)}</span>
                      </div>
                      <Icon name="chev" className={`diag-chev ${isOpen ? 'open' : ''}`} />
                    </button>

                    {isOpen ? (
                      <div className="diag-group-body">
                        {g.items.length === 0 ? (
                          <div className="diag-empty-sub">
                            {t('该分类下暂未发现大于 25 MB 的条目。', 'No entries over 25 MB found in this category.')}
                          </div>
                        ) : (
                          g.items.map((it) => {
                            const w =
                              !it.hardlinkNote && maxItem > 0
                                ? Math.max(3, Math.min(100, (it.bytes / maxItem) * 100))
                                : 0;
                            const itemName = locDiagnoseEntryName(it, isEn);
                            return (
                              <div key={`${it.path}-${it.name}`} className="diag-item">
                                <div className="diag-item-main">
                                  <div className="diag-item-top">
                                    <span className="diag-item-name" title={itemName}>
                                      {itemName}
                                    </span>
                                    {it.tag ? (
                                      <span className="diag-tag">{locDiagnoseTag(it.tag, isEn)}</span>
                                    ) : null}
                                    {it.recent30dBytes >= 100 * 1024 * 1024 ? (
                                      <span className="diag-chip">
                                        {t(`近 30 天 +${fmtBytes(it.recent30dBytes)}`, `30d +${fmtBytes(it.recent30dBytes)}`)}
                                      </span>
                                    ) : null}
                                    {it.deltaBytes ? (
                                      <span
                                        className={`diag-chip ${it.deltaBytes > 0 ? 'up' : 'down'}`}
                                      >
                                        {fmtSignedBytes(it.deltaBytes)}
                                      </span>
                                    ) : null}
                                  </div>
                                  <div className="diag-item-path" title={it.path}>
                                    {it.path}
                                  </div>
                                  {w > 0 ? (
                                    <div className="diag-mini-bar" aria-hidden="true">
                                      <i style={{ width: `${w.toFixed(1)}%`, background: color }} />
                                    </div>
                                  ) : null}
                                  {it.note && !isEn ? <div className="diag-item-note">{it.note}</div> : null}
                                </div>
                                <div className="diag-item-right">
                                  <span className="diag-item-val">{it.sizeText}</span>
                                  <div className="diag-row-acts">
                                    {it.canOpen ? (
                                      <button
                                        type="button"
                                        className="mini-glass"
                                        onClick={() => openPath(it.path)}
                                      >
                                        {t('打开', 'Open')}
                                      </button>
                                    ) : null}
                                    {!it.locked ? (
                                      <button
                                        type="button"
                                        className="mini-glass"
                                        onClick={() => askAboutEntry(it)}
                                      >
                                        {t('问 AI', 'Ask AI')}
                                      </button>
                                    ) : it.path.toLowerCase().includes('pagefile') ? (
                                      <button
                                        type="button"
                                        className="mini-glass"
                                        onClick={() =>
                                          api
                                            .openSystemTool('virtual_memory')
                                            .then(toast_)
                                            .catch((e) => toast_(String(e)))
                                        }
                                      >
                                        {t('去调整', 'Adjust')}
                                      </button>
                                    ) : it.path.toLowerCase().includes('system volume') ? (
                                      <button
                                        type="button"
                                        className="mini-glass"
                                        onClick={() =>
                                          api
                                            .openSystemTool('system_protection')
                                            .then(toast_)
                                            .catch((e) => toast_(String(e)))
                                        }
                                      >
                                        {t('去查看', 'Inspect')}
                                      </button>
                                    ) : null}
                                  </div>
                                </div>
                              </div>
                            );
                          })
                        )}
                      </div>
                    ) : null}
                  </div>
                );
              })}

              {diagnose.otherBytes > 0 ? (
                <div className="glass-card diag-other-note">
                  <div>
                    <b>
                      {t(
                        `其他系统文件与未展开目录：${fmtBytes(diagnose.otherBytes)}`,
                        `Other System Files & Minor Folders: ${fmtBytes(diagnose.otherBytes)}`,
                      )}
                    </b>
                    <p>
                      {t(
                        '包含 Windows 核心程序文件、休眠/还原点未开放读取部分、小于 25 MB 的零散目录以及系统卷元数据。如需逐项深挖，可让右侧 AI 助手协助检查。',
                        'Includes core Windows binaries, protected restore/hibernation segments, small folders under 25 MB, and volume metadata. Ask the AI Advisor on the right to inspect further.',
                      )}
                    </p>
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          {tab === 'growth' ? (
            <div className="diag-growth">
              <div className="glass-card diag-growth-bar">
                <div className="diag-growth-copy">
                  {hasSnapshotDiff ? (
                    effectiveGrowthMode === 'snapshot' && activeDiff ? (
                      <span>
                        {t('对比 ', 'Compared to ')}
                        <b>{locDiagnoseBaselineLabel(activeDiff.baselineLabel, isEn)}</b>
                        {t(' 快照：C 盘已用空间 ', ' snapshot: C: used space ')}
                        <b className={activeDiff.usedDeltaBytes > 0 ? 'txt-up' : 'txt-down'}>
                          {fmtSignedBytes(activeDiff.usedDeltaBytes)}
                        </b>
                        {t(
                          `（当时已用 ${fmtBytes(activeDiff.baselineUsedBytes)}）。`,
                          ` (was ${fmtBytes(activeDiff.baselineUsedBytes)}).`,
                        )}
                      </span>
                    ) : (
                      <span>
                        {t(
                          '按文件最近修改时间统计，找出 ',
                          'Ranked by file modification time — highlighting folders with the ',
                        )}
                        <b>{t('近 30 天修改文件占用最大', 'largest 30-day modified footprint')}</b>
                        {t(
                          ' 的目录（已自动排除系统核心库与静态软件本体）。',
                          ' (excluding static system libraries).',
                        )}
                      </span>
                    )
                  ) : (
                    <span>
                      {t('已将本次体检存为 ', 'Saved as ')}
                      <b>{t('第 1 份基准快照', 'Baseline Snapshot #1')}</b>
                      {t(
                        '；过几天再来点「重新体检」，就能精确对比每个目录净涨了多少。下面先按 ',
                        '. Re-analyze in a few days to see exact net growth per folder. Meanwhile, sorted by ',
                      )}
                      <b>{t('近 30 天修改文件占用', '30-day modified files')}</b>
                      {t(' 定位当前最活跃的占用来源：', ':')}
                    </span>
                  )}
                </div>
                {hasSnapshotDiff ? (
                  <div className="diag-growth-ctrls">
                    <LiquidSegmented
                      theme={theme}
                      width={isEn ? 236 : 216}
                      height={30}
                      value={effectiveGrowthMode}
                      onChange={setGrowthMode}
                      options={[
                        { value: 'recent', label: t('近 30 天修改占用', '30d Modified') },
                        { value: 'snapshot', label: t('历史快照对比', 'Snapshot Diff') },
                      ]}
                    />
                    {effectiveGrowthMode === 'snapshot' && diagnose.vsFirst ? (
                      <button
                        type="button"
                        className="mini-glass"
                        onClick={() => setSnapBase((b) => (b === 'prev' ? 'first' : 'prev'))}
                      >
                        {snapBase === 'prev'
                          ? t(
                              `改对比最早（${diagnose.vsFirst.baselineLabel}）`,
                              `Compare earliest (${locDiagnoseBaselineLabel(diagnose.vsFirst.baselineLabel, true)})`,
                            )
                          : t(
                              `改对比上次（${diagnose.vsPrev?.baselineLabel ?? ''}）`,
                              `Compare previous (${locDiagnoseBaselineLabel(diagnose.vsPrev?.baselineLabel ?? '', true)})`,
                            )}
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </div>

              {diagnose.pagefileBytes >= 8 * 1073741824 ? (
                <div className="diag-tip-strip">
                  <span>
                    {t('动态波动提示：虚拟内存文件 ', 'Dynamic size tip: ')}
                    <b>C:\pagefile.sys</b>
                    {t(' 当前占 ', ' currently uses ')}
                    <b>{fmtBytes(diagnose.pagefileBytes)}</b>
                    {t(
                      '。即使你没下载任何文件，高负载时它也会临时涨大十几 GB，导致可用空间肉眼可见缩水。',
                      '. Under heavy RAM load it can expand by 10+ GB automatically, making free space shrink even without downloads.',
                    )}
                  </span>
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() =>
                      api
                        .openSystemTool('virtual_memory')
                        .then(toast_)
                        .catch((e) => toast_(String(e)))
                    }
                  >
                    {t('去改放其他盘 →', 'Move to another drive →')}
                  </button>
                </div>
              ) : null}

              {growthList.length === 0 ? (
                <div className="empty-sheet glass-sheet">
                  <b>
                    {effectiveGrowthMode === 'snapshot'
                      ? t('相较基准快照，暂无明显净增目录', 'No significant folder growth since baseline')
                      : t('近 30 天内未发现大幅修改占用目录', 'No rapidly growing folders in the last 30 days')}
                  </b>
                  <p>
                    {effectiveGrowthMode === 'snapshot'
                      ? t(
                          '若总占用仍有波动，通常来自虚拟内存自动伸缩或刚产生的临时缓存。',
                          'Minor fluctuations usually come from dynamic pagefile sizing or fresh temp caches.',
                        )
                      : t(
                          '你可以切回「空间去哪了」查看历史存量占用最大的目录。',
                          'Switch to Breakdown to inspect existing large folders.',
                        )}
                  </p>
                </div>
              ) : (
                <div className="glass-sheet diag-growth-list">
                  {growthList.map((e) => (
                    <GrowthRow
                      key={e.path}
                      entry={e}
                      mode={effectiveGrowthMode}
                      maxMetric={maxGrowthMetric}
                      groupName={groupNameMap.get(e.groupId) ?? ''}
                      onOpen={openPath}
                      onAsk={askAboutEntry}
                    />
                  ))}
                </div>
              )}
            </div>
          ) : null}

          {diagnose.caveats.length > 0 ? (
            <div className="view-footnote diag-caveats">
              {diagnose.caveats.map((c, i) => (
                <div key={i}>• {locDiagnoseCaveat(c, isEn)}</div>
              ))}
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
