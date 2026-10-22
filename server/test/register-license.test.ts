import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadConfig } from '../src/config'
import { tx } from '../src/db'
import { makeApp, register, ADMIN } from './helpers'

type App = ReturnType<typeof makeApp>['app']
const JWT = 'test-secret-test-secret-test-secret'

async function genCodes(app: App, body: Record<string, unknown>) {
  const r = await app.inject({ method: 'POST', url: '/admin/licenses', headers: { 'x-admin-token': ADMIN }, payload: body })
  assert.equal(r.statusCode, 200, r.body)
  return r.json().codes as string[]
}

const reg = (app: App, payload: Record<string, unknown>, remoteAddress = '10.0.0.1') =>
  app.inject({ method: 'POST', url: '/v1/auth/register', remoteAddress, payload: { password: 'password123', machineId: 'machine-0001', ...payload } })

const count = (app: App, sql: string, ...args: any[]) => (app.ctx.db.prepare(sql).get(...args) as { n: number }).n
const users = (app: App) => count(app, 'SELECT COUNT(*) AS n FROM users')
const devices = (app: App) => count(app, 'SELECT COUNT(*) AS n FROM devices')
const redeemedBy = (app: App, code: string) => (app.ctx.db.prepare('SELECT redeemed_by FROM licenses WHERE code = ?').get(code) as { redeemed_by: number | null }).redeemed_by

test('配置：生产环境默认开启卡密注册，显式 0 / 1 生效，非生产默认关闭', () => {
  const prod = { NODE_ENV: 'production', JWT_SECRET: JWT }
  assert.equal(loadConfig(prod).requireLicenseToRegister, true)
  assert.equal(loadConfig({ ...prod, REQUIRE_LICENSE_TO_REGISTER: '0' }).requireLicenseToRegister, false)
  assert.equal(loadConfig({ ...prod, REQUIRE_LICENSE_TO_REGISTER: '1' }).requireLicenseToRegister, true)
  assert.equal(loadConfig({ JWT_SECRET: JWT }).requireLicenseToRegister, false)
  assert.equal(loadConfig({ NODE_ENV: 'development', JWT_SECRET: JWT }).requireLicenseToRegister, false)
  assert.equal(loadConfig({ JWT_SECRET: JWT, REQUIRE_LICENSE_TO_REGISTER: '1' }).requireLicenseToRegister, true)
})

test('tx 可重入：外层事务内调用 billing.credit，外层抛错后积分与流水一并回滚', async () => {
  const { app } = makeApp()
  const { user } = await register(app)
  const { db, billing } = app.ctx
  assert.throws(() => tx(db, () => {
    billing.credit(user.id, 100, 'admin')
    assert.equal(billing.balance(user.id), 100)
    throw new Error('boom')
  }), /boom/)
  assert.equal(db.isTransaction, false)
  assert.equal(billing.balance(user.id), 0)
  assert.equal(count(app, 'SELECT COUNT(*) AS n FROM credit_ledger WHERE user_id = ?', user.id), 0)
  // 外层正常提交时嵌套写入生效
  tx(db, () => billing.credit(user.id, 5, 'admin'))
  assert.equal(billing.balance(user.id), 5)
  await app.close()
})

test('/health 返回 requireLicenseToRegister', async () => {
  for (const flag of [false, true]) {
    const { app } = makeApp(undefined, { requireLicenseToRegister: flag })
    const r = await app.inject({ method: 'GET', url: '/health' })
    assert.deepEqual(r.json(), { ok: true, requireLicenseToRegister: flag })
    await app.close()
  }
})

test('开关关闭：不带卡密可注册；带有效卡密一次到账；带无效卡密失败且不建用户', async () => {
  const { app } = makeApp()
  assert.equal((await reg(app, { account: '13800138001' })).statusCode, 200)

  const [code] = await genCodes(app, { kind: 'credits', amount: 300 })
  const ok = await reg(app, { account: '13800138002', machineId: 'machine-0002', code: ` ${code.toLowerCase()} ` })
  assert.equal(ok.statusCode, 200, ok.body)
  assert.equal(ok.json().user.credits, 300)

  const bad = await reg(app, { account: '13800138003', machineId: 'machine-0003', code: 'AAAA-BBBB-CCCC-DDDD' })
  assert.equal(bad.statusCode, 404)
  assert.equal(bad.json().error, '卡密不存在')
  assert.equal(users(app), 2)
  await app.close()
})

test('开关开启：无卡密 400，不建用户', async () => {
  const { app } = makeApp(undefined, { requireLicenseToRegister: true })
  for (const code of [undefined, '', '   ']) {
    const r = await reg(app, { account: '13800138000', code })
    assert.equal(r.statusCode, 400)
    assert.equal(r.json().error, '注册需要卡密')
  }
  assert.equal(users(app), 0)
  await app.close()
})

test('开关开启：卡密不存在 / 已用 / 已过期 → 404 / 409 / 410，不建用户、不绑设备', async () => {
  const { app } = makeApp(undefined, { requireLicenseToRegister: true })
  const [used] = await genCodes(app, { kind: 'credits', amount: 10 })
  const [expired] = await genCodes(app, { kind: 'credits', amount: 10, expiresInDays: 1 })
  app.ctx.db.prepare('UPDATE licenses SET expires_at = ? WHERE code = ?').run(Date.now() - 1000, expired)
  assert.equal((await reg(app, { account: '13800138000', code: used })).statusCode, 200)
  assert.equal(users(app), 1)
  assert.equal(devices(app), 1)

  const cases: [string, number, string][] = [
    ['AAAA-BBBB-CCCC-DDDD', 404, '卡密不存在'],
    [used, 409, '卡密已被使用'],
    [expired, 410, '卡密已过期'],
  ]
  for (const [code, status, error] of cases) {
    const r = await reg(app, { account: 'new@example.com', machineId: 'machine-0009', code }, '10.0.1.1')
    assert.equal(r.statusCode, status)
    assert.equal(r.json().error, error)
  }
  assert.equal(users(app), 1)
  assert.equal(devices(app), 1)
  assert.equal(redeemedBy(app, expired), null)
  await app.close()
})

test('开关开启：账号已存在且带有效卡密 → 409「该账号已注册」，卡密仍未被占用', async () => {
  const { app } = makeApp(undefined, { requireLicenseToRegister: true })
  const [c1, c2] = await genCodes(app, { kind: 'credits', amount: 10, count: 2 })
  assert.equal((await reg(app, { account: 'a@example.com', code: c1 })).statusCode, 200)
  const r = await reg(app, { account: 'A@example.com', code: c2 })
  assert.equal(r.statusCode, 409)
  assert.equal(r.json().error, '该账号已注册，请直接登录')
  assert.equal(redeemedBy(app, c2), null)
  await app.close()
})

test('开关开启：积分卡到账、流水为 redeem；会员卡 vip_until 正确；redeemed_by 为新用户', async () => {
  const { app } = makeApp(undefined, { requireLicenseToRegister: true, signupBonus: 7 })
  const [credits] = await genCodes(app, { kind: 'credits', amount: 500 })
  const [vip] = await genCodes(app, { kind: 'vip', amount: 30 })

  const r1 = await reg(app, { account: '13800138001', code: credits })
  assert.equal(r1.statusCode, 200, r1.body)
  const u1 = r1.json().user
  assert.equal(u1.credits, 507)
  assert.equal(redeemedBy(app, credits), u1.id)
  const kinds = app.ctx.db.prepare('SELECT kind, delta FROM credit_ledger WHERE user_id = ? ORDER BY id').all(u1.id) as { kind: string; delta: number }[]
  assert.deepEqual(kinds.map((x) => ({ ...x })), [{ kind: 'redeem', delta: 500 }, { kind: 'bonus', delta: 7 }])
  const me = await app.inject({ method: 'GET', url: '/v1/me', headers: { authorization: `Bearer ${r1.json().token}` } })
  assert.equal(me.json().credits, 507)

  const before = Date.now()
  const r2 = await reg(app, { account: '13800138002', machineId: 'machine-0002', code: vip })
  assert.equal(r2.statusCode, 200, r2.body)
  const u2 = r2.json().user
  assert.equal(u2.vip, true)
  assert.ok(u2.vipUntil >= before + 30 * 86400_000 && u2.vipUntil <= Date.now() + 30 * 86400_000)
  assert.equal(u2.credits, 7)
  assert.equal(redeemedBy(app, vip), u2.id)
  await app.close()
})

test('开关开启：绑定设备失败时用户与卡密一并回滚', async () => {
  const { app } = makeApp(undefined, { requireLicenseToRegister: true, maxDevices: 0, signupBonus: 5 })
  const [code] = await genCodes(app, { kind: 'credits', amount: 100 })
  const r = await reg(app, { account: '13800138000', code })
  assert.equal(r.statusCode, 403)
  assert.equal(users(app), 0)
  assert.equal(devices(app), 0)
  assert.equal(redeemedBy(app, code), null)
  assert.equal(count(app, 'SELECT COUNT(*) AS n FROM credit_ledger'), 0)
  await app.close()
})

test('同一张卡密注册两个账号：第一次成功，第二次 409 且第二个账号不存在', async () => {
  const { app } = makeApp(undefined, { requireLicenseToRegister: true })
  const [code] = await genCodes(app, { kind: 'credits', amount: 100 })
  assert.equal((await reg(app, { account: '13800138001', code })).statusCode, 200)
  const r = await reg(app, { account: '13800138002', machineId: 'machine-0002', code })
  assert.equal(r.statusCode, 409)
  assert.equal(r.json().error, '卡密已被使用')
  assert.equal(count(app, 'SELECT COUNT(*) AS n FROM users WHERE phone = ?', '13800138002'), 0)
  await app.close()
})

test('限流：同一 IP 连续 10 次无效卡密后返回 429，其他 IP 不受影响', async () => {
  const { app } = makeApp(undefined, { requireLicenseToRegister: true })
  const ip = '10.9.9.9'
  for (let i = 0; i < 10; i++) {
    const r = await reg(app, { account: '13800138000', code: `XXXX-XXXX-XXXX-${String(i).padStart(4, '0')}` }, ip)
    assert.equal(r.statusCode, 404)
  }
  const [code] = await genCodes(app, { kind: 'credits', amount: 1 })
  const blocked = await reg(app, { account: '13800138000', code }, ip)
  assert.equal(blocked.statusCode, 429)
  assert.equal(blocked.json().error, '尝试次数过多，请 15 分钟后再试')
  assert.equal(redeemedBy(app, code), null)
  assert.equal((await reg(app, { account: '13800138000', code }, '10.9.9.10')).statusCode, 200)
  await app.close()
})

test('/v1/license/redeem 抽函数后行为不变', async () => {
  const { app } = makeApp()
  const { auth, user } = await register(app)
  const [credits, vip] = [...await genCodes(app, { kind: 'credits', amount: 200 }), ...await genCodes(app, { kind: 'vip', amount: 10 })]
  const r1 = await app.inject({ method: 'POST', url: '/v1/license/redeem', headers: auth, payload: { code: credits.toLowerCase() } })
  assert.equal(r1.statusCode, 200)
  assert.equal(r1.json().kind, 'credits')
  assert.equal(r1.json().amount, 200)
  assert.equal(r1.json().user.credits, 200)
  assert.equal(r1.headers['x-credits-balance'], '200')
  const r2 = await app.inject({ method: 'POST', url: '/v1/license/redeem', headers: auth, payload: { code: vip } })
  assert.equal(r2.json().user.vip, true)
  assert.equal(redeemedBy(app, vip), user.id)
  const again = await app.inject({ method: 'POST', url: '/v1/license/redeem', headers: auth, payload: { code: credits } })
  assert.equal(again.statusCode, 409)
  const missing = await app.inject({ method: 'POST', url: '/v1/license/redeem', headers: auth, payload: { code: 'AAAA-BBBB-CCCC-DDDD' } })
  assert.equal(missing.statusCode, 404)
  await app.close()
})
