import type { FastifyReply, FastifyRequest } from 'fastify'
import type { Billing } from './billing'
import type { Config } from './config'
import type { DB } from './db'
import type { DouyinService } from './douyin/service'
import { httpError } from './http'
import { verifyJwt } from './security'

export interface UserRow {
  id: number; phone: string | null; email: string | null; username: string | null; password_hash: string; credits: number; vip_until: number
  max_devices: number | null; disabled: number; created_at: number
}

export interface AppContext { cfg: Config; db: DB; billing: Billing; douyin: DouyinService }

declare module 'fastify' {
  interface FastifyRequest {
    user?: UserRow
    machineId?: string
    rawBody?: string
  }
}

export const publicUser = (u: UserRow, cfg: Config) => ({
  id: u.id, phone: u.phone, email: u.email, username: u.username, credits: u.credits, vipUntil: u.vip_until, vip: u.vip_until > Date.now(),
  maxDevices: u.max_devices ?? cfg.maxDevices, createdAt: u.created_at,
})

/** 校验 Bearer JWT，且该设备仍处于绑定状态（解绑设备即令其令牌失效） */
export function authHook(ctx: AppContext) {
  return async (req: FastifyRequest, _reply: FastifyReply) => {
    const token = (req.headers.authorization ?? '').replace(/^Bearer\s+/i, '')
    const p = token ? verifyJwt<{ sub: number; dev: string; typ?: string }>(token, ctx.cfg.jwtSecret) : null
    if (!p || p.typ !== 'access') throw httpError(401, '未登录或登录已过期')
    const u = ctx.db.prepare('SELECT * FROM users WHERE id = ?').get(p.sub) as unknown as UserRow | undefined
    if (!u || u.disabled) throw httpError(401, '账号不存在或已被停用')
    const dev = ctx.db.prepare('SELECT 1 FROM devices WHERE user_id = ? AND machine_id = ?').get(u.id, p.dev)
    if (!dev) throw httpError(401, '当前设备已解绑，请重新登录')
    ctx.db.prepare('UPDATE devices SET last_seen = ? WHERE user_id = ? AND machine_id = ?').run(Date.now(), u.id, p.dev)
    req.user = u
    req.machineId = p.dev
  }
}
