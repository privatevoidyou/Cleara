/**
 * Cleara 高级克制动效核心：
 * - 阻尼弹簧步进（速度拉伸液态滑块 / 侧栏灵动浮标）
 * - 速度挤压拉伸曲线（Squash & Stretch）
 * - 克制 3D 倾斜与全息烫金光泽坐标解算
 */

export interface SpringState {
  pos: number;
  vel: number;
}

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** 固定时间步阻尼弹簧求解（半隐式欧拉，dt 限幅防切后台爆帧） */
export function stepSpring(
  state: SpringState,
  target: number,
  dtSec: number,
  stiffness = 420,
  damping = 29,
): { pos: number; vel: number; settled: boolean } {
  const dt = Math.min(Math.max(dtSec, 0.001), 0.032);
  const disp = state.pos - target;
  const acc = -stiffness * disp - damping * state.vel;
  const vel = state.vel + acc * dt;
  const pos = state.pos + vel * dt;
  const settled = Math.abs(pos - target) < 0.0015 && Math.abs(vel) < 0.008;
  return settled ? { pos: target, vel: 0, settled: true } : { pos, vel, settled: false };
}

/** 由瞬时速度解算克制的液态拉伸形变（横向拉长 + 纵向微压，守恒体积感） */
export function stretchFromVelocity(
  vel: number,
  maxStretch = 0.19,
): { sx: number; sy: number } {
  const speed = Math.abs(vel);
  const t = 1 - Math.exp(-speed * 0.09);
  const sx = 1 + t * maxStretch;
  const sy = 1 - t * maxStretch * 0.48;
  return { sx, sy };
}

/** 由归一化指针坐标 (-1..1) 解算克制 3D 倾角、反向软阴影偏移与全息斜光角度 */
export function tiltFromPointer(
  nx: number,
  ny: number,
  maxDeg = 3.2,
): { rx: number; ry: number; shx: number; shy: number; angle: number } {
  const cx = Math.max(-1, Math.min(1, nx));
  const cy = Math.max(-1, Math.min(1, ny));
  const rx = -cy * maxDeg;
  const ry = cx * maxDeg;
  const shx = -cx * 8;
  const shy = -cy * 6 + 6;
  const angle = 118 + cx * 24 - cy * 14;
  return { rx, ry, shx, shy, angle };
}

/** 轻量无重渲染指针追光绑定（直接写 DOM CSS 变量 --mx / --my） */
export function applyPointerGlow(el: HTMLElement, clientX: number, clientY: number): void {
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return;
  const x = ((clientX - rect.left) / rect.width) * 100;
  const y = ((clientY - rect.top) / rect.height) * 100;
  el.style.setProperty('--mx', `${x.toFixed(1)}%`);
  el.style.setProperty('--my', `${y.toFixed(1)}%`);
}
