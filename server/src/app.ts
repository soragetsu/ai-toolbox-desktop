import Fastify, { type FastifyInstance } from 'fastify'
import { Billing, BillingError } from './billing'
import { loadConfig, type Config } from './config'
import { authHook, type AppContext } from './context'
import { openDb } from './db'
import { DouyinApiError } from './douyin/client'
import { douyinPublicRoutes, douyinRoutes } from './douyin/routes'
import { douyinSearchRoutes } from './douyin/search-routes'
import { DouyinService } from './douyin/service'
import { accountPublicRoutes, accountRoutes } from './routes/account'
import { adminRoutes } from './routes/admin'
import { proxyRoutes } from './routes/proxy'
import { grsaiRoutes } from './grsai'
import { videoRoutes } from './video'
import { speechRoutes } from './speech'
import { leadsBrowserRulesRoutes } from './routes/leads-browser-rules'
import { searchRoutes } from './routes/search'
import { cloneSpeechRoutes } from './clone-speech'

/**
 * 云端服务：
 * 1. 账号 / 卡密 / 积分 / 设备绑定 —— 授权与计费只能在服务端控制
 * 2. API Key 中转 —— exe 中不存放任何密钥，按计价表扣积分（失败自动退还）；生图 / 生视频默认走 grsai（grsai.ts / video.ts）
 * 3. 抖音开放平台 OAuth 回调 + Webhook 接收 + 官方接口回复（需要公网 HTTPS 地址）
 */
export function buildApp(cfg: Config = loadConfig()): FastifyInstance & { ctx: AppContext } {
  const app = Fastify({ logger: cfg.logger, bodyLimit: 2 * 1024 * 1024, trustProxy: true })
  const db = openDb(cfg.dbPath)
  const ctx: AppContext = { cfg, db, billing: new Billing(db, cfg.pricing, cfg.billingMode === 'free'), douyin: new DouyinService(db, cfg.douyin, cfg.fetch, app.log) }

  // 保留原始请求体：抖音 Webhook 验签需要
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    req.rawBody = body as string
    if (!body) return done(null, {})
    try { done(null, JSON.parse(body as string)) } catch { done(Object.assign(new Error('请求体不是合法 JSON'), { statusCode: 400 }), undefined) }
  })

  app.setErrorHandler((err: any, req, reply) => {
    let status = err.statusCode ?? 500
    if (err instanceof DouyinApiError) status = err.code === 28003018 ? 429 : 502
    if (err instanceof BillingError) status = err.statusCode
    if (status >= 500) req.log.error(err)
    reply.code(status).send({ error: status >= 500 && !(err instanceof DouyinApiError) && !err.statusCode ? '服务器内部错误' : err.message, code: err.code })
  })

  app.get('/health', async () => ({ ok: true, requireLicenseToRegister: cfg.requireLicenseToRegister }))
  if (cfg.production && !cfg.requireLicenseToRegister) app.log.warn('REQUIRE_LICENSE_TO_REGISTER=0：注册无需卡密，任何人都可注册')

  // 公开接口
  app.register(async (pub) => {
    accountPublicRoutes(pub, ctx)
    douyinPublicRoutes(pub, ctx)
  })

  // 需登录接口：成功响应附带最新积分余额，桌面端据此刷新侧边栏
  app.register(async (authed) => {
    authed.addHook('preHandler', authHook(ctx))
    authed.addHook('onSend', async (req, reply, payload) => {
      if (req.user) reply.header('x-credits-balance', String(ctx.billing.balance(req.user.id)))
      return payload
    })
    accountRoutes(authed, ctx)
    proxyRoutes(authed, ctx)
    grsaiRoutes(authed, ctx)
    videoRoutes(authed, ctx)
    douyinRoutes(authed, ctx)
    speechRoutes(authed, ctx)
    douyinSearchRoutes(authed, ctx)
    leadsBrowserRulesRoutes(authed)
    searchRoutes(authed, ctx)
    cloneSpeechRoutes(authed, ctx)
  })

  app.register(async (admin) => adminRoutes(admin, ctx))

  let timer: NodeJS.Timeout | undefined
  if (cfg.tokenRefreshIntervalMs > 0 && ctx.douyin.client.configured) {
    timer = setInterval(() => void ctx.douyin.refreshDue().catch((e) => app.log.warn(e)), cfg.tokenRefreshIntervalMs)
    timer.unref()
  }
  app.addHook('onClose', async () => {
    if (timer) clearInterval(timer)
    db.close()
  })

  return Object.assign(app, { ctx })
}
