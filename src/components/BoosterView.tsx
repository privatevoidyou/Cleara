import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, isTauriRuntime } from '../api';
import { tx, useI18n } from '../lib/i18n';
import {
  locBoostExempt,
  locBoostReportSummary,
  locPortProtectedReason,
  locPortScope,
} from '../lib/localizeData';
import { prefersReducedMotion } from '../lib/motion';
import { normalizeTheme, SKINS } from '../lib/skins';
import { useStore } from '../state/store';
import {
  fmtBytes,
  type BoosterGroup,
  type BoosterSnapshot,
  type BoostReport,
  type ListeningPort,
  type ThemeId,
} from '../types';
import { BrandMark, Icon } from './Icons';
import { LiquidButton, LiquidSegmented } from './LiquidKit';

type BoostTab = 'apps' | 'bg' | 'ports';
type BoostPhase = 'idle' | 'scanning' | 'reclaiming' | 'settling' | 'done';

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function shortKeyLabel(key: string): string {
  const clean = key.replace(/\//g, '\\').replace(/\\+$/, '');
  const parts = clean.split('\\');
  return parts[parts.length - 1] || key;
}

function clampMenu(x: number, y: number, w = 250, h = 220) {
  const pad = 8;
  return {
    left: Math.max(pad, Math.min(x, window.innerWidth - w - pad)),
    top: Math.max(pad, Math.min(y, window.innerHeight - h - pad)),
  };
}

function monogram(name: string): string {
  const src = (name || '?').trim();
  const ch = Array.from(src).find((c) => /[\p{L}\p{N}]/u.test(c)) ?? src[0] ?? '?';
  return ch.toUpperCase();
}

function AppAvatar({ iconData, name, bg }: { iconData: string; name: string; bg: string }) {
  if (iconData) {
    return (
      <span className="boost-ico img" aria-hidden="true">
        <img src={iconData} alt="" />
      </span>
    );
  }
  return (
    <span className="boost-ico" style={{ background: bg }} aria-hidden="true">
      {monogram(name)}
    </span>
  );
}

export function BoosterView({
  variant = 'page',
  themeOverride,
}: {
  variant?: 'page' | 'popup';
  themeOverride?: ThemeId;
}) {
  const { t, isEn } = useI18n();
  const storeTheme = useStore((s) => s.theme);
  const toast_ = useStore((s) => s.toast_);
  const refreshMem = useStore((s) => s.refreshMem);
  const sendChat = useStore((s) => s.sendChat);
  const relaunchAdmin = useStore((s) => s.relaunchAdmin);
  const theme = normalizeTheme(themeOverride ?? storeTheme);
  const palette = SKINS[theme].treePalette;
  const isPopup = variant === 'popup';

  const [tab, setTab] = useState<BoostTab>('apps');
  const [snap, setSnap] = useState<BoosterSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [boosting, setBoosting] = useState(false);
  const [boostPhase, setBoostPhase] = useState<BoostPhase>('idle');
  const [boostAction, setBoostAction] = useState<'trim' | 'close'>('trim');
  const [displayPct, setDisplayPct] = useState<number | null>(null);
  const [ghostPct, setGhostPct] = useState<number | null>(null);
  const [meterDeltaText, setMeterDeltaText] = useState<string | null>(null);
  const [rowDeltas, setRowDeltas] = useState<Record<string, { savedBytes: number; curBytes: number }>>({});
  const [trimmingKey, setTrimmingKey] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [showAdv, setShowAdv] = useState(false);
  const [showWl, setShowWl] = useState(false);
  const [showSysPorts, setShowSysPorts] = useState(false);
  const [confirmPortKey, setConfirmPortKey] = useState<string | null>(null);
  const [busyPortKey, setBusyPortKey] = useState<string | null>(null);
  const [report, setReport] = useState<BoostReport | null>(null);
  const [popupNotice, setPopupNotice] = useState<string | null>(null);
  const [ctxMenu, setCtxMenu] = useState<
    | { kind: 'group'; group: BoosterGroup; left: number; top: number }
    | { kind: 'port'; port: ListeningPort; left: number; top: number }
    | null
  >(null);
  const reqSeqRef = useRef(0);
  const boostingRef = useRef(false);
  const trimmingRef = useRef(false);
  const snapRef = useRef<BoosterSnapshot | null>(null);
  const noticeTimerRef = useRef<number | undefined>(undefined);
  const doneTimerRef = useRef<number | undefined>(undefined);
  const deltaTimerRef = useRef<number | undefined>(undefined);
  const pctRafRef = useRef<number | null>(null);
  const rowAnimRafRef = useRef<number | null>(null);
  const unmountedRef = useRef(false);
  const listRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  boostingRef.current = boosting;
  trimmingRef.current = trimmingKey !== null;
  snapRef.current = snap;

  const scheduleDeltaReset = useCallback((ms = 4800) => {
    window.clearTimeout(deltaTimerRef.current);
    deltaTimerRef.current = window.setTimeout(() => {
      if (unmountedRef.current) return;
      setRowDeltas({});
      setGhostPct(null);
      setMeterDeltaText(null);
    }, ms);
  }, []);

  const notify = useCallback(
    (msg: string) => {
      if (isPopup) {
        setPopupNotice(msg);
        window.clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = window.setTimeout(() => {
          setPopupNotice((cur) => (cur === msg ? null : cur));
        }, 3200);
      } else {
        toast_(msg);
      }
    },
    [isPopup, toast_],
  );

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      window.clearTimeout(noticeTimerRef.current);
      window.clearTimeout(doneTimerRef.current);
      window.clearTimeout(deltaTimerRef.current);
      if (pctRafRef.current !== null) {
        cancelAnimationFrame(pctRafRef.current);
        pctRafRef.current = null;
      }
      if (rowAnimRafRef.current !== null) {
        cancelAnimationFrame(rowAnimRafRef.current);
        rowAnimRafRef.current = null;
      }
    };
  }, []);

  const triggerRowDeltaSprings = useCallback(
    (
      beforeMap: Map<string, number>,
      nextSnap: BoosterSnapshot | null,
      minDeltaBytes: number,
      targetKey?: string,
    ) => {
      if (!nextSnap) return;
      const items: Array<{ key: string; cur: number; target: number; vel: number; saved: number }> = [];
      for (const g of nextSnap.groups) {
        if (targetKey && g.key !== targetKey) continue;
        const prev = beforeMap.get(g.key);
        if (prev === undefined) continue;
        const nextBytes = g.workingSetBytes;
        const saved = prev - nextBytes;
        if (saved >= minDeltaBytes) {
          items.push({ key: g.key, cur: prev, target: nextBytes, vel: 0, saved });
        }
      }
      if (items.length === 0) return;

      if (rowAnimRafRef.current !== null) {
        cancelAnimationFrame(rowAnimRafRef.current);
        rowAnimRafRef.current = null;
      }

      if (prefersReducedMotion()) {
        const settled: Record<string, { savedBytes: number; curBytes: number }> = {};
        for (const it of items) {
          settled[it.key] = { savedBytes: it.saved, curBytes: it.target };
        }
        setRowDeltas(settled);
      } else {
        let last = performance.now();
        const stiffness = 190;
        const damping = 22;
        const step = (now: number) => {
          if (unmountedRef.current) {
            rowAnimRafRef.current = null;
            return;
          }
          const dt = Math.min(0.032, (now - last) / 1000 || 0.016);
          last = now;
          let active = false;
          const nextRec: Record<string, { savedBytes: number; curBytes: number }> = {};
          for (const it of items) {
            const diff = it.target - it.cur;
            if (Math.abs(diff) > 128 * 1024 || Math.abs(it.vel) > 256 * 1024) {
              const force = diff * stiffness;
              it.vel = (it.vel + force * dt) * Math.exp(-damping * dt);
              it.cur = Math.max(it.target, it.cur + it.vel * dt);
              active = true;
            } else {
              it.cur = it.target;
              it.vel = 0;
            }
            nextRec[it.key] = { savedBytes: it.saved, curBytes: Math.round(it.cur) };
          }
          setRowDeltas(nextRec);
          if (active) {
            rowAnimRafRef.current = requestAnimationFrame(step);
          } else {
            rowAnimRafRef.current = null;
          }
        };
        rowAnimRafRef.current = requestAnimationFrame(step);
      }

      scheduleDeltaReset(4800);
    },
    [scheduleDeltaReset],
  );

  const animateDisplayPct = useCallback((from: number, to: number, durationMs: number): Promise<void> => {
    if (pctRafRef.current !== null) {
      cancelAnimationFrame(pctRafRef.current);
      pctRafRef.current = null;
    }
    if (prefersReducedMotion() || durationMs <= 0) {
      setDisplayPct(to);
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const start = performance.now();
      const tick = (now: number) => {
        if (unmountedRef.current) {
          pctRafRef.current = null;
          resolve();
          return;
        }
        const t = Math.min(1, (now - start) / durationMs);
        const eased = 1 - Math.pow(1 - t, 3);
        const val = from + (to - from) * eased;
        setDisplayPct(Math.round(val));
        if (t < 1) {
          pctRafRef.current = requestAnimationFrame(tick);
        } else {
          pctRafRef.current = null;
          setDisplayPct(to);
          resolve();
        }
      };
      pctRafRef.current = requestAnimationFrame(tick);
    });
  }, []);

  const reload = useCallback(
    async (silent = false, commit = true): Promise<BoosterSnapshot | null> => {
      const seq = ++reqSeqRef.current;
      if (!silent) setLoading(true);
      try {
        const next = await api.boosterScan();
        if (seq !== reqSeqRef.current) return null;
        if (commit) {
          setSnap(next);
          useStore.setState({ mem: next.memory });
          setGhostPct((prev) => (prev !== null && next.memory.percent >= prev ? null : prev));
        }
        return next;
      } catch (e) {
        if (seq === reqSeqRef.current) {
          notify(tx(`读取进程列表失败：${String(e)}`, `Failed to list processes: ${String(e)}`));
        }
        return null;
      } finally {
        if (!silent && seq === reqSeqRef.current) setLoading(false);
      }
    },
    [notify],
  );

  useEffect(() => {
    let disposed = false;
    void reload();
    const timer = window.setInterval(() => {
      if (document.hidden || boostingRef.current || trimmingRef.current) return;
      if (isPopup && !document.hasFocus()) return;
      void reload(true);
    }, 6000);
    const unsubs: (() => void)[] = [];
    const sub = (p: Promise<() => void>) => {
      p.then((fn) => {
        if (disposed) fn();
        else unsubs.push(fn);
      }).catch(() => {});
    };
    sub(
      api.onBoosterChanged(() => {
        if (!disposed && !boostingRef.current && !trimmingRef.current) void reload(true);
      }),
    );
    sub(
      api.onBoosterConfigChanged((cfg) => {
        if (disposed) return;
        const checkedSet = new Set(cfg.checked.map((k) => k.replace(/\//g, '\\').toLowerCase()));
        const prevSnap = snapRef.current;
        const needRescan =
          !!prevSnap &&
          (prevSnap.whitelist.join('\n') !== cfg.whitelist.join('\n') ||
            prevSnap.config.killTree !== cfg.killTree);
        setSnap((cur) => {
          if (!cur) return cur;
          return {
            ...cur,
            config: cfg,
            whitelist: cfg.whitelist,
            groups: cur.groups.map((item) => ({
              ...item,
              checked: checkedSet.has(item.key.replace(/\//g, '\\').toLowerCase()),
            })),
          };
        });
        if (needRescan && !boostingRef.current && !trimmingRef.current) {
          void reload(true);
        }
      }),
    );
    sub(
      api.onAutoTrimChanged((mins) => {
        if (disposed) return;
        const norm: 0 | 5 | 10 = mins === 0 ? 0 : mins <= 7 ? 5 : 10;
        setSnap((cur) => (cur ? { ...cur, autoTrimRamCdMins: norm } : cur));
      }),
    );
    if (isPopup) {
      sub(
        api.onBoosterOpened(() => {
          if (disposed) return;
          setCtxMenu(null);
          setConfirmPortKey(null);
          setQuery('');
          if (!boostingRef.current) {
            setReport(null);
            setBoostPhase('idle');
            setDisplayPct(null);
            setGhostPct(null);
            setMeterDeltaText(null);
            setRowDeltas({});
          }
          if (listRef.current) listRef.current.scrollTop = 0;
          window.setTimeout(() => {
            if (!unmountedRef.current) searchInputRef.current?.focus();
          }, 70);
          void reload(false);
        }),
      );
    }
    return () => {
      disposed = true;
      window.clearInterval(timer);
      unsubs.forEach((fn) => fn());
    };
  }, [isPopup, reload]);

  useEffect(() => {
    if (!isPopup) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !ctxMenu) {
        e.preventDefault();
        if (query) {
          setQuery('');
        } else if (confirmPortKey) {
          setConfirmPortKey(null);
        } else {
          void api.toggleBoosterPopup();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isPopup, ctxMenu, query, confirmPortKey]);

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

  const toggleGroup = async (g: BoosterGroup) => {
    if (boosting || !snap) return;
    const nextOn = !g.checked;
    setSnap((cur) =>
      cur
        ? {
            ...cur,
            groups: cur.groups.map((item) => (item.key === g.key ? { ...item, checked: nextOn } : item)),
          }
        : cur,
    );
    try {
      const cfg = await api.boosterSetChecked(g.key, nextOn);
      setSnap((cur) => (cur ? { ...cur, config: cfg } : cur));
    } catch (e) {
      notify(tx(`保存勾选失败：${String(e)}`, `Failed to save selection: ${String(e)}`));
      void reload(true);
    }
  };

  const clearAllChecked = async () => {
    if (!snap || boosting) return;
    const checkedGroups = snap.groups.filter((g) => g.checked);
    if (checkedGroups.length === 0) return;
    const nextCfg = { ...snap.config, checked: [] };
    setSnap((cur) =>
      cur
        ? {
            ...cur,
            config: nextCfg,
            groups: cur.groups.map((item) => (item.checked ? { ...item, checked: false } : item)),
          }
        : cur,
    );
    try {
      const saved = await api.boosterSaveConfig(nextCfg);
      setSnap((cur) => (cur ? { ...cur, config: saved } : cur));
    } catch (e) {
      notify(tx(`清空勾选失败：${String(e)}`, `Failed to clear selection: ${String(e)}`));
      void reload(true);
    }
  };

  const patchCfg = async (patch: Partial<BoosterSnapshot['config']>) => {
    if (!snap || boosting) return;
    const nextCfg = { ...snap.config, ...patch };
    setSnap((cur) => (cur ? { ...cur, config: { ...cur.config, ...patch } } : cur));
    try {
      const saved = await api.boosterPatchOptions(nextCfg.trimMemory, nextCfg.killTree, nextCfg.deepTrim);
      setSnap((cur) => (cur ? { ...cur, config: saved } : cur));
      if ('killTree' in patch) {
        void reload(true);
      }
    } catch (e) {
      notify(tx(`保存选项失败：${String(e)}`, `Failed to save option: ${String(e)}`));
      void reload(true);
    }
  };

  const autoTrimCd: 0 | 5 | 10 =
    snap?.autoTrimRamCdMins === 0 ? 0 : (snap?.autoTrimRamCdMins ?? 5) <= 7 ? 5 : 10;

  const cycleAutoTrimCd = async () => {
    if (!snap || boosting) return;
    const next: 0 | 5 | 10 = autoTrimCd === 5 ? 10 : autoTrimCd === 10 ? 0 : 5;
    setSnap((cur) => (cur ? { ...cur, autoTrimRamCdMins: next } : cur));
    try {
      const saved = await api.setAutoTrimRamCd(next);
      const norm: 0 | 5 | 10 = saved === 0 ? 0 : saved <= 7 ? 5 : 10;
      setSnap((cur) => (cur ? { ...cur, autoTrimRamCdMins: norm } : cur));
      notify(
        norm === 0
          ? tx('已关闭内存 ≥90% 自动释放', 'Disabled auto-trim RAM at ≥90%')
          : tx(
              `已开启内存 ≥90% 自动释放（冷却 CD ${norm} 分钟，绝不关闭软件）`,
              `Auto-trim RAM at ≥90% enabled (${norm}m cooldown, keeps apps open)`,
            ),
      );
    } catch (e) {
      notify(tx(`保存选项失败：${String(e)}`, `Failed to save option: ${String(e)}`));
      void reload(true);
    }
  };

  const setWhitelist = async (key: string, add: boolean, label?: string) => {
    try {
      await api.boosterUpdateWhitelist(key, add);
      notify(
        add
          ? tx(
              `已将「${label ?? shortKeyLabel(key)}」加入白名单保护`,
              `Added "${label ?? shortKeyLabel(key)}" to protected whitelist`,
            )
          : tx('已移出白名单', 'Removed from whitelist'),
      );
      await reload(true);
    } catch (e) {
      notify(String(e));
    }
  };

  const runPacedBoost = async (
    action: 'trim' | 'close',
    selectedKeys: string[],
    trimBg: boolean,
    killTree: boolean,
    deepTrim: boolean,
    failPrefix: string,
  ) => {
    if (!snap || boosting) return;
    const beforePct = snap.memory.percent;
    const beforeGroupMap = new Map<string, number>();
    for (const g of snap.groups) {
      beforeGroupMap.set(g.key, g.workingSetBytes);
    }
    window.clearTimeout(doneTimerRef.current);
    window.clearTimeout(deltaTimerRef.current);
    setBoosting(true);
    setBoostAction(action);
    setReport(null);
    setGhostPct(null);
    setMeterDeltaText(null);
    setRowDeltas({});

    const reduced = prefersReducedMotion();
    try {
      const workPromise = api.boosterRun(selectedKeys, trimBg, killTree, deepTrim);

      if (reduced) {
        setBoostPhase('reclaiming');
        const rep = await workPromise;
        if (unmountedRef.current) return;
        setReport(rep);
        const nextSnap = await reload(true, false);
        if (unmountedRef.current) return;
        if (nextSnap) {
          setSnap(nextSnap);
          useStore.setState({ mem: nextSnap.memory });
        }
        triggerRowDeltaSprings(beforeGroupMap, nextSnap, 4 * 1024 * 1024);
        let hasBadge = false;
        if (beforePct > rep.afterPercent) {
          setGhostPct(beforePct);
          hasBadge = true;
        }
        if (rep.realAvailGain >= 4 * 1024 * 1024) {
          setMeterDeltaText(tx(`可用 +${fmtBytes(rep.realAvailGain)}`, `Free +${fmtBytes(rep.realAvailGain)}`));
          hasBadge = true;
        } else if (rep.trimmedBytes >= 8 * 1024 * 1024) {
          setMeterDeltaText(tx(`归还缓存 ${fmtBytes(rep.trimmedBytes)}`, `Trimmed ${fmtBytes(rep.trimmedBytes)}`));
          hasBadge = true;
        }
        if (hasBadge) scheduleDeltaReset(4800);
        void refreshMem();
        setBoostPhase('idle');
        return;
      }

      // 阶段 1：检测闲置进程（绝不提前假造内存下降，仅以极轻流光表达回收中）
      setBoostPhase('scanning');
      setDisplayPct(beforePct);
      await sleepMs(220);
      if (unmountedRef.current) return;

      // 阶段 2：执行真实系统回收
      setBoostPhase('reclaiming');
      const [rep] = await Promise.all([workPromise, sleepMs(360)]);
      if (unmountedRef.current) return;

      // 阶段 3：拿到真实结果后同步退潮（先静默取回新快照，与动画同步原子提交，杜绝数字跳变后再滚第二次）
      setBoostPhase('settling');
      if (beforePct > rep.afterPercent) {
        setGhostPct(beforePct);
      }
      if (rep.realAvailGain >= 4 * 1024 * 1024) {
        setMeterDeltaText(tx(`可用 +${fmtBytes(rep.realAvailGain)}`, `Free +${fmtBytes(rep.realAvailGain)}`));
      } else if (rep.trimmedBytes >= 8 * 1024 * 1024) {
        setMeterDeltaText(tx(`归还缓存 ${fmtBytes(rep.trimmedBytes)}`, `Trimmed ${fmtBytes(rep.trimmedBytes)}`));
      }
      const settleAnim =
        rep.afterPercent !== beforePct
          ? animateDisplayPct(beforePct, rep.afterPercent, 460)
          : Promise.resolve();
      const [, nextSnap] = await Promise.all([settleAnim, reload(true, false)]);
      if (unmountedRef.current) return;
      if (nextSnap) {
        setSnap(nextSnap);
        useStore.setState({ mem: nextSnap.memory });
      }
      triggerRowDeltaSprings(beforeGroupMap, nextSnap, 4 * 1024 * 1024);
      if (beforePct > rep.afterPercent || rep.realAvailGain >= 4 * 1024 * 1024 || rep.trimmedBytes >= 8 * 1024 * 1024) {
        scheduleDeltaReset(4800);
      }
      void refreshMem();

      setReport(rep);
      setBoostPhase('done');
      doneTimerRef.current = window.setTimeout(() => {
        if (unmountedRef.current) return;
        setBoostPhase('idle');
        setDisplayPct(null);
      }, 1600);
    } catch (e) {
      if (!unmountedRef.current) {
        setBoostPhase('idle');
        setDisplayPct(null);
        notify(`${failPrefix}：${String(e)}`);
      }
    } finally {
      if (!unmountedRef.current) {
        setBoosting(false);
      }
    }
  };

  /** 安全动作 1：一键整理后台与闲置内存（绝不关闭任何软件，零数据丢失风险） */
  const executeSafeTrimOnly = async () => {
    if (!snap || boosting) return;
    await runPacedBoost(
      'trim',
      [],
      true,
      snap.config.killTree,
      snap.elevated && snap.config.deepTrim,
      tx('整理失败', 'Trim failed'),
    );
  };

  /** 显式动作 2：温和关闭用户主动勾选的闲置应用，并顺带整理内存 */
  const executeCloseSelected = async () => {
    if (!snap || boosting) return;
    const selectedKeys = snap.groups.filter((g) => g.checked).map((g) => g.key);
    if (selectedKeys.length === 0) return;
    await runPacedBoost(
      'close',
      selectedKeys,
      snap.config.trimMemory,
      snap.config.killTree,
      snap.elevated && snap.config.deepTrim,
      tx('关闭失败', 'Close failed'),
    );
  };

  const killSingleGroup = async (g: BoosterGroup) => {
    if (boosting) return;
    await runPacedBoost('close', [g.key], false, snap?.config.killTree ?? true, false, tx('关闭失败', 'Close failed'));
  };

  const trimSingleGroup = async (g: BoosterGroup) => {
    if (boosting || trimmingKey) return;
    const beforePct = snap?.memory.percent ?? 0;
    const beforeGroupMap = new Map<string, number>();
    beforeGroupMap.set(g.key, g.workingSetBytes);
    trimmingRef.current = true;
    setTrimmingKey(g.key);
    try {
      const [msg] = await Promise.all([
        api.boosterTrimGroup(g.key),
        prefersReducedMotion() ? Promise.resolve() : sleepMs(440),
      ]);
      if (unmountedRef.current) return;
      notify(msg);
      const nextSnap = await reload(true, false);
      if (unmountedRef.current) return;
      if (nextSnap) {
        setSnap(nextSnap);
        useStore.setState({ mem: nextSnap.memory });
      }
      triggerRowDeltaSprings(beforeGroupMap, nextSnap, 1024 * 1024, g.key);
      if (nextSnap && beforePct > nextSnap.memory.percent) {
        setGhostPct(beforePct);
        setMeterDeltaText(
          tx(`内存 ${beforePct}% → ${nextSnap.memory.percent}%`, `RAM ${beforePct}% → ${nextSnap.memory.percent}%`),
        );
        scheduleDeltaReset(4800);
      }
      void refreshMem();
    } catch (e) {
      notify(String(e));
    } finally {
      trimmingRef.current = false;
      if (!unmountedRef.current) setTrimmingKey(null);
    }
  };

  const killPort = async (p: ListeningPort, rk: string) => {
    if (busyPortKey || boosting) return;
    setBusyPortKey(rk);
    try {
      const msg = await api.boosterKillPort(
        p.pid,
        p.created100ns,
        p.port,
        false,
      );
      setConfirmPortKey(null);
      notify(msg);
      await reload(true);
      void refreshMem();
    } catch (e) {
      notify(String(e));
    } finally {
      setBusyPortKey(null);
    }
  };

  const launchTool = (toolId: 'this_pc' | 'screenshot') => {
    api
      .openSystemTool(toolId)
      .then((msg) => {
        if (!isTauriRuntime()) notify(msg);
      })
      .catch((e) => notify(String(e)));
  };

  const q = query.trim().toLowerCase();
  const portQ = q.replace(/^:/, '');

  const appGroups = useMemo(() => {
    const list = (snap?.groups ?? []).filter((g) => g.kind !== 'background');
    if (!q) return list;
    return list.filter(
      (g) =>
        g.name.toLowerCase().includes(q) ||
        g.windowTitle.toLowerCase().includes(q) ||
        g.exeName.toLowerCase().includes(q) ||
        g.childrenNames.some((c) => c.toLowerCase().includes(q)),
    );
  }, [snap, q]);

  const bgGroups = useMemo(() => {
    const list = (snap?.groups ?? []).filter((g) => g.kind === 'background');
    if (!q) return list;
    return list.filter(
      (g) =>
        g.name.toLowerCase().includes(q) ||
        g.exeName.toLowerCase().includes(q) ||
        g.path.toLowerCase().includes(q),
    );
  }, [snap, q]);

  const { userPorts, sysPorts } = useMemo(() => {
    const all = snap?.ports ?? [];
    const matched = portQ
      ? all.filter(
          (p) =>
            String(p.port).includes(portQ) ||
            p.localAddr.toLowerCase().includes(portQ) ||
            p.name.toLowerCase().includes(portQ) ||
            p.exeName.toLowerCase().includes(portQ) ||
            p.parentName.toLowerCase().includes(portQ),
        )
      : all;
    return {
      userPorts: matched.filter((p) => !p.protected),
      sysPorts: matched.filter((p) => p.protected),
    };
  }, [snap, portQ]);

  // 输入纯端口号（如 3000 / :5173）且当前标签无软件匹配但存在对应监听端口时，自动切到「端口」页秒杀
  useEffect(() => {
    if (tab === 'ports' || !/^:?\d{2,5}$/.test(q)) return;
    const curEmpty = (tab === 'apps' ? appGroups : bgGroups).length === 0;
    if (curEmpty && userPorts.length + sysPorts.length > 0) {
      setTab('ports');
    }
  }, [tab, q, appGroups, bgGroups, userPorts.length, sysPorts.length]);

  const { checkedCount, checkedBytes } = useMemo(() => {
    let cnt = 0;
    let bytes = 0;
    for (const g of snap?.groups ?? []) {
      if (g.checked) {
        cnt += 1;
        bytes += g.workingSetBytes > 0 ? g.workingSetBytes : g.privateBytes;
      }
    }
    return { checkedCount: cnt, checkedBytes: bytes };
  }, [snap]);

  const pct = displayPct ?? snap?.memory.percent ?? 0;
  const memTone = pct >= 88 ? 'bad' : pct >= 78 ? 'warn' : '';
  const currentGroups = tab === 'apps' ? appGroups : bgGroups;
  const isAnimatingBoost = boostPhase === 'scanning' || boostPhase === 'reclaiming' || boostPhase === 'settling';
  const phaseLabel =
    boostPhase === 'scanning'
      ? boostAction === 'close'
        ? t('准备关闭所选软件…', 'Preparing to close selected…')
        : t('检测闲置进程…', 'Checking idle apps…')
      : boostPhase === 'reclaiming'
        ? boostAction === 'close'
          ? t('温和关闭并释放…', 'Closing & freeing RAM…')
          : t('安全回收内存…', 'Trimming idle memory…')
        : boostPhase === 'settling'
          ? t('刷新实时占用…', 'Updating usage…')
          : boostPhase === 'done'
            ? boostAction === 'close'
              ? t('已关闭并整理', 'Closed & trimmed')
              : t('已完成整理', 'Memory trimmed')
            : null;

  return (
    <div
      className={`${isPopup ? 'boost-popup-body' : 'view-pad boost-page'} ${
        isAnimatingBoost ? 'is-boosting' : ''
      } boost-phase-${boostPhase}`}
    >
      {isPopup ? (
        <div className="boost-pop-head">
          <div className="boost-pop-title">
            <BrandMark size={18} />
            <b>{t('内存加速', 'Memory Booster')}</b>
            <span className={`boost-pct-badge ${boostPhase === 'done' ? 'ok' : memTone}`}>
              {pct}%
            </span>
          </div>
          <div className="boost-pop-acts">
            <button
              type="button"
              className="tb-tool"
              onClick={() => reload(false)}
              disabled={loading || boosting}
              title={t('刷新运行软件列表', 'Refresh running apps')}
              aria-label={t('刷新运行软件列表', 'Refresh running apps')}
            >
              <Icon name="refresh" />
            </button>
            <button
              type="button"
              className="mini-glass"
              onClick={() => api.showMainWindow()}
              title={t('打开 Cleara 主窗口', 'Open main Cleara window')}
            >
              {t('主界面', 'Main')}
            </button>
          </div>
        </div>
      ) : (
        <div className="view-head glass-card">
          <div className="view-head-copy">
            <h2>
              {t('内存加速', 'Memory Booster')}
              {snap ? (
                <span className={`view-stat ${memTone === 'bad' ? 'txt-up' : ''}`}>
                  {t(
                    `已用 ${pct}% · 可用 ${fmtBytes(snap.memory.availBytes)}`,
                    `${pct}% used · ${fmtBytes(snap.memory.availBytes)} free`,
                  )}
                </span>
              ) : null}
            </h2>
            <p>
              {t(
                '直接点右下角「一键整理内存」即可无损整理非活跃与后台应用的闲置工作集（不关任何软件、自动跳过当前窗口与音乐语音）；如需腾出大块内存可勾选闲置软件关闭（未保存窗口含其他虚拟桌面均自动保留）。',
                'Click "Trim Memory" to safely reclaim idle working sets without closing any app (automatically skips active windows & playing audio). Check idle apps if you want to gently close them — unsaved documents are preserved.',
              )}
            </p>
          </div>
          <div className="view-head-acts">
            {isTauriRuntime() ? (
              <LiquidButton
                variant="glass"
                size="sm"
                onClick={() => api.toggleBoosterPopup()}
                title={t('在任务栏角落呼出或收起托盘悬浮小窗', 'Toggle the quick tray popover near the taskbar')}
              >
                <Icon name="popup" />
                {t('悬浮小窗', 'Tray Popover')}
              </LiquidButton>
            ) : null}
            <LiquidButton
              variant="glass"
              size="sm"
              disabled={loading || boosting}
              onClick={() => reload(false)}
            >
              <Icon name="refresh" />
              {loading ? t('刷新中…', 'Refreshing…') : t('刷新', 'Refresh')}
            </LiquidButton>
          </div>
        </div>
      )}

      <div className={isPopup ? 'boost-pop-controls' : 'glass-card boost-ctrl-card'}>
        <div className="boost-top-bar">
          <LiquidSegmented
            theme={theme}
            width={isPopup ? undefined : isEn ? 344 : 316}
            fullWidth={isPopup}
            height={30}
            value={tab}
            onChange={(v) => {
              setTab(v);
              setConfirmPortKey(null);
              if (listRef.current) listRef.current.scrollTop = 0;
            }}
            options={[
              { value: 'apps', label: t(`运行软件 (${snap?.appCount ?? 0})`, `Apps (${snap?.appCount ?? 0})`) },
              { value: 'bg', label: t(`后台服务 (${snap?.bgGroupCount ?? 0})`, `Background (${snap?.bgGroupCount ?? 0})`) },
              { value: 'ports', label: t(`端口 (${snap?.portCount ?? 0})`, `Ports (${snap?.portCount ?? 0})`) },
            ]}
          />
          {!isPopup ? (
            <div className="search-pill glass-card boost-search inline">
              <Icon name="search" />
              <input
                ref={searchInputRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={
                  tab === 'ports'
                    ? t('搜端口号（3000/5173）或程序名…', 'Search port (3000/5173) or process…')
                    : t('搜软件名或端口号（如 3000）…', 'Search apps or port (e.g. 3000)…')
                }
              />
              {query ? (
                <button
                  type="button"
                  className="boost-clr"
                  aria-label={t('清空搜索', 'Clear search')}
                  onClick={() => setQuery('')}
                >
                  <Icon name="close" />
                </button>
              ) : null}
            </div>
          ) : null}
        </div>

        {isPopup ? (
          <div className="search-pill glass-card boost-search">
            <Icon name="search" />
            <input
              ref={searchInputRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={
                tab === 'ports'
                  ? t('输入端口号（如 3000 / 5173）秒杀…', 'Type port (3000 / 5173) to kill…')
                  : t('搜软件名或直接输端口号（如 3000）…', 'Search apps or type a port (3000)…')
              }
            />
            {query ? (
              <button
                type="button"
                className="boost-clr"
                aria-label={t('清空搜索', 'Clear search')}
                onClick={() => setQuery('')}
              >
                <Icon name="close" />
              </button>
            ) : null}
          </div>
        ) : null}

        {tab !== 'ports' && q && userPorts.length > 0 ? (
          <button
            type="button"
            className="port-jump-banner"
            onClick={() => setTab('ports')}
          >
            <span>
              {t(
                `发现 ${userPorts.length} 个相关监听端口（${userPorts
                  .slice(0, 3)
                  .map((p) => `:${p.port}`)
                  .join('、')}${userPorts.length > 3 ? '…' : ''}）`,
                `${userPorts.length} matching listening port${userPorts.length > 1 ? 's' : ''} (${userPorts
                  .slice(0, 3)
                  .map((p) => `:${p.port}`)
                  .join(', ')})`,
              )}
            </span>
            <b>{t('切到端口释放 →', 'View Ports →')}</b>
          </button>
        ) : null}

        {snap ? (
          <div className="boost-sub-hint-row">
            <span className="boost-calm-tip">
              {checkedCount > 0 ? (
                <>
                  {t('已选 ', 'Selected ')}
                  <b>{checkedCount}</b>
                  {t(` 款软件（共 ${fmtBytes(checkedBytes)}）· `, ` app${checkedCount > 1 ? 's' : ''} (${fmtBytes(checkedBytes)}) · `)}
                  <button
                    type="button"
                    className="link-btn"
                    disabled={boosting}
                    onClick={() => void clearAllChecked()}
                  >
                    {t('取消勾选', 'Clear')}
                  </button>
                </>
              ) : tab === 'ports' ? (
                t(
                  '开发调试端口冲突时可在此精准释放；系统关键端口已只读保护',
                  'Free busy dev ports cleanly here; critical system ports are read-only protected.',
                )
              ) : isPopup ? (
                t('不勾选直接点整理即可，不会关闭任何软件', 'Click Trim directly — won’t close any app')
              ) : (
                t(
                  '直接点底部「一键整理内存」不会关闭任何软件；如需腾出大块内存可勾选闲置应用关闭',
                  'Clicking "Trim Memory" never closes apps. Check idle apps only if you want to close them.',
                )
              )}
            </span>

            <div className="boost-sub-links">
              {snap.whitelist.length > 0 ? (
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => setShowWl((v) => !v)}
                >
                  {showWl
                    ? t('收起白名单', 'Hide Whitelist')
                    : t(`白名单 (${snap.whitelist.length})`, `Whitelist (${snap.whitelist.length})`)}
                </button>
              ) : null}
              <button
                type="button"
                className="link-btn"
                onClick={() => setShowAdv((v) => !v)}
              >
                {showAdv ? t('收起选项', 'Hide Options') : t('高级选项', 'Options')}
              </button>
            </div>
          </div>
        ) : null}

        {showAdv && snap ? (
          <div className="boost-pills">
            <button
              type="button"
              className={`boost-pill ${autoTrimCd > 0 ? 'on' : ''}`}
              disabled={boosting}
              onClick={() => void cycleAutoTrimCd()}
              title={t(
                '内存持续达到 90% 时后台自动无损整理闲置内存（绝不关闭软件、自动跳过当前窗口与放音程序）；点击切换：5 分钟 CD / 10 分钟 CD / 关闭',
                'Automatically trims idle RAM when usage stays ≥90% (keeps apps open, skips active windows & audio). Click to cycle: 5m CD / 10m CD / Off',
              )}
            >
              <i aria-hidden="true" />
              <span>
                {autoTrimCd > 0
                  ? t(`≥90% 自动释放（${autoTrimCd} 分钟 CD）`, `Auto-trim ≥90% (${autoTrimCd}m CD)`)
                  : t('≥90% 自动释放：关', 'Auto-trim ≥90%: Off')}
              </span>
            </button>
            <button
              type="button"
              className={`boost-pill ${snap.config.trimMemory ? 'on' : ''}`}
              disabled={boosting}
              onClick={() => patchCfg({ trimMemory: !snap.config.trimMemory })}
              title={t(
                '关闭所选应用时顺带整理其余闲置应用与后台进程的工作集，自动跳过当前窗口与放音程序',
                'Also trim remaining idle apps when closing selected ones (skips active window & audio)',
              )}
            >
              <i aria-hidden="true" />
              <span>{t('关闭时顺带瘦身闲置进程', 'Also trim idle apps on close')}</span>
            </button>
            <button
              type="button"
              className={`boost-pill ${snap.config.killTree ? 'on' : ''}`}
              disabled={boosting}
              onClick={() => patchCfg({ killTree: !snap.config.killTree })}
              title={t(
                '将小程序、内嵌网页等附属组件合并到主软件统一统计与关闭（不影响端口释放）',
                'Group helper/webview child processes with their main app',
              )}
            >
              <i aria-hidden="true" />
              <span>{t('合并附属组件（推荐）', 'Group child processes')}</span>
            </button>
            <button
              type="button"
              className={`boost-pill ${snap.elevated && snap.config.deepTrim ? 'on' : ''}`}
              disabled={boosting || !snap.elevated}
              onClick={() => patchCfg({ deepTrim: !snap.config.deepTrim })}
              title={
                snap.elevated
                  ? t(
                      '安全回收系统闲置的内存缓存页，绝不打断音频播放与系统服务',
                      'Safely reclaim idle system memory cache pages without interrupting audio or services',
                    )
                  : isPopup
                    ? t(
                        '请在主窗口开启管理员模式后启用（仅用于内存备用缓存回收，绝不删除系统盘文件）',
                        'Enable Admin mode in the main window first (RAM Standby purge only)',
                      )
                    : t(
                        '需点右侧「按需提权」后启用（仅用于内存备用缓存回收，绝不删除系统盘文件）',
                        'Click "Admin Mode" on the right to enable deep idle memory cache trim',
                      )
              }
            >
              <i aria-hidden="true" />
              <span>{t('深度回收备用缓存', 'Deep standby trim')}</span>
            </button>
            {!snap.elevated && !isPopup ? (
              <button
                type="button"
                className="boost-pill"
                disabled={boosting}
                onClick={() => void relaunchAdmin()}
                title={t(
                  '以管理员身份重启以开启深度回收闲置系统缓存（文件清理仍硬封死 C:\\Windows）',
                  'Relaunch as Administrator for deep idle memory cache trim (C:\\Windows remains locked)',
                )}
              >
                <span>{t('按需提权', 'Admin Mode')}</span>
              </button>
            ) : null}
          </div>
        ) : null}

        {showWl && snap && snap.whitelist.length > 0 ? (
          <div className="boost-wl">
            {snap.whitelist.map((k) => (
              <span key={k} className="boost-wl-chip" title={k}>
                <span>{shortKeyLabel(k)}</span>
                <button
                  type="button"
                  aria-label={t(`移出白名单 ${shortKeyLabel(k)}`, `Remove ${shortKeyLabel(k)} from whitelist`)}
                  onClick={() => setWhitelist(k, false)}
                >
                  <Icon name="close" />
                </button>
              </span>
            ))}
          </div>
        ) : null}
      </div>

      <div ref={listRef} className={isPopup ? 'boost-pop-list' : 'glass-sheet boost-list'}>
        {!snap && loading ? (
          <div className="boost-empty">
            {t('正在读取运行中的软件与内存占用…', 'Reading running apps & memory usage…')}
          </div>
        ) : tab === 'ports' ? (
          userPorts.length === 0 && sysPorts.length === 0 ? (
            <div className="boost-empty">
              {q
                ? t('没有匹配的监听端口', 'No matching listening ports')
                : t('当前未检测到活跃的 TCP 监听端口', 'No active TCP listening ports detected')}
            </div>
          ) : (
            <>
              {!q && userPorts.length > 1 ? (
                <div className="port-quick-strip" aria-label={t('快速筛选端口', 'Quick filter ports')}>
                  <span className="port-quick-cap">{t('快捷定位：', 'Quick jump:')}</span>
                  {userPorts.slice(0, 6).map((p) => (
                    <button
                      key={`q:${p.port}:${p.pid}`}
                      type="button"
                      className="port-quick-chip"
                      onClick={() => setQuery(String(p.port))}
                      title={`${p.name} (${p.exeName})`}
                    >
                      <code>:{p.port}</code>
                      <span>{p.name}</span>
                    </button>
                  ))}
                </div>
              ) : null}
              {userPorts.map((p, idx) => {
                const rk = `${p.protocol}:${p.localAddr}:${p.port}:${p.pid}:${p.created100ns}`;
                const asking = confirmPortKey === rk;
                const busy = busyPortKey === rk;
                const tileBg = palette[idx % palette.length];
                return (
                  <div
                    key={rk}
                    className="boost-port-row"
                    onContextMenu={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      const pos = clampMenu(e.clientX, e.clientY, 250, 196);
                      setCtxMenu({ kind: 'port', port: p, ...pos });
                    }}
                  >
                    <AppAvatar iconData={p.iconData} name={p.name} bg={tileBg} />
                    <div className="boost-meta">
                      <div className="boost-title">
                        <code className="port-badge">:{p.port}</code>
                        <b title={p.name}>{p.name}</b>
                        <span className="boost-kind-pill">{locPortScope(p.scope, isEn)}</span>
                      </div>
                      <div className="boost-exe" title={p.path || p.exeName}>
                        {p.localAddr}:{p.port} · {p.exeName} (PID {p.pid}) · {p.sizeText}
                        {p.parentName ? t(` · 由 ${p.parentName} 启动`, ` · via ${p.parentName}`) : ''}
                      </div>
                    </div>
                    <div className="port-acts">
                      {p.whitelisted ? (
                        <span className="tag mute">{t('白名单', 'Whitelisted')}</span>
                      ) : asking ? (
                        <>
                          <button
                            type="button"
                            className="mini-glass"
                            disabled={busy}
                            onClick={() => setConfirmPortKey(null)}
                          >
                            {t('取消', 'Cancel')}
                          </button>
                          <button
                            type="button"
                            className="mini-danger"
                            disabled={busy}
                            onClick={() => killPort(p, rk)}
                          >
                            {busy ? t('结束中…', 'Stopping…') : t('确认', 'Confirm')}
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="mini-danger"
                          disabled={!!busyPortKey || boosting}
                          onClick={() => setConfirmPortKey(rk)}
                          title={t(
                            `结束 ${p.exeName} (PID ${p.pid}) 并释放端口 :${p.port}`,
                            `Stop ${p.exeName} (PID ${p.pid}) and release port :${p.port}`,
                          )}
                        >
                          {t('释放端口', 'Free Port')}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}

              {sysPorts.length > 0 ? (
                <div className="port-sys-wrap">
                  <button
                    type="button"
                    className="port-sys-toggle"
                    onClick={() => setShowSysPorts((v) => !v)}
                  >
                    <span>
                      {t(
                        `系统与受保护端口（${sysPorts.length}，仅作查看防误杀）`,
                        `Protected System Ports (${sysPorts.length}, read-only)`,
                      )}
                    </span>
                    <Icon name="chev" className={`diag-chev ${showSysPorts ? 'open' : ''}`} />
                  </button>
                  {showSysPorts
                    ? sysPorts.map((p, idx) => (
                        <div
                          key={`sys:${p.protocol}:${p.localAddr}:${p.port}:${p.pid}:${p.created100ns}`}
                          className="boost-port-row sys"
                          onContextMenu={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            const pos = clampMenu(e.clientX, e.clientY, 250, 168);
                            setCtxMenu({ kind: 'port', port: p, ...pos });
                          }}
                        >
                          <AppAvatar
                            iconData={p.iconData}
                            name={p.name}
                            bg={palette[(idx + 3) % palette.length]}
                          />
                          <div className="boost-meta">
                            <div className="boost-title">
                              <code className="port-badge muted">:{p.port}</code>
                              <b title={p.name}>{p.name}</b>
                              <span className="boost-kind-pill">{locPortScope(p.scope, isEn)}</span>
                            </div>
                            <div className="boost-exe">
                              {p.localAddr}:{p.port} · {p.exeName} (PID {p.pid})
                              {p.privateBytes > 0 ? ` · ${p.sizeText}` : ''}
                            </div>
                          </div>
                          <span className="tag mute">
                            {locPortProtectedReason(p.protectedReason, isEn) || t('受保护', 'Protected')}
                          </span>
                        </div>
                      ))
                    : null}
                </div>
              ) : null}
            </>
          )
        ) : currentGroups.length === 0 ? (
          <div className="boost-empty">
            {q
              ? t('没有找到匹配的软件', 'No matching apps found')
              : tab === 'apps'
                ? t('当前没有运行中的前台或托盘软件', 'No active foreground or tray apps')
                : t('当前没有其他非系统后台服务', 'No non-system background services')}
          </div>
        ) : (
          currentGroups.map((g, idx) => {
            const tileBg = palette[idx % palette.length];
            const showWinTitle =
              g.kind === 'foreground' &&
              g.windowTitle &&
              g.windowTitle.trim().toLowerCase() !== g.name.trim().toLowerCase();
            const calmSub = showWinTitle
              ? g.windowTitle
              : g.kind === 'foreground'
                ? t(
                    `正在运行${g.processCount > 1 ? ` · 含 ${g.processCount} 个关联进程` : ''}`,
                    `Running${g.processCount > 1 ? ` · ${g.processCount} processes` : ''}`,
                  )
                : g.kind === 'tray'
                  ? t(
                      `驻留系统托盘${g.processCount > 1 ? ` · 含 ${g.processCount} 个关联进程` : ''}`,
                      `In system tray${g.processCount > 1 ? ` · ${g.processCount} processes` : ''}`,
                    )
                  : t(
                      `后台常驻服务${g.processCount > 1 ? ` · ${g.processCount} 个进程` : ''}`,
                      `Background service${g.processCount > 1 ? ` · ${g.processCount} processes` : ''}`,
                    );
            const isTrimmingThis = trimmingKey === g.key;
            const isRowSweeping =
              isTrimmingThis ||
              (isAnimatingBoost &&
                (boostAction === 'trim' || Boolean(snap?.config.trimMemory)) &&
                !g.trimExemptReason);
            const rowDelta = rowDeltas[g.key];

            return (
              <div
                key={g.key}
                role="checkbox"
                aria-checked={g.checked}
                tabIndex={0}
                className={`boost-row ${g.checked ? 'on' : ''} ${isRowSweeping ? 'is-trimming' : ''} ${rowDelta ? 'has-delta' : ''}`}
                onClick={() => toggleGroup(g)}
                onKeyDown={(e) => {
                  if (e.target !== e.currentTarget) return;
                  if (e.key === ' ' || e.key === 'Enter') {
                    e.preventDefault();
                    void toggleGroup(g);
                  }
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const pos = clampMenu(e.clientX, e.clientY, 250, isPopup ? 220 : 256);
                  setCtxMenu({ kind: 'group', group: g, ...pos });
                }}
              >
                <span className={`cb ${g.checked ? 'checked' : ''}`} aria-hidden="true">
                  <Icon name="check" />
                </span>
                <AppAvatar iconData={g.iconData} name={g.name} bg={tileBg} />
                <div className="boost-meta">
                  <div className="boost-title">
                    <b title={g.windowTitle || g.name}>{g.name}</b>
                    {g.kind === 'tray' ? (
                      <span className="boost-kind-pill">{t('托盘', 'Tray')}</span>
                    ) : null}
                    {g.trimExemptReason ? (
                      <span
                        className="boost-exempt-pill"
                        title={t(
                          '一键整理内存时自动豁免，避免打断当前操作或音频播放',
                          'Automatically skipped during Trim Memory to avoid interrupting active work or audio',
                        )}
                      >
                        {locBoostExempt(g.trimExemptReason, isEn)}
                      </span>
                    ) : null}
                  </div>
                  <div className="boost-exe" title={g.windowTitle || g.path}>
                    {calmSub}
                  </div>
                </div>
                {rowDelta ? (
                  <span className="boost-delta-pill">-{fmtBytes(rowDelta.savedBytes)}</span>
                ) : null}
                {!isPopup ? (
                  <button
                    type="button"
                    className="mini-glass boost-row-trim"
                    disabled={boosting || !!trimmingKey}
                    title={t(
                      `仅整理「${g.name}」的闲置内存，不关闭软件`,
                      `Trim idle RAM for "${g.name}" without closing it`,
                    )}
                    onClick={(e) => {
                      e.stopPropagation();
                      void trimSingleGroup(g);
                    }}
                    onKeyDown={(e) => {
                      e.stopPropagation();
                    }}
                  >
                    {isTrimmingThis ? t('瘦身中…', 'Trimming…') : t('仅瘦身', 'Trim')}
                  </button>
                ) : null}
                <span
                  className={`boost-size ${rowDelta ? 'dropped' : ''}`}
                  title={
                    g.privateBytes > 0
                      ? t(
                          `实际占用内存（与任务管理器一致）${g.sizeText} · 虚拟提交 ${fmtBytes(g.privateBytes)}`,
                          `Active RAM usage (matches Task Manager) ${g.sizeText} · Commit ${fmtBytes(g.privateBytes)}`,
                        )
                      : undefined
                  }
                >
                  {rowDelta ? fmtBytes(rowDelta.curBytes) : g.sizeText}
                </span>
              </div>
            );
          })
        )}
      </div>

      {report ? (() => {
        const isCalmReport =
          report.retainedGroups === 0 &&
          report.closedProcs === 0 &&
          report.realAvailGain < 8 * 1024 * 1024 &&
          report.trimmedBytes < 16 * 1024 * 1024;
        return (
          <div
            className={`boost-report ${report.retainedGroups > 0 ? 'warn' : isCalmReport ? 'calm' : 'ok'}`}
          >
            <div className="boost-report-main">
              <span className="boost-report-delta">
                {report.beforePercent !== report.afterPercent
                  ? t(
                      `内存 ${report.beforePercent}% → ${report.afterPercent}%`,
                      `RAM ${report.beforePercent}% → ${report.afterPercent}%`,
                    )
                  : t(`当前内存 ${report.afterPercent}%`, `RAM ${report.afterPercent}%`)}
              </span>
              {report.realAvailGain > 1024 * 1024 ? (
                <b className="boost-report-gain">
                  {t(`可用 +${fmtBytes(report.realAvailGain)}`, `Free +${fmtBytes(report.realAvailGain)}`)}
                </b>
              ) : null}
              <span className="boost-report-txt">
                {locBoostReportSummary(report, fmtBytes, isEn)}
              </span>
            </div>
            <button
              type="button"
              className="boost-clr"
              aria-label={t('收起提示', 'Dismiss')}
              onClick={() => setReport(null)}
            >
              <Icon name="close" />
            </button>
          </div>
        );
      })() : null}
      {popupNotice ? <div className="boost-notice">{popupNotice}</div> : null}

      <div className={isPopup ? 'boost-pop-foot' : 'glass-card boost-foot'}>
        <div className="boost-quick-row">
          <button
            type="button"
            className="boost-qbtn"
            onClick={() => launchTool('this_pc')}
          >
            <Icon name="harddrive" />
            <span>{t('我的电脑', 'This PC')}</span>
          </button>
          <button
            type="button"
            className="boost-qbtn"
            onClick={() => launchTool('screenshot')}
          >
            <Icon name="camera" />
            <span>{t('截图', 'Snip')}</span>
          </button>
        </div>

        <div className={`boost-cta-row ${isPopup ? 'popup-stack' : ''}`}>
          <div className="boost-meter-box">
            <div className="boost-meter-top">
              <span>{phaseLabel ?? t('内存占用', 'Memory Usage')}</span>
              <span className="boost-meter-num-wrap">
                {meterDeltaText ? (
                  <span className="boost-meter-delta">{meterDeltaText}</span>
                ) : null}
                <b className={boostPhase === 'done' || (ghostPct !== null && ghostPct > pct) ? 'ok' : ''}>{pct}%</b>
              </span>
            </div>
            <div
              className={`meter boost-meter ${
                isAnimatingBoost ? 'sweeping' : boostPhase === 'done' ? 'done' : ''
              }`}
            >
              {ghostPct !== null && ghostPct > pct ? (
                <span
                  className="mercury-ghost"
                  style={{ width: `${Math.min(100, ghostPct)}%` }}
                  aria-hidden="true"
                />
              ) : null}
              <i
                className={
                  boostPhase === 'done' || (ghostPct !== null && ghostPct > pct)
                    ? 'ok'
                    : memTone === 'bad' || memTone === 'warn'
                      ? 'warn'
                      : ''
                }
                style={{ width: `${Math.min(100, pct)}%` }}
              />
            </div>
            {snap && !isPopup ? (
              <div className="boost-meter-sub">
                {t(
                  `已用 ${fmtBytes(snap.memory.usedBytes)} / 共 ${fmtBytes(snap.memory.totalBytes)}`,
                  `${fmtBytes(snap.memory.usedBytes)} used / ${fmtBytes(snap.memory.totalBytes)} total`,
                )}
              </div>
            ) : null}
          </div>

          <div className="boost-cta-btns">
            {checkedCount > 0 ? (
              <LiquidButton
                variant="danger"
                size={isPopup ? 'sm' : 'md'}
                sheen={!boosting && !!snap}
                className={`boost-main-cta ${isAnimatingBoost ? 'working' : ''} ${
                  boostPhase === 'done' ? 'just-done' : ''
                }`}
                disabled={boosting || !snap}
                onClick={executeCloseSelected}
                title={t(
                  '温和关闭已勾选的软件并顺带整理内存（有未保存提示的窗口会自动保留不强退）',
                  'Gently close checked apps and trim RAM (windows with unsaved changes are preserved)',
                )}
              >
                {isAnimatingBoost ? (
                  <span className="boost-btn-spin" aria-hidden="true" />
                ) : boostPhase === 'done' ? (
                  <Icon name="check" />
                ) : (
                  <Icon name="bolt" />
                )}
                {isAnimatingBoost
                  ? phaseLabel
                  : boostPhase === 'done'
                    ? t('已关闭并整理', 'Closed & Trimmed')
                    : isPopup
                      ? t(`关闭所选 (${checkedCount}) 并加速`, `Close (${checkedCount}) & Boost`)
                      : t(
                          `关闭所选 ${checkedCount} 款并加速 (${fmtBytes(checkedBytes)})`,
                          `Close ${checkedCount} & Boost (${fmtBytes(checkedBytes)})`,
                        )}
              </LiquidButton>
            ) : (
              <LiquidButton
                variant="primary"
                size={isPopup ? 'sm' : 'md'}
                sheen={!boosting && !!snap}
                className={`boost-main-cta ${isAnimatingBoost ? 'working' : ''} ${
                  boostPhase === 'done' ? 'just-done' : ''
                }`}
                disabled={boosting || !snap}
                onClick={executeSafeTrimOnly}
                title={t(
                  '仅回收后台与闲置内存，绝不关闭任何正在运行的软件',
                  'Reclaims idle memory only — never closes any running application',
                )}
              >
                {isAnimatingBoost ? (
                  <span className="boost-btn-spin" aria-hidden="true" />
                ) : boostPhase === 'done' ? (
                  <Icon name="check" />
                ) : (
                  <Icon name="bolt" />
                )}
                {isAnimatingBoost
                  ? phaseLabel
                  : boostPhase === 'done'
                    ? t('内存已整理', 'Memory Trimmed')
                    : isPopup
                      ? t('整理内存（不关软件）', 'Trim RAM (Safe)')
                      : t('一键整理内存（不关软件）', 'Trim Memory (Keep Apps Open)')}
              </LiquidButton>
            )}
          </div>
        </div>
      </div>

      {ctxMenu?.kind === 'group' ? (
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
              const g = ctxMenu.group;
              setCtxMenu(null);
              void trimSingleGroup(g);
            }}
          >
            <Icon name="bolt" />
            <span>{t('仅瘦身内存（不关闭软件）', 'Trim memory only (keep running)')}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="ctx-item danger"
            onClick={() => {
              const g = ctxMenu.group;
              setCtxMenu(null);
              void killSingleGroup(g);
            }}
          >
            <Icon name="close" />
            <span>{t('温和关闭此软件（未保存自动保留）', 'Close gently (preserves unsaved)')}</span>
          </button>
          <div className="ctx-sep" />
          <button
            type="button"
            role="menuitem"
            className="ctx-item"
            onClick={() => {
              const g = ctxMenu.group;
              setCtxMenu(null);
              void setWhitelist(g.key, true, g.name);
            }}
          >
            <Icon name="shield" />
            <span>{t('加入白名单（隐藏并保护）', 'Add to Whitelist (Protect)')}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="ctx-item"
            onClick={() => {
              const p = ctxMenu.group.path;
              setCtxMenu(null);
              api
                .openInExplorer(p)
                .catch((e) => notify(t(`打开失败：${String(e)}`, `Failed to open: ${String(e)}`)));
            }}
          >
            <Icon name="folder" />
            <span>{t('打开程序所在文件夹', 'Open File Location')}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="ctx-item"
            onClick={() => {
              const p = ctxMenu.group.path;
              setCtxMenu(null);
              navigator.clipboard
                .writeText(p)
                .then(() => notify(t('已复制程序路径', 'Copied program path')))
                .catch(() => notify(t('复制失败', 'Copy failed')));
            }}
          >
            <Icon name="copy" />
            <span>{t('复制程序路径', 'Copy Program Path')}</span>
          </button>
          {!isPopup ? (
            <button
              type="button"
              role="menuitem"
              className="ctx-item"
              onClick={() => {
                const g = ctxMenu.group;
                setCtxMenu(null);
                sendChat(
                  t(
                    `我电脑里正在运行「${g.name}」（进程 ${g.exeName}，路径 ${g.path}，占用 ${g.sizeText}），它是干什么用的？可以安全关闭吗？`,
                    `"${g.name}" (${g.exeName}, ${g.path}, using ${g.sizeText}) is running on my PC. What is it and is it safe to close?`,
                  ),
                );
              }}
            >
              <Icon name="spark" />
              <span>{t('问 AI 这是什么 / 能否关闭', 'Ask AI what this is')}</span>
            </button>
          ) : null}
        </div>
      ) : null}

      {ctxMenu?.kind === 'port' ? (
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
              const p = ctxMenu.port;
              setCtxMenu(null);
              navigator.clipboard
                .writeText(`${p.localAddr}:${p.port}`)
                .then(() => notify(t(`已复制 ${p.localAddr}:${p.port}`, `Copied ${p.localAddr}:${p.port}`)))
                .catch(() => notify(t('复制失败', 'Copy failed')));
            }}
          >
            <Icon name="copy" />
            <span>{t('复制监听地址与端口', 'Copy Listen Address & Port')}</span>
          </button>
          {ctxMenu.port.path ? (
            <button
              type="button"
              role="menuitem"
              className="ctx-item"
              onClick={() => {
                const path = ctxMenu.port.path;
                setCtxMenu(null);
                api
                  .openInExplorer(path)
                  .catch((e) => notify(t(`打开失败：${String(e)}`, `Failed to open: ${String(e)}`)));
              }}
            >
              <Icon name="folder" />
              <span>{t('打开程序所在位置', 'Open File Location')}</span>
            </button>
          ) : null}
          {ctxMenu.port.path && (!ctxMenu.port.protected || ctxMenu.port.whitelisted) ? (
            <button
              type="button"
              role="menuitem"
              className="ctx-item"
              onClick={() => {
                const p = ctxMenu.port;
                setCtxMenu(null);
                void setWhitelist(p.path, !p.whitelisted, p.name);
              }}
            >
              <Icon name="shield" />
              <span>
                {ctxMenu.port.whitelisted
                  ? t('移出白名单', 'Remove from Whitelist')
                  : t('加入白名单保护', 'Add to Whitelist')}
              </span>
            </button>
          ) : null}
          {!isPopup ? (
            <button
              type="button"
              role="menuitem"
              className="ctx-item"
              onClick={() => {
                const p = ctxMenu.port;
                setCtxMenu(null);
                sendChat(
                  t(
                    `我电脑上 ${p.localAddr}:${p.port} 端口正被「${p.name}」（${p.exeName}，PID ${p.pid}，占用 ${p.sizeText}${p.parentName ? `，由 ${p.parentName} 启动` : ''}）占用，这是什么服务？可以安全结束释放端口吗？`,
                    `Port ${p.localAddr}:${p.port} is used by "${p.name}" (${p.exeName}, PID ${p.pid}, ${p.sizeText}${p.parentName ? `, parent ${p.parentName}` : ''}). What service is this and is it safe to stop?`,
                  ),
                );
              }}
            >
              <Icon name="spark" />
              <span>{t('问 AI 这是什么服务', 'Ask AI about this port')}</span>
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
