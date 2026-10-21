import type { DailyStats, DraftKind } from '../types'

/** 额度分两类：reply 计入评论额度；私信单独计 */
export type LimitBucket = 'comment' | 'dm'
export interface AutoLimits { comment: number; dm: number }

export const DEFAULT_LIMITS: AutoLimits = { comment: 30, dm: 20 }
/** 暂定硬上限，待负责人确认（docs/LEADS-BROWSER-SPLIT.md） */
export const HARD_LIMITS: AutoLimits = { comment: 50, dm: 30 }

export const BUCKET_LABEL: Record<LimitBucket, string> = { comment: '评论', dm: '私信' }
export const bucketOf = (kind: DraftKind): LimitBucket => (kind === 'dm' ? 'dm' : 'comment')

/**
 * B 的 browser/daily.ts 满足这个接口（recordFilled 由 B 自己调，C 用不到）。
 * 同步或异步实现都可以。
 */
export interface DailyCounter {
  today(): DailyStats | Promise<DailyStats>
  recordSent(kind: DraftKind): unknown
  recordFailure(): unknown
}

export const localDate = (t: number) => {
  const d = new Date(t)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export const emptyStats = (date: string): DailyStats => ({
  date, filled: { comment: 0, reply: 0, dm: 0 }, sent: { comment: 0, reply: 0, dm: 0 }, failures: 0,
})

export function usedOf(stats: DailyStats): AutoLimits {
  return { comment: (stats.sent.comment ?? 0) + (stats.sent.reply ?? 0), dm: stats.sent.dm ?? 0 }
}

/** 校验新上限：整数、≥0、不超过硬上限；未传的字段保持原值 */
export function applyLimits(cur: AutoLimits, input: Partial<AutoLimits>): AutoLimits {
  const next = { ...cur }
  for (const b of ['comment', 'dm'] as const) {
    if (input[b] === undefined) continue
    const n = Number(input[b])
    if (!Number.isInteger(n) || n < 0) throw new Error(`${BUCKET_LABEL[b]}上限应为非负整数`)
    if (n > HARD_LIMITS[b]) throw new Error(`${BUCKET_LABEL[b]}每日上限不能超过 ${HARD_LIMITS[b]} 条`)
    next[b] = n
  }
  return next
}

/** 读到的配置可能被手改过，按硬上限截断 */
export const clampLimits = (l: Partial<AutoLimits> | undefined): AutoLimits => ({
  comment: Math.max(0, Math.min(HARD_LIMITS.comment, Math.floor(Number(l?.comment ?? DEFAULT_LIMITS.comment)) || 0)),
  dm: Math.max(0, Math.min(HARD_LIMITS.dm, Math.floor(Number(l?.dm ?? DEFAULT_LIMITS.dm)) || 0)),
})

export const remainingOf = (stats: DailyStats, limits: AutoLimits): AutoLimits => {
  const u = usedOf(stats)
  return { comment: Math.max(0, limits.comment - u.comment), dm: Math.max(0, limits.dm - u.dm) }
}
