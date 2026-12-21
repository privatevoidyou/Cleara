import { useEffect, useRef } from 'react';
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
 * - 阻尼弹簧滑块 + 实时速度拉长变扁（Squash & Stretch）
 * - 支持直接跨格狂点或按住拖滑切换
 */
export function LiquidSegmented<T extends string>({
  options,
  value,
  onChange,
  width,
  height = 32,
}: {
  options: SegOption<T>[];
  value: T;
  onChange: (v: T) => void;
  theme?: ThemeId;
  height?: number;
  width?: number;
}) {
  const n = Math.max(1, options.length);
  const idx = Math.max(0, options.findIndex((o) => o.value === value));
  const barRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLSpanElement>(null);
  const springRef = useRef({ pos: idx, vel: 0, target: idx });
  const rafRef = useRef<number | null>(null);
  const draggingRef = useRef(false);

  useEffect(() => {
    const el = thumbRef.current;
    if (!el) return;
    springRef.current.target = idx;

    if (prefersReducedMotion()) {
      springRef.current.pos = idx;
      springRef.current.vel = 0;
      el.style.transform = `translate3d(${idx * 100}%, 0, 0)`;
      return;
    }

    let last = performance.now();
    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      const cur = springRef.current;
      const next = stepSpring(cur, cur.target, dt, 430, 30);
      cur.pos = next.pos;
      cur.vel = next.vel;
      const { sx, sy } = stretchFromVelocity(next.vel, 0.2);
      el.style.transform = `translate3d(${(next.pos * 100).toFixed(3)}%, 0, 0) scaleX(${sx.toFixed(4)}) scaleY(${sy.toFixed(4)})`;
      if (!next.settled) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        el.style.transform = `translate3d(${cur.target * 100}%, 0, 0)`;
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
  }, [idx, n]);

  const pickByClientX = (clientX: number) => {
    const bar = barRef.current;
    if (!bar || options.length === 0) return;
    const rect = bar.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(0.9999, (clientX - rect.left) / rect.width));
    const hit = options[Math.floor(ratio * options.length)];
    if (hit && hit.value !== value) {
      onChange(hit.value);
    }
  };

  return (
    <div
      ref={barRef}
      className="seg-bar"
      role="tablist"
      style={{ height, width: width ? `${width}px` : '100%' }}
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
        style={{
          width: `calc((100% - 6px) / ${n})`,
          transform: `translate3d(${idx * 100}%, 0, 0)`,
        }}
      />
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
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
