/**
 * 组装 structure.json（CLONE-PIPELINE §5.2 的子集）：镜头、字幕、口播词、时间轴 + 几项读片指标。
 * 读片指标是我们自己定的取证口径（只给数字和原文，不下结论），读解交给导演：
 *   开场 3 秒说了什么、多久第一次切镜、平均镜头时长、语速、每个镜头对应哪句话。
 */

export const SCHEMA_VERSION = 1
/** 开场窗口：判断「钩子」用 */
export const HOOK_MS = 3000

export interface Source {
  path: string
  durationMs: number
  width: number
  height: number
  fps: number
  hasAudio: boolean
  aspect: string
}

export interface Shot {
  id: string
  startMs: number
  endMs: number
  /** 起点的画面变化分数（第一个镜头为 0） */
  changeScore: number
  /** 关键帧（相对任务目录） */
  frame?: string
  /** 这个镜头里说的话 */
  speech?: string
}

export interface SpeechSegment {
  startMs: number
  endMs: number
  text: string
}

export interface Subtitle {
  startMs: number
  endMs: number
  text: string
}

export interface TimelineItem {
  shotId: string
  startMs: number
  endMs: number
  speech: string
  frame?: string
}

export interface Metrics {
  shotCount: number
  avgShotMs: number
  /** 第一次切镜（只有一个镜头时为 null） */
  firstCutMs: number | null
  /** 开场 3 秒内的切镜次数 */
  cutsInHook: number
  /** 开场 3 秒内说的话 */
  hookSpeech: string
  /** 口播字数（不含标点空白） */
  speechChars: number
  /** 字 / 秒（按有声段计算） */
  charsPerSecond: number | null
  /** 口播覆盖全片时长的比例 0–1 */
  speechCoverage: number | null
}

export interface Structure {
  schemaVersion: number
  tool: 'analyze.video'
  createdAt: string
  source: Source
  shots: Shot[]
  speech: {
    status: 'ok' | 'skipped' | 'no_audio' | 'failed'
    language?: string
    segments: SpeechSegment[]
    /** 词级时间：豆包 ASR 现在只给段级，先空着（CLONE-PIPELINE §5.3 的缺口） */
    words: { text: string; startMs: number; endMs: number }[]
    wordLevel: false
    note?: string
  }
  subtitles: Subtitle[]
  transcript: string
  timeline: TimelineItem[]
  metrics: Metrics
  evidence: { frames: string[]; grids: string[]; srt?: string }
  warnings: string[]
}

export function aspectOf(w: number, h: number): string {
  if (!(w > 0 && h > 0)) return 'unknown'
  const r = w / h
  const known: [string, number][] = [['9:16', 9 / 16], ['3:4', 3 / 4], ['1:1', 1], ['4:3', 4 / 3], ['16:9', 16 / 9]]
  const best = known.reduce((a, b) => (Math.abs(b[1] - r) < Math.abs(a[1] - r) ? b : a))
  return Math.abs(best[1] - r) / best[1] < 0.04 ? best[0] : `${w}:${h}`
}

/**
 * 切点 → 镜头：去掉离开头 / 结尾 / 上一个切点太近（< minShotMs）的候选点，同一窗口里保留分数高的。
 * 镜头数上限 maxShots：超出时按分数保留最明显的切点。
 */
export function buildShots(cuts: { atMs: number; score: number }[], durationMs: number, o: { minShotMs?: number; maxShots?: number } = {}): Shot[] {
  const min = o.minShotMs ?? 400
  const max = Math.max(1, o.maxShots ?? 120)
  const sorted = cuts.filter((c) => c.atMs >= min && c.atMs <= durationMs - min).sort((a, b) => a.atMs - b.atMs)
  const kept: { atMs: number; score: number }[] = []
  for (const c of sorted) {
    const last = kept[kept.length - 1]
    if (last && c.atMs - last.atMs < min) {
      if (c.score > last.score) kept[kept.length - 1] = c
    } else kept.push(c)
  }
  const top = kept.length > max - 1 ? [...kept].sort((a, b) => b.score - a.score).slice(0, max - 1).sort((a, b) => a.atMs - b.atMs) : kept
  const bounds = [{ atMs: 0, score: 0 }, ...top]
  return bounds.map((b, i) => ({
    id: `s${i + 1}`,
    startMs: b.atMs,
    endMs: i + 1 < bounds.length ? bounds[i + 1].atMs : Math.max(b.atMs, durationMs),
    changeScore: b.score,
  }))
}

/** 关键帧取样时间：镜头开头往后 30%（最多 600ms），避开转场残影 */
export const frameAt = (s: Pick<Shot, 'startMs' | 'endMs'>) => Math.round(s.startMs + Math.min(600, (s.endMs - s.startMs) * 0.3))

/** 抽帧上限：镜头太多时均匀取样（总是包含第一个镜头） */
export function pickFrameShots<T>(shots: T[], maxFrames: number): number[] {
  const n = shots.length
  const m = Math.max(1, Math.min(n, maxFrames))
  if (m >= n) return shots.map((_, i) => i)
  return [...new Set(Array.from({ length: m }, (_, i) => Math.round((i * (n - 1)) / Math.max(1, m - 1))))]
}

const overlap = (a: { startMs: number; endMs: number }, b: { startMs: number; endMs: number }) => Math.max(0, Math.min(a.endMs, b.endMs) - Math.max(a.startMs, b.startMs))
const countChars = (s: string) => s.replace(/[\s\p{P}\p{S}]/gu, '').length

/** 这个镜头里说的话：和镜头重叠 ≥ 300ms，或重叠超过这段话一半时长（跨镜头的长句会挂到多个镜头） */
export function speechOfShot(shot: Pick<Shot, 'startMs' | 'endMs'>, segments: SpeechSegment[]): string {
  return segments
    .filter((g) => {
      const o = overlap(shot, g)
      return o >= 300 || (o > 0 && o >= (g.endMs - g.startMs) / 2)
    })
    .map((g) => g.text)
    .join(' ')
}

export function computeMetrics(shots: Shot[], segments: SpeechSegment[], durationMs: number): Metrics {
  const hook = { startMs: 0, endMs: Math.min(HOOK_MS, durationMs) }
  const speechMs = segments.reduce((n, g) => n + Math.max(0, g.endMs - g.startMs), 0)
  const speechChars = segments.reduce((n, g) => n + countChars(g.text), 0)
  return {
    shotCount: shots.length,
    avgShotMs: shots.length ? Math.round(durationMs / shots.length) : 0,
    firstCutMs: shots.length > 1 ? shots[1].startMs : null,
    cutsInHook: shots.filter((s, i) => i > 0 && s.startMs < hook.endMs).length,
    hookSpeech: segments.filter((g) => overlap(hook, g) > 0).map((g) => g.text).join(' '),
    speechChars,
    charsPerSecond: speechMs > 0 ? Math.round((speechChars / (speechMs / 1000)) * 10) / 10 : null,
    speechCoverage: segments.length && durationMs > 0 ? Math.round(Math.min(1, speechMs / durationMs) * 100) / 100 : null,
  }
}

export interface AssembleInput {
  source: Source
  shots: Shot[]
  speech: Structure['speech']
  subtitles: Subtitle[]
  evidence: Structure['evidence']
  warnings?: string[]
  createdAt?: string
}

export function assembleStructure(i: AssembleInput): Structure {
  const shots = i.shots.map((s) => {
    const speech = speechOfShot(s, i.speech.segments)
    return { ...s, ...(speech ? { speech } : {}) }
  })
  return {
    schemaVersion: SCHEMA_VERSION,
    tool: 'analyze.video',
    createdAt: i.createdAt ?? new Date().toISOString(),
    source: i.source,
    shots,
    speech: i.speech,
    subtitles: i.subtitles,
    transcript: i.speech.segments.map((g) => g.text).join(''),
    timeline: shots.map((s) => ({ shotId: s.id, startMs: s.startMs, endMs: s.endMs, speech: s.speech ?? '', ...(s.frame ? { frame: s.frame } : {}) })),
    metrics: computeMetrics(shots, i.speech.segments, i.source.durationMs),
    evidence: i.evidence,
    warnings: i.warnings ?? [],
  }
}

const clock = (ms: number) => {
  const s = ms / 1000
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`
}

/** 给模型看的精简版（完整数据在 structure.json）：时间轴最多 limit 行，口播最多 maxChars 字 */
export function summarize(s: Structure, o: { limit?: number; maxChars?: number } = {}) {
  const limit = o.limit ?? 30
  const maxChars = o.maxChars ?? 1500
  const lines = s.timeline.slice(0, limit).map((t) => `${clock(t.startMs)}–${clock(t.endMs)} ${t.shotId}${t.speech ? `：${t.speech}` : ''}`)
  if (s.timeline.length > limit) lines.push(`…另有 ${s.timeline.length - limit} 个镜头，见 structure.json`)
  const transcript = [...s.transcript].length > maxChars ? [...s.transcript].slice(0, maxChars).join('') + '…' : s.transcript
  return {
    source: { ...s.source },
    metrics: s.metrics,
    speech: s.speech.status,
    timeline: lines,
    transcript,
    warnings: s.warnings,
  }
}
