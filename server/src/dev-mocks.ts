/**
 * 开发用上游 mock：没有 DeepSeek Key / 没有显卡时也能跑通“AI 助手 → 工具调用 → 生图”全链路。
 *   - Mock DeepSeek（OpenAI 兼容，支持 stream）：:9701   → DEEPSEEK_BASE_URL=http://127.0.0.1:9701
 *   - Mock ComfyUI（/prompt /history /queue /view /system_stats）：:9702 → ComfyUI 地址填 http://127.0.0.1:9702
 * 用法：pnpm --filter @toolbox/server mock
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { deflateSync } from 'node:zlib'
import { randomUUID } from 'node:crypto'

const LLM_PORT = Number(process.env.MOCK_LLM_PORT ?? 9701)
const COMFY_PORT = Number(process.env.MOCK_COMFY_PORT ?? 9702)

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
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc32 = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
const chunk = (type: string, data: Buffer) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
  const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td))
  return Buffer.concat([len, td, crc])
}
/** 生成一张 violet→cyan 渐变 PNG */
function gradientPng(w: number, h: number, hue: number) {
  const raw = Buffer.alloc((w * 3 + 1) * h)
  for (let y = 0; y < h; y++) {
    raw[y * (w * 3 + 1)] = 0
    for (let x = 0; x < w; x++) {
      const t = (x + y) / (w + h)
      const o = y * (w * 3 + 1) + 1 + x * 3
      raw[o] = Math.round(139 * (1 - t) + 34 * t + hue) % 256
      raw[o + 1] = Math.round(92 * (1 - t) + 211 * t)
      raw[o + 2] = Math.round(246 * (1 - t) + 238 * t)
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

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
