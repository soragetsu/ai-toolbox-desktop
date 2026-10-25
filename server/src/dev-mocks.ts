/**
 * 开发用上游 mock：没有 DeepSeek Key / 没有显卡时也能跑通“AI 助手 → 工具调用 → 生图”全链路。
 *   - Mock DeepSeek（OpenAI 兼容，支持 stream）：:9701   → DEEPSEEK_BASE_URL=http://127.0.0.1:9701
 *     同端口还有 Search / Fetch（/v1/tools/search、/v1/tools/fetch），联网搜索走 DEEPSEEK_BASE_URL 推出的 …/v1/tools
 *   - Mock ComfyUI（/prompt /history /queue /view /system_stats）：:9702 → ComfyUI 地址填 http://127.0.0.1:9702
 *   - Mock grsai（/v1/api/generate /v1/api/result，生图 / 生视频默认通道）：:9703 → GRSAI_BASE_URL=http://127.0.0.1:9703 GRSAI_API_KEY=mock
 *   - Mock 火山语音（ASR 极速版 + TTS V1 HTTP）：:9704 → VOLC_API_BASE=http://127.0.0.1:9704 VOLC_APP_ID=mock VOLC_ACCESS_TOKEN=mock ASR_VENDOR=volc TTS_VENDOR=volc
 * 用法：pnpm --filter @toolbox/server mock
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomUUID } from 'node:crypto'
import { createMockGrsai, gradientPng } from './mock-grsai'

const LLM_PORT = Number(process.env.MOCK_LLM_PORT ?? 9701)
const COMFY_PORT = Number(process.env.MOCK_COMFY_PORT ?? 9702)
const GRSAI_PORT = Number(process.env.MOCK_GRSAI_PORT ?? 9703)

const readJson = (req: IncomingMessage) =>
  new Promise<any>((resolve) => {
    let s = ''
    req.on('data', (c) => (s += c))
    req.on('end', () => { try { resolve(JSON.parse(s || '{}')) } catch { resolve({}) } })
  })
const json = (res: ServerResponse, code: number, body: unknown) => {
  res.writeHead(code, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}

// ---------- Mock DeepSeek ----------
function plan(messages: any[]) {
  const last = messages[messages.length - 1]
  if (last?.role === 'tool') {
    const out = JSON.parse(last.content || '{}')
    return { content: out.error ? `生图失败：${out.error}` : `已为你生成 **${out.images?.length ?? 0} 张**图片 ✅\n\n- 种子：\`${out.seed}\`\n- 可以在「AI 生图 → 生成历史」里查看大图`, tool: null }
  }
  const text = String(last?.content ?? '')
  if (/图|海报|画/.test(text)) {
    const n = Number(text.match(/(\d+)\s*张/)?.[1] ?? 1)
    return { content: '好的，马上为你生成：', tool: { name: 'image__generate', arguments: JSON.stringify({ prompt: text, count: n, width: 896, height: 1152 }) } }
  }
  return { content: `你说的是：「${text}」。这是 **mock** 回复，用于本地联调流式输出。`, tool: null }
}

createServer(async (req, res) => {
  if (req.method === 'POST' && req.url?.startsWith('/v1/tools/')) return mockSearch(req, res)
  if (req.method !== 'POST' || !req.url?.startsWith('/chat/completions')) return json(res, 404, { error: 'not found' })
  const body = await readJson(req)
  const p = plan(body.messages ?? [])
  const id = 'mock-' + randomUUID()
  if (!body.stream) {
    return json(res, 200, { id, choices: [{ index: 0, message: { role: 'assistant', content: p.content, tool_calls: p.tool ? [{ id: 'call_1', type: 'function', function: p.tool }] : undefined } }], usage: { total_tokens: 1200 } })
  }
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  const send = (delta: object, finish: string | null = null) => res.write(`data: ${JSON.stringify({ id, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`)
  for (const ch of p.content.match(/.{1,2}/gsu) ?? []) {
    send({ content: ch })
    await new Promise((r) => setTimeout(r, 20))
  }
  if (p.tool) {
    // 模拟 OpenAI 的分片 tool_calls：先给 id+name，再分段给 arguments
    send({ tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: p.tool.name, arguments: '' } }] })
    const a = p.tool.arguments
    for (let i = 0; i < a.length; i += 8) send({ tool_calls: [{ index: 0, function: { arguments: a.slice(i, i + 8) } }] })
  }
  send({}, p.tool ? 'tool_calls' : 'stop')
  if (body.stream_options?.include_usage) {
    // OpenAI / DeepSeek 兼容：最后一帧 choices 为空，只带 usage
    const prompt = JSON.stringify(body.messages ?? []).length >> 2
    const completion = (p.content.length + (p.tool?.arguments.length ?? 0)) >> 1
    res.write(`data: ${JSON.stringify({ id, choices: [], usage: { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion } })}\n\n`)
  }
  res.end('data: [DONE]\n\n')
}).listen(LLM_PORT, () => console.log(`Mock DeepSeek  http://127.0.0.1:${LLM_PORT}`))

// ---------- Mock ComfyUI ----------
const jobs = new Map<string, { t0: number; count: number; w: number; h: number }>()
const DURATION = Number(process.env.MOCK_COMFY_MS ?? 3000)
createServer(async (req, res) => {
  const u = new URL(req.url ?? '/', 'http://x')
  if (u.pathname === '/system_stats') return json(res, 200, { system: { comfyui_version: 'mock' }, devices: [{ name: 'cuda:0 Mock GPU RTX 4090', vram_total: 24 * 1024 ** 3 }] })
  if (u.pathname === '/prompt' && req.method === 'POST') {
    const body = await readJson(req)
    const latent: any = Object.values(body.prompt ?? {}).find((n: any) => n?.class_type === 'EmptyLatentImage')
    const id = randomUUID()
    jobs.set(id, { t0: Date.now(), count: latent?.inputs?.batch_size ?? 1, w: Math.round((latent?.inputs?.width ?? 512) / 8), h: Math.round((latent?.inputs?.height ?? 512) / 8) })
    return json(res, 200, { prompt_id: id })
  }
  if (u.pathname === '/queue') return json(res, 200, { queue_running: [...jobs].filter(([, j]) => Date.now() - j.t0 < DURATION).map(([id]) => [0, id]), queue_pending: [] })
  if (u.pathname.startsWith('/history/')) {
    const id = u.pathname.split('/')[2]
    const j = jobs.get(id)
    if (!j || Date.now() - j.t0 < DURATION) return json(res, 200, {})
    const images = Array.from({ length: j.count }, (_, i) => ({ filename: `mock_${id.slice(0, 8)}_${i}.png?${j.w}x${j.h}x${i}`, subfolder: '', type: 'output' }))
    return json(res, 200, { [id]: { status: { status_str: 'success' }, outputs: { '9': { images: images.map((x) => ({ ...x, filename: x.filename.split('?')[0], subfolder: x.filename.split('?')[1] })) } } } })
  }
  if (u.pathname === '/view') {
    const [w, h, i] = (u.searchParams.get('subfolder') ?? '128x128x0').split('x').map(Number)
    res.writeHead(200, { 'content-type': 'image/png' })
    return res.end(gradientPng(w || 128, h || 128, (i || 0) * 40))
  }
  json(res, 404, { error: 'not found' })
}).listen(COMFY_PORT, () => console.log(`Mock ComfyUI   http://127.0.0.1:${COMFY_PORT}`))

// ---------- Mock grsai ----------
createMockGrsai({ durationMs: Number(process.env.MOCK_GRSAI_MS ?? 3000) }).server
  .listen(GRSAI_PORT, () => console.log(`Mock grsai     http://127.0.0.1:${GRSAI_PORT}`))
// ---------- Mock 火山语音 ----------
const SPEECH_PORT = Number(process.env.MOCK_SPEECH_PORT ?? 9704)
createServer(async (req, res) => {
  const u = new URL(req.url ?? '/', 'http://x')
  if (req.method === 'POST' && u.pathname === '/api/v3/auc/bigmodel/recognize/flash') {
    if (!req.headers['x-api-app-key'] || !req.headers['x-api-access-key']) {
      res.writeHead(401, { 'x-api-status-code': '45000010', 'x-api-message': 'invalid auth' })
      return res.end('{}')
    }
    const body = await readJson(req)
    const bytes = Buffer.from(String(body.audio?.data ?? ''), 'base64').length
    const ms = Math.max(1000, Math.round((bytes * 8) / 32)) // 按 32kbps 估算时长
    const lines = ['这是一段模拟识别结果', '用于本地联调字幕', '时间轴按音频时长均分']
    const step = ms / lines.length
    const utterances = lines.map((text, i) => ({ text, start_time: Math.round(i * step), end_time: Math.round((i + 1) * step - 100) }))
    res.writeHead(200, { 'content-type': 'application/json', 'x-api-status-code': '20000000', 'x-api-message': 'OK' })
    return res.end(JSON.stringify({ audio_info: { duration: ms }, result: { additions: { duration: String(ms) }, text: lines.join('，'), utterances } }))
  }
  if (req.method === 'POST' && u.pathname === '/api/v1/tts') {
    if (!String(req.headers.authorization ?? '').startsWith('Bearer;')) return json(res, 401, { code: 3001, message: 'invalid auth' })
    const body = await readJson(req)
    const text = String(body.request?.text ?? '')
    if (!text) return json(res, 200, { code: 3011, message: 'empty text' })
    const speed = Number(body.audio?.speed_ratio) || 1
    const seconds = Math.max(0.3, [...text].length * 0.22 / speed) // 约 4.5 字/秒
    const mp3 = silentMp3(seconds)
    return json(res, 200, { reqid: body.request?.reqid, code: 3000, message: 'Success', sequence: -1, data: mp3.toString('base64'), addition: { duration: String(Math.round(mp3Seconds(mp3) * 1000)) } })
  }
  json(res, 404, { error: 'not found' })
}).listen(SPEECH_PORT, () => console.log(`Mock 火山语音   http://127.0.0.1:${SPEECH_PORT}`))

/** 静音 MP3：MPEG-2 Layer III 16kHz 单声道 32kbps，每帧 144 字节 / 36ms */
function silentMp3(seconds: number) {
  const frames = Math.max(1, Math.round(seconds / 0.036))
  const frame = Buffer.alloc(144)
  frame.set([0xff, 0xf3, 0x48, 0xc0])
  return Buffer.concat(Array.from({ length: frames }, () => frame))
}
const mp3Seconds = (b: Buffer) => (b.length / 144) * 0.036

// ---------- Mock DeepSeek Search / Fetch ----------
/** 字段对齐 DeepSeek Search / Fetch API：search → { results: [{ title, url, snippet, summary, date, site_name }] }；fetch → { title, content } */
async function mockSearch(req: IncomingMessage, res: ServerResponse) {
  if (!String(req.headers.authorization ?? '').startsWith('Bearer ')) return json(res, 401, { error: { message: 'Invalid token.' } })
  const body = await readJson(req)
  if (req.url?.startsWith('/v1/tools/search')) {
    const q = String(body.query ?? '').trim()
    if (!q) return json(res, 400, { error: { message: "'query' must not be empty" } })
    const n = Math.min(50, Math.max(1, Number(body.count) || 10))
    const results = Array.from({ length: Math.min(n, 5) }, (_, i) => ({
      title: `${q} · 高赞视频拆解 ${i + 1}`,
      url: `https://mock.search/${encodeURIComponent(q)}/${i + 1}`,
      snippet: `第 ${i + 1} 条：开场 3 秒用反问抓人，中段对比演示，结尾限时引导（mock 数据）`,
      summary: 'mock 长摘要',
      date: new Date(Date.now() - i * 86400_000).toISOString(),
      site_name: 'mock 站点',
      rerank_score: 2.5 - i * 0.3,
      authority: 3,
    }))
    return json(res, 200, { results })
  }
  const url = String(body.url ?? '')
  if (!/^https?:\/\//.test(url)) return json(res, 400, { error: { message: 'invalid url' } })
  return json(res, 200, { title: `mock 页面：${url}`, content: `# mock 页面\n\n来源：${url}\n\n这是一段模拟的网页正文，用于本地联调 web.fetch。` })
}
