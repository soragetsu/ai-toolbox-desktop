import type { FastifyInstance } from 'fastify'
import { priceOf, type LedgerRow, type Pricing } from './billing'
import type { Config } from './config'
import type { AppContext } from './context'
import { httpError } from './http'

/**
 * grsai（https://grsai.ai）图片 / 视频生成中转 —— AI 生图、AI 生视频的默认通道。
 *
 * 官方文档（Apifox）：
 *   - nano-banana 生图          https://qmy27nhsd9.apifox.cn/452392911e0
 *   - gpt-image-2 / 2.5 生图     https://qmy27nhsd9.apifox.cn/452409160e0
 *   - minimax-h3 生视频          https://qmy27nhsd9.apifox.cn/514679297e0
 *   - agnes-video 生视频         https://qmy27nhsd9.apifox.cn/523334530e0
 *   - 异步生成结果查询           https://qmy27nhsd9.apifox.cn/452409577e0
 *
 * 协议要点：
 *   - 节点：https://grsaiapi.com（全球）/ https://grsai.dakka.com.cn（国内），GRSAI_BASE_URL 可切换
 *   - 鉴权：Authorization: Bearer <GRSAI_API_KEY>（Key 只存在服务端环境变量）
 *   - 提交：POST /v1/api/generate，所有模型共用，replyType=async 时立即返回 { id, status: 'running' }
 *   - 查询：GET /v1/api/result?id=<任务ID> → { id, status, progress(0~100), results: [{ url }], error }
 *   - status：running | succeeded | failed | violation（违规）；失败时 HTTP 400 + { id, status, error }
 *   - 结果链接为临时地址（文档注明视频约 2 小时有效），桌面端拿到后立即下载到本地素材库
 */

export type GrsaiState = 'running' | 'succeeded' | 'failed' | 'violation'
export interface GrsaiTask { id: string; status: GrsaiState; progress?: number; results?: { url: string }[]; error?: string }
const STATES = new Set<unknown>(['running', 'succeeded', 'failed', 'violation'])

/** 桌面端看到的统一状态（与 plugins/image 的 CloudVideoStatus / GrsaiImageStatus 对齐），progress 为 0~1 */
export interface RelayStatus { status: 'queued' | 'running' | 'succeeded' | 'failed'; progress?: number; error?: string }

export class GrsaiClient {
  constructor(private base: string, private key: string, private fetchFn: typeof fetch) {}

  get configured() { return Boolean(this.key) }

  private async call(path: string, init: RequestInit): Promise<GrsaiTask> {
    let r: Response
    try {
      r = await this.fetchFn(`${this.base}${path}`, {
        ...init,
        headers: { ...(init.body ? { 'content-type': 'application/json' } : {}), authorization: `Bearer ${this.key}` },
        signal: AbortSignal.timeout(60_000),
      })
    } catch (e) {
      throw httpError(502, `grsai 接口不可用：${String((e as any)?.cause?.code ?? (e as any)?.message ?? e)}`)
    }
    const text = await r.text()
    let j: any
    try { j = JSON.parse(text) } catch { /* 非 JSON 走下面的报错 */ }
    // 文档里返回体没有 { code, data } 包装；万一网关加了一层，这里兼容一下
    if (j && !j.status && j.data && typeof j.data === 'object') j = j.data
    // 任务级结果（含 HTTP 400 的 failed / violation）都按任务返回，由调用方决定退款
    if (j && STATES.has(j.status) && (r.ok || j.status !== 'running')) {
      return { id: String(j.id ?? ''), status: j.status, progress: j.progress, results: Array.isArray(j.results) ? j.results : [], error: j.error ? String(j.error) : undefined }
    }
    throw httpError(502, `grsai 接口错误 ${r.status}: ${(j?.error ?? j?.message ?? j?.msg ?? text).toString().slice(0, 300)}`)
  }

  /** 异步提交（replyType=async），返回 grsai 任务（通常 status=running） */
  submit(body: Record<string, unknown>) {
    return this.call('/v1/api/generate', { method: 'POST', body: JSON.stringify({ ...body, replyType: 'async' }) })
  }

  result(id: string) {
    return this.call(`/v1/api/result?id=${encodeURIComponent(id)}`, { method: 'GET' })
  }
}

export const createGrsai = (cfg: Config) => new GrsaiClient(cfg.grsaiBaseUrl, cfg.grsaiApiKey, cfg.fetch)

/** grsai 状态 → 桌面端统一状态 */
export function mapState(t: GrsaiTask): RelayStatus & { urls: string[] } {
  const urls = (t.results ?? []).map((x) => x?.url).filter((u): u is string => typeof u === 'string' && !!u)
  const progress = Number.isFinite(Number(t.progress)) ? Math.min(1, Math.max(0, Number(t.progress) / 100)) : undefined
  if (t.status === 'succeeded') return urls.length ? { status: 'succeeded', progress: 1, urls } : { status: 'failed', error: 'grsai 未返回结果地址', urls }
  if (t.status === 'violation') return { status: 'failed', error: `内容违规${t.error ? `：${t.error}` : ''}`, urls }
  if (t.status === 'failed') return { status: 'failed', error: t.error || '生成失败', urls }
  return { status: 'running', progress, urls }
}

// ---------------- 计价 ----------------

/**
 * 计价：默认按 grsai.image（每张）/ grsai.video（每条）的 perCall，
 * 可在 PRICING_JSON 里按模型覆盖，如 {"grsai.image:nano-banana-pro":{"perCall":12},"grsai.video:minimax-h3":{"perCall":120}}
 */
export function grsaiPrice(pricing: Pricing, kind: 'image' | 'video', model: string, free = false) {
  const sku = `grsai.${kind}`
  return { sku, amount: free ? 0 : priceOf(pricing, pricing[`${sku}:${model}`] ? `${sku}:${model}` : sku) }
}

// ---------------- 字段映射（集中在这里，厂商改字段时只改这一处） ----------------

/** 参考图 / 首帧：桌面端传 data URL 或 http(s) 链接；文档只写了“支持 base64 与 url”，GRSAI_IMAGE_FORMAT=base64 时去掉 data: 前缀 */
export function toGrsaiImage(src: string, format: Config['grsaiImageFormat']) {
  if (format === 'base64') return src.replace(/^data:[^;,]+;base64,/, '')
  return src
}

const withNegative = (prompt: string, negative?: string) => (negative?.trim() ? `${prompt}\n\n负面提示词：${negative.trim()}` : prompt)

export interface GrsaiImageReq {
  prompt: string
  negative?: string
  model?: string
  /** 比例，如 1:1 / 3:4 / 16:9 / auto */
  ratio?: string
  /** 分辨率档位（nano-banana 的 imageSize；gpt-image vip 系列用于换算像素值） */
  size?: '1K' | '2K' | '4K'
  quality?: string
  /** 参考图（data URL / http 链接），有则为图生图 */
  images?: string[]
  count?: number
}

export const DEFAULT_IMAGE_MODEL = 'nano-banana-2'
export const DEFAULT_VIDEO_MODEL = 'agnes-video-2.5'

const BANANA_RATIOS = new Set(['auto', '1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '5:4', '4:5', '21:9'])
const BANANA2_EXTRA = new Set(['1:4', '4:1', '1:8', '8:1'])
/** gpt-image-2-vip / 2.5-flare / 2.5-sunburst 只接受像素值，按文档的比例参考表换算（1K / 2K / 4K） */
const GPT_VIP = new Set(['gpt-image-2-vip', 'gpt-image-2.5-flare', 'gpt-image-2.5-sunburst'])
const GPT_VIP_PIXELS: Record<string, [string, string, string]> = {
  '1:1': ['1024x1024', '2048x2048', '2880x2880'], '16:9': ['1280x720', '2048x1152', '3840x2160'], '9:16': ['720x1280', '1152x2048', '2160x3840'],
  '4:3': ['1152x864', '2304x1728', '3264x2448'], '3:4': ['864x1152', '1728x2304', '2448x3264'], '3:2': ['1536x1024', '2048x1360', '3504x2336'],
  '2:3': ['1024x1536', '1360x2048', '2336x3504'], '5:4': ['1120x896', '2240x1792', '3200x2560'], '4:5': ['896x1120', '1792x2240', '2560x3200'],
  '21:9': ['1456x624', '2912x1248', '3840x1648'], '9:21': ['624x1456', '1248x2912', '1648x3840'], '2:1': ['1536x768', '3072x1536', '3840x1920'], '1:2': ['768x1536', '1536x3072', '1920x3840'],
}
const GPT_QUALITY: Record<string, string[]> = { 'gpt-image-2-vip': ['medium'], 'gpt-image-2.5-flare': ['low', 'medium', 'high'], 'gpt-image-2.5-sunburst': ['low', 'medium', 'high', 'xhigh', 'max'] }

/** 生图请求体（nano-banana 系列 / gpt-image 系列） */
export function grsaiImageBody(req: GrsaiImageReq, format: Config['grsaiImageFormat']) {
  const model = req.model || DEFAULT_IMAGE_MODEL
  const prompt = withNegative(req.prompt, req.negative)
  const images = (req.images ?? []).filter(Boolean).map((x) => toGrsaiImage(x, format))
  const ratio = req.ratio || 'auto'
  if (model.startsWith('nano-banana')) {
    const ok = BANANA_RATIOS.has(ratio) || (model.startsWith('nano-banana-2') && BANANA2_EXTRA.has(ratio))
    return { model, prompt, images, aspectRatio: ok ? ratio : 'auto', ...(req.size ? { imageSize: req.size } : {}) }
  }
  if (model.startsWith('gpt-image')) {
    if (GPT_VIP.has(model)) {
      const tier = req.size === '4K' ? 2 : req.size === '2K' ? 1 : 0
      const px = GPT_VIP_PIXELS[ratio]
      const allowed = GPT_QUALITY[model]
      const quality = req.quality && allowed.includes(req.quality) ? req.quality : allowed[Math.min(1, allowed.length - 1)]
      return { model, prompt, images, aspectRatio: px ? px[tier] ?? px[px.length - 1] : 'auto', quality }
    }
    return { model, prompt, images, aspectRatio: ratio, quality: 'auto' }
  }
  throw httpError(400, `不支持的 grsai 生图模型：${model}`)
}

export interface GrsaiVideoReq {
  prompt: string
  negative?: string
  model?: string
  /** 首帧（data URL / http 链接） */
  image?: string
  /** 其余参考图 */
  images?: string[]
  /** t2v 文生；first 首帧（只传第一张）；reference 多图参考 */
  mode?: GrsaiVideoMode
  seconds?: number
  ratio?: string
  resolution?: string
  seed?: number
}
export type GrsaiVideoMode = 't2v' | 'first' | 'reference'

interface VideoSpec { resolutions: string[]; defRes: string; minSec: number; maxSec: number; maxImages: number; maxSecAt?: Record<string, number>; ratio(r: string): string }
const VIDEO_SPECS: { test: (m: string) => boolean; spec: VideoSpec }[] = [
  {
    // agnes-video-2.5：比例 16:9/9:16/21:9/4:3/1:1/3:4，720p/1080p/2k，4~12 秒，最多 5 张参考图
    test: (m) => m.startsWith('agnes-video'),
    spec: { resolutions: ['720p', '1080p', '2k'], defRes: '720p', minSec: 4, maxSec: 12, maxImages: 5,
      ratio: (r) => (['16:9', '9:16', '21:9', '4:3', '1:1', '3:4'].includes(r) ? r : '16:9') },
  },
  {
    // minimax-h3：aspectRatio 只有 portrait / landscape，480p/768p/1080p，1~15 秒（1080p 最多 10 秒），最多 9 张参考图
    test: (m) => m.startsWith('minimax-h3'),
    spec: { resolutions: ['480p', '768p', '1080p'], defRes: '768p', minSec: 1, maxSec: 15, maxImages: 9, maxSecAt: { '1080p': 10 },
      ratio: (r) => (['9:16', '3:4', '2:3'].includes(r) ? 'portrait' : 'landscape') },
  },
]

/** grsai 生视频只有 images（参考图）一个字段，没有首尾帧字段或模式开关：模式只决定传哪些图。不传 mode = 旧客户端，image + images 全部传 */
function videoRefs(req: GrsaiVideoReq) {
  const all = [req.image, ...(req.images ?? [])].filter((x): x is string => !!x)
  return req.mode === 't2v' ? [] : req.mode === 'first' ? all.slice(0, 1) : all
}

/** 生视频请求体，同时返回规整后的时长 / 分辨率（用于计费与回显） */
export function grsaiVideoBody(req: GrsaiVideoReq, format: Config['grsaiImageFormat']) {
  const model = req.model || DEFAULT_VIDEO_MODEL
  const spec = VIDEO_SPECS.find((s) => s.test(model))?.spec
  if (!spec) throw httpError(400, `不支持的 grsai 视频模型：${model}`)
  const resolution = req.resolution && spec.resolutions.includes(req.resolution) ? req.resolution : spec.defRes
  const max = spec.maxSecAt?.[resolution] ?? spec.maxSec
  const seconds = Math.min(max, Math.max(spec.minSec, Math.round(Number(req.seconds) || 5)))
  const images = videoRefs(req).slice(0, spec.maxImages).map((x) => toGrsaiImage(x, format))
  if (req.mode && req.mode !== 't2v' && !images.length) throw httpError(400, '缺少参考图：首帧 / 多图参考模式至少需要一张图片')
  const body: Record<string, unknown> = {
    model, prompt: withNegative(req.prompt, req.negative), aspectRatio: spec.ratio(req.ratio || '16:9'), resolution, duration: seconds,
    ...(images.length ? { images } : {}),
    ...(Number.isInteger(req.seed) ? { seed: req.seed } : {}),
  }
  return { body, model, seconds, resolution }
}

// ---------------- 生图路由 ----------------

interface ImageTask {
  userId: number
  model: string
  charge: LedgerRow
  unit: number
  subs: { id: string; done: boolean; ok?: boolean; urls: string[]; progress?: number; error?: string }[]
  createdAt: number
}

/** 生图状态：多张图在 grsai 侧是多个任务，这里聚合成一个本地任务 */
export interface GrsaiImageStatus extends RelayStatus { urls: string[]; done: number; total: number }

/**
 * 注册在需登录的作用域内：
 *   POST /v1/grsai/image/submit  { prompt, negative?, model?, ratio?, size?, quality?, images?, count? } → { taskId, model, count }
 *   POST /v1/grsai/image/status  { taskId } → GrsaiImageStatus
 * 按张预扣积分（count × 单价），单张失败退还对应积分，全部失败全额退还。
 */
export function grsaiRoutes(app: FastifyInstance, { cfg, billing }: AppContext) {
  const client = createGrsai(cfg)
  /** 本地任务 ID → grsai 子任务（MVP 内存，重启丢失；上线换数据库） */
  const tasks = new Map<string, ImageTask>()
  const prune = () => {
    const old = Date.now() - 6 * 3600_000
    for (const [k, t] of tasks) if (t.createdAt < old) tasks.delete(k)
  }
  const notConfigured = () => httpError(501, 'grsai 通道未配置（server 需设置 GRSAI_API_KEY）')

  app.post('/v1/grsai/image/submit', { bodyLimit: 40 * 1024 * 1024 }, async (req) => {
    if (!client.configured) throw notConfigured()
    const b = (req.body ?? {}) as GrsaiImageReq
    if (typeof b.prompt !== 'string' || !b.prompt.trim()) throw httpError(400, '缺少 prompt')
    const count = Math.max(1, Math.min(8, Math.round(Number(b.count) || 1)))
    const body = grsaiImageBody(b, cfg.grsaiImageFormat)
    const uid = req.user!.id
    const { sku, amount } = grsaiPrice(cfg.pricing, 'image', String(body.model), billing.free)
    const charge = billing.hold(uid, sku, amount * count, `grsai 生图 ${body.model} × ${count}`)
    // nano-banana / gpt-image 每个任务出一张图，多张就提交多个任务
    const settled = await Promise.allSettled(Array.from({ length: count }, () => client.submit(body)))
    const subs: ImageTask['subs'] = []
    let lastErr = ''
    for (const s of settled) {
      if (s.status === 'fulfilled' && s.value.id && s.value.status !== 'failed' && s.value.status !== 'violation') {
        const m = mapState(s.value)
        subs.push({ id: s.value.id, done: m.status === 'succeeded', ok: m.status === 'succeeded' || undefined, urls: m.urls, progress: m.progress })
      } else {
        lastErr = s.status === 'rejected' ? String((s.reason as any)?.message ?? s.reason) : mapState(s.value).error ?? '提交失败'
        billing.refund(uid, charge, amount, `grsai 提交失败退还：${lastErr.slice(0, 80)}`)
      }
    }
    if (!subs.length) {
      const violation = settled.some((s) => s.status === 'fulfilled' && s.value.status === 'violation')
      throw httpError(violation ? 422 : 502, lastErr || 'grsai 提交失败')
    }
    prune()
    const taskId = `gi-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    tasks.set(taskId, { userId: uid, model: String(body.model), charge, unit: amount, subs, createdAt: Date.now() })
    return { taskId, model: body.model, count: subs.length }
  })

  app.post('/v1/grsai/image/status', async (req): Promise<GrsaiImageStatus> => {
    const t = tasks.get((req.body as any)?.taskId)
    if (!t || t.userId !== req.user!.id) throw httpError(404, '任务不存在')
    await Promise.all(t.subs.filter((s) => !s.done).map(async (s) => {
      const m = mapState(await client.result(s.id))
      s.progress = m.progress
      if (m.status === 'running') return
      s.done = true
      s.ok = m.status === 'succeeded'
      s.urls = m.urls
      s.error = m.error
      if (!s.ok) billing.refund(t.userId, t.charge, t.unit, `grsai 生图失败自动退还：${(m.error ?? '').slice(0, 80)}`)
    }))
    const done = t.subs.filter((s) => s.done)
    const urls = t.subs.flatMap((s) => (s.ok ? s.urls : []))
    const error = t.subs.find((s) => s.error)?.error
    const total = t.subs.length
    if (done.length < total) {
      const progress = t.subs.reduce((a, s) => a + (s.done ? 1 : s.progress ?? 0), 0) / total
      return { status: 'running', progress, urls: [], done: done.length, total }
    }
    return urls.length ? { status: 'succeeded', progress: 1, urls, error, done: total, total } : { status: 'failed', error: error ?? '生成失败', urls: [], done: total, total }
  })
}
