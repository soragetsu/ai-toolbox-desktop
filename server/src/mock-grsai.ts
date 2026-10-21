/**
 * Mock grsai（https://grsai.ai 图片 / 视频生成接口），协议按官方文档实现（见 grsai.ts 顶部的文档链接）：
 *   POST /v1/api/generate   Authorization: Bearer <key>，replyType=async → { id, status: 'running' }；json → 等待完成后返回结果
 *   GET  /v1/api/result?id= → { id, status: running|succeeded|failed|violation, progress(0~100), results: [{ url }], error }
 *   GET  /file/<id>.png|.mp4 结果文件（png 为渐变图；mp4 只是占位字节，不能播放）
 * 触发异常：prompt 含 VIOLATION → 提交即返回 400 violation；含 FAIL → 生成结束时 400 failed。
 * dev-mocks.ts（pnpm --filter @toolbox/server mock）与测试共用。
 */
import { createServer, type IncomingMessage, type Server } from 'node:http'
import { deflateSync } from 'node:zlib'
import { randomUUID } from 'node:crypto'

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc32 = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
const chunk = (type: string, data: Buffer) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
  const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td))
  return Buffer.concat([len, td, crc])
}
/** 生成一张 violet→cyan 渐变 PNG */
export function gradientPng(w: number, h: number, hue: number) {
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

/** 占位 mp4：只有 ftyp 盒子，足够让下载 / 落盘 / 扩展名判断走通 */
const FAKE_MP4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.from([0, 0, 2, 0]), Buffer.from('isomiso2')])

export interface MockGrsaiJob { id: string; t0: number; body: any }

export function createMockGrsai(opts: { key?: string; durationMs?: number } = {}) {
  const duration = opts.durationMs ?? 3000
  const jobs = new Map<string, MockGrsaiJob>()
  /** 收到的所有请求（测试断言用） */
  const requests: { method: string; path: string; auth?: string; body?: any }[] = []
  const readJson = (req: IncomingMessage) =>
    new Promise<any>((resolve) => {
      let s = ''
      req.on('data', (c) => (s += c))
      req.on('end', () => { try { resolve(JSON.parse(s || '{}')) } catch { resolve(null) } })
    })

  const isVideo = (model: string) => /video|minimax|veo|sora|kling/i.test(model)
  const result = (j: MockGrsaiJob, origin: string) => {
    const elapsed = Date.now() - j.t0
    if (elapsed < duration) return { status: 200, json: { id: j.id, status: 'running', progress: Math.min(99, Math.round((elapsed / duration) * 100)), results: [] } }
    if (String(j.body.prompt).includes('FAIL')) return { status: 400, json: { id: j.id, status: 'failed', error: 'generate failed' } }
    return { status: 200, json: { id: j.id, status: 'succeeded', progress: 100, results: [{ url: `${origin}/file/${j.id}.${isVideo(j.body.model) ? 'mp4' : 'png'}` }] } }
  }

  const server: Server = createServer(async (req, res) => {
    const u = new URL(req.url ?? '/', 'http://x')
    const origin = `http://${req.headers.host}`
    const send = (code: number, body: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
    if (u.pathname.startsWith('/file/')) {
      const [id, ext] = u.pathname.slice(6).split('.')
      const j = jobs.get(id)
      if (!j) return send(404, { error: 'not found' })
      if (ext === 'mp4') { res.writeHead(200, { 'content-type': 'video/mp4' }); return res.end(FAKE_MP4) }
      const [rw, rh] = String(j.body.aspectRatio ?? '1:1').split(/[:x]/).map(Number)
      const k = rw && rh ? rw / rh : 1
      res.writeHead(200, { 'content-type': 'image/png' })
      return res.end(gradientPng(k >= 1 ? 128 : Math.round(128 * k), k >= 1 ? Math.round(128 / k) : 128, (jobs.size * 40) % 256))
    }
    const auth = req.headers.authorization
    const body = req.method === 'POST' ? await readJson(req) : undefined
    requests.push({ method: req.method ?? 'GET', path: u.pathname + u.search, auth, body })
    const key = auth?.replace(/^Bearer\s+/i, '')
    if (!key || (opts.key && key !== opts.key)) return send(401, { code: 401, msg: 'invalid api key' })

    if (u.pathname === '/v1/api/generate' && req.method === 'POST') {
      if (!body?.model || !body?.prompt) return send(400, { id: '', status: 'failed', error: 'model and prompt are required' })
      const id = `${Math.floor(Math.random() * 20)}-${randomUUID()}`
      if (String(body.prompt).includes('VIOLATION')) return send(400, { id, status: 'violation', error: 'content violation' })
      const j = { id, t0: Date.now(), body }
      jobs.set(id, j)
      if (body.replyType === 'async') return send(200, { id, status: 'running' })
      await new Promise((r) => setTimeout(r, duration))
      const r = result(j, origin)
      return send(r.status, r.json)
    }
    if (u.pathname === '/v1/api/result' && req.method === 'GET') {
      const j = jobs.get(u.searchParams.get('id') ?? '')
      if (!j) return send(400, { id: u.searchParams.get('id') ?? '', status: 'failed', error: 'task not found' })
      const r = result(j, origin)
      return send(r.status, r.json)
    }
    send(404, { error: 'not found' })
  })
  return { server, jobs, requests }
}
