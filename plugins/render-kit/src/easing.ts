/**
 * 动效数学：平滑 / 回弹 / 衰减落定 / 贝塞尔路径 / 描边生长。全部是 0–1 进度（或帧号）的纯函数，不读时钟。
 * 改编自 adu-motion-video（MIT），版权声明见 ../THIRD-PARTY-NOTICES.md。
 * 进度用 html.ts 的 progress(f, a, b) 从帧号求；这里的函数只管曲线形状。
 */
import { clamp, num, progress } from './html'

/** 五次平滑（smootherstep）：起止斜率与曲率都为 0，比 inOutCubic 更「软」 */
export const smooth5 = (x: number) => {
  const t = clamp(x, 0, 1)
  return t * t * t * (t * (t * 6 - 15) + 10)
}

/** 五次缓出：冲得快、落得稳 */
export const out5 = (x: number) => 1 - (1 - clamp(x, 0, 1)) ** 5

/** 指数缓出：开头极快，到 1 时精确落在 1 */
export const expo = (x: number) => (x >= 1 ? 1 : x <= 0 ? 0 : 1 - 2 ** (-10 * x))

/** 过冲回弹（c1 = 1.6，比 html.ease.outBack 的 1.70158 稍收敛） */
export const back = (x: number) => {
  const c1 = 1.6
  const c3 = c1 + 1
  const t = clamp(x, 0, 1)
  return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2
}

/** 近临界阻尼弹簧：从 0 冲过 1 再落定，约 2 次可见回摆 */
export const spring = (x: number) => (x >= 1 ? 1 : x <= 0 ? 0 : 1 - Math.exp(-7 * x) * Math.cos(8.5 * x) * (1 - x * 0.2))

/** 衰减振荡落定：比 spring 摆得更明显、落得更慢，适合「落位」 */
export const settle = (x: number) => (x >= 1 ? 1 : x <= 0 ? 0 : 1 - Math.exp(-8 * x) * (Math.cos(10 * x) + 0.28 * Math.sin(10 * x)))

/** 可见度包络：[a, b) 内淡入 fade 帧、淡出 fade 帧；b = null 表示不淡出 */
export function vis(f: number, a: number, b: number | null, fade: number): number {
  const fin = progress(f, a, a + fade)
  return b === null ? fin : fin * (1 - progress(f, b - fade, b))
}

export type Point = [number, number]

/** 三次贝塞尔：p ∈ [0, 1]，a / d 为端点，b / c 为控制点；p 越界时按多项式外推（配合回弹曲线可以冲过终点） */
export function bezier(a: Point, b: Point, c: Point, d: Point, p: number): Point {
  const q = 1 - p
  const w0 = q * q * q
  const w1 = 3 * q * q * p
  const w2 = 3 * q * p * p
  const w3 = p * p * p
  return [w0 * a[0] + w1 * b[0] + w2 * c[0] + w3 * d[0], w0 * a[1] + w1 * b[1] + w2 * c[1] + w3 * d[1]]
}

/** 三次贝塞尔的 SVG 路径串（M … C …），坐标取整到 3 位小数 */
export const bezierPath = (a: Point, b: Point, c: Point, d: Point) =>
  `M ${num(a[0])} ${num(a[1])} C ${num(b[0])} ${num(b[1])}, ${num(c[0])} ${num(c[1])}, ${num(d[0])} ${num(d[1])}`

/**
 * 描边生长：给 <path pathLength="1">（或 line / circle 等）的属性，p = 0 全隐、p = 1 全显。
 * 用 pathLength 归一化，不需要量真实路径长度（那要 DOM），所以在 Node 里就能出每帧快照。
 */
export function strokeDash(p: number): { pathLength: number; 'stroke-dasharray': number; 'stroke-dashoffset': string } {
  return { pathLength: 1, 'stroke-dasharray': 1, 'stroke-dashoffset': num(1 - clamp(p, 0, 1)) }
}
