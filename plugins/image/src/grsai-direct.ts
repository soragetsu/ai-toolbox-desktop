import type { PluginContext } from '@toolbox/plugin-sdk'

/**
 * grsai 直连（用户在设置里填了自己的 grsai API Key）：主进程插件直接调 grsai，不经 server、不扣积分，离线体验模式下也可用。
 *
 * 请求体映射与状态映射照搬 server/src/grsai.ts（server 镜像只打包 server/ 目录，无法跨包共用代码），
 * 两边一致性由 test/grsai-direct.mjs 的对照用例保证：改字段时两处一起改。
 *
 * 设置：ctx.settings['image.grsai'] = { mode: 'cloud' | 'own', node, baseUrl?, apiKey }（apiKey 由主进程解密后注入，只在内存）
 */

export const GRSAI_NODES = { global: 'https://grsaiapi.com', cn: 'https://grsai.dakka.com.cn' } as const
export type GrsaiNode = keyof typeof GRSAI_NODES | 'custom'

export interface GrsaiOwnSettings {
  /** cloud=官方云端（经 server 扣积分，默认）；own=自己的 grsai Key 直连 */
  mode: 'cloud' | 'own'
  node: GrsaiNode
  /** node=custom 时使用 */
  baseUrl?: string
  apiKey?: string
}

export const grsaiBaseOf = (s: Pick<GrsaiOwnSettings, 'node' | 'baseUrl'>) =>
  (s.node === 'custom' ? s.baseUrl || GRSAI_NODES.global : GRSAI_NODES[s.node] ?? GRSAI_NODES.global).replace(/\/+$/, '')

export const GRSAI_SETTINGS_HINT = '「设置 → 生图 / 生视频 · grsai」'

/** 当前是否走直连：mode=own 时返回客户端；缺 Key 直接报错（不悄悄回落到扣积分的云端） */
export function grsaiDirectOf(ctx: PluginContext): GrsaiDirectClient | null {
  const s = ctx.settings['image.grsai'] as Partial<GrsaiOwnSettings> | undefined
  if (s?.mode !== 'own') return null
  if (!s.apiKey) throw new Error(`已选择「使用自己的 grsai Key」，但还没有填写 API Key：请到${GRSAI_SETTINGS_HINT}填写`)
  if (s.node === 'custom' && !s.baseUrl) throw new Error(`grsai 节点选择了自定义，但没有填写 Base URL：请到${GRSAI_SETTINGS_HINT}填写`)
  return new GrsaiDirectClient(grsaiBaseOf({ node: s.node ?? 'global', baseUrl: s.baseUrl }), s.apiKey)
}

// ---------------- 协议 ----------------

export type GrsaiState = 'running' | 'succeeded' | 'failed' | 'violation'
export interface GrsaiTask { id: string; status: GrsaiState; progress?: number; results?: { url: string }[]; error?: string }
const STATES = new Set<unknown>(['running', 'succeeded', 'failed', 'violation'])

/** 不可重试的错误（Key 无效、余额不足等），轮询时立即抛出 */
export class GrsaiError extends Error {
  fatal: boolean
  constructor(message: string, public status = 0, fatal = true) {
    super(message)
    this.fatal = fatal
  }
}

/** grsai 接口错误 → 用户能看懂的提示 */
export function grsaiErrorMessage(status: number, raw: string) {
  const s = raw.slice(0, 300)
  if (status === 401 || status === 403 || /api[\s_-]?key|unauthori[sz]ed|invalid.*(key|token)|token.*invalid|鉴权|密钥/i.test(s))
    return `grsai API Key 无效或已失效（${status || '鉴权失败'}：${s}），请到${GRSAI_SETTINGS_HINT}检查`
  if (status === 402 || /余额|积分不足|额度|insufficient|balance|credit|quota/i.test(s)) return `grsai 账户余额不足，请到 grsai 控制台充值后重试（${s}）`
  if (status === 429) return `grsai 请求过于频繁，请稍后重试（${s}）`
  return `grsai 接口错误 ${status}: ${s}`
}

export class GrsaiDirectClient {
  constructor(public base: string, private key: string, private fetchFn: typeof fetch = fetch) {}

  private async call(path: string, init: RequestInit): Promise<GrsaiTask> {
    let r: Response
    try {
      r = await this.fetchFn(`${this.base}${path}`, {
        ...init,
        headers: { ...(init.body ? { 'content-type': 'application/json' } : {}), authorization: `Bearer ${this.key}` },
        signal: AbortSignal.timeout(60_000),
      })
    } catch (e: any) {
      const why = e?.name === 'TimeoutError' ? '请求超时' : String(e?.cause?.code ?? e?.message ?? e)
      throw new GrsaiError(`无法连接 grsai（${this.base}）：${why}。可在${GRSAI_SETTINGS_HINT}切换节点`, 0, false)
    }
    const text = await r.text()
    let j: any
    try { j = JSON.parse(text) } catch { /* 非 JSON 走下面的报错 */ }
    if (j && !j.status && j.data && typeof j.data === 'object') j = j.data
    // 任务级结果（含 HTTP 400 的 failed / violation）按任务返回
    if (j && STATES.has(j.status) && (r.ok || j.status !== 'running')) {
      return { id: String(j.id ?? ''), status: j.status, progress: j.progress, results: Array.isArray(j.results) ? j.results : [], error: j.error ? String(j.error) : undefined }
    }
    const msg = String(j?.error ?? j?.message ?? j?.msg ?? text)
    throw new GrsaiError(grsaiErrorMessage(r.status, msg), r.status, r.status < 500)
  }

  submit(body: Record<string, unknown>) {
    return this.call('/v1/api/generate', { method: 'POST', body: JSON.stringify({ ...body, replyType: 'async' }) })
  }

  result(id: string) {
    return this.call(`/v1/api/result?id=${encodeURIComponent(id)}`, { method: 'GET' })
  }

  /**
   * 测试连接：查询一个不存在的任务，不产生费用。
   * 返回任务级结果（如 task not found）说明节点可达且 Key 未被拒绝；401/403 视为 Key 无效。
   */
  async test(): Promise<{ ok: boolean; error?: string }> {
    try {
      await this.result(`toolbox-ping-${Date.now()}`)
      return { ok: true }
    } catch (e: any) {
      if (e instanceof GrsaiError && e.status && e.status !== 401 && e.status !== 403 && e.status < 500 && !/Key 无效/.test(e.message)) return { ok: true }
      return { ok: false, error: String(e?.message ?? e) }
    }
  }
}

/** 桌面端统一状态（与 server 中转返回的一致），progress 为 0~1 */
export interface MappedState { status: 'running' | 'succeeded' | 'failed'; progress?: number; error?: string; urls: string[] }

export function mapState(t: GrsaiTask): MappedState {
  const urls = (t.results ?? []).map((x) => x?.url).filter((u): u is string => typeof u === 'string' && !!u)
  const progress = Number.isFinite(Number(t.progress)) ? Math.min(1, Math.max(0, Number(t.progress) / 100)) : undefined
  if (t.status === 'succeeded') return urls.length ? { status: 'succeeded', progress: 1, urls } : { status: 'failed', error: 'grsai 未返回结果地址', urls }
  if (t.status === 'violation') return { status: 'failed', error: `内容违规${t.error ? `：${t.error}` : ''}`, urls }
  if (t.status === 'failed') return { status: 'failed', error: t.error || '生成失败', urls }
  return { status: 'running', progress, urls }
}

// ---------------- 字段映射（与 server/src/grsai.ts 保持一致） ----------------

export type GrsaiImageFormat = 'dataUrl' | 'base64'

export function toGrsaiImage(src: string, format: GrsaiImageFormat = 'dataUrl') {
  if (format === 'base64') return src.replace(/^data:[^;,]+;base64,/, '')
  return src
}

const withNegative = (prompt: string, negative?: string) => (negative?.trim() ? `${prompt}\n\n负面提示词：${negative.trim()}` : prompt)

export interface GrsaiImageReq {
  prompt: string
  negative?: string
  model?: string
  ratio?: string
  size?: '1K' | '2K' | '4K'
  quality?: string
  /** 参考图（data URL / http 链接） */
  images?: string[]
}

const DEFAULT_IMAGE_MODEL = 'nano-banana-2'
const DEFAULT_VIDEO_MODEL = 'agnes-video-2.5'

const BANANA_RATIOS = new Set(['auto', '1:1', '16:9', '9:16', '4:3', '3:4', '3:2', '2:3', '5:4', '4:5', '21:9'])
const BANANA2_EXTRA = new Set(['1:4', '4:1', '1:8', '8:1'])
const GPT_VIP = new Set(['gpt-image-2-vip', 'gpt-image-2.5-flare', 'gpt-image-2.5-sunburst'])
const GPT_VIP_PIXELS: Record<string, [string, string, string]> = {
  '1:1': ['1024x1024', '2048x2048', '2880x2880'], '16:9': ['1280x720', '2048x1152', '3840x2160'], '9:16': ['720x1280', '1152x2048', '2160x3840'],
  '4:3': ['1152x864', '2304x1728', '3264x2448'], '3:4': ['864x1152', '1728x2304', '2448x3264'], '3:2': ['1536x1024', '2048x1360', '3504x2336'],
  '2:3': ['1024x1536', '1360x2048', '2336x3504'], '5:4': ['1120x896', '2240x1792', '3200x2560'], '4:5': ['896x1120', '1792x2240', '2560x3200'],
  '21:9': ['1456x624', '2912x1248', '3840x1648'], '9:21': ['624x1456', '1248x2912', '1648x3840'], '2:1': ['1536x768', '3072x1536', '3840x1920'], '1:2': ['768x1536', '1536x3072', '1920x3840'],
}
const GPT_QUALITY: Record<string, string[]> = { 'gpt-image-2-vip': ['medium'], 'gpt-image-2.5-flare': ['low', 'medium', 'high'], 'gpt-image-2.5-sunburst': ['low', 'medium', 'high', 'xhigh', 'max'] }

export function grsaiImageBody(req: GrsaiImageReq, format: GrsaiImageFormat = 'dataUrl') {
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
  throw new GrsaiError(`不支持的 grsai 生图模型：${model}`)
}

export interface GrsaiVideoReq {
  prompt: string
  negative?: string
  model?: string
  image?: string
  images?: string[]
  mode?: 't2v' | 'first' | 'reference'
  seconds?: number
  ratio?: string
  resolution?: string
  seed?: number
}

interface VideoSpec { resolutions: string[]; defRes: string; minSec: number; maxSec: number; maxImages: number; maxSecAt?: Record<string, number>; ratio(r: string): string }
const VIDEO_SPECS: { test: (m: string) => boolean; spec: VideoSpec }[] = [
  {
    test: (m) => m.startsWith('agnes-video'),
    spec: { resolutions: ['720p', '1080p', '2k'], defRes: '720p', minSec: 4, maxSec: 12, maxImages: 5,
      ratio: (r) => (['16:9', '9:16', '21:9', '4:3', '1:1', '3:4'].includes(r) ? r : '16:9') },
  },
  {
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

export function grsaiVideoBody(req: GrsaiVideoReq, format: GrsaiImageFormat = 'dataUrl') {
  const model = req.model || DEFAULT_VIDEO_MODEL
  const spec = VIDEO_SPECS.find((s) => s.test(model))?.spec
  if (!spec) throw new GrsaiError(`不支持的 grsai 视频模型：${model}`)
  const resolution = req.resolution && spec.resolutions.includes(req.resolution) ? req.resolution : spec.defRes
  const max = spec.maxSecAt?.[resolution] ?? spec.maxSec
  const seconds = Math.min(max, Math.max(spec.minSec, Math.round(Number(req.seconds) || 5)))
  const images = videoRefs(req).slice(0, spec.maxImages).map((x) => toGrsaiImage(x, format))
  if (req.mode && req.mode !== 't2v' && !images.length) throw new GrsaiError('缺少参考图：首帧 / 多图参考模式至少需要一张图片')
  const body: Record<string, unknown> = {
    model, prompt: withNegative(req.prompt, req.negative), aspectRatio: spec.ratio(req.ratio || '16:9'), resolution, duration: seconds,
    ...(images.length ? { images } : {}),
    ...(Number.isInteger(req.seed) ? { seed: req.seed } : {}),
  }
  return { body, model, seconds, resolution }
}

/** 本地任务 ID（素材目录名） */
export const localTaskId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
