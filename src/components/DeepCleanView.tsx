import { memo, useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { api } from '../api';
import { deepItemMetrics, useStore } from '../state/store';
import {
  fmtBytes,
  fmtSize,
  type DeepAgeFilter,
  type DeepCleanItem,
} from '../types';
import { Icon } from './Icons';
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
}: {
  item: DeepCleanItem;
  ageDays: DeepAgeFilter;
  busy: boolean;
  compactInFolder?: boolean;
}) {
  const checked = useStore((s) => !!s.deepChecked[item.id]);
  const toggleDeep = useStore((s) => s.toggleDeep);
  const setCat = useStore((s) => s.setCat);
  const sendChat = useStore((s) => s.sendChat);
  const toast_ = useStore((s) => s.toast_);

  const [open, setOpen] = useState(false);
  const [locks, setLocks] = useState<string[] | null>(null);
  const [loadingLocks, setLoadingLocks] = useState(false);

  const metrics = deepItemMetrics(item, ageDays);
  const emptyForAge = !item.readOnly && item.kind === 'chat_media' && metrics.files === 0;
  const locked = item.readOnly || busy || emptyForAge;

  useEffect(() => {
    if (!open || locks !== null || item.readOnly) return;
    let alive = true;
    setLoadingLocks(true);
    api
      .locksForItem(item.id, item.kind === 'chat_media' ? 'deep_media' : 'deep', item.path)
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
  }, [open, locks, item.readOnly, item.id, item.kind, item.path]);

  const tag =
    item.kind === 'game_body'
      ? { cls: 'mute', text: '游戏/软件本体 · 请走卸载' }
      : item.readOnly
        ? { cls: 'mute', text: '核心数据库 · 已锁定' }
        : item.kind === 'chat_media'
          ? { cls: 'caution', text: '聊天媒体 · 按需选' }
          : item.kind === 'big_file'
            ? { cls: 'caution', text: '大文件 · 请核实' }
            : item.kind === 'installer'
              ? { cls: 'caution', text: '旧安装包' }
              : item.risk === 'safe'
                ? { cls: 'safe', text: '放心清理' }
                : { cls: 'suggest', text: '建议清理' };

  const openPath = (e: React.MouseEvent, target: string) => {
    e.stopPropagation();
    api.openInExplorer(target).catch((err) => toast_(`打开失败：${String(err)}`));
  };

  const rootStats = item.rootStats && item.rootStats.length > 0 ? item.rootStats : null;

  return (
    <div
      className={`sheet-item ${open ? 'open' : ''} ${item.readOnly ? 'is-ro' : ''} ${
        compactInFolder ? 'deep-sub-item' : ''
      }`}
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
        >
          <button
            type="button"
            className="cb-hit"
            disabled={locked}
            aria-label={
              item.readOnly
                ? `${item.name} 已受保护锁定`
                : emptyForAge
                  ? `${item.name} 在所选时间范围内无匹配文件`
                  : `勾选 ${item.name}`
            }
            aria-pressed={checked && !locked}
          >
            {item.readOnly ? (
              <span
                className="cb ro-lock"
                title={
                  item.kind === 'game_body'
                    ? '游戏或软件核心资源已锁定保护，请通过软件卸载移除'
                    : '聊天核心数据库已锁定保护，严禁外部删除'
                }
              >
                <Icon name="shield" />
              </span>
            ) : (
              <span className={`cb ${checked && !locked ? 'checked' : ''}`}>
                <Icon name="check" />
              </span>
            )}
          </button>

          <div className="hrow-meta">
            <div className="hrow-title">
              {!compactInFolder ? <span className="deep-drive-pill">{item.drive}</span> : null}
              {!compactInFolder ? <span className="deep-app-pill">{item.appName}</span> : null}
              <span>{item.name}</span>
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
          <span className={`tag ${tag.cls}`}>{tag.text}</span>
          <Icon name="chev" className="hrow-chev" />
        </div>

        {open ? (
          <div className="hrow-detail">
            <div className="dline">
              <span>所在位置</span>
              <span>
                {item.drive} · {GROUP_LABELS[item.group] ?? item.group} · 最后修改 {item.acc}
                {item.preferRecycle && !item.readOnly ? ' · 默认移入回收站可找回' : ''}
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

            {!item.readOnly ? (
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
}: {
  group: BigFolderGroup;
  ageDays: DeepAgeFilter;
  busy: boolean;
  defaultOpen: boolean;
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
            <DeepRow key={it.id} item={it} ageDays={ageDays} busy={busy} compactInFolder />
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
    deepAgeDays,
    deepDeleteMode,
    planning,
    cleaning,
    cleanProgress,
    lastClean,
    disks,
    startDeepScan,
    toggleAllDeepVisible,
    selectDeepSafeOnly,
    clearDeepChecked,
    setDeepAgeDays,
    setDeepDeleteMode,
    openDeepConfirm,
  } = useStore(
    useShallow((s) => ({
      deepScan: s.deepScan,
      deepScanning: s.deepScanning,
      deepProgress: s.deepProgress,
      deepError: s.deepError,
      deepChecked: s.deepChecked,
      deepAgeDays: s.deepAgeDays,
      deepDeleteMode: s.deepDeleteMode,
      planning: s.planning,
      cleaning: s.cleaning,
      cleanProgress: s.cleanProgress,
      lastClean: s.lastClean,
      disks: s.disks,
      startDeepScan: s.startDeepScan,
      toggleAllDeepVisible: s.toggleAllDeepVisible,
      selectDeepSafeOnly: s.selectDeepSafeOnly,
      clearDeepChecked: s.clearDeepChecked,
      setDeepAgeDays: s.setDeepAgeDays,
      setDeepDeleteMode: s.setDeepDeleteMode,
      openDeepConfirm: s.openDeepConfirm,
    })),
  );

  const [driveFilter, setDriveFilter] = useState<string>('ALL');
  const [groupFilter, setGroupFilter] = useState<string>('all');
  const [query, setQuery] = useState('');
  const [showProtected, setShowProtected] = useState(false);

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
      } else if (it.kind === 'chat_media') {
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
        if (it.readOnly) continue;
        const isRec = it.kind === 'cache' && (it.risk === 'safe' || it.risk === 'suggest');
        if (isRec) {
          recTotal += 1;
          if (deepChecked[it.id]) recChecked += 1;
        }
        if (!deepChecked[it.id]) continue;
        const m = deepItemMetrics(it, deepAgeDays);
        if (m.files <= 0 || m.bytes <= 0) continue;
        cnt += 1;
        mb += m.mb;
        if (it.kind === 'chat_media') media = true;
      }
      return {
        selectedCount: cnt,
        selectedMb: mb,
        hasChatMediaSelected: media,
        recommendedTotalCount: recTotal,
        allRecommendedChecked: recTotal > 0 && recChecked === recTotal,
      };
    }, [deepScan, deepChecked, deepAgeDays]);

  const cacheSectionIds = useMemo(() => cacheItems.map((it) => it.id), [cacheItems]);
  const allCacheSectionChecked =
    cacheSectionIds.length > 0 && cacheSectionIds.every((id) => !!deepChecked[id]);

  const mediaSelectableIds = useMemo(
    () =>
      mediaItems
        .filter((it) => deepItemMetrics(it, deepAgeDays).files > 0)
        .map((it) => it.id),
    [mediaItems, deepAgeDays],
  );
  const allMediaSectionChecked =
    mediaSelectableIds.length > 0 && mediaSelectableIds.every((id) => !!deepChecked[id]);

  const scanPct =
    deepProgress.total > 0 ? Math.min(100, Math.round((deepProgress.done / deepProgress.total) * 100)) : 8;

  const visibleDriveCards = deepScan?.drives ?? [];
  const hasAnyChatMedia = (deepScan?.items ?? []).some((it) => it.kind === 'chat_media');

  return (
    <div className="view-pad deep-view">
      {/* 顶部主控卡片 */}
      <div className="view-head glass-card">
        <div className="view-head-copy">
          <h2>
            深度清理
            <span className="deep-safe-chip">
              <Icon name="shield" />
              零管理员 · 锁定聊天记录与游戏本体
            </span>
          </h2>
          <p>
            跨全部本地磁盘（{(disks.length > 0 ? disks.map((d) => d.drive) : ['C:']).join(' / ')}）专项排查多账号微信/QQ
            聊天大图视频、大型软件缓存与 200 MB+ 大文件，按安全等级分四区清晰把关。
          </p>
        </div>
        <div className="view-head-acts">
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
      {!cleaning && lastClean && lastClean.deletedFiles > 0 && deepScan ? (
        <div className="deep-done-banner glass-card">
          <Icon name="check" />
          <span>
            刚刚{lastClean.deleteMode === 'recycle' ? '已移入回收站' : '已彻底释放'}{' '}
            <b>{fmtBytes(lastClean.freedBytes)}</b>（{lastClean.deletedFiles.toLocaleString()} 个文件）
            {lastClean.skippedCount ? ` · 自动跳过 ${lastClean.skippedCount} 个占用文件` : ''}
          </span>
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
              <b>聊天记录按时间清理可反悔</b>
              <p>
                核心文字聊天数据库只读锁定绝不硬删；聊天视频与接收文件默认不勾选，支持仅清 90/180/365 天前旧文件并移入回收站。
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
                「一键清理」适合平时 3 秒顺手清理系统临时文件与回收站；「深度清理」会跨 C/D/E 全盘深入排查多账号微信/QQ
                历史媒体、剪映/Adobe/开发大缓存及各盘符 200 MB+ 大文件。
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
                    <b>{d.drive} 盘</b>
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
                  placeholder="搜应用或文件夹名（如微信、QQ、飞书、Downloads）…"
                />
                {query ? (
                  <button type="button" className="boost-clr" onClick={() => setQuery('')}>
                    <Icon name="close" />
                  </button>
                ) : null}
              </div>

              {hasAnyChatMedia ? (
                <div className="deep-age-ctrl" title="仅影响微信/QQ/飞书/企微/钉钉的聊天图片、视频与接收文件">
                  <span className="deep-ctrl-lbl">聊天媒体时间</span>
                  <LiquidSegmented
                    height={28}
                    value={String(deepAgeDays) as '0' | '90' | '180' | '365'}
                    onChange={(v) => setDeepAgeDays(Number(v) as DeepAgeFilter)}
                    options={AGE_OPTIONS}
                  />
                </div>
              ) : null}

              <div className="deep-mode-ctrl" title="建议开启「移入回收站」，误删媒体或大文件可随时找回">
                <LiquidSegmented
                  height={28}
                  value={deepDeleteMode}
                  onChange={(m) => setDeepDeleteMode(m)}
                  options={[
                    { value: 'recycle', label: '移入回收站(推荐)' },
                    { value: 'permanent', label: '彻底删除' },
                  ]}
                />
              </div>
            </div>

            <div className="deep-action-bar">
              <div className="deep-sel-summary">
                已勾选 <b>{selectedCount}</b> 项，预计释放 <b>{fmtSize(selectedMb)}</b>
                {hasChatMediaSelected && deepAgeDays > 0 ? (
                  <span className="deep-age-badge">聊天媒体仅清 {deepAgeDays} 天前</span>
                ) : null}
                {deepDeleteMode === 'recycle' ? (
                  <span className="deep-recycle-badge">回收站保护开启</span>
                ) : null}
              </div>
              <div className="sec-acts">
                {recommendedTotalCount > 0 ? (
                  <button
                    type="button"
                    className={`deep-rec-btn ${allRecommendedChecked ? 'done' : ''}`}
                    disabled={busy}
                    onClick={selectDeepSafeOnly}
                    title="一键勾选全部可安全自动重建的软件缓存（不会勾选聊天图片文件与大文件）"
                  >
                    <Icon name={allRecommendedChecked ? 'check' : 'spark'} />
                    <span>
                      {allRecommendedChecked
                        ? `已选全部建议缓存 (${recommendedTotalCount})`
                        : `一键勾选建议清理 (${recommendedTotalCount})`}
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
              {/* 第一区：🟢 安全与建议缓存 */}
              {cacheItems.length > 0 ? (
                <section className="clean-group-block">
                  <div className="sec-head">
                    <h3>
                      <span className="deep-tier-dot safe" aria-hidden="true" />
                      安全与建议缓存
                      <span>
                        {fmtSize(cacheTotalMb)} · 共 {cacheItems.length} 项 ·
                        纯运行缓存，清理后不影响聊天记录、账号登录与个人文件
                      </span>
                    </h3>
                    <div className="sec-acts">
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
                    </div>
                  </div>
                  <div className="glass-sheet">
                    {cacheItems.map((it) => (
                      <DeepRow key={it.id} item={it} ageDays={deepAgeDays} busy={busy} />
                    ))}
                  </div>
                </section>
              ) : null}

              {/* 第二区：🟡 聊天图片、视频与接收文件 */}
              {mediaItems.length > 0 ? (
                <section className="clean-group-block">
                  <div className="sec-head">
                    <h3>
                      <span className="deep-tier-dot media" aria-hidden="true" />
                      聊天图片、视频与接收文件
                      <span>
                        {fmtSize(mediaTotalMb)}
                        {deepAgeDays > 0 ? `（${deepAgeDays} 天前）` : ''} · 共 {mediaItems.length}{' '}
                        项 · 默认不勾选，点击可查看各目录大小与最大文件
                      </span>
                    </h3>
                    <div className="sec-acts">
                      {mediaSelectableIds.length > 0 && !busy ? (
                        <button
                          type="button"
                          className="link-btn"
                          onClick={() =>
                            toggleAllDeepVisible(mediaSelectableIds, !allMediaSectionChecked)
                          }
                        >
                          {allMediaSectionChecked
                            ? '取消本区全选'
                            : `全选本区 (${mediaSelectableIds.length})`}
                        </button>
                      ) : null}
                    </div>
                  </div>
                  <div className="glass-sheet">
                    {mediaItems.map((it) => (
                      <DeepRow key={it.id} item={it} ageDays={deepAgeDays} busy={busy} />
                    ))}
                  </div>
                </section>
              ) : null}

              {/* 第三区：🟠 旧安装包与全盘大文件（按文件夹归组） */}
              {bigFolderGroups.length > 0 ? (
                <section className="clean-group-block">
                  <div className="sec-head">
                    <h3>
                      <span className="deep-tier-dot big" aria-hidden="true" />
                      旧安装包与全盘大文件（按文件夹归组）
                      <span>
                        {fmtSize(bigTotalMb)} · {bigFolderGroups.length} 个文件夹共 {bigItems.length}{' '}
                        个文件 · 游戏核心包已自动排除并锁定保护
                      </span>
                    </h3>
                  </div>
                  <div className="glass-sheet">
                    {bigFolderGroups.map((grp) =>
                      grp.items.length === 1 ? (
                        <DeepRow
                          key={grp.items[0].id}
                          item={grp.items[0]}
                          ageDays={deepAgeDays}
                          busy={busy}
                        />
                      ) : (
                        <BigFolderCard
                          key={grp.key}
                          group={grp}
                          ageDays={deepAgeDays}
                          busy={busy}
                          defaultOpen={hasSearch || bigFolderGroups.length <= 3}
                        />
                      ),
                    )}
                  </div>
                </section>
              ) : null}

              {/* 第四区：🔒 受保护的聊天核心数据库与游戏/软件本体（默认折叠） */}
              {protectedItems.length > 0 ? (
                <div className="reg-disclosure deep-prot-disclosure">
                  <button
                    type="button"
                    className={`reg-disclosure-btn ${showProtected || hasSearch ? 'open' : ''}`}
                    onClick={() => setShowProtected((v) => !v)}
                    aria-expanded={showProtected || hasSearch}
                  >
                    <span>
                      已自动锁定保护 {protectedItems.length} 项聊天核心数据库与游戏/软件本体（共{' '}
                      {fmtSize(protectedTotalMb)} · 严禁误删，点击查看官方清理或卸载指引）
                    </span>
                    <Icon name="chev" className="reg-chev" />
                  </button>
                  {showProtected || hasSearch ? (
                    <div className="glass-sheet">
                      {protectedItems.map((it) => (
                        <DeepRow key={it.id} item={it} ageDays={deepAgeDays} busy={busy} />
                      ))}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          )}

          <div className="view-footnote">
            安全提示：聊天核心数据库与游戏核心资源包（如英雄联盟 .wad.client、穿越火线 .rez、Unreal .pak）均已硬锁定防误删；清理微信/QQ/飞书媒体前建议先退出对应软件。
          </div>
        </>
      )}
    </div>
  );
}
