import type { AppContext } from './context'
import { tx } from './db'
import { httpError } from './http'

export const normalizeLicenseCode = (raw: string) => raw.toUpperCase().replace(/\s/g, '')

/** 原子占用卡密并入账（积分 / 会员天数）；可在外层事务内调用，出错时随外层一起回滚 */
export function redeemLicense(ctx: AppContext, uid: number, rawCode: string): { kind: 'credits' | 'vip'; amount: number } {
  const { db, billing } = ctx
  const code = normalizeLicenseCode(rawCode)
  const now = Date.now()
  return tx(db, () => {
    const lic = db.prepare('SELECT * FROM licenses WHERE code = ?').get(code) as { kind: 'credits' | 'vip'; amount: number; redeemed_by: number | null; expires_at: number | null } | undefined
    if (!lic) throw httpError(404, '卡密不存在')
    if (lic.redeemed_by) throw httpError(409, '卡密已被使用')
    if (lic.expires_at && lic.expires_at < now) throw httpError(410, '卡密已过期')
    // 只有未兑换的才能被更新
    const r = db.prepare('UPDATE licenses SET redeemed_by = ?, redeemed_at = ? WHERE code = ? AND redeemed_by IS NULL').run(uid, now, code)
    if (r.changes === 0) throw httpError(409, '卡密已被使用')
    if (lic.kind === 'credits') {
      billing.credit(uid, lic.amount, 'redeem', `卡密 ${code.slice(0, 4)}****`)
    } else {
      const u = db.prepare('SELECT vip_until FROM users WHERE id = ?').get(uid) as { vip_until: number }
      db.prepare('UPDATE users SET vip_until = ? WHERE id = ?').run(Math.max(u.vip_until, now) + lic.amount * 86400_000, uid)
    }
    return { kind: lic.kind, amount: lic.amount }
  })
}
