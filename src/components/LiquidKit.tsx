import { useCallback, useLayoutEffect, useRef } from 'react';
import {
  applyPointerGlow,
  prefersReducedMotion,
  stepSpring,
  stretchFromVelocity,
  tiltFromPointer,
} from '../lib/motion';
import type { ThemeId } from '../types';

export interface SegOption<T extends string> {
  value: T;
  label: string;
}

/**
 * 速度拉伸液态页签（Apple / Lost Cat 07 号手感）：
 * - 动态测量激活项真实几何位置与宽度，支持任意不等长选项且零挤压重叠
 * - 阻尼弹簧滑块 + 实时速度拉长变扁（Squash & Stretch）
 * - 支持直接跨格狂点或按住拖滑切换
 */
export function LiquidSegmented<T extends string>({
  options,
  value,
  onChange,
  width,
  fullWidth = false,
  height = 32,
}: {
  options: SegOption<T>[];
  value: T;
  onChange: (v: T) => void;
  theme?: ThemeId;
  height?: number;
  width?: number;
  fullWidth?: boolean;
}) {
  const idx = Math.max(0, options.findIndex((o) => o.value === value));
  const barRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLSpanElement>(null);
  const btnRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const springRef = useRef({
    x: 0,
    vx: 0,
    w: 0,
    vw: 0,
    targetX: 0,
    targetW: 0,
    ready: false,
  });
  const rafRef = useRef<number | null>(null);
  const draggingRef = useRef(false);

  const measureActive = useCallback((): { x: number; w: number } | null => {
    const btn = btnRefs.current[idx];
    if (!btn) return null;
    const x = btn.offsetLeft;
    const w = btn.offsetWidth;
    if (w <= 0) return null;
    return { x, w };
  }, [idx]);

  const applyThumb = (el: HTMLSpanElement, x: number, w: number, sx = 1, sy = 1) => {
    el.style.width = `${w.toFixed(2)}px`;
    el.style.transform = `translate3d(${x.toFixed(2)}px, 0, 0) scaleX(${sx.toFixed(4)}) scaleY(${sy.toFixed(4)})`;
    el.style.opacity = '1';
  };

  useLayoutEffect(() => {
    const el = thumbRef.current;
    const bar = barRef.current;
    if (!el || !bar) return;

    const syncTarget = (snapImmediate: boolean) => {
      const m = measureActive();
      if (!m) return;
      const cur = springRef.current;
      cur.targetX = m.x;
      cur.targetW = m.w;

      if (!cur.ready || snapImmediate || prefersReducedMotion()) {
        cur.x = m.x;
        cur.w = m.w;
        cur.vx = 0;
        cur.vw = 0;
        cur.ready = true;
        applyThumb(el, m.x, m.w);
        return;
      }

      if (rafRef.current !== null) return;
      let last = performance.now();
      const tick = (now: number) => {
        const dt = (now - last) / 1000;
        last = now;
        const st = springRef.current;
        const nx = stepSpring({ pos: st.x, vel: st.vx }, st.targetX, dt, 430, 30);
        const nw = stepSpring({ pos: st.w, vel: st.vw }, st.targetW, dt, 430, 32);
        st.x = nx.pos;
        st.vx = nx.vel;
        st.w = nw.pos;
        st.vw = nw.vel;
        const normVel = st.targetW > 0 ? nx.vel / Math.max(48, st.targetW) : 0;
        const { sx, sy } = stretchFromVelocity(normVel, 0.16);
        applyThumb(el, st.x, Math.max(12, st.w), sx, sy);
        if (!nx.settled || !nw.settled) {
          rafRef.current = requestAnimationFrame(tick);
        } else {
          st.x = st.targetX;
          st.w = st.targetW;
          st.vx = 0;
          st.vw = 0;
          applyThumb(el, st.targetX, st.targetW);
          rafRef.current = null;
        }
      };
      rafRef.current = requestAnimationFrame(tick);
    };

    syncTarget(false);

    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        syncTarget(true);
      });
      ro.observe(bar);
    }

    return () => {
      ro?.disconnect();
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [idx, options.length, width, fullWidth, measureActive]);

  const pickByClientX = (clientX: number) => {
    if (options.length === 0) return;
    let bestIdx = -1;
    for (let i = 0; i < options.length; i += 1) {
      const btn = btnRefs.current[i];
      if (!btn) continue;
      const r = btn.getBoundingClientRect();
      if (clientX >= r.left && clientX <= r.right) {
        bestIdx = i;
        break;
      }
    }
    if (bestIdx < 0) {
      const bar = barRef.current;
      if (!bar) return;
      const rect = bar.getBoundingClientRect();
      if (rect.width <= 0) return;
      const ratio = Math.max(0, Math.min(0.9999, (clientX - rect.left) / rect.width));
      bestIdx = Math.floor(ratio * options.length);
    }
    const hit = options[bestIdx];
    if (hit && hit.value !== value) {
      onChange(hit.value);
    }
  };

  const isStretched = typeof width === 'number' || fullWidth;

  return (
    <div
      ref={barRef}
      className={`seg-bar ${isStretched ? 'seg-stretch' : 'seg-auto'}`}
      role="tablist"
      style={{
        height,
        width: typeof width === 'number' ? `${width}px` : fullWidth ? '100%' : undefined,
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        draggingRef.current = true;
        e.currentTarget.setPointerCapture(e.pointerId);
        pickByClientX(e.clientX);
      }}
      onPointerMove={(e) => {
        if (draggingRef.current) {
          pickByClientX(e.clientX);
        }
      }}
      onPointerUp={(e) => {
        if (!draggingRef.current) return;
        draggingRef.current = false;
        try {
          e.currentTarget.releasePointerCapture(e.pointerId);
        } catch {
          /* ignore */
        }
      }}
      onPointerCancel={() => {
        draggingRef.current = false;
      }}
    >
      <span
        ref={thumbRef}
        className="seg-thumb"
        aria-hidden="true"
        style={{ opacity: 0 }}
      />
      {options.map((opt, i) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            ref={(node) => {
              btnRefs.current[i] = node;
            }}
            type="button"
            role="tab"
            aria-selected={active}
            className={`seg-btn ${active ? 'on' : ''}`}
            onClick={() => onChange(opt.value)}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

/** 极简 macOS 风格触感弹簧开关（按下微拉长、回弹过冲克制） */
export function LiquidSwitch({
  checked,
  onChange,
  disabled = false,
  label,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  label?: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={`fswitch ${checked ? 'on' : ''}`}
      onClick={(e) => {
        e.stopPropagation();
        if (!disabled) onChange(!checked);
      }}
    >
      <span className="fswitch-knob" />
    </button>
  );
}

/** 高级克制质感按钮（指针边缘追光 + 可选丝绸斜扫光泽 + 弹簧微按压） */
export function LiquidButton({
  variant = 'glass',
  size = 'md',
  sheen = false,
  className = '',
  onPointerMove,
  children,
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'glass' | 'jelly' | 'danger';
  size?: 'sm' | 'md';
  sheen?: boolean;
}) {
  const mapped = variant === 'jelly' ? 'primary' : variant;
  return (
    <button
      type="button"
      {...rest}
      className={`fbtn fbtn-${mapped} fbtn-${size} ${sheen ? 'has-sheen' : ''} ${className}`}
      onPointerMove={(e) => {
        if (!rest.disabled) {
          applyPointerGlow(e.currentTarget, e.clientX, e.clientY);
        }
        onPointerMove?.(e);
      }}
    >
      <span className="fbtn-inner">{children}</span>
    </button>
  );
}

/**
 * 典藏全息烫金倾斜卡（Lost Cat 14 号克制桌面版）：
 * - 极轻 3D 透视微倾（±3° 内，不眩晕）
 * - 随指针漂移的烫金/虹彩斜光带 + 边缘追光 + 反向软阴影
 * - 纯 DOM CSS 变量直写，悬停移动零 React 重渲染
 */
export function HoloFoilCard({
  as = 'div',
  maxDeg = 3.0,
  foil = 'subtle',
  className = '',
  children,
  onClick,
  title,
  disabled,
}: {
  as?: 'div' | 'button';
  maxDeg?: number;
  foil?: 'subtle' | 'gold';
  className?: string;
  children: React.ReactNode;
  onClick?: (e: React.MouseEvent<HTMLElement>) => void;
  title?: string;
  disabled?: boolean;
}) {
  const ref = useRef<HTMLElement | null>(null);

  const handleMove = (e: React.PointerEvent<HTMLElement>) => {
    const el = ref.current;
    if (!el || disabled) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const px = (e.clientX - rect.left) / rect.width;
    const py = (e.clientY - rect.top) / rect.height;
    el.style.setProperty('--mx', `${(px * 100).toFixed(1)}%`);
    el.style.setProperty('--my', `${(py * 100).toFixed(1)}%`);
    if (prefersReducedMotion()) return;
    const { rx, ry, shx, shy, angle } = tiltFromPointer(px * 2 - 1, py * 2 - 1, maxDeg);
    el.style.setProperty('--rx', `${rx.toFixed(2)}deg`);
    el.style.setProperty('--ry', `${ry.toFixed(2)}deg`);
    el.style.setProperty('--shx', `${shx.toFixed(1)}px`);
    el.style.setProperty('--shy', `${shy.toFixed(1)}px`);
    el.style.setProperty('--foil-ang', `${angle.toFixed(1)}deg`);
  };

  const handleLeave = () => {
    const el = ref.current;
    if (!el) return;
    el.style.setProperty('--rx', '0deg');
    el.style.setProperty('--ry', '0deg');
    el.style.setProperty('--shx', '0px');
    el.style.setProperty('--shy', '6px');
  };

  const cls = `holo-card holo-${foil} ${className}`;
  if (as === 'button') {
    return (
      <button
        ref={(node) => {
          ref.current = node;
        }}
        type="button"
        disabled={disabled}
        title={title}
        className={cls}
        onClick={onClick}
        onPointerMove={handleMove}
        onPointerLeave={handleLeave}
      >
        <span className="holo-sheen" aria-hidden="true" />
        <span className="holo-rim" aria-hidden="true" />
        {children}
      </button>
    );
  }
  return (
    <div
      ref={(node) => {
        ref.current = node;
      }}
      title={title}
      className={cls}
      onClick={onClick}
      onPointerMove={handleMove}
      onPointerLeave={handleLeave}
    >
      <span className="holo-sheen" aria-hidden="true" />
      <span className="holo-rim" aria-hidden="true" />
      {children}
    </div>
  );
}
