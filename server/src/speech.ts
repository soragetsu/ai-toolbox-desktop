import { randomUUID } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { priceOf, type Pricing } from './billing'
import type { SpeechConfig } from './config'
import type { AppContext } from './context'
import { httpError } from './http'

/**
 * 剪辑 ASR 字幕 / TTS 配音中转（契约见 /data/asr-tts/CONTRACT.md，桌面端对应 plugins/editor/src/speech-client.ts）。
 *   POST /v1/asr/transcribe   { audio: base64, format: 'mp3'|'wav', language?, words? } → { segments, duration }
 *                             words: true 时（拆片取证）segments[].words 带词级时间，另回 wordLevel；不传则与旧版完全一致
 *   POST /v1/tts/synthesize   { text, voice, speed, format?: 'mp3' } → { audio: base64, format, duration, sentences }
 *   GET  /v1/tts/voices       → { voices }
 * 计费：asr.minute（每分钟单价，按字节估算预扣、按实际时长多退少补），tts.1kchars（每千字单价）；失败全额退还。
 * 服务商：火山引擎·豆包语音（volc）或 OpenAI 兼容（openai），由 ASR_VENDOR / TTS_VENDOR 选择。
 */

/** 词级时间（秒）；字段与桌面端 speech-client.ts 一致 */
export interface AsrWord { text: string; start: number; end: number; confidence?: number }
export interface AsrSegment { start: number; end: number; text: string; words?: AsrWord[]; speaker?: string }
export interface AsrResult { segments: AsrSegment[]; duration: number; wordLevel?: 'exact' | 'approx' | 'none' }
export interface AsrOptions { words?: boolean }
export interface TtsSentence { text: string; start: number; end: number }
export interface Voice { id: string; name: string; gender?: 'male' | 'female'; tags?: string[] }

export const MAX_AUDIO_SECONDS = 60 * 60
export const MAX_TTS_CHARS = 5000
const BODY_LIMIT = 25 * 1024 * 1024

export const NOT_CONFIGURED = '服务端未配置语音服务（ASR_VENDOR / VOLC_APP_ID / VOLC_ACCESS_TOKEN）'

/** 火山内置默认音色（豆包语音合成大模型，cluster=volcano_tts） */
export const VOLC_VOICES: Voice[] = [
  { id: 'zh_female_cancan_mars_bigtts', name: '灿灿', gender: 'female', tags: ['通用'] },
  { id: 'zh_female_shuangkuaisisi_moon_bigtts', name: '爽快思思', gender: 'female', tags: ['通用'] },
  { id: 'zh_female_wanwanxiaohe_moon_bigtts', name: '湾湾小何', gender: 'female', tags: ['台湾口音'] },
  { id: 'zh_female_tianmeixiaoyuan_moon_bigtts', name: '甜美小源', gender: 'female', tags: ['甜美'] },
  { id: 'zh_male_wennuanahu_moon_bigtts', name: '温暖阿虎', gender: 'male', tags: ['通用'] },
  { id: 'zh_male_shaonianzixin_moon_bigtts', name: '少年梓辛', gender: 'male', tags: ['少年'] },
  { id: 'zh_male_jingqiangkanye_moon_bigtts', name: '京腔侃爷', gender: 'male', tags: ['北京口音'] },
  { id: 'zh_male_yangguangqingnian_moon_bigtts', name: '阳光青年', gender: 'male', tags: ['青年'] },
]
export const OPENAI_VOICES: Voice[] = ['alloy', 'echo', 'fable', 'onyx', 'nova', 'shimmer'].map((id) => ({ id, name: id }))

// ---------- 文本与 MP3 工具（桌面端 speech-client.ts 有一份相同实现，改动请同步） ----------

/** 按句切分：句末标点（。！？!?；;…、英文「. 」）与换行断句，标点留在句尾；过长的句子再按逗号 / 定长切开 */
export function splitSentences(text: string, maxLen = 150): string[] {
  const out: string[] = []
  // 英文句号后接空白才断句（避免拆开 3.5、e.g 这类）
  const parts = text.replace(/\r\n?/g, '\n').replace(/\.[ \t]+/g, '.\n').match(/[^。！？!?；;…\n]+(?:[。！？!?；;…]+|\n+|$)|[。！？!?；;…]+/g) ?? []
  for (const raw of parts) {
    const s = raw.replace(/\n+/g, '').trim()
    if (!s || !/[\p{L}\p{N}]/u.test(s)) {
      // 纯标点并到上一句
      if (s && out.length) out[out.length - 1] += s
      continue
    }
    if ([...s].length <= maxLen) { out.push(s); continue }
    let cur = ''
    for (const piece of s.match(/[^，,、：:]+[，,、：:]*/g) ?? [s]) {
      if (cur && [...cur + piece].length > maxLen) { out.push(cur); cur = '' }
      cur += piece
      while ([...cur].length > maxLen) { const c = [...cur]; out.push(c.slice(0, maxLen).join('')); cur = c.slice(maxLen).join('') }
    }
    if (cur) out.push(cur)
  }
  return out
}

/** 去掉 MP3 开头的 ID3v2 标签（拼接时只保留音频帧） */
export function stripId3(buf: Buffer): Buffer {
  if (buf.length > 10 && buf.toString('latin1', 0, 3) === 'ID3') {
    const size = ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f)
    return buf.subarray(10 + size + (buf[5] & 0x10 ? 10 : 0))
  }
  return buf
}

const BITRATES: Record<string, number[]> = {
  V1L3: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  V2L3: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
}
const RATES: Record<number, number[]> = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] }

/** 扫描 MPEG Layer III 帧头累计时长（秒）；不是 MP3 返回 0 */
export function mp3Duration(input: Buffer): number {
  const buf = stripId3(input)
  let i = 0
  let seconds = 0
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff || (buf[i + 1] & 0xe0) !== 0xe0) { i++; continue }
    const ver = (buf[i + 1] >> 3) & 3 // 3=MPEG1 2=MPEG2 0=MPEG2.5
    const layer = (buf[i + 1] >> 1) & 3 // 1=Layer III
    const br = BITRATES[ver === 3 ? 'V1L3' : 'V2L3'][(buf[i + 2] >> 4) & 15]
    const sr = RATES[ver]?.[(buf[i + 2] >> 2) & 3]
    if (ver === 1 || layer !== 1 || !br || !sr) { i++; continue }
    const pad = (buf[i + 2] >> 1) & 1
    const samples = ver === 3 ? 1152 : 576
    const len = Math.floor(((samples / 8) * br * 1000) / sr) + pad
    seconds += samples / sr
    i += len
  }
  return seconds
}

/** 由音频字节数估算时长（秒）：WAV 读头部 byteRate，MP3 按 32kbps */
export function estimateAudioSeconds(audio: Buffer, format: 'mp3' | 'wav'): number {
  if (format === 'wav' && audio.length > 44 && audio.toString('latin1', 0, 4) === 'RIFF') {
    const byteRate = audio.readUInt32LE(28)
    if (byteRate > 0) return Math.max(0, audio.length - 44) / byteRate
  }
  return (audio.length * 8) / 32000
}

/** 单价 × 用量，向上取整，最低 1（免费模式下为 0） */
export function usageCost(pricing: Pricing, sku: 'asr.minute' | 'tts.1kchars', units: number, free = false): number {
  return free ? 0 : Math.max(1, Math.ceil(priceOf(pricing, sku) * units - 1e-9))
}

// ---------- 服务商适配器 ----------

export interface SpeechVendor {
  id: 'volc' | 'openai'
  transcribe(audio: Buffer, format: 'mp3' | 'wav', language?: string, opts?: AsrOptions): Promise<AsrResult>
  /** 合成一句，返回 MP3 与时长（秒） */
  synthesizeOne(text: string, voice: string, speed: number): Promise<{ audio: Buffer; duration: number }>
  voices(): Voice[]
}

const upstreamError = async (what: string, r: Response) => httpError(502, `${what}错误 ${r.status}: ${(await r.text()).slice(0, 300)}`)

/**
 * 火山引擎·豆包语音
 * - ASR 录音文件识别大模型 极速版：https://www.volcengine.com/docs/6561/1631584
 *   POST {base}/api/v3/auc/bigmodel/recognize/flash，头 X-Api-App-Key / X-Api-Access-Key / X-Api-Resource-Id / X-Api-Request-Id / X-Api-Sequence: -1
 *   响应头 X-Api-Status-Code=20000000 成功（20000003 静音）；result.utterances[].start_time/end_time 毫秒，audio_info.duration 毫秒
 * - TTS 大模型 HTTP 非流式 V1：https://www.volcengine.com/docs/6561/1257584
 *   POST {base}/api/v1/tts，头 Authorization: Bearer;{token}；返回 code=3000、data=base64 音频、addition.duration 毫秒
 */
export class VolcSpeech implements SpeechVendor {
  id = 'volc' as const
  constructor(private c: { appId: string; accessToken: string; asrResourceId: string; ttsCluster: string; apiBase: string; voicesJson?: string }, private fetchFn: typeof fetch) {}

  async transcribe(audio: Buffer, format: 'mp3' | 'wav', language?: string, opts: AsrOptions = {}): Promise<AsrResult> {
    const r = await this.fetchFn(`${this.c.apiBase}/api/v3/auc/bigmodel/recognize/flash`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'X-Api-App-Key': this.c.appId,
        'X-Api-Access-Key': this.c.accessToken,
        'X-Api-Resource-Id': this.c.asrResourceId,
        'X-Api-Request-Id': randomUUID(),
        'X-Api-Sequence': '-1',
      },
      body: JSON.stringify({
        user: { uid: this.c.appId },
        audio: { data: audio.toString('base64'), format, ...(language ? { language } : {}) },
        request: volcAsrRequest(opts),
      }),
      signal: AbortSignal.timeout(300_000),
    })
    const code = r.headers.get('x-api-status-code')
    if (code === '20000003') return { segments: [], duration: estimateAudioSeconds(audio, format), ...(opts.words ? { wordLevel: 'none' as const } : {}) }
    if (!r.ok || (code && code !== '20000000')) {
      const msg = r.headers.get('x-api-message')
      throw httpError(502, `语音识别服务错误 ${code ?? r.status}: ${(msg || (await r.text())).slice(0, 300)}`)
    }
    return parseVolcAsr(await r.json(), estimateAudioSeconds(audio, format), opts)
  }

  async synthesizeOne(text: string, voice: string, speed: number) {
    const r = await this.fetchFn(`${this.c.apiBase}/api/v1/tts`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer;${this.c.accessToken}` },
      body: JSON.stringify({
        app: { appid: this.c.appId, token: this.c.accessToken, cluster: this.c.ttsCluster },
        user: { uid: 'toolbox' },
        audio: { voice_type: voice, encoding: 'mp3', speed_ratio: speed },
        request: { reqid: randomUUID(), text, operation: 'query' },
      }),
      signal: AbortSignal.timeout(60_000),
    })
    if (!r.ok) throw await upstreamError('语音合成服务', r)
    const j: any = await r.json()
    if (j?.code !== 3000 || typeof j?.data !== 'string') throw httpError(502, `语音合成服务错误 ${j?.code}: ${String(j?.message ?? '').slice(0, 300)}`)
    const audio = Buffer.from(j.data, 'base64')
    const ms = Number(j?.addition?.duration)
    return { audio, duration: ms > 0 ? ms / 1000 : mp3Duration(audio) }
  }

  voices() { return VOLC_VOICES }
}

/** 火山极速版请求参数（与桌面端 volcAsrRequest 一致）：show_utterances 显式打开；要词级时关语义顺滑 */
export const volcAsrRequest = (opts: AsrOptions = {}) => ({
  model_name: 'bigmodel', enable_itn: true, enable_punc: true, show_utterances: true, ...(opts.words ? { enable_ddc: false } : {}),
})

/** 词：过滤空文本 / 非有限数 / end < start；end == start 时补 20ms（与桌面端一致） */
function asrWord(text: unknown, start: number, end: number, confidence?: unknown): AsrWord | undefined {
  const t = String(text ?? '').trim()
  if (!t || !Number.isFinite(start) || !Number.isFinite(end) || end < start) return undefined
  const c = Number(confidence)
  return { text: t, start: round3(start), end: round3(end === start ? start + 0.02 : end), ...(confidence !== undefined && Number.isFinite(c) ? { confidence: c } : {}) }
}
const withWordLevel = (r: AsrResult): AsrResult => ({ ...r, wordLevel: r.segments.some((g) => g.words?.length) ? 'exact' : 'none' })

/** opts.words 为真时解析 utterances[].words（毫秒）与说话人；否则与旧版输出完全一致 */
export function parseVolcAsr(j: any, fallbackDuration: number, opts: AsrOptions = {}): AsrResult {
  const segments: AsrSegment[] = (j?.result?.utterances ?? [])
    .map((u: any) => {
      const seg: AsrSegment = { start: Number(u.start_time) / 1000, end: Number(u.end_time) / 1000, text: String(u.text ?? '').trim() }
      if (!opts.words) return seg
      const words = (Array.isArray(u.words) ? u.words : [])
        .map((w: any) => asrWord(w?.text, Number(w?.start_time) / 1000, Number(w?.end_time) / 1000, w?.confidence))
        .filter(Boolean) as AsrWord[]
      if (words.length) seg.words = words
      const speaker = u.additions?.speaker ?? u.speaker
      if (speaker !== undefined && speaker !== null && String(speaker)) seg.speaker = String(speaker)
      return seg
    })
    .filter((s: AsrSegment) => s.text && Number.isFinite(s.start) && Number.isFinite(s.end))
  const ms = Number(j?.audio_info?.duration ?? j?.result?.additions?.duration)
  const r = { segments, duration: ms > 0 ? ms / 1000 : fallbackDuration }
  return opts.words ? withWordLevel(r) : r
}

/** OpenAI 兼容：/audio/transcriptions（verbose_json）与 /audio/speech */
export class OpenAiSpeech implements SpeechVendor {
  id = 'openai' as const
  constructor(private c: { baseUrl: string; apiKey: string; asrModel: string; ttsModel: string }, private fetchFn: typeof fetch) {}

  async transcribe(audio: Buffer, format: 'mp3' | 'wav', language?: string, opts: AsrOptions = {}): Promise<AsrResult> {
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(audio)], { type: format === 'wav' ? 'audio/wav' : 'audio/mpeg' }), `audio.${format}`)
    form.append('model', this.c.asrModel)
    form.append('response_format', 'verbose_json')
    form.append('timestamp_granularities[]', 'segment')
    if (opts.words && openAiSupportsWords(this.c.asrModel)) form.append('timestamp_granularities[]', 'word')
    if (language) form.append('language', language.split('-')[0])
    const r = await this.fetchFn(`${this.c.baseUrl}/audio/transcriptions`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.c.apiKey}` },
      body: form,
      signal: AbortSignal.timeout(300_000),
    })
    if (!r.ok) throw await upstreamError('语音识别服务', r)
    return parseOpenAiAsr(await r.json(), estimateAudioSeconds(audio, format), opts)
  }

  async synthesizeOne(text: string, voice: string, speed: number) {
    const r = await this.fetchFn(`${this.c.baseUrl}/audio/speech`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.c.apiKey}` },
      body: JSON.stringify({ model: this.c.ttsModel, input: text, voice, speed, response_format: 'mp3' }),
      signal: AbortSignal.timeout(60_000),
    })
    if (!r.ok) throw await upstreamError('语音合成服务', r)
    const audio = Buffer.from(await r.arrayBuffer())
    return { audio, duration: mp3Duration(audio) }
  }

  voices() { return OPENAI_VOICES }
}

/** OpenAI 兼容：顶层 words[]（秒）按开始时间归到所属段（段前的归第一段，段间空隙归前一段） */
export function parseOpenAiAsr(j: any, fallbackDuration: number, opts: AsrOptions = {}): AsrResult {
  const segments: AsrSegment[] = (j?.segments ?? [])
    .map((s: any) => ({ start: Number(s.start), end: Number(s.end), text: String(s.text ?? '').trim() }))
    .filter((s: AsrSegment) => s.text && Number.isFinite(s.start) && Number.isFinite(s.end))
  if (!segments.length && typeof j?.text === 'string' && j.text.trim()) segments.push({ start: 0, end: Number(j.duration) || fallbackDuration, text: j.text.trim() })
  const d = Number(j?.duration)
  const r = { segments, duration: d > 0 ? d : fallbackDuration }
  if (!opts.words) return r
  const words = (Array.isArray(j?.words) ? j.words : [])
    .map((w: any) => asrWord(w?.word ?? w?.text, Number(w?.start), Number(w?.end), w?.confidence ?? w?.probability))
    .filter(Boolean) as AsrWord[]
  for (const w of words) {
    let k = 0
    while (k + 1 < segments.length && segments[k + 1].start <= w.start) k++
    const seg = segments[k]
    if (seg) (seg.words ??= []).push(w)
  }
  return withWordLevel(r)
}

/** OpenAI 官方：只有 whisper-1 支持 verbose_json 的时间粒度；gpt-4o-*-transcribe 只回 json */
export const openAiSupportsWords = (model: string) => !/gpt-4o.*transcribe/i.test(model)

export function createSpeechVendor(c: SpeechConfig, kind: 'asr' | 'tts', fetchFn: typeof fetch): SpeechVendor | null {
  const v = kind === 'asr' ? c.asrVendor : c.ttsVendor
  if (v === 'volc' && c.volcAppId && c.volcAccessToken) {
    return new VolcSpeech({ appId: c.volcAppId, accessToken: c.volcAccessToken, asrResourceId: c.volcAsrResourceId, ttsCluster: c.volcTtsCluster, apiBase: c.volcApiBase }, fetchFn)
  }
  if (v === 'openai' && c.openaiKey && c.openaiBaseUrl) {
    return new OpenAiSpeech({ baseUrl: c.openaiBaseUrl, apiKey: c.openaiKey, asrModel: c.openaiAsrModel, ttsModel: c.openaiTtsModel }, fetchFn)
  }
  return null
}

/** 逐句合成后拼接（MP3 帧直接拼接），返回每句在配音中的起止时间 */
export async function synthesizeSentences(vendor: Pick<SpeechVendor, 'synthesizeOne'>, text: string, voice: string, speed: number, concurrency = 3) {
  const list = splitSentences(text)
  if (!list.length) throw httpError(400, '文案为空')
  const parts: { audio: Buffer; duration: number }[] = new Array(list.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(concurrency, list.length) }, async () => {
    while (next < list.length) {
      const i = next++
      parts[i] = await vendor.synthesizeOne(list[i], voice, speed)
    }
  }))
  let t = 0
  const sentences: TtsSentence[] = list.map((s, i) => {
    const start = t
    t += parts[i].duration
    return { text: s, start: round3(start), end: round3(t) }
  })
  const audio = Buffer.concat(parts.map((p, i) => (i === 0 ? p.audio : stripId3(p.audio))))
  return { audio, format: 'mp3' as const, duration: round3(t), sentences }
}

const round3 = (n: number) => Math.round(n * 1000) / 1000

// ---------- 路由 ----------

export function speechRoutes(app: FastifyInstance, { cfg, billing }: AppContext) {
  const asr = createSpeechVendor(cfg.speech, 'asr', cfg.fetch)
  const tts = createSpeechVendor(cfg.speech, 'tts', cfg.fetch)

  app.post('/v1/asr/transcribe', { bodyLimit: BODY_LIMIT }, async (req) => {
    if (!asr) throw httpError(503, NOT_CONFIGURED)
    const b = (req.body ?? {}) as { audio?: unknown; format?: unknown; language?: unknown; words?: unknown }
    const format = b.format === 'wav' ? 'wav' : b.format === 'mp3' || b.format === undefined ? 'mp3' : null
    if (!format) throw httpError(400, 'format 只支持 mp3 / wav')
    if (typeof b.audio !== 'string' || !b.audio) throw httpError(400, '缺少 audio（base64）')
    const audio = Buffer.from(b.audio, 'base64')
    if (!audio.length) throw httpError(400, 'audio 不是合法的 base64 音频')
    const est = estimateAudioSeconds(audio, format)
    if (est > MAX_AUDIO_SECONDS) throw httpError(413, `音频过长（约 ${Math.round(est / 60)} 分钟），单次最多 60 分钟`)
    const language = typeof b.language === 'string' && b.language ? b.language.slice(0, 20) : undefined

    const uid = req.user!.id
    const pre = usageCost(cfg.pricing, 'asr.minute', est / 60, billing.free)
    const charge = billing.hold(uid, 'asr.minute', pre, `语音识别预扣 ≈${(est / 60).toFixed(1)} 分钟`)
    let result: AsrResult
    try {
      result = await asr.transcribe(audio, format, language, b.words === true ? { words: true } : {})
    } catch (e) {
      billing.refund(uid, charge)
      throw e
    }
    const actual = usageCost(cfg.pricing, 'asr.minute', result.duration / 60, billing.free)
    if (actual < pre) billing.refund(uid, charge, pre - actual, `按实际时长 ${result.duration.toFixed(1)} 秒退还`)
    else if (actual > pre) billing.topUp(uid, charge, actual - pre)
    return result
  })

  app.post('/v1/tts/synthesize', { bodyLimit: 1024 * 1024 }, async (req) => {
    if (!tts) throw httpError(503, NOT_CONFIGURED.replace('ASR_VENDOR', 'TTS_VENDOR'))
    const b = (req.body ?? {}) as { text?: unknown; voice?: unknown; speed?: unknown; format?: unknown }
    if (typeof b.text !== 'string' || !b.text.trim()) throw httpError(400, '缺少 text')
    const text = b.text.trim()
    const chars = [...text].length
    if (chars > MAX_TTS_CHARS) throw httpError(400, `文案过长（${chars} 字），单次最多 ${MAX_TTS_CHARS} 字`)
    if (b.format !== undefined && b.format !== 'mp3') throw httpError(400, 'format 只支持 mp3')
    if (typeof b.voice !== 'string' || !b.voice) throw httpError(400, '缺少 voice')
    const speed = b.speed === undefined ? 1 : Number(b.speed)
    if (!(speed >= 0.5 && speed <= 2)) throw httpError(400, 'speed 应为 0.5~2')

    const uid = req.user!.id
    const charge = billing.hold(uid, 'tts.1kchars', usageCost(cfg.pricing, 'tts.1kchars', chars / 1000, billing.free), `语音合成 ${chars} 字`)
    try {
      const out = await synthesizeSentences(tts, text, b.voice, speed)
      return { ...out, audio: out.audio.toString('base64') }
    } catch (e) {
      billing.refund(uid, charge)
      throw e
    }
  })

  const voices = async () => {
    if (!tts) throw httpError(503, NOT_CONFIGURED.replace('ASR_VENDOR', 'TTS_VENDOR'))
    if (cfg.speech.voicesJson) {
      try {
        const list = JSON.parse(cfg.speech.voicesJson)
        if (Array.isArray(list)) return { voices: list as Voice[] }
      } catch { /* 配置错误时回退到默认列表 */ }
    }
    return { voices: tts.voices() }
  }
  app.get('/v1/tts/voices', voices)
  // ctx.cloud() 只发 POST：兼容旧宿主
  app.post('/v1/tts/voices', voices)
}
