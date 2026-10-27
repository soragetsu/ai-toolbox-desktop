/** analysis.json / timeline.json（C1-C2-BRIEF §2.2 §2.3）：只引用证据 id；timeline 的毫秒是源片时间，只作证据 */

export interface OpenQuestion { q: string; atMs?: number; evidence?: string[] }

export interface Analysis {
  schemaVersion: 1
  structure: string
  format: { id: string; confidence: number; why: string; def?: string }
  thesis: string
  hook: { mechanism: string[]; words: string[]; visual: string; evidence: string[]; confidence?: Confidence }
  systems: { id: string; kind: string; role: string; behavior: string; evidence: string[]; confidence?: Confidence }[]
  arc: { phase: string; words: string[]; startMs: number; endMs: number }[]
  payoff: { mechanism: string; words: string[] } | null
  cta: { text: string; words: string[] } | null
  pacing: { avgShotMs: number; cutsInHook: number; charsPerSecond: number | null; note: string }
  transferable: string[]
  notTransferable: string[]
  openQuestions: OpenQuestion[]
  checks: { passed: number; dropped: number; downgraded: number; unverified: number }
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
