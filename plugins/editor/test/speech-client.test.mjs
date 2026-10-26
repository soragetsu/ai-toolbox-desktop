/**
 * 语音客户端离线单测（假 fetch / 假 ctx，不访问外网、不需要 ffmpeg）。
 * 运行：node --import tsx plugins/editor/test/speech-client.test.mjs
 */
import assert from 'node:assert/strict'
import { createSpeechClient, mp3Duration, splitSentences, SpeechNotConfiguredError } from '../src/speech-client.ts'

let pass = 0
const ok = async (name, fn) => {
  await fn()
  pass++
  console.log(`  ✓ ${name}`)
}

/** 静音 MP3：MPEG-2 Layer III 16kHz 单声道 32kbps，每帧 144 字节 / 36ms */
const silentMp3 = (frames) => {
  const f = Buffer.alloc(144)
  f.set([0xff, 0xf3, 0x48, 0xc0])
  return Buffer.concat(Array.from({ length: frames }, () => f))
}
const jsonRes = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })

/** 假 fetch：记录调用，handler 返回 Response */
function fakeFetch(handler) {
  const calls = []
  const fn = async (input, init = {}) => {
    const url = new URL(String(input))
    const body = typeof init.body === 'string' ? JSON.parse(init.body) : init.body
    calls.push({ url: url.toString(), init, body })
    return handler(url, body, init)
  }
  return { fn, calls }
}
const makeCtx = (speech, extra = {}) => ({
  dataDir: '/tmp',
  settings: { 'editor.speech': speech },
  log: () => {},
  progress: () => {},
  cloud: async () => { throw new Error('offline') },
  ...extra,
})

const isNotConfigured = (e) => e instanceof SpeechNotConfiguredError && e.code === 'SPEECH_NOT_CONFIGURED' && /^未配置语音服务/.test(e.message)

console.log('speech-client')

await ok('cloud 模式（cloudFetch）：转写 / 合成 / 音色走 server，Key 不出现在桌面端', async () => {
  const f = fakeFetch((url) => {
    if (url.pathname === '/v1/asr/transcribe') return jsonRes({ segments: [{ start: 0, end: 1, text: '你好' }], duration: 1.2 })
    if (url.pathname === '/v1/tts/synthesize') return jsonRes({ audio: silentMp3(10).toString('base64'), format: 'mp3', duration: 0.36, sentences: [{ text: '你好。', start: 0, end: 0.36 }] })
    if (url.pathname === '/v1/tts/voices') return jsonRes({ voices: [{ id: 'v1', name: '灿灿' }] })
    return jsonRes({}, 404)
  })
  const ctx = makeCtx({ mode: 'cloud', vendor: 'volc' }, { cloudFetch: (p, init) => f.fn(`https://cloud.test${p}`, init) })
  const c = createSpeechClient(ctx)
  assert.deepEqual(await c.transcribe(Buffer.from('abc'), 'mp3', { language: 'zh-CN' }), { segments: [{ start: 0, end: 1, text: '你好' }], duration: 1.2 })
  assert.deepEqual(f.calls[0].body, { audio: Buffer.from('abc').toString('base64'), format: 'mp3', language: 'zh-CN' })
  const t = await c.synthesize('你好。', { voice: 'v1', speed: 1 })
  assert.ok(Buffer.isBuffer(t.audio) && t.audio.length === 1440)
  assert.equal(t.duration, 0.36)
  assert.deepEqual(f.calls[1].body, { text: '你好。', voice: 'v1', speed: 1, format: 'mp3' })
  assert.deepEqual(await c.voices(), [{ id: 'v1', name: '灿灿' }])
  assert.equal(f.calls[2].init.method, 'GET')
})

await ok('cloud 模式：503 / 501 → SpeechNotConfiguredError；402 等保留 server 文案', async () => {
  let status = 503
  const ctx = makeCtx(undefined, { cloudFetch: async () => jsonRes({ error: status === 402 ? '积分不足（需要 2，剩余 0）' : '服务端未配置语音服务（ASR_VENDOR / VOLC_APP_ID / VOLC_ACCESS_TOKEN）' }, status) })
  const c = createSpeechClient(ctx) // 未设置 editor.speech 时默认 cloud
  await assert.rejects(c.transcribe(Buffer.from('a'), 'mp3'), (e) => isNotConfigured(e) && /服务端未配置/.test(e.message))
  status = 501
  await assert.rejects(c.voices(), isNotConfigured)
  status = 402
  await assert.rejects(c.transcribe(Buffer.from('a'), 'mp3'), (e) => !(e instanceof SpeechNotConfiguredError) && /积分不足/.test(e.message))
})

await ok('cloud 模式（旧宿主只有 ctx.cloud）：解析「云端错误 503」', async () => {
  const seen = []
  const ctx = makeCtx({ mode: 'cloud' }, {
    cloud: async (path, body) => {
      seen.push([path, body])
      if (path === '/v1/tts/voices') return { voices: [{ id: 'x', name: 'x' }] }
      throw new Error(`云端错误 503: ${JSON.stringify({ error: '服务端未配置语音服务（TTS_VENDOR）' })}`)
    },
  })
  const c = createSpeechClient(ctx)
  assert.deepEqual(await c.voices(), [{ id: 'x', name: 'x' }])
  await assert.rejects(c.synthesize('你好', { voice: 'x', speed: 1 }), (e) => isNotConfigured(e) && /TTS_VENDOR/.test(e.message))
})

await ok('own 模式缺 Key → SpeechNotConfiguredError（不发请求）', async () => {
  const f = fakeFetch(() => jsonRes({}))
  await assert.rejects(createSpeechClient(makeCtx({ mode: 'own', vendor: 'volc', volc: { appId: '', accessToken: '' } }), { fetch: f.fn }).transcribe(Buffer.from('a'), 'mp3'), isNotConfigured)
  await assert.rejects(createSpeechClient(makeCtx({ mode: 'own', vendor: 'openai' }), { fetch: f.fn }).voices(), isNotConfigured)
  assert.equal(f.calls.length, 0)
})

const VOLC = { mode: 'own', vendor: 'volc', volc: { appId: 'app-1', accessToken: 'tok-1', apiBase: 'https://volc.test/' } }

await ok('own 火山 ASR：请求头 / 请求体 / utterances 毫秒 → 秒', async () => {
  const f = fakeFetch(() => jsonRes({ audio_info: { duration: 2499 }, result: { utterances: [{ start_time: 450, end_time: 1530, text: ' 关闭透传。' }, { start_time: 1600, end_time: 1700, text: '' }] } }, 200, { 'x-api-status-code': '20000000' }))
  const c = createSpeechClient(makeCtx(VOLC), { fetch: f.fn })
  const r = await c.transcribe(Buffer.alloc(4000), 'mp3', { language: 'zh-CN' })
  assert.deepEqual(r, { segments: [{ start: 0.45, end: 1.53, text: '关闭透传。' }], duration: 2.499 })
  const { url, init, body } = f.calls[0]
  assert.equal(url, 'https://volc.test/api/v3/auc/bigmodel/recognize/flash')
  assert.equal(init.headers['X-Api-App-Key'], 'app-1')
  assert.equal(init.headers['X-Api-Access-Key'], 'tok-1')
  assert.equal(init.headers['X-Api-Resource-Id'], 'volc.bigasr.auc_turbo')
  assert.ok(init.headers['X-Api-Request-Id'])
  assert.deepEqual(body.user, { uid: 'app-1' })
  assert.equal(body.audio.format, 'mp3')
  assert.equal(body.audio.language, 'zh-CN')
  assert.equal(body.request.model_name, 'bigmodel')
})

await ok('own 火山 ASR：静音返回空字幕，错误码抛错，鉴权失败转未配置', async () => {
  let reply = () => new Response('', { headers: { 'x-api-status-code': '20000003' } })
  const c = createSpeechClient(makeCtx(VOLC), { fetch: async () => reply() })
  assert.deepEqual(await c.transcribe(Buffer.alloc(8000), 'mp3'), { segments: [], duration: 2 })
  reply = () => new Response('', { status: 400, headers: { 'x-api-status-code': '20000018', 'x-api-message': 'invalid format' } })
  await assert.rejects(c.transcribe(Buffer.alloc(10), 'mp3'), /20000018.*invalid format/)
  reply = () => new Response('', { status: 401, headers: { 'x-api-status-code': '45000010' } })
  await assert.rejects(c.transcribe(Buffer.alloc(10), 'mp3'), isNotConfigured)
})

await ok('own 火山 TTS：按句切分逐句合成，拼接 MP3，句子时间累计', async () => {
  const f = fakeFetch((_url, body) => {
    const n = [...body.request.text].length
    return jsonRes({ code: 3000, message: 'Success', data: silentMp3(n).toString('base64'), addition: { duration: String(n * 36) } })
  })
  const c = createSpeechClient(makeCtx(VOLC), { fetch: f.fn })
  const r = await c.synthesize('大家好，欢迎来到直播间！今天给大家带来三款新品。\n第一款', { voice: 'zh_female_cancan_mars_bigtts', speed: 1.2 })
  assert.equal(r.format, 'mp3')
  assert.ok(Buffer.isBuffer(r.audio))
  assert.deepEqual(r.sentences, [
    { text: '大家好，欢迎来到直播间！', start: 0, end: 0.432 },
    { text: '今天给大家带来三款新品。', start: 0.432, end: 0.864 },
    { text: '第一款', start: 0.864, end: 0.972 },
  ])
  assert.equal(r.duration, 0.972)
  assert.equal(r.audio.length, 27 * 144)
  assert.equal(f.calls.length, 3)
  const { url, init, body } = f.calls[0]
  assert.equal(url, 'https://volc.test/api/v1/tts')
  assert.equal(init.headers.authorization, 'Bearer;tok-1')
  assert.deepEqual(body.app, { appid: 'app-1', token: 'tok-1', cluster: 'volcano_tts' })
  assert.deepEqual(body.audio, { voice_type: 'zh_female_cancan_mars_bigtts', encoding: 'mp3', speed_ratio: 1.2 })
  assert.equal(body.request.operation, 'query')
  assert.equal(body.request.text, '大家好，欢迎来到直播间！')
  // 句子顺序与并发无关
  assert.deepEqual(f.calls.map((x) => x.body.request.text).sort(), ['今天给大家带来三款新品。', '大家好，欢迎来到直播间！', '第一款'].sort())
})

await ok('own 火山 TTS：code 非 3000 抛错；参数校验', async () => {
  const c = createSpeechClient(makeCtx(VOLC), { fetch: async () => jsonRes({ code: 3050, message: 'voice not found' }) })
  await assert.rejects(c.synthesize('你好', { voice: 'x', speed: 1 }), /3050/)
  await assert.rejects(c.synthesize('字'.repeat(5001), { voice: 'x', speed: 1 }), /过长/)
  await assert.rejects(c.synthesize('你好', { voice: 'x', speed: 5 }), /语速/)
  await assert.rejects(c.synthesize('   ', { voice: 'x', speed: 1 }), /为空/)
  assert.ok((await c.voices()).some((v) => v.id === 'zh_female_cancan_mars_bigtts'))
})

// ---------- 新版控制台（豆包语音 2.0）：API Key 接入 ----------
const VOLC_KEY = { mode: 'own', vendor: 'volc', volc: { appId: '', accessToken: '', apiKey: 'key-1' } }

/** V3 合成返回 text/event-stream：data 行是 base64 音频分片，最后一条 code=20000000 */
const sseRes = (frames) => {
  const b64 = silentMp3(frames).toString('base64')
  const cut = Math.ceil(b64.length / 2)
  const body = [
    'event: 352',
    `data: ${JSON.stringify({ code: 0, data: b64.slice(0, cut) })}`,
    `data: ${JSON.stringify({ code: 0, data: b64.slice(cut) })}`,
    `data: ${JSON.stringify({ code: 20000000, message: 'OK' })}`,
    '',
  ].join('\n')
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
}

await ok('own 火山 API Key：识别走 V3 flash + X-Api-Key + seedasr 资源 ID', async () => {
  const f = fakeFetch(() =>
    jsonRes({ audio_info: { duration: 2000 }, result: { utterances: [{ start_time: 0, end_time: 900, text: '你好' }] } }, 200, { 'x-api-status-code': '20000000' }),
  )
  const c = createSpeechClient(makeCtx(VOLC_KEY), { fetch: f.fn })
  assert.deepEqual(await c.transcribe(Buffer.alloc(3200), 'mp3'), { segments: [{ start: 0, end: 0.9, text: '你好' }], duration: 2 })
  const { url, init, body } = f.calls[0]
  assert.equal(url, 'https://openspeech.bytedance.com/api/v3/auc/bigmodel/recognize/flash')
  assert.equal(init.headers['X-Api-Key'], 'key-1')
  assert.equal(init.headers['X-Api-Resource-Id'], 'volc.seedasr.sauc.duration')
  assert.ok(!('X-Api-App-Key' in init.headers), '新版不应再带旧版 App Key 头')
  assert.equal(body.request.model_name, 'bigmodel')
})

await ok('own 火山 API Key：合成解析 SSE 分片、语速映射成 speech_rate', async () => {
  const f = fakeFetch((url) => {
    assert.equal(url.pathname, '/api/v3/tts/unidirectional/sse')
    return sseRes(10)
  })
  const c = createSpeechClient(makeCtx(VOLC_KEY), { fetch: f.fn })
  const r = await c.synthesize('你好。', { voice: 'zh_female_vv_uranus_bigtts', speed: 1.5 })
  assert.equal(r.format, 'mp3')
  assert.equal(r.audio.length, 10 * 144)
  assert.ok(r.duration > 0)
  const { init, body } = f.calls[0]
  assert.equal(init.headers['X-Api-Key'], 'key-1')
  assert.equal(init.headers['X-Api-Resource-Id'], 'seed-tts-2.0')
  assert.equal(body.req_params.speaker, 'zh_female_vv_uranus_bigtts')
  assert.equal(body.req_params.audio_params.speech_rate, 50)
  assert.ok((await c.voices()).some((v) => v.id === 'zh_female_vv_uranus_bigtts'))
  // 未指定音色时要回退到 2.0 音色，留空会让服务端挑 1.0 音色并报 resource ID mismatch
  await c.synthesize('你好。', { voice: '', speed: 1 })
  assert.equal(f.calls[1].body.req_params.speaker, 'zh_female_vv_uranus_bigtts')
})

await ok('own 火山 API Key：SSE 内错误码要抛出（此时 HTTP 仍是 200）', async () => {
  const f = fakeFetch(() =>
    new Response(`data: ${JSON.stringify({ code: 45000030, message: 'requested resource not granted' })}\n`, {
      status: 200,
      headers: { 'content-type': 'text/event-stream' },
    }),
  )
  const c = createSpeechClient(makeCtx(VOLC_KEY), { fetch: f.fn })
  await assert.rejects(c.synthesize('你好。', { voice: 'v', speed: 1 }), /45000030.*not granted/)
})

await ok('own 火山 API Key：401 转成未配置错误', async () => {
  const c = createSpeechClient(makeCtx(VOLC_KEY), { fetch: async () => new Response('', { status: 401 }) })
  await assert.rejects(c.transcribe(Buffer.alloc(10), 'mp3'), isNotConfigured)
})

await ok('own 火山 API Key：英文音色 + 纯中文在本地拦下，不发请求', async () => {
  const f = fakeFetch(() => sseRes(5))
  const c = createSpeechClient(makeCtx(VOLC_KEY), { fetch: f.fn })
  await assert.rejects(c.synthesize('看电影不贵，还不打折。', { voice: 'en_male_tim_uranus_bigtts', speed: 1 }), /英文音色/)
  assert.equal(f.calls.length, 0)
  // 中文音色不受影响
  assert.ok((await c.synthesize('看电影不贵，还不打折。', { voice: 'zh_female_vv_uranus_bigtts', speed: 1 })).audio.length > 0)
  assert.equal(f.calls.length, 1)
})

const OA = { mode: 'own', vendor: 'openai', openai: { baseUrl: 'https://oa.test/v1/', apiKey: 'sk-oa', ttsModel: 'tts-1-hd' } }

await ok('own OpenAI 兼容：verbose_json 映射、/audio/speech MP3 时长、音色列表', async () => {
  const f = fakeFetch((url, body) => {
    if (url.pathname === '/v1/audio/transcriptions') return jsonRes({ text: 'hi there', duration: 3, segments: [{ start: 0, end: 1.5, text: ' hi' }, { start: 1.5, end: 3, text: ' there' }] })
    if (url.pathname === '/v1/audio/speech') return new Response(new Uint8Array(silentMp3([...body.input].length)), { headers: { 'content-type': 'audio/mpeg' } })
    return jsonRes({}, 404)
  })
  const c = createSpeechClient(makeCtx(OA), { fetch: f.fn })
  assert.deepEqual(await c.transcribe(Buffer.alloc(100), 'wav', { language: 'en-US' }), { segments: [{ start: 0, end: 1.5, text: 'hi' }, { start: 1.5, end: 3, text: 'there' }], duration: 3 })
  const form = f.calls[0].init.body
  assert.equal(f.calls[0].init.headers.authorization, 'Bearer sk-oa')
  assert.equal(form.get('model'), 'whisper-1')
  assert.equal(form.get('response_format'), 'verbose_json')
  assert.equal(form.get('language'), 'en')
  assert.equal(form.get('file').name, 'audio.wav')

  const t = await c.synthesize('Hello there. 你好！', { voice: 'nova', speed: 1 })
  assert.deepEqual(t.sentences, [{ text: 'Hello there.', start: 0, end: 0.432 }, { text: '你好！', start: 0.432, end: 0.54 }])
  const sp = f.calls.find((x) => x.url.endsWith('/audio/speech') && x.body.input === 'Hello there.')
  assert.deepEqual(sp.body, { model: 'tts-1-hd', input: 'Hello there.', voice: 'nova', speed: 1, response_format: 'mp3' })
  assert.deepEqual((await c.voices()).map((v) => v.id), ['alloy', 'echo', 'fable', 'onyx', 'nova', 'shimmer'])
})

await ok('设置实时生效：切换 mode 无需重建客户端', async () => {
  const ctx = makeCtx({ mode: 'own', vendor: 'openai', openai: { baseUrl: 'https://oa.test/v1', apiKey: 'k' } }, { cloudFetch: async () => jsonRes({ voices: [{ id: 'cloud', name: '云端' }] }) })
  const c = createSpeechClient(ctx)
  assert.equal((await c.voices())[0].id, 'alloy')
  ctx.settings['editor.speech'] = { mode: 'cloud' }
  assert.equal((await c.voices())[0].id, 'cloud')
})

await ok('按句切分 / MP3 时长与 server 一致', async () => {
  assert.deepEqual(splitSentences('你好！！世界？ OK. 结尾'), ['你好！！', '世界？', 'OK.', '结尾'])
  assert.deepEqual(splitSentences('价格 3.5 元。'), ['价格 3.5 元。'])
  assert.deepEqual(splitSentences('。。。'), [])
  assert.ok(splitSentences('丙'.repeat(400)).every((s) => [...s].length <= 150))
  assert.ok(Math.abs(mp3Duration(silentMp3(100)) - 3.6) < 1e-9)
})

await ok('词级（words: true）：火山 / API Key / OpenAI / 云端四条路径解析词；不传 words 时输出不变', async () => {
  const volcBody = { audio_info: { duration: 2000 }, result: { utterances: [{ start_time: 100, end_time: 900, text: '你好！', words: [{ text: '你', start_time: 100, end_time: 400 }, { text: '好', start_time: 400, end_time: 900, confidence: 0.8 }] }, { start_time: 1000, end_time: 1800, text: '再见' }] } }
  const expected = { segments: [{ start: 0.1, end: 0.9, text: '你好！', words: [{ text: '你', start: 0.1, end: 0.4 }, { text: '好', start: 0.4, end: 0.9, confidence: 0.8 }] }, { start: 1, end: 1.8, text: '再见' }], duration: 2, wordLevel: 'exact' }
  for (const settings of [VOLC, VOLC_KEY]) {
    const f = fakeFetch(() => jsonRes(volcBody, 200, { 'x-api-status-code': '20000000' }))
    const c = createSpeechClient(makeCtx(settings), { fetch: f.fn })
    assert.deepEqual(await c.transcribe(Buffer.alloc(3200), 'mp3', { words: true }), expected)
    assert.equal(f.calls[0].body.request.show_utterances, true)
    assert.equal(f.calls[0].body.request.enable_ddc, false)
    // 剪辑字幕路径：不带 words，段里不出现 words、也没有 wordLevel
    assert.deepEqual(await c.transcribe(Buffer.alloc(3200), 'mp3'), { segments: [{ start: 0.1, end: 0.9, text: '你好！' }, { start: 1, end: 1.8, text: '再见' }], duration: 2 })
    assert.equal(f.calls[1].body.request.enable_ddc, undefined)
  }
  const oa = fakeFetch(() => jsonRes({ text: 'hi there', duration: 3, segments: [{ start: 0, end: 1.5, text: ' hi' }, { start: 1.5, end: 3, text: ' there' }], words: [{ word: 'hi', start: 0.2, end: 0.8 }, { word: 'there', start: 1.6, end: 2.5 }] }))
  const c = createSpeechClient(makeCtx(OA), { fetch: oa.fn })
  const r = await c.transcribe(Buffer.alloc(100), 'wav', { words: true })
  assert.equal(r.wordLevel, 'exact')
  assert.deepEqual(r.segments.map((s) => s.words), [[{ text: 'hi', start: 0.2, end: 0.8 }], [{ text: 'there', start: 1.6, end: 2.5 }]])
  assert.deepEqual(oa.calls[0].init.body.getAll('timestamp_granularities[]'), ['segment', 'word'])
  // gpt-4o-*-transcribe 不支持时间粒度：不追加 word，wordLevel=none
  const oa4 = fakeFetch(() => jsonRes({ text: 'hi', duration: 1 }))
  const c4 = createSpeechClient(makeCtx({ ...OA, openai: { ...OA.openai, asrModel: 'gpt-4o-transcribe' } }), { fetch: oa4.fn })
  assert.equal((await c4.transcribe(Buffer.alloc(100), 'wav', { words: true })).wordLevel, 'none')
  assert.deepEqual(oa4.calls[0].init.body.getAll('timestamp_granularities[]'), ['segment'])
  // 云端：请求带 words，server 原样带回；旧 server 不认 words 时 wordLevel=none
  const cf = fakeFetch((url, body) => jsonRes(body.words ? { segments: expected.segments, duration: 2, wordLevel: 'exact' } : { segments: [{ start: 0, end: 1, text: '旧' }], duration: 1 }))
  const cc = createSpeechClient(makeCtx({ mode: 'cloud' }, { cloudFetch: (p, init) => cf.fn(`https://cloud.test${p}`, init) }))
  assert.deepEqual(await cc.transcribe(Buffer.from('a'), 'mp3', { words: true }), expected)
  assert.equal(cf.calls[0].body.words, true)
  const old = fakeFetch(() => jsonRes({ segments: [{ start: 0, end: 1, text: '旧' }], duration: 1 }))
  const co = createSpeechClient(makeCtx({ mode: 'cloud' }, { cloudFetch: (p, init) => old.fn(`https://cloud.test${p}`, init) }))
  assert.deepEqual(await co.transcribe(Buffer.from('a'), 'mp3', { words: true }), { segments: [{ start: 0, end: 1, text: '旧' }], duration: 1, wordLevel: 'none' })
})

await ok('火山 TTS 2.0 字级字幕：enable_subtitle、宽松解析 sentence、拼接后平移词时间', async () => {
  const f = fakeFetch((url, body) => {
    const lines = [
      { code: 0, data: silentMp3(2).toString('base64') },
      { code: 0, sentence: { text: body.req_params.text, words: [{ word: body.req_params.text[0], startTime: 0, endTime: 0.03, confidence: 0.9 }] } },
      { code: 20000000 },
    ]
    return new Response(lines.map((x) => `data: ${JSON.stringify(x)}`).join('\n'), { headers: { 'content-type': 'text/event-stream' } })
  })
  const c = createSpeechClient(makeCtx(VOLC_KEY), { fetch: f.fn })
  const r = await c.synthesize('你好。世界。', { voice: 'zh_female_vv_uranus_bigtts', speed: 1, words: true })
  assert.equal(f.calls.length, 2)
  assert.equal(f.calls[0].body.req_params.audio_params.enable_subtitle, true)
  assert.equal(r.wordLevel, 'exact')
  assert.deepEqual(r.words.map((w) => [w.text, w.start, w.end]), [['你', 0, 0.03], ['世', 0.072, 0.102]])
  assert.deepEqual(r.sentences.map((s) => s.words.length), [1, 1])
})

console.log(`\n语音客户端全部通过：${pass} 项`)
