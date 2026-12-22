import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { levelPosition, magneticRatio, nearestIndex, ratioFromClientX } from '../lib/effort';
import { useI18n } from '../lib/i18n';
import { prefersReducedMotion, stepSpring, stretchFromVelocity } from '../lib/motion';
import { Icon } from './Icons';

export const EFFORT_LABEL: Record<string, string> = {
  none: '关闭',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '极高',
  max: '最大',
  ultra: 'Ultra',
  persistent: '持久',
};

const EFFORT_HINT: Record<string, string> = {
  none: '直出响应 · 最快速度',
  minimal: '轻量思考 · 快速回复',
  low: '轻快响应 · 适合日常清理问答',
  medium: '速度与深度均衡 · 日常推荐',
  high: '深度分析多盘占用与复杂目录',
  xhigh: '深度推理 · 响应耗时更长',
  max: '高算力深度剖析复杂清理方案',
  ultra: '满格算力全开 · 额度消耗更快',
  persistent: '无限深度模式 · 持久分析复杂任务',
};

export const EFFORT_LABEL_EN: Record<string, string> = {
  none: 'Off',
  minimal: 'Min',
  low: 'Low',
  medium: 'Med',
  high: 'High',
  xhigh: 'XHigh',
  max: 'Max',
  ultra: 'Ultra',
  persistent: 'Max+',
};

const EFFORT_HINT_EN: Record<string, string> = {
  none: 'Direct reply · Fastest speed',
  minimal: 'Light reasoning · Quick reply',
  low: 'Fast & nimble · Great for everyday questions',
  medium: 'Balanced speed & depth · Recommended',
  high: 'Deep multi-drive & directory analysis',
  xhigh: 'Extended reasoning · Slower response',
  max: 'Maximum depth for complex cleanup plans',
  ultra: 'Full reasoning power · Higher quota use',
  persistent: 'Persistent deep analysis mode',
};

interface Props {
  levels: string[];
  value: string;
  defaultLevel?: string;
  modelLabel: string;
  onChange: (e: string) => void;
}

export function EffortControl({ levels, value, defaultLevel = '', modelLabel, onChange }: Props) {
  const { t, isEn } = useI18n();
  const labelsMap = isEn ? EFFORT_LABEL_EN : EFFORT_LABEL;
  const hintsMap = isEn ? EFFORT_HINT_EN : EFFORT_HINT;
  const [open, setOpen] = useState(false);
  const [rect, setRect] = useState<DOMRect | null>(null);
  // 仅在拖动跨过离散档位时触发一次轻量状态更新，避免 pointermove 逐像素触发 React 重渲染
  const [dragIdx, setDragIdx] = useState<number | null>(null);

  const chip = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const trackEl = useRef<HTMLDivElement>(null);
  const rail = useRef<HTMLDivElement>(null);
  const fillRef = useRef<HTMLDivElement>(null);
  const knobRef = useRef<HTMLDivElement>(null);

  const draggingRef = useRef(false);
  const dragRectRef = useRef<DOMRect | null>(null);
  const travelRef = useRef(220);
  const springRef = useRef({ pos: 0, vel: 0, target: 0, ready: false });
  const rafRef = useRef<number | null>(null);

  // 若模型支持 persistent（持久/无限），将其独立为滑轨右侧的圆形 ∞ 按钮
  const hasPersistent = levels.includes('persistent') && levels.length > 2;
  const trackLevels = hasPersistent ? levels.filter((l) => l !== 'persistent') : levels;
  const n = trackLevels.length;

  const isCustom = value !== '' && levels.includes(value);
  const resolvedValue = isCustom ? value : defaultLevel && levels.includes(defaultLevel) ? defaultLevel : '';
  const dragging = dragIdx !== null;
  const isPersistentActive = !dragging && resolvedValue === 'persistent';

  const trackIdx = dragging
    ? dragIdx
    : isPersistentActive
      ? n - 1
      : trackLevels.indexOf(resolvedValue);

  const activeKey = dragging
    ? (trackLevels[trackIdx] ?? '')
    : isPersistentActive
      ? 'persistent'
      : trackIdx >= 0
        ? trackLevels[trackIdx]
        : '';

  const activeWord = activeKey ? (labelsMap[activeKey] ?? activeKey) : t('默认', 'Default');
  const chipLabel = dragging
    ? activeWord
    : isCustom
      ? activeWord
      : defaultLevel && levels.includes(defaultLevel)
        ? t(`默认·${labelsMap[defaultLevel] ?? defaultLevel}`, `Auto·${labelsMap[defaultLevel] ?? defaultLevel}`)
        : t('默认', 'Default');

  const settledRatio = isPersistentActive
    ? 1
    : trackIdx >= 0 && n > 1
      ? trackIdx / (n - 1)
      : trackIdx >= 0
        ? 0.5
        : 0;

  // 严格按各模型真实档位：仅最后一档（以及 ∞ 持久模式）亮起星云炫彩效果，其余档位保持清爽电蓝
  const isCosmic = isPersistentActive || (n >= 2 && trackIdx === n - 1);
  const toneCls = isCosmic ? 'cosmic' : 'base';

  // 触发按钮上的微型强度信号柱
  const totalCount = levels.length;
  const barCount = Math.min(5, Math.max(3, totalCount));
  const globalIdx = activeKey ? levels.indexOf(activeKey) : -1;
  const litBars =
    globalIdx < 0
      ? 0
      : totalCount <= 1
        ? barCount
        : Math.max(1, Math.round(((globalIdx + 1) / totalCount) * barCount));

  // 纯 GPU 合成层更新：精准复刻 03 磨砂透光玻璃环 + 背光胶囊填充（零重排抖动）
  const applyVisual = useCallback((r: number, sx: number, sy: number) => {
    const fill = fillRef.current;
    const knob = knobRef.current;
    const tEl = trackEl.current;
    if (!fill || !knob) return;
    const clamped = Math.min(1, Math.max(0, r));
    const travel = travelRef.current;
    const knobX = clamped * travel;
    const dragScale = draggingRef.current ? 1.07 : 1;
    const maxFillW = tEl ? Math.max(28, tEl.clientWidth - 8) : travel + 28;
    const fillW = Math.min(maxFillW, Math.max(28, knobX + 28));
    fill.style.width = `${fillW.toFixed(2)}px`;
    knob.style.transform = `translate3d(${knobX.toFixed(2)}px, -50%, 0) scale(${(sx * dragScale).toFixed(4)}, ${(sy * dragScale).toFixed(4)})`;
  }, []);

  const ensureSpringRunning = useCallback(() => {
    if (rafRef.current !== null) return;
    let last = performance.now();
    const tick = (now: number) => {
      const st = springRef.current;
      const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
      last = now;
      const isDrag = draggingRef.current;
      const next = stepSpring(st, st.target, dt, isDrag ? 820 : 480, isDrag ? 46 : 31);
      st.pos = next.pos;
      st.vel = next.vel;
      const { sx, sy } = stretchFromVelocity(next.vel * 1.9, 0.10);
      applyVisual(next.pos, sx, sy);
      if (!next.settled) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        applyVisual(st.target, 1, 1);
        rafRef.current = null;
      }
    };
    rafRef.current = requestAnimationFrame(tick);
  }, [applyVisual]);

  useEffect(() => {
    if (!open) {
      springRef.current.ready = false;
      draggingRef.current = false;
      setDragIdx(null);
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
      return;
    }
    const update = () => setRect(chip.current?.getBoundingClientRect() ?? null);
    update();
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (card.current?.contains(t) || chip.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  // 弹窗打开或非拖动状态切换档位时，测量滑轨行程并同步弹簧目标（拖动中不取消 RAF）
  useLayoutEffect(() => {
    if (!open || !rect) return;
    const tEl = trackEl.current;
    if (tEl) {
      travelRef.current = Math.max(0, tEl.clientWidth - 36);
    }
    if (draggingRef.current) return;

    const st = springRef.current;
    st.target = settledRatio;
    if (!st.ready || prefersReducedMotion()) {
      st.pos = settledRatio;
      st.vel = 0;
      st.ready = true;
      applyVisual(settledRatio, 1, 1);
      return;
    }
    ensureSpringRunning();
  }, [open, rect, settledRatio, n, hasPersistent, applyVisual, ensureSpringRunning]);

  useEffect(() => {
    return () => {
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, []);

  const updateDragPointer = (clientX: number) => {
    const rRect = dragRectRef.current ?? rail.current?.getBoundingClientRect() ?? null;
    if (!rRect) return 0;
    const r = ratioFromClientX(clientX, rRect);
    const nextIdx = nearestIndex(r, n);
    const visualR = magneticRatio(r, n, 0.22);
    const st = springRef.current;
    st.target = visualR;
    if (prefersReducedMotion()) {
      st.pos = visualR;
      st.vel = 0;
      applyVisual(visualR, 1, 1);
    } else {
      ensureSpringRunning();
    }
    setDragIdx((prev) => (prev === nextIdx ? prev : nextIdx));
    return r;
  };

  const W = n >= 6 ? (hasPersistent ? 356 : 322) : hasPersistent ? 320 : 292;
  const estH = 166;
  let style: React.CSSProperties = { width: W };
  if (rect) {
    let left = rect.right - W;
    left = Math.min(Math.max(10, left), window.innerWidth - W - 10);
    const spaceBelow = window.innerHeight - rect.bottom - 10;
    if (spaceBelow >= estH || spaceBelow >= rect.top) {
      style = { ...style, left, top: rect.bottom + 8 };
    } else {
      style = { ...style, left, bottom: window.innerHeight - rect.top + 8 };
    }
  }

  const tierSummary = hasPersistent
    ? t(`${n} 档 + ∞`, `${n} levels + ∞`)
    : t(`${n} 档`, `${n} levels`);

  return (
    <>
      <button
        type="button"
        ref={chip}
        className={`eff-chip ${open ? 'open' : ''} ${isCustom ? 'on' : ''} ${isCosmic ? 'cosmic' : ''}`}
        onClick={() => setOpen((o) => !o)}
        title={t(`调整推理强度（当前模型支持 ${tierSummary}）`, `Reasoning effort (${tierSummary})`)}
      >
        <span className={`eff-bars ${isCustom ? 'custom' : ''} ${isCosmic ? 'cosmic' : ''}`} aria-hidden="true">
          {Array.from({ length: barCount }).map((_, bi) => (
            <i
              key={bi}
              className={bi < litBars ? 'lit' : ''}
              style={{ height: `${5 + bi * 2}px` }}
            />
          ))}
        </span>
        <span className="eff-chip-txt">{chipLabel}</span>
      </button>

      {open && rect
        ? createPortal(
            <div className={`eff-card sci-eff popover-surface tone-${toneCls}`} ref={card} style={style}>
              <div className={`sci-card-aura ${isCosmic ? 'on' : ''}`} aria-hidden="true" />
              <div className={`sci-card-sheen ${isCosmic ? 'on' : ''}`} aria-hidden="true" />
              <div className={`sci-card-backlight ${isCosmic ? 'on' : ''}`} aria-hidden="true" />

              {isCustom ? (
                <button
                  type="button"
                  className="sci-corner-reset"
                  onClick={() => onChange('')}
                  title={t('恢复模型默认推理强度', 'Reset to model default')}
                  aria-label={t('恢复默认推理强度', 'Reset to default')}
                >
                  <Icon name="refresh" />
                </button>
              ) : null}

              <div className="sci-eff-head">
                <div className="sci-eff-titleline">
                  <span className={`sci-eff-tier tone-${toneCls}`}>{activeWord}</span>
                  <span className="sci-eff-model">
                    {modelLabel} · {tierSummary}
                  </span>
                </div>
                <div className="sci-eff-hint">
                  {activeKey
                    ? (hintsMap[activeKey] ?? t('拖动或点击刻度即刻生效', 'Drag or click to apply'))
                    : t('跟随模型默认思考深度', 'Uses model default reasoning depth')}
                </div>
              </div>

              <div className="sci-eff-row">
                <div className="sci-track-col">
                  <div
                    ref={trackEl}
                    className={`sci-track tone-${toneCls} ${dragging ? 'dragging' : ''}`}
                    role="slider"
                    tabIndex={0}
                    aria-valuemin={0}
                    aria-valuemax={Math.max(0, levels.length - 1)}
                    aria-valuenow={Math.max(0, globalIdx)}
                    aria-valuetext={activeWord}
                    aria-label={t('推理强度', 'Reasoning effort')}
                    onPointerDown={(e) => {
                      e.currentTarget.setPointerCapture(e.pointerId);
                      draggingRef.current = true;
                      travelRef.current = Math.max(1, e.currentTarget.clientWidth - 36);
                      dragRectRef.current = rail.current?.getBoundingClientRect() ?? null;
                      updateDragPointer(e.clientX);
                    }}
                    onPointerMove={(e) => {
                      if (!draggingRef.current) return;
                      updateDragPointer(e.clientX);
                    }}
                    onPointerUp={(e) => {
                      if (!draggingRef.current) return;
                      const r = updateDragPointer(e.clientX);
                      draggingRef.current = false;
                      dragRectRef.current = null;
                      const finalIdx = nearestIndex(r, n);
                      const lv = trackLevels[finalIdx];
                      const snappedRatio = n > 1 ? finalIdx / (n - 1) : 0.5;
                      springRef.current.target = snappedRatio;
                      if (prefersReducedMotion()) {
                        springRef.current.pos = snappedRatio;
                        springRef.current.vel = 0;
                        applyVisual(snappedRatio, 1, 1);
                      } else {
                        ensureSpringRunning();
                      }
                      setDragIdx(null);
                      if (lv && lv !== value) {
                        onChange(lv);
                      }
                    }}
                    onPointerCancel={() => {
                      draggingRef.current = false;
                      dragRectRef.current = null;
                      springRef.current.target = settledRatio;
                      if (prefersReducedMotion()) {
                        springRef.current.pos = settledRatio;
                        springRef.current.vel = 0;
                        applyVisual(settledRatio, 1, 1);
                      } else {
                        ensureSpringRunning();
                      }
                      setDragIdx(null);
                    }}
                    onWheel={(e) => {
                      if (draggingRef.current || levels.length <= 1) return;
                      e.preventDefault();
                      const dir = e.deltaY < 0 || e.deltaX > 0 ? 1 : -1;
                      const rawIdx = activeKey ? levels.indexOf(activeKey) : 0;
                      const baseIdx = rawIdx < 0 ? 0 : rawIdx;
                      const nextIdx = Math.max(0, Math.min(levels.length - 1, baseIdx + dir));
                      const lv = levels[nextIdx];
                      if (lv && lv !== value) onChange(lv);
                    }}
                    onKeyDown={(e) => {
                      const rawIdx = activeKey ? levels.indexOf(activeKey) : -1;
                      if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
                        e.preventDefault();
                        const nextIdx = rawIdx < 0 ? 0 : Math.min(levels.length - 1, rawIdx + 1);
                        onChange(levels[nextIdx]);
                      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
                        e.preventDefault();
                        const nextIdx = rawIdx < 0 ? 0 : Math.max(0, rawIdx - 1);
                        onChange(levels[nextIdx]);
                      } else if (e.key === 'Home') {
                        e.preventDefault();
                        if (levels[0]) onChange(levels[0]);
                      } else if (e.key === 'End') {
                        e.preventDefault();
                        if (levels.length > 0) onChange(levels[levels.length - 1]);
                      }
                    }}
                  >
                    <div className="sci-fill-clip" aria-hidden="true">
                      <div ref={fillRef} className={`sci-fill ${isCosmic ? 'cosmic' : ''}`} />
                      <div className={`sci-stars ${isCosmic ? 'on' : ''}`}>
                        <span className="sci-star" style={{ left: '16%', top: '7px' }}>✦</span>
                        <span className="sci-star sm" style={{ left: '46%', top: '13px' }}>✦</span>
                        <span className="sci-star d2" style={{ left: '72%', top: '6px' }}>✦</span>
                      </div>
                    </div>

                    <div className="sci-knob-rail" ref={rail} aria-hidden="true">
                      <div ref={knobRef} className={`sci-knob ${isCosmic ? 'cosmic' : ''}`} />
                    </div>
                  </div>

                  <div className="sci-mini-stops">
                    {trackLevels.map((lv, i) => {
                      const isCur = !isPersistentActive && i === trackIdx;
                      const isDef = lv === defaultLevel;
                      return (
                        <button
                          key={lv}
                          type="button"
                          className={`${isCur ? 'on' : ''} ${isCur && isCosmic ? 'cosmic' : ''} ${isDef ? 'def' : ''}`}
                          style={{ left: `${levelPosition(i, n)}%` }}
                          onClick={() => onChange(lv)}
                          title={
                            isDef
                              ? t(`${labelsMap[lv] ?? lv}（模型默认）`, `${labelsMap[lv] ?? lv} (Default)`)
                              : (labelsMap[lv] ?? lv)
                          }
                        >
                          {labelsMap[lv] ?? lv}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {hasPersistent ? (
                  <button
                    type="button"
                    className={`sci-side-btn inf ${isPersistentActive ? 'on' : ''}`}
                    onClick={() => onChange(isPersistentActive ? trackLevels[n - 1] : 'persistent')}
                    title={t('持久深度推理模式（Persistent）', 'Persistent deep reasoning')}
                    aria-pressed={isPersistentActive}
                    aria-label={t('持久深度推理', 'Persistent reasoning')}
                  >
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                      <path d="M18.178 8c5.096 0 5.096 8 0 8-5.095 0-7.133-8-12.739-8-4.585 0-4.585 8 0 8 5.606 0 7.644-8 12.74-8z" />
                    </svg>
                  </button>
                ) : null}
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}
