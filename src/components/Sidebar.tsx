import { useEffect, useLayoutEffect, useRef } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { api, isTauriRuntime } from '../api';
import { useI18n } from '../lib/i18n';
import { computeUnifiedSummary } from '../lib/cleanHub';
import { applyPointerGlow, prefersReducedMotion, stepSpring, stretchFromVelocity } from '../lib/motion';
import { itemCleanedMb, useStore } from '../state/store';
import { fmtSize, type Category, type CleanItemStat, type NavSection } from '../types';
import { Icon } from './Icons';

interface NavEntry {
  id: NavSection;
  name: string;
  icon: string;
  meta: string;
  badge?: number;
}

function compactMb(mb: number): string {
  if (mb <= 0) return '';
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  if (mb >= 100) return `${Math.round(mb)} MB`;
  return fmtSize(mb);
}

function quickCleanMeta(
  byId: Map<string, Category>,
  doneSet: Set<string> | null,
  stats: Record<string, CleanItemStat>,
  isEn: boolean,
): string {
  const liveMb = (items: Category['items']) =>
    items.reduce((s, i) => {
      if (!doneSet) return s + i.mb;
      return s + Math.max(0, i.mb - itemCleanedMb(i, doneSet, stats[i.id]));
    }, 0);
  const sysItems = byId.get('sys')?.items ?? [];
  const appItems = byId.get('app')?.items ?? [];
  const lnkItems = byId.get('lnk')?.items ?? [];
  const bigItems = (byId.get('big')?.items ?? []).filter((i) => !i.pending);
  const totalMb = liveMb(sysItems) + liveMb(appItems) + liveMb(lnkItems) + liveMb(bigItems);
  if (totalMb > 0) return compactMb(totalMb);
  const lnkCount = lnkItems
    .filter((i) => !doneSet || !doneSet.has(i.id))
    .reduce((s, i) => s + i.files, 0);
  return lnkCount > 0 ? (isEn ? `${lnkCount}` : `${lnkCount} 项`) : '';
}

export function Sidebar() {
  const { t, isEn } = useI18n();
  const {
    scan,
    deepScan,
    deepScanning,
    checked,
    deepChecked,
    deepUnlocked,
    deepAgeDays,
    cat,
    disks,
    mem,
    unreadProposals,
    cleaning,
    cleanDoneIds,
    cleanItemStats,
    setCat,
    refreshMem,
  } = useStore(
    useShallow((s) => ({
      scan: s.scan,
      deepScan: s.deepScan,
      deepScanning: s.deepScanning,
      checked: s.checked,
      deepChecked: s.deepChecked,
      deepUnlocked: s.deepUnlocked,
      deepAgeDays: s.deepAgeDays,
      cat: s.cat,
      disks: s.disks,
      mem: s.mem,
      unreadProposals: s.unreadProposals,
      cleaning: s.cleaning,
      cleanDoneIds: s.cleanDoneIds,
      cleanItemStats: s.cleanItemStats,
      setCat: s.setCat,
      refreshMem: s.refreshMem,
    })),
  );

  useEffect(() => {
    void refreshMem();
    const timer = window.setInterval(() => {
      if (!document.hidden) void refreshMem();
    }, 10000);
    return () => window.clearInterval(timer);
  }, [refreshMem]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const pillRef = useRef<HTMLSpanElement>(null);
  const itemRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const springRef = useRef({ pos: 0, vel: 0, target: 0, h: 33, ready: false });
  const rafRef = useRef<number | null>(null);

  const byId = new Map((scan?.categories ?? []).map((c) => [c.id, c]));
  const doneSet = cleaning ? new Set(cleanDoneIds) : null;

  const unified = computeUnifiedSummary({
    scan,
    deepScan,
    checked,
    deepChecked,
    deepUnlocked,
    deepAgeDays,
  });
  const quickMeta = scan ? quickCleanMeta(byId, doneSet, cleanItemStats, isEn) : '';
  const unifiedMeta =
    scan || deepScan
      ? unified.totalCleanableMb > 0
        ? `${compactMb(unified.totalCleanableMb)}${deepScanning ? '…' : ''}`
        : quickMeta
      : t('全盘', 'All');

  const cleanGroup: NavEntry[] = [
    { id: 'sys', name: t('空间清理', 'Disk Clean'), icon: 'sys', meta: unifiedMeta },
  ];
  const agentCat = byId.get('agent');
  const hasAgentCat = !!(agentCat && agentCat.items.length > 0);
  if (hasAgentCat && agentCat) {
    cleanGroup.push({
      id: 'agent',
      name: t('AI 推荐', 'AI Picks'),
      icon: 'spark',
      meta: '',
      badge: unreadProposals || agentCat.items.length,
    });
  }

  const toolsGroup: NavEntry[] = [
    { id: 'booster', name: t('内存加速', 'RAM Booster'), icon: 'bolt', meta: mem ? `${mem.percent}%` : '' },
    { id: 'apps', name: t('软件卸载', 'Uninstaller'), icon: 'move', meta: '' },
    { id: 'diagnose', name: t('C 盘体检', 'C: Health'), icon: 'pulse', meta: '' },
    { id: 'startup', name: t('开机启动', 'Startup'), icon: 'startup', meta: '' },
  ];

  // 侧边栏液态弹簧激活胶囊（随切换速度微拉伸，贴合当前选中导航项）
  useLayoutEffect(() => {
    const sc = scrollRef.current;
    const pill = pillRef.current;
    const btn = itemRefs.current[cat];
    if (!sc || !pill) return;
    if (!btn) {
      pill.style.opacity = '0';
      return;
    }
    const scRect = sc.getBoundingClientRect();
    const btnRect = btn.getBoundingClientRect();
    const targetY = btnRect.top - scRect.top + sc.scrollTop;
    const h = btnRect.height || 33;
    const st = springRef.current;
    st.target = targetY;
    st.h = h;
    pill.style.height = `${h}px`;
    pill.style.opacity = '1';

    if (!st.ready || prefersReducedMotion()) {
      st.pos = targetY;
      st.vel = 0;
      st.ready = true;
      pill.style.transform = `translate3d(0, ${targetY.toFixed(1)}px, 0)`;
      return;
    }

    let last = performance.now();
    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      const next = stepSpring(st, st.target, dt, 440, 31);
      st.pos = next.pos;
      st.vel = next.vel;
      const { sx: stretchY, sy: squashX } = stretchFromVelocity(next.vel / 55, 0.14);
      pill.style.transform = `translate3d(0, ${next.pos.toFixed(2)}px, 0) scaleY(${stretchY.toFixed(4)}) scaleX(${squashX.toFixed(4)})`;
      if (!next.settled) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        pill.style.transform = `translate3d(0, ${st.target.toFixed(1)}px, 0)`;
        rafRef.current = null;
      }
    };
    if (rafRef.current === null) {
      rafRef.current = requestAnimationFrame(tick);
    }
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [cat, hasAgentCat]);

  const renderGroup = (title: string, items: NavEntry[]) => (
    <div className="nav-group">
      <div className="nav-cap">{title}</div>
      {items.map((item) => (
        <button
          key={item.id}
          ref={(el) => {
            itemRefs.current[item.id] = el;
          }}
          type="button"
          className={`nav-item ${cat === item.id ? 'on' : ''}`}
          onClick={() => setCat(item.id)}
        >
          <Icon name={item.icon} />
          <span className="nav-nm">{item.name}</span>
          {item.badge ? (
            <span className="nav-badge">{item.badge}</span>
          ) : item.meta ? (
            <span className="nav-val">{item.meta}</span>
          ) : null}
        </button>
      ))}
    </div>
  );

  const cDisk = disks.find((d) => d.drive === 'C:') ?? disks[0];
  const cPct = cDisk && cDisk.totalGb > 0 ? Math.min(100, (cDisk.usedGb / cDisk.totalGb) * 100) : 0;

  return (
    <nav className="side" aria-label={t('主导航', 'Main navigation')}>
      <div className="side-scroll" ref={scrollRef}>
        <span className="side-pill" ref={pillRef} aria-hidden="true" />
        {renderGroup(t('空间清理', 'Cleanup'), cleanGroup)}
        {renderGroup(t('常用工具', 'Utilities'), toolsGroup)}
      </div>

      <div className="side-dock">
        {cDisk ? (
          <button
            type="button"
            className="disk-card glow-card"
            onClick={() => setCat('diagnose')}
            onPointerMove={(e) => applyPointerGlow(e.currentTarget, e.clientX, e.clientY)}
            title={t(
              '打开 C 盘空间体检，查看空间去向与恢复建议',
              'Open C: Drive Health to see space usage and cleanup advice',
            )}
          >
            <div className="disk-card-row">
              <span>{t(`本地磁盘 (${cDisk.drive})`, `Local Disk (${cDisk.drive})`)}</span>
              <b>{cPct.toFixed(0)}%</b>
            </div>
            <div className="meter">
              <i className={cPct > 85 ? 'warn' : ''} style={{ width: `${cPct.toFixed(1)}%` }} />
            </div>
            <div className="disk-card-sub">
              {t(
                `可用 ${cDisk.freeGb} GB · 共 ${cDisk.totalGb} GB`,
                `${cDisk.freeGb} GB free of ${cDisk.totalGb} GB`,
              )}
            </div>
          </button>
        ) : null}
        {mem ? (
          <div className="mem-card-wrap">
            <button
              type="button"
              className="disk-card mem-card glow-card"
              onClick={() => setCat('booster')}
              onPointerMove={(e) => applyPointerGlow(e.currentTarget, e.clientX, e.clientY)}
              title={t(
                '打开内存加速，温和关闭占用应用并整理后台内存',
                'Open RAM Booster to trim idle memory and manage ports',
              )}
            >
              <div className="disk-card-row">
                <span>{t('系统内存', 'Memory')}</span>
                <b>{mem.percent}%</b>
              </div>
              <div className="meter">
                <i className={mem.percent >= 80 ? 'warn' : ''} style={{ width: `${Math.min(100, mem.percent)}%` }} />
              </div>
            </button>
            {isTauriRuntime() ? (
              <button
                type="button"
                className="mem-pop-btn"
                onClick={() => api.toggleBoosterPopup()}
                title={t('呼出托盘内存加速悬浮小窗', 'Toggle tray RAM booster popover')}
                aria-label={t('呼出悬浮加速小窗', 'Toggle RAM booster popover')}
              >
                <Icon name="popup" />
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </nav>
  );
}
