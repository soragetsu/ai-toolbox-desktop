import Fastify from 'fastify'
import { videoRoutes } from './video'

/**
 * 云端服务（必须）：
 * 1. 账号 / 卡密 / 积分 —— 授权与计费只能在服务端控制
 * 2. API Key 中转 —— exe 中不存放任何密钥
 * 3. 抖音开放平台 Webhook 接收 —— 需要公网地址
 * 4. 版本更新信息
 */
const app = Fastify({ logger: true })
const DEEPSEEK = 'https://api.deepseek.com'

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

app.post('/v1/llm/chat', async (req) => {
  charge((req as any).token, 1)
  const r = await fetch(`${DEEPSEEK}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.DEEPSEEK_API_KEY}` },
    body: JSON.stringify(req.body),
  })
  return r.json()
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

// 云端商用视频 API 兜底通道（厂商在环境变量配置）
app.register(videoRoutes, { charge })

app.listen({ port: Number(process.env.PORT ?? 8787), host: '0.0.0.0' })
