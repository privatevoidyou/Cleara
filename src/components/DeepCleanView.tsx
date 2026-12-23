import { memo, useEffect, useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { api } from '../api';
import { getVisibleQuickItems } from '../lib/cleanHub';
import { useI18n } from '../lib/i18n';
import {
  locDeepAppName,
  locDeepGroupName,
  locDeepItemGuide,
  locDeepItemName,
  locDeepItemWhy,
  locRelTime,
} from '../lib/localizeData';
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

function getAgeOptions(t: (zh: string, en: string) => string): { value: '0' | '90' | '180' | '365'; label: string }[] {
  return [
    { value: '0', label: t('全部', 'All') },
    { value: '90', label: t('90 天前', '>90d') },
    { value: '180', label: t('180 天前', '>180d') },
    { value: '365', label: t('1 年前', '>1y') },
  ];
}

function dirnameOfWinPath(raw: string): string {
  const norm = (raw || '').trim().replace(/\//g, '\\');
  const idx = norm.lastIndexOf('\\');
  if (idx <= 2) return norm.slice(0, 3) || norm;
  return norm.slice(0, idx);
}

function leafOfWinPath(raw: string, isEn: boolean): string {
  const norm = (raw || '').trim().replace(/\//g, '\\').replace(/\\+$/, '');
  if (/^[a-zA-Z]:$/.test(norm)) return isEn ? `${norm.toUpperCase()} Root` : `${norm.toUpperCase()} 盘根目录`;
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
  const { t, isEn } = useI18n();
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

  const dispName = locDeepItemName(item, isEn);
  const dispWhy = locDeepItemWhy(item, isEn);
  const dispGuide = locDeepItemGuide(item, isEn);

  const tag =
    item.kind === 'game_body'
      ? unlocked
        ? { cls: 'ban', text: t('已解锁 · 慎删', 'Unlocked · Caution'), excl: true }
        : { cls: 'mute', text: t('游戏/虚拟盘 · 默认锁', 'Game/VM · Locked'), excl: false }
      : item.kind === 'mobile_backup'
        ? { cls: 'ban', text: t('手机整机备份 · 慎删', 'Phone Backup'), excl: true }
        : item.kind === 'chat_db'
          ? { cls: 'ban', text: t('文字聊天库 · 慎删', 'Chat Database'), excl: true }
          : item.kind === 'ai_data'
            ? { cls: 'ban', text: t('AI 记忆/会话 · 慎删', 'AI History'), excl: true }
            : item.kind === 'model_cache'
              ? { cls: 'ban', text: t('含大模型权重 · 慎删', 'LLM Weights'), excl: true }
              : item.kind === 'web_data'
                ? { cls: 'caution', text: t('离线数据 · 按需选', 'Site Data'), excl: false }
                : effectivelyReadOnly
                  ? { cls: 'mute', text: t('高风险 · 默认锁定', 'Locked'), excl: false }
                  : item.kind === 'chat_media'
                    ? { cls: 'caution', text: t('聊天媒体 · 按需选', 'Chat Media'), excl: false }
                    : item.kind === 'big_file'
                      ? { cls: 'caution', text: t('大文件 · 请核实', 'Large File'), excl: false }
                      : item.kind === 'installer'
                        ? { cls: 'caution', text: t('旧安装包', 'Installer'), excl: false }
                        : item.risk === 'safe'
                          ? { cls: 'safe', text: t('放心清理', 'Safe'), excl: false }
                          : { cls: 'suggest', text: t('建议清理', 'Suggested'), excl: false };

  const openPath = (e: React.MouseEvent, target: string) => {
    e.stopPropagation();
    api.openInExplorer(target).catch((err) => toast_(t(`打开失败：${String(err)}`, `Failed to open: ${String(err)}`)));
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
                label: t('打开所在文件夹', 'Open Folder'),
                icon: 'folder',
                onSelect: () => {
                  api.openInExplorer(item.path).catch((err) => toast_(t(`打开失败：${String(err)}`, `Failed to open: ${String(err)}`)));
                },
              },
              {
                id: 'ask',
                label: t('问问 AI 能不能删', 'Ask AI if safe to delete'),
                icon: 'spark',
                onSelect: () => {
                  void sendChat(
                    t(
                      `深度清理发现了「${item.name}」（应用：${item.appName}，盘符：${item.drive}，路径：${item.path}，体积：${metrics.sizeText}），请用大白话告诉我能不能删、删掉会有什么影响？`,
                      `Deep Clean found "${dispName}" (app: ${item.appName}, drive: ${item.drive}, path: ${item.path}, size: ${metrics.sizeText}). In plain English, is it safe to delete and what happens if I do?`,
                    ),
                  );
                },
              },
            ];
            if (canWhitelist) {
              actions.push({
                id: 'whitelist',
                label: t('不再提示（加入白名单）', 'Ignore (Add to Whitelist)'),
                icon: 'shield',
                tone: 'warn',
                onSelect: () => {
                  void whitelistItem({
                    name: dispName,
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
              title: dispName,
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
                ? t(`${dispName} 默认锁定，点击展开查看解锁选项`, `${dispName} is locked; expand to unlock`)
                : emptyForAge
                  ? t(`${dispName} 在所选时间范围内无匹配文件`, `No files in selected age range`)
                  : t(`勾选 ${dispName}`, `Select ${dispName}`)
            }
            aria-pressed={checked && !locked}
          >
            {effectivelyReadOnly ? (
              <span
                className="cb ro-lock"
                title={t(
                  '默认锁定防误删；如确实不再需要，展开后可点击「解锁以勾选」',
                  'Locked by default for safety; expand to unlock if you really want to delete it',
                )}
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
                <span className="deep-app-pill" title={locDeepAppName(item.appName, isEn)}>
                  {locDeepAppName(item.appName, isEn)}
                </span>
              ) : null}
              <span className="hrow-name" title={dispName}>
                {dispName}
              </span>
              {item.kind === 'big_file' ? (
                <em>{locRelTime(item.acc, isEn)}</em>
              ) : metrics.files > 0 ? (
                <em>{t(`${metrics.files.toLocaleString()} 个文件`, `${metrics.files.toLocaleString()} files`)}</em>
              ) : (
                <em>{t('当前时间段 0 个', '0 in range')}</em>
              )}
            </div>
            <div className="hrow-path">
              {rootStats && rootStats.length > 1
                ? t(
                    `${rootStats[0].path} 等 ${rootStats.length} 个目录（已按实际占用排序）`,
                    `${rootStats[0].path} + ${rootStats.length - 1} more folders (sorted by size)`,
                  )
                : item.path}
            </div>
          </div>

          <span className={`hrow-size ${emptyForAge ? 'deep-zero' : ''}`}>{metrics.sizeText}</span>
          <span
            className={`tag ${tag.cls}`}
            title={highRiskExcl ? dispWhy : undefined}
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
                  <b>{t('高影响提醒：', 'High-Impact Notice: ')}</b>
                  {dispWhy}
                  {deleteMode === 'permanent'
                    ? t('（当前为彻底删除，确认窗可一键改移回收站）', ' (Permanent delete — 1-click Recycle Bin toggle in confirmation)')
                    : t('（将移入回收站，可随时还原）', ' (Will move to Recycle Bin)')}
                </span>
              </div>
            </div>
          </div>
        ) : null}

        {open ? (
          <div className="hrow-detail">
            <div className="dline">
              <span>{t('所在位置', 'Location')}</span>
              <span>
                {item.drive} · {locDeepGroupName(item.group, item.group, isEn)} ·{' '}
                {t(`最后修改 ${item.acc}`, `Modified ${locRelTime(item.acc, true)}`)}
                {!item.readOnly
                  ? deleteMode === 'recycle'
                    ? t(' · 移入回收站（可找回）', ' · Recycle Bin')
                    : t(' · 彻底删除（确认窗可秒切回收站）', ' · Permanent (switchable in confirm)')
                  : ''}
              </span>
            </div>

            {rootStats ? (
              <div className="dline">
                <span>
                  {rootStats.length > 1 ? t('各目录实测占用', 'Folder Breakdown') : t('目标目录', 'Target Folder')}
                </span>
                <div className="deep-root-list">
                  {rootStats.slice(0, 8).map((rs, idx) => (
                    <div className="deep-root-row" key={idx}>
                      <code title={rs.path}>{rs.path}</code>
                      <span className="deep-root-meta">
                        <b>{rs.sizeText}</b>
                        <em>{t(`${rs.files.toLocaleString()} 个文件`, `${rs.files.toLocaleString()} files`)}</em>
                      </span>
                      <button
                        type="button"
                        className="mini-glass"
                        onClick={(e) => openPath(e, rs.path)}
                      >
                        {t('打开', 'Open')}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="dline">
                <span>{t('目标路径', 'Paths')}</span>
                <div className="dsamples">
                  {(item.roots.length > 0 ? item.roots : [item.path]).slice(0, 6).map((r, idx) => (
                    <code key={idx}>{r}</code>
                  ))}
                </div>
              </div>
            )}

            {!effectivelyReadOnly ? (
              <div className="dline">
                <span>{t('占用进程', 'Locked By')}</span>
                <span>
                  {loadingLocks
                    ? t('正在检测…', 'Checking…')
                    : locks === null
                      ? t('未检测', 'Not checked')
                      : locks.length > 0
                        ? locks.join(isEn ? ', ' : '、')
                        : t('无占用', 'None')}
                </span>
              </div>
            ) : null}

            <div className="dline">
              <span>{t('清理说明', 'Details')}</span>
              <span>{dispWhy}</span>
            </div>

            {dispGuide ? (
              <div className="deep-guide-box">
                <Icon name="shield" />
                <span>{dispGuide}</span>
              </div>
            ) : null}

            {item.samples && item.samples.length > 0 ? (
              <div className="dline">
                <span>{t('体积最大的文件', 'Largest Files')}</span>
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
                {t('打开所在文件夹', 'Open Folder')}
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
                  {t('前往软件卸载', 'Open Uninstaller')}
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
                  {unlocked ? t('恢复锁定保护', 'Re-lock Item') : t('仍要清理（解锁以勾选）', 'Unlock to Select')}
                </LiquidButton>
              ) : null}
              <LiquidButton
                variant="glass"
                size="sm"
                onClick={(e) => {
                  e.stopPropagation();
                  sendChat(
                    t(
                      `深度清理发现了「${item.name}」（应用：${item.appName}，盘符：${item.drive}，路径：${item.path}，体积：${metrics.sizeText}），请用大白话告诉我能不能删、删掉会有什么影响？`,
                      `Deep Clean found "${dispName}" (app: ${item.appName}, drive: ${item.drive}, path: ${item.path}, size: ${metrics.sizeText}). In plain English, is it safe to delete and what happens if I do?`,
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
                    void whitelistItem({
                      name: dispName,
                      path: item.path,
                      roots: item.roots,
                      itemId: item.id,
                    });
                  }}
                  title={t('将该目录加入路径白名单，后续扫描与清理均永久跳过', 'Add to whitelist to skip in future scans')}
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
  const { t } = useI18n();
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
          aria-label={t(`全选文件夹 ${group.folderName} 下的大文件`, `Select all large files in ${group.folderName}`)}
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
              {t(`共 ${group.items.length} 个大文件`, `${group.items.length} large files`)}
              {checkedCnt > 0
                ? t(` · 已选 ${checkedCnt} 个`, ` · ${checkedCnt} selected`)
                : t(' · 点击展开逐个挑选', ' · Click to expand')}
            </em>
          </div>
          <div className="hrow-path">{group.folderPath}</div>
        </div>

        <button
          type="button"
          className="mini-glass"
          onClick={(e) => {
            e.stopPropagation();
            api
              .openInExplorer(group.folderPath)
              .catch((err) => toast_(t(`打开失败：${String(err)}`, `Failed to open: ${String(err)}`)));
          }}
        >
          {t('打开目录', 'Open')}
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

export function DeepCleanView({ embedded = false }: { embedded?: boolean }) {
  const { t, isEn } = useI18n();
  const ageOptions = getAgeOptions(t);
  const {
    scan,
    checked,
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
    selectUnifiedSafeOnly,
    clearDeepChecked,
    clearUnifiedChecked,
    setDeepAgeDays,
    openDeepConfirm,
    cancelPlan,
    cancelClean,
    toast_,
  } = useStore(
    useShallow((s) => ({
      scan: s.scan,
      checked: s.checked,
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
      selectUnifiedSafeOnly: s.selectUnifiedSafeOnly,
      clearDeepChecked: s.clearDeepChecked,
      clearUnifiedChecked: s.clearUnifiedChecked,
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
          (it.parentGroup ?? '').toLowerCase().includes(q) ||
          (isEn &&
            (locDeepItemName(it, true).toLowerCase().includes(q) ||
              locDeepAppName(it.appName, true).toLowerCase().includes(q) ||
              locDeepItemWhy(it, true).toLowerCase().includes(q)));
        if (!hit) return false;
      }
      return true;
    });
  }, [deepScan, driveFilter, groupFilter, query, isEn]);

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
          folderName: leafOfWinPath(folderPath, isEn),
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
  }, [filteredItems, deepAgeDays, isEn]);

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

  const quickSelectedCount = useMemo(() => {
    if (!embedded || !scan) return 0;
    return getVisibleQuickItems(scan, deepScan).filter((it) => !!checked[it.id]).length;
  }, [embedded, scan, deepScan, checked]);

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
    <div className={embedded ? 'deep-view deep-embedded' : 'view-pad deep-view'}>
      {/* 顶部主控卡片（嵌入合一视图时由 TopBar 统一接管） */}
      {!embedded ? (
      <div className="view-head glass-card">
        <div className="view-head-copy">
          <h2>
            {t('深度清理', 'Deep Clean')}
            <span className="deep-safe-chip">
              <Icon name="shield" />
              {t('零管理员 · 聊天记录默认不勾，可按需清理', 'No Admin · Personal data unchecked by default')}
            </span>
          </h2>
          <p>
            {t(
              `跨全部本地磁盘（${(disks.length > 0 ? disks.map((d) => d.drive) : ['C:']).join(' / ')}）专项排查多账号微信/QQ 聊天记录与大图视频、大型软件缓存与 200 MB+ 大文件，按风险清晰分区，把清理选择权交给你。`,
              `Scans all local drives (${(disks.length > 0 ? disks.map((d) => d.drive) : ['C:']).join(' / ')}) for large app caches, chat media, duplicate installers, phone backups & 200 MB+ files in 4 clear safety tiers.`,
            )}
          </p>
        </div>
        <div className="view-head-acts">
          {planning ? (
            <LiquidButton variant="glass" size="sm" onClick={cancelPlan}>
              {t('取消核对', 'Cancel')}
            </LiquidButton>
          ) : null}
          {cleaning ? (
            <LiquidButton
              variant="danger"
              size="sm"
              disabled={cleanCancelling}
              onClick={cancelClean}
            >
              {cleanCancelling ? t('正在停止…', 'Stopping…') : t('停止清理', 'Stop')}
            </LiquidButton>
          ) : null}
          {deepScan && !busy ? (
            <LiquidButton variant="glass" size="sm" onClick={() => void startDeepScan()}>
              <Icon name="refresh" />
              {t('重新扫描', 'Rescan')}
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
                ? t('正在核对…', 'Verifying…')
                : cleaning
                  ? t('正在清理…', 'Cleaning…')
                  : t(`清理所选 (${fmtSize(selectedMb)})`, `Clean (${fmtSize(selectedMb)})`)}
            </LiquidButton>
          ) : (
            <LiquidButton
              variant="primary"
              size="sm"
              sheen={!busy}
              disabled={busy}
              onClick={() => void startDeepScan()}
            >
              {deepScanning
                ? t(`全盘扫描中 ${scanPct}%`, `Scanning ${scanPct}%`)
                : t('开始全盘深度扫描', 'Start Full-Drive Scan')}
            </LiquidButton>
          )}
        </div>
      </div>
      ) : null}

      {/* 核对中实时进度条 */}
      {!embedded && planning ? (
        <div className="deep-progress-card glass-card">
          <div className="deep-prog-head">
            <b>{t(`正在核对待清理文件：${planProgress?.itemName || '准备中'}`, `Verifying: ${planProgress?.itemName || 'Preparing'}`)}</b>
            <span>
              {planProgress && planProgress.totalItems > 0
                ? t(
                    `第 ${planProgress.doneItems} / ${planProgress.totalItems} 项 · 已统计 ${planProgress.files.toLocaleString()} 个文件（${fmtBytes(planProgress.bytes)}）`,
                    `${planProgress.doneItems} / ${planProgress.totalItems} · ${planProgress.files.toLocaleString()} files (${fmtBytes(planProgress.bytes)})`,
                  )
                : t('正在统计待清理文件…', 'Counting files…')}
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
      {!embedded && cleaning && cleanProgress ? (
        <div className="deep-progress-card glass-card">
          <div className="deep-prog-head">
            <b>{t(`正在执行安全清理：${cleanProgress.itemName || '处理中'}`, `Cleaning: ${cleanProgress.itemName || 'Working'}`)}</b>
            <span>
              {t(
                `已处理 ${cleanProgress.doneFiles.toLocaleString()} / ${Math.max(1, cleanProgress.totalFiles).toLocaleString()} 个文件 · 已释放 ${fmtBytes(cleanProgress.freedBytes)}`,
                `${cleanProgress.doneFiles.toLocaleString()} / ${Math.max(1, cleanProgress.totalFiles).toLocaleString()} files · Freed ${fmtBytes(cleanProgress.freedBytes)}`,
              )}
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
            <div className="deep-prog-sub">
              {t('当前文件：', 'Current: ')}
              {cleanProgress.currentFile}
            </div>
          ) : null}
        </div>
      ) : null}

      {/* 刚完成一次深度清理的反馈条 */}
      {!embedded && !cleaning && lastClean && (lastClean.deletedFiles > 0 || lastClean.cancelled || (lastClean.skippedRecycleLimit ?? 0) > 0) && deepScan ? (
        <div className="deep-done-banner glass-card">
          <Icon name={lastClean.cancelled ? 'warn' : 'check'} />
          <span>
            {lastClean.cancelled ? t('已中途停止清理：', 'Stopped: ') : t('刚刚', '')}
            {lastClean.deleteMode === 'recycle'
              ? t('已移入回收站', 'Moved to Recycle Bin ')
              : t('已彻底释放', 'Freed ')}{' '}
            <strong className="deep-done-size">{fmtBytes(lastClean.freedBytes)}</strong> (
            {t(`${lastClean.deletedFiles.toLocaleString()} 个文件`, `${lastClean.deletedFiles.toLocaleString()} files`)})
            {lastClean.cFreeBeforeGb !== undefined &&
            lastClean.cFreeAfterGb !== undefined &&
            lastClean.cFreeAfterGb - lastClean.cFreeBeforeGb >= 0.05
              ? t(
                  ` · C 盘可用空间 ${lastClean.cFreeBeforeGb} GB → ${lastClean.cFreeAfterGb} GB`,
                  ` · C: free ${lastClean.cFreeBeforeGb} GB → ${lastClean.cFreeAfterGb} GB`,
                )
              : ''}
            {lastClean.skippedRecycleLimit
              ? t(
                  ` · ${lastClean.skippedRecycleLimit} 个大文件超过回收站上限已安全保留（可改用彻底删除）`,
                  ` · ${lastClean.skippedRecycleLimit} large file(s) exceeded Recycle Bin limit (use Permanent Delete)`,
                )
              : lastClean.skippedCount
                ? t(
                    ` · 自动跳过 ${lastClean.skippedCount} 个受占或变动文件`,
                    ` · Skipped ${lastClean.skippedCount} locked/changed file(s)`,
                  )
                : ''}
          </span>
          {lastClean.deleteMode === 'recycle' && lastClean.deletedFiles > 0 ? (
            <LiquidButton
              variant="glass"
              size="sm"
              className="done-recycle-btn"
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
        </div>
      ) : null}

      {/* 错误条 */}
      {deepError ? <div className="errbar inline-err">{deepError}</div> : null}

      {/* 扫描中：嵌入模式采用紧凑阶段条（不挡上方已就绪常规结果），独立模式采用完整进度卡 */}
      {deepScanning ? (
        embedded ? (
          <div className="glass-card unified-phase2-bar">
            <span className="spin" />
            <div className="unified-phase2-copy">
              <b>
                {t(
                  `第 2 阶段 · 正在后台全盘深挖微信 / QQ / 旧安装包与大文件…（${scanPct}%）`,
                  `Phase 2 · Deep scanning all drives for chat media, installers & large files… (${scanPct}%)`,
                )}
              </b>
              <span>
                {isEn
                  ? `${deepProgress.done} / ${deepProgress.total} — you can already clean quick items above`
                  : `${deepProgress.name || '扫描各盘目录'}（上方常规项已可直接清理）`}
              </span>
            </div>
            <div className="meter unified-phase2-meter">
              <i style={{ width: `${Math.max(8, scanPct)}%` }} />
            </div>
          </div>
        ) : (
          <div className="glass-card deep-scanning-box">
            <span className="spin" />
            <b>
              {t(
                `正在全盘扫描应用缓存、多账号聊天媒体与各盘符大文件…（${deepProgress.done} / ${deepProgress.total}）`,
                `Scanning app caches, chat media & large files across all drives… (${deepProgress.done} / ${deepProgress.total})`,
              )}
            </b>
            <p>{isEn ? `${scanPct}%` : deepProgress.name || '准备中'}</p>
            <div className="meter" style={{ maxWidth: 360, width: '100%' }}>
              <i style={{ width: `${Math.max(8, scanPct)}%` }} />
            </div>
          </div>
        )
      ) : !deepScan ? (
        embedded ? null : (
        /* 空闲欢迎与安全承诺说明 */
        <>
          <div className="deep-pledge-grid">
            <HoloFoilCard maxDeg={2.4} className="glass-card deep-pledge-card">
              <div className="deep-pledge-ico">
                <Icon name="shield" />
              </div>
              <b>{t('四层分区 · 一键勾选建议项', '4 Safety Tiers · 1-Click Safe Select')}</b>
              <p>
                {t(
                  '把放心缓存、聊天图片视频、大文件与受保护数据彻底分开；点一下「一键勾选建议清理」即可选好所有纯缓存，不用逐个手点。',
                  'Cleanly separates safe caches, personal media, large files, and locked assets. Select all safe caches with one click.',
                )}
              </p>
            </HoloFoilCard>
            <HoloFoilCard maxDeg={2.4} className="glass-card deep-pledge-card">
              <div className="deep-pledge-ico">
                <Icon name="harddrive" />
              </div>
              <b>{t('多账号拆分 + 游戏本体硬保护', 'Multi-Account Split + Game Lock')}</b>
              <p>
                {t(
                  '多个微信/QQ 账号按实际占用拆分展示并列出最大文件；自动识别英雄联盟、穿越火线等游戏核心包并锁定保护，绝不误删游戏。',
                  'Splits multiple chat accounts by real size and auto-locks core game packages and VM images to prevent accidental deletion.',
                )}
              </p>
            </HoloFoilCard>
            <HoloFoilCard maxDeg={2.4} className="glass-card deep-pledge-card">
              <div className="deep-pledge-ico">
                <Icon name="undo" />
              </div>
              <b>{t('聊天记录与 AI 记忆按需自选', 'High-Impact Data Stays Your Choice')}</b>
              <p>
                {t(
                  '微信/QQ 文字聊天库、AI 项目记忆、大模型缓存全部默认不勾选并标红感叹号明示后果；删不删由你拍板，确认窗可一键改移入回收站。',
                  'Chat databases, phone backups, AI histories, and LLM weights are never auto-checked and always show a red ! warning.',
                )}
              </p>
            </HoloFoilCard>
          </div>

          <div className="glass-sheet deep-idle-preview">
            <div className="deep-idle-row">
              <b>{t('即将扫描的本地固定磁盘', 'Fixed Local Drives to Scan')}</b>
              <div className="deep-drive-chips">
                {disks.map((d) => {
                  const pct = d.totalGb > 0 ? Math.round((d.usedGb / d.totalGb) * 100) : 0;
                  return (
                    <span className="deep-drive-chip" key={d.drive}>
                      <b>{d.drive}</b>{' '}
                      {t(`${pct}% 已用 · 剩余 ${d.freeGb} GB`, `${pct}% used · ${d.freeGb} GB free`)}
                    </span>
                  );
                })}
              </div>
            </div>
            <div className="deep-idle-row">
              <b>{t('与左侧「一键清理」有什么区别？', 'How is this different from Quick Clean?')}</b>
              <span>
                {t(
                  '「一键清理」适合平时 3 秒顺手清系统临时文件、回收站与常见缓存；「深度清理」会跨 C/D/E 全盘深挖多账号微信/QQ 聊天文件、iPhone/华为手机备份、剪映/WPS/音视频大缓存与各盘符 200 MB+ 大文件（提示：桌面、下载文件夹与微信默认保存位置都在 C 盘）。',
                  'Quick Clean clears everyday temp files and browser caches in 3 seconds. Deep Clean scans every drive for heavy app caches, chat media, phone backups, duplicate installers, and 200 MB+ files.',
                )}
              </span>
            </div>
          </div>
        </>
        )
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
                <b>{t('全部盘符', 'All Drives')}</b>
                <span>{t(`${visibleDriveCards.length} 块磁盘`, `${visibleDriveCards.length} drives`)}</span>
              </div>
              <div className="deep-dc-val">{fmtSize(deepScan.totalCleanableMb)}</div>
              <div className="deep-dc-sub">
                {t(
                  `建议缓存 ${fmtSize(deepScan.safeCacheMb)} · 媒体 ${fmtSize(deepScan.chatMediaMb)}`,
                  `Caches ${fmtSize(deepScan.safeCacheMb)} · Media ${fmtSize(deepScan.chatMediaMb)}`,
                )}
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
                    <b>{isEn ? `Drive ${d.drive}` : `${d.drive.replace(/:$/, '')} 盘`}</b>
                    <span>{t(`剩 ${d.freeGb} GB`, `${d.freeGb} GB free`)}</span>
                  </div>
                  <div className="deep-dc-val">
                    {d.cleanableMb > 0 ? fmtSize(d.cleanableMb) : t('很干净', 'Clean')}
                  </div>
                  <div className="meter" style={{ margin: '4px 0 3px' }}>
                    <i className={pct > 85 ? 'warn' : ''} style={{ width: `${pct.toFixed(1)}%` }} />
                  </div>
                  <div className="deep-dc-sub">
                    {t(`${d.itemCount} 项发现`, `${d.itemCount} items`)}
                    {d.protectedDbMb > 0
                      ? t(` · 已保护 ${fmtSize(d.protectedDbMb)}`, ` · Locked ${fmtSize(d.protectedDbMb)}`)
                      : ''}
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
                <span>{t('全部', 'All')}</span>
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
                    <span>{locDeepGroupName(g.id, g.name, isEn)}</span>
                    <em>{g.cleanableMb > 0 ? fmtSize(g.cleanableMb) : t('已保护', 'Locked')}</em>
                  </button>
                ))}
            </div>

            <div className="deep-subbar">
              <div className="search-pill glass-card deep-search">
                <Icon name="search" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder={t('搜索应用、目录或文件名…', 'Search app, folder, or file name…')}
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
                    title={t(
                      '按文件修改时间筛选聊天图片/视频/接收文件及 AI 历史会话记忆（不影响纯运行缓存）',
                      'Filter chat media and AI session history by file age (does not affect pure caches)',
                    )}
                  >
                    <span className="deep-ctrl-lbl">{t('时间筛选', 'Age')}</span>
                    <LiquidSegmented
                      height={30}
                      value={String(deepAgeDays) as '0' | '90' | '180' | '365'}
                      onChange={(v) => setDeepAgeDays(Number(v) as DeepAgeFilter)}
                      options={ageOptions}
                    />
                  </div>
                </div>
              ) : null}
            </div>

            <div className="deep-action-bar">
              <div className="deep-sel-summary">
                <span>
                  {t('已勾选 ', 'Selected ')}
                  <b>{selectedCount}</b>
                  {t(' 项，预计释放', ' items · Est. free')}
                </span>
                <strong className={`deep-sel-size ${selectedMb > 0 ? 'has-val' : ''}`}>
                  {fmtSize(selectedMb)}
                </strong>
                {hasChatMediaSelected && deepAgeDays > 0 ? (
                  <span className="deep-age-badge">
                    {t(`媒体/会话仅清 ${deepAgeDays} 天前`, `Media/AI >${deepAgeDays}d only`)}
                  </span>
                ) : null}
                {deleteMode === 'recycle' ? (
                  <span className="deep-recycle-badge">{t('移入回收站', 'Recycle Bin')}</span>
                ) : null}
              </div>
              <div className="sec-acts">
                {activeTierKeys.length > 1 && !hasSearch ? (
                  <button
                    type="button"
                    className="link-btn"
                    onClick={() => setAllTiersCollapsed(!allTiersCollapsed)}
                  >
                    {allTiersCollapsed ? t('展开全部分区', 'Expand All') : t('折叠全部分区', 'Collapse All')}
                  </button>
                ) : null}
                {recommendedTotalCount > 0 ? (
                  <button
                    type="button"
                    className={`deep-rec-btn ${allRecommendedChecked ? 'done' : ''}`}
                    disabled={busy}
                    onClick={() =>
                      embedded ? selectUnifiedSafeOnly(driveFilter) : selectDeepSafeOnly(driveFilter)
                    }
                    title={t(
                      '一键勾选当前盘符范围内全部可安全自动重建的软件缓存（不会勾选聊天记录、网页离线数据与大文件）',
                      'Select all safe re-creatable caches in the current drive scope (never selects chat/site data or big files)',
                    )}
                  >
                    <Icon name={allRecommendedChecked ? 'check' : 'spark'} />
                    <span>
                      {allRecommendedChecked
                        ? t(
                            `已选${driveFilter === 'ALL' ? '全部' : ` ${driveFilter.replace(/:$/, '')} 盘`}建议缓存 (${recommendedTotalCount})`,
                            `Safe Caches Selected (${recommendedTotalCount})`,
                          )
                        : t(
                            `一键勾选${driveFilter === 'ALL' ? '' : ` ${driveFilter.replace(/:$/, '')} 盘`}建议清理 (${recommendedTotalCount})`,
                            `Select Safe Caches (${recommendedTotalCount})`,
                          )}
                    </span>
                  </button>
                ) : null}
                {selectedCount > 0 || (embedded && quickSelectedCount > 0) ? (
                  <button
                    type="button"
                    className="link-btn"
                    disabled={busy}
                    onClick={embedded ? clearUnifiedChecked : clearDeepChecked}
                  >
                    {t('清空勾选', 'Clear')}
                  </button>
                ) : null}
              </div>
            </div>
          </div>

          {/* 3. 四层风险分区列表 */}
          {filteredItems.length === 0 ? (
            <div className="empty-sheet glass-sheet">
              <b>{t('当前筛选条件下没有发现条目', 'No matching items')}</b>
              <p>
                {t(
                  '可以切换顶部盘符或软件分类，或者清空搜索词查看全部扫描结果。',
                  'Try switching drives, categories, or clearing the search box.',
                )}
              </p>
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
                          <h3>{t('安全与建议缓存', 'Safe & Suggested Caches')}</h3>
                          <span className="deep-tier-meta">
                            {fmtSize(cacheTotalMb)} · {t(`共 ${cacheItems.length} 项`, `${cacheItems.length} items`)}
                          </span>
                          {cacheCheckedStats.count > 0 ? (
                            <span className="deep-tier-sel-pill">
                              {t(`已选 ${cacheCheckedStats.count} 项`, `${cacheCheckedStats.count} selected`)} ·{' '}
                              {fmtSize(cacheCheckedStats.mb)}
                            </span>
                          ) : null}
                        </div>
                        <span className="deep-tier-desc">
                          {t(
                            '纯运行缓存，清理后不影响聊天记录、账号登录与个人文件',
                            'Pure runtime caches — safe to remove without affecting chats, logins, or personal files',
                          )}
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
                            ? t('取消本区全选', 'Deselect Section')
                            : t(`全选本区缓存 (${cacheItems.length})`, `Select All (${cacheItems.length})`)}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="deep-tier-fold-btn"
                        onClick={() => toggleTier('cache')}
                      >
                        {isCacheOpen ? t('收起', 'Hide') : t('展开', 'Show')}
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
                          <h3>{t('聊天记录、AI 记忆与个人数据', 'Chat Media, AI History & Personal Data')}</h3>
                          <span className="deep-tier-meta">
                            {fmtSize(mediaTotalMb)}
                            {deepAgeDays > 0
                              ? t(`（媒体/会话仅计 ${deepAgeDays} 天前）`, ` (>${deepAgeDays}d only)`)
                              : ''}{' '}
                            · {t(`共 ${mediaItems.length} 项`, `${mediaItems.length} items`)}
                          </span>
                          {mediaCheckedStats.count > 0 ? (
                            <span className="deep-tier-sel-pill">
                              {t(`已选 ${mediaCheckedStats.count} 项`, `${mediaCheckedStats.count} selected`)} ·{' '}
                              {fmtSize(mediaCheckedStats.mb)}
                            </span>
                          ) : null}
                        </div>
                        <span className="deep-tier-desc">
                          {t(
                            '默认均不勾选；红叹号项（文字聊天库、手机整机备份、AI 记忆、大模型权重）需手动逐项勾选，不会被批量全选带走',
                            'Unchecked by default. Red ! items (chat DBs, phone backups, AI history, LLM weights) are never bulk-selected.',
                          )}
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
                            ? t('取消媒体全选', 'Deselect Media')
                            : t(`全选聊天媒体 (${mediaSelectableIds.length})`, `Select Media (${mediaSelectableIds.length})`)}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="deep-tier-fold-btn"
                        onClick={() => toggleTier('media')}
                      >
                        {isMediaOpen ? t('收起', 'Hide') : t('展开', 'Show')}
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
                          <h3>{t('旧安装包与全盘大文件', 'Old Installers & Large Files')}</h3>
                          <span className="deep-tier-meta">
                            {fmtSize(bigTotalMb)} ·{' '}
                            {t(
                              `${bigFolderGroups.length} 个文件夹共 ${bigItems.length} 个文件`,
                              `${bigFolderGroups.length} folders · ${bigItems.length} files`,
                            )}
                          </span>
                          {bigCheckedStats.count > 0 ? (
                            <span className="deep-tier-sel-pill">
                              {t(`已选 ${bigCheckedStats.count} 项`, `${bigCheckedStats.count} selected`)} ·{' '}
                              {fmtSize(bigCheckedStats.mb)}
                            </span>
                          ) : null}
                        </div>
                        <span className="deep-tier-desc">
                          {t(
                            '按文件夹归组 · 游戏核心包已自动排除并锁定保护',
                            'Grouped by folder · Core game packages are automatically locked',
                          )}
                        </span>
                      </div>
                    </div>
                    <div className="sec-acts" onClick={(e) => e.stopPropagation()}>
                      <button
                        type="button"
                        className="deep-tier-fold-btn"
                        onClick={() => toggleTier('big')}
                      >
                        {isBigOpen ? t('收起', 'Hide') : t('展开', 'Show')}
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
                      {t(
                        `默认锁定防误删 ${protectedItems.length} 项游戏核心包与虚拟磁盘（共 ${fmtSize(protectedTotalMb)} · 建议走软件卸载，如确需清理可展开手动解锁）`,
                        `${protectedItems.length} locked game package(s) & virtual disks (${fmtSize(protectedTotalMb)} — expand to inspect or unlock)`,
                      )}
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
            {t(
              '安全提示：微信/QQ/企微文字聊天记录与媒体默认不勾选，你可以按账号自行决定是否清理（清理前建议先退出对应软件）；游戏核心包与虚拟磁盘默认锁定防误删，确有残留时可展开手动解锁。',
              'Safety note: Chat databases and media are unchecked by default (exit chat apps before cleaning). Game assets and VM images are locked by default.',
            )}
          </div>
        </>
      )}
      <ItemContextMenu menu={ctxMenu} onClose={() => setCtxMenu(null)} />
    </div>
  );
}
