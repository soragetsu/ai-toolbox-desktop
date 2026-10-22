/**
 * 「每个版本不同文案」的纯函数：文案条目 → batchMix 的 voiceovers、版本与文案的对应、localStorage 恢复。
 * 不碰 IPC / DOM，渲染进程与单测共用。
 */
import type { Cue } from './styles'
import { splitSegments } from './speech'

export type ScriptStatus = 'idle' | 'busy' | 'done' | 'error'
export interface ScriptVoice { path: string; duration: number; sentences: { text: string; start: number; end: number }[] }
export interface ScriptItem {
  id: string
  text: string
  /** AI 文案的一句话概括；手动添加的没有 */
  title?: string
  status: ScriptStatus
  error?: string
  result?: ScriptVoice
  /** 这一条自己的字幕（配音每句时间生成，长句按字数拆行） */
  cues?: Cue[]
}
export interface MixVoiceover { path: string; duration: number; cues?: Cue[] }

/** 每秒约 4.2 字（语速 1），与单条配音面板一致 */
export const voiceSeconds = (chars: number, speed = 1) => chars / (4.2 * (speed || 1))
export const scriptChars = (text: string) => text.trim().length
/** 列表摘要：有标题用标题，否则取文案开头 */
export const scriptSummary = (s: Pick<ScriptItem, 'text' | 'title'>, max = 28) => {
  const t = (s.title?.trim() || s.text.trim().replace(/\s+/g, ' ')) || '（空文案）'
  return t.length > max ? `${t.slice(0, max)}…` : t
}
/** 配音每句时间 → 字幕 */
export const sentenceCues = (r: ScriptVoice): Cue[] => splitSegments(r.sentences, 16)

/** 有文字的条目才算数（空白条目不参与导出、不计入未完成） */
export const activeScripts = (items: ScriptItem[]) => items.filter((s) => s.text.trim())
/** 还没有可用配音的条目数 */
export const pendingScripts = (items: ScriptItem[]) => activeScripts(items).filter((s) => s.status !== 'done' || !s.result).length

/**
 * 已完成的条目 → batchMix 的 voiceovers；scripts[k] 是 voiceovers[k] 对应的条目序号（0 起，按列表顺序）。
 * withCues=false 时不带字幕（「用配音文案生成字幕」关闭）。
 */
export function mixVoiceovers(items: ScriptItem[], withCues = true): { voiceovers: MixVoiceover[]; scripts: number[] } {
  const voiceovers: MixVoiceover[] = []
  const scripts: number[] = []
  items.forEach((s, i) => {
    if (!s.text.trim() || s.status !== 'done' || !s.result) return
    const cues = withCues ? s.cues ?? sentenceCues(s.result) : undefined
    voiceovers.push({ path: s.result.path, duration: s.result.duration, ...(cues?.length ? { cues } : {}) })
    scripts.push(i)
  })
  return { voiceovers, scripts }
}

/** 第 v 个版本（0 起）用第几条配音：与 batchMix 一致，按版本轮换 */
export const variantScript = (v: number, count: number) => (count > 0 ? v % count : -1)
/** 版本数：默认等于条数，可以调大（文案轮换），不小于条数 */
export const clampVariants = (variants: number, count: number, max = 50) => Math.min(Math.max(max, count), Math.max(variants, count, 1))

/** 导出结果的 voiceover 路径 → 条目序号（0 起）；找不到返回 -1 */
export function scriptOfVoiceover(path: string | undefined, mix: { voiceovers: MixVoiceover[]; scripts: number[] }) {
  if (!path) return -1
  const k = mix.voiceovers.findIndex((o) => o.path === path)
  return k < 0 ? -1 : mix.scripts[k]
}

/** localStorage 恢复：生成中的条目回到未生成；完成但缺结果的也回到未生成 */
export function restoreScripts(raw: unknown): ScriptItem[] {
  if (!Array.isArray(raw)) return []
  return raw
    .filter((s): s is ScriptItem => !!s && typeof s === 'object' && typeof (s as ScriptItem).text === 'string')
    .map((s, i) => {
      const id = typeof s.id === 'string' && s.id ? s.id : `s${i}_${Date.now().toString(36)}`
      const ok = s.status === 'done' && !!s.result?.path && s.result.duration > 0
      return ok
        ? { id, text: s.text, title: s.title, status: 'done' as const, result: s.result, cues: s.cues ?? sentenceCues(s.result!) }
        : { id, text: s.text, title: s.title, status: 'idle' as const }
    })
}

/** 重新打开页面：配音文件已不在的条目回到未生成，返回新列表与丢失条数 */
export async function verifyScripts(items: ScriptItem[], exists: (path: string) => Promise<boolean>) {
  let lost = 0
  const out = await Promise.all(
    items.map(async (s) => {
      if (s.status !== 'done' || !s.result) return s
      if (await exists(s.result.path).catch(() => false)) return s
      lost++
      return { id: s.id, text: s.text, title: s.title, status: 'idle' as const }
    }),
  )
  return { items: out, lost }
}
