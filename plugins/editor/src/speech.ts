/**
 * ASR 字幕 / TTS 配音的纯函数部分（无 Node 依赖，渲染进程也会导入）：
 * 抽音轨命令、识别结果拆行、SRT 序列化、按混剪顺序计算字幕偏移。
 */
import type { Cue } from './styles'
import type { ResolvedClip } from './ffmpeg'

const n3 = (x: number) => Number(x.toFixed(3))

/** 抽音轨：16kHz 单声道 32kbps mp3（体积小，满足识别；server 按 32kbps 推算时长预扣积分） */
export function extractAudioArgs(input: string, output: string, o: { start?: number; duration?: number } = {}) {
  const a = ['-y', '-hide_banner', '-loglevel', 'error']
  if (o.start && o.start > 0) a.push('-ss', String(n3(o.start)))
  if (o.duration && o.duration > 0) a.push('-t', String(n3(o.duration)))
  a.push('-i', input, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'libmp3lame', '-b:a', '32k', output)
  return a
}

/** 行内断句标点（拆分后去掉行尾的逗号句号，保留问号叹号） */
const BREAK = /([，。！？；、,.!?;…]+)/
const DROP_TAIL = /[，。、；,.;]+$/
const charLen = (s: string) => s.replace(/\s+/g, '').length || 1

/**
 * 把识别分段拆成适合竖屏的字幕行：先按标点断句，超过 maxChars 再硬拆；
 * 每行时间按字数占比在分段内分配。
 */
export function splitSegments(segments: { start: number; end: number; text: string }[], maxChars = 16): Cue[] {
  const out: Cue[] = []
  for (const seg of segments) {
    const text = seg.text.trim()
    if (!text || !(seg.end > seg.start)) continue
    const parts = text.split(BREAK)
    const phrases: string[] = []
    for (let i = 0; i < parts.length; i += 2) {
      const p = (parts[i] + (parts[i + 1] ?? '')).trim()
      if (p) phrases.push(p)
    }
    // 过短的短语与下一句合并，避免一闪而过
    const lines: string[] = []
    for (const p of phrases) {
      const last = lines[lines.length - 1]
      if (last && charLen(last) < 4 && charLen(last + p) <= maxChars) lines[lines.length - 1] = last + p
      else lines.push(p)
    }
    const chunks = lines.flatMap((l) => hardSplit(l, maxChars))
    const total = chunks.reduce((t, c) => t + charLen(c), 0)
    let t = seg.start
    const span = seg.end - seg.start
    for (const c of chunks) {
      const d = (span * charLen(c)) / total
      const shown = c.replace(DROP_TAIL, '').trim()
      if (shown) out.push({ start: n3(t), end: n3(t + d), text: shown })
      t += d
    }
    if (out.length) out[out.length - 1].end = n3(seg.end)
  }
  return out
}

function hardSplit(s: string, max: number): string[] {
  if (charLen(s) <= max) return [s]
  const chars = [...s]
  const n = Math.ceil(charLen(s) / max)
  const size = Math.ceil(chars.length / n)
  const out: string[] = []
  for (let i = 0; i < chars.length; i += size) out.push(chars.slice(i, i + size).join('').trim())
  return out.filter(Boolean)
}

const srtStamp = (t: number) => {
  const ms = Math.max(0, Math.round(t * 1000))
  const h = Math.floor(ms / 3_600_000),
    m = Math.floor((ms % 3_600_000) / 60_000),
    s = Math.floor((ms % 60_000) / 1000)
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`
}

/** cues → SRT 文本（与 parseSrt 往返一致；跳过空文本与非法时间） */
export function cuesToSrt(cues: Cue[]) {
  return (
    cues
      .filter((c) => c.text.trim() && c.end > c.start)
      .map((c, i) => `${i + 1}\n${srtStamp(c.start)} --> ${srtStamp(c.end)}\n${c.text.trim()}\n`)
      .join('\n') + ''
  )
}

/**
 * 按片段字幕在某个混剪版本里的位置计算整片字幕（时间相对正片开头，不含片头）。
 * clipCues[k] 为第 k 个片段（输入顺序）的字幕，时间相对素材文件开头；
 * 只保留落在该片段裁剪区间 [start, start+duration] 内的部分。
 */
export function offsetClipCues(
  clipCues: (Cue[] | null | undefined)[],
  clips: Pick<ResolvedClip, 'start' | 'duration'>[],
  order: number[],
): Cue[] {
  const out: Cue[] = []
  let t = 0
  for (const k of order) {
    const c = clips[k]
    for (const q of clipCues[k] ?? []) {
      const a = Math.max(q.start, c.start),
        b = Math.min(q.end, c.start + c.duration)
      if (b - a >= 0.05) out.push({ start: n3(t + a - c.start), end: n3(t + b - c.start), text: q.text })
    }
    t += c.duration
  }
  return out
}

/** 预计积分（与 server 计价一致：max(1, ceil(单价 × 用量))，ASR 每分钟 2、TTS 每千字 5） */
export const estimateAsrCredits = (seconds: number, perMinute = 2) => Math.max(1, Math.ceil((perMinute * seconds) / 60))
export const estimateTtsCredits = (chars: number, perK = 5) => Math.max(1, Math.ceil((chars / 1000) * perK))
