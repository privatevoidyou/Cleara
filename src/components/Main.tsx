import { memo, useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { api } from '../api';
import {
  collectAgentDrives,
  filterAgentItemsByDrive,
  normalizeAgentDriveFilter,
} from '../lib/aiSession';
import { filterQuickItemsForUnified } from '../lib/cleanHub';
import { riskLabel, useI18n } from '../lib/i18n';
import {
  locCatName,
  locRelTime,
  locScanItemLock,
  locScanItemName,
  locScanItemPath,
  locScanItemWhy,
} from '../lib/localizeData';
import { extractWhitelistTargets, isHighRiskPath } from '../lib/risk';
import {
  hasQuickScanResult,
  itemCleanedMb,
  LOCKED_CATS,
  resolveActiveProvider,
  useStore,
} from '../state/store';
import { fmtBytes, fmtSize, type ScanItem } from '../types';
import { AppsView } from './AppsView';
import { BoosterView } from './BoosterView';
import { DeepCleanView } from './DeepCleanView';
import { DiagnoseView } from './DiagnoseView';
import { Icon } from './Icons';
import { ItemContextMenu, type ContextMenuState } from './ItemContextMenu';
import { LeftoversPanel } from './LeftoversPanel';
import { LiquidButton } from './LiquidKit';
import { StartupView } from './StartupView';
import { TopBar } from './TopBar';

const SKELETON = [38, 52, 34, 46, 56, 40];

function getIdleScopes(t: (zh: string, en: string) => string) {
  return [
    {
      icon: 'sys',
      name: t('第 1 阶段 · 系统垃圾与常用缓存（约 2 秒就绪）', 'Phase 1 · System Temp & Daily Caches (~2s)'),
      desc: t(
        '用户临时文件、回收站、显卡着色器、常用浏览器缓存与失效快捷方式（零管理员权限，不碰 C:\\Windows）',
        'Temp files, Recycle Bin, GPU shader caches, browser caches & broken shortcuts (zero admin, C:\\Windows locked)',
      ),
    },
    {
      icon: 'harddrive',
      name: t('第 2 阶段 · 全盘软件大缓存与微信 / QQ（自动衔接）', 'Phase 2 · Full-Drive App Caches & Chat Media (Auto)'),
      desc: t(
        '自动遍历 C/D/E/F 全部本地磁盘，排查微信/QQ/飞书/钉钉、剪映、WPS、游戏与显卡旧驱动包，支持按 90 / 180 / 365 天筛选',
        'Auto-scans all fixed drives for chat media, creative apps, GPU driver unpacks & app caches with 90 / 180 / 365-day filters',
      ),
    },
    {
      icon: 'shield',
      name: t('高影响个人数据与大文件（默认绝不勾选）', 'High-Impact Personal Data & Large Files (Unchecked)'),
      desc: t(
        '重复安装包副本、200 MB+ 大文件、手机整机备份、文字聊天库与 AI 记忆均标红明示后果，由你单独确认',
        'Duplicate installers, 200 MB+ files, phone backups, chat DBs & AI history always stay unchecked with clear impact warnings',
      ),
    },
  ];
}

function getCatDesc(id: string, t: (zh: string, en: string) => string): string {
  switch (id) {
    case 'sys':
      return t('回收站、系统临时文件、显卡缓存与日志，均可放心清理', 'Recycle Bin, temp files, shader caches & logs — safe to clear');
    case 'app':
      return t('浏览器与常用软件的临时缓存，绝不删除聊天记录、照片与密码', 'Browser & app caches — never touches chats, photos, or passwords');
    case 'lnk':
      return t('桌面和开始菜单里指向已卸载软件的空快捷方式', 'Shortcuts pointing to uninstalled apps');
    case 'reg':
      return t('软件卸载后留下的失效登记记录，核对后可安全清理', 'Orphaned uninstall records safe to remove');
    case 'big':
      return t('超过 500 MB 的大文件，请确认不需要后再勾选', 'Files over 500 MB — review before selecting');
    case 'agent':
      return t('AI 助手为你排查出的可清理建议，默认未勾选', 'Cleanup suggestions from AI Advisor (unchecked by default)');
    default:
      return '';
  }
}

const Row = memo(function Row({
  item,
  rowState,
  rowPct,
  liveSizeText,
  activeFile,
  busy,
  onOpenContextMenu,
}: {
  item: ScanItem;
  rowState: 'normal' | 'queued' | 'active' | 'done';
  rowPct: number;
  liveSizeText: string;
  activeFile: string;
  busy: boolean;
  onOpenContextMenu: (menu: ContextMenuState) => void;
}) {
  const { t, isEn } = useI18n();
  const on = useStore((s) => !!s.checked[item.id]);
  const isOpenRaw = useStore((s) => !!s.open[item.id]);
  const toggle = useStore((s) => s.toggle);
  const toggleOpen = useStore((s) => s.toggleOpen);
  const sendChat = useStore((s) => s.sendChat);
  const whitelistItem = useStore((s) => s.whitelistItem);
  const toast_ = useStore((s) => s.toast_);

  const lockedCat = LOCKED_CATS.has(item.cat);
  const isOpen = !busy && isOpenRaw;
  const locked = item.pending || lockedCat || busy;
  const [locks, setLocks] = useState<string[] | null>(null);
  const [loadingLocks, setLoadingLocks] = useState(false);

  const isHighRiskItem = rowState === 'normal' && !lockedCat && isHighRiskPath(item.path);
  const canWhitelist =
    !busy &&
    !lockedCat &&
    item.id !== 'sys_recycle' &&
    extractWhitelistTargets(item.path).length > 0;

  const dispName = locScanItemName(item, isEn);
  const dispWhy = locScanItemWhy(item, isEn);

  const tag =
    rowState === 'done'
      ? { cls: 'safe', text: t('已清理', 'Cleaned'), excl: false }
      : rowState === 'active'
        ? { cls: 'cleaning', text: t('清理中', 'Cleaning'), excl: false }
        : rowState === 'queued'
          ? { cls: 'mute', text: t('等待中', 'Queued'), excl: false }
          : lockedCat
            ? { cls: 'mute', text: t('只读', 'Read-only'), excl: false }
            : isHighRiskItem
              ? { cls: 'ban', text: t('高影响 · 慎删', 'High Impact'), excl: true }
              : { cls: item.risk, text: riskLabel(item.risk, isEn), excl: false };

  useEffect(() => {
    if (!isOpen || locks !== null || lockedCat || item.pending) return;
    let alive = true;
    setLoadingLocks(true);
    api
      .locksForItem(item.id, item.cat, item.path)
      .then((r) => {
        if (!alive) return;
        setLocks(r);
        setLoadingLocks(false);
      })
      .catch(() => {
        if (!alive) return;
        setLocks([]);
        setLoadingLocks(false);
      });
    return () => {
      alive = false;
    };
  }, [isOpen, locks, lockedCat, item.pending, item.id, item.cat, item.path]);

  const openPath = (e: React.MouseEvent, raw: string) => {
    e.stopPropagation();
    const clean = raw.includes('→') ? raw.split('→')[0].trim() : raw;
    api.openInExplorer(clean).catch((err) => toast_(t(`打开失败：${String(err)}`, `Failed to open: ${String(err)}`)));
  };

  const stateCls =
    rowState === 'active'
      ? 'is-cleaning'
      : rowState === 'done'
        ? 'is-done'
        : rowState === 'queued'
          ? 'is-queued'
          : '';

  const showHighWarn = isHighRiskItem && on && !locked;

  return (
    <div className={`sheet-item ${isOpen ? 'open' : ''} ${stateCls} ${showHighWarn ? 'is-high-checked' : ''}`}>
      <div className="sheet-item-inner">
        <div
          className={`hrow ${on ? 'on' : ''} ${locked ? 'locked' : ''}`}
          onClick={(e) => {
            if (busy) return;
            if ((e.target as HTMLElement).closest('.cb-hit') && !locked) {
              toggle(item.id);
              return;
            }
            toggleOpen(item.id);
          }}
          onContextMenu={(e) => {
            if (busy) return;
            e.preventDefault();
            e.stopPropagation();
            const actions: ContextMenuState['actions'] = [];
            if (item.id === 'sys_recycle') {
              actions.push({
                id: 'recycle',
                label: t('打开系统回收站', 'Open Recycle Bin'),
                icon: 'folder',
                onSelect: () => {
                  api.openRecycleBin().catch((err) => toast_(t(`打开失败：${String(err)}`, `Failed to open: ${String(err)}`)));
                },
              });
            } else if (item.cat !== 'reg' && item.path && item.path !== '—') {
              actions.push({
                id: 'open',
                label: t('打开所在文件夹', 'Open Folder'),
                icon: 'folder',
                onSelect: () => {
                  const clean = item.path.includes('→') ? item.path.split('→')[0].trim() : item.path;
                  api.openInExplorer(clean).catch((err) => toast_(t(`打开失败：${String(err)}`, `Failed to open: ${String(err)}`)));
                },
              });
            }
            actions.push({
              id: 'ask',
              label: t('问问 AI 能不能删', 'Ask AI if safe to delete'),
              icon: 'spark',
              onSelect: () => {
                void sendChat(
                  t(
                    `请用大白话精简告诉我「${item.name}」（路径：${item.path}，大小：${item.tot}）能不能放心删、删后会有什么影响？`,
                    `In plain English, tell me concisely if "${dispName}" (path: ${item.path}, size: ${item.tot}) is safe to delete and what the impact would be.`,
                  ),
                );
              },
            });
            if (canWhitelist) {
              actions.push({
                id: 'whitelist',
                label: t('不再提示（加入白名单）', 'Ignore (Add to Whitelist)'),
                icon: 'shield',
                tone: 'warn',
                onSelect: () => {
                  void whitelistItem({ name: dispName, path: item.path, itemId: item.id });
                },
              });
            }
            onOpenContextMenu({
              x: e.clientX,
              y: e.clientY,
              title: dispName,
              actions,
            });
          }}
        >
          <button
            type="button"
            className="cb-hit"
            disabled={locked}
            aria-label={locked ? `${dispName}` : t(`勾选 ${dispName}`, `Select ${dispName}`)}
            aria-pressed={on}
          >
            <span
              className={`cb ${on ? 'checked' : ''} ${rowState === 'done' ? 'done' : ''} ${
                showHighWarn ? 'is-high' : ''
              }`}
            >
              <Icon name="check" />
            </span>
          </button>

          <div className="hrow-meta">
            <div className="hrow-title">
              <span>{dispName}</span>
              {item.source === 'agent' ? <em className="badge-soft">AI</em> : null}
              {item.files > 0 && item.cat !== 'reg' && item.cat !== 'lnk' ? (
                <em>{t(`${item.files.toLocaleString()} 个文件`, `${item.files.toLocaleString()} files`)}</em>
              ) : null}
            </div>
            <div className="hrow-path">
              {rowState === 'active' && activeFile
                ? t(`正在清理：${activeFile}`, `Cleaning: ${activeFile}`)
                : locScanItemPath(item.path, isEn)}
            </div>
          </div>

          <span className="hrow-size">{liveSizeText}</span>
          <span className={`tag ${tag.cls}`} title={tag.excl ? dispWhy : undefined}>
            {rowState === 'active' ? <i className="tag-dot" aria-hidden="true" /> : null}
            {tag.excl ? <Icon name="alert" /> : null}
            {tag.text}
          </span>
          <Icon name="chev" className="hrow-chev" />

          {rowState === 'active' ? (
            <span className="row-prog" aria-hidden="true">
              <i style={{ width: `${Math.max(8, Math.min(100, rowPct)).toFixed(1)}%` }} />
            </span>
          ) : null}
        </div>

        {isHighRiskItem ? (
          <div className={`high-warn-drawer ${showHighWarn ? 'open' : ''}`}>
            <div className="high-warn-drawer-inner">
              <div className="high-warn-callout">
                <Icon name="alert" />
                <span>
                  <b>{t('高影响提醒：', 'High-Impact Notice: ')}</b>
                  {dispWhy}
                </span>
              </div>
            </div>
          </div>
        ) : null}

        <div className={`detail-collapse ${isOpen ? 'open' : ''}`}>
          <div className="detail-collapse-inner">
            {isOpen ? (
              <div className="hrow-detail">
                <div className="dline">
                  <span>{t('完整路径', 'Full Path')}</span>
                  <code>{locScanItemPath(item.path, isEn)}</code>
                </div>
                <div className="dline">
                  <span>{t('最后修改', 'Last Modified')}</span>
                  <span>{locRelTime(item.acc, isEn)}</span>
                </div>
                <div className="dline">
                  <span>{t('占用进程', 'Locked By')}</span>
                  <span>
                    {lockedCat
                      ? locScanItemLock(item.lock, isEn)
                      : loadingLocks
                        ? t('正在检测…', 'Checking…')
                        : locks === null
                          ? locScanItemLock(item.lock, isEn)
                          : locks.length > 0
                            ? locks.join(isEn ? ', ' : '、')
                            : t('无占用', 'None')}
                  </span>
                </div>
                <div className="dline">
                  <span>{t('判定依据', 'Why Safe / Impact')}</span>
                  <span>{dispWhy}</span>
                </div>
                {item.samples && item.samples.length > 0 ? (
                  <div className="dline">
                    <span>{t('明细样本', 'Samples')}</span>
                    <div className="dsamples">
                      {item.samples.map((s, idx) => (
                        <code key={idx}>{s}</code>
                      ))}
                    </div>
                  </div>
                ) : null}
                <div className="dacts">
                  {item.id === 'sys_recycle' ? (
                    <LiquidButton
                      variant="glass"
                      size="sm"
                      onClick={(e) => {
                        e.stopPropagation();
                        api.openRecycleBin().catch((err) => toast_(t(`打开失败：${String(err)}`, `Failed to open: ${String(err)}`)));
                      }}
                    >
                      <Icon name="folder" />
                      {t('打开回收站查看', 'Open Recycle Bin')}
                    </LiquidButton>
                  ) : item.cat !== 'reg' && item.path && item.path !== '—' ? (
                    <LiquidButton variant="glass" size="sm" onClick={(e) => openPath(e, item.path)}>
                      <Icon name="folder" />
                      {t('打开所在文件夹', 'Open Folder')}
                    </LiquidButton>
                  ) : null}
                  <LiquidButton
                    variant="glass"
                    size="sm"
                    onClick={(e) => {
                      e.stopPropagation();
                      sendChat(
                        t(
                          `请用大白话精简告诉我「${item.name}」（路径：${item.path}，大小：${item.tot}）能不能放心删、删后会有什么影响？`,
                          `In plain English, tell me concisely if "${dispName}" (path: ${item.path}, size: ${item.tot}) is safe to delete and what the impact would be.`,
                        ),
                      );
                    }}
                  >
                    {t('问问 AI', 'Ask AI')}
                  </LiquidButton>
                  {canWhitelist ? (
                    <LiquidButton
                      variant="glass"
                      size="sm"
                      onClick={(e) => {
                        e.stopPropagation();
                        void whitelistItem({ name: dispName, path: item.path, itemId: item.id });
                      }}
                      title={t('将该目录加入路径白名单，后续扫描与清理均永久跳过', 'Add this path to whitelist so future scans always skip it')}
                    >
                      <Icon name="shield" />
                      {t('不再提示（白名单）', 'Whitelist')}
                    </LiquidButton>
                  ) : null}
                </div>
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
});

export function Main() {
  const { t, isEn } = useI18n();
  const {
    scan,
    deepScan,
    deepScanning,
    cat,
    scene,
    progress,
    scanning,
    planning,
    cleaning,
    cleanProgress,
    cleanQueuedIds,
    cleanActiveId,
    cleanDoneIds,
    cleanItemStats,
    lastClean,
    checked,
    error,
    startScan,
    startDeepScan,
    toggleAllInCat,
    selectAgentSafeOnly,
    agentDriveFilter,
    setAgentDriveFilter,
    clearAgentProposals,
    setCat,
    sendChat,
    showSettings,
    settings,
    agents,
    cleanStats,
    disks,
    toast_,
  } = useStore(
    useShallow((s) => ({
      scan: s.scan,
      deepScan: s.deepScan,
      deepScanning: s.deepScanning,
      cat: s.cat,
      scene: s.scene,
      progress: s.progress,
      scanning: s.scanning,
      planning: s.planning,
      cleaning: s.cleaning,
      cleanProgress: s.cleanProgress,
      cleanQueuedIds: s.cleanQueuedIds,
      cleanActiveId: s.cleanActiveId,
      cleanDoneIds: s.cleanDoneIds,
      cleanItemStats: s.cleanItemStats,
      lastClean: s.lastClean,
      checked: s.checked,
      error: s.error,
      startScan: s.startScan,
      startDeepScan: s.startDeepScan,
      toggleAllInCat: s.toggleAllInCat,
      selectAgentSafeOnly: s.selectAgentSafeOnly,
      agentDriveFilter: s.agentDriveFilter,
      setAgentDriveFilter: s.setAgentDriveFilter,
      clearAgentProposals: s.clearAgentProposals,
      setCat: s.setCat,
      sendChat: s.sendChat,
      showSettings: s.showSettings,
      settings: s.settings,
      agents: s.agents,
      cleanStats: s.cleanStats,
      disks: s.disks,
      toast_: s.toast_,
    })),
  );
  const aiConnected = resolveActiveProvider(settings, agents).connected;
  const openDeepClean = () => {
    setCat('sys');
    if (!deepScan && !deepScanning) {
      void startDeepScan();
    }
  };

  const [agentRiskFilter, setAgentRiskFilter] = useState<'all' | 'safe' | 'suggest' | 'caution'>('all');
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const normAgentDrive = normalizeAgentDriveFilter(agentDriveFilter);

  useEffect(() => {
    const agentItems = scan?.categories.find((x) => x.id === 'agent')?.items ?? [];
    if (normAgentDrive !== 'ALL' && filterAgentItemsByDrive(agentItems, normAgentDrive).length === 0) {
      setAgentDriveFilter('ALL');
    }
  }, [normAgentDrive, scan, setAgentDriveFilter]);

  useEffect(() => {
    if (agentRiskFilter === 'all') return;
    const rawItems = scan?.categories.find((x) => x.id === 'agent')?.items ?? [];
    const agentItems = filterAgentItemsByDrive(rawItems, normAgentDrive);
    const count = agentItems.filter((i) =>
      agentRiskFilter === 'caution' ? i.risk === 'caution' || i.risk === 'ban' : i.risk === agentRiskFilter,
    ).length;
    if (count === 0) {
      setAgentRiskFilter('all');
    }
  }, [agentRiskFilter, normAgentDrive, scan]);

  const renderCleanList = () => {
    const idleScopes = getIdleScopes(t);
    if (scene === 'scan' || scanning) {
      return (
        <div className="view-pad">
          <div className="sec-head">
            <h3>
              {t('正在扫描', 'Scanning')}{' '}
              <span>
                {t(
                  `${progress.name || '准备中'}（${progress.done} / ${progress.total}）`,
                  `(${progress.done} / ${progress.total})`,
                )}
              </span>
            </h3>
          </div>
          <div className="glass-sheet">
            {SKELETON.map((w, i) => (
              <div className="hrow sk-row" key={i}>
                <span className="sk" style={{ width: 16, height: 16, borderRadius: 4 }} />
                <div className="hrow-meta" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <span className="sk" style={{ height: 13, width: `${w}%` }} />
                  <span className="sk" style={{ height: 10, width: `${Math.min(82, w + 26)}%` }} />
                </div>
                <span className="sk" style={{ height: 12, width: 64 }} />
                <span className="sk" style={{ height: 22, width: 52, borderRadius: 6 }} />
                <span />
              </div>
            ))}
          </div>
        </div>
      );
    }

    const hasQuickScan = hasQuickScanResult(scan);
    if (cat === 'agent' ? !scan : !hasQuickScan && !deepScan && !deepScanning) {
      if (error) {
        return (
          <div className="view-pad">
            <div className="empty-sheet glass-sheet">
              <b>{t('扫描失败', 'Scan Failed')}</b>
              <p>{error}</p>
              <LiquidButton variant="primary" size="sm" onClick={() => startScan()}>
                {t('重新扫描', 'Rescan')}
              </LiquidButton>
            </div>
          </div>
        );
      }
      return (
        <div className="view-pad idle-calm">
          <div className="sec-head">
            <h3>
              {t('扫描范围', 'Scan Scope')}{' '}
              <span>
                {t(
                  '点击右上角「开始扫描」后可逐项核对并一键清理',
                  'Click "Start Scan" above to inspect items and clean safely',
                )}
              </span>
            </h3>
            {cleanStats && cleanStats.totalBytes > 0 ? (
              <button
                type="button"
                className="idle-stats-pill"
                onClick={() => showSettings(true, 'history')}
                title={t('查看历史清理批次与累计释放记录', 'View cleanup history and total space freed')}
              >
                {t('累计已释放', 'Total freed')} <b>{fmtBytes(cleanStats.totalBytes)}</b>
                <span>
                  {t(
                    `· ${cleanStats.totalFiles.toLocaleString()} 个文件`,
                    `· ${cleanStats.totalFiles.toLocaleString()} files`,
                  )}
                </span>
              </button>
            ) : null}
          </div>
          <div className="glass-sheet">
            {idleScopes.map((s) => (
              <div className="idle-row" key={s.icon}>
                <span className="idle-ico" aria-hidden="true">
                  <Icon name={s.icon} />
                </span>
                <div className="hrow-meta">
                  <div className="hrow-title">
                    <span>{s.name}</span>
                  </div>
                  <div className="idle-desc-line">{s.desc}</div>
                </div>
                <span className="tag mute">{t('待扫描', 'Ready')}</span>
              </div>
            ))}
          </div>
          <div className="view-footnote">
            {t(
              '扫描过程完全只读，不修改任何文件；内存加速、软件卸载、C 盘体检与开机启动请从左侧栏进入。',
              'Scanning is 100% read-only. Use the sidebar for RAM Booster, Uninstaller, C: Health, and Startup.',
            )}
          </div>
        </div>
      );
    }

    const busy = cleaning || planning;
    const queuedSet = cleaning ? new Set(cleanQueuedIds) : null;
    const doneSet = cleaning ? new Set(cleanDoneIds) : null;

    const renderItemRow = (it: ScanItem) => {
      let rowState: 'normal' | 'queued' | 'active' | 'done' = 'normal';
      let rowPct = 0;
      let liveSizeText = it.tot;
      let activeFile = '';
      if (cleaning && queuedSet && doneSet && queuedSet.has(it.id)) {
        if (doneSet.has(it.id)) {
          rowState = 'done';
          rowPct = 100;
          liveSizeText = it.mb > 0 ? '0 B' : t('已清', 'Done');
        } else if (cleanActiveId === it.id) {
          rowState = 'active';
          const stat = cleanItemStats[it.id];
          rowPct = stat && stat.totalFiles > 0 ? (stat.doneFiles / stat.totalFiles) * 100 : 14;
          const remMb = Math.max(0, it.mb - itemCleanedMb(it, doneSet, stat));
          liveSizeText = it.mb > 0 ? fmtSize(remMb) : it.tot;
          activeFile = cleanProgress?.itemId === it.id ? cleanProgress.currentFile : '';
        } else {
          rowState = 'queued';
        }
      }
      return (
        <Row
          key={it.id}
          item={it}
          rowState={rowState}
          rowPct={rowPct}
          liveSizeText={liveSizeText}
          activeFile={activeFile}
          busy={busy}
          onOpenContextMenu={setCtxMenu}
        />
      );
    };

    const failBanner =
      lastClean && (lastClean.failedCount ?? 0) > 0 ? (
        <div className="clean-fail-banner glass-card">
          <div className="clean-fail-head">
            <b>
              {t(
                `本次有 ${lastClean.failedCount} 个目标未能清理`,
                `${lastClean.failedCount} item(s) could not be cleaned`,
              )}
            </b>
            {lastClean.lockedBy && lastClean.lockedBy.length > 0 ? (
              <span>
                {t('可能正被以下程序占用：', 'May be in use by: ')}
                {lastClean.lockedBy.join(isEn ? ', ' : '、')}
              </span>
            ) : null}
          </div>
          {lastClean.failedItems && lastClean.failedItems.length > 0 ? (
            <ul className="clean-fail-list">
              {lastClean.failedItems.slice(0, 4).map(([p, reason], idx) => (
                <li key={idx}>
                  <code>{p}</code>
                  <span>{reason}</span>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null;

    const emptySheet = (
      <div className="empty-sheet glass-sheet">
        {lastClean ? (
          <>
            <span className="done-badge" aria-hidden="true">
              <Icon name="check" />
            </span>
            <b>
              {lastClean.cancelled
                ? t('已中途停止清理', 'Cleaning Stopped')
                : lastClean.failedCount && lastClean.failedCount > 0
                  ? t(`部分清理完成（失败 ${lastClean.failedCount} 个）`, `Partially cleaned (${lastClean.failedCount} failed)`)
                  : lastClean.deletedFiles > 0
                    ? lastClean.deleteMode === 'recycle'
                      ? t(`已移入回收站 ${fmtBytes(lastClean.freedBytes)}`, `Moved ${fmtBytes(lastClean.freedBytes)} to Recycle Bin`)
                      : t(`清理完成，已释放 ${fmtBytes(lastClean.freedBytes)}`, `Cleaned — Freed ${fmtBytes(lastClean.freedBytes)}`)
                    : (lastClean.skippedRecycleLimit ?? 0) > 0
                      ? t('文件超过回收站容量上限，已安全保留', 'Skipped — file exceeded Recycle Bin limit')
                      : (lastClean.skippedCount ?? 0) > 0
                        ? t('目标文件正被占用，已安全跳过', 'Target files are in use — safely skipped')
                        : t('清理完成', 'Clean Complete')}
            </b>
            <p>
              {lastClean.cancelled
                ? t(
                    `已处理 ${lastClean.deletedFiles.toLocaleString()} 个文件（释放 ${fmtBytes(lastClean.freedBytes)}），其余文件已安全保留。`,
                    `Processed ${lastClean.deletedFiles.toLocaleString()} files (${fmtBytes(lastClean.freedBytes)}); remaining files were kept untouched.`,
                  )
                : lastClean.failedCount && lastClean.failedCount > 0
                  ? t(
                      `已处理 ${lastClean.deletedFiles.toLocaleString()} 个文件，失败明细请查看上方提示或「设置 → 清理记录」。`,
                      `Processed ${lastClean.deletedFiles.toLocaleString()} files. See details above or in Settings → History.`,
                    )
                  : lastClean.deletedFiles > 0
                    ? t(
                        `共处理 ${lastClean.deletedFiles.toLocaleString()} 个文件，明细已保存在「设置 → 清理记录」。`,
                        `Processed ${lastClean.deletedFiles.toLocaleString()} files. Logged in Settings → History.`,
                      )
                    : (lastClean.skippedRecycleLimit ?? 0) > 0
                      ? t(
                          '该盘回收站空间不足或已关闭回收站，为防止误永久删已保留；如需清理请改用「彻底删除」。',
                          'The drive Recycle Bin is disabled or too small; files were kept safe. Switch to Permanent Delete if intended.',
                        )
                      : (lastClean.skippedCount ?? 0) > 0
                        ? t('关闭正在使用这些缓存的软件后可重新扫描清理。', 'Close the apps using these caches and rescan.')
                        : t('当前可安全清理的垃圾已清空，需要时可随时重新扫描。', 'All safe junk items are cleared.')}
            </p>
            <div className="done-recycle-act done-next-acts">
              {lastClean.deleteMode === 'recycle' && lastClean.deletedFiles > 0 ? (
                <LiquidButton
                  variant="glass"
                  size="sm"
                  onClick={() =>
                    api
                      .openRecycleBin()
                      .catch((err) =>
                        toast_(t(`打开回收站失败：${String(err)}`, `Failed to open Recycle Bin: ${String(err)}`)),
                      )
                  }
                >
                  <Icon name="undo" />
                  {t('打开回收站还原', 'Open Recycle Bin')}
                </LiquidButton>
              ) : null}
              {!deepScan && !deepScanning ? (
                <LiquidButton variant="primary" size="sm" onClick={openDeepClean}>
                  <Icon name="deep" />
                  {t('继续全盘深挖大头', 'Run Full-Drive Deep Scan')}
                </LiquidButton>
              ) : (
                <LiquidButton variant="glass" size="sm" onClick={() => setCat('diagnose')}>
                  {t('查看 C 盘体检', 'View C: Health')}
                </LiquidButton>
              )}
            </div>
          </>
        ) : (
          <>
            <b>{cat === 'agent' ? t('当前暂无 AI 推荐项', 'No AI Picks Yet') : t('当前非常干净', 'All Clean')}</b>
            <p>
              {cat === 'agent'
                ? t(
                    '你可以让右侧 AI 助手排查陌生目录，核实后会把可删项放到这里。',
                    'Ask the AI Advisor on the right to inspect unfamiliar folders—verified suggestions appear here.',
                  )
                : t(
                    '当前未发现可清理项；如需查看虚拟内存、休眠文件或近期空间暴涨原因，可前往左侧「C 盘体检」。',
                    'No cleanable junk found. Open C: Health on the left to inspect virtual memory, hibernation, or recent disk growth.',
                  )}
            </p>
          </>
        )}
      </div>
    );

    if (cat === 'agent') {
      const c = scan?.categories.find((x) => x.id === 'agent');
      const allItems = c?.items ?? [];
      const agentDrives = collectAgentDrives(allItems);
      const items = filterAgentItemsByDrive(allItems, normAgentDrive);
      const selectable = items.filter((i) => !i.pending);
      const safeSuggestCount = selectable.filter((i) => i.risk === 'safe' || i.risk === 'suggest').length;
      const safeCount = selectable.filter((i) => i.risk === 'safe').length;
      const suggestCount = selectable.filter((i) => i.risk === 'suggest').length;
      const cautionCount = selectable.filter((i) => i.risk === 'caution' || i.risk === 'ban').length;
      const filteredItems =
        agentRiskFilter === 'all'
          ? items
          : items.filter((i) =>
              agentRiskFilter === 'caution'
                ? i.risk === 'caution' || i.risk === 'ban'
                : i.risk === agentRiskFilter,
            );
      const filteredSelectable = filteredItems.filter((i) => !i.pending);
      const selectedCount = filteredSelectable.filter((i) => checked[i.id]).length;
      const totalMb = selectable.reduce((s, i) => {
        if (!doneSet) return s + i.mb;
        return s + Math.max(0, i.mb - itemCleanedMb(i, doneSet, cleanItemStats[i.id]));
      }, 0);
      const allOn = filteredSelectable.length > 0 && selectedCount === filteredSelectable.length;
      const toggleFilteredAgentAll = () => {
        if (agentRiskFilter === 'all') {
          toggleAllInCat('agent', !allOn);
          return;
        }
        const nextChecked = { ...useStore.getState().checked };
        for (const it of filteredSelectable) {
          if (!allOn) nextChecked[it.id] = true;
          else delete nextChecked[it.id];
        }
        useStore.setState({ checked: nextChecked });
      };

      return (
        <div className="view-pad">
          {failBanner}
          <div className="sec-head">
            <h3>
              {locCatName('agent', c?.name ?? 'AI 推荐', isEn)}
              <span>
                {normAgentDrive !== 'ALL'
                  ? t(`${normAgentDrive.replace(':', '')} 盘 · `, `Drive ${normAgentDrive} · `)
                  : ''}
                {totalMb > 0 ? `${fmtSize(totalMb)} · ` : ''}
                {getCatDesc('agent', t)}
              </span>
            </h3>
            <div className="sec-acts">
              {safeSuggestCount > 0 && !busy ? (
                <button
                  type="button"
                  className="deep-rec-btn"
                  onClick={selectAgentSafeOnly}
                  title={t(
                    '仅勾选标记为「安全」和「建议清理」的条目，谨慎项留给你逐项核对',
                    'Select only Safe & Suggested items; leave Caution items for manual review',
                  )}
                >
                  <Icon name="spark" />
                  <span>{t(`一键勾选放心/建议项 (${safeSuggestCount})`, `Select Safe/Suggested (${safeSuggestCount})`)}</span>
                </button>
              ) : null}
              {filteredSelectable.length > 0 && !busy ? (
                <button
                  type="button"
                  className="link-btn"
                  onClick={toggleFilteredAgentAll}
                >
                  {allOn ? t('取消全选', 'Deselect All') : t(`全选当前 (${filteredSelectable.length})`, `Select All (${filteredSelectable.length})`)}
                </button>
              ) : null}
              {items.length > 0 && !busy ? (
                <button
                  type="button"
                  className="link-btn danger"
                  onClick={() => clearAgentProposals(normAgentDrive)}
                >
                  {normAgentDrive !== 'ALL'
                    ? t(`清空 ${normAgentDrive.replace(':', '')} 盘建议`, `Clear ${normAgentDrive}`)
                    : t('清空建议', 'Clear All')}
                </button>
              ) : null}
            </div>
          </div>

          {agentDrives.length > 1 || normAgentDrive !== 'ALL' ? (
            <div className="deep-group-pills agent-drive-pills">
              <button
                type="button"
                className={`deep-gpill ${normAgentDrive === 'ALL' ? 'on' : ''}`}
                onClick={() => setAgentDriveFilter('ALL')}
              >
                <span>{t('全部盘', 'All Drives')}</span>
                <em>{allItems.length}</em>
              </button>
              {agentDrives.map((d) => (
                <button
                  key={d.drive}
                  type="button"
                  className={`deep-gpill ${normAgentDrive === d.drive ? 'on' : ''}`}
                  onClick={() => setAgentDriveFilter(d.drive)}
                >
                  <span>{t(`${d.drive.replace(':', '')} 盘`, `Drive ${d.drive}`)}</span>
                  <em>{d.count}</em>
                </button>
              ))}
            </div>
          ) : null}

          {items.length > 0 ? (
            <div className="deep-group-pills agent-risk-pills">
              {[
                { id: 'all' as const, label: t('全部推荐', 'All'), n: items.length },
                { id: 'safe' as const, label: t('放心删', 'Safe'), n: safeCount },
                { id: 'suggest' as const, label: t('建议删', 'Suggested'), n: suggestCount },
                { id: 'caution' as const, label: t('谨慎核对', 'Caution'), n: cautionCount },
              ]
                .filter((p) => p.id === 'all' || p.n > 0)
                .map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    className={`deep-gpill ${agentRiskFilter === p.id ? 'on' : ''}`}
                    onClick={() => setAgentRiskFilter(p.id)}
                  >
                    <span>{p.label}</span>
                    <em>{p.n}</em>
                  </button>
                ))}
            </div>
          ) : null}

          {items.length === 0 ? (
            emptySheet
          ) : filteredItems.length === 0 ? (
            <div className="empty-sheet glass-sheet">
              <b>{t('该风险分类下暂无条目', 'No items in this filter')}</b>
              <p>{t('切换上方筛选胶囊可查看其他 AI 推荐项。', 'Switch filters above to view other AI suggestions.')}</p>
            </div>
          ) : (
            <div className="glass-sheet">{filteredItems.map(renderItemRow)}</div>
          )}

          <div className="view-footnote">
            {t(
              '提示：AI 推荐项默认不勾选，点「一键勾选放心/建议项」可只选纯缓存；聊天记录、网页离线数据与历史会话会标为「谨慎清理」交由你单独确认。',
              'Tip: AI Picks are unchecked by default. Caution items like chat logs and site data always require your manual review.',
            )}
          </div>
        </div>
      );
    }

    const quickOrder = ['sys', 'app', 'lnk', 'big'];
    const quickCats = scan?.categories ?? [];
    const visibleQuickIds = new Set(
      filterQuickItemsForUnified(
        quickOrder
          .map((id) => quickCats.find((x) => x.id === id))
          .flatMap((c) => c?.items ?? []),
        deepScan,
      ).map((it) => it.id),
    );
    const quickGroups = quickOrder
      .map((id) => {
        const c = quickCats.find((x) => x.id === id);
        if (!c) return null;
        const items = c.items.filter((it) => visibleQuickIds.has(it.id));
        return items.length > 0 ? { ...c, items } : null;
      })
      .filter((c): c is NonNullable<typeof c> => !!c);
    const regCat = quickCats.find((x) => x.id === 'reg');
    const regItems = regCat?.items ?? [];
    const regCount = regItems.reduce((s, i) => s + Math.max(1, i.files), 0);
    const hasDeepContent = deepScanning || (!!deepScan && deepScan.items.length > 0);

    return (
      <div className="view-pad">
        {failBanner}

        {quickGroups.length === 0 && !hasDeepContent ? (
          emptySheet
        ) : (
          quickGroups.map((g) => {
            const selectable = g.items.filter((i) => !i.pending);
            const selectedCount = selectable.filter((i) => checked[i.id]).length;
            const groupMb = selectable.reduce((s, i) => {
              if (!doneSet) return s + i.mb;
              return s + Math.max(0, i.mb - itemCleanedMb(i, doneSet, cleanItemStats[i.id]));
            }, 0);
            const groupCount =
              g.id === 'lnk'
                ? g.items
                    .filter((i) => !doneSet || !doneSet.has(i.id))
                    .reduce((s, i) => s + i.files, 0)
                : 0;
            const allOn = selectable.length > 0 && selectedCount === selectable.length;
            const summaryTxt =
              groupMb > 0
                ? fmtSize(groupMb)
                : groupCount > 0
                  ? t(`${groupCount} 项`, `${groupCount} items`)
                  : '';

            return (
              <section className="clean-group-block" key={g.id}>
                <div className="sec-head">
                  <h3>
                    {locCatName(g.id, g.name, isEn)}
                    <span>
                      {summaryTxt ? `${summaryTxt} · ` : ''}
                      {getCatDesc(g.id, t)}
                    </span>
                  </h3>
                  <div className="sec-acts">
                    {selectable.length > 0 && !busy ? (
                      <button
                        type="button"
                        className="link-btn"
                        onClick={() => toggleAllInCat(g.id, !allOn)}
                      >
                        {allOn ? t('取消全选', 'Deselect All') : t(`全选 (${selectable.length})`, `Select All (${selectable.length})`)}
                      </button>
                    ) : null}
                  </div>
                </div>
                <div className="glass-sheet">{g.items.map(renderItemRow)}</div>
              </section>
            );
          })
        )}

        {regItems.length > 0 ? <LeftoversPanel count={regCount} /> : null}

        {/* 方案 A 第 2 阶段：全盘深度清理无缝衔接到同一页面（自动去重，统一在顶部按钮一键清理） */}
        <DeepCleanView embedded />

        {(() => {
          const cDisk = disks.find((d) => d.drive.toUpperCase() === 'C:');
          const cPct = cDisk && cDisk.totalGb > 0 ? (cDisk.usedGb / cDisk.totalGb) * 100 : 0;
          if (busy || (!cDisk && !aiConnected)) return null;
          return (
            <div className="glass-card cdrive-next-card">
              <div className="cdrive-next-copy">
                <b>{t('还想看 C 盘空间去哪了或近 7 天谁在悄悄涨？', 'Want to see what is filling up C: over time?')}</b>
                <span>
                  {cDisk
                    ? t(
                        `当前 C 盘已用 ${Math.round(cPct)}%（剩余 ${cDisk.freeGb} GB）。前往「C 盘体检」可直观查看虚拟内存、休眠文件与每周空间净增长。`,
                        `C: drive is ${Math.round(cPct)}% full (${cDisk.freeGb} GB free). Open C: Health to manage virtual memory, hibernation & weekly growth.`,
                      )
                    : t(
                        '前往「C 盘体检」可直观查看虚拟内存、休眠文件与每周空间净增长。',
                        'Open C: Health to manage virtual memory, hibernation & weekly growth.',
                      )}
                </span>
              </div>
              <div className="cdrive-next-acts">
                <LiquidButton variant="glass" size="sm" onClick={() => setCat('diagnose')}>
                  {t('C 盘体检（虚拟内存 / 周对比）', 'C: Health (Pagefile / Weekly Diff)')}
                </LiquidButton>
                {aiConnected ? (
                  <LiquidButton
                    variant="glass"
                    size="sm"
                    onClick={() =>
                      sendChat(
                        t(
                          '请帮我全面深挖 C 盘所有软件沉淀的缓存、旧更新包、浏览器离线数据、微信/QQ 媒体与聊天记录以及 .cache / AI 历史产物，按放心删/建议删/别乱删精简汇报，并把全部可清理子目录放进左侧「AI 推荐」。',
                          'Scan my C: drive for large app caches, old updaters, browser offline storage, chat media, and .cache / AI tool data. Summarize into Safe / Suggested / Keep and add cleanable folders to AI Picks.',
                        ),
                      )
                    }
                  >
                    {t('让 AI 深挖 C 盘', 'Ask AI to Inspect C:')}
                  </LiquidButton>
                ) : null}
              </div>
            </div>
          );
        })()}

        <div className="view-footnote">
          {t(
            '提示：点击任意一项可展开查看路径；全盘常规缓存与深度扫描结果已自动去重合并，勾选后统一在顶部点击「清理所选」，聊天记录与个人文件永不自动勾选。',
            'Tip: Click any row to inspect paths. Quick & full-drive deep results are merged without double-counting; chat & personal files are never auto-selected.',
          )}
        </div>
      </div>
    );
  };

  const renderContent = () => {
    if (cat === 'diagnose') return <DiagnoseView />;
    if (cat === 'booster') return <BoosterView variant="page" />;
    if (cat === 'apps') return <AppsView />;
    if (cat === 'startup') return <StartupView />;
    return renderCleanList();
  };

  const showHero = !['diagnose', 'booster', 'apps', 'startup'].includes(cat);

  return (
    <main className="main">
      {showHero ? <TopBar /> : null}
      {error && showHero ? <div className="errbar inline-err">{error}</div> : null}
      <div className="main-scroll">
        <div key={cat} className="view-enter">
          {renderContent()}
        </div>
      </div>
      <ItemContextMenu menu={ctxMenu} onClose={() => setCtxMenu(null)} />
    </main>
  );
}
