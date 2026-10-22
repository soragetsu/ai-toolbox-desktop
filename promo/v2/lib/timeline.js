// 节拍网格（PLAN-v2 §4）与两种缓动（§1.5）。所有时间都从这里取，不在场景里写死秒数。
export const BPM = 107.75
export const B = 60 / BPM          // 一拍 0.5568s
export const B0 = 0.012            // 第一拍偏移
export const beat = (k) => B0 + k * B
export const bar = (m) => beat(4 * m)
export const DURATION = 60

export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x))
export const lerp = (a, b, k) => a + (b - a) * k
/** t 在 [a, b] 里的进度（0..1，已夹紧） */
export const prog = (t, a, b) => clamp((t - a) / (b - a))

// 只用这两种缓动
export const easeInOutCubic = (x) => (x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2)
export const easeOutExpo = (x) => (x >= 1 ? 1 : 1 - Math.pow(2, -10 * x))

/** 便捷：t 在 [a,b] 的 easeInOutCubic 进度 */
export const io = (t, a, b) => easeInOutCubic(prog(t, a, b))
/** 便捷：t 在 [a,b] 的 easeOutExpo 进度 */
export const ox = (t, a, b) => easeOutExpo(prog(t, a, b))

/** 阶梯：每 step 秒走一格，每格用 dur 秒的 easeInOutCubic 过渡；返回已走的格数（小数） */
export function steps(t, start, step, dur) {
  if (t < start) return 0
  const n = Math.floor((t - start) / step)
  return n + easeInOutCubic(clamp((t - start - n * step) / dur))
}

/** 包络：a→b 升起、c→d 落下（缓动 inOutCubic） */
export function env(t, a, b, c, d) {
  if (t < a || t > d) return 0
  if (t < b) return io(t, a, b)
  if (t <= c) return 1
  return 1 - io(t, c, d)
}

// 片中色（PLAN-v2 §1.1）
export const C = {
  ink: 0x18181b, inkDeep: 0x0b0b0c,
  paper: 0xf2ede4, paperHi: 0xfdfaf4,
  cinnabar: 0xb8432b, cinnabarLit: 0xe0674b,
}
export const CSS = {
  ink: '#18181B', inkDeep: '#0B0B0C', paper: '#F2EDE4', paperHi: '#FDFAF4', cinnabar: '#B8432B', cinnabarLit: '#E0674B',
}
