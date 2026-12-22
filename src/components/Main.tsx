import { memo, useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { api } from '../api';
import { extractWhitelistTargets, isHighRiskPath } from '../lib/risk';
import {
  hasQuickScanResult,
  itemCleanedMb,
  LOCKED_CATS,
  resolveActiveProvider,
  useStore,
} from '../state/store';
import { fmtBytes, fmtSize, RISK_LABEL, type ScanItem } from '../types';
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

const IDLE_SCOPES = [
  {
    icon: 'sys',
    name: '系统垃圾',
    desc: '用户临时文件、显卡着色器缓存、缩略图与回收站（零管理员权限，不碰 C:\\Windows）',
  },
  {
    icon: 'app',
    name: '软件缓存',
    desc: 'Edge / Chrome 等浏览器网页缓存与常用软件运行缓存（跳过书签、密码与聊天记录）',
  },
  {
    icon: 'lnk',
    name: '无效快捷方式',
    desc: '桌面和开始菜单中指向已卸载软件的失效快捷方式',
  },
];

const CAT_DESC: Record<string, string> = {
  sys: '回收站、系统临时文件、显卡缓存与日志，均可放心清理',
  app: '浏览器与常用软件的临时缓存，绝不删除聊天记录、照片与密码',
  lnk: '桌面和开始菜单里指向已卸载软件的空快捷方式',
  reg: '软件卸载后留下的失效登记记录，核对后可安全清理',
  big: '超过 500 MB 的大文件，请确认不需要后再勾选',
  agent: 'AI 助手为你排查出的可清理建议，默认未勾选',
};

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

  const tag =
    rowState === 'done'
      ? { cls: 'safe', text: '已清理', excl: false }
      : rowState === 'active'
        ? { cls: 'cleaning', text: '清理中', excl: false }
        : rowState === 'queued'
          ? { cls: 'mute', text: '等待中', excl: false }
          : lockedCat
            ? { cls: 'mute', text: '只读', excl: false }
            : isHighRiskItem
              ? { cls: 'ban', text: '高影响 · 慎删', excl: true }
              : { cls: item.risk, text: RISK_LABEL[item.risk], excl: false };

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
    api.openInExplorer(clean).catch((err) => toast_(`打开失败：${String(err)}`));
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
                label: '打开系统回收站',
                icon: 'folder',
                onSelect: () => {
                  api.openRecycleBin().catch((err) => toast_(`打开失败：${String(err)}`));
                },
              });
            } else if (item.cat !== 'reg' && item.path && item.path !== '—') {
              actions.push({
                id: 'open',
                label: '打开所在文件夹',
                icon: 'folder',
                onSelect: () => {
                  const clean = item.path.includes('→') ? item.path.split('→')[0].trim() : item.path;
                  api.openInExplorer(clean).catch((err) => toast_(`打开失败：${String(err)}`));
                },
              });
            }
            actions.push({
              id: 'ask',
              label: '问问 AI 能不能删',
              icon: 'spark',
              onSelect: () => {
                void sendChat(
                  `请用大白话精简告诉我「${item.name}」（路径：${item.path}，大小：${item.tot}）能不能放心删、删后会有什么影响？`,
                );
              },
            });
            if (canWhitelist) {
              actions.push({
                id: 'whitelist',
                label: '不再提示（加入白名单）',
                icon: 'shield',
                tone: 'warn',
                onSelect: () => {
                  void whitelistItem({ name: item.name, path: item.path, itemId: item.id });
                },
              });
            }
            onOpenContextMenu({
              x: e.clientX,
              y: e.clientY,
              title: item.name,
              actions,
            });
          }}
        >
          <button
            type="button"
            className="cb-hit"
            disabled={locked}
            aria-label={locked ? `${item.name} 当前不可勾选` : `勾选 ${item.name}`}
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
              <span>{item.name}</span>
              {item.source === 'agent' ? <em className="badge-soft">AI</em> : null}
              {item.files > 0 && item.cat !== 'reg' && item.cat !== 'lnk' ? (
                <em>{item.files.toLocaleString()} 个文件</em>
              ) : null}
            </div>
            <div className="hrow-path">
              {rowState === 'active' && activeFile ? `正在清理：${activeFile}` : item.path}
            </div>
          </div>

          <span className="hrow-size">{liveSizeText}</span>
          <span className={`tag ${tag.cls}`} title={tag.excl ? item.why : undefined}>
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
                  <b>高影响提醒：</b>
                  {item.why}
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
                  <span>完整路径</span>
                  <code>{item.path}</code>
                </div>
                <div className="dline">
                  <span>最后修改</span>
                  <span>{item.acc}</span>
                </div>
                <div className="dline">
                  <span>占用进程</span>
                  <span>
                    {lockedCat
                      ? item.lock
                      : loadingLocks
                        ? '正在检测…'
                        : locks === null
                          ? item.lock
                          : locks.length > 0
                            ? locks.join('、')
                            : '无占用'}
                  </span>
                </div>
                <div className="dline">
                  <span>判定依据</span>
                  <span>{item.why}</span>
                </div>
                {item.samples && item.samples.length > 0 ? (
                  <div className="dline">
                    <span>明细样本</span>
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
                        api.openRecycleBin().catch((err) => toast_(`打开失败：${String(err)}`));
                      }}
                    >
                      <Icon name="folder" />
                      打开回收站查看
                    </LiquidButton>
                  ) : item.cat !== 'reg' && item.path && item.path !== '—' ? (
                    <LiquidButton variant="glass" size="sm" onClick={(e) => openPath(e, item.path)}>
                      <Icon name="folder" />
                      打开所在文件夹
                    </LiquidButton>
                  ) : null}
                  <LiquidButton
                    variant="glass"
                    size="sm"
                    onClick={(e) => {
                      e.stopPropagation();
                      sendChat(
                        `请用大白话精简告诉我「${item.name}」（路径：${item.path}，大小：${item.tot}）能不能放心删、删后会有什么影响？`,
                      );
                    }}
                  >
                    问问 AI
                  </LiquidButton>
                  {canWhitelist ? (
                    <LiquidButton
                      variant="glass"
                      size="sm"
                      onClick={(e) => {
                        e.stopPropagation();
                        void whitelistItem({ name: item.name, path: item.path, itemId: item.id });
                      }}
                      title="将该目录加入路径白名单，后续扫描与清理均永久跳过"
                    >
                      <Icon name="shield" />
                      不再提示（白名单）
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
    setCat('deep');
    if (!deepScan && !deepScanning) {
      void startDeepScan();
    }
  };

  const [agentRiskFilter, setAgentRiskFilter] = useState<'all' | 'safe' | 'suggest' | 'caution'>('all');
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);

  useEffect(() => {
    if (agentRiskFilter === 'all') return;
    const agentItems = scan?.categories.find((x) => x.id === 'agent')?.items ?? [];
    const count = agentItems.filter((i) =>
      agentRiskFilter === 'caution' ? i.risk === 'caution' || i.risk === 'ban' : i.risk === agentRiskFilter,
    ).length;
    if (count === 0) {
      setAgentRiskFilter('all');
    }
  }, [agentRiskFilter, scan]);

  const renderCleanList = () => {
    if (scene === 'scan' || scanning) {
      return (
        <div className="view-pad">
          <div className="sec-head">
            <h3>
              正在扫描 <span>{progress.name || '准备中'}（{progress.done} / {progress.total}）</span>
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
    if (!scan || (cat !== 'agent' && !hasQuickScan)) {
      if (error) {
        return (
          <div className="view-pad">
            <div className="empty-sheet glass-sheet">
              <b>扫描失败</b>
              <p>{error}</p>
              <LiquidButton variant="primary" size="sm" onClick={() => startScan()}>
                重新扫描
              </LiquidButton>
            </div>
          </div>
        );
      }
      return (
        <div className="view-pad idle-calm">
          <div className="sec-head">
            <h3>
              扫描范围 <span>点击右上角「开始扫描」后可逐项核对并一键清理</span>
            </h3>
            {cleanStats && cleanStats.totalBytes > 0 ? (
              <button
                type="button"
                className="idle-stats-pill"
                onClick={() => showSettings(true, 'history')}
                title="查看历史清理批次与累计释放记录"
              >
                累计已释放 <b>{fmtBytes(cleanStats.totalBytes)}</b>
                <span>· {cleanStats.totalFiles.toLocaleString()} 个文件</span>
              </button>
            ) : null}
          </div>
          <div className="glass-sheet">
            {IDLE_SCOPES.map((s) => (
              <div className="idle-row" key={s.name}>
                <span className="idle-ico" aria-hidden="true">
                  <Icon name={s.icon} />
                </span>
                <div className="hrow-meta">
                  <div className="hrow-title">
                    <span>{s.name}</span>
                  </div>
                  <div className="idle-desc-line">{s.desc}</div>
                </div>
                <span className="tag mute">待扫描</span>
              </div>
            ))}
          </div>
          <div className="view-footnote">
            扫描过程完全只读，不修改任何文件；深度清理、内存加速、软件卸载与 C 盘体检请从左侧栏对应页面进入。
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
          liveSizeText = it.mb > 0 ? '0 B' : '已清';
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
            <b>本次有 {lastClean.failedCount} 个目标未能清理</b>
            {lastClean.lockedBy && lastClean.lockedBy.length > 0 ? (
              <span>可能正被以下程序占用：{lastClean.lockedBy.join('、')}</span>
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
                ? '已中途停止清理'
                : lastClean.failedCount && lastClean.failedCount > 0
                  ? `部分清理完成（失败 ${lastClean.failedCount} 个）`
                  : lastClean.deletedFiles > 0
                    ? lastClean.deleteMode === 'recycle'
                      ? `已移入回收站 ${fmtBytes(lastClean.freedBytes)}`
                      : `清理完成，已释放 ${fmtBytes(lastClean.freedBytes)}`
                    : (lastClean.skippedRecycleLimit ?? 0) > 0
                      ? '文件超过回收站容量上限，已安全保留'
                      : (lastClean.skippedCount ?? 0) > 0
                        ? '目标文件正被占用，已安全跳过'
                        : '清理完成'}
            </b>
            <p>
              {lastClean.cancelled
                ? `已处理 ${lastClean.deletedFiles.toLocaleString()} 个文件（释放 ${fmtBytes(lastClean.freedBytes)}），其余文件已安全保留。`
                : lastClean.failedCount && lastClean.failedCount > 0
                  ? `已处理 ${lastClean.deletedFiles.toLocaleString()} 个文件，失败明细请查看上方提示或「设置 → 清理记录」。`
                  : lastClean.deletedFiles > 0
                    ? `共处理 ${lastClean.deletedFiles.toLocaleString()} 个文件，明细已保存在「设置 → 清理记录」。`
                    : (lastClean.skippedRecycleLimit ?? 0) > 0
                      ? '该盘回收站空间不足或已关闭回收站，为防止误永久删已保留；如需清理请改用「彻底删除」。'
                      : (lastClean.skippedCount ?? 0) > 0
                        ? '关闭正在使用这些缓存的软件后可重新扫描清理。'
                        : '当前可安全清理的垃圾已清空，需要时可随时重新扫描。'}
            </p>
            <div className="done-recycle-act done-next-acts">
              {lastClean.deleteMode === 'recycle' && lastClean.deletedFiles > 0 ? (
                <LiquidButton
                  variant="glass"
                  size="sm"
                  onClick={() =>
                    api.openRecycleBin().catch((err) => toast_(`打开回收站失败：${String(err)}`))
                  }
                >
                  <Icon name="undo" />
                  打开回收站还原
                </LiquidButton>
              ) : null}
              <LiquidButton variant="primary" size="sm" onClick={openDeepClean}>
                <Icon name="deep" />
                {deepScan && deepScan.totalCleanableMb >= 100
                  ? `去深度清理（还有 ${fmtSize(deepScan.totalCleanableMb)} 可查）`
                  : '去深度清理深挖大头'}
              </LiquidButton>
            </div>
          </>
        ) : (
          <>
            <b>{cat === 'agent' ? '当前暂无 AI 推荐项' : '当前非常干净'}</b>
            <p>
              {cat === 'agent'
                ? '你可以让右侧 AI 助手排查陌生目录，核实后会把可删项放到这里。'
                : '系统垃圾、软件缓存与无效快捷方式均未发现可清理项；如需深挖微信/游戏/大文件，可点左侧「深度清理」。'}
            </p>
          </>
        )}
      </div>
    );

    if (cat === 'agent') {
      const c = scan.categories.find((x) => x.id === 'agent');
      const items = c?.items ?? [];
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
              {c?.name ?? 'AI 推荐'}
              <span>
                {totalMb > 0 ? `${fmtSize(totalMb)} · ` : ''}
                {CAT_DESC.agent}
              </span>
            </h3>
            <div className="sec-acts">
              {safeSuggestCount > 0 && !busy ? (
                <button
                  type="button"
                  className="deep-rec-btn"
                  onClick={selectAgentSafeOnly}
                  title="仅勾选标记为「安全」和「建议清理」的条目，谨慎项留给你逐项核对"
                >
                  <Icon name="spark" />
                  <span>一键勾选放心/建议项 ({safeSuggestCount})</span>
                </button>
              ) : null}
              {filteredSelectable.length > 0 && !busy ? (
                <button
                  type="button"
                  className="link-btn"
                  onClick={toggleFilteredAgentAll}
                >
                  {allOn ? '取消全选' : `全选当前 (${filteredSelectable.length})`}
                </button>
              ) : null}
              {items.length > 0 && !busy ? (
                <button type="button" className="link-btn danger" onClick={clearAgentProposals}>
                  清空建议
                </button>
              ) : null}
            </div>
          </div>

          {items.length > 0 ? (
            <div className="deep-group-pills agent-risk-pills">
              {[
                { id: 'all' as const, label: '全部推荐', n: items.length },
                { id: 'safe' as const, label: '放心删', n: safeCount },
                { id: 'suggest' as const, label: '建议删', n: suggestCount },
                { id: 'caution' as const, label: '谨慎核对', n: cautionCount },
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
              <b>该风险分类下暂无条目</b>
              <p>切换上方筛选胶囊可查看其他 AI 推荐项。</p>
            </div>
          ) : (
            <div className="glass-sheet">{filteredItems.map(renderItemRow)}</div>
          )}

          <div className="view-footnote">
            提示：AI 推荐项默认不勾选，点「一键勾选放心/建议项」可只选纯缓存；聊天记录、网页离线数据与历史会话会标为「谨慎清理」交由你单独确认。
          </div>
        </div>
      );
    }

    const quickOrder = ['sys', 'app', 'lnk', 'big'];
    const quickGroups = quickOrder
      .map((id) => scan.categories.find((x) => x.id === id))
      .filter((c): c is NonNullable<typeof c> => !!c && c.items.length > 0);
    const regCat = scan.categories.find((x) => x.id === 'reg');
    const regItems = regCat?.items ?? [];
    const regCount = regItems.reduce((s, i) => s + Math.max(1, i.files), 0);

    return (
      <div className="view-pad">
        {failBanner}

        {quickGroups.length === 0 ? (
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
                  ? `${groupCount} 项`
                  : '';

            return (
              <section className="clean-group-block" key={g.id}>
                <div className="sec-head">
                  <h3>
                    {g.name}
                    <span>
                      {summaryTxt ? `${summaryTxt} · ` : ''}
                      {CAT_DESC[g.id] ?? ''}
                    </span>
                  </h3>
                  <div className="sec-acts">
                    {selectable.length > 0 && !busy ? (
                      <button
                        type="button"
                        className="link-btn"
                        onClick={() => toggleAllInCat(g.id, !allOn)}
                      >
                        {allOn ? '取消全选' : `全选 (${selectable.length})`}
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

        {(() => {
          const cDisk = disks.find((d) => d.drive.toUpperCase() === 'C:');
          const cPct = cDisk && cDisk.totalGb > 0 ? (cDisk.usedGb / cDisk.totalGb) * 100 : 0;
          const quickTotalMb = quickGroups
            .flatMap((g) => g.items)
            .filter((i) => !i.pending)
            .reduce((s, i) => s + i.mb, 0);
          const hasDeepHeadroom = !!deepScan && deepScan.totalCleanableMb >= 256;
          if (busy || (!hasDeepHeadroom && !!deepScan && quickTotalMb >= 1500 && cPct < 65)) {
            return null;
          }
          return (
            <div className="glass-card cdrive-next-card">
              <div className="cdrive-next-copy">
                <b>
                  {hasDeepHeadroom
                    ? `深度清理中还有 ${fmtSize(deepScan.totalCleanableMb)} 大软件缓存与文件可查看`
                    : '还想腾出更多空间？真正的大头在「深度清理」'}
                </b>
                <span>
                  {cDisk
                    ? `当前 C 盘已用 ${Math.round(cPct)}%（剩余 ${cDisk.freeGb} GB）。一键清理只处理轻量日常缓存，微信/QQ 文件、剪映缓存、显卡旧驱动包、重复安装包与手机备份等大头都在深度清理里按盘列出。`
                    : '一键清理只处理轻量日常缓存，微信/QQ 文件、剪映缓存、显卡旧驱动包、重复安装包与手机备份等大头都在深度清理里按盘列出。'}
                </span>
              </div>
              <div className="cdrive-next-acts">
                <LiquidButton variant="primary" size="sm" onClick={openDeepClean}>
                  <Icon name="deep" />
                  {hasDeepHeadroom
                    ? `查看深度清理（${fmtSize(deepScan.totalCleanableMb)}）`
                    : '深度挖掘全盘空间'}
                </LiquidButton>
                <LiquidButton variant="glass" size="sm" onClick={() => setCat('diagnose')}>
                  C 盘体检（虚拟内存/大目录）
                </LiquidButton>
                {aiConnected ? (
                  <LiquidButton
                    variant="glass"
                    size="sm"
                    onClick={() =>
                      sendChat(
                        '请帮我全面深挖 C 盘所有软件沉淀的缓存、旧更新包（*-updater）、浏览器离线数据（WebStorage/IndexedDB）、微信/QQ 媒体与聊天记录以及 .cache / AI 历史产物，按放心删/建议删/别乱删精简汇报，并把全部可清理子目录放进左侧「AI 推荐」。',
                      )
                    }
                  >
                    让 AI 深挖 C 盘
                  </LiquidButton>
                ) : null}
              </div>
            </div>
          );
        })()}

        <div className="view-footnote">
          提示：点击任意一项可展开查看路径；系统垃圾、软件缓存与无效快捷方式已合并展示，聊天记录与个人文件不会被自动勾选。
        </div>
      </div>
    );
  };

  const renderContent = () => {
    if (cat === 'deep') return <DeepCleanView />;
    if (cat === 'diagnose') return <DiagnoseView />;
    if (cat === 'booster') return <BoosterView variant="page" />;
    if (cat === 'apps') return <AppsView />;
    if (cat === 'startup') return <StartupView />;
    return renderCleanList();
  };

  const showHero = !['deep', 'diagnose', 'booster', 'apps', 'startup'].includes(cat);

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
