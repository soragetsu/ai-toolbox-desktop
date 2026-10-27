import type { FastifyInstance } from 'fastify'
import type { LedgerRow } from './billing'
import type { Config } from './config'
import type { AppContext } from './context'
import { createGrsai, grsaiPrice, grsaiVideoBody, mapState, type GrsaiClient } from './grsai'
import { httpError } from './http'

/**
 * 云端商用视频 API 中转（AI 生视频默认通道）。
 * 桌面端 → POST /v1/video/submit → 本服务鉴权、扣积分 → 转发给配置的厂商；
 * 桌面端轮询 POST /v1/video/status 拿到进度与视频地址。
 *
 * 厂商通过环境变量配置（exe 内不放任何密钥）：
 *   GRSAI_API_KEY=...（VIDEO_VENDOR 留空时默认 grsai，见 grsai.ts；按条计费，价格见 PRICING_JSON 的 grsai.video）
 *   VIDEO_VENDOR=grsai|http   （都未配置则返回 501）
 *   VIDEO_VENDOR=http 时：VIDEO_API_BASE=https://...   VIDEO_API_KEY=...   VIDEO_CREDITS_PER_SECOND=10
 * （另有 /v1/video/generate：同步型商用接口，配置 VIDEO_API_URL，见 routes/proxy.ts）
 * 每个厂商实现一个 VideoVendor 适配器即可，接口与桌面端 plugins/image/src/video.ts 中的
 * CloudVideoSubmit / CloudVideoStatus 对齐。
 */
export interface VideoSubmit {
  prompt: string
  negative?: string
  /** 首帧（data URL / http 链接） */
  image?: string
  /** 其余参考图 */
  images?: string[]
  /** t2v / first / reference，见 grsai.ts 的 grsaiVideoBody；不传按旧客户端处理 */
  mode?: 't2v' | 'first' | 'reference'
  seconds: number
  ratio: string
  model?: string
  resolution?: string
  seed?: number
}
export interface VideoStatus { status: 'queued' | 'running' | 'succeeded' | 'failed'; progress?: number; videoUrl?: string; error?: string }

export interface VideoVendor {
  id: string
  /** 规整参数（时长 / 分辨率 / 默认模型）并计价 */
  prepare(req: VideoSubmit): { req: VideoSubmit; sku: string; amount: number; note: string }
  submit(req: VideoSubmit): Promise<string>
  status(vendorTaskId: string): Promise<VideoStatus>
}

/** grsai：POST /v1/api/generate（replyType=async）+ GET /v1/api/result，字段映射见 grsai.ts 的 grsaiVideoBody */
class GrsaiVendor implements VideoVendor {
  id = 'grsai'
  constructor(private client: GrsaiClient, private cfg: Config) {}
  prepare(req: VideoSubmit) {
    const { model, seconds, resolution } = grsaiVideoBody(req, this.cfg.grsaiImageFormat)
    const { sku, amount } = grsaiPrice(this.cfg.pricing, 'video', model, this.cfg.billingMode === 'free')
    return { req: { ...req, model, seconds, resolution }, sku, amount, note: `grsai 视频 ${model} ${resolution} ${seconds}s` }
  }
  async submit(req: VideoSubmit) {
    const t = await this.client.submit(grsaiVideoBody(req, this.cfg.grsaiImageFormat).body)
    const m = mapState(t)
    if (m.status === 'failed') throw httpError(t.status === 'violation' ? 422 : 502, `grsai 拒绝生成：${m.error}`)
    if (!t.id) throw httpError(502, 'grsai 未返回任务 ID')
    return t.id
  }
  async status(id: string): Promise<VideoStatus> {
    const m = mapState(await this.client.result(id))
    return { status: m.status, progress: m.progress, videoUrl: m.urls[0], error: m.error }
  }
}

/** 通用 HTTP 适配器骨架：接其它厂商时按文档补全请求体与字段映射 */
class HttpVendor implements VideoVendor {
  constructor(public id: string, private base: string, private key: string, private cfg: Config) {}
  private async call(path: string, body: unknown) {
    const r = await this.cfg.fetch(`${this.base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${this.key}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    })
    if (!r.ok) throw httpError(502, `视频厂商接口错误 ${r.status}: ${(await r.text()).slice(0, 300)}`)
    return r.json() as Promise<any>
  }
  prepare(req: VideoSubmit) {
    const seconds = Math.min(10, Math.max(1, Number(req.seconds) || 5))
    return { req: { ...req, seconds }, sku: 'video.generate', amount: Math.ceil(seconds * this.cfg.videoCreditsPerSecond), note: `云端视频 ${seconds}s` }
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
  const vendor = cfg.videoVendor || (cfg.grsaiApiKey ? 'grsai' : '')
  if (vendor === 'grsai') return cfg.grsaiApiKey ? new GrsaiVendor(createGrsai(cfg), cfg) : null
  if (!vendor) return null
  return new HttpVendor(vendor, cfg.videoApiBase, cfg.videoApiKey, cfg)
}

/** 注册在需登录的作用域内：req.user 已由 authHook 填充；提交时预扣积分，任务失败自动退还 */
export function videoRoutes(app: FastifyInstance, { cfg, billing }: AppContext) {
  const vendor = createVendor(cfg)
  /** 本地任务 ID → 厂商任务 ID + 用户归属 + 扣费记录（MVP 内存，重启丢失；上线换数据库） */
  const tasks = new Map<string, { vendorId: string; userId: number; charge: LedgerRow; settled: boolean; createdAt: number }>()

  // 首帧 / 参考图以 data URL 放在 JSON 里，放宽请求体上限
  app.post('/v1/video/submit', { bodyLimit: 40 * 1024 * 1024 }, async (req) => {
    if (!vendor) throw httpError(501, '云端视频通道未配置（server 需设置 GRSAI_API_KEY，或 VIDEO_VENDOR / VIDEO_API_BASE / VIDEO_API_KEY）')
    const b = req.body as VideoSubmit
    if (typeof b?.prompt !== 'string' || !b.prompt.trim()) throw httpError(400, '缺少 prompt')
    const p = vendor.prepare(b)
    const uid = req.user!.id
    const charge = billing.hold(uid, p.sku, p.amount, p.note)
    let vendorId: string
    try {
      vendorId = await vendor.submit(p.req)
    } catch (e) {
      billing.refund(uid, charge)
      throw e
    }
    const old = Date.now() - 24 * 3600_000
    for (const [k, t] of tasks) if (t.createdAt < old) tasks.delete(k)
    const taskId = `${vendor.id}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    tasks.set(taskId, { vendorId, userId: uid, charge, settled: false, createdAt: Date.now() })
    return { taskId, model: p.req.model, seconds: p.req.seconds, resolution: p.req.resolution }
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
