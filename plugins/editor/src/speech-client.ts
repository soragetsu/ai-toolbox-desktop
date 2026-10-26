import { randomUUID } from 'node:crypto'
import type { PluginContext } from '@toolbox/plugin-sdk'

/**
 * 剪辑语音客户端：ASR 字幕识别 / TTS 配音（契约见 /data/asr-tts/CONTRACT.md）。
 * - cloud（默认）：经云端 server 中转（/v1/asr/transcribe、/v1/tts/synthesize、/v1/tts/voices），扣积分
 * - own：用户自己的火山 / OpenAI 兼容 Key，由桌面端直连服务商，不扣积分
 * 字段映射与按句切分和 server/src/speech.ts 保持一致（两边各一份，改动请同步）。
 */

/** 词级时间（秒）：火山逐字、不带标点；OpenAI 兼容按词。只在 transcribe(…, { words: true }) 时出现 */
export interface AsrWord { text: string; start: number; end: number; confidence?: number }
export interface AsrSegment { start: number; end: number; text: string; words?: AsrWord[]; speaker?: string }
export interface AsrResult {
  segments: AsrSegment[]
  duration: number
  /** 只在请求 words 时给出：exact=服务商给了词级；none=没给（调用方自行按字数插值） */
  wordLevel?: 'exact' | 'approx' | 'none'
}
export interface TranscribeOptions {
  language?: string
  /** 取证用：要词级时间（火山 show_utterances + 关 enable_ddc；OpenAI 兼容追加 word 粒度）。剪辑字幕不传，行为不变 */
  words?: boolean
}
export interface TtsWord { text: string; start: number; end: number; confidence?: number }
export interface TtsSentence { text: string; start: number; end: number; words?: TtsWord[] }
export interface TtsResult { audio: Buffer; format: 'mp3' | 'wav'; duration: number; sentences: TtsSentence[]; words?: TtsWord[]; wordLevel?: 'exact' | 'approx' | 'none' }
export interface Voice { id: string; name: string; gender?: 'male' | 'female'; tags?: string[] }

export interface SpeechSettings {
  mode: 'cloud' | 'own'
  vendor: 'volc' | 'openai'
  /**
   * 火山引擎·豆包语音。两种接入方式：
   * - apiKey（新版控制台，2.0 模型）：V3 接口，头 X-Api-Key + X-Api-Resource-Id
   * - appId + accessToken（旧版控制台，1.0 模型）：V1 接口，头 Authorization: Bearer;{token}
   * 填了 apiKey 就优先走新版，两者都填时以 apiKey 为准。
   */
  volc?: {
    appId: string
    accessToken: string
    apiKey?: string
    asrResourceId?: string
    ttsResourceId?: string
    ttsCluster?: string
    apiBase?: string
  }
  openai?: { baseUrl: string; apiKey: string; asrModel?: string; ttsModel?: string }
}

export class SpeechNotConfiguredError extends Error {
  code = 'SPEECH_NOT_CONFIGURED' as const
  constructor(detail = '请在「设置 → 剪辑 · 语音」中配置') {
    super(`未配置语音服务：${detail}`)
    this.name = 'SpeechNotConfiguredError'
  }
}

export interface SpeechClient {
  transcribe(audio: Buffer, format: 'mp3' | 'wav', opts?: TranscribeOptions): Promise<AsrResult>
  synthesize(text: string, opts: { voice: string; speed: number; words?: boolean }): Promise<TtsResult>
  voices(): Promise<Voice[]>
}

export const MAX_TTS_CHARS = 5000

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

/**
 * 豆包语音 2.0（新版控制台 / API Key 接入）可用音色，均已在 seed-tts-2.0 资源下实测出声。
 * 注意：方言类（京腔侃爷 / 北京小爷 / 湾湾小何）与角色扮演类（satum_*_tob）属于另外的资源，
 * 账号未单独开通时会返回 55000000 resource ID is mismatched with speaker related resource，
 * 因此不放进默认列表。
 */
export const VOLC_VOICES_2: Voice[] = [
  { id: 'zh_female_vv_uranus_bigtts', name: 'vivi 2.0', gender: 'female', tags: ['通用'] },
  { id: 'zh_female_xiaohe_uranus_bigtts', name: '小何', gender: 'female', tags: ['通用'] },
  { id: 'zh_female_cancan_uranus_bigtts', name: '灿灿', gender: 'female', tags: ['通用'] },
  { id: 'zh_female_shuangkuaisisi_uranus_bigtts', name: '爽快思思', gender: 'female', tags: ['通用'] },
  { id: 'zh_female_tianmeixiaoyuan_uranus_bigtts', name: '甜美小源', gender: 'female', tags: ['甜美'] },
  { id: 'zh_female_qingxinnvsheng_uranus_bigtts', name: '清新女声', gender: 'female', tags: ['通用'] },
  { id: 'zh_female_linjianvhai_uranus_bigtts', name: '邻家女孩', gender: 'female', tags: ['通用'] },
  { id: 'zh_male_m191_uranus_bigtts', name: '云舟', gender: 'male', tags: ['通用'] },
  { id: 'zh_male_taocheng_uranus_bigtts', name: '小天', gender: 'male', tags: ['通用'] },
  { id: 'zh_male_wennuanahu_uranus_bigtts', name: '温暖阿虎', gender: 'male', tags: ['通用'] },
  { id: 'zh_male_shaonianzixin_uranus_bigtts', name: '少年梓辛', gender: 'male', tags: ['少年'] },
  { id: 'zh_male_yangguangqingnian_uranus_bigtts', name: '阳光青年', gender: 'male', tags: ['青年'] },
  { id: 'zh_male_ruyayichen_uranus_bigtts', name: '儒雅逸尘', gender: 'male', tags: ['通用'] },
  { id: 'zh_male_yuanboxiaoshu_uranus_bigtts', name: '渊博小叔', gender: 'male', tags: ['通用'] },
  { id: 'zh_male_baqiqingshu_uranus_bigtts', name: '霸气青叔', gender: 'male', tags: ['通用'] },
  { id: 'zh_female_yingyujiaoxue_uranus_bigtts', name: '英语教学', gender: 'female', tags: ['英文'] },
  { id: 'en_male_tim_uranus_bigtts', name: 'Tim', gender: 'male', tags: ['英文'] },
]

// ---------- 文本与 MP3 工具（与 server/src/speech.ts 相同） ----------

/** 按句切分：句末标点（。！？!?；;…、英文「. 」）与换行断句，标点留在句尾；过长的句子再按逗号 / 定长切开 */
export function splitSentences(text: string, maxLen = 150): string[] {
  const out: string[] = []
  // 英文句号后接空白才断句（避免拆开 3.5、e.g 这类）
  const parts = text.replace(/\r\n?/g, '\n').replace(/\.[ \t]+/g, '.\n').match(/[^。！？!?；;…\n]+(?:[。！？!?；;…]+|\n+|$)|[。！？!?；;…]+/g) ?? []
  for (const raw of parts) {
    const s = raw.replace(/\n+/g, '').trim()
    if (!s || !/[\p{L}\p{N}]/u.test(s)) {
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
    const ver = (buf[i + 1] >> 3) & 3
    const layer = (buf[i + 1] >> 1) & 3
    const br = BITRATES[ver === 3 ? 'V1L3' : 'V2L3'][(buf[i + 2] >> 4) & 15]
    const sr = RATES[ver]?.[(buf[i + 2] >> 2) & 3]
    if (ver === 1 || layer !== 1 || !br || !sr) { i++; continue }
    const pad = (buf[i + 2] >> 1) & 1
    const samples = ver === 3 ? 1152 : 576
    seconds += samples / sr
    i += Math.floor(((samples / 8) * br * 1000) / sr) + pad
  }
  return seconds
}

export function estimateAudioSeconds(audio: Buffer, format: 'mp3' | 'wav'): number {
  if (format === 'wav' && audio.length > 44 && audio.toString('latin1', 0, 4) === 'RIFF') {
    const byteRate = audio.readUInt32LE(28)
    if (byteRate > 0) return Math.max(0, audio.length - 44) / byteRate
  }
  return (audio.length * 8) / 32000
}

const round3 = (n: number) => Math.round(n * 1000) / 1000

/** 逐句合成后拼接 MP3，得到每句起止时间；有字级时间时同步平移到整段配音 */
export async function synthesizeSentences(one: (text: string) => Promise<{ audio: Buffer; duration: number; words?: TtsWord[] }>, text: string, concurrency = 3): Promise<TtsResult> {
  const list = splitSentences(text)
  if (!list.length) throw new Error('配音文案为空')
  const parts: { audio: Buffer; duration: number; words?: TtsWord[] }[] = new Array(list.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(concurrency, list.length) }, async () => {
    while (next < list.length) {
      const i = next++
      parts[i] = await one(list[i])
    }
  }))
  let t = 0
  const sentences = list.map((s, i) => {
    const start = t
    t += parts[i].duration
    const words = parts[i].words?.map((w) => ({ ...w, start: round3(start + w.start), end: round3(start + w.end) }))
    return { text: s, start: round3(start), end: round3(t), ...(words?.length ? { words } : {}) }
  })
  const words = sentences.flatMap((s) => s.words ?? [])
  return {
    audio: Buffer.concat(parts.map((p, i) => (i === 0 ? p.audio : stripId3(p.audio)))), format: 'mp3', duration: round3(t), sentences,
    ...(words.length ? { words, wordLevel: 'exact' as const } : {}),
  }
}

export function parseVolcTtsWords(value: any): TtsWord[] {
  const list = Array.isArray(value?.words) ? value.words : []
  return list.map((w: any) => {
    const text = String(w?.word ?? w?.text ?? '').trim()
    const start = Number(w?.startTime ?? w?.start_time ?? w?.start)
    const end = Number(w?.endTime ?? w?.end_time ?? w?.end)
    const confidence = Number(w?.confidence)
    if (!text || !Number.isFinite(start) || !Number.isFinite(end) || end < start) return undefined
    return { text, start: round3(start), end: round3(end === start ? start + 0.02 : end), ...(Number.isFinite(confidence) ? { confidence } : {}) }
  }).filter(Boolean) as TtsWord[]
}

/** 词：过滤空文本 / 非有限数 / end < start；end == start 时补 20ms（VERIFY-SPEECH-VISION §1.3） */
function asrWord(text: unknown, start: number, end: number, confidence?: unknown): AsrWord | undefined {
  const t = String(text ?? '').trim()
  if (!t || !Number.isFinite(start) || !Number.isFinite(end) || end < start) return undefined
  const c = Number(confidence)
  return { text: t, start: round3(start), end: round3(end === start ? start + 0.02 : end), ...(confidence !== undefined && Number.isFinite(c) ? { confidence: c } : {}) }
}
const withWordLevel = (r: AsrResult): AsrResult => ({ ...r, wordLevel: r.segments.some((g) => g.words?.length) ? 'exact' : 'none' })

/** opts.words 为真时解析 utterances[].words（毫秒）与说话人；否则与旧版输出完全一致 */
export function parseVolcAsr(j: any, fallbackDuration: number, opts: { words?: boolean } = {}): AsrResult {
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

/** OpenAI 兼容：顶层 words[]（秒）按开始时间归到所属段（段前的归第一段，段间空隙归前一段） */
export function parseOpenAiAsr(j: any, fallbackDuration: number, opts: { words?: boolean } = {}): AsrResult {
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

/** OpenAI 官方：只有 whisper-1 支持 verbose_json 的时间粒度；gpt-4o-*-transcribe 只回 json（VERIFY-SPEECH-VISION §3） */
export const openAiSupportsWords = (model: string) => !/gpt-4o.*transcribe/i.test(model)

// ---------- 客户端 ----------

const DEFAULTS: SpeechSettings = { mode: 'cloud', vendor: 'volc' }

/** 读取 ctx.settings['editor.speech']（也兼容嵌套 settings.editor.speech） */
export function readSpeechSettings(ctx: Pick<PluginContext, 'settings'>): SpeechSettings {
  const s = ctx.settings?.['editor.speech'] ?? ctx.settings?.editor?.speech ?? {}
  return { ...DEFAULTS, ...s, mode: s.mode === 'own' ? 'own' : 'cloud', vendor: s.vendor === 'openai' ? 'openai' : 'volc' }
}

const checkText = (text: string) => {
  const t = String(text ?? '').trim()
  if (!t) throw new Error('配音文案为空')
  if ([...t].length > MAX_TTS_CHARS) throw new Error(`配音文案过长（${[...t].length} 字），单次最多 ${MAX_TTS_CHARS} 字`)
  return t
}
const checkSpeed = (speed: number) => {
  const v = speed === undefined ? 1 : Number(speed)
  if (!(v >= 0.5 && v <= 2)) throw new Error('语速应为 0.5~2')
  return v
}

/** 每次调用时读取最新设置（设置页切换模式后无需重建客户端）；deps.fetch 供 own 模式测试注入 */
export function createSpeechClient(ctx: PluginContext, deps: { fetch?: typeof fetch } = {}): SpeechClient {
  const fetchFn = (...a: Parameters<typeof fetch>) => (deps.fetch ?? globalThis.fetch)(...a)
  const impl = () => {
    const s = readSpeechSettings(ctx)
    return s.mode === 'own' ? ownClient(s, fetchFn) : cloudClient(ctx)
  }
  return {
    transcribe: async (audio, format, opts) => impl().transcribe(audio, format, opts),
    synthesize: async (text, opts) => impl().synthesize(text, opts),
    voices: async () => impl().voices(),
  }
}

/** cloud 模式：经 server 中转；503 / 501 转成 SpeechNotConfiguredError */
function cloudClient(ctx: PluginContext): SpeechClient {
  const call = async (path: string, body?: unknown, method = 'POST'): Promise<any> => {
    if (ctx.cloudFetch) {
      const r = await ctx.cloudFetch(path, method === 'GET'
        ? { method }
        : { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) })
      const text = await r.text()
      let j: any
      try { j = text ? JSON.parse(text) : {} } catch { j = undefined }
      if (r.status === 503 || r.status === 501) throw new SpeechNotConfiguredError(j?.error ?? '云端未开通语音服务')
      if (!r.ok) throw new Error(j?.error ? String(j.error) : `云端错误 ${r.status}: ${text.slice(0, 300)}`)
      if (j === undefined) throw new Error('云端返回的不是 JSON')
      return j
    }
    try {
      return await ctx.cloud(path, body ?? {})
    } catch (e: any) {
      const m = /云端错误 (50[13])\b:?\s*(.*)/s.exec(String(e?.message ?? ''))
      if (m) {
        let detail = m[2]
        try { detail = JSON.parse(detail).error ?? detail } catch { /* 原样 */ }
        throw new SpeechNotConfiguredError(detail || '云端未开通语音服务')
      }
      throw e
    }
  }
  return {
    async transcribe(audio, format, opts = {}) {
      const r = await call('/v1/asr/transcribe', { audio: audio.toString('base64'), format, ...(opts.language ? { language: opts.language } : {}), ...(opts.words ? { words: true } : {}) })
      const out: AsrResult = { segments: r.segments ?? [], duration: Number(r.duration) || 0 }
      // 旧 server 不认 words：段里没有词时 wordLevel=none，由调用方插值
      return opts.words ? { ...out, wordLevel: r.wordLevel === 'exact' || r.wordLevel === 'approx' ? r.wordLevel : withWordLevel(out).wordLevel } : out
    },
    async synthesize(text, opts) {
      const r = await call('/v1/tts/synthesize', { text: checkText(text), voice: opts.voice, speed: checkSpeed(opts.speed), format: 'mp3' })
      return { audio: Buffer.from(String(r.audio ?? ''), 'base64'), format: r.format === 'wav' ? 'wav' : 'mp3', duration: Number(r.duration) || 0, sentences: r.sentences ?? [] }
    },
    async voices() {
      // ctx.cloud 只发 POST，server 两种方法都支持
      return (await call('/v1/tts/voices', undefined, ctx.cloudFetch ? 'GET' : 'POST')).voices ?? []
    },
  }
}

/** 火山极速版请求参数：show_utterances 显式打开（无害，VERIFY §1.2）；取证要词级时关掉语义顺滑，词才对得上发音 */
export const volcAsrRequest = (opts: TranscribeOptions = {}) => ({
  model_name: 'bigmodel', enable_itn: true, enable_punc: true, show_utterances: true, ...(opts.words ? { enable_ddc: false } : {}),
})
const silent = (audio: Buffer, format: 'mp3' | 'wav', opts: TranscribeOptions = {}): AsrResult => {
  const r = { segments: [], duration: estimateAudioSeconds(audio, format) }
  return opts.words ? { ...r, wordLevel: 'none' } : r
}

const upstreamError = async (what: string, r: Response) => new Error(`${what}错误 ${r.status}: ${(await r.text()).slice(0, 300)}`)

/**
 * 豆包语音 2.0（新版控制台）·API Key 接入。与旧版 AppID + Access Token 的差异：
 * - 认证：请求头 X-Api-Key，不再用 Authorization: Bearer;{token}
 * - 资源：必须带 X-Api-Resource-Id；识别 volc.seedasr.sauc.duration，合成 seed-tts-2.0
 * - 合成：POST /api/v3/tts/unidirectional/sse，返回 text/event-stream，
 *   每行 data: {"code":0,"data":"<base64 音频分片>"}，code=20000000 表示结束；
 *   出错时 HTTP 仍是 200，要看事件体里的 code（如 45000030 资源未授权）
 */
function volcApiKeyClient(apiKey: string, base: string, v: NonNullable<SpeechSettings['volc']>, fetchFn: typeof fetch): SpeechClient {
  const asrResourceId = v.asrResourceId || 'volc.seedasr.sauc.duration'
  const ttsResourceId = v.ttsResourceId || 'seed-tts-2.0'
  const headers = (rid: string) => ({
    'content-type': 'application/json',
    'X-Api-Key': apiKey,
    'X-Api-Resource-Id': rid,
    'X-Api-Request-Id': randomUUID(),
    'X-Api-Sequence': '-1',
  })
  const authHint = '火山引擎鉴权失败，请检查 API Key 是否有效、对应服务是否已开通'

  return {
    async transcribe(audio, format, opts = {}) {
      const r = await fetchFn(`${base}/api/v3/auc/bigmodel/recognize/flash`, {
        method: 'POST',
        headers: headers(asrResourceId),
        body: JSON.stringify({
          user: { uid: 'toolbox' },
          audio: { data: audio.toString('base64'), format, ...(opts.language ? { language: opts.language } : {}) },
          request: volcAsrRequest(opts),
        }),
        signal: AbortSignal.timeout(300_000),
      })
      const code = r.headers.get('x-api-status-code')
      const msg = r.headers.get('x-api-message') ?? ''
      if (code === '20000003') return silent(audio, format, opts)
      if (r.status === 401 || r.status === 403) throw new SpeechNotConfiguredError(`${authHint}${msg ? `（${msg}）` : ''}`)
      if (!r.ok || (code && code !== '20000000')) throw new Error(`语音识别服务错误 ${code ?? r.status}${msg ? `: ${msg}` : ''}`.slice(0, 300))
      return parseVolcAsr(await r.json(), estimateAudioSeconds(audio, format), opts)
    },
    synthesize(text, opts) {
      const speed = checkSpeed(opts.speed)
      // 没指定音色时用 2.0 的第一个音色：留空会让服务端挑一个 1.0 音色，报 resource ID mismatch
      const speaker = opts.voice || VOLC_VOICES_2[0].id
      const content = checkText(text)
      // 英文音色（en_ 前缀，如 Tim）读不了纯中文：实测服务端返回 200 但零音频，提前给可读提示
      if (/^en[_-]/i.test(speaker) && /[\u4e00-\u9fff]/.test(content) && !/[A-Za-z]/.test(content)) {
        const name = VOLC_VOICES_2.find((v) => v.id === speaker)?.name ?? speaker
        throw new Error(`「${name}」是英文音色，不能朗读纯中文文案。请换用中文音色（如 vivi 2.0、小何、云舟）`)
      }
      // V3 用 speech_rate（整数百分比，-50~100）；旧版 V1 用的是倍率 speed_ratio
      const speechRate = Math.max(-50, Math.min(100, Math.round((speed - 1) * 100)))
      return synthesizeSentences(async (t) => {
        const r = await fetchFn(`${base}/api/v3/tts/unidirectional/sse`, {
          method: 'POST',
          headers: headers(ttsResourceId),
          body: JSON.stringify({
            user: { uid: 'toolbox' },
            req_params: { text: t, speaker, audio_params: { format: 'mp3', sample_rate: 24000, speech_rate: speechRate, ...(opts.words ? { enable_subtitle: true } : {}) } },
          }),
          signal: AbortSignal.timeout(120_000),
        })
        if (r.status === 401 || r.status === 403) throw new SpeechNotConfiguredError(authHint)
        if (!r.ok) throw await upstreamError('语音合成服务', r)
        const chunks: string[] = []
        const words: TtsWord[] = []
        let failure = ''
        for (const line of (await r.text()).split(/\r?\n/)) {
          const raw = line.trim()
          if (!raw.startsWith('data:')) continue
          let j: any
          try { j = JSON.parse(raw.slice(5).trim()) } catch { continue }
          const code = Number(j?.code ?? 0)
          if (code === 20000000) continue // OK：结束标记
          if (code !== 0) { failure ||= `${code}: ${String(j?.message ?? '')}`; continue }
          if (typeof j?.data === 'string' && j.data) chunks.push(j.data)
          const sentence = j?.sentence ?? (typeof j?.data === 'object' ? j.data.sentence : undefined)
          if (opts.words && sentence) words.push(...parseVolcTtsWords(sentence))
        }
        if (failure) {
          // 55000000：音色与资源不匹配（方言 / 角色扮演类音色属于其它资源，账号未开通时无法使用）
          if (failure.includes('55000000')) {
            throw new Error('该音色当前账号用不了：方言、角色扮演类音色属于另外的资源授权。请换用「通用」类音色，或在控制台开通对应资源后再试')
          }
          throw new Error(`语音合成服务错误 ${failure.slice(0, 300)}`)
        }
        if (!chunks.length) throw new Error(`语音合成服务未返回音频（音色 ${speaker}）：可能是该音色不支持文案的语言，请换一个音色再试`)
        const audio = Buffer.from(chunks.join(''), 'base64')
        return { audio, duration: mp3Duration(audio) || estimateAudioSeconds(audio, 'mp3'), ...(words.length ? { words } : {}) }
      }, checkText(text))
    },
    async voices() { return VOLC_VOICES_2 },
  }
}

/** own 模式：直连服务商（文档链接见 server/src/speech.ts） */
function ownClient(s: SpeechSettings, fetchFn: typeof fetch): SpeechClient {
  if (s.vendor === 'openai') {
    const o = s.openai
    if (!o?.apiKey || !o.baseUrl) throw new SpeechNotConfiguredError('请在「设置 → 剪辑 · 语音」中填写 OpenAI 兼容接口地址与 API Key')
    const base = o.baseUrl.replace(/\/+$/, '')
    const auth = { authorization: `Bearer ${o.apiKey}` }
    return {
      async transcribe(audio, format, opts = {}) {
        const form = new FormData()
        form.append('file', new Blob([new Uint8Array(audio)], { type: format === 'wav' ? 'audio/wav' : 'audio/mpeg' }), `audio.${format}`)
        const model = o.asrModel || 'whisper-1'
        form.append('model', model)
        form.append('response_format', 'verbose_json')
        form.append('timestamp_granularities[]', 'segment')
        if (opts.words && openAiSupportsWords(model)) form.append('timestamp_granularities[]', 'word')
        if (opts.language) form.append('language', opts.language.split('-')[0])
        const r = await fetchFn(`${base}/audio/transcriptions`, { method: 'POST', headers: auth, body: form, signal: AbortSignal.timeout(300_000) })
        if (r.status === 401) throw new SpeechNotConfiguredError('OpenAI 兼容接口 API Key 无效')
        if (!r.ok) throw await upstreamError('语音识别服务', r)
        return parseOpenAiAsr(await r.json(), estimateAudioSeconds(audio, format), opts)
      },
      synthesize(text, opts) {
        const speed = checkSpeed(opts.speed)
        return synthesizeSentences(async (input) => {
          const r = await fetchFn(`${base}/audio/speech`, {
            method: 'POST',
            headers: { ...auth, 'content-type': 'application/json' },
            body: JSON.stringify({ model: o.ttsModel || 'tts-1', input, voice: opts.voice, speed, response_format: 'mp3' }),
            signal: AbortSignal.timeout(60_000),
          })
          if (r.status === 401) throw new SpeechNotConfiguredError('OpenAI 兼容接口 API Key 无效')
          if (!r.ok) throw await upstreamError('语音合成服务', r)
          const audio = Buffer.from(await r.arrayBuffer())
          return { audio, duration: mp3Duration(audio) }
        }, checkText(text))
      },
      async voices() { return OPENAI_VOICES },
    }
  }

  const v = s.volc
  const base = (v?.apiBase || 'https://openspeech.bytedance.com').replace(/\/+$/, '')
  const apiKey = v?.apiKey?.trim()
  // 新版控制台（豆包语音 2.0）：只填 API Key 即可，走 V3 接口
  if (apiKey && v) return volcApiKeyClient(apiKey, base, v, fetchFn)
  if (!v?.appId || !v.accessToken) throw new SpeechNotConfiguredError('请在「设置 → 剪辑 · 语音」中填写火山引擎 API Key，或旧版的 App ID 与 Access Token')
  return {
    async transcribe(audio, format, opts = {}) {
      const r = await fetchFn(`${base}/api/v3/auc/bigmodel/recognize/flash`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'X-Api-App-Key': v.appId,
          'X-Api-Access-Key': v.accessToken,
          'X-Api-Resource-Id': v.asrResourceId || 'volc.bigasr.auc_turbo',
          'X-Api-Request-Id': randomUUID(),
          'X-Api-Sequence': '-1',
        },
        body: JSON.stringify({
          user: { uid: v.appId },
          audio: { data: audio.toString('base64'), format, ...(opts.language ? { language: opts.language } : {}) },
          request: volcAsrRequest(opts),
        }),
        signal: AbortSignal.timeout(300_000),
      })
      const code = r.headers.get('x-api-status-code')
      if (code === '20000003') return silent(audio, format, opts)
      if (r.status === 401 || r.status === 403) throw new SpeechNotConfiguredError(`火山引擎鉴权失败（${code ?? r.status}），请检查 App ID / Access Token 及 ASR 资源权限`)
      if (!r.ok || (code && code !== '20000000')) {
        const msg = r.headers.get('x-api-message')
        throw new Error(`语音识别服务错误 ${code ?? r.status}: ${(msg || (await r.text())).slice(0, 300)}`)
      }
      return parseVolcAsr(await r.json(), estimateAudioSeconds(audio, format), opts)
    },
    synthesize(text, opts) {
      const speed = checkSpeed(opts.speed)
      return synthesizeSentences(async (t) => {
        const r = await fetchFn(`${base}/api/v1/tts`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer;${v.accessToken}` },
          body: JSON.stringify({
            app: { appid: v.appId, token: v.accessToken, cluster: v.ttsCluster || 'volcano_tts' },
            user: { uid: 'toolbox' },
            audio: { voice_type: opts.voice, encoding: 'mp3', speed_ratio: speed },
            request: { reqid: randomUUID(), text: t, operation: 'query' },
          }),
          signal: AbortSignal.timeout(60_000),
        })
        if (r.status === 401 || r.status === 403) throw new SpeechNotConfiguredError('火山引擎鉴权失败，请检查 App ID / Access Token')
        if (!r.ok) throw await upstreamError('语音合成服务', r)
        const j: any = await r.json()
        if (j?.code !== 3000 || typeof j?.data !== 'string') throw new Error(`语音合成服务错误 ${j?.code}: ${String(j?.message ?? '').slice(0, 300)}`)
        const audio = Buffer.from(j.data, 'base64')
        const ms = Number(j?.addition?.duration)
        return { audio, duration: ms > 0 ? ms / 1000 : mp3Duration(audio) }
      }, checkText(text))
    },
    async voices() { return VOLC_VOICES },
  }
}
