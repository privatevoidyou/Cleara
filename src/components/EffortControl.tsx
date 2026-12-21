import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { levelPosition, magneticRatio, nearestIndex, ratioFromClientX } from '../lib/effort';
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

interface Props {
  levels: string[];
  value: string;
  defaultLevel?: string;
  modelLabel: string;
  onChange: (e: string) => void;
}

export function EffortControl({ levels, value, defaultLevel = '', modelLabel, onChange }: Props) {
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

  const activeWord = activeKey ? (EFFORT_LABEL[activeKey] ?? activeKey) : '默认';
  const chipLabel = dragging
    ? activeWord
    : isCustom
      ? activeWord
      : defaultLevel && levels.includes(defaultLevel)
        ? `默认·${EFFORT_LABEL[defaultLevel] ?? defaultLevel}`
        : '默认';

  const settledRatio = isPersistentActive
    ? 1
    : trackIdx >= 0 && n > 1
      ? trackIdx / (n - 1)
      : trackIdx >= 0
        ? 1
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

  // 纯 GPU 合成层更新：仅操作 transform（零 layout / 零 repaint / 零卡顿）
  const applyVisual = useCallback((r: number, sx: number, sy: number) => {
    const fill = fillRef.current;
    const knob = knobRef.current;
    if (!fill || !knob) return;
    const clamped = Math.min(1, Math.max(0, r));
    const travel = travelRef.current;
    const fillOffset = -(1 - clamped) * travel;
    const knobX = clamped * travel;
    const dragScale = draggingRef.current ? 1.06 : 1;
    fill.style.transform = `translate3d(${fillOffset.toFixed(2)}px, 0, 0)`;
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
      travelRef.current = Math.max(0, tEl.clientWidth - 32);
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

  const tierSummary = hasPersistent ? `${n} 档 + ∞` : `${n} 档`;

  return (
    <>
      <button
        type="button"
        ref={chip}
        className={`eff-chip ${open ? 'open' : ''} ${isCustom ? 'on' : ''} ${isCosmic ? 'cosmic' : ''}`}
        onClick={() => setOpen((o) => !o)}
        title={`调整推理强度（当前模型支持 ${tierSummary}）`}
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
              {isCustom ? (
                <button
                  type="button"
                  className="sci-corner-reset"
                  onClick={() => onChange('')}
                  title="恢复模型默认推理强度"
                  aria-label="恢复默认推理强度"
                >
                  <Icon name="refresh" />
                </button>
              ) : null}

              <div className="sci-eff-head">
                <div className={`sci-eff-tier tone-${toneCls}`}>{activeWord}</div>
                <div className="sci-eff-model">
                  {modelLabel} · {tierSummary}
                </div>
                <div className="sci-eff-hint">
                  {activeKey ? (EFFORT_HINT[activeKey] ?? '拖动或点击刻度即刻生效') : '跟随模型默认思考深度'}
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
                    aria-valuemax={Math.max(0, n - 1)}
                    aria-valuenow={Math.max(0, trackIdx)}
                    aria-valuetext={activeWord}
                    aria-label="推理强度"
                    onPointerDown={(e) => {
                      e.currentTarget.setPointerCapture(e.pointerId);
                      draggingRef.current = true;
                      travelRef.current = Math.max(0, e.currentTarget.clientWidth - 32);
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
                      const snappedRatio = n > 1 ? finalIdx / (n - 1) : 1;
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
                    onKeyDown={(e) => {
                      const rawIdx = activeKey ? levels.indexOf(activeKey) : -1;
                      if (e.key === 'ArrowRight') {
                        e.preventDefault();
                        const nextIdx = rawIdx < 0 ? 0 : Math.min(levels.length - 1, rawIdx + 1);
                        onChange(levels[nextIdx]);
                      } else if (e.key === 'ArrowLeft') {
                        e.preventDefault();
                        const nextIdx = rawIdx < 0 ? 0 : Math.max(0, rawIdx - 1);
                        onChange(levels[nextIdx]);
                      }
                    }}
                  >
                    <div className={`sci-track-glow ${isCosmic ? 'on' : ''}`} aria-hidden="true" />

                    <div className="sci-capsule-clip">
                      <div ref={fillRef} className="sci-fill" />

                      {/* 满格流光溢彩星云层：固定在轨道坐标系内，绝不随滑块拖动位移；纯 GPU transform + opacity 合成 */}
                      <div className={`sci-cosmic-stage ${isCosmic ? 'on' : ''}`} aria-hidden="true">
                        <div className="sci-aurora-flow" />
                        <div className="sci-aurora-sheen" />
                        <svg
                          className="sci-stars-svg layer-a"
                          viewBox="0 0 260 32"
                          preserveAspectRatio="none"
                        >
                          <path
                            d="M24 5.5 Q24 9.5 28 9.5 Q24 9.5 24 13.5 Q24 9.5 20 9.5 Q24 9.5 24 5.5 Z"
                            fill="#ffffff"
                            stroke="none"
                            opacity="0.95"
                          />
                          <path
                            d="M116 14.5 Q116 18 119.5 18 Q116 18 116 21.5 Q116 18 112.5 18 Q116 18 116 14.5 Z"
                            fill="#f5d0fe"
                            stroke="none"
                            opacity="0.92"
                          />
                          <path
                            d="M196 6.5 Q196 10.5 200 10.5 Q196 10.5 196 14.5 Q196 10.5 192 10.5 Q196 10.5 196 6.5 Z"
                            fill="#ffffff"
                            stroke="none"
                            opacity="0.96"
                          />
                          <circle cx="44" cy="22" r="1.2" fill="#ffffff" stroke="none" opacity="0.88" />
                          <circle cx="72" cy="9" r="1.35" fill="#e0f2fe" stroke="none" opacity="0.90" />
                          <circle cx="96" cy="24" r="0.95" fill="#ffffff" stroke="none" opacity="0.78" />
                          <circle cx="144" cy="8" r="1.15" fill="#ffffff" stroke="none" opacity="0.86" />
                          <circle cx="168" cy="23" r="1.3" fill="#f3e8ff" stroke="none" opacity="0.90" />
                          <circle cx="216" cy="21" r="1.05" fill="#ffffff" stroke="none" opacity="0.84" />
                        </svg>
                        <svg
                          className="sci-stars-svg layer-b"
                          viewBox="0 0 260 32"
                          preserveAspectRatio="none"
                        >
                          <path
                            d="M64 17 Q64 20 67 20 Q64 20 64 23 Q64 20 61 20 Q64 20 64 17 Z"
                            fill="#bae6fd"
                            stroke="none"
                            opacity="0.90"
                          />
                          <path
                            d="M158 10 Q158 13.5 161.5 13.5 Q158 13.5 158 17 Q158 13.5 154.5 13.5 Q158 13.5 158 10 Z"
                            fill="#ffffff"
                            stroke="none"
                            opacity="0.92"
                          />
                          <circle cx="14" cy="20" r="1.0" fill="#bae6fd" stroke="none" opacity="0.80" />
                          <circle cx="36" cy="13" r="0.85" fill="#ffffff" stroke="none" opacity="0.72" />
                          <circle cx="84" cy="16" r="1.1" fill="#ffffff" stroke="none" opacity="0.82" />
                          <circle cx="130" cy="24" r="1.25" fill="#fae8ff" stroke="none" opacity="0.88" />
                          <circle cx="182" cy="18" r="0.95" fill="#ffffff" stroke="none" opacity="0.80" />
                          <circle cx="208" cy="13" r="1.15" fill="#e9d5ff" stroke="none" opacity="0.88" />
                          <circle cx="224" cy="24" r="0.9" fill="#ffffff" stroke="none" opacity="0.76" />
                        </svg>
                        <div className="sci-cosmic-rim" />
                      </div>

                      <div className={`sci-dots-layer ${isCosmic ? 'hidden' : ''}`} ref={rail} aria-hidden="true">
                        {trackLevels.map((lv, i) => {
                          const passed = trackIdx >= 0 && i <= trackIdx;
                          const isDef = lv === defaultLevel;
                          return (
                            <span
                              key={lv}
                              className={`sci-dot ${passed ? 'lit' : ''} ${isDef ? 'def' : ''}`}
                              style={{ left: `${levelPosition(i, n)}%` }}
                            />
                          );
                        })}
                      </div>
                    </div>

                    <div className="sci-knob-rail" aria-hidden="true">
                      <div ref={knobRef} className={`sci-knob ${isCosmic ? 'cosmic' : ''}`} />
                    </div>
                  </div>

                  {/* 刻度文字与滑轨圆点同坐标系对齐，绝不偏移到右侧按钮下方 */}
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
                          title={isDef ? `${EFFORT_LABEL[lv] ?? lv}（模型默认）` : (EFFORT_LABEL[lv] ?? lv)}
                        >
                          {EFFORT_LABEL[lv] ?? lv}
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
                    title="持久深度推理模式（Persistent）"
                    aria-pressed={isPersistentActive}
                    aria-label="持久深度推理"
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
