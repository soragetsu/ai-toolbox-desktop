/** analysis.json / timeline.json（C1-C2-BRIEF §2.2 §2.3）：只引用证据 id；timeline 的毫秒是源片时间，只作证据 */

export interface OpenQuestion { q: string; atMs?: number; evidence?: string[] }

/**
 * 降级原因码（ADR-001）：
 * - no-evidence：这条没进核对轮的图（超出每轮 6 张 / 超出 80 条上限（MAX_VERIFY_BATCHES × VERIFY_CLAIMS_PER_BATCH）/ 证据页不在前 MAX_VERIFY_BATCHES 批的图里 / 没有可核对的证据）
 * - word-missing：引用了不存在的字 id，锚点退到按时间
 * - out-of-range：时间落在片长之外，已夹回片内
 * - unverifiable：核对轮给了回应但没给这条结论
 * - conflict：核对轮对同一条给出互相矛盾的判定
 * - round-failed：整轮没出结果（调用失败 / 两次都不符合格式），属于轮次问题，不是单条结论的问题
 */
export type DowngradeCode = 'no-evidence' | 'word-missing' | 'out-of-range' | 'unverifiable' | 'conflict' | 'round-failed'
export interface Downgrade { code: DowngradeCode; note: string }

export interface Analysis {
  schemaVersion: 1
  structure: string
  format: { id: string; confidence: number; why: string; def?: string }
  thesis: string
  hook: { mechanism: string[]; words: string[]; visual: string; evidence: string[]; confidence?: Confidence; downgrade?: Downgrade }
  systems: { id: string; kind: string; role: string; behavior: string; evidence: string[]; confidence?: Confidence; downgrade?: Downgrade }[]
  arc: { phase: string; words: string[]; startMs: number; endMs: number }[]
  payoff: { mechanism: string; words: string[] } | null
  cta: { text: string; words: string[] } | null
  pacing: { avgShotMs: number; cutsInHook: number; charsPerSecond: number | null; note: string }
  transferable: string[]
  notTransferable: string[]
  openQuestions: OpenQuestion[]
  checks: { passed: number; dropped: number; downgraded: number; unverified: number; reasons?: Partial<Record<DowngradeCode, number>> }
  meta: { depth: 'quick' | 'full'; promptVersion: string; provider?: string; model?: string; createdAt: string; calls: number; images: number; wordLevel: string }
}

export type Confidence = 'checked' | 'unverified'

export interface TimelineEvent {
  id: string
  system: string
  kind: string
  atMs: number
  untilMs?: number
  anchor: { word: string; edge: 'start' | 'end' } | { atMs: number }
  serves: string
  detail: { position?: string; sizeTier?: string; color?: string; motion?: string; text?: string }
  evidence: string[]
  confidence: Confidence
  downgrade?: Downgrade
}

export interface OnScreenText {
  id: string
  text: string
  role: string
  startMs: number
  endMs?: number
  box?: [number, number, number, number]
  style: { sizeTier?: string; color?: string; stroke?: boolean }
  evidence: string[]
  confidence: Confidence
  downgrade?: Downgrade
}

export interface TimelineSection {
  id: string
  startMs: number
  endMs: number
  phase: string
  words: string[]
  events: TimelineEvent[]
  onScreenText: OnScreenText[]
  shots: { id: string; framing: string; face: boolean; subjectPos?: string }[]
  /** 本段细读用的拼图页（报告缩略图） */
  pages: string[]
  openQuestions: OpenQuestion[]
}

export interface Timeline {
  schemaVersion: 1
  sections: TimelineSection[]
}
