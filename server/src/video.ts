import type { FastifyInstance } from 'fastify'
import type { LedgerRow } from './billing'
import type { Config } from './config'
import type { AppContext } from './context'
import { httpError } from './http'

/**
 * 云端商用视频 API 中转（AI 生视频兜底通道）。
 * 桌面端 → POST /v1/video/submit → 本服务鉴权、扣积分 → 转发给配置的厂商；
 * 桌面端轮询 POST /v1/video/status 拿到进度与视频地址。
 *
 * 厂商通过环境变量配置（exe 内不放任何密钥）：
 *   VIDEO_VENDOR=kling|jimeng|minimax|runway|http   （未配置则返回 501）
 * （另有 /v1/video/generate：同步型商用接口，配置 VIDEO_API_URL，见 routes/proxy.ts）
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
  constructor(public id: string, private base: string, private key: string, private fetchFn: typeof fetch) {}
  private async call(path: string, body: unknown) {
    const r = await this.fetchFn(`${this.base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.key}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    })
    if (!r.ok) throw httpError(502, `视频厂商接口错误 ${r.status}: ${(await r.text()).slice(0, 300)}`)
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

function createVendor(cfg: Config): VideoVendor | null {
  if (!cfg.videoVendor) return null
  // 各厂商可在此替换为专用适配器：if (cfg.videoVendor === 'kling') return new KlingVendor(...)
  return new HttpVendor(cfg.videoVendor, cfg.videoApiBase, cfg.videoApiKey, cfg.fetch)
}

/** 注册在需登录的作用域内：req.user 已由 authHook 填充；按秒数预扣积分，任务失败自动退还 */
export function videoRoutes(app: FastifyInstance, { cfg, billing }: AppContext) {
  const vendor = createVendor(cfg)
  /** 本地任务 ID → 厂商任务 ID + 用户归属 + 扣费记录（MVP 内存，重启丢失；上线换数据库） */
  const tasks = new Map<string, { vendorId: string; userId: number; charge: LedgerRow; settled: boolean }>()

  app.post('/v1/video/submit', async (req) => {
    if (!vendor) throw httpError(501, '云端视频通道未配置（server 需设置 VIDEO_VENDOR / VIDEO_API_BASE / VIDEO_API_KEY）')
    const b = req.body as VideoSubmit
    if (!b?.prompt) throw httpError(400, '缺少 prompt')
    const seconds = Math.min(10, Math.max(1, Number(b.seconds) || 5))
    const uid = req.user!.id
    const charge = billing.hold(uid, 'video.generate', Math.ceil(seconds * cfg.videoCreditsPerSecond), `云端视频 ${seconds}s`)
    let vendorId: string
    try {
      vendorId = await vendor.submit({ ...b, seconds })
    } catch (e) {
      billing.refund(uid, charge)
      throw e
    }
    const taskId = `${vendor.id}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    tasks.set(taskId, { vendorId, userId: uid, charge, settled: false })
    return { taskId }
  })

  app.post('/v1/video/status', async (req) => {
    const t = tasks.get((req.body as any)?.taskId)
    if (!vendor || !t || t.userId !== req.user!.id) throw httpError(404, '任务不存在')
    const st = await vendor.status(t.vendorId)
    if (!t.settled && (st.status === 'failed' || st.status === 'succeeded')) {
      t.settled = true
      if (st.status === 'failed') billing.refund(t.userId, t.charge, -t.charge.delta, '视频生成失败自动退还')
    }
    return st
  })
}
