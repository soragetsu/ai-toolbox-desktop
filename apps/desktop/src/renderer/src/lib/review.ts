/**
 * 交付审阅（逐帧步进 / 时间码 / 时间轴）的纯计算，OutputViewer 用；可在 node 下单测。
 * 帧率取 30fps（成片通常是 25 / 30；浏览器拿不到视频真实帧率，统一按 30 帧走，
 * 步进值仍落在整帧边界上，时间码只跟 currentTime 有关，不受影响）。
 */
export const REVIEW_FPS = 30
export const FRAME_MS = 1000 / REVIEW_FPS

const safeMs = (ms: number) => (Number.isFinite(ms) ? Math.max(0, Math.round(ms)) : 0)

/** 12400 → 00:12.400；超过 1 小时 → 01:02:03.400；负数 / NaN → 00:00.000 */
export function formatTimecode(ms: number): string {
  const total = safeMs(ms)
  const h = Math.floor(total / 3_600_000)
  const m = Math.floor(total / 60_000) % 60
  const s = Math.floor(total / 1000) % 60
  const milli = total % 1000
  const mm = String(m).padStart(2, '0')
  const ss = String(s).padStart(2, '0')
  const mmm = String(milli).padStart(3, '0')
  return h > 0 ? `${String(h).padStart(2, '0')}:${mm}:${ss}.${mmm}` : `${mm}:${ss}.${mmm}`
}

/** 当前时间点落在第几帧（四舍五入到最近的帧） */
export const frameIndexAt = (ms: number) => Math.round(safeMs(ms) / FRAME_MS)

/** 第 f 帧对应的时间点（毫秒，取整避免 3233.333 这类浮点尾巴） */
export const frameTime = (frame: number) => Math.max(0, Math.round((frame * 1000) / REVIEW_FPS))

/**
 * 按帧步进（frames 可负）；结果夹在 [0, durationMs] 内。
 * 不传时长 / 时长无效时不设上限（视频元数据还没到）。
 */
export function stepFrame(ms: number, frames: number, durationMs = Number.POSITIVE_INFINITY): number {
  const max = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : Number.POSITIVE_INFINITY
  const frame = Math.max(0, frameIndexAt(ms) + Math.trunc(frames))
  return Math.min(max, frameTime(frame))
}

/** 时间轴进度：0–1，用于评论点定位与点击换算 */
export function progressOf(ms: number, durationMs: number): number {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return 0
  return Math.min(1, Math.max(0, ms / durationMs))
}

/** 时间轴上某个横坐标比例（0–1）对应的时间点；时长还没到时返回 0 */
export function timeAtRatio(ratio: number, durationMs: number): number {
  if (!Number.isFinite(durationMs) || durationMs <= 0) return 0
  const r = Math.min(1, Math.max(0, Number.isFinite(ratio) ? ratio : 0))
  return Math.round(r * durationMs)
}
