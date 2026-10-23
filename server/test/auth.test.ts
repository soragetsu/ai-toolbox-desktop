import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeApp, register, ADMIN } from './helpers'

test('注册 / 登录 / 获取个人信息', async () => {
  const { app } = makeApp()
  const reg = await register(app, 'Foo@Example.com')
  assert.equal(reg.user.email, 'foo@example.com')
  assert.equal(reg.user.credits, 0)

  const dup = await app.inject({ method: 'POST', url: '/v1/auth/register', payload: { account: 'foo@example.com', password: 'password123', machineId: 'machine-0001' } })
  assert.equal(dup.statusCode, 409)

  const bad = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { account: 'foo@example.com', password: 'wrong-pass', machineId: 'machine-0001' } })
  assert.equal(bad.statusCode, 401)

  const ok = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { account: 'foo@example.com', password: 'password123', machineId: 'machine-0001' } })
  assert.equal(ok.statusCode, 200)
  const me = await app.inject({ method: 'GET', url: '/v1/me', headers: { authorization: `Bearer ${ok.json().token}` } })
  assert.equal(me.statusCode, 200)
  assert.equal(me.json().user.email, 'foo@example.com')
  assert.equal(me.headers['x-credits-balance'], '0')

  // 手机号 +86 前缀归一化
  await register(app, '+86 139-0013-9000', 'machine-0002')
  const login = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { account: '13900139000', password: 'password123', machineId: 'machine-0002' } })
  assert.equal(login.statusCode, 200)
  await app.close()
})

test('密码以 scrypt 哈希存储，不保存明文', async () => {
  const { app } = makeApp()
  await register(app)
  const row = app.ctx.db.prepare('SELECT password_hash FROM users').get() as { password_hash: string }
  assert.match(row.password_hash, /^scrypt\$/)
  assert.ok(!row.password_hash.includes('password123'))
  await app.close()
})

test('设备绑定：超过上限拒绝登录，解绑后令牌失效', async () => {
  const { app } = makeApp()
  const a = await register(app, '13800000001', 'device-AAAA')
  const login = (m: string) => app.inject({ method: 'POST', url: '/v1/auth/login', payload: { account: '13800000001', password: 'password123', machineId: m } })
  const b = await login('device-BBBB')
  assert.equal(b.statusCode, 200)
  const c = await login('device-CCCC')
  assert.equal(c.statusCode, 403) // 上限 2 台

  const unbind = await app.inject({ method: 'POST', url: '/v1/devices/unbind', headers: a.auth, payload: { machineId: 'device-BBBB' } })
  assert.equal(unbind.json().ok, true)
  const me = await app.inject({ method: 'GET', url: '/v1/me', headers: { authorization: `Bearer ${b.json().token}` } })
  assert.equal(me.statusCode, 401)
  assert.equal((await login('device-CCCC')).statusCode, 200)

  // 管理员调大设备上限
  await app.inject({ method: 'POST', url: `/admin/users/${a.user.id}`, headers: { 'x-admin-token': ADMIN }, payload: { maxDevices: 3 } })
  assert.equal((await login('device-DDDD')).statusCode, 200)
  await app.close()
})

test('未授权请求被拒绝', async () => {
  const { app } = makeApp()
  for (const [method, url] of [['GET', '/v1/me'], ['POST', '/v1/llm/chat'], ['POST', '/v1/license/redeem'], ['POST', '/v1/douyin/events'], ['POST', '/v1/douyin/reply'], ['GET', '/v1/credits/ledger']] as const) {
    const r = await app.inject({ method, url, payload: method === 'POST' ? {} : undefined })
    assert.equal(r.statusCode, 401, `${method} ${url}`)
    const forged = await app.inject({ method, url, headers: { authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOjF9.forged' }, payload: method === 'POST' ? {} : undefined })
    assert.equal(forged.statusCode, 401, `forged ${method} ${url}`)
  }
  // 管理接口
  assert.equal((await app.inject({ method: 'GET', url: '/admin/users' })).statusCode, 401)
  assert.equal((await app.inject({ method: 'GET', url: '/admin/users', headers: { 'x-admin-token': 'nope' } })).statusCode, 401)
  // 普通用户令牌不能访问管理接口
  const u = await register(app)
  assert.equal((await app.inject({ method: 'POST', url: '/admin/licenses', headers: u.auth, payload: { kind: 'credits', amount: 1 } })).statusCode, 401)
  await app.close()
})

test('账号可以是自定义用户名（不限手机号 / 邮箱格式）', async () => {
  const { app } = makeApp()

  // 纯数字但不是 11 位手机号 → 用户名
  const a = await register(app, '935350622', 'machine-user-01')
  assert.equal(a.user.username, '935350622')
  assert.equal(a.user.phone, null)
  assert.equal(a.user.email, null)

  // 大小写归一 + 点 / 短横线
  const b = await register(app, 'Demo.User-1', 'machine-user-02')
  assert.equal(b.user.username, 'demo.user-1')
  const relogin = await app.inject({ method: 'POST', url: '/v1/auth/login', payload: { account: 'DEMO.USER-1', password: 'password123', machineId: 'machine-user-02' } })
  assert.equal(relogin.statusCode, 200)
  assert.equal(relogin.json().user.username, 'demo.user-1')

  // 重复注册（大小写不同也算同一个）
  const dup = await app.inject({ method: 'POST', url: '/v1/auth/register', payload: { account: 'demo.user-1', password: 'password123', machineId: 'machine-user-03' } })
  assert.equal(dup.statusCode, 409)

  // 11 位手机号仍然进 phone 列，不影响既有用户
  const phoneUser = await register(app, '13800138000', 'machine-user-04')
  assert.equal(phoneUser.user.phone, '13800138000')
  assert.equal(phoneUser.user.username, null)

  // 太短 / 非法字符 → 400
  for (const bad of ['ab', 'has space', '斜杠/不行']) {
    const r = await app.inject({ method: 'POST', url: '/v1/auth/register', payload: { account: bad, password: 'password123', machineId: 'machine-user-05' } })
    assert.equal(r.statusCode, 400, bad)
  }

  // 管理员可以按用户名搜到
  const found = await app.inject({ method: 'GET', url: '/admin/users?q=9353', headers: { 'x-admin-token': ADMIN } })
  assert.equal(found.json().items.length, 1)
  assert.equal(found.json().items[0].username, '935350622')
  await app.close()
})

test('未设置 ADMIN_TOKEN 时管理接口关闭', async () => {
  const { app } = makeApp(undefined, { adminToken: '' })
  const r = await app.inject({ method: 'GET', url: '/admin/users', headers: { 'x-admin-token': '' } })
  assert.equal(r.statusCode, 403)
  await app.close()
})
