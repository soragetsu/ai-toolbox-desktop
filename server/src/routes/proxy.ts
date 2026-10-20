import type { FastifyInstance } from 'fastify'
import { BillingError, estimateChatTokens, priceOf } from '../billing'
import { httpError } from '../http'
import type { AppContext } from '../context'

/** 付费接口中转：先扣后调，失败自动退还；LLM 按实际 token 用量多退少补 */
export function proxyRoutes(app: FastifyInstance, ctx: AppContext) {
  const { cfg, billing } = ctx

  app.post('/v1/llm/chat', async (req) => {
    if (!cfg.deepseekKey) throw httpError(503, '服务端未配置 DEEPSEEK_API_KEY')
    const uid = req.user!.id
    const body: any = { ...(req.body as object), stream: false }
    const rule = cfg.pricing['llm.chat']
    if (!rule || !('per1kTokens' in rule)) throw new BillingError('未配置 llm.chat 计价', 500)
    const est = estimateChatTokens(body, rule)
    const toolsTokens = body.tools ? Math.ceil(JSON.stringify(body.tools).length / 4) : 0
    const pre = priceOf(cfg.pricing, 'llm.chat', est.input + est.output + toolsTokens)
    const charge = billing.hold(uid, 'llm.chat', pre, `预扣 ≈${est.input + est.output + toolsTokens} tokens`)
    try {
      const r = await cfg.fetch(`${cfg.deepseekUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.deepseekKey}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(120_000),
      })
      if (!r.ok) throw httpError(502, `模型服务错误 ${r.status}: ${(await r.text()).slice(0, 300)}`)
      const j: any = await r.json()
      const used = Number(j?.usage?.total_tokens)
      if (used > 0) {
        const actual = priceOf(cfg.pricing, 'llm.chat', used)
        if (actual < pre) billing.refund(uid, charge, pre - actual, `按实际用量 ${used} tokens 退还`)
        else if (actual > pre) billing.topUp(uid, charge, actual - pre)
      }
      return j
    } catch (e) {
      billing.refund(uid, charge)
      throw e
    }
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
}
