import Fastify from 'fastify'

/**
 * 云端服务（必须）：
 * 1. 账号 / 卡密 / 积分 —— 授权与计费只能在服务端控制
 * 2. API Key 中转 —— exe 中不存放任何密钥
 * 3. 抖音开放平台 Webhook 接收 —— 需要公网地址
 * 4. 版本更新信息
 */
const app = Fastify({ logger: true })
const DEEPSEEK = process.env.DEEPSEEK_BASE_URL ?? 'https://api.deepseek.com'

// --- 简易内存积分（MVP；上线换数据库） ---
const credits = new Map<string, number>([['demo-token', 1000]])
const douyinEvents: any[] = []

app.addHook('preHandler', async (req, reply) => {
  if (req.url.startsWith('/webhook') || req.url === '/health') return
  const token = (req.headers.authorization ?? '').replace('Bearer ', '')
  if (!credits.has(token)) return reply.code(401).send({ error: '未登录或授权已过期' })
  ;(req as any).token = token
})

const charge = (token: string, n: number) => {
  const left = (credits.get(token) ?? 0) - n
  if (left < 0) throw Object.assign(new Error('积分不足'), { statusCode: 402 })
  credits.set(token, left)
}

app.get('/health', async () => ({ ok: true }))
app.get('/v1/me', async (req) => ({ credits: credits.get((req as any).token) }))

app.post('/v1/llm/chat', async (req, reply) => {
  if (!process.env.DEEPSEEK_API_KEY) return reply.code(503).send({ error: '服务端未配置 DEEPSEEK_API_KEY' })
  charge((req as any).token, 1)
  const body = (req.body ?? {}) as Record<string, any>
  const ac = new AbortController()
  // 客户端断开时中止上游请求，避免白白消耗 token
  reply.raw.on('close', () => ac.abort())
  const r = await fetch(`${DEEPSEEK}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}` },
    body: JSON.stringify(body),
    signal: ac.signal,
  })
  if (!r.ok) return reply.code(r.status).send({ error: `DeepSeek ${r.status}: ${await r.text()}` })
  if (body.stream && r.body) {
    // SSE 透传：原样转发上游 data: 帧
    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    })
    reply.hijack()
    try {
      for await (const chunk of r.body as any as AsyncIterable<Uint8Array>) reply.raw.write(chunk)
    } catch (e) {
      if (!ac.signal.aborted) reply.raw.write(`data: ${JSON.stringify({ error: { message: String(e) } })}\n\n`)
    }
    reply.raw.end()
    return reply
  }
  return r.json()
})

// --- 云端 ComfyUI 中转：桌面端“云端生图”模式把 ComfyUI 请求发到这里，鉴权扣费后转发到集群 ---
const COMFY = process.env.COMFY_CLOUD_URL ?? 'http://127.0.0.1:8188'
app.all('/v1/comfy/*', async (req, reply) => {
  const sub = req.url.replace(/^\/v1\/comfy/, '')
  if (!/^\/(prompt|history|view|queue|system_stats)\b/.test(sub)) return reply.code(404).send({ error: '不支持的 ComfyUI 接口' })
  if (req.method === 'POST' && sub.startsWith('/prompt')) {
    // 按批量张数计费：每张 2 积分
    const latent = Object.values(((req.body as any)?.prompt ?? {}) as Record<string, any>).find((n) => n?.class_type === 'EmptyLatentImage')
    charge((req as any).token, 2 * Number(latent?.inputs?.batch_size ?? 1))
  }
  let r: Response
  try {
    r = await fetch(`${COMFY}${sub}`, {
      method: req.method,
      headers: req.method === 'POST' ? { 'content-type': 'application/json' } : undefined,
      body: req.method === 'POST' ? JSON.stringify(req.body ?? {}) : undefined,
    })
  } catch (e) {
    return reply.code(502).send({ error: `云端 ComfyUI 不可用：${String(e)}` })
  }
  reply.code(r.status).header('content-type', r.headers.get('content-type') ?? 'application/octet-stream')
  return reply.send(Buffer.from(await r.arrayBuffer()))
})

// 抖音开放平台事件回调（评论、私信等），需在开放平台控制台配置此地址
app.post('/webhook/douyin', async (req) => {
  const b: any = req.body
  // TODO: 校验签名；按 event 类型解析
  douyinEvents.push({ id: b.log_id ?? String(Date.now()), kind: String(b.event).includes('comment') ? 'comment' : 'message',
    user: b.content?.from_user?.nickname ?? '', open_id: b.from_user_id, text: b.content?.text ?? '', item_id: b.content?.item_id, time: Date.now() })
  return { ok: true }
})
app.post('/v1/douyin/events', async (req) => {
  const since = (req.body as any)?.since ?? 0
  return { events: douyinEvents.filter((e) => e.time > since) }
})
app.post('/v1/douyin/comment-reply', async () => ({ todo: '调用开放平台 评论回复 接口' }))
app.post('/v1/douyin/message-send', async () => ({ todo: '调用开放平台 私信发送 接口' }))

app.listen({ port: Number(process.env.PORT ?? 8787), host: '0.0.0.0' })
