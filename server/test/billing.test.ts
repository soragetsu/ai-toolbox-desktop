import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeApp, register, adminCredits, ADMIN } from './helpers'

test('卡密兑换：积分卡 / 会员卡，不可重复使用', async () => {
  const { app } = makeApp()
  const u = await register(app)
  const gen = await app.inject({ method: 'POST', url: '/admin/licenses', headers: { 'x-admin-token': ADMIN }, payload: { kind: 'credits', amount: 500, count: 2, batch: 'T1' } })
  assert.equal(gen.statusCode, 200)
  const [c1, c2] = gen.json().codes as string[]
  assert.match(c1, /^[A-Z2-9]{4}(-[A-Z2-9]{4}){3}$/)

  const r1 = await app.inject({ method: 'POST', url: '/v1/license/redeem', headers: u.auth, payload: { code: c1.toLowerCase() } })
  assert.equal(r1.statusCode, 200)
  assert.equal(r1.json().user.credits, 500)
  const again = await app.inject({ method: 'POST', url: '/v1/license/redeem', headers: u.auth, payload: { code: c1 } })
  assert.equal(again.statusCode, 409)
  const none = await app.inject({ method: 'POST', url: '/v1/license/redeem', headers: u.auth, payload: { code: 'AAAA-BBBB-CCCC-DDDD' } })
  assert.equal(none.statusCode, 404)

  // 另一个用户不能用已被使用的卡；但能用另一张
  const v = await register(app, 'b@example.com', 'machine-0009')
  assert.equal((await app.inject({ method: 'POST', url: '/v1/license/redeem', headers: v.auth, payload: { code: c1 } })).statusCode, 409)
  assert.equal((await app.inject({ method: 'POST', url: '/v1/license/redeem', headers: v.auth, payload: { code: c2 } })).json().user.credits, 500)

  const vip = await app.inject({ method: 'POST', url: '/admin/licenses', headers: { 'x-admin-token': ADMIN }, payload: { kind: 'vip', amount: 30 } })
  const rv = await app.inject({ method: 'POST', url: '/v1/license/redeem', headers: u.auth, payload: { code: vip.json().codes[0] } })
  assert.equal(rv.json().user.vip, true)
  assert.ok(rv.json().user.vipUntil > Date.now() + 29 * 86400_000)

  const ledger = await app.inject({ method: 'GET', url: '/v1/credits/ledger', headers: u.auth })
  assert.equal(ledger.json().balance, 500)
  assert.equal(ledger.json().items[0].kind, 'redeem')

  const users = await app.inject({ method: 'GET', url: '/admin/users?q=13800', headers: { 'x-admin-token': ADMIN } })
  assert.equal(users.json().items.length, 1)
  await app.close()
})

test('LLM 先扣后退：按实际 token 用量多退少补', async () => {
  const { app, calls } = makeApp((url) => {
    if (url.hostname === 'api.deepseek.com') return { json: { choices: [{ message: { role: 'assistant', content: 'hi' } }], usage: { total_tokens: 1500 } } }
    return { status: 404, json: {} }
  })
  const u = await register(app)
  await adminCredits(app, u.user.id, 100)
  // 预扣 ≈ (输入 + max_tokens 4000) / 1000 * 1 → 5；实际 1500 tokens → 2，退还 3
  const r = await app.inject({ method: 'POST', url: '/v1/llm/chat', headers: u.auth, payload: { model: 'deepseek-chat', max_tokens: 4000, messages: [{ role: 'user', content: '你好' }] } })
  assert.equal(r.statusCode, 200)
  assert.equal(r.json().choices[0].message.content, 'hi')
  assert.equal(r.headers['x-credits-balance'], '98')
  assert.equal(calls[0].init.headers.authorization, 'Bearer sk-test') // Key 只存在服务端
  assert.equal(calls[0].body.stream, false)

  const items = (await app.inject({ method: 'GET', url: '/v1/credits/ledger', headers: u.auth })).json().items
  const charge = items.find((i: any) => i.kind === 'charge')
  const refund = items.find((i: any) => i.kind === 'refund')
  assert.equal(charge.delta, -5)
  assert.equal(refund.delta, 3)
  assert.equal(refund.ref_id, charge.id)
  await app.close()
})

test('上游失败自动全额退还', async () => {
  const { app } = makeApp(() => ({ status: 500, json: { error: 'boom' } }))
  const u = await register(app)
  await adminCredits(app, u.user.id, 50)
  const r = await app.inject({ method: 'POST', url: '/v1/llm/chat', headers: u.auth, payload: { messages: [{ role: 'user', content: 'x' }] } })
  assert.equal(r.statusCode, 502)
  const img = await app.inject({ method: 'POST', url: '/v1/image/generate', headers: u.auth, payload: { prompt: 'cat' } })
  assert.equal(img.statusCode, 502)
  const l = (await app.inject({ method: 'GET', url: '/v1/credits/ledger', headers: u.auth })).json()
  assert.equal(l.balance, 50)
  assert.equal(l.items.filter((i: any) => i.kind === 'refund').length, 2)
  await app.close()
})

test('按次计费与余额不足', async () => {
  const { app, calls } = makeApp((url) => (url.hostname === 'img.example' ? { json: { images: ['a.png'] } } : { status: 404, json: {} }))
  const u = await register(app)
  await adminCredits(app, u.user.id, 15)
  const ok = await app.inject({ method: 'POST', url: '/v1/image/generate', headers: u.auth, payload: { prompt: 'cat' } })
  assert.equal(ok.statusCode, 200)
  assert.equal(ok.headers['x-credits-balance'], '5')
  const poor = await app.inject({ method: 'POST', url: '/v1/image/generate', headers: u.auth, payload: { prompt: 'dog' } })
  assert.equal(poor.statusCode, 402)
  assert.equal(calls.length, 1) // 余额不足时不调用上游
  const video = await app.inject({ method: 'POST', url: '/v1/video/generate', headers: u.auth, payload: {} })
  assert.equal(video.statusCode, 503) // 未配置时不扣费
  assert.equal((await app.inject({ method: 'GET', url: '/v1/me', headers: u.auth })).json().credits, 5)
  await app.close()
})

test('读图：带图请求按固定 token 估算，不随 base64 长度增长', async () => {
  const { estimateChatTokens, countImages, IMAGE_TOKENS } = await import('../src/billing')
  const body = (len: number) => ({ max_tokens: 100, messages: [{ role: 'user', content: [{ type: 'text', text: '看图' }, { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${'A'.repeat(len)}` } }, { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${'B'.repeat(len)}` } }] }] })
  const small = estimateChatTokens(body(1000), {})
  const big = estimateChatTokens(body(2_000_000), {})
  assert.equal(countImages(body(10)), 2)
  assert.equal(small.input, big.input)
  assert.ok(big.input >= 2 * IMAGE_TOKENS && big.input < 2 * IMAGE_TOKENS + 100, String(big.input))
})

test('读图：按账号 24 小时限次，超出返回 429 中文提示；纯文本不受限；请求体放宽到数 MB', async () => {
  const { app, calls } = makeApp(() => ({ json: { choices: [{ message: { role: 'assistant', content: '{}' } }], usage: { prompt_tokens: 1200, completion_tokens: 50, total_tokens: 1250 } } }), { visionDailyLimit: 2 })
  const u = await register(app)
  await adminCredits(app, u.user.id, 1000)
  const img = { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${'A'.repeat(3_000_000)}` } }
  const payload = { model: 'deepseek-flash', max_tokens: 200, messages: [{ role: 'user', content: [{ type: 'text', text: '看图' }, img] }] }
  for (let k = 0; k < 2; k++) assert.equal((await app.inject({ method: 'POST', url: '/v1/llm/chat', headers: u.auth, payload })).statusCode, 200)
  const over = await app.inject({ method: 'POST', url: '/v1/llm/chat', headers: u.auth, payload })
  assert.equal(over.statusCode, 429)
  assert.match(JSON.stringify(over.json()), /读图次数已达上限（2 次/)
  assert.equal(calls.length, 2) // 超限不转发上游
  assert.equal((await app.inject({ method: 'POST', url: '/v1/llm/chat', headers: u.auth, payload: { max_tokens: 50, messages: [{ role: 'user', content: '纯文本' }] } })).statusCode, 200)
  await app.close()
})
