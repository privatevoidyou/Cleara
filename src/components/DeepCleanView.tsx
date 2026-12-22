import { memo, useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { api } from '../api';
import { extractWhitelistTargets } from '../lib/risk';
import { deepItemMetrics, useStore } from '../state/store';
import {
  fmtBytes,
  fmtSize,
  type DeepAgeFilter,
  type DeepCleanItem,
} from '../types';
import { Icon } from './Icons';
import { ItemContextMenu, type ContextMenuState } from './ItemContextMenu';
import { HoloFoilCard, LiquidButton, LiquidSegmented } from './LiquidKit';

const GROUP_LABELS: Record<string, string> = {
  all: '全部应用',
  social: '社交与办公',
  browser: '浏览器缓存',
  media: '影音与创作',
  game: '游戏与显卡',
  netdisk: '网盘与下载',
  dev: '开发与 AI',
  other_app: '其他软件',
  big: '全盘大文件',
};

const AGE_OPTIONS: { value: '0' | '90' | '180' | '365'; label: string }[] = [
  { value: '0', label: '全部' },
  { value: '90', label: '90 天前' },
  { value: '180', label: '180 天前' },
  { value: '365', label: '1 年前' },
];

function dirnameOfWinPath(raw: string): string {
  const norm = (raw || '').trim().replace(/\//g, '\\');
  const idx = norm.lastIndexOf('\\');
  if (idx <= 2) return norm.slice(0, 3) || norm;
  return norm.slice(0, idx);
}

function leafOfWinPath(raw: string): string {
  const norm = (raw || '').trim().replace(/\//g, '\\').replace(/\\+$/, '');
  if (/^[a-zA-Z]:$/.test(norm)) return `${norm.toUpperCase()} 盘根目录`;
  const idx = norm.lastIndexOf('\\');
  return idx >= 0 ? norm.slice(idx + 1) || norm : norm;
}

const DeepRow = memo(function DeepRow({
  item,
  ageDays,
  busy,
  compactInFolder = false,
  onOpenContextMenu,
}: {
  item: DeepCleanItem;
  ageDays: DeepAgeFilter;
  busy: boolean;
  compactInFolder?: boolean;
  onOpenContextMenu: (menu: ContextMenuState) => void;
}) {
  const checked = useStore((s) => !!s.deepChecked[item.id]);
  const unlocked = useStore((s) => !!s.deepUnlocked[item.id]);
  const deleteMode = useStore((s) => s.settings?.deleteMode ?? s.deepDeleteMode);
  const toggleDeep = useStore((s) => s.toggleDeep);
  const toggleDeepUnlock = useStore((s) => s.toggleDeepUnlock);
  const setCat = useStore((s) => s.setCat);
  const sendChat = useStore((s) => s.sendChat);
  const whitelistItem = useStore((s) => s.whitelistItem);
  const toast_ = useStore((s) => s.toast_);

  const [open, setOpen] = useState(false);
  const [locks, setLocks] = useState<string[] | null>(null);
  const [loadingLocks, setLoadingLocks] = useState(false);
  const canWhitelist = !busy && extractWhitelistTargets(item.path, item.roots).length > 0;

  const supportsAge = item.kind === 'chat_media' || item.kind === 'ai_data';
  const metrics = deepItemMetrics(item, ageDays);
  const effectivelyReadOnly = item.readOnly && !unlocked;
  const emptyForAge = !effectivelyReadOnly && supportsAge && metrics.files === 0;
  const locked = effectivelyReadOnly || busy || emptyForAge;

  useEffect(() => {
    if (!open || locks !== null || effectivelyReadOnly) return;
    let alive = true;
    setLoadingLocks(true);
    api
      .locksForItem(item.id, supportsAge ? 'deep_media' : 'deep', item.path)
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
  }, [open, locks, effectivelyReadOnly, supportsAge, item.id, item.path]);

  const highRiskExcl =
    item.kind === 'chat_db' ||
    item.kind === 'ai_data' ||
    item.kind === 'model_cache' ||
    item.kind === 'mobile_backup' ||
    (item.kind === 'game_body' && unlocked);

  const tag =
    item.kind === 'game_body'
      ? unlocked
        ? { cls: 'ban', text: '已解锁 · 慎删', excl: true }
        : { cls: 'mute', text: '游戏/虚拟盘 · 默认锁', excl: false }
      : item.kind === 'mobile_backup'
        ? { cls: 'ban', text: '手机整机备份 · 慎删', excl: true }
        : item.kind === 'chat_db'
          ? { cls: 'ban', text: '文字聊天库 · 慎删', excl: true }
          : item.kind === 'ai_data'
            ? { cls: 'ban', text: 'AI 记忆/会话 · 慎删', excl: true }
            : item.kind === 'model_cache'
              ? { cls: 'ban', text: '含大模型权重 · 慎删', excl: true }
              : item.kind === 'web_data'
                ? { cls: 'caution', text: '离线数据 · 按需选', excl: false }
                : effectivelyReadOnly
                  ? { cls: 'mute', text: '高风险 · 默认锁定', excl: false }
                  : item.kind === 'chat_media'
                    ? { cls: 'caution', text: '聊天媒体 · 按需选', excl: false }
                    : item.kind === 'big_file'
                      ? { cls: 'caution', text: '大文件 · 请核实', excl: false }
                      : item.kind === 'installer'
                        ? { cls: 'caution', text: '旧安装包', excl: false }
                        : item.risk === 'safe'
                          ? { cls: 'safe', text: '放心清理', excl: false }
                          : { cls: 'suggest', text: '建议清理', excl: false };

  const openPath = (e: React.MouseEvent, target: string) => {
    e.stopPropagation();
    api.openInExplorer(target).catch((err) => toast_(`打开失败：${String(err)}`));
  };

  const rootStats = item.rootStats && item.rootStats.length > 0 ? item.rootStats : null;
  const showHighWarn = highRiskExcl && checked && !locked;

  return (
    <div
      className={`sheet-item ${open ? 'open' : ''} ${effectivelyReadOnly ? 'is-ro' : ''} ${
        compactInFolder ? 'deep-sub-item' : ''
      } ${showHighWarn ? 'is-high-checked' : ''}`}
    >
      <div className="sheet-item-inner">
        <div
          className={`hrow ${checked && !locked ? 'on' : ''} ${locked ? 'locked' : ''}`}
          onClick={(e) => {
            if (busy) return;
            if ((e.target as HTMLElement).closest('.cb-hit') && !locked) {
              toggleDeep(item.id);
              return;
            }
            setOpen((v) => !v);
          }}
          onContextMenu={(e) => {
            if (busy) return;
            e.preventDefault();
            e.stopPropagation();
            const actions: ContextMenuState['actions'] = [
              {
                id: 'open',
                label: '打开所在文件夹',
                icon: 'folder',
                onSelect: () => {
                  api.openInExplorer(item.path).catch((err) => toast_(`打开失败：${String(err)}`));
                },
              },
              {
                id: 'ask',
                label: '问问 AI 能不能删',
                icon: 'spark',
                onSelect: () => {
                  void sendChat(
                    `深度清理发现了「${item.name}」（应用：${item.appName}，盘符：${item.drive}，路径：${item.path}，体积：${metrics.sizeText}），请用大白话告诉我能不能删、删掉会有什么影响？`,
                  );
                },
              },
            ];
            if (canWhitelist) {
              actions.push({
                id: 'whitelist',
                label: '不再提示（加入白名单）',
                icon: 'shield',
                tone: 'warn',
                onSelect: () => {
                  void whitelistItem({
                    name: item.name,
                    path: item.path,
                    roots: item.roots,
                    itemId: item.id,
                  });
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
            disabled={emptyForAge}
            aria-label={
              effectivelyReadOnly
                ? `${item.name} 默认锁定，点击展开查看解锁选项`
                : emptyForAge
                  ? `${item.name} 在所选时间范围内无匹配文件`
                  : `勾选 ${item.name}`
            }
            aria-pressed={checked && !locked}
          >
            {effectivelyReadOnly ? (
              <span
                className="cb ro-lock"
                title="默认锁定防误删；如确实不再需要，展开后可点击「解锁以勾选」"
              >
                <Icon name="shield" />
              </span>
            ) : (
              <span
                className={`cb ${checked && !locked ? 'checked' : ''} ${
                  showHighWarn ? 'is-high' : ''
                }`}
              >
                <Icon name="check" />
              </span>
            )}
          </button>

          <div className="hrow-meta">
            <div className="hrow-title">
              {!compactInFolder ? <span className="deep-drive-pill">{item.drive}</span> : null}
              {!compactInFolder ? (
                <span className="deep-app-pill" title={item.appName}>
                  {item.appName}
                </span>
              ) : null}
              <span className="hrow-name" title={item.name}>
                {item.name}
              </span>
              {item.kind === 'big_file' ? (
                <em>{item.acc}</em>
              ) : metrics.files > 0 ? (
                <em>{metrics.files.toLocaleString()} 个文件</em>
              ) : (
                <em>当前时间段 0 个</em>
              )}
            </div>
            <div className="hrow-path">
              {rootStats && rootStats.length > 1
                ? `${rootStats[0].path} 等 ${rootStats.length} 个目录（已按实际占用排序）`
                : item.path}
            </div>
          </div>

          <span className={`hrow-size ${emptyForAge ? 'deep-zero' : ''}`}>{metrics.sizeText}</span>
          <span
            className={`tag ${tag.cls}`}
            title={highRiskExcl ? item.why : undefined}
          >
            {tag.excl ? <Icon name="alert" /> : null}
            {tag.text}
          </span>
          <Icon name="chev" className="hrow-chev" />
        </div>

        {highRiskExcl ? (
          <div className={`high-warn-drawer ${showHighWarn ? 'open' : ''}`}>
            <div className="high-warn-drawer-inner">
              <div className="high-warn-callout">
                <Icon name="alert" />
                <span>
                  <b>高影响提醒：</b>
                  {item.why}
                  {deleteMode === 'permanent'
                    ? '（当前为彻底删除，确认窗可一键改移回收站）'
                    : '（将移入回收站，可随时还原）'}
                </span>
              </div>
            </div>
          </div>
        ) : null}

        {open ? (
          <div className="hrow-detail">
            <div className="dline">
              <span>所在位置</span>
              <span>
                {item.drive} · {GROUP_LABELS[item.group] ?? item.group} · 最后修改 {item.acc}
                {!item.readOnly
                  ? deleteMode === 'recycle'
                    ? ' · 移入回收站（可找回）'
                    : ' · 彻底删除（确认窗可秒切回收站）'
                  : ''}
              </span>
            </div>

            {rootStats ? (
              <div className="dline">
                <span>{rootStats.length > 1 ? '各目录实测占用' : '目标目录'}</span>
                <div className="deep-root-list">
                  {rootStats.slice(0, 8).map((rs, idx) => (
                    <div className="deep-root-row" key={idx}>
                      <code title={rs.path}>{rs.path}</code>
                      <span className="deep-root-meta">
                        <b>{rs.sizeText}</b>
                        <em>{rs.files.toLocaleString()} 个文件</em>
                      </span>
                      <button
                        type="button"
                        className="mini-glass"
                        onClick={(e) => openPath(e, rs.path)}
                      >
                        打开
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="dline">
                <span>目标路径</span>
                <div className="dsamples">
                  {(item.roots.length > 0 ? item.roots : [item.path]).slice(0, 6).map((r, idx) => (
                    <code key={idx}>{r}</code>
                  ))}
                </div>
              </div>
            )}

            {!effectivelyReadOnly ? (
              <div className="dline">
                <span>占用进程</span>
                <span>
                  {loadingLocks
                    ? '正在检测…'
                    : locks === null
                      ? '未检测'
                      : locks.length > 0
                        ? locks.join('、')
                        : '无占用'}
                </span>
              </div>
            ) : null}

            <div className="dline">
              <span>清理说明</span>
              <span>{item.why}</span>
            </div>

            {item.guide ? (
              <div className="deep-guide-box">
                <Icon name="shield" />
                <span>{item.guide}</span>
              </div>
            ) : null}

            {item.samples && item.samples.length > 0 ? (
              <div className="dline">
                <span>体积最大的文件</span>
                <div className="dsamples">
                  {item.samples.map((s, idx) => (
                    <code key={idx}>{s}</code>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="dacts">
              <LiquidButton variant="glass" size="sm" onClick={(e) => openPath(e, item.path)}>
                <Icon name="folder" />
                打开所在文件夹
              </LiquidButton>
              {item.kind === 'game_body' ? (
                <LiquidButton
                  variant="glass"
                  size="sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    setCat('apps');
                  }}
                >
                  <Icon name="move" />
                  前往软件卸载
                </LiquidButton>
              ) : null}
              {item.readOnly ? (
                <LiquidButton
                  variant="glass"
                  size="sm"
                  disabled={busy}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleDeepUnlock(item.id);
                  }}
                >
                  <Icon name="shield" />
                  {unlocked ? '恢复锁定保护' : '仍要清理（解锁以勾选）'}
                </LiquidButton>
              ) : null}
              <LiquidButton
                variant="glass"
                size="sm"
                onClick={(e) => {
                  e.stopPropagation();
                  sendChat(
                    `深度清理发现了「${item.name}」（应用：${item.appName}，盘符：${item.drive}，路径：${item.path}，体积：${metrics.sizeText}），请用大白话告诉我能不能删、删掉会有什么影响？`,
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
                    void whitelistItem({
                      name: item.name,
                      path: item.path,
                      roots: item.roots,
                      itemId: item.id,
                    });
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
  );
});

interface BigFolderGroup {
  key: string;
  folderPath: string;
  folderName: string;
  drive: string;
  totalMb: number;
  items: DeepCleanItem[];
}

function BigFolderCard({
  group,
  ageDays,
  busy,
  defaultOpen,
  onOpenContextMenu,
}: {
  group: BigFolderGroup;
  ageDays: DeepAgeFilter;
  busy: boolean;
  defaultOpen: boolean;
  onOpenContextMenu: (menu: ContextMenuState) => void;
}) {
  const deepChecked = useStore((s) => s.deepChecked);
  const toggleAllDeepVisible = useStore((s) => s.toggleAllDeepVisible);
  const toast_ = useStore((s) => s.toast_);
  const [open, setOpen] = useState(defaultOpen);

  useEffect(() => {
    if (defaultOpen) setOpen(true);
  }, [defaultOpen]);

  const ids = useMemo(() => group.items.map((x) => x.id), [group.items]);
  const checkedCnt = ids.filter((id) => !!deepChecked[id]).length;
  const allOn = ids.length > 0 && checkedCnt === ids.length;
  const partialOn = checkedCnt > 0 && !allOn;

  return (
    <div className={`deep-folder-group ${open ? 'open' : ''}`}>
      <div
        className={`hrow deep-folder-head ${allOn ? 'on' : ''}`}
        onClick={(e) => {
          if (busy) return;
          if ((e.target as HTMLElement).closest('.cb-hit')) {
            toggleAllDeepVisible(ids, !allOn);
            return;
          }
          setOpen((v) => !v);
        }}
      >
        <button
          type="button"
          className="cb-hit"
          disabled={busy}
          aria-label={`全选文件夹 ${group.folderName} 下的大文件`}
          aria-pressed={allOn}
        >
          <span className={`cb ${allOn ? 'checked' : ''} ${partialOn ? 'partial' : ''}`}>
            <Icon name="check" />
          </span>
        </button>

        <div className="hrow-meta">
          <div className="hrow-title">
            <span className="deep-drive-pill">{group.drive}</span>
            <Icon name="folder" className="deep-folder-ico" />
            <b>{group.folderName}</b>
            <em>
              共 {group.items.length} 个大文件
              {checkedCnt > 0 ? ` · 已选 ${checkedCnt} 个` : ' · 点击展开逐个挑选'}
            </em>
          </div>
          <div className="hrow-path">{group.folderPath}</div>
        </div>

        <button
          type="button"
          className="mini-glass"
          onClick={(e) => {
            e.stopPropagation();
            api.openInExplorer(group.folderPath).catch((err) => toast_(`打开失败：${String(err)}`));
          }}
        >
          打开目录
        </button>
        <span className="hrow-size">{fmtSize(group.totalMb)}</span>
        <Icon name="chev" className="hrow-chev" />
      </div>

      {open ? (
        <div className="deep-folder-children">
          {group.items.map((it) => (
            <DeepRow
              key={it.id}
              item={it}
              ageDays={ageDays}
              busy={busy}
              compactInFolder
              onOpenContextMenu={onOpenContextMenu}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function DeepCleanView() {
  const {
    deepScan,
    deepScanning,
    deepProgress,
    deepError,
    deepChecked,
    deepUnlocked,
    deepAgeDays,
    deleteMode,
    planning,
    planProgress,
    cleaning,
    cleanCancelling,
    cleanProgress,
    lastClean,
    disks,
    startDeepScan,
    toggleAllDeepVisible,
    selectDeepSafeOnly,
    clearDeepChecked,
    setDeepAgeDays,
    openDeepConfirm,
    cancelPlan,
    cancelClean,
    toast_,
  } = useStore(
    useShallow((s) => ({
      deepScan: s.deepScan,
      deepScanning: s.deepScanning,
      deepProgress: s.deepProgress,
      deepError: s.deepError,
      deepChecked: s.deepChecked,
      deepUnlocked: s.deepUnlocked,
      deepAgeDays: s.deepAgeDays,
      deleteMode: s.settings?.deleteMode ?? s.deepDeleteMode,
      planning: s.planning,
      planProgress: s.planProgress,
      cleaning: s.cleaning,
      cleanCancelling: s.cleanCancelling,
      cleanProgress: s.cleanProgress,
      lastClean: s.lastClean,
      disks: s.disks,
      startDeepScan: s.startDeepScan,
      toggleAllDeepVisible: s.toggleAllDeepVisible,
      selectDeepSafeOnly: s.selectDeepSafeOnly,
      clearDeepChecked: s.clearDeepChecked,
      setDeepAgeDays: s.setDeepAgeDays,
      openDeepConfirm: s.openDeepConfirm,
      cancelPlan: s.cancelPlan,
      cancelClean: s.cancelClean,
      toast_: s.toast_,
    })),
  );

  const [driveFilter, setDriveFilter] = useState<string>('ALL');
  const [groupFilter, setGroupFilter] = useState<string>('all');
  const [query, setQuery] = useState('');
  const [showProtected, setShowProtected] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const [collapsedTiers, setCollapsedTiers] = useState<{
    cache: boolean;
    media: boolean;
    big: boolean;
  }>({ cache: false, media: false, big: false });

  const toggleTier = (tier: 'cache' | 'media' | 'big') => {
    setCollapsedTiers((prev) => ({ ...prev, [tier]: !prev[tier] }));
  };

  const busy = deepScanning || planning || cleaning;
  const hasSearch = query.trim().length > 0;

  const filteredItems = useMemo(() => {
    if (!deepScan) return [];
    const q = query.trim().toLowerCase();
    return deepScan.items.filter((it) => {
      if (driveFilter !== 'ALL' && it.drive.toUpperCase() !== driveFilter) return false;
      if (groupFilter !== 'all' && it.group !== groupFilter) return false;
      if (q) {
        const hit =
          it.name.toLowerCase().includes(q) ||
          it.appName.toLowerCase().includes(q) ||
          it.why.toLowerCase().includes(q) ||
          it.path.toLowerCase().includes(q) ||
          it.drive.toLowerCase().includes(q) ||
          (it.parentGroup ?? '').toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [deepScan, driveFilter, groupFilter, query]);

  // 四层风险清晰分区：安全建议缓存 / 聊天图片视频文件 / 大文件与旧安装包（目录归组） / 受保护数据库与游戏本体
  const {
    cacheItems,
    cacheTotalMb,
    mediaItems,
    mediaTotalMb,
    bigItems,
    bigTotalMb,
    bigFolderGroups,
    protectedItems,
    protectedTotalMb,
  } = useMemo(() => {
    const caches: DeepCleanItem[] = [];
    const medias: DeepCleanItem[] = [];
    const bigs: DeepCleanItem[] = [];
    const prot: DeepCleanItem[] = [];
    let cMb = 0;
    let mMb = 0;
    let bMb = 0;
    let pMb = 0;

    for (const it of filteredItems) {
      if (it.readOnly || it.kind === 'protected_db' || it.kind === 'game_body') {
        prot.push(it);
        pMb += it.mb;
      } else if (
        it.kind === 'chat_media' ||
        it.kind === 'chat_db' ||
        it.kind === 'ai_data' ||
        it.kind === 'model_cache' ||
        it.kind === 'mobile_backup' ||
        it.kind === 'web_data'
      ) {
        const m = deepItemMetrics(it, deepAgeDays);
        medias.push(it);
        mMb += m.mb;
      } else if (it.kind === 'big_file' || it.kind === 'installer') {
        bigs.push(it);
        bMb += it.mb;
      } else {
        caches.push(it);
        cMb += it.mb;
      }
    }

    const folderMap = new Map<string, BigFolderGroup>();
    for (const it of bigs) {
      const folderPath = (it.parentGroup && it.parentGroup.trim()) || dirnameOfWinPath(it.path);
      const key = `${it.drive.toUpperCase()}::${folderPath.toLowerCase()}`;
      const existing = folderMap.get(key);
      if (existing) {
        existing.items.push(it);
        existing.totalMb += it.mb;
      } else {
        folderMap.set(key, {
          key,
          folderPath,
          folderName: leafOfWinPath(folderPath),
          drive: it.drive,
          totalMb: it.mb,
          items: [it],
        });
      }
    }
    const groups = Array.from(folderMap.values()).sort((a, b) => b.totalMb - a.totalMb);

    return {
      cacheItems: caches,
      cacheTotalMb: cMb,
      mediaItems: medias,
      mediaTotalMb: mMb,
      bigItems: bigs,
      bigTotalMb: bMb,
      bigFolderGroups: groups,
      protectedItems: prot,
      protectedTotalMb: pMb,
    };
  }, [filteredItems, deepAgeDays]);

  const { selectedCount, selectedMb, hasChatMediaSelected, recommendedTotalCount, allRecommendedChecked } =
    useMemo(() => {
      if (!deepScan) {
        return {
          selectedCount: 0,
          selectedMb: 0,
          hasChatMediaSelected: false,
          recommendedTotalCount: 0,
          allRecommendedChecked: false,
        };
      }
      let cnt = 0;
      let mb = 0;
      let media = false;
      let recTotal = 0;
      let recChecked = 0;
      for (const it of deepScan.items) {
        if (it.readOnly && !deepUnlocked[it.id]) continue;
        const inDriveScope = driveFilter === 'ALL' || it.drive.toUpperCase() === driveFilter;
        const isRec =
          inDriveScope && !it.readOnly && it.kind === 'cache' && (it.risk === 'safe' || it.risk === 'suggest');
        if (isRec) {
          recTotal += 1;
          if (deepChecked[it.id]) recChecked += 1;
        }
        if (!deepChecked[it.id]) continue;
        const m = deepItemMetrics(it, deepAgeDays);
        if (m.files <= 0 || m.bytes <= 0) continue;
        cnt += 1;
        mb += m.mb;
        if (it.kind === 'chat_media' || it.kind === 'ai_data') media = true;
      }
      return {
        selectedCount: cnt,
        selectedMb: mb,
        hasChatMediaSelected: media,
        recommendedTotalCount: recTotal,
        allRecommendedChecked: recTotal > 0 && recChecked === recTotal,
      };
    }, [deepScan, deepChecked, deepUnlocked, deepAgeDays, driveFilter]);

  const cacheSectionIds = useMemo(() => cacheItems.map((it) => it.id), [cacheItems]);
  const allCacheSectionChecked =
    cacheSectionIds.length > 0 && cacheSectionIds.every((id) => !!deepChecked[id]);
  const cacheCheckedStats = useMemo(() => {
    let count = 0;
    let mb = 0;
    for (const it of cacheItems) {
      if (deepChecked[it.id]) {
        count += 1;
        mb += it.mb;
      }
    }
    return { count, mb };
  }, [cacheItems, deepChecked]);

  const mediaSelectableIds = useMemo(
    () =>
      mediaItems
        // 「全选本区」仅批量勾选聊天图片/视频/文件，绝不自动替用户勾文字聊天记录数据库（需人工逐项勾选）
        .filter((it) => it.kind === 'chat_media' && deepItemMetrics(it, deepAgeDays).files > 0)
        .map((it) => it.id),
    [mediaItems, deepAgeDays],
  );
  const allMediaSectionChecked =
    mediaSelectableIds.length > 0 && mediaSelectableIds.every((id) => !!deepChecked[id]);
  const mediaCheckedStats = useMemo(() => {
    let count = 0;
    let mb = 0;
    for (const it of mediaItems) {
      if (!deepChecked[it.id]) continue;
      const m = deepItemMetrics(it, deepAgeDays);
      if (m.files > 0 && m.bytes > 0) {
        count += 1;
        mb += m.mb;
      }
    }
    return { count, mb };
  }, [mediaItems, deepChecked, deepAgeDays]);

  const bigCheckedStats = useMemo(() => {
    let count = 0;
    let mb = 0;
    for (const it of bigItems) {
      if (deepChecked[it.id]) {
        count += 1;
        mb += it.mb;
      }
    }
    return { count, mb };
  }, [bigItems, deepChecked]);

  const activeTierKeys = useMemo(() => {
    const keys: ('cache' | 'media' | 'big')[] = [];
    if (cacheItems.length > 0) keys.push('cache');
    if (mediaItems.length > 0) keys.push('media');
    if (bigFolderGroups.length > 0) keys.push('big');
    return keys;
  }, [cacheItems.length, mediaItems.length, bigFolderGroups.length]);

  const allTiersCollapsed =
    activeTierKeys.length > 0 && activeTierKeys.every((k) => collapsedTiers[k]);

  const setAllTiersCollapsed = (collapse: boolean) => {
    setCollapsedTiers({ cache: collapse, media: collapse, big: collapse });
  };

  const isCacheOpen = hasSearch || !collapsedTiers.cache;
  const isMediaOpen = hasSearch || !collapsedTiers.media;
  const isBigOpen = hasSearch || !collapsedTiers.big;

  const scanPct =
    deepProgress.total > 0 ? Math.min(100, Math.round((deepProgress.done / deepProgress.total) * 100)) : 8;

  const visibleDriveCards = deepScan?.drives ?? [];
  const hasAnyChatMedia = (deepScan?.items ?? []).some(
    (it) => it.kind === 'chat_media' || it.kind === 'ai_data',
  );

  return (
    <div className="view-pad deep-view">
      {/* 顶部主控卡片 */}
      <div className="view-head glass-card">
        <div className="view-head-copy">
          <h2>
            深度清理
            <span className="deep-safe-chip">
              <Icon name="shield" />
              零管理员 · 聊天记录默认不勾，可按需清理
            </span>
          </h2>
          <p>
            跨全部本地磁盘（{(disks.length > 0 ? disks.map((d) => d.drive) : ['C:']).join(' / ')}）专项排查多账号微信/QQ
            聊天记录与大图视频、大型软件缓存与 200 MB+ 大文件，按风险清晰分区，把清理选择权交给你。
          </p>
        </div>
        <div className="view-head-acts">
          {planning ? (
            <LiquidButton variant="glass" size="sm" onClick={cancelPlan}>
              取消核对
            </LiquidButton>
          ) : null}
          {cleaning ? (
            <LiquidButton
              variant="danger"
              size="sm"
              disabled={cleanCancelling}
              onClick={cancelClean}
            >
              {cleanCancelling ? '正在停止…' : '停止清理'}
            </LiquidButton>
          ) : null}
          {deepScan && !busy ? (
            <LiquidButton variant="glass" size="sm" onClick={() => void startDeepScan()}>
              <Icon name="refresh" />
              重新扫描
            </LiquidButton>
          ) : null}
          {deepScan && selectedCount > 0 ? (
            <LiquidButton
              variant="primary"
              size="sm"
              sheen={!busy}
              disabled={busy}
              onClick={() => void openDeepConfirm()}
            >
              {planning
                ? '正在核对…'
                : cleaning
                  ? '正在清理…'
                  : `清理所选 (${fmtSize(selectedMb)})`}
            </LiquidButton>
          ) : (
            <LiquidButton
              variant="primary"
              size="sm"
              sheen={!busy}
              disabled={busy}
              onClick={() => void startDeepScan()}
            >
              {deepScanning ? `全盘扫描中 ${scanPct}%` : '开始全盘深度扫描'}
            </LiquidButton>
          )}
        </div>
      </div>

      {/* 核对中实时进度条 */}
      {planning ? (
        <div className="deep-progress-card glass-card">
          <div className="deep-prog-head">
            <b>正在核对待清理文件：{planProgress?.itemName || '准备中'}</b>
            <span>
              {planProgress && planProgress.totalItems > 0
                ? `第 ${planProgress.doneItems} / ${planProgress.totalItems} 项 · 已统计 ${planProgress.files.toLocaleString()} 个文件（${fmtBytes(planProgress.bytes)}）`
                : '正在统计待清理文件…'}
            </span>
          </div>
          <div className="meter">
            <i
              style={{
                width: `${
                  planProgress && planProgress.totalItems > 0
                    ? Math.max(8, Math.min(100, (planProgress.doneItems / planProgress.totalItems) * 100))
                    : 15
                }%`,
              }}
            />
          </div>
        </div>
      ) : null}

      {/* 清理中实时进度条 */}
      {cleaning && cleanProgress ? (
        <div className="deep-progress-card glass-card">
          <div className="deep-prog-head">
            <b>正在执行安全清理：{cleanProgress.itemName || '处理中'}</b>
            <span>
              已处理 {cleanProgress.doneFiles.toLocaleString()} /{' '}
              {Math.max(1, cleanProgress.totalFiles).toLocaleString()} 个文件 · 已释放{' '}
              {fmtBytes(cleanProgress.freedBytes)}
            </span>
          </div>
          <div className="meter">
            <i
              style={{
                width: `${
                  cleanProgress.totalFiles > 0
                    ? Math.min(100, (cleanProgress.doneFiles / cleanProgress.totalFiles) * 100)
                    : 15
                }%`,
              }}
            />
          </div>
          {cleanProgress.currentFile ? (
            <div className="deep-prog-sub">当前文件：{cleanProgress.currentFile}</div>
          ) : null}
        </div>
      ) : null}

      {/* 刚完成一次深度清理的反馈条 */}
      {!cleaning && lastClean && (lastClean.deletedFiles > 0 || lastClean.cancelled || (lastClean.skippedRecycleLimit ?? 0) > 0) && deepScan ? (
        <div className="deep-done-banner glass-card">
          <Icon name={lastClean.cancelled ? 'warn' : 'check'} />
          <span>
            {lastClean.cancelled ? '已中途停止清理：' : '刚刚'}
            {lastClean.deleteMode === 'recycle' ? '已移入回收站' : '已彻底释放'}{' '}
            <strong className="deep-done-size">{fmtBytes(lastClean.freedBytes)}</strong>（{lastClean.deletedFiles.toLocaleString()} 个文件）
            {lastClean.cFreeBeforeGb !== undefined &&
            lastClean.cFreeAfterGb !== undefined &&
            lastClean.cFreeAfterGb - lastClean.cFreeBeforeGb >= 0.05
              ? ` · C 盘可用空间 ${lastClean.cFreeBeforeGb} GB → ${lastClean.cFreeAfterGb} GB`
              : ''}
            {lastClean.skippedRecycleLimit
              ? ` · ${lastClean.skippedRecycleLimit} 个大文件超过回收站上限已安全保留（可改用彻底删除）`
              : lastClean.skippedCount
                ? ` · 自动跳过 ${lastClean.skippedCount} 个受占或变动文件`
                : ''}
          </span>
          {lastClean.deleteMode === 'recycle' && lastClean.deletedFiles > 0 ? (
            <LiquidButton
              variant="glass"
              size="sm"
              className="done-recycle-btn"
              onClick={() =>
                api.openRecycleBin().catch((err) => toast_(`打开回收站失败：${String(err)}`))
              }
            >
              <Icon name="undo" />
              打开回收站还原
            </LiquidButton>
          ) : null}
        </div>
      ) : null}

      {/* 错误条 */}
      {deepError ? <div className="errbar inline-err">{deepError}</div> : null}

      {/* 扫描中骨架屏 */}
      {deepScanning ? (
        <div className="glass-card deep-scanning-box">
          <span className="spin" />
          <b>
            正在全盘扫描应用缓存、多账号聊天媒体与各盘符大文件…（{deepProgress.done} /{' '}
            {deepProgress.total}）
          </b>
          <p>{deepProgress.name || '准备中'}</p>
          <div className="meter" style={{ maxWidth: 360, width: '100%' }}>
            <i style={{ width: `${Math.max(8, scanPct)}%` }} />
          </div>
        </div>
      ) : !deepScan ? (
        /* 空闲欢迎与安全承诺说明 */
        <>
          <div className="deep-pledge-grid">
            <HoloFoilCard maxDeg={2.4} className="glass-card deep-pledge-card">
              <div className="deep-pledge-ico">
                <Icon name="shield" />
              </div>
              <b>四层分区 · 一键勾选建议项</b>
              <p>
                把放心缓存、聊天图片视频、大文件与受保护数据彻底分开；点一下「一键勾选建议清理」即可选好所有纯缓存，不用逐个手点。
              </p>
            </HoloFoilCard>
            <HoloFoilCard maxDeg={2.4} className="glass-card deep-pledge-card">
              <div className="deep-pledge-ico">
                <Icon name="harddrive" />
              </div>
              <b>多账号拆分 + 游戏本体硬保护</b>
              <p>
                多个微信/QQ 账号按实际占用拆分展示并列出最大文件；自动识别英雄联盟、穿越火线等游戏核心包并锁定保护，绝不误删游戏。
              </p>
            </HoloFoilCard>
            <HoloFoilCard maxDeg={2.4} className="glass-card deep-pledge-card">
              <div className="deep-pledge-ico">
                <Icon name="undo" />
              </div>
              <b>聊天记录与 AI 记忆按需自选</b>
              <p>
                微信/QQ 文字聊天库、AI 项目记忆、大模型缓存全部默认不勾选并标红感叹号明示后果；删不删由你拍板，确认窗可一键改移入回收站。
              </p>
            </HoloFoilCard>
          </div>

          <div className="glass-sheet deep-idle-preview">
            <div className="deep-idle-row">
              <b>即将扫描的本地固定磁盘</b>
              <div className="deep-drive-chips">
                {disks.map((d) => {
                  const pct = d.totalGb > 0 ? Math.round((d.usedGb / d.totalGb) * 100) : 0;
                  return (
                    <span className="deep-drive-chip" key={d.drive}>
                      <b>{d.drive}</b> {pct}% 已用 · 剩余 {d.freeGb} GB
                    </span>
                  );
                })}
              </div>
            </div>
            <div className="deep-idle-row">
              <b>与左侧「一键清理」有什么区别？</b>
              <span>
                「一键清理」适合平时 3 秒顺手清系统临时文件、回收站与常见缓存；「深度清理」会跨 C/D/E 全盘深挖多账号微信/QQ 聊天文件、iPhone/华为手机备份、剪映/WPS/音视频大缓存与各盘符 200 MB+ 大文件（提示：桌面、下载文件夹与微信默认保存位置都在 C 盘）。
              </span>
            </div>
          </div>
        </>
      ) : (
        /* 扫描结果主视图 */
        <>
          {/* 1. 全盘符切换条 */}
          <div className="deep-drive-strip">
            <HoloFoilCard
              as="button"
              maxDeg={2.6}
              className={`glass-card deep-drive-card ${driveFilter === 'ALL' ? 'on' : ''}`}
              onClick={() => setDriveFilter('ALL')}
            >
              <div className="deep-dc-top">
                <b>全部盘符</b>
                <span>{visibleDriveCards.length} 块磁盘</span>
              </div>
              <div className="deep-dc-val">{fmtSize(deepScan.totalCleanableMb)}</div>
              <div className="deep-dc-sub">
                建议缓存 {fmtSize(deepScan.safeCacheMb)} · 媒体 {fmtSize(deepScan.chatMediaMb)}
              </div>
            </HoloFoilCard>

            {visibleDriveCards.map((d) => {
              const pct = d.totalGb > 0 ? Math.min(100, (d.usedGb / d.totalGb) * 100) : 0;
              return (
                <HoloFoilCard
                  key={d.drive}
                  as="button"
                  maxDeg={2.6}
                  className={`glass-card deep-drive-card ${driveFilter === d.drive.toUpperCase() ? 'on' : ''}`}
                  onClick={() => setDriveFilter(d.drive.toUpperCase())}
                >
                  <div className="deep-dc-top">
                    <b>{d.drive.replace(/:$/, '')} 盘</b>
                    <span>剩 {d.freeGb} GB</span>
                  </div>
                  <div className="deep-dc-val">
                    {d.cleanableMb > 0 ? fmtSize(d.cleanableMb) : '很干净'}
                  </div>
                  <div className="meter" style={{ margin: '4px 0 3px' }}>
                    <i className={pct > 85 ? 'warn' : ''} style={{ width: `${pct.toFixed(1)}%` }} />
                  </div>
                  <div className="deep-dc-sub">
                    {d.itemCount} 项发现
                    {d.protectedDbMb > 0 ? ` · 已保护 ${fmtSize(d.protectedDbMb)}` : ''}
                  </div>
                </HoloFoilCard>
              );
            })}
          </div>

          {/* 2. 分类胶囊 + 搜索 + 聊天时间筛选 + 一键建议勾选 */}
          <div className="glass-card deep-toolbar">
            <div className="deep-group-pills">
              <button
                type="button"
                className={`deep-gpill ${groupFilter === 'all' ? 'on' : ''}`}
                onClick={() => setGroupFilter('all')}
              >
                <span>全部</span>
                <em>{deepScan.items.filter((x) => !x.readOnly).length}</em>
              </button>
              {deepScan.groups
                .filter((g) => g.itemCount > 0)
                .map((g) => (
                  <button
                    key={g.id}
                    type="button"
                    className={`deep-gpill ${groupFilter === g.id ? 'on' : ''}`}
                    onClick={() => setGroupFilter(g.id)}
                  >
                    <span>{g.name}</span>
                    <em>{g.cleanableMb > 0 ? fmtSize(g.cleanableMb) : '已保护'}</em>
                  </button>
                ))}
            </div>

            <div className="deep-subbar">
              <div className="search-pill glass-card deep-search">
                <Icon name="search" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索应用、目录或文件名…"
                />
                {query ? (
                  <button type="button" className="boost-clr" onClick={() => setQuery('')}>
                    <Icon name="close" />
                  </button>
                ) : null}
              </div>

              {hasAnyChatMedia ? (
                <div className="deep-subbar-ctrls">
                  <div
                    className="deep-age-ctrl"
                    title="按文件修改时间筛选聊天图片/视频/接收文件及 AI 历史会话记忆（不影响纯运行缓存）"
                  >
                    <span className="deep-ctrl-lbl">时间筛选</span>
                    <LiquidSegmented
                      height={30}
                      value={String(deepAgeDays) as '0' | '90' | '180' | '365'}
                      onChange={(v) => setDeepAgeDays(Number(v) as DeepAgeFilter)}
                      options={AGE_OPTIONS}
                    />
                  </div>
                </div>
              ) : null}
            </div>

            <div className="deep-action-bar">
              <div className="deep-sel-summary">
                <span>
                  已勾选 <b>{selectedCount}</b> 项，预计释放
                </span>
                <strong className={`deep-sel-size ${selectedMb > 0 ? 'has-val' : ''}`}>
                  {fmtSize(selectedMb)}
                </strong>
                {hasChatMediaSelected && deepAgeDays > 0 ? (
                  <span className="deep-age-badge">媒体/会话仅清 {deepAgeDays} 天前</span>
                ) : null}
                {deleteMode === 'recycle' ? (
                  <span className="deep-recycle-badge">移入回收站</span>
                ) : null}
              </div>
              <div className="sec-acts">
                {activeTierKeys.length > 1 && !hasSearch ? (
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() => setAllTiersCollapsed(!allTiersCollapsed)}
                  >
                    {allTiersCollapsed ? '展开全部分区' : '折叠全部分区'}
                  </button>
                ) : null}
                {recommendedTotalCount > 0 ? (
                  <button
                    type="button"
                    className={`deep-rec-btn ${allRecommendedChecked ? 'done' : ''}`}
                    disabled={busy}
                    onClick={() => selectDeepSafeOnly(driveFilter)}
                    title="一键勾选当前盘符范围内全部可安全自动重建的软件缓存（不会勾选聊天记录、网页离线数据与大文件）"
                  >
                    <Icon name={allRecommendedChecked ? 'check' : 'spark'} />
                    <span>
                      {allRecommendedChecked
                        ? `已选${driveFilter === 'ALL' ? '全部' : ` ${driveFilter.replace(/:$/, '')} 盘`}建议缓存 (${recommendedTotalCount})`
                        : `一键勾选${driveFilter === 'ALL' ? '' : ` ${driveFilter.replace(/:$/, '')} 盘`}建议清理 (${recommendedTotalCount})`}
                    </span>
                  </button>
                ) : null}
                {selectedCount > 0 ? (
                  <button
                    type="button"
                    className="link-btn"
                    disabled={busy}
                    onClick={clearDeepChecked}
                  >
                    清空勾选
                  </button>
                ) : null}
              </div>
            </div>
          </div>

          {/* 3. 四层风险分区列表 */}
          {filteredItems.length === 0 ? (
            <div className="empty-sheet glass-sheet">
              <b>当前筛选条件下没有发现条目</b>
              <p>可以切换顶部盘符或软件分类，或者清空搜索词查看全部扫描结果。</p>
            </div>
          ) : (
            <div className="deep-tier-stack">
              {/* 第一区：安全与建议缓存（可折叠） */}
              {cacheItems.length > 0 ? (
                <section className={`clean-group-block deep-tier-block ${isCacheOpen ? 'open' : 'collapsed'}`}>
                  <div
                    className="deep-tier-head"
                    role="button"
                    tabIndex={0}
                    aria-expanded={isCacheOpen}
                    onClick={() => toggleTier('cache')}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        toggleTier('cache');
                      }
                    }}
                  >
                    <div className="deep-tier-title-wrap">
                      <Icon name="chev" className={`deep-tier-chev ${isCacheOpen ? 'open' : ''}`} />
                      <span className="deep-tier-dot safe" aria-hidden="true" />
                      <div className="deep-tier-copy">
                        <div className="deep-tier-mainline">
                          <h3>安全与建议缓存</h3>
                          <span className="deep-tier-meta">
                            {fmtSize(cacheTotalMb)} · 共 {cacheItems.length} 项
                          </span>
                          {cacheCheckedStats.count > 0 ? (
                            <span className="deep-tier-sel-pill">
                              已选 {cacheCheckedStats.count} 项 · {fmtSize(cacheCheckedStats.mb)}
                            </span>
                          ) : null}
                        </div>
                        <span className="deep-tier-desc">
                          纯运行缓存，清理后不影响聊天记录、账号登录与个人文件
                        </span>
                      </div>
                    </div>
                    <div className="sec-acts" onClick={(e) => e.stopPropagation()}>
                      {!busy ? (
                        <button
                          type="button"
                          className="link-btn"
                          onClick={() =>
                            toggleAllDeepVisible(cacheSectionIds, !allCacheSectionChecked)
                          }
                        >
                          {allCacheSectionChecked
                            ? '取消本区全选'
                            : `全选本区缓存 (${cacheItems.length})`}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="deep-tier-fold-btn"
                        onClick={() => toggleTier('cache')}
                      >
                        {isCacheOpen ? '收起' : '展开'}
                      </button>
                    </div>
                  </div>
                  {isCacheOpen ? (
                    <div className="glass-sheet">
                      {cacheItems.map((it) => (
                        <DeepRow
                          key={it.id}
                          item={it}
                          ageDays={deepAgeDays}
                          busy={busy}
                          onOpenContextMenu={setCtxMenu}
                        />
                      ))}
                    </div>
                  ) : null}
                </section>
              ) : null}

              {/* 第二区：聊天图片、视频与接收文件（可折叠） */}
              {mediaItems.length > 0 ? (
                <section className={`clean-group-block deep-tier-block ${isMediaOpen ? 'open' : 'collapsed'}`}>
                  <div
                    className="deep-tier-head"
                    role="button"
                    tabIndex={0}
                    aria-expanded={isMediaOpen}
                    onClick={() => toggleTier('media')}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        toggleTier('media');
                      }
                    }}
                  >
                    <div className="deep-tier-title-wrap">
                      <Icon name="chev" className={`deep-tier-chev ${isMediaOpen ? 'open' : ''}`} />
                      <span className="deep-tier-dot media" aria-hidden="true" />
                      <div className="deep-tier-copy">
                        <div className="deep-tier-mainline">
                          <h3>聊天记录、AI 记忆与个人数据</h3>
                          <span className="deep-tier-meta">
                            {fmtSize(mediaTotalMb)}
                            {deepAgeDays > 0 ? `（媒体/会话仅计 ${deepAgeDays} 天前）` : ''} · 共 {mediaItems.length} 项
                          </span>
                          {mediaCheckedStats.count > 0 ? (
                            <span className="deep-tier-sel-pill">
                              已选 {mediaCheckedStats.count} 项 · {fmtSize(mediaCheckedStats.mb)}
                            </span>
                          ) : null}
                        </div>
                        <span className="deep-tier-desc">
                          默认均不勾选；红叹号项（文字聊天库、手机整机备份、AI 记忆、大模型权重）需手动逐项勾选，不会被批量全选带走
                        </span>
                      </div>
                    </div>
                    <div className="sec-acts" onClick={(e) => e.stopPropagation()}>
                      {mediaSelectableIds.length > 0 && !busy ? (
                        <button
                          type="button"
                          className="link-btn"
                          onClick={() =>
                            toggleAllDeepVisible(mediaSelectableIds, !allMediaSectionChecked)
                          }
                        >
                          {allMediaSectionChecked
                            ? '取消媒体全选'
                            : `全选聊天媒体 (${mediaSelectableIds.length})`}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="deep-tier-fold-btn"
                        onClick={() => toggleTier('media')}
                      >
                        {isMediaOpen ? '收起' : '展开'}
                      </button>
                    </div>
                  </div>
                  {isMediaOpen ? (
                    <div className="glass-sheet">
                      {mediaItems.map((it) => (
                        <DeepRow
                          key={it.id}
                          item={it}
                          ageDays={deepAgeDays}
                          busy={busy}
                          onOpenContextMenu={setCtxMenu}
                        />
                      ))}
                    </div>
                  ) : null}
                </section>
              ) : null}

              {/* 第三区：旧安装包与全盘大文件（可折叠） */}
              {bigFolderGroups.length > 0 ? (
                <section className={`clean-group-block deep-tier-block ${isBigOpen ? 'open' : 'collapsed'}`}>
                  <div
                    className="deep-tier-head"
                    role="button"
                    tabIndex={0}
                    aria-expanded={isBigOpen}
                    onClick={() => toggleTier('big')}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        toggleTier('big');
                      }
                    }}
                  >
                    <div className="deep-tier-title-wrap">
                      <Icon name="chev" className={`deep-tier-chev ${isBigOpen ? 'open' : ''}`} />
                      <span className="deep-tier-dot big" aria-hidden="true" />
                      <div className="deep-tier-copy">
                        <div className="deep-tier-mainline">
                          <h3>旧安装包与全盘大文件</h3>
                          <span className="deep-tier-meta">
                            {fmtSize(bigTotalMb)} · {bigFolderGroups.length} 个文件夹共 {bigItems.length} 个文件
                          </span>
                          {bigCheckedStats.count > 0 ? (
                            <span className="deep-tier-sel-pill">
                              已选 {bigCheckedStats.count} 项 · {fmtSize(bigCheckedStats.mb)}
                            </span>
                          ) : null}
                        </div>
                        <span className="deep-tier-desc">
                          按文件夹归组 · 游戏核心包已自动排除并锁定保护
                        </span>
                      </div>
                    </div>
                    <div className="sec-acts" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        className="deep-tier-fold-btn"
                        onClick={() => toggleTier('big')}
                      >
                        {isBigOpen ? '收起' : '展开'}
                      </button>
                    </div>
                  </div>
                  {isBigOpen ? (
                    <div className="glass-sheet">
                      {bigFolderGroups.map((grp) =>
                        grp.items.length === 1 ? (
                          <DeepRow
                            key={grp.items[0].id}
                            item={grp.items[0]}
                            ageDays={deepAgeDays}
                            busy={busy}
                            onOpenContextMenu={setCtxMenu}
                          />
                        ) : (
                          <BigFolderCard
                            key={grp.key}
                            group={grp}
                            ageDays={deepAgeDays}
                            busy={busy}
                            defaultOpen={hasSearch || bigFolderGroups.length <= 3}
                            onOpenContextMenu={setCtxMenu}
                          />
                        ),
                      )}
                    </div>
                  ) : null}
                </section>
              ) : null}

              {/* 第四区：🔒 默认锁定的游戏核心包与虚拟磁盘（默认折叠，展开可按需手动解锁） */}
              {protectedItems.length > 0 ? (
                <div className="reg-disclosure deep-prot-disclosure">
                  <button
                    type="button"
                    className={`reg-disclosure-btn ${showProtected || hasSearch ? 'open' : ''}`}
                    onClick={() => setShowProtected((v) => !v)}
                    aria-expanded={showProtected || hasSearch}
                  >
                    <span>
                      默认锁定防误删 {protectedItems.length} 项游戏核心包与虚拟磁盘（共{' '}
                      {fmtSize(protectedTotalMb)} · 建议走软件卸载，如确需清理可展开手动解锁）
                    </span>
                    <Icon name="chev" className="reg-chev" />
                  </button>
                  {showProtected || hasSearch ? (
                    <div className="glass-sheet">
                      {protectedItems.map((it) => (
                        <DeepRow
                          key={it.id}
                          item={it}
                          ageDays={deepAgeDays}
                          busy={busy}
                          onOpenContextMenu={setCtxMenu}
                        />
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          )}

          <div className="view-footnote">
            安全提示：微信/QQ/企微文字聊天记录与媒体默认不勾选，你可以按账号自行决定是否清理（清理前建议先退出对应软件）；游戏核心包与虚拟磁盘默认锁定防误删，确有残留时可展开手动解锁。
          </div>
        </>
      )}
      <ItemContextMenu menu={ctxMenu} onClose={() => setCtxMenu(null)} />
    </div>
  );
}
