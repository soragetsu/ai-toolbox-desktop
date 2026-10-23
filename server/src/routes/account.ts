import type { FastifyInstance } from 'fastify'
import { tx } from '../db'
import { httpError, int, str } from '../http'
import { hashPassword, signJwt, verifyPassword } from '../security'
import { publicUser, type AppContext, type UserRow } from '../context'
import { redeemLicense } from '../license'

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
const PHONE = /^1[3-9]\d{9}$/
/** 自定义账号：字母 / 数字 / 下划线 / 点 / 短横线，3-32 位（统一小写存储） */
const USERNAME = /^[a-z0-9_.-]{3,32}$/

/**
 * 账号统一入口：「账号」可以是邮箱、手机号，或自定义用户名。
 * - 含 @ 视为邮箱
 * - 11 位大陆手机号（可带 +86 / 空格 / 短横线）视为手机号
 * - 其余按用户名校验
 */
function parseAccount(v: unknown): { col: 'phone' | 'email' | 'username'; value: string } {
  const s = str(v, 'account', { min: 3, max: 120 })
  if (s.includes('@')) {
    const email = s.toLowerCase()
    if (!EMAIL.test(email)) throw httpError(400, '邮箱格式不正确')
    return { col: 'email', value: email }
  }
  const phone = s.replace(/[\s-]/g, '').replace(/^(\+?86)/, '')
  if (PHONE.test(phone)) return { col: 'phone', value: phone }
  const username = s.toLowerCase()
  if (!USERNAME.test(username)) throw httpError(400, '账号只能是 3-32 位字母、数字、下划线、点或短横线')
  return { col: 'username', value: username }
}

/** 登录失败限流：同账号 15 分钟内最多失败 10 次 */
const failures = new Map<string, number[]>()
function checkFailures(key: string) {
  const now = Date.now()
  const arr = (failures.get(key) ?? []).filter((t) => now - t < 15 * 60_000)
  failures.set(key, arr)
  if (arr.length >= 10) throw httpError(429, '尝试次数过多，请 15 分钟后再试')
  return () => arr.push(now)
}

export function accountPublicRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db, cfg } = ctx

  function bindDevice(u: UserRow, machineId: string, name: string | null) {
    const now = Date.now()
    tx(db, () => {
      const exists = db.prepare('SELECT 1 FROM devices WHERE user_id = ? AND machine_id = ?').get(u.id, machineId)
      if (exists) {
        db.prepare('UPDATE devices SET last_seen = ?, name = COALESCE(?, name) WHERE user_id = ? AND machine_id = ?').run(now, name, u.id, machineId)
        return
      }
      const { n } = db.prepare('SELECT COUNT(*) AS n FROM devices WHERE user_id = ?').get(u.id) as { n: number }
      const limit = u.max_devices ?? cfg.maxDevices
      if (n >= limit) throw httpError(403, `已绑定 ${n} 台设备（上限 ${limit}），请先在已登录设备上解绑`)
      db.prepare('INSERT INTO devices (user_id, machine_id, name, created_at, last_seen) VALUES (?, ?, ?, ?, ?)').run(u.id, machineId, name, now, now)
    })
  }

  const session = (u: UserRow, machineId: string) => ({
    token: signJwt({ sub: u.id, dev: machineId, typ: 'access' }, cfg.jwtSecret, cfg.jwtTtlSec),
    expiresIn: cfg.jwtTtlSec,
    user: publicUser(u, cfg),
  })

  app.post('/v1/auth/register', async (req) => {
    const b: any = req.body ?? {}
    const acc = parseAccount(b.account)
    const password = str(b.password, 'password', { min: 8, max: 128 })
    const machineId = str(b.machineId, 'machineId', { min: 8, max: 128 })
    const name = typeof b.deviceName === 'string' ? b.deviceName.slice(0, 64) : null
    const code = typeof b.code === 'string' && b.code.trim() ? str(b.code, 'code', { min: 8, max: 64 }) : null
    if (cfg.requireLicenseToRegister && !code) throw httpError(400, '注册需要卡密')
    // 无效卡密按 IP 限流，防止脚本反复撞库
    const fail = code ? checkFailures(`reg:${req.ip}`) : null
    const col = acc.col
    const val = acc.value
    const passwordHash = hashPassword(password)
    // 建用户、兑换卡密、赠送、绑定设备在同一事务内，任何一步失败整体回滚
    const u = tx(db, () => {
      if (db.prepare(`SELECT 1 FROM users WHERE ${col} = ?`).get(val)) throw httpError(409, '该账号已注册，请直接登录')
      const r = db.prepare(`INSERT INTO users (${col}, password_hash, credits, created_at) VALUES (?, ?, 0, ?)`).run(val, passwordHash, Date.now())
      const id = Number(r.lastInsertRowid)
      if (code) {
        try { redeemLicense(ctx, id, code) } catch (e) { fail!(); throw e }
      }
      if (cfg.signupBonus > 0) ctx.billing.credit(id, cfg.signupBonus, 'bonus', '注册赠送')
      const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as unknown as UserRow
      bindDevice(u, machineId, name)
      return u
    })
    return session(u, machineId)
  })

  app.post('/v1/auth/login', async (req) => {
    const b: any = req.body ?? {}
    const acc = parseAccount(b.account)
    const password = str(b.password, 'password', { min: 1, max: 128 })
    const machineId = str(b.machineId, 'machineId', { min: 8, max: 128 })
    const name = typeof b.deviceName === 'string' ? b.deviceName.slice(0, 64) : null
    const key = acc.value
    const fail = checkFailures(key)
    const u = db.prepare(`SELECT * FROM users WHERE ${acc.col} = ?`).get(key) as unknown as UserRow | undefined
    if (!u || !verifyPassword(password, u.password_hash)) { fail(); throw httpError(401, '账号或密码错误') }
    if (u.disabled) throw httpError(403, '账号已被停用')
    bindDevice(u, machineId, name)
    return session(u, machineId)
  })
}

export function accountRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db, cfg, billing } = ctx

  app.route({ method: ['GET', 'POST'], url: '/v1/me', handler: async (req) => {
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user!.id) as unknown as UserRow
    return { user: publicUser(u, cfg), credits: u.credits }
  } })

  app.route({ method: ['GET', 'POST'], url: '/v1/credits/ledger', handler: async (req) => {
    const q: any = { ...(req.query as object), ...((req.body as object) ?? {}) }
    return { balance: billing.balance(req.user!.id), items: billing.ledger(req.user!.id, int(q.limit, 'limit', { min: 1, max: 200, def: 50 }), q.before ? int(q.before, 'before', { min: 1 }) : undefined) }
  } })

  app.route({ method: ['GET', 'POST'], url: '/v1/billing/prices', handler: async () => ({ pricing: billing.pricing }) })

  app.post('/v1/license/redeem', async (req) => {
    const code = str((req.body as any)?.code, 'code', { min: 8, max: 64 })
    const uid = req.user!.id
    const result = redeemLicense(ctx, uid, code)
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(uid) as unknown as UserRow
    return { kind: result.kind, amount: result.amount, user: publicUser(u, cfg) }
  })

  app.route({ method: ['GET', 'POST'], url: '/v1/devices', handler: async (req) => ({
    current: req.machineId,
    devices: db.prepare('SELECT machine_id AS machineId, name, created_at AS createdAt, last_seen AS lastSeen FROM devices WHERE user_id = ? ORDER BY created_at').all(req.user!.id),
  }) })

  app.post('/v1/devices/unbind', async (req) => {
    const machineId = str((req.body as any)?.machineId, 'machineId', { max: 128 })
    const r = db.prepare('DELETE FROM devices WHERE user_id = ? AND machine_id = ?').run(req.user!.id, machineId)
    return { ok: r.changes > 0 }
  })

  app.post('/v1/auth/logout', async (req) => {
    // 退出 = 解绑当前设备，令牌随之失效
    db.prepare('DELETE FROM devices WHERE user_id = ? AND machine_id = ?').run(req.user!.id, req.machineId!)
    return { ok: true }
  })
}
