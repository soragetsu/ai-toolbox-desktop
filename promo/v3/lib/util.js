// 通用小工具：缓动、插值、可复现随机数。全部是纯函数，时间只从参数 t 来。
export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x))
export const lerp = (a, b, k) => a + (b - a) * k
export const inv = (a, b, x) => clamp((x - a) / (b - a))
export const smooth = (x) => x * x * (3 - 2 * x)
export const sstep = (a, b, x) => smooth(inv(a, b, x))
export const easeOutCubic = (x) => 1 - Math.pow(1 - x, 3)
export const easeInCubic = (x) => x * x * x
export const easeInOutCubic = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2)
export const easeOutQuint = (x) => 1 - Math.pow(1 - x, 5)
export const easeInOutSine = (x) => -(Math.cos(Math.PI * x) - 1) / 2

/** mulberry32：同一个 seed 永远得到同一串数 */
export function rng(seed) {
  let a = seed >>> 0
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 三次贝塞尔（标量） */
export const bez = (p0, p1, p2, p3, k) => {
  const m = 1 - k
  return m * m * m * p0 + 3 * m * m * k * p1 + 3 * m * k * k * p2 + k * k * k * p3
}

/** '#RRGGBB' → [r,g,b] 0–1（不做色彩空间转换：全片在 sRGB 值上直接混合，和 AE 默认一致） */
export const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
