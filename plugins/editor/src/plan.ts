/**
 * 混剪版本规划（纯函数，不碰 ffmpeg）：决定每个版本用哪些片段、什么顺序、每段多长。
 * - 不给目标时长：用全部片段，只打乱顺序（与 v1 的 makeOrders 完全一致）
 * - 给目标时长（抽片 / 按配音配片）：洗牌后依次取，直到累计 ≥ 目标，最后一段裁到正好对齐；
 *   素材总长不够时按新的洗牌顺序循环使用
 */

export interface PlanClip {
  /** 片段在成片中的最长可用时长（resolveClip 之后的 duration） */
  duration: number
  isImage?: boolean
}

export interface PlanSegment {
  /** 片段下标（对应输入 clips） */
  index: number
  /** 本段在成片中的时长：≤ 片段时长；仅末段可能因对齐略长（冻结末帧，≤ MERGE_TAIL） */
  duration: number
}

export interface PlanInput {
  clips: PlanClip[]
  /** 版本序号（从 0 开始） */
  variant: number
  seed: number
  /** 目标正片时长（秒）；不传 = 用全部片段 */
  target?: number
  /** 第一个版本保持原始顺序，默认 true */
  keepFirstOrder?: boolean
  /** 之前版本的组合（planKey），尽量避开 */
  avoid?: Iterable<string>
}

export interface VariantPlan {
  segments: PlanSegment[]
  /** 实际用到的片段下标（按出现顺序，可重复） */
  clips: number[]
  duration: number
  /** 素材不够，循环使用了 */
  looped: boolean
  key: string
}

/** 末段剩余不足这么长时并入上一段（避免一闪而过的碎片），单位秒 */
export const MERGE_TAIL = 0.2
const TRIES = 30
const n3 = (x: number) => Number(x.toFixed(3))

export const planKey = (segments: PlanSegment[]) => segments.map((s) => s.index).join('-')

/** 单个版本的规划：同样的输入（含 avoid）总得到同样的结果 */
export function planVariant(input: PlanInput): VariantPlan {
  const len = input.clips.length
  if (!len) throw new Error('至少需要一个片段')
  const keepFirst = input.keepFirstOrder ?? true
  const avoid = new Set(input.avoid ?? [])
  const rnd = mulberry32(hashSeed(input.seed, input.variant))
  const base = Array.from({ length: len }, (_, i) => i)
  const target = input.target && input.target > 0 ? input.target : undefined

  let best: { segments: PlanSegment[]; looped: boolean } | undefined
  for (let t = 0; t < TRIES; t++) {
    const first = t === 0 && input.variant === 0 && keepFirst ? base : shuffle(base, rnd)
    const r = target ? fill(input.clips, first, target, rnd) : { segments: first.map((index) => ({ index, duration: input.clips[index].duration })), looped: false }
    best = r
    if (!avoid.has(planKey(r.segments)) || (t === 0 && input.variant === 0 && keepFirst)) break
  }
  const segments = best!.segments
  return {
    segments,
    clips: segments.map((s) => s.index),
    duration: n3(segments.reduce((a, s) => a + s.duration, 0)),
    looped: best!.looped,
    key: planKey(segments),
  }
}

/** 连续规划 n 个版本，版本间尽量不重复同一组合 */
export function planVariants(input: Omit<PlanInput, 'variant' | 'avoid'>, n: number): VariantPlan[] {
  if (!input.target) {
    // 用全部片段：沿用 v1 的顺序生成，同一 seed 与旧版本结果一致
    return makeOrders(input.clips.length, n, input.keepFirstOrder ?? true, input.seed).map((o) => {
      const segments = o.map((index) => ({ index, duration: input.clips[index].duration }))
      return { segments, clips: o, duration: n3(segments.reduce((a, s) => a + s.duration, 0)), looped: false, key: planKey(segments) }
    })
  }
  const seen: string[] = []
  const out: VariantPlan[] = []
  for (let v = 0; v < n; v++) {
    const p = planVariant({ ...input, variant: v, avoid: seen })
    seen.push(p.key)
    out.push(p)
  }
  return out
}

function fill(clips: PlanClip[], first: number[], target: number, rnd: () => number) {
  const segments: PlanSegment[] = []
  let acc = 0
  let looped = false
  let queue = first
  let qi = 0
  // 总可用时长为 0 时防死循环（resolveClip 已保证每段 > 0.05，这里兜底）
  if (!(clips.reduce((a, c) => a + c.duration, 0) > 0)) throw new Error('片段时长无效')
  while (target - acc > 1e-6) {
    if (qi >= queue.length) {
      looped = true
      queue = shuffle(queue, rnd)
      // 循环衔接处尽量不让同一片段连续出现
      if (queue.length > 1 && queue[0] === segments[segments.length - 1]?.index) [queue[0], queue[1]] = [queue[1], queue[0]]
      qi = 0
    }
    const index = queue[qi++]
    const c = clips[index]
    if (!(c.duration > 0)) continue
    const left = target - acc
    if (left < MERGE_TAIL && segments.length) {
      // 剩一点点：并入上一段（图片直接加停留，视频冻结末帧）
      const last = segments[segments.length - 1]
      last.duration = n3(last.duration + left)
      acc = target
      break
    }
    const d = n3(Math.min(c.duration, left))
    segments.push({ index, duration: d })
    acc += d
  }
  // 浮点累计误差修正到末段
  const sum = segments.reduce((a, s) => a + s.duration, 0)
  const last = segments[segments.length - 1]
  if (last && Math.abs(sum - target) > 1e-6) last.duration = n3(last.duration + target - sum)
  return { segments, looped }
}

/** 生成 n 个尽量互不相同的片段顺序（可复现的伪随机） */
export function makeOrders(len: number, n: number, keepFirst: boolean, seed: number) {
  const rnd = mulberry32(seed >>> 0)
  const base = Array.from({ length: len }, (_, i) => i)
  const seen = new Set<string>()
  const out: number[][] = []
  for (let v = 0; v < n; v++) {
    let o = base
    if (!(v === 0 && keepFirst)) {
      for (let tries = 0; tries < 30; tries++) {
        o = shuffle(base, rnd)
        if (!seen.has(o.join())) break
      }
    }
    seen.add(o.join())
    out.push(o)
  }
  return out
}

function hashSeed(seed: number, variant: number) {
  let h = (seed >>> 0) ^ Math.imul(variant + 1, 0x9e3779b1)
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b)
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35)
  return (h ^ (h >>> 16)) >>> 0
}

export function mulberry32(a: number) {
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function shuffle<T>(a: T[], rnd: () => number) {
  const b = [...a]
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1))
    ;[b[i], b[j]] = [b[j], b[i]]
  }
  return b
}
