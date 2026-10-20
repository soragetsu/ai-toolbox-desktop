import type { FastifyInstance } from 'fastify'
import { randomBytes } from 'node:crypto'
import { httpError, int, str } from '../http'
import { signJwt, verifyJwt } from '../security'
import type { AppContext } from '../context'

const page = (title: string, msg: string) => `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>${title}</title>
<body style="margin:0;height:100vh;display:grid;place-items:center;background:#0b0b12;color:#e4e4e7;font-family:system-ui,'PingFang SC','Microsoft YaHei',sans-serif">
<div style="padding:32px 40px;border:1px solid rgba(255,255,255,.08);border-radius:20px;background:rgba(255,255,255,.04);text-align:center">
<h2 style="margin:0 0 8px">${title}</h2><p style="margin:0;color:#a1a1aa">${msg}</p></div></body></html>`
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

/** 公开路由：OAuth 回调、Webhook */
export function douyinPublicRoutes(app: FastifyInstance, ctx: AppContext) {
  const { cfg, douyin } = ctx

  app.get('/oauth/douyin/callback', async (req, reply) => {
    const q: any = req.query ?? {}
    reply.type('text/html; charset=utf-8')
    const st = typeof q.state === 'string' ? verifyJwt<{ sub: number; typ: string }>(q.state, cfg.jwtSecret) : null
    if (!st || st.typ !== 'dy_oauth') return reply.code(400).send(page('授权失败', '授权链接已失效，请回到 AI 工具箱重新发起授权'))
    if (!q.code) return reply.code(400).send(page('授权未完成', '你取消了授权，可回到 AI 工具箱重新发起'))
    try {
      const t = await douyin.client.exchangeCode(String(q.code))
      const profile = await douyin.client.userInfo(t.access_token, t.open_id).catch(() => ({}))
      douyin.saveAuthorization(st.sub, t, profile)
      return page('授权成功', `抖音账号${(profile as any).nickname ? ` “${esc((profile as any).nickname)}”` : ''} 已绑定，可以关闭此页面并回到 AI 工具箱`)
    } catch (e: any) {
      req.log.warn({ err: e?.message }, '抖音授权回调失败')
      return reply.code(e?.statusCode && e.statusCode < 500 ? e.statusCode : 502).send(page('授权失败', esc(e?.message ?? '未知错误')))
    }
  })

  // 抖音开放平台事件回调（控制台 → 开发配置 → Webhooks 填写 https://<域名>/webhook/douyin）
  app.post('/webhook/douyin', async (req, reply) => {
    if (!cfg.douyin.clientSecret) throw httpError(503, '未配置 DOUYIN_CLIENT_SECRET')
    const raw = req.rawBody ?? ''
    const sig = req.headers['x-douyin-signature'] as string | undefined
    if (!douyin.client.verifySignature(raw, sig)) {
      req.log.warn('抖音 Webhook 验签失败')
      throw httpError(401, 'invalid signature')
    }
    const b: any = req.body ?? {}
    if (b.event === 'verify_webhook') {
      let c = b.content
      if (typeof c === 'string') { try { c = JSON.parse(c) } catch {} }
      return reply.type('application/json').send(JSON.stringify({ challenge: c?.challenge }))
    }
    const r = douyin.ingest(raw, b, req.headers['msg-id'] as string | undefined)
    return { ok: true, duplicate: r === null }
  })
}

/** 需登录的路由：按工具箱用户隔离 */
export function douyinRoutes(app: FastifyInstance, ctx: AppContext) {
  const { cfg, douyin } = ctx

  app.route({ method: ['GET', 'POST'], url: '/v1/douyin/oauth/url', handler: async (req) => {
    if (!douyin.client.configured || !cfg.douyin.redirectUri) throw httpError(503, '服务端未配置抖音开放平台 client_key / secret / redirect_uri')
    const state = signJwt({ sub: req.user!.id, typ: 'dy_oauth', n: randomBytes(6).toString('hex') }, cfg.jwtSecret, 600)
    return { url: douyin.client.authorizeUrl(state), expiresIn: 600 }
  } })

  app.route({ method: ['GET', 'POST'], url: '/v1/douyin/accounts', handler: async (req) => ({ accounts: douyin.listAccounts(req.user!.id) }) })

  app.post('/v1/douyin/accounts/remove', async (req) => {
    const openId = str((req.body as any)?.openId, 'openId', { max: 128 })
    return { ok: douyin.removeAccount(req.user!.id, openId) }
  })

  app.post('/v1/douyin/events', async (req) => {
    const b: any = req.body ?? {}
    return douyin.events(req.user!.id, int(b.cursor, 'cursor', { min: 0, def: 0 }), int(b.limit, 'limit', { min: 1, max: 500, def: 200 }))
  })

  // 回复评论 / 私信：只能针对本人账号收到的互动，参数由服务端从事件中取，防止越权
  app.post('/v1/douyin/reply', async (req) => {
    const b: any = req.body ?? {}
    const eventId = int(b.eventId, 'eventId', { min: 1 })
    const text = str(b.text, 'text', { min: 1, max: 500 })
    return douyin.reply(req.user!.id, eventId, text)
  })
}
