import { randomUUID } from 'node:crypto'
import type { PluginContext } from '@toolbox/plugin-sdk'

/**
 * 剪辑语音客户端：ASR 字幕识别 / TTS 配音（契约见 /data/asr-tts/CONTRACT.md）。
 * - cloud（默认）：经云端 server 中转（/v1/asr/transcribe、/v1/tts/synthesize、/v1/tts/voices），扣积分
 * - own：用户自己的火山 / OpenAI 兼容 Key，由桌面端直连服务商，不扣积分
 * 字段映射与按句切分和 server/src/speech.ts 保持一致（两边各一份，改动请同步）。
 */

export interface AsrSegment { start: number; end: number; text: string }
export interface AsrResult { segments: AsrSegment[]; duration: number }
export interface TtsSentence { text: string; start: number; end: number }
export interface TtsResult { audio: Buffer; format: 'mp3' | 'wav'; duration: number; sentences: TtsSentence[] }
export interface Voice { id: string; name: string; gender?: 'male' | 'female'; tags?: string[] }

export interface SpeechSettings {
  mode: 'cloud' | 'own'
  vendor: 'volc' | 'openai'
  volc?: { appId: string; accessToken: string; asrResourceId?: string; ttsCluster?: string; apiBase?: string }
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
  transcribe(audio: Buffer, format: 'mp3' | 'wav', opts?: { language?: string }): Promise<AsrResult>
  synthesize(text: string, opts: { voice: string; speed: number }): Promise<TtsResult>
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

/** 逐句合成后拼接 MP3，得到每句起止时间 */
export async function synthesizeSentences(one: (text: string) => Promise<{ audio: Buffer; duration: number }>, text: string, concurrency = 3): Promise<TtsResult> {
  const list = splitSentences(text)
  if (!list.length) throw new Error('配音文案为空')
  const parts: { audio: Buffer; duration: number }[] = new Array(list.length)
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
    return { text: s, start: round3(start), end: round3(t) }
  })
  return { audio: Buffer.concat(parts.map((p, i) => (i === 0 ? p.audio : stripId3(p.audio)))), format: 'mp3', duration: round3(t), sentences }
}

export function parseVolcAsr(j: any, fallbackDuration: number): AsrResult {
  const segments: AsrSegment[] = (j?.result?.utterances ?? [])
    .map((u: any) => ({ start: Number(u.start_time) / 1000, end: Number(u.end_time) / 1000, text: String(u.text ?? '').trim() }))
    .filter((s: AsrSegment) => s.text && Number.isFinite(s.start) && Number.isFinite(s.end))
  const ms = Number(j?.audio_info?.duration ?? j?.result?.additions?.duration)
  return { segments, duration: ms > 0 ? ms / 1000 : fallbackDuration }
}

export function parseOpenAiAsr(j: any, fallbackDuration: number): AsrResult {
  const segments: AsrSegment[] = (j?.segments ?? [])
    .map((s: any) => ({ start: Number(s.start), end: Number(s.end), text: String(s.text ?? '').trim() }))
    .filter((s: AsrSegment) => s.text && Number.isFinite(s.start) && Number.isFinite(s.end))
  if (!segments.length && typeof j?.text === 'string' && j.text.trim()) segments.push({ start: 0, end: Number(j.duration) || fallbackDuration, text: j.text.trim() })
  const d = Number(j?.duration)
  return { segments, duration: d > 0 ? d : fallbackDuration }
}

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
      const r = await call('/v1/asr/transcribe', { audio: audio.toString('base64'), format, ...(opts.language ? { language: opts.language } : {}) })
      return { segments: r.segments ?? [], duration: Number(r.duration) || 0 }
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

const upstreamError = async (what: string, r: Response) => new Error(`${what}错误 ${r.status}: ${(await r.text()).slice(0, 300)}`)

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
        form.append('model', o.asrModel || 'whisper-1')
        form.append('response_format', 'verbose_json')
        form.append('timestamp_granularities[]', 'segment')
        if (opts.language) form.append('language', opts.language.split('-')[0])
        const r = await fetchFn(`${base}/audio/transcriptions`, { method: 'POST', headers: auth, body: form, signal: AbortSignal.timeout(300_000) })
        if (r.status === 401) throw new SpeechNotConfiguredError('OpenAI 兼容接口 API Key 无效')
        if (!r.ok) throw await upstreamError('语音识别服务', r)
        return parseOpenAiAsr(await r.json(), estimateAudioSeconds(audio, format))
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
  if (!v?.appId || !v.accessToken) throw new SpeechNotConfiguredError('请在「设置 → 剪辑 · 语音」中填写火山引擎 App ID 与 Access Token')
  const base = (v.apiBase || 'https://openspeech.bytedance.com').replace(/\/+$/, '')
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
          request: { model_name: 'bigmodel', enable_itn: true, enable_punc: true },
        }),
        signal: AbortSignal.timeout(300_000),
      })
      const code = r.headers.get('x-api-status-code')
      if (code === '20000003') return { segments: [], duration: estimateAudioSeconds(audio, format) }
      if (r.status === 401 || r.status === 403) throw new SpeechNotConfiguredError(`火山引擎鉴权失败（${code ?? r.status}），请检查 App ID / Access Token 及 ASR 资源权限`)
      if (!r.ok || (code && code !== '20000000')) {
        const msg = r.headers.get('x-api-message')
        throw new Error(`语音识别服务错误 ${code ?? r.status}: ${(msg || (await r.text())).slice(0, 300)}`)
      }
      return parseVolcAsr(await r.json(), estimateAudioSeconds(audio, format))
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
