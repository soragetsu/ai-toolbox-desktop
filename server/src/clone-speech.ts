import type { FastifyInstance } from 'fastify'
import type { AppContext } from './context'
import { httpError } from './http'
import { createSpeechVendor, estimateAudioSeconds, MAX_TTS_CHARS, synthesizeSentences, usageCost, type AsrWord } from './speech'

export function cloneSpeechRoutes(app: FastifyInstance, { cfg, billing }: AppContext) {
  const tts = createSpeechVendor(cfg.speech, 'tts', cfg.fetch)
  const asr = createSpeechVendor(cfg.speech, 'asr', cfg.fetch)

  app.post('/v1/clone/tts/synthesize', { bodyLimit: 1024 * 1024 }, async (req) => {
    if (!tts) throw httpError(503, '服务端未配置语音服务（TTS_VENDOR / VOLC_APP_ID / VOLC_ACCESS_TOKEN）')
    const b = (req.body ?? {}) as { text?: unknown; voice?: unknown; speed?: unknown; words?: unknown }
    if (typeof b.text !== 'string' || !b.text.trim()) throw httpError(400, '缺少 text')
    const text = b.text.trim()
    const chars = [...text].length
    if (chars > MAX_TTS_CHARS) throw httpError(400, `文案过长（${chars} 字），单次最多 ${MAX_TTS_CHARS} 字`)
    const speed = b.speed === undefined ? 1 : Number(b.speed)
    if (!(speed >= 0.5 && speed <= 2)) throw httpError(400, 'speed 应为 0.5~2')
    const voice = typeof b.voice === 'string' && b.voice ? b.voice : tts.voices()[0]?.id
    if (!voice) throw httpError(400, '缺少可用音色')

    const uid = req.user!.id
    const ttsCharge = billing.hold(uid, 'tts.1kchars', usageCost(cfg.pricing, 'tts.1kchars', chars / 1000, billing.free), `爆款复刻配音 ${chars} 字`)
    let out: Awaited<ReturnType<typeof synthesizeSentences>>
    try {
      out = await synthesizeSentences(tts, text, voice, speed)
    } catch (e) {
      billing.refund(uid, ttsCharge)
      throw e
    }

    let words: AsrWord[] = []
    let warning: string | undefined
    if (b.words === true) {
      if (!asr) warning = '服务端未配置 ASR，目标时间线将按字数插值（approx）'
      else {
        const est = estimateAudioSeconds(out.audio, out.format)
        const pre = usageCost(cfg.pricing, 'asr.minute', est / 60, billing.free)
        let charge: ReturnType<typeof billing.hold> | undefined
        try {
          charge = billing.hold(uid, 'asr.minute', pre, `复刻配音词级回测预扣 ≈${(est / 60).toFixed(1)} 分钟`)
          const recognized = await asr.transcribe(out.audio, out.format, undefined, { words: true })
          words = recognized.segments.flatMap((s) => s.words ?? [])
          const actual = usageCost(cfg.pricing, 'asr.minute', recognized.duration / 60, billing.free)
          if (actual < pre) billing.refund(uid, charge, pre - actual, `按实际时长 ${recognized.duration.toFixed(1)} 秒退还`)
          else if (actual > pre) billing.topUp(uid, charge, actual - pre)
          if (!words.length) warning = 'ASR 未返回词级时间，目标时间线将按字数插值（approx）'
        } catch (e) {
          if (charge) billing.refund(uid, charge)
          warning = `ASR 回测不可用（${String((e as any)?.message ?? e).slice(0, 100)}），保留已合成音频；目标时间线将按字数插值（approx）`
        }
      }
    }
    const sentences = out.sentences.map((s) => ({
      ...s,
      ...(words.length ? { words: words.filter((w) => w.start >= s.start && w.start < s.end) } : {}),
    }))
    return {
      ...out, sentences, audio: out.audio.toString('base64'),
      wordLevel: words.length ? 'exact' : 'none', ...(b.words === true ? { words } : {}), ...(warning ? { warning } : {}),
    }
  })
}
