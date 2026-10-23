import type { FastifyInstance } from 'fastify'
import { httpError, int, str } from '../http'
import { genLicenseCode, safeEqual } from '../security'
import { publicUser, type AppContext, type UserRow } from '../context'

/** 管理员接口：请求头 x-admin-token 或 Authorization: Bearer <ADMIN_TOKEN> */
export function adminRoutes(app: FastifyInstance, ctx: AppContext) {
  const { db, cfg, billing } = ctx

  app.addHook('preHandler', async (req) => {
    if (!cfg.adminToken) throw httpError(403, '管理接口未启用（未设置 ADMIN_TOKEN）')
    const given = String(req.headers['x-admin-token'] ?? (req.headers.authorization ?? '').replace(/^Bearer\s+/i, ''))
    if (!given || !safeEqual(given, cfg.adminToken)) throw httpError(401, '管理员令牌无效')
  })

  // 生成卡密
  app.post('/admin/licenses', async (req) => {
    const b: any = req.body ?? {}
    const kind = b.kind === 'vip' ? 'vip' : b.kind === 'credits' ? 'credits' : null
    if (!kind) throw httpError(400, 'kind 必须为 credits 或 vip')
    const amount = int(b.amount, 'amount', { min: 1, max: 10_000_000 })
    const count = int(b.count, 'count', { min: 1, max: 1000, def: 1 })
    const batch = typeof b.batch === 'string' ? b.batch.slice(0, 64) : null
    const note = typeof b.note === 'string' ? b.note.slice(0, 200) : null
    const expiresAt = b.expiresInDays ? Date.now() + int(b.expiresInDays, 'expiresInDays', { min: 1, max: 3650 }) * 86400_000 : null
    const ins = db.prepare('INSERT OR IGNORE INTO licenses (code, kind, amount, batch, note, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
    const codes: string[] = []
    while (codes.length < count) {
      const code = genLicenseCode()
      if (ins.run(code, kind, amount, batch, note, Date.now(), expiresAt).changes) codes.push(code)
    }
    return { kind, amount, batch, expiresAt, codes }
  })

  app.get('/admin/licenses', async (req) => {
    const q: any = req.query ?? {}
    const rows = db.prepare(`SELECT * FROM licenses ${q.batch ? 'WHERE batch = ?' : ''} ORDER BY created_at DESC LIMIT ?`)
      .all(...(q.batch ? [q.batch, int(q.limit, 'limit', { min: 1, max: 1000, def: 100 })] : [int(q.limit, 'limit', { min: 1, max: 1000, def: 100 })]))
    return { items: rows }
  })

  // 查用户：q 模糊匹配手机号 / 邮箱 / 自定义账号
  app.get('/admin/users', async (req) => {
    const q: any = req.query ?? {}
    const limit = int(q.limit, 'limit', { min: 1, max: 500, def: 50 })
    const rows = (q.q
      ? db.prepare('SELECT * FROM users WHERE phone LIKE ? OR email LIKE ? OR username LIKE ? ORDER BY id DESC LIMIT ?').all(`%${q.q}%`, `%${q.q}%`, `%${q.q}%`, limit)
      : db.prepare('SELECT * FROM users ORDER BY id DESC LIMIT ?').all(limit)) as unknown as UserRow[]
    return { items: rows.map((u) => ({ ...publicUser(u, cfg), disabled: !!u.disabled })) }
  })

  app.get('/admin/users/:id', async (req) => {
    const id = int((req.params as any).id, 'id', { min: 1 })
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as unknown as UserRow | undefined
    if (!u) throw httpError(404, '用户不存在')
    return {
      user: { ...publicUser(u, cfg), disabled: !!u.disabled },
      devices: db.prepare('SELECT machine_id AS machineId, name, created_at AS createdAt, last_seen AS lastSeen FROM devices WHERE user_id = ?').all(id),
      ledger: billing.ledger(id, 100),
    }
  })

  // 调积分：delta 正为加，负为减
  app.post('/admin/users/:id/credits', async (req) => {
    const id = int((req.params as any).id, 'id', { min: 1 })
    if (!db.prepare('SELECT 1 FROM users WHERE id = ?').get(id)) throw httpError(404, '用户不存在')
    const delta = int((req.body as any)?.delta, 'delta', { min: -10_000_000, max: 10_000_000 })
    if (delta === 0) throw httpError(400, 'delta 不能为 0')
    const note = (req.body as any)?.note ? str((req.body as any).note, 'note', { max: 200 }) : '管理员调整'
    const row = billing.credit(id, delta, 'admin', note)
    return { balance: row.balance, entry: row }
  })

  // 修改设备上限 / 停用账号 / 解绑设备
  app.post('/admin/users/:id', async (req) => {
    const id = int((req.params as any).id, 'id', { min: 1 })
    const b: any = req.body ?? {}
    if (b.maxDevices !== undefined) db.prepare('UPDATE users SET max_devices = ? WHERE id = ?').run(int(b.maxDevices, 'maxDevices', { min: 1, max: 100 }), id)
    if (b.disabled !== undefined) db.prepare('UPDATE users SET disabled = ? WHERE id = ?').run(b.disabled ? 1 : 0, id)
    if (b.unbindMachineId) db.prepare('DELETE FROM devices WHERE user_id = ? AND machine_id = ?').run(id, String(b.unbindMachineId))
    if (b.resetDevices) db.prepare('DELETE FROM devices WHERE user_id = ?').run(id)
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(id) as unknown as UserRow | undefined
    if (!u) throw httpError(404, '用户不存在')
    return { user: { ...publicUser(u, cfg), disabled: !!u.disabled } }
  })
}
