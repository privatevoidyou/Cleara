import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { normalizeTheme, SKINS } from '../lib/skins';
import { useStore } from '../state/store';
import type { AppInfo } from '../types';
import { Icon } from './Icons';
import { LiquidButton } from './LiquidKit';

type AppCategoryFilter = 'all' | 'c_drive' | 'game' | 'social' | 'media' | 'dev' | 'tool' | 'system';

const APP_CAT_META: { id: AppCategoryFilter; label: string }[] = [
  { id: 'all', label: '全部软件' },
  { id: 'c_drive', label: '仅看 C 盘' },
  { id: 'game', label: '游戏' },
  { id: 'social', label: '社交与办公' },
  { id: 'media', label: '浏览器与影音' },
  { id: 'dev', label: '开发与 AI' },
  { id: 'tool', label: '工具软件' },
  { id: 'system', label: '系统与运行库' },
];

const APP_CAT_TAG: Record<string, string> = {
  game: '游戏',
  social: '社交办公',
  media: '浏览器/影音',
  dev: '开发/AI',
  system: '系统/运行库',
  tool: '工具',
};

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
  const apps = useStore((s) => s.apps);
  const theme = useStore((s) => s.theme);
  const refreshApps = useStore((s) => s.refreshApps);
  const sendChat = useStore((s) => s.sendChat);
  const toast_ = useStore((s) => s.toast_);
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
      .then(() => toast_(`已复制「${name}」，在打开的系统应用页粘贴搜索即可卸载`))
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
      return a.name.localeCompare(b.name, 'zh-CN');
    });
  }, [apps, filter, measured, query]);

  const confirmUninstall = async () => {
    if (!uninstallTarget || uninstalling) return;
    setUninstalling(true);
    setUninstallErr('');
    try {
      const msg = await api.uninstallApp(uninstallTarget.id);
      toast_(msg);
      setLastUninstalled(uninstallTarget);
      setUninstallTarget(null);
      setUninstallErr('');
    } catch (e) {
      const errMsg = String(e);
      setUninstallErr(errMsg);
      toast_(`无法卸载：${errMsg}`);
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
            toast_('安装目录不存在（可能所在磁盘未连接或软件已被手动移除）');
          } else {
            toast_(`测算失败：${raw}`);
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
            软件卸载
            <span className="view-stat">共 {apps.length} 款软件</span>
          </h2>
          <p>一键调起软件自带的官方卸载向导安全卸载不用的应用，不强删系统文件也不破坏注册表。</p>
        </div>
        <div className="view-head-acts">
          <LiquidButton
            variant="glass"
            size="sm"
            onClick={() =>
              api.openSystemTool('installed_apps').then(toast_).catch((e) => toast_(String(e)))
            }
          >
            <Icon name="external" />
            系统应用页
          </LiquidButton>
          <LiquidButton variant="glass" size="sm" disabled={loading} onClick={reload}>
            <Icon name="refresh" />
            {loading ? '刷新中…' : '刷新'}
          </LiquidButton>
        </div>
      </div>

      {lastUninstalled ? (
        <div className="dup-bar glass-card">
          <span>
            已启动 <b>{lastUninstalled.name}</b> 的卸载向导，完成后点「刷新列表」更新状态。
          </span>
          <div className="app-row-btns">
            {lastUninstalled.location ? (
              <button
                type="button"
                className="mini-glass"
                onClick={() =>
                  api.openInExplorer(lastUninstalled.location).catch((e) => toast_(String(e)))
                }
              >
                检查残留目录
              </button>
            ) : null}
            <button
              type="button"
              className="mini-glass"
              onClick={() =>
                sendChat(
                  `我刚卸载了「${lastUninstalled.name}」（厂商：${lastUninstalled.publisher || '未知'}），请帮我查一下 C 盘 AppData 和用户目录里还有没有它残留的缓存文件夹，能安全删的直接放到左侧「AI 推荐」。`,
                )
              }
            >
              查 C 盘残留缓存
            </button>
            <LiquidButton
              variant="glass"
              size="sm"
              onClick={() => {
                setLastUninstalled(null);
                reload();
              }}
            >
              刷新列表
            </LiquidButton>
            <button
              type="button"
              className="boost-clr"
              aria-label="收起提示"
              title="收起提示"
              onClick={() => setLastUninstalled(null)}
            >
              <Icon name="close" />
            </button>
          </div>
        </div>
      ) : null}

      <div className="glass-card filter-bar-card">
        <div className="deep-group-pills">
          {APP_CAT_META.filter((c) => c.id === 'all' || catCounts[c.id] > 0).map((c) => (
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
            placeholder="搜索软件名称、厂商或安装位置…"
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
          <b>正在读取已安装软件列表…</b>
        </div>
      ) : visibleApps.length === 0 ? (
        <div className="empty-glass glass-card">
          <b>没有找到匹配的软件</b>
          <p>可以清空搜索词，或切回「全部软件」查看。</p>
        </div>
      ) : (
        <div className="glass-sheet">
          {(showAllApps ? visibleApps : visibleApps.slice(0, 120)).map((a) => {
            const m = a.location ? measured[a.location] : undefined;
            const sizeText = m ? m.sizeText : a.sizeText;
            const driveLabel = a.drive ? `${a.drive.replace(/:$/, '')} 盘` : '';
            const appCat = a.category || (a.source === 'steam' || a.source === 'epic' ? 'game' : 'tool');
            const catLabel = APP_CAT_TAG[appCat] || '';
            const metaLine = [a.publisher, a.version ? `v${a.version}` : '', driveLabel]
              .filter(Boolean)
              .join(' · ');
            const subDetail = m
              ? `实测 ${m.files.toLocaleString()} 个文件`
              : !a.location
                ? a.reason
                : a.estimated && a.sizeMb > 0
                  ? '系统登记估算'
                  : '';
            return (
              <div
                className="sheet-item"
                key={a.id || `${a.name}-${a.location}`}
                onContextMenu={(e) => openAppCtx(e, a)}
              >
                <div className="app-line" title="右键可打开安装目录、实测真实大小、查残留或复制路径">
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
                        <em className="pill-muted">C 盘</em>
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
                          ? '系统注册表估算值，点击右键「实测文件夹大小」可查看硬盘真实占用'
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
                          {measuringMap[a.location] ? '测算中…' : '测大小'}
                        </button>
                      ) : null}
                      <button
                        type="button"
                        className="mini-glass"
                        onClick={() =>
                          sendChat(
                            `我电脑里装了「${a.name}」（${a.publisher || '未知厂商'}，约 ${sizeText}），它是干什么用的？平时不用可以安全卸载吗？`,
                          )
                        }
                        title="问问 AI 这个软件有没有用"
                      >
                        问 AI
                      </button>
                      {a.canUninstall ? (
                        <LiquidButton
                          variant="danger"
                          size="sm"
                          disabled={uninstalling}
                          onClick={() => setUninstallTarget(a)}
                        >
                          卸载
                        </LiquidButton>
                      ) : (
                        <button
                          type="button"
                          className="mini-glass"
                          disabled={uninstalling}
                          onClick={() => openSystemAppsFor(a.name)}
                          title={a.uninstallHint || '在 Windows「已安装的应用」中查看并卸载'}
                        >
                          系统卸载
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
                展开全部 {visibleApps.length} 款软件（还有 {visibleApps.length - 120} 款）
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
            <h3>卸载「{uninstallTarget.name}」</h3>
            <div className="sub">
              {[
                uninstallTarget.publisher,
                uninstallTarget.sizeText !== '未知' ? `约 ${uninstallTarget.sizeText}` : '',
              ]
                .filter(Boolean)
                .join(' · ') || '已安装软件'}
            </div>
            <ul className="sheet-list">
              <li>
                <Icon name="check" />
                <span>
                  {uninstallTarget.uninstallHint ||
                    '将启动该软件自带的官方卸载向导，安全卸载不强删系统文件。'}
                </span>
              </li>
              <li>
                <Icon name="shield" />
                <span>卸载过程中如弹出系统确认框，按提示操作即可；如不想卸可直接取消。</span>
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
                取消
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
                  打开系统应用页卸载
                </LiquidButton>
              ) : null}
              <LiquidButton variant="danger" disabled={uninstalling} onClick={confirmUninstall}>
                {uninstalling ? '正在启动…' : '启动官方卸载'}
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
                .join(' · ') || '已安装软件'}
            </div>
            <div className="rec-paths">
              <div>
                <span>安装位置</span>
                <code>{detailApp.location || '未登记'}</code>
              </div>
              <div>
                <span>估计大小</span>
                <code>{detailApp.location && measured[detailApp.location] ? measured[detailApp.location].sizeText : detailApp.sizeText}</code>
              </div>
              <div>
                <span>登记来源</span>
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
                  打开文件夹
                </LiquidButton>
              ) : null}
              <LiquidButton variant="primary" onClick={() => setDetailApp(null)}>
                关闭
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
            <span>查看软件详情</span>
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
                <span>打开安装目录</span>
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
                    .then(() => toast_('已复制安装路径'))
                    .catch(() => toast_('复制失败'));
                }}
              >
                <Icon name="copy" />
                <span>复制安装路径</span>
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
                <span>实测文件夹大小</span>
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
                `请帮我查一下「${a.name}」（厂商：${a.publisher || '未知'}）在 C 盘 AppData 和用户目录里占了多少缓存或数据，哪些能安全清理放到左侧「AI 推荐」？`,
              );
            }}
          >
            <Icon name="search" />
            <span>查该软件 C 盘缓存</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="ctx-item"
            onClick={() => {
              const a = ctxMenu.app;
              setCtxMenu(null);
              sendChat(
                `我电脑里装了「${a.name}」（${a.publisher || '未知厂商'}，约 ${a.sizeText}），它是干什么用的？平时不用可以安全卸载吗？`,
              );
            }}
          >
            <Icon name="spark" />
            <span>问 AI 能不能卸载</span>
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
              <span>启动官方卸载</span>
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
              <span>去系统应用页卸载</span>
            </button>
          )}
        </div>
      ) : null}
    </div>
  );
}
