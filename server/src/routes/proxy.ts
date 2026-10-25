import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { BillingError, countImages, estimateChatTokens, estimateTokens, priceOf, type LedgerRow } from '../billing'
import { httpError } from '../http'
import type { AppContext } from '../context'

/** 白名单内的 ComfyUI 接口（云端生图 / 生视频中转） */
const COMFY_ALLOW = /^\/(prompt|history|view|queue|system_stats|object_info|upload\/image)\b/

/** /v1/llm/chat 请求体上限：读图请求带 base64 图片 */
export const LLM_BODY_LIMIT = 8 * 1024 * 1024

/** 读图每日上限（VISION_DAILY_LIMIT，0 = 不限）：近 24 小时内带图的 /v1/llm/chat 次数 */
function visionQuota(ctx: AppContext, uid: number) {
  const limit = ctx.cfg.visionDailyLimit
  if (!(limit > 0)) return
  const used = (ctx.db.prepare("SELECT COUNT(*) AS n FROM credit_ledger WHERE user_id = ? AND kind = 'charge' AND sku = 'llm.chat' AND note LIKE '读图%' AND created_at > ?").get(uid, Date.now() - 86_400_000) as { n: number }).n
  if (used >= limit) throw httpError(429, `今日读图次数已达上限（${limit} 次 / 24 小时），请明天再试，或在 设置 → 模型 →「拆片 · 读图」改用自己的模型 Key`)
}

/** 付费接口中转：先扣后调，失败自动退还；LLM 按实际 token 用量多退少补（流式按最后的 usage 帧或估算结算） */
export function proxyRoutes(app: FastifyInstance, ctx: AppContext) {
  const { cfg, billing } = ctx

  // 读图请求（拆片拼图 base64，一次几张、每张几百 KB）超过全局 2MB 上限，单独放宽
  app.post('/v1/llm/chat', { bodyLimit: LLM_BODY_LIMIT }, async (req, reply) => {
    if (!cfg.deepseekKey) throw httpError(503, '服务端未配置 DEEPSEEK_API_KEY')
    const uid = req.user!.id
    const stream = (req.body as any)?.stream === true
    const body: any = { ...(req.body as object), stream }
    if (stream) body.stream_options = { ...(body.stream_options ?? {}), include_usage: true }
    else delete body.stream_options
    const rule = cfg.pricing['llm.chat']
    if (!rule || !('per1kTokens' in rule)) throw new BillingError('未配置 llm.chat 计价', 500)
    const est = estimateChatTokens(body, rule)
    const toolsTokens = body.tools ? Math.ceil(JSON.stringify(body.tools).length / 4) : 0
    const pre = priceOf(cfg.pricing, 'llm.chat', est.input + est.output + toolsTokens)
    // 读图（带图片的请求）：按账号每 24 小时限次（CLONE-PLAN R4），预扣记录的备注以「读图」开头用于计数
    const images = countImages(body)
    if (images > 0) visionQuota(ctx, uid)
    const charge = billing.hold(uid, 'llm.chat', pre, `${images > 0 ? `读图 ${images} 张 · ` : ''}预扣 ≈${est.input + est.output + toolsTokens} tokens`)

    /** 结算：按实际（或估算）用量多退少补 */
    const settle = (used: number, how = '实际用量') => {
      if (!(used > 0)) return
      const actual = priceOf(cfg.pricing, 'llm.chat', used)
      if (actual < pre) billing.refund(uid, charge, pre - actual, `按${how} ${used} tokens 退还`)
      else if (actual > pre) billing.topUp(uid, charge, actual - pre)
    }

    // 客户端断开时中止上游请求，避免白白消耗 token
    const ac = new AbortController()
    const onClose = () => { if (!reply.raw.writableFinished) ac.abort() }
    reply.raw.on('close', onClose)
    let r: Response
    try {
      r = await cfg.fetch(`${cfg.deepseekUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.deepseekKey}` },
        body: JSON.stringify(body),
        signal: AbortSignal.any([ac.signal, AbortSignal.timeout(stream ? 300_000 : 120_000)]),
      })
      if (!r.ok) throw httpError(502, `模型服务错误 ${r.status}: ${(await r.text()).slice(0, 300)}`)
    } catch (e) {
      billing.refund(uid, charge)
      throw e
    }

    const isSse = (r.headers.get('content-type') ?? '').includes('text/event-stream')
    if (!stream || !isSse || !r.body) {
      // 非流式（或上游不支持流式、返回了 JSON —— 客户端会自动降级）
      try {
        const j: any = await r.json()
        settle(Number(j?.usage?.total_tokens))
        return j
      } catch (e) {
        billing.refund(uid, charge)
        throw e
      }
    }

    // SSE 透传：原样转发上游 data: 帧，同时解析 usage / 输出文本用于结算
    reply.hijack()
    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
      'x-credits-balance': String(billing.balance(uid)),
    })
    const dec = new TextDecoder()
    let buf = ''
    let usage = 0
    let outText = ''
    const scan = (line: string) => {
      if (!line.startsWith('data:')) return
      const data = line.slice(5).trim()
      if (!data || data === '[DONE]') return
      try {
        const j = JSON.parse(data)
        if (Number(j?.usage?.total_tokens) > 0) usage = Number(j.usage.total_tokens)
        for (const c of j?.choices ?? []) {
          const d = c?.delta ?? {}
          if (typeof d.content === 'string') outText += d.content
          if (typeof d.reasoning_content === 'string') outText += d.reasoning_content
          for (const t of d.tool_calls ?? []) outText += (t?.function?.name ?? '') + (t?.function?.arguments ?? '')
        }
      } catch { /* 非 JSON 帧忽略 */ }
    }
    try {
      for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
        if (!reply.raw.destroyed) reply.raw.write(chunk)
        buf += dec.decode(chunk, { stream: true })
        let i: number
        while ((i = buf.indexOf('\n')) >= 0) { scan(buf.slice(0, i).trim()); buf = buf.slice(i + 1) }
      }
      scan(buf.trim())
    } catch (e) {
      if (!ac.signal.aborted && !reply.raw.destroyed) reply.raw.write(`data: ${JSON.stringify({ error: { message: String(e) } })}\n\n`)
    } finally {
      reply.raw.off('close', onClose)
      try {
        if (usage > 0) settle(usage)
        else if (outText) settle(est.input + toolsTokens + estimateTokens(outText), '估算用量')
        else billing.refund(uid, charge, pre, ac.signal.aborted ? '客户端中止，未产生输出' : '无输出自动退还')
      } catch (e) { req.log.error(e) }
      if (!reply.raw.destroyed) reply.raw.end()
    }
    return reply
  })

  // 生图 / 生视频（按次计费）：转发到 IMAGE_API_URL / VIDEO_API_URL 的商用接口
  for (const [sku, url, key] of [['image.generate', cfg.imageApiUrl, cfg.imageApiKey], ['video.generate', cfg.videoApiUrl, cfg.videoApiKey]] as const) {
    app.post(`/v1/${sku.replace('.', '/')}`, async (req) => {
      if (!url) throw httpError(503, `服务端未配置 ${sku === 'image.generate' ? 'IMAGE_API_URL' : 'VIDEO_API_URL'}`)
      return billing.metered(req.user!.id, sku, async () => {
        const r = await cfg.fetch(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...(key ? { authorization: `Bearer ${key}` } : {}) },
          body: JSON.stringify(req.body ?? {}),
          signal: AbortSignal.timeout(300_000),
        })
        if (!r.ok) throw httpError(502, `上游服务错误 ${r.status}: ${(await r.text()).slice(0, 300)}`)
        return r.json()
      })
    })
  }

  // 云端 ComfyUI 中转：桌面端「云端生图」模式把 ComfyUI 请求发到这里，鉴权 + 按次扣费后转发到 COMFY_CLOUD_URL
  app.register(async (s) => {
    // 首帧 / 参考图上传是 multipart，原样转发
    s.addContentTypeParser('multipart/form-data', { parseAs: 'buffer', bodyLimit: 50 * 1024 * 1024 }, (_req, b, done) => done(null, b))
    s.route({ method: ['GET', 'POST'], url: '/v1/comfy/*', bodyLimit: 50 * 1024 * 1024, handler: (req, reply) => comfyProxy(ctx, req, reply) })
  })
}

/** 估算 ComfyUI 工作流的计费：视频工作流按次（comfy.video），图片工作流按 batch_size 张数（comfy.image） */
export function comfyCharge(prompt: Record<string, any> | undefined, pricing: AppContext['cfg']['pricing']): { sku: string; amount: number; note: string } {
  const nodes = Object.values(prompt ?? {}) as any[]
  const isVideo = nodes.some((n) => /Video|WEBM|Wan2|Hunyuan/i.test(String(n?.class_type ?? '')))
  if (isVideo) return { sku: 'comfy.video', amount: priceOf(pricing, 'comfy.video'), note: '云端 ComfyUI 视频' }
  const latent = nodes.find((n) => /^Empty.*LatentImage$/.test(String(n?.class_type ?? '')))
  const count = Math.min(Math.max(1, Number(latent?.inputs?.batch_size) || 1), 16)
  return { sku: 'comfy.image', amount: priceOf(pricing, 'comfy.image') * count, note: `云端 ComfyUI ${count} 张` }
}

async function comfyProxy({ cfg, billing }: AppContext, req: FastifyRequest, reply: FastifyReply) {
  if (!cfg.comfyCloudUrl) throw httpError(503, '服务端未配置 COMFY_CLOUD_URL')
  const sub = req.url.replace(/^\/v1\/comfy/, '')
  if (!COMFY_ALLOW.test(sub)) throw httpError(404, '不支持的 ComfyUI 接口')
  let charge: LedgerRow | null = null
  if (req.method === 'POST' && /^\/prompt\b/.test(sub)) {
    const c = comfyCharge((req.body as any)?.prompt, cfg.pricing)
    charge = billing.hold(req.user!.id, c.sku, c.amount, c.note)
  }
  const isBuf = Buffer.isBuffer(req.body)
  let r: Response
  try {
    r = await cfg.fetch(`${cfg.comfyCloudUrl}${sub}`, {
      method: req.method,
      headers: req.method === 'POST' ? { 'content-type': isBuf ? String(req.headers['content-type']) : 'application/json' } : undefined,
      body: req.method === 'POST' ? (isBuf ? new Uint8Array(req.body as Buffer) : JSON.stringify(req.body ?? {})) : undefined,
      signal: AbortSignal.timeout(120_000),
    })
  } catch (e) {
    if (charge) billing.refund(req.user!.id, charge)
    throw httpError(502, `云端 ComfyUI 不可用：${String(e)}`)
  }
  const data = Buffer.from(await r.arrayBuffer())
  if (charge) {
    // 提交失败（含工作流校验错误）全额退还
    let ok = r.ok
    if (ok) { try { ok = !!JSON.parse(data.toString('utf8'))?.prompt_id } catch { ok = false } }
    if (!ok) billing.refund(req.user!.id, charge, -charge.delta, '云端 ComfyUI 提交失败自动退还')
  }
  reply.code(r.status).header('content-type', r.headers.get('content-type') ?? 'application/octet-stream')
  return reply.send(data)
}
