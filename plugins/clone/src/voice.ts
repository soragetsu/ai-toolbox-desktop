import { readFileSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { joinUnits, type TimedWord } from '@toolbox/plugin-analyze'
import { createSpeechClient, readSpeechSettings, stripId3, type TtsResult } from '@toolbox/plugin-editor'
import { quoteCalls, type PluginContext, type ToolQuote } from '@toolbox/plugin-sdk'
import { loadTemplate, type Template } from './template'
import { normalizeScript, parseSlotScript, resolveTemplate, type ResolvedTimeline, type SlotVoice, type TargetScript } from './resolve'

export interface VoiceInput {
  project: string
  template: unknown
  script: unknown
  voice?: string
  speed?: number
  /** 变体矩阵的内容键：隔离不同文案的配音目录；缺省保持 C5 路径 */
  voiceId?: string
}

export interface VoiceDocument {
  schemaVersion: 1
  kind: 'clone.voice'
  audio: string
  format: 'mp3' | 'wav'
  durationMs: number
  slots: Record<string, SlotVoice & { path: string; wordLevel: 'exact' | 'approx' }>
  params: { voice: string; speed: number }
  warnings: string[]
}

export interface VoiceResult {
  path: string
  timelinePath: string
  audio: string
  durationMs: number
  voice: Record<string, SlotVoice>
  timeline: ResolvedTimeline
  warnings: string[]
  outputs: string[]
}

export interface VoiceDeps {
  synthesize?(text: string, ctx: PluginContext, opts: { voice: string; speed: number }): Promise<{ result: TtsResult; asrWords?: TimedWord[]; warning?: string }>
}

const safeId = (v: unknown) => (typeof v === 'string' && /^[\w-]{1,64}$/.test(v) ? v : '')

async function inputJson(value: unknown, what: string) {
  if (typeof value !== 'string') return value
  const text = value.trim()
  if (text.startsWith('{') || text.startsWith('[')) return JSON.parse(text)
  try { return JSON.parse(await readFile(text, 'utf8')) } catch (e: any) {
    throw new Error(`读不了${what}（${text}）：${String(e?.message ?? e).slice(0, 160)}`)
  }
}

const timedWords = (result: TtsResult): TimedWord[] => (result.words ?? result.sentences.flatMap((s) => s.words ?? [])).map((w) => ({
  text: w.text, startMs: Math.round(w.start * 1000), endMs: Math.round(w.end * 1000), ...(w.confidence !== undefined ? { confidence: w.confidence } : {}),
}))

async function defaultSynthesize(text: string, ctx: PluginContext, opts: { voice: string; speed: number }): Promise<{ result: TtsResult; asrWords?: TimedWord[]; warning?: string }> {
  const settings = readSpeechSettings(ctx)
  if (settings.mode === 'cloud') {
    const r = await ctx.cloud('/v1/clone/tts/synthesize', { text, voice: opts.voice, speed: opts.speed, format: 'mp3', words: true })
    const result: TtsResult = {
      audio: Buffer.from(String(r.audio ?? ''), 'base64'), format: r.format === 'wav' ? 'wav' : 'mp3', duration: Number(r.duration) || 0,
      sentences: r.sentences ?? [], words: r.words, wordLevel: r.wordLevel,
    }
    if (!result.audio.length) throw new Error('云端配音没有返回音频')
    return { result, ...(r.warning ? { warning: String(r.warning) } : {}) }
  }
  const client = createSpeechClient(ctx)
  const result = await client.synthesize(text, { ...opts, words: true })
  if (timedWords(result).length) return { result }
  try {
    const asr = await client.transcribe(result.audio, result.format, { words: true })
    const asrWords = (asr.segments ?? []).flatMap((s) => s.words ?? []).map((w) => ({ text: w.text, startMs: Math.round(w.start * 1000), endMs: Math.round(w.end * 1000), ...(w.confidence !== undefined ? { confidence: w.confidence } : {}) }))
    return { result, asrWords, ...(asrWords.length ? {} : { warning: 'TTS 与 ASR 都没返回词级时间，目标时间线将按字数插值（approx）' }) }
  } catch (e: any) {
    return { result, warning: `TTS 没返回词级时间，ASR 回测失败（${String(e?.message ?? e).slice(0, 100)}）；目标时间线将按字数插值（approx）` }
  }
}

export async function synthesizeVoice(i: VoiceInput, ctx: PluginContext, deps: VoiceDeps = {}): Promise<VoiceResult> {
  const project = safeId(i.project)
  if (!project) throw new Error('project 只能用字母、数字、- 和 _（最多 64 字）')
  const template = loadTemplate(await inputJson(i.template, '复刻模板')) as Template
  const script = await inputJson(i.script, '改写文案') as TargetScript
  const slots = new Map(normalizeScript(script).map((x) => [x.id, x.text]))
  const prefs = (ctx.settings['editor.speech'] ?? {}) as { defaultVoice?: string; defaultSpeed?: number }
  const voiceId = i.voice || prefs.defaultVoice || ''
  const speed = Math.max(0.5, Math.min(2, i.speed ?? prefs.defaultSpeed ?? 1))
  const synth = deps.synthesize ?? defaultSynthesize
  const outputId = i.voiceId ? safeId(i.voiceId) : ''
  if (i.voiceId && !outputId) throw new Error('voiceId 只能用字母、数字、- 和 _（最多 64 字）')
  const dir = join(ctx.dataDir, 'clone', project, 'voice', outputId)
  await mkdir(dir, { recursive: true })
  const record: Record<string, SlotVoice> = {}
  const documents: VoiceDocument['slots'] = {}
  const audioParts: Buffer[] = []
  const warnings: string[] = []
  let durationMs = 0
  let format: 'mp3' | 'wav' = 'mp3'
  for (const [index, slot] of template.slots.entries()) {
    const marked = slots.get(slot.id)
    if (marked === undefined) throw new Error(`改写文案缺槽位 ${slot.id}（${slot.name}）`)
    const parsed = parseSlotScript(slot.id, marked)
    const text = joinUnits(parsed.units.flatMap((u) => u.sayUnits))
    if (!text.trim()) {
      record[slot.id] = { durationMs: 0, words: [] }
      continue
    }
    ctx.progress(`clone-voice-${project}`, index / template.slots.length, `配音 ${index + 1}/${template.slots.length}：${slot.name}`)
    const { result, asrWords, warning } = await synth(text, ctx, { voice: voiceId, speed })
    if (warning) warnings.push(`${slot.id}：${warning}`)
    if (!(result.duration > 0) || !result.audio.length) throw new Error(`槽位 ${slot.id} 配音为空`)
    format = result.format
    const path = join(dir, `${String(index + 1).padStart(2, '0')}-${slot.id}.${result.format}`)
    await writeFile(path, result.audio)
    audioParts.push(index === 0 ? result.audio : stripId3(result.audio))
    const direct = timedWords(result)
    const words = direct.length ? direct : asrWords ?? []
    const local: SlotVoice & { path: string; wordLevel: 'exact' | 'approx' } = {
      path, durationMs: Math.round(result.duration * 1000), words, wordLevel: words.length ? 'exact' : 'approx',
    }
    documents[slot.id] = local
    record[slot.id] = { durationMs: Math.round(result.duration * 1000), words }
    durationMs += Math.round(result.duration * 1000)
  }
  const audio = join(dir, `voice.${format}`)
  await writeFile(audio, Buffer.concat(audioParts))
  const timeline = resolveTemplate(template, script, record)
  warnings.push(...timeline.warnings)
  const document: VoiceDocument = { schemaVersion: 1, kind: 'clone.voice', audio, format, durationMs, slots: documents, params: { voice: voiceId, speed }, warnings: [...new Set(warnings)] }
  const path = join(dir, 'voice.json')
  const timelinePath = join(dir, 'target-timeline.json')
  await writeFile(path, JSON.stringify(document, null, 2), 'utf8')
  await writeFile(timelinePath, JSON.stringify(timeline, null, 2), 'utf8')
  ctx.progress(`clone-voice-${project}`, 1, `配音与目标时间线完成：${(durationMs / 1000).toFixed(1)} 秒`)
  return { path, timelinePath, audio, durationMs, voice: record, timeline, warnings: document.warnings, outputs: [audio] }
}

export function voiceEstimate(i: Partial<VoiceInput>, route: 'cloud' | 'own' | 'local'): ToolQuote {
  let count = 1
  let script: any = i.script
  if (typeof script === 'string') {
    try { script = JSON.parse(script.trim().startsWith('{') ? script : readFileSync(script, 'utf8')) } catch { script = undefined }
  }
  if (script && typeof script === 'object' && Array.isArray(script.slots)) count = script.slots.filter((x: any) => String(x?.text ?? '').trim()).length
  else if (script && typeof script === 'object') count = Object.keys(script).filter((x) => x !== 'language').length
  return quoteCalls('clone.voice', route, Math.max(1, count), `${Math.max(1, count)} 个配音槽位 × TTS 单价；无词级时间时 ASR 回测另按实际时长计价`)
}
