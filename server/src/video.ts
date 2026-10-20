import type { FastifyInstance } from 'fastify'

/**
 * 云端商用视频 API 中转（AI 生视频兜底通道）。
 * 桌面端 → POST /v1/video/submit → 本服务鉴权、扣积分 → 转发给配置的厂商；
 * 桌面端轮询 POST /v1/video/status 拿到进度与视频地址。
 *
 * 厂商通过环境变量配置（exe 内不放任何密钥）：
 *   VIDEO_VENDOR=kling|jimeng|minimax|runway|http   （未配置则返回 501）
 *   VIDEO_API_BASE=https://...   VIDEO_API_KEY=...   VIDEO_CREDITS_PER_SECOND=10
 * 每个厂商实现一个 VideoVendor 适配器即可，接口与桌面端 plugins/image/src/video.ts 中的
 * CloudVideoSubmit / CloudVideoStatus 对齐。
 */
export interface VideoSubmit { prompt: string; negative?: string; image?: string; seconds: number; ratio: '16:9' | '9:16' | '1:1'; model?: string }
export interface VideoStatus { status: 'queued' | 'running' | 'succeeded' | 'failed'; progress?: number; videoUrl?: string; error?: string }

export interface VideoVendor {
  id: string
  submit(req: VideoSubmit): Promise<string>
  status(vendorTaskId: string): Promise<VideoStatus>
}

/** 通用 HTTP 适配器骨架：按厂商文档补全请求体与字段映射 */
class HttpVendor implements VideoVendor {
  constructor(public id: string, private base: string, private key: string) {}
  private async call(path: string, body: unknown) {
    const r = await fetch(`${this.base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.key}` },
      body: JSON.stringify(body),
    })
    if (!r.ok) throw Object.assign(new Error(`视频厂商接口错误 ${r.status}: ${await r.text()}`), { statusCode: 502 })
    return r.json() as Promise<any>
  }
  async submit(req: VideoSubmit) {
    // TODO: 按厂商字段映射（如 text2video / image2video 分接口、aspect_ratio、duration 枚举）
    const j = await this.call('/video/submit', req)
    return String(j.task_id ?? j.id)
  }
  async status(id: string): Promise<VideoStatus> {
    // TODO: 按厂商返回结构映射状态
    const j = await this.call('/video/status', { task_id: id })
    return { status: j.status, progress: j.progress, videoUrl: j.video_url ?? j.url, error: j.error }
  }
}

function createVendor(): VideoVendor | null {
  const id = process.env.VIDEO_VENDOR
  if (!id) return null
  const base = process.env.VIDEO_API_BASE ?? ''
  const key = process.env.VIDEO_API_KEY ?? ''
  // 各厂商可在此替换为专用适配器：if (id === 'kling') return new KlingVendor(...)
  return new HttpVendor(id, base, key)
}

export async function videoRoutes(app: FastifyInstance, opts: { charge: (token: string, n: number) => void }) {
  const vendor = createVendor()
  const perSecond = Number(process.env.VIDEO_CREDITS_PER_SECOND ?? 10)
  /** 本地任务 ID → 厂商任务 ID（MVP 内存，上线换数据库并记录用户归属） */
  const tasks = new Map<string, { vendorId: string; token: string }>()

  app.post('/v1/video/submit', async (req, reply) => {
    if (!vendor) return reply.code(501).send({ error: '云端视频通道未配置（server 需设置 VIDEO_VENDOR / VIDEO_API_KEY）' })
    const b = req.body as VideoSubmit
    if (!b?.prompt) return reply.code(400).send({ error: '缺少 prompt' })
    const token = (req as any).token as string
    opts.charge(token, Math.ceil((b.seconds ?? 5) * perSecond))
    const vendorId = await vendor.submit({ ...b, seconds: Math.min(10, Math.max(1, b.seconds ?? 5)) })
    const taskId = `${vendor.id}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    tasks.set(taskId, { vendorId, token })
    return { taskId }
  })

  app.post('/v1/video/status', async (req, reply) => {
    const t = tasks.get((req.body as any)?.taskId)
    if (!vendor || !t || t.token !== (req as any).token) return reply.code(404).send({ error: '任务不存在' })
    // TODO: 失败时退还积分
    return vendor.status(t.vendorId)
  })
}
