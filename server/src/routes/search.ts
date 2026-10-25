import type { FastifyInstance } from 'fastify'
import { priceOf, type LedgerRow } from '../billing'
import { httpError, int, str } from '../http'
import type { AppContext } from '../context'

/**
 * 联网搜索 / 读网页中转（DeepSeek Search / Fetch API，docs/DSH.md §4）：
 * - POST /v1/tools/search { query, count?, ori_question? } → { results: [...] }（上游原样字段）
 * - POST /v1/tools/fetch  { url } → { title, content }
 * 计费结构同 /v1/llm/chat：先预扣、上游失败 / 空结果退还（与 DeepSeek「只对成功且有结果的请求计费」对齐）。
 * 单价未定，计价表 web.search / web.fetch 先为 0：金额为 0 时不记账，结构保留，改价即生效。
 */
export function searchRoutes(app: FastifyInstance, ctx: AppContext) {
  const { cfg, billing } = ctx

  const upstream = async (sku: 'web.search' | 'web.fetch', uid: number, body: Record<string, unknown>, note: string) => {
    if (!cfg.deepseekKey) throw httpError(503, '服务端未配置 DEEPSEEK_API_KEY，联网搜索不可用')
    const price = priceOf(cfg.pricing, sku)
    const charge: LedgerRow | null = price > 0 ? billing.hold(uid, sku, price, note) : null
    const refund = (why: string) => { if (charge) billing.refund(uid, charge, price, why) }
    let r: Response
    try {
      r = await cfg.fetch(`${cfg.deepseekToolsUrl}/${sku === 'web.search' ? 'search' : 'fetch'}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.deepseekKey}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(sku === 'web.search' ? 30_000 : 60_000),
      })
    } catch (e: any) {
      refund('上游请求失败自动退还')
      throw httpError(502, `联网搜索服务连接失败：${e?.name === 'TimeoutError' ? '超时' : String(e?.cause?.code ?? e?.message ?? e)}`)
    }
    const text = await r.text()
    if (!r.ok) {
      refund(`上游 ${r.status} 自动退还`)
      // 400 / 404 / 429 原样告诉客户端（参数错、网页没内容、限流）；Key 无效等其余错误一律 502，不暴露服务端 Key 状态细节
      const status = r.status === 400 || r.status === 404 || r.status === 429 ? r.status : 502
      const msg = status === 404 ? '这个网页没有可读取的内容' : status === 429 ? '联网搜索太频繁，请稍后再试' : `联网搜索服务错误 ${r.status}: ${text.slice(0, 200)}`
      throw httpError(status, msg)
    }
    try {
      return { data: JSON.parse(text), refund }
    } catch {
      refund('上游返回格式错误自动退还')
      throw httpError(502, '联网搜索服务返回的不是 JSON')
    }
  }

  app.post('/v1/tools/search', async (req) => {
    const b = (req.body ?? {}) as Record<string, unknown>
    const query = str(b.query, 'query', { max: 128 })
    const count = int(b.count, 'count', { min: 1, max: 50, def: 8 })
    const ori = typeof b.ori_question === 'string' && b.ori_question.trim() ? str(b.ori_question, 'ori_question', { max: 128 }) : undefined
    const { data, refund } = await upstream('web.search', req.user!.id, { query, count, need_content: false, ...(ori ? { ori_question: ori } : {}) }, `搜索：${query.slice(0, 40)}`)
    const results = Array.isArray(data?.results) ? data.results : []
    if (!results.length) refund('空结果自动退还')
    return { results }
  })

  app.post('/v1/tools/fetch', async (req) => {
    const b = (req.body ?? {}) as Record<string, unknown>
    const raw = str(b.url, 'url', { max: 8192 })
    let url: URL
    try { url = new URL(raw) } catch { throw httpError(400, '参数 url 不是有效的网址') }
    if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password) throw httpError(400, '参数 url 只支持不带账号密码的 http / https 网址')
    const { data, refund } = await upstream('web.fetch', req.user!.id, { url: url.toString() }, `读网页：${url.host}`)
    const content = typeof data?.content === 'string' ? data.content : ''
    if (!content.trim()) refund('空正文自动退还')
    return { title: typeof data?.title === 'string' ? data.title : '', content }
  })
}
