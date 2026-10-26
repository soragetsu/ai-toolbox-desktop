import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeApp, register, adminCredits } from './helpers'
import { loadSpeechConfig, type SpeechConfig } from '../src/config'
import { mp3Duration, splitSentences, stripId3 } from '../src/speech'

/** 静音 MP3：MPEG-2 Layer III 16kHz 单声道 32kbps，每帧 144 字节 / 36ms */
const silentMp3 = (frames: number) => {
  const f = Buffer.alloc(144)
  f.set([0xff, 0xf3, 0x48, 0xc0])
  return Buffer.concat(Array.from({ length: frames }, () => f))
}

type Call = { url: string; init: any; body: any }
type Reply = { status?: number; json?: any; bin?: Buffer; headers?: Record<string, string> }
/** 支持响应头与二进制响应的上游 mock（火山 ASR 状态码在响应头里，OpenAI TTS 返回 mp3） */
function upstream(handler: (url: URL, body: any, init: any) => Reply | Promise<Reply>) {
  const calls: Call[] = []
  const fn = (async (input: any, init: any = {}) => {
    const url = new URL(String(input))
    let body: any = init.body
    if (typeof body === 'string') body = JSON.parse(body)
    calls.push({ url: url.toString(), init, body })
    const r = await handler(url, body, init)
    const payload = r.bin ? new Uint8Array(r.bin) : JSON.stringify(r.json ?? {})
    return new Response(payload, { status: r.status ?? 200, headers: { 'content-type': r.bin ? 'audio/mpeg' : 'application/json', ...r.headers } })
  }) as typeof fetch
  return { fn, calls }
}

const VOLC: SpeechConfig = loadSpeechConfig({ VOLC_APP_ID: 'app-1', VOLC_ACCESS_TOKEN: 'tok-1', VOLC_API_BASE: 'https://volc.test' })
const OPENAI: SpeechConfig = loadSpeechConfig({ ASR_VENDOR: 'openai', TTS_VENDOR: 'openai', OPENAI_SPEECH_KEY: 'sk-oa', OPENAI_SPEECH_BASE_URL: 'https://oa.test/v1' })

/** 32kbps 下 n 秒的字节数 */
const bytesFor = (seconds: number) => Buffer.alloc(seconds * 4000, 1)

async function setup(speech: SpeechConfig, handler: Parameters<typeof upstream>[0], credits = 100) {
  const up = upstream(handler)
  const { app } = makeApp(undefined, { speech, fetch: up.fn })
  const u = await register(app)
  if (credits) await adminCredits(app, u.user.id, credits)
  const ledger = async () => (await app.inject({ method: 'GET', url: '/v1/credits/ledger', headers: u.auth })).json()
  return { app, u, calls: up.calls, ledger }
}

const volcAsrOk = (ms: number) => ({
  headers: { 'x-api-status-code': '20000000', 'x-api-message': 'OK' },
  json: {
    audio_info: { duration: ms },
    result: { additions: { duration: String(ms) }, text: '你好。世界。', utterances: [{ start_time: 450, end_time: 1530, text: ' 你好。', words: [] }, { start_time: 1600, end_time: 2400, text: '世界。' }, { start_time: 2500, end_time: 2600, text: '  ' }] },
  },
})

test('ASR 火山：字段映射 + 按估算时长预扣、按实际时长多退', async () => {
  const { app, u, calls, ledger } = await setup(VOLC, () => volcAsrOk(2499))
  // 5 分钟估算（32kbps）→ 预扣 2×5=10；实际 2.499 秒 → ceil(2×0.042)=1，退 9
  const r = await app.inject({ method: 'POST', url: '/v1/asr/transcribe', headers: u.auth, payload: { audio: bytesFor(300).toString('base64'), format: 'mp3', language: 'zh-CN' } })
  assert.equal(r.statusCode, 200, r.body)
  assert.deepEqual(r.json(), { segments: [{ start: 0.45, end: 1.53, text: '你好。' }, { start: 1.6, end: 2.4, text: '世界。' }], duration: 2.499 })
  assert.equal(r.headers['x-credits-balance'], '99')

  const c = calls[0]
  assert.equal(c.url, 'https://volc.test/api/v3/auc/bigmodel/recognize/flash')
  assert.equal(c.init.headers['X-Api-App-Key'], 'app-1')
  assert.equal(c.init.headers['X-Api-Access-Key'], 'tok-1')
  assert.equal(c.init.headers['X-Api-Resource-Id'], 'volc.bigasr.auc_turbo')
  assert.match(c.init.headers['X-Api-Request-Id'], /^[0-9a-f-]{36}$/)
  assert.equal(c.body.audio.format, 'mp3')
  assert.equal(c.body.audio.language, 'zh-CN')
  assert.equal(Buffer.from(c.body.audio.data, 'base64').length, 300 * 4000)
  assert.equal(c.body.request.model_name, 'bigmodel')

  const l = await ledger()
  const charge = l.items.find((i: any) => i.kind === 'charge' && i.sku === 'asr.minute')
  const refund = l.items.find((i: any) => i.kind === 'refund')
  assert.equal(charge.delta, -10)
  assert.equal(refund.delta, 9)
  assert.equal(refund.ref_id, charge.id)
  await app.close()
})

test('ASR：实际时长超过预估时补扣', async () => {
  const { app, u, ledger } = await setup(VOLC, () => volcAsrOk(10 * 60_000))
  const r = await app.inject({ method: 'POST', url: '/v1/asr/transcribe', headers: u.auth, payload: { audio: bytesFor(60).toString('base64'), format: 'mp3' } })
  assert.equal(r.statusCode, 200)
  assert.equal((await ledger()).balance, 80) // 预扣 2 + 补扣 18 = 10 分钟 × 2
  await app.close()
})

test('ASR：火山状态码失败 → 502 并全额退还；静音返回空字幕', async () => {
  let mode = 'fail'
  const { app, u, ledger } = await setup(VOLC, () => (mode === 'fail'
    ? { status: 400, headers: { 'x-api-status-code': '20000018', 'x-api-message': 'invalid audio format' } }
    : { headers: { 'x-api-status-code': '20000003', 'x-api-message': 'silence' } }))
  const r = await app.inject({ method: 'POST', url: '/v1/asr/transcribe', headers: u.auth, payload: { audio: bytesFor(30).toString('base64'), format: 'mp3' } })
  assert.equal(r.statusCode, 502)
  assert.match(r.json().error, /20000018/)
  let l = await ledger()
  assert.equal(l.balance, 100)
  assert.equal(l.items.filter((i: any) => i.kind === 'refund').length, 1)

  mode = 'silence'
  const s = await app.inject({ method: 'POST', url: '/v1/asr/transcribe', headers: u.auth, payload: { audio: bytesFor(30).toString('base64'), format: 'mp3' } })
  assert.equal(s.statusCode, 200)
  assert.deepEqual(s.json().segments, [])
  l = await ledger()
  assert.equal(l.balance, 99) // 静音按估算 0.5 分钟计 1
  await app.close()
})

test('ASR：积分不足 402（不调用上游）、未配置 503、参数校验 400、超长 413', async () => {
  const { app, u, calls } = await setup(VOLC, () => volcAsrOk(1000), 0)
  const poor = await app.inject({ method: 'POST', url: '/v1/asr/transcribe', headers: u.auth, payload: { audio: bytesFor(10).toString('base64'), format: 'mp3' } })
  assert.equal(poor.statusCode, 402)
  assert.equal(calls.length, 0)
  await adminCredits(app, u.user.id, 1000)
  assert.equal((await app.inject({ method: 'POST', url: '/v1/asr/transcribe', headers: u.auth, payload: { format: 'mp3' } })).statusCode, 400)
  assert.equal((await app.inject({ method: 'POST', url: '/v1/asr/transcribe', headers: u.auth, payload: { audio: 'AAAA', format: 'flac' } })).statusCode, 400)
  // 61 分钟（32kbps ≈ 14.6MB，未超 25MB 请求体）→ 413
  const long = await app.inject({ method: 'POST', url: '/v1/asr/transcribe', headers: u.auth, payload: { audio: bytesFor(61 * 60).toString('base64'), format: 'mp3' } })
  assert.equal(long.statusCode, 413)
  assert.match(long.json().error, /60 分钟/)
  // 请求体超过 25MB → 413
  const huge = await app.inject({ method: 'POST', url: '/v1/asr/transcribe', headers: { ...u.auth, 'content-type': 'application/json' }, payload: JSON.stringify({ audio: 'A'.repeat(26 * 1024 * 1024), format: 'mp3' }) })
  assert.equal(huge.statusCode, 413)
  // 2MB 以上的普通请求能进来（路由级 bodyLimit 生效）
  const mid = await app.inject({ method: 'POST', url: '/v1/asr/transcribe', headers: u.auth, payload: { audio: bytesFor(1000).toString('base64'), format: 'mp3' } })
  assert.equal(mid.statusCode, 200)
  assert.equal(calls.length, 1)
  await app.close()

  const empty = makeApp()
  const v = await register(empty.app)
  for (const [method, url] of [['POST', '/v1/asr/transcribe'], ['POST', '/v1/tts/synthesize'], ['GET', '/v1/tts/voices']] as const) {
    const r = await empty.app.inject({ method, url, headers: v.auth, payload: method === 'POST' ? { audio: 'AAAA', text: 'x', voice: 'v' } : undefined })
    assert.equal(r.statusCode, 503, url)
    assert.match(r.json().error, /^服务端未配置语音服务/)
  }
  await empty.app.close()
})

test('TTS 火山：按句切分逐句合成，拼接 MP3 并给出每句时间', async () => {
  const { app, u, calls, ledger } = await setup(VOLC, (_url, body) => {
    const n = [...body.request.text].length // 每字 1 帧（36ms）
    return { json: { reqid: body.request.reqid, code: 3000, message: 'Success', sequence: -1, data: silentMp3(n).toString('base64'), addition: { duration: String(n * 36) } } }
  })
  const text = '大家好，欢迎来到直播间！今天给大家带来三款新品。\n第一款'
  const r = await app.inject({ method: 'POST', url: '/v1/tts/synthesize', headers: u.auth, payload: { text, voice: 'zh_female_cancan_mars_bigtts', speed: 1.2 } })
  assert.equal(r.statusCode, 200, r.body)
  const j = r.json()
  assert.equal(j.format, 'mp3')
  assert.deepEqual(j.sentences.map((s: any) => s.text), ['大家好，欢迎来到直播间！', '今天给大家带来三款新品。', '第一款'])
  assert.deepEqual(j.sentences.map((s: any) => [s.start, s.end]), [[0, 0.432], [0.432, 0.864], [0.864, 0.972]])
  assert.equal(j.duration, 0.972)
  const audio = Buffer.from(j.audio, 'base64')
  assert.equal(audio.length, 27 * 144)
  assert.ok(Math.abs(mp3Duration(audio) - 0.972) < 1e-6)

  assert.equal(calls.length, 3)
  const c = calls[0]
  assert.equal(c.url, 'https://volc.test/api/v1/tts')
  assert.equal(c.init.headers.authorization, 'Bearer;tok-1')
  assert.deepEqual(c.body.app, { appid: 'app-1', token: 'tok-1', cluster: 'volcano_tts' })
  assert.deepEqual(c.body.audio, { voice_type: 'zh_female_cancan_mars_bigtts', encoding: 'mp3', speed_ratio: 1.2 })
  assert.equal(c.body.request.operation, 'query')
  assert.ok(c.body.request.reqid)
  // 27 字 × 5/千字 → 向上取整 1
  assert.equal((await ledger()).balance, 99)
  await app.close()
})

test('TTS：失败全额退还、积分不足 402、超长 400、参数校验', async () => {
  let n = 0
  const { app, u, ledger } = await setup(VOLC, () => (++n === 2
    ? { json: { code: 3050, message: 'voice not found' } }
    : { json: { code: 3000, data: silentMp3(3).toString('base64'), addition: { duration: '108' } } }), 3)
  const r = await app.inject({ method: 'POST', url: '/v1/tts/synthesize', headers: u.auth, payload: { text: '一。二。三。', voice: 'x', speed: 1 } })
  assert.equal(r.statusCode, 502)
  assert.match(r.json().error, /3050/)
  assert.equal((await ledger()).balance, 3)

  const big = await app.inject({ method: 'POST', url: '/v1/tts/synthesize', headers: u.auth, payload: { text: '字'.repeat(5001), voice: 'x', speed: 1 } })
  assert.equal(big.statusCode, 400)
  const costly = await app.inject({ method: 'POST', url: '/v1/tts/synthesize', headers: u.auth, payload: { text: '字'.repeat(1001), voice: 'x', speed: 1 } })
  assert.equal(costly.statusCode, 402) // 需要 ceil(1.001×5)=6
  assert.equal((await app.inject({ method: 'POST', url: '/v1/tts/synthesize', headers: u.auth, payload: { text: '你好', voice: 'x', speed: 3 } })).statusCode, 400)
  assert.equal((await app.inject({ method: 'POST', url: '/v1/tts/synthesize', headers: u.auth, payload: { text: '你好', speed: 1 } })).statusCode, 400)
  assert.equal((await app.inject({ method: 'POST', url: '/v1/tts/synthesize', headers: u.auth, payload: { text: '你好', voice: 'x', format: 'wav' } })).statusCode, 400)
  await app.close()
})

test('音色列表：默认火山音色，TTS_VOICES_JSON 可覆盖，POST 兼容旧宿主', async () => {
  const a = await setup(VOLC, () => ({ json: {} }), 0)
  const r = await a.app.inject({ method: 'GET', url: '/v1/tts/voices', headers: a.u.auth })
  assert.equal(r.statusCode, 200)
  assert.ok(r.json().voices.some((v: any) => v.id === 'zh_female_cancan_mars_bigtts' && v.gender === 'female'))
  assert.equal((await a.app.inject({ method: 'POST', url: '/v1/tts/voices', headers: a.u.auth, payload: {} })).statusCode, 200)
  await a.app.close()

  const b = await setup({ ...VOLC, voicesJson: JSON.stringify([{ id: 'v1', name: '自定义' }]) }, () => ({ json: {} }), 0)
  assert.deepEqual((await b.app.inject({ method: 'GET', url: '/v1/tts/voices', headers: b.u.auth })).json(), { voices: [{ id: 'v1', name: '自定义' }] })
  await b.app.close()
})

test('OpenAI 兼容适配器：verbose_json 字段映射、/audio/speech 二进制 MP3 时长解析', async () => {
  const { app, u, calls } = await setup(OPENAI, (url, body) => {
    if (url.pathname === '/v1/audio/transcriptions') return { json: { text: '你好 世界', duration: 75.2, segments: [{ id: 0, start: 0, end: 1.5, text: ' 你好' }, { id: 1, start: 1.5, end: 3, text: ' 世界' }] } }
    if (url.pathname === '/v1/audio/speech') return { bin: Buffer.concat([Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x02xx', 'latin1'), silentMp3([...body.input].length)]) }
    return { status: 404, json: {} }
  })
  const r = await app.inject({ method: 'POST', url: '/v1/asr/transcribe', headers: u.auth, payload: { audio: bytesFor(80).toString('base64'), format: 'wav', language: 'zh-CN' } })
  assert.equal(r.statusCode, 200, r.body)
  assert.deepEqual(r.json(), { segments: [{ start: 0, end: 1.5, text: '你好' }, { start: 1.5, end: 3, text: '世界' }], duration: 75.2 })
  const form = calls[0].init.body as FormData
  assert.equal(calls[0].init.headers.authorization, 'Bearer sk-oa')
  assert.equal(form.get('model'), 'whisper-1')
  assert.equal(form.get('response_format'), 'verbose_json')
  assert.equal(form.get('language'), 'zh')
  assert.equal((form.get('file') as File).name, 'audio.wav')

  const t = await app.inject({ method: 'POST', url: '/v1/tts/synthesize', headers: u.auth, payload: { text: 'Hello there. 你好！', voice: 'nova', speed: 1 } })
  assert.equal(t.statusCode, 200, t.body)
  const j = t.json()
  assert.deepEqual(j.sentences.map((s: any) => s.text), ['Hello there.', '你好！'])
  assert.equal(j.sentences[1].start, 0.432) // 'Hello there.' 12 字符 × 36ms
  assert.equal(j.duration, 0.54)
  const audio = Buffer.from(j.audio, 'base64')
  assert.equal(audio.toString('latin1', 0, 3), 'ID3') // 第一段保留 ID3，后续段去掉
  assert.equal(audio.length, 12 + 15 * 144)
  const speech = calls.find((c) => c.url.endsWith('/audio/speech'))!
  assert.deepEqual(speech.body, { model: 'tts-1', input: 'Hello there.', voice: 'nova', speed: 1, response_format: 'mp3' })
  const v = (await app.inject({ method: 'GET', url: '/v1/tts/voices', headers: u.auth })).json()
  assert.deepEqual(v.voices.map((x: any) => x.id), ['alloy', 'echo', 'fable', 'onyx', 'nova', 'shimmer'])
  await app.close()
})

test('按句切分与 MP3 工具', () => {
  assert.deepEqual(splitSentences('你好！！世界？ OK. 结尾'), ['你好！！', '世界？', 'OK.', '结尾'])
  assert.deepEqual(splitSentences('一\n\n二；三…'), ['一', '二；', '三…'])
  assert.deepEqual(splitSentences('。。。'), [])
  const long = splitSentences(`${'甲'.repeat(100)}，${'乙'.repeat(100)}。`)
  assert.deepEqual(long.map((s) => [...s].length), [101, 101])
  assert.ok(splitSentences('丙'.repeat(400)).every((s) => [...s].length <= 150))
  assert.equal(stripId3(Buffer.from('ID3\x03\x00\x00\x00\x00\x00\x01xABC', 'latin1')).toString(), 'ABC')
  assert.ok(Math.abs(mp3Duration(silentMp3(100)) - 3.6) < 1e-9)
  assert.equal(mp3Duration(Buffer.from('not an mp3')), 0)
})

test('loadSpeechConfig：默认值与服务商推断', () => {
  assert.equal(loadSpeechConfig({}).asrVendor, '')
  const v = loadSpeechConfig({ VOLC_APP_ID: 'a', VOLC_ACCESS_TOKEN: 'b' })
  assert.equal(v.asrVendor, 'volc')
  assert.equal(v.volcApiBase, 'https://openspeech.bytedance.com')
  assert.equal(v.volcTtsCluster, 'volcano_tts')
  assert.equal(loadSpeechConfig({ VOLC_APP_ID: 'a', VOLC_ACCESS_TOKEN: 'b', TTS_VENDOR: 'openai' }).ttsVendor, 'openai')
  assert.equal(loadSpeechConfig({ ASR_VENDOR: 'bogus', VOLC_APP_ID: 'a', VOLC_ACCESS_TOKEN: 'b' }).asrVendor, '')
})

test('ASR 词级（words: true）：火山 utterances[].words 毫秒 → 秒、关语义顺滑；不传 words 时输出不变', async () => {
  const volcWords = () => ({
    headers: { 'x-api-status-code': '20000000', 'x-api-message': 'OK' },
    json: {
      audio_info: { duration: 2400 },
      result: { utterances: [
        { start_time: 450, end_time: 1530, text: '你好。', additions: { speaker: '1' }, words: [{ text: '你', start_time: 450, end_time: 900, confidence: 0.9 }, { text: '好', start_time: 900, end_time: 900 }, { text: '', start_time: 1000, end_time: 1100 }, { text: '坏', start_time: 1500, end_time: 1400 }] },
        { start_time: 1600, end_time: 2400, text: '世界。' },
      ] },
    },
  })
  const { app, u, calls } = await setup(VOLC, volcWords)
  const r = await app.inject({ method: 'POST', url: '/v1/asr/transcribe', headers: u.auth, payload: { audio: bytesFor(3).toString('base64'), format: 'mp3', words: true } })
  assert.equal(r.statusCode, 200, r.body)
  assert.deepEqual(r.json(), {
    segments: [
      { start: 0.45, end: 1.53, text: '你好。', speaker: '1', words: [{ text: '你', start: 0.45, end: 0.9, confidence: 0.9 }, { text: '好', start: 0.9, end: 0.92 }] },
      { start: 1.6, end: 2.4, text: '世界。' },
    ],
    duration: 2.4,
    wordLevel: 'exact',
  })
  assert.equal(calls[0].body.request.show_utterances, true)
  assert.equal(calls[0].body.request.enable_ddc, false)
  const plain = await app.inject({ method: 'POST', url: '/v1/asr/transcribe', headers: u.auth, payload: { audio: bytesFor(3).toString('base64'), format: 'mp3' } })
  assert.deepEqual(plain.json(), { segments: [{ start: 0.45, end: 1.53, text: '你好。' }, { start: 1.6, end: 2.4, text: '世界。' }], duration: 2.4 })
  assert.equal(calls[1].body.request.enable_ddc, undefined)
  await app.close()
})

test('ASR 词级（words: true）：OpenAI 兼容追加 word 粒度、顶层 words 归段；gpt-4o-transcribe 不请求 word', async () => {
  const { app, u, calls } = await setup(OPENAI, () => ({ json: { text: '你好 世界', duration: 3, segments: [{ start: 0, end: 1.5, text: '你好' }, { start: 1.5, end: 3, text: '世界' }], words: [{ word: '你', start: 0.1, end: 0.6 }, { word: '好', start: 0.6, end: 1.2 }, { word: '世', start: 1.6, end: 2.1 }, { word: '界', start: 2.1, end: 2.8 }] } }))
  const r = await app.inject({ method: 'POST', url: '/v1/asr/transcribe', headers: u.auth, payload: { audio: bytesFor(3).toString('base64'), format: 'mp3', words: true } })
  assert.equal(r.statusCode, 200, r.body)
  const j = r.json()
  assert.equal(j.wordLevel, 'exact')
  assert.deepEqual(j.segments.map((s: any) => s.words.map((w: any) => w.text).join('')), ['你好', '世界'])
  assert.deepEqual((calls[0].init.body as FormData).getAll('timestamp_granularities[]'), ['segment', 'word'])
  await app.close()

  const b = await setup({ ...OPENAI, openaiAsrModel: 'gpt-4o-mini-transcribe' }, () => ({ json: { text: '你好', duration: 1 } }))
  const r2 = await b.app.inject({ method: 'POST', url: '/v1/asr/transcribe', headers: b.u.auth, payload: { audio: bytesFor(3).toString('base64'), format: 'mp3', words: true } })
  assert.equal(r2.json().wordLevel, 'none')
  assert.deepEqual((b.calls[0].init.body as FormData).getAll('timestamp_granularities[]'), ['segment'])
  await b.app.close()
})

test('复刻配音中转：TTS 后 ASR 回测词级，两个用量分别扣积分', async () => {
  const { app, u, calls, ledger } = await setup(VOLC, (url, body) => {
    if (url.pathname === '/api/v1/tts') return { json: { code: 3000, data: silentMp3(2).toString('base64'), addition: { duration: '72' } } }
    return {
      headers: { 'x-api-status-code': '20000000', 'x-api-message': 'OK' },
      json: { audio_info: { duration: 72 }, result: { utterances: [{ start_time: 0, end_time: 72, text: '你好', words: [{ text: '你', start_time: 0, end_time: 36 }, { text: '好', start_time: 36, end_time: 72 }] }] } },
    }
  })
  const r = await app.inject({ method: 'POST', url: '/v1/clone/tts/synthesize', headers: u.auth, payload: { text: '你好', voice: 'x', speed: 1, words: true } })
  assert.equal(r.statusCode, 200, r.body)
  const j = r.json()
  assert.equal(j.wordLevel, 'exact')
  assert.deepEqual(j.words, [{ text: '你', start: 0, end: 0.036 }, { text: '好', start: 0.036, end: 0.072 }])
  assert.deepEqual(j.sentences[0].words, j.words)
  assert.equal(calls.length, 2)
  assert.equal(calls[1].body.request.enable_ddc, false)
  const l = await ledger()
  assert.equal(l.balance, 98) // 两个短用量各自最低 1 积分
  assert.ok(l.items.some((i: any) => i.kind === 'charge' && i.sku === 'tts.1kchars'))
  assert.ok(l.items.some((i: any) => i.kind === 'charge' && i.sku === 'asr.minute'))
  await app.close()
})

test('复刻配音：ASR 回测积分不足仍保留已合成音频，不重复扣 TTS', async () => {
  const { app, u, calls, ledger } = await setup(VOLC, () => ({ json: { code: 3000, data: silentMp3(2).toString('base64'), addition: { duration: '72' } } }), 1)
  const r = await app.inject({ method: 'POST', url: '/v1/clone/tts/synthesize', headers: u.auth, payload: { text: '你好', voice: 'x', speed: 1, words: true } })
  assert.equal(r.statusCode, 200, r.body)
  assert.equal(r.json().wordLevel, 'none')
  assert.match(r.json().warning, /保留已合成音频/)
  assert.ok(Buffer.from(r.json().audio, 'base64').length > 0)
  assert.equal(calls.length, 1)
  assert.equal((await ledger()).balance, 0)
  await app.close()
})
