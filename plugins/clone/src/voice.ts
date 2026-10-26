import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { joinUnits, type TimedWord } from '@toolbox/plugin-analyze'
import { createSpeechClient, readSpeechSettings, stripId3, type TtsResult } from '@toolbox/plugin-editor'
import { quoteCalls, type PluginContext, type ToolQuote } from '@toolbox/plugin-sdk'
import { loadScriptInput, loadTemplateInput, PreflightError, type ScriptOrigin, type TemplateOrigin } from './guard'
import { normalizeScript, parseSlotScript, resolveTemplate, type ResolvedTimeline, type SlotVoice, type TargetScript } from './resolve'

export interface VoiceInput {
  project: string
  /** template.json 路径（推荐）或对象；不给时用 taskId 目录里的 template.json */
  template?: unknown
  /** clone.template 用的 taskId（找模板与参考片原文） */
  taskId?: string
  /** clone.script 的 script.json 路径（推荐）或对象 */
  script: unknown
  /** 老板明确给了自己的口播原文：不要求来自 clone.script */
  userScript?: boolean
  voice?: string
  speed?: number
}

export interface VoiceDocument {
  schemaVersion: 1
  kind: 'clone.voice'
  audio: string
  format: 'mp3' | 'wav'
  durationMs: number
  slots: Record<string, SlotVoice & { path: string; wordLevel: 'exact' | 'approx' }>
  params: { voice: string; speed: number }
  /** 模板 / 文案来源（内联模板会进警告） */
  inputs?: { template: string; templateOrigin: TemplateOrigin; script: string; scriptOrigin: ScriptOrigin }
  /** 每槽配音缓存：复用 / 新合成槽位数，输出目录按内容哈希隔离 */
  cache?: { reused: number; synthesized: number; contentHash: string }
  warnings: string[]
}

export interface VoiceResult {
  path: string
  timelinePath: string
  audio: string
  durationMs: number
  voice: Record<string, SlotVoice>
  timeline: ResolvedTimeline
  /** 命中缓存、没再调 TTS 的槽位数 */
  reused: number
  /** 本次新合成（付费）的槽位数 */
  synthesized: number
  warnings: string[]
  outputs: string[]
}

export interface VoiceDeps {
  synthesize?(text: string, ctx: PluginContext, opts: { voice: string; speed: number }): Promise<{ result: TtsResult; asrWords?: TimedWord[]; warning?: string }>
}

const safeId = (v: unknown) => (typeof v === 'string' && /^[\w-]{1,64}$/.test(v) ? v : '')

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

const VOICE_CACHE_VERSION = 1

/** 每槽配音缓存的键：文字 + 音色 + 语速 + 语音通道 + 是否要词级时间。命中就不再调 TTS（不重复扣费） */
export function voiceSlotKey(p: { text: string; voice: string; speed: number; provider: string; words: boolean }) {
  return createHash('sha256').update(JSON.stringify({ v: VOICE_CACHE_VERSION, text: p.text, voice: p.voice, speed: p.speed, provider: p.provider, words: p.words })).digest('hex')
}

interface CachedSlot {
  schemaVersion: 1
  key: string
  format: 'mp3' | 'wav'
  durationMs: number
  words: TimedWord[]
  warning?: string
  audio: string
}

async function readCachedSlot(dir: string, key: string): Promise<{ meta: CachedSlot; audio: Buffer } | undefined> {
  try {
    const meta = JSON.parse(await readFile(join(dir, `${key}.json`), 'utf8')) as CachedSlot
    if (meta.key !== key || !existsSync(meta.audio)) return undefined
    const audio = await readFile(meta.audio)
    return audio.length ? { meta, audio } : undefined
  } catch {
    return undefined
  }
}

export async function synthesizeVoice(i: VoiceInput, ctx: PluginContext, deps: VoiceDeps = {}): Promise<VoiceResult> {
  const project = safeId(i.project)
  if (!project) throw new PreflightError('project 只能用字母、数字、- 和 _（最多 64 字）')
  const loaded = await loadTemplateInput(i, ctx)
  const template = loaded.template
  const scriptIn = await loadScriptInput(i, template, ctx)
  const script = scriptIn.script
  const slots = new Map(normalizeScript(script).map((x) => [x.id, x.text]))
  const prefs = (ctx.settings['editor.speech'] ?? {}) as { defaultVoice?: string; defaultSpeed?: number }
  const voiceId = i.voice || prefs.defaultVoice || ''
  const speed = Math.max(0.5, Math.min(2, i.speed ?? prefs.defaultSpeed ?? 1))
  const synth = deps.synthesize ?? defaultSynthesize
  const speech = readSpeechSettings(ctx)
  const provider = `${speech.mode}:${speech.vendor}`
  const root = join(ctx.dataDir, 'clone', project, 'voice')
  const cacheDir = join(root, 'cache')
  await mkdir(cacheDir, { recursive: true })
  // 先把每槽要说的话算出来（缺槽位在付费前就报错）
  const plan = template.slots.map((slot, index) => {
    const marked = slots.get(slot.id)
    if (marked === undefined) throw new PreflightError(`改写文案缺槽位 ${slot.id}（${slot.name}）`)
    const text = joinUnits(parseSlotScript(slot.id, marked).units.flatMap((u) => u.sayUnits))
    return { slot, index, text, key: text.trim() ? voiceSlotKey({ text, voice: voiceId, speed, provider, words: true }) : '' }
  })
  const record: Record<string, SlotVoice> = {}
  const parts: { slot: string; index: number; key: string; audio: Buffer; format: 'mp3' | 'wav'; durationMs: number; words: TimedWord[] }[] = []
  const warnings: string[] = [...loaded.warnings, ...scriptIn.warnings]
  let reused = 0
  let paid = 0
  for (const { slot, index, text, key } of plan) {
    if (!key) {
      record[slot.id] = { durationMs: 0, words: [] }
      continue
    }
    let hit = await readCachedSlot(cacheDir, key)
    if (hit) reused++
    else {
      ctx.progress(`clone-voice-${project}`, index / template.slots.length, `配音 ${index + 1}/${template.slots.length}：${slot.name}`)
      let out: Awaited<ReturnType<NonNullable<VoiceDeps['synthesize']>>>
      try {
        out = await synth(text, ctx, { voice: voiceId, speed })
      } catch (e: any) {
        const done = paid + reused
        throw new Error(`槽位 ${slot.id}（${slot.name}）配音失败：${String(e?.message ?? e).slice(0, 300)}${done ? `。前面 ${done} 个槽位的配音已缓存，重跑同样的文案 / 音色 / 语速不会再扣这部分费用` : ''}`)
      }
      const { result, asrWords, warning } = out
      if (!(result.duration > 0) || !result.audio.length) throw new Error(`槽位 ${slot.id} 配音为空`)
      paid++
      const direct = timedWords(result)
      const audioPath = join(cacheDir, `${key}.${result.format}`)
      await writeFile(audioPath, result.audio)
      const meta: CachedSlot = { schemaVersion: 1, key, format: result.format, durationMs: Math.round(result.duration * 1000), words: direct.length ? direct : asrWords ?? [], ...(warning ? { warning } : {}), audio: audioPath }
      // 音频先落盘、元数据后写：有 json 就说明这一槽完整可用
      await writeFile(join(cacheDir, `${key}.json`), JSON.stringify(meta, null, 2), 'utf8')
      hit = { meta, audio: result.audio }
    }
    if (hit.meta.warning) warnings.push(`${slot.id}：${hit.meta.warning}`)
    parts.push({ slot: slot.id, index, key, audio: hit.audio, format: hit.meta.format, durationMs: hit.meta.durationMs, words: hit.meta.words })
    record[slot.id] = { durationMs: hit.meta.durationMs, words: hit.meta.words }
  }
  const format: 'mp3' | 'wav' = parts[parts.length - 1]?.format ?? 'mp3'
  const timeline = resolveTemplate(template, script, record)
  warnings.push(...timeline.warnings)
  // 按内容隔离输出：同样的模板 + 文案 + 每槽配音落到同一个目录；内容变了换目录，不覆盖旧构建引用的音频
  const contentHash = createHash('sha256').update(JSON.stringify({ template, script: normalizeScript(script), slots: parts.map((p) => [p.slot, p.key]) })).digest('hex').slice(0, 16)
  const dir = join(root, contentHash)
  await mkdir(dir, { recursive: true })
  const documents: VoiceDocument['slots'] = {}
  let durationMs = 0
  for (const p of parts) {
    const path = join(dir, `${String(p.index + 1).padStart(2, '0')}-${p.slot}.${p.format}`)
    await writeFile(path, p.audio)
    documents[p.slot] = { path, durationMs: p.durationMs, words: p.words, wordLevel: p.words.length ? 'exact' : 'approx' }
    durationMs += p.durationMs
  }
  const audio = join(dir, `voice.${format}`)
  await writeFile(audio, Buffer.concat(parts.map((p, k) => (k === 0 ? p.audio : stripId3(p.audio)))))
  const document: VoiceDocument = {
    schemaVersion: 1, kind: 'clone.voice', audio, format, durationMs, slots: documents, params: { voice: voiceId, speed },
    inputs: { template: loaded.path ?? '(inline)', templateOrigin: loaded.origin, script: scriptIn.path ?? '(inline)', scriptOrigin: scriptIn.origin },
    cache: { reused, synthesized: paid, contentHash },
    warnings: [...new Set(warnings)],
  }
  const path = join(dir, 'voice.json')
  const timelinePath = join(dir, 'target-timeline.json')
  await writeFile(path, JSON.stringify(document, null, 2), 'utf8')
  await writeFile(timelinePath, JSON.stringify(timeline, null, 2), 'utf8')
  ctx.progress(`clone-voice-${project}`, 1, `配音与目标时间线完成：${(durationMs / 1000).toFixed(1)} 秒（新合成 ${paid} 槽 · 缓存复用 ${reused} 槽）`)
  return { path, timelinePath, audio, durationMs, voice: record, timeline, reused, synthesized: paid, warnings: document.warnings, outputs: [audio] }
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
