import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { dateLocale, useI18n } from '../lib/i18n';
import { locAppCategory, locAppReason } from '../lib/localizeData';
import { normalizeTheme, SKINS } from '../lib/skins';
import { resolveActiveProvider, useStore } from '../state/store';
import type { AppInfo } from '../types';
import { AppResidualCard } from './AppResidualCard';
import { Icon } from './Icons';
import { LiquidButton } from './LiquidKit';

type AppCategoryFilter = 'all' | 'c_drive' | 'game' | 'social' | 'media' | 'dev' | 'tool' | 'system';

function getAppCatMeta(t: (zh: string, en: string) => string): { id: AppCategoryFilter; label: string }[] {
  return [
    { id: 'all', label: t('全部软件', 'All Apps') },
    { id: 'c_drive', label: t('仅看 C 盘', 'C: Drive') },
    { id: 'game', label: t('游戏', 'Games') },
    { id: 'social', label: t('社交与办公', 'Chat & Office') },
    { id: 'media', label: t('浏览器与影音', 'Media') },
    { id: 'dev', label: t('开发与 AI', 'Dev & AI') },
    { id: 'tool', label: t('工具软件', 'Utilities') },
    { id: 'system', label: t('系统与运行库', 'System') },
  ];
}

function monogramOf(name: string): string {
  const src = (name || '?').trim();
  const ch = Array.from(src).find((c) => /[\p{L}\p{N}]/u.test(c)) ?? src[0] ?? '?';
  return ch.toUpperCase();
}

function hashColor(name: string, palette: string[]): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return palette[h % palette.length] || 'var(--w-accent)';
}

function LocalAppAvatar({ iconData, name, bg }: { iconData?: string; name: string; bg: string }) {
  if (iconData) {
    return (
      <span className="boost-ico img app-list-ico" aria-hidden="true">
        <img src={iconData} alt="" loading="lazy" />
      </span>
    );
  }
  return (
    <span className="boost-ico app-list-ico" style={{ background: bg }} aria-hidden="true">
      {monogramOf(name)}
    </span>
  );
}

export function AppsView() {
  const { t, isEn } = useI18n();
  const appCatMeta = getAppCatMeta(t);
  const apps = useStore((s) => s.apps);
  const theme = useStore((s) => s.theme);
  const refreshApps = useStore((s) => s.refreshApps);
  const sendChat = useStore((s) => s.sendChat);
  const toast_ = useStore((s) => s.toast_);
  const settings = useStore((s) => s.settings);
  const agents = useStore((s) => s.agents);
  const aiConnected = resolveActiveProvider(settings, agents).connected;
  const palette = SKINS[normalizeTheme(theme)].treePalette;

  const [filter, setFilter] = useState<AppCategoryFilter>('all');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [measured, setMeasured] = useState<
    Record<string, { sizeText: string; sizeMb: number; files: number }>
  >({});
  const [measuringMap, setMeasuringMap] = useState<Record<string, boolean>>({});
  const autoMeasuredRef = useRef<Set<string>>(new Set());

  const [uninstallTarget, setUninstallTarget] = useState<AppInfo | null>(null);
  const [uninstalling, setUninstalling] = useState(false);
  const [uninstallErr, setUninstallErr] = useState('');
  const [lastUninstalled, setLastUninstalled] = useState<AppInfo | null>(null);
  const [detailApp, setDetailApp] = useState<AppInfo | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ app: AppInfo; left: number; top: number } | null>(null);
  const [showAllApps, setShowAllApps] = useState(false);

  const reload = () => {
    setLoading(true);
    refreshApps().finally(() => setLoading(false));
  };

  useEffect(() => {
    setLoading(true);
    refreshApps().finally(() => setLoading(false));
  }, [refreshApps]);

  // 启动官方卸载向导后，当用户切回 Cleara 主窗时自动静默刷新列表
  useEffect(() => {
    if (!lastUninstalled) return;
    const onFocus = () => {
      void refreshApps();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [lastUninstalled, refreshApps]);

  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCtxMenu(null);
    };
    window.addEventListener('click', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [ctxMenu]);

  useEffect(() => {
    if (!detailApp && !uninstallTarget) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (uninstallTarget && !uninstalling) {
        setUninstallTarget(null);
        setUninstallErr('');
      } else if (detailApp) {
        setDetailApp(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [detailApp, uninstallTarget, uninstalling]);

  useEffect(() => {
    setShowAllApps(false);
  }, [filter, query]);

  const openSystemAppsFor = async (name: string) => {
    try {
      await navigator.clipboard.writeText(name);
    } catch {
      /* ignore */
    }
    api
      .openSystemTool('installed_apps')
      .then(() =>
        toast_(
          t(
            `已复制「${name}」，在打开的系统应用页粘贴搜索即可卸载`,
            `Copied "${name}" — paste in Windows Installed Apps to uninstall`,
          ),
        ),
      )
      .catch((e) => toast_(String(e)));
  };

  const openAppCtx = (e: React.MouseEvent, app: AppInfo) => {
    e.preventDefault();
    e.stopPropagation();
    const pad = 8;
    setCtxMenu({
      app,
      left: Math.max(pad, Math.min(e.clientX, window.innerWidth - 250 - pad)),
      top: Math.max(pad, Math.min(e.clientY, window.innerHeight - 280 - pad)),
    });
  };

  const catCounts = useMemo(() => {
    const map: Record<AppCategoryFilter, number> = {
      all: apps.length,
      c_drive: 0,
      game: 0,
      social: 0,
      media: 0,
      dev: 0,
      tool: 0,
      system: 0,
    };
    for (const a of apps) {
      if (a.drive.toUpperCase() === 'C:' || a.location.toUpperCase().startsWith('C:\\')) {
        map.c_drive += 1;
      }
      const cat = (a.category || (a.source === 'steam' || a.source === 'epic' ? 'game' : 'tool')) as AppCategoryFilter;
      if (cat in map) map[cat] += 1;
      else map.tool += 1;
    }
    return map;
  }, [apps]);

  const visibleApps = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = apps.filter((a) => {
      const appCat = a.category || (a.source === 'steam' || a.source === 'epic' ? 'game' : 'tool');
      if (filter === 'c_drive') {
        if (!(a.drive.toUpperCase() === 'C:' || a.location.toUpperCase().startsWith('C:\\'))) {
          return false;
        }
      } else if (filter !== 'all' && appCat !== filter) {
        return false;
      }
      if (
        q &&
        !a.name.toLowerCase().includes(q) &&
        !a.publisher.toLowerCase().includes(q) &&
        !a.location.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
    return filtered.slice().sort((a, b) => {
      const sa = (a.location ? measured[a.location]?.sizeMb : undefined) ?? a.sizeMb;
      const sb = (b.location ? measured[b.location]?.sizeMb : undefined) ?? b.sizeMb;
      if (sb !== sa) return sb - sa;
      return a.name.localeCompare(b.name, dateLocale());
    });
  }, [apps, filter, measured, query]);

  const confirmUninstall = async () => {
    if (!uninstallTarget || uninstalling) return;
    setUninstalling(true);
    setUninstallErr('');
    try {
      const msg = await api.uninstallApp(uninstallTarget.id);
      toast_(isEn ? `Launched official uninstaller for ${uninstallTarget.name}` : msg);
      setLastUninstalled(uninstallTarget);
      setUninstallTarget(null);
      setUninstallErr('');
    } catch (e) {
      const errMsg = String(e);
      setUninstallErr(errMsg);
      toast_(t(`无法卸载：${errMsg}`, `Uninstall failed: ${errMsg}`));
    } finally {
      setUninstalling(false);
    }
  };

  const measureLocation = useCallback(
    async (loc: string, silent = false) => {
      if (!loc) return;
      setMeasuringMap((prev) => (prev[loc] ? prev : { ...prev, [loc]: true }));
      try {
        const m = await api.measureDir(loc);
        setMeasured((prev) => ({
          ...prev,
          [loc]: { sizeText: m.sizeText, sizeMb: m.sizeMb, files: m.files },
        }));
      } catch (e) {
        if (!silent) {
          const raw = String(e);
          if (raw.includes('目录不存在') || raw.includes('路径不存在')) {
            toast_(
              t(
                '安装目录不存在（可能所在磁盘未连接或软件已被手动移除）',
                'Install folder not found (drive offline or already removed)',
              ),
            );
          } else {
            toast_(t(`测算失败：${raw}`, `Measure failed: ${raw}`));
          }
        }
      } finally {
        setMeasuringMap((prev) => {
          if (!prev[loc]) return prev;
          const next = { ...prev };
          delete next[loc];
          return next;
        });
      }
    },
    [toast_],
  );

  const measureApp = (a: AppInfo) => {
    if (!a.location || measuringMap[a.location]) return;
    void measureLocation(a.location, false);
  };

  // 自动低并发补测未登记体积（0 MB）的常见软件目录，省去小白逐个手点「测大小」
  useEffect(() => {
    const candidates: string[] = [];
    for (const a of apps) {
      if (a.sizeMb === 0 && a.location && !autoMeasuredRef.current.has(a.location)) {
        autoMeasuredRef.current.add(a.location);
        candidates.push(a.location);
        if (candidates.length >= 24) break;
      }
    }
    if (candidates.length === 0) return;
    let cancelled = false;
    let cursor = 0;
    const worker = async () => {
      while (!cancelled && cursor < candidates.length) {
        const loc = candidates[cursor++];
        if (!loc) break;
        await measureLocation(loc, true);
      }
    };
    void Promise.all([worker(), worker()]);
    return () => {
      cancelled = true;
    };
  }, [apps, measureLocation]);

  return (
    <div className="view-pad">
      <div className="view-head glass-card">
        <div className="view-head-copy">
          <h2>
            {t('软件卸载', 'App Uninstaller')}
            <span className="view-stat">{t(`共 ${apps.length} 款软件`, `${apps.length} apps`)}</span>
          </h2>
          <p>
            {t(
              '一键调起软件自带的官方卸载向导安全卸载不用的应用，不强删系统文件也不破坏注册表。',
              'Launches each app’s official uninstaller safely and scans leftover folders afterward.',
            )}
          </p>
        </div>
        <div className="view-head-acts">
          <LiquidButton
            variant="glass"
            size="sm"
            onClick={() =>
              api
                .openSystemTool('installed_apps')
                .then((m) => toast_(isEn ? 'Opened Windows Installed Apps' : m))
                .catch((e) => toast_(String(e)))
            }
          >
            <Icon name="external" />
            {t('系统应用页', 'Windows Apps')}
          </LiquidButton>
          <LiquidButton variant="glass" size="sm" disabled={loading} onClick={reload}>
            <Icon name="refresh" />
            {loading ? t('刷新中…', 'Refreshing…') : t('刷新', 'Refresh')}
          </LiquidButton>
        </div>
      </div>

      {lastUninstalled ? (
        <AppResidualCard
          app={lastUninstalled}
          apps={apps}
          onReloadApps={reload}
          onDismiss={() => setLastUninstalled(null)}
        />
      ) : null}

      <div className="glass-card filter-bar-card">
        <div className="deep-group-pills">
          {appCatMeta
            .filter((c) => c.id === 'all' || catCounts[c.id] > 0)
            .map((c) => (
              <button
                key={c.id}
                type="button"
                className={`deep-gpill ${filter === c.id ? 'on' : ''}`}
                onClick={() => setFilter(c.id)}
              >
                <span>{c.label}</span>
                <em>{catCounts[c.id]}</em>
              </button>
            ))}
        </div>
        <div className="search-pill glass-card">
          <Icon name="search" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('搜索软件名称、厂商或安装位置…', 'Search app name, publisher, or folder…')}
          />
          {query ? (
            <button type="button" className="boost-clr" onClick={() => setQuery('')}>
              <Icon name="close" />
            </button>
          ) : null}
        </div>
      </div>

      {loading && apps.length === 0 ? (
        <div className="empty-glass glass-card">
          <span className="spin" />
          <b>{t('正在读取已安装软件列表…', 'Loading installed applications…')}</b>
        </div>
      ) : visibleApps.length === 0 ? (
        <div className="empty-glass glass-card">
          <b>{t('没有找到匹配的软件', 'No matching applications')}</b>
          <p>{t('可以清空搜索词，或切回「全部软件」查看。', 'Clear your search or switch back to All Apps.')}</p>
        </div>
      ) : (
        <div className="glass-sheet">
          {(showAllApps ? visibleApps : visibleApps.slice(0, 120)).map((a) => {
            const m = a.location ? measured[a.location] : undefined;
            const sizeText = m ? m.sizeText : a.sizeText === '未知' && isEn ? 'Unknown' : a.sizeText;
            const driveLabel = a.drive ? (isEn ? a.drive : `${a.drive.replace(/:$/, '')} 盘`) : '';
            const appCat = a.category || (a.source === 'steam' || a.source === 'epic' ? 'game' : 'tool');
            const catLabel = locAppCategory(appCat, isEn);
            const metaLine = [a.publisher, a.version ? `v${a.version}` : '', driveLabel]
              .filter(Boolean)
              .join(' · ');
            const subDetail = m
              ? t(`实测 ${m.files.toLocaleString()} 个文件`, `${m.files.toLocaleString()} files measured`)
              : !a.location
                ? locAppReason(a, isEn)
                : a.estimated && a.sizeMb > 0
                  ? t('系统登记估算', 'Estimated')
                  : '';
            return (
              <div
                className="sheet-item"
                key={a.id || `${a.name}-${a.location}`}
                onContextMenu={(e) => openAppCtx(e, a)}
              >
                <div
                  className="app-line"
                  title={t(
                    '右键可打开安装目录、实测真实大小、查残留或复制路径',
                    'Right-click to open folder, measure real size, or copy path',
                  )}
                >
                  <LocalAppAvatar
                    iconData={a.iconData}
                    name={a.name}
                    bg={hashColor(a.name, palette)}
                  />
                  <div className="app-row-main">
                    <div className="app-row-title">
                      <b>{a.name}</b>
                      {a.source === 'steam' || a.source === 'epic' ? (
                        <em className="pill-accent">{a.source.toUpperCase()}</em>
                      ) : catLabel ? (
                        <em className={appCat === 'system' ? 'pill-warn' : 'pill-muted'}>{catLabel}</em>
                      ) : null}
                      {a.drive.toUpperCase() === 'C:' ? (
                        <em className="pill-muted">{isEn ? 'C:' : 'C 盘'}</em>
                      ) : null}
                    </div>
                    {metaLine || subDetail ? (
                      <div className="app-row-why">
                        {[metaLine, subDetail].filter(Boolean).join(' · ')}
                      </div>
                    ) : null}
                    {a.location ? (
                      <div className="app-row-path" title={a.location}>
                        {a.location}
                      </div>
                    ) : null}
                  </div>
                  <div className="app-row-right horizontal">
                    <span
                      className="app-row-size"
                      title={
                        !m && a.estimated && a.sizeMb > 0
                          ? t(
                              '系统注册表估算值，点击右键「实测文件夹大小」可查看硬盘真实占用',
                              'Registry estimate — right-click "Measure Size" for exact disk usage',
                            )
                          : undefined
                      }
                    >
                      {sizeText}
                    </span>
                    <div className="app-row-btns">
                      {a.location && !m && a.sizeMb === 0 ? (
                        <button
                          type="button"
                          className="mini-glass"
                          disabled={!!measuringMap[a.location]}
                          onClick={() => measureApp(a)}
                        >
                          {measuringMap[a.location] ? t('测算中…', 'Sizing…') : t('测大小', 'Size')}
                        </button>
                      ) : null}
                      {aiConnected ? (
                        <button
                          type="button"
                          className="mini-glass"
                          onClick={() =>
                            sendChat(
                              t(
                                `我电脑里装了「${a.name}」（${a.publisher || '未知厂商'}，约 ${sizeText}），它是干什么用的？平时不用可以安全卸载吗？`,
                                `I have "${a.name}" (${a.publisher || 'unknown publisher'}, ~${sizeText}) installed. What is it for, and is it safe to uninstall?`,
                              ),
                            )
                          }
                          title={t('问问 AI 这个软件有没有用', 'Ask AI about this app')}
                        >
                          {t('问 AI', 'Ask AI')}
                        </button>
                      ) : null}
                      {a.canUninstall ? (
                        <LiquidButton
                          variant="danger"
                          size="sm"
                          disabled={uninstalling}
                          onClick={() => setUninstallTarget(a)}
                        >
                          {t('卸载', 'Uninstall')}
                        </LiquidButton>
                      ) : (
                        <button
                          type="button"
                          className="mini-glass"
                          disabled={uninstalling}
                          onClick={() => openSystemAppsFor(a.name)}
                          title={a.uninstallHint || t('在 Windows「已安装的应用」中查看并卸载', 'Manage in Windows Installed Apps')}
                        >
                          {t('系统卸载', 'Win Apps')}
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
          {!showAllApps && visibleApps.length > 120 ? (
            <div className="sheet-item" style={{ justifyContent: 'center', padding: '10px 14px' }}>
              <button
                type="button"
                className="mini-glass"
                onClick={() => setShowAllApps(true)}
              >
                {t(
                  `展开全部 ${visibleApps.length} 款软件（还有 ${visibleApps.length - 120} 款）`,
                  `Show all ${visibleApps.length} apps (+${visibleApps.length - 120} more)`,
                )}
              </button>
            </div>
          ) : null}
        </div>
      )}

      {uninstallTarget ? (
        <div
          className="sheet on"
          onClick={() => {
            if (!uninstalling) {
              setUninstallTarget(null);
              setUninstallErr('');
            }
          }}
        >
          <div
            className="panel popover-surface"
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
          >
            <h3>{t(`卸载「${uninstallTarget.name}」`, `Uninstall "${uninstallTarget.name}"`)}</h3>
            <div className="sub">
              {[
                uninstallTarget.publisher,
                uninstallTarget.sizeText !== '未知' ? `~${uninstallTarget.sizeText}` : '',
              ]
                .filter(Boolean)
                .join(' · ') || t('已安装软件', 'Installed application')}
            </div>
            <ul className="sheet-list">
              <li>
                <Icon name="check" />
                <span>
                  {!isEn && uninstallTarget.uninstallHint
                    ? uninstallTarget.uninstallHint
                    : t(
                        '将启动该软件自带的官方卸载向导，安全卸载不强删系统文件。',
                        'Launches the app’s official uninstaller without force-deleting system files.',
                      )}
                </span>
              </li>
              <li>
                <Icon name="shield" />
                <span>
                  {t(
                    '卸载过程中如弹出系统确认框，按提示操作即可；如不想卸可直接取消。',
                    'Follow the official uninstaller wizard. Afterward, Cleara can scan for leftover folders.',
                  )}
                </span>
              </li>
            </ul>
            {uninstallErr ? <div className="errbar">{uninstallErr}</div> : null}
            <div className="row2" style={{ flexWrap: 'wrap' }}>
              <LiquidButton
                variant="glass"
                disabled={uninstalling}
                onClick={() => {
                  setUninstallTarget(null);
                  setUninstallErr('');
                }}
              >
                {t('取消', 'Cancel')}
              </LiquidButton>
              {uninstallErr ? (
                <LiquidButton
                  variant="glass"
                  disabled={uninstalling}
                  onClick={() => {
                    const nm = uninstallTarget.name;
                    setUninstallTarget(null);
                    setUninstallErr('');
                    void openSystemAppsFor(nm);
                  }}
                >
                  {t('打开系统应用页卸载', 'Open Windows Apps')}
                </LiquidButton>
              ) : null}
              <LiquidButton variant="danger" disabled={uninstalling} onClick={confirmUninstall}>
                {uninstalling ? t('正在启动…', 'Launching…') : t('启动官方卸载', 'Launch Uninstaller')}
              </LiquidButton>
            </div>
          </div>
        </div>
      ) : null}

      {detailApp ? (
        <div className="sheet on" onClick={() => setDetailApp(null)}>
          <div
            className="panel popover-surface"
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
          >
            <h3>{detailApp.name}</h3>
            <div className="sub">
              {[detailApp.publisher, detailApp.version ? `v${detailApp.version}` : '']
                .filter(Boolean)
                .join(' · ') || t('已安装软件', 'Installed application')}
            </div>
            <div className="rec-paths">
              <div>
                <span>{t('安装位置', 'Install Location')}</span>
                <code>{detailApp.location || t('未登记', 'Not registered')}</code>
              </div>
              <div>
                <span>{t('估计大小', 'Size')}</span>
                <code>
                  {detailApp.location && measured[detailApp.location]
                    ? measured[detailApp.location].sizeText
                    : detailApp.sizeText === '未知' && isEn
                      ? 'Unknown'
                      : detailApp.sizeText}
                </code>
              </div>
              <div>
                <span>{t('登记来源', 'Source')}</span>
                <code>{detailApp.source}</code>
              </div>
            </div>
            <div className="row2">
              {detailApp.location ? (
                <LiquidButton
                  variant="glass"
                  onClick={() =>
                    api.openInExplorer(detailApp.location).catch((e) => toast_(String(e)))
                  }
                >
                  {t('打开文件夹', 'Open Folder')}
                </LiquidButton>
              ) : null}
              <LiquidButton variant="primary" onClick={() => setDetailApp(null)}>
                {t('关闭', 'Close')}
              </LiquidButton>
            </div>
          </div>
        </div>
      ) : null}

      {ctxMenu ? (
        <div
          className="ctx-menu"
          role="menu"
          style={{ left: ctxMenu.left, top: ctxMenu.top }}
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            role="menuitem"
            className="ctx-item"
            onClick={() => {
              const app = ctxMenu.app;
              setCtxMenu(null);
              setDetailApp(app);
            }}
          >
            <Icon name="info" />
            <span>{t('查看软件详情', 'App Details')}</span>
          </button>
          {ctxMenu.app.location ? (
            <>
              <button
                type="button"
                role="menuitem"
                className="ctx-item"
                onClick={() => {
                  const p = ctxMenu.app.location;
                  setCtxMenu(null);
                  api.openInExplorer(p).catch((e) => toast_(String(e)));
                }}
              >
                <Icon name="folder" />
                <span>{t('打开安装目录', 'Open Install Folder')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="ctx-item"
                onClick={() => {
                  const p = ctxMenu.app.location;
                  setCtxMenu(null);
                  navigator.clipboard
                    .writeText(p)
                    .then(() => toast_(t('已复制安装路径', 'Path copied')))
                    .catch(() => toast_(t('复制失败', 'Copy failed')));
                }}
              >
                <Icon name="copy" />
                <span>{t('复制安装路径', 'Copy Install Path')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="ctx-item"
                onClick={() => {
                  const app = ctxMenu.app;
                  setCtxMenu(null);
                  void measureApp(app);
                }}
              >
                <Icon name="harddrive" />
                <span>{t('实测文件夹大小', 'Measure Folder Size')}</span>
              </button>
            </>
          ) : null}
          <div className="ctx-sep" />
          <button
            type="button"
            role="menuitem"
            className="ctx-item"
            onClick={() => {
              const a = ctxMenu.app;
              setCtxMenu(null);
              sendChat(
                t(
                  `请帮我查一下「${a.name}」（厂商：${a.publisher || '未知'}）在 C 盘 AppData 和用户目录里占了多少缓存或数据，哪些能安全清理放到左侧「AI 推荐」？`,
                  `Check how much cache/data "${a.name}" (${a.publisher || 'unknown'}) uses under C: AppData and my user profile, and add safe caches to AI Picks.`,
                ),
              );
            }}
          >
            <Icon name="search" />
            <span>{t('查该软件 C 盘缓存', 'Inspect C: Caches (AI)')}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="ctx-item"
            onClick={() => {
              const a = ctxMenu.app;
              setCtxMenu(null);
              sendChat(
                t(
                  `我电脑里装了「${a.name}」（${a.publisher || '未知厂商'}，约 ${a.sizeText}），它是干什么用的？平时不用可以安全卸载吗？`,
                  `What is "${a.name}" (${a.publisher || 'unknown'}, ~${a.sizeText}) for, and is it safe to uninstall?`,
                ),
              );
            }}
          >
            <Icon name="spark" />
            <span>{t('问 AI 能不能卸载', 'Ask AI if Safe to Uninstall')}</span>
          </button>
          {ctxMenu.app.canUninstall ? (
            <button
              type="button"
              role="menuitem"
              className="ctx-item danger"
              onClick={() => {
                const a = ctxMenu.app;
                setCtxMenu(null);
                setUninstallTarget(a);
              }}
            >
              <Icon name="trash" />
              <span>{t('启动官方卸载', 'Uninstall')}</span>
            </button>
          ) : (
            <button
              type="button"
              role="menuitem"
              className="ctx-item"
              onClick={() => {
                const nm = ctxMenu.app.name;
                setCtxMenu(null);
                void openSystemAppsFor(nm);
              }}
            >
              <Icon name="external" />
              <span>{t('去系统应用页卸载', 'Open Windows Apps')}</span>
            </button>
          )}
        </div>
      ) : null}
    </div>
  );
}
