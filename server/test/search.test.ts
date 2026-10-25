import { test } from 'node:test'
import assert from 'node:assert/strict'
import { makeApp, register, adminCredits } from './helpers'
import { DEFAULT_PRICING } from '../src/billing'

const HITS = { results: [{ title: '扫地机爆款', url: 'https://a.example/1', snippet: '开场', rerank_score: 2.1 }] }

test('search：转发到 DeepSeek /v1/tools/search，带服务端 Key；默认单价 0 不记账', async () => {
  const { app, calls } = makeApp((url) => (url.pathname === '/v1/tools/search' ? { json: HITS } : { status: 404, json: {} }))
  const u = await register(app)
  const r = await app.inject({ method: 'POST', url: '/v1/tools/search', headers: u.auth, payload: { query: ' 扫地机 爆款 ', ori_question: '找 3 条' } })
  assert.equal(r.statusCode, 200, r.body)
  assert.deepEqual(r.json(), HITS)
  assert.equal(r.headers['x-credits-balance'], '0')
  assert.equal(calls[0].url, 'https://api.deepseek.com/v1/tools/search')
  assert.equal(calls[0].init.headers.authorization, 'Bearer sk-test')
  assert.deepEqual(calls[0].body, { query: '扫地机 爆款', count: 8, need_content: false, ori_question: '找 3 条' })
  const ledger = (await app.inject({ method: 'GET', url: '/v1/credits/ledger', headers: u.auth })).json()
  assert.equal((ledger.items ?? ledger).filter((x: any) => x.sku === 'web.search').length, 0)
  await app.close()
})

test('search：参数校验与未登录', async () => {
  const { app, calls } = makeApp(() => ({ json: HITS }))
  const u = await register(app)
  for (const payload of [{}, { query: '' }, { query: 'x'.repeat(129) }, { query: 'x', count: 0 }, { query: 'x', count: 51 }]) {
    const r = await app.inject({ method: 'POST', url: '/v1/tools/search', headers: u.auth, payload })
    assert.equal(r.statusCode, 400, JSON.stringify(payload))
  }
  assert.equal((await app.inject({ method: 'POST', url: '/v1/tools/search', payload: { query: 'x' } })).statusCode, 401)
  assert.equal(calls.length, 0)
  await app.close()
})

test('search：未配置 DEEPSEEK_API_KEY → 503', async () => {
  const { app, calls } = makeApp(() => ({ json: HITS }), { deepseekKey: '' })
  const u = await register(app)
  const r = await app.inject({ method: 'POST', url: '/v1/tools/search', headers: u.auth, payload: { query: 'x' } })
  assert.equal(r.statusCode, 503)
  assert.match(r.json().error, /DEEPSEEK_API_KEY/)
  assert.equal(calls.length, 0)
  await app.close()
})

test('search / fetch：有单价时先扣后调，上游失败 / 空结果退还，成功不退', async () => {
  let mode: 'ok' | 'empty' | 'fail' | '429' = 'ok'
  const pricing = { ...DEFAULT_PRICING, 'web.search': { perCall: 2 }, 'web.fetch': { perCall: 3 } }
  const { app } = makeApp((url) => {
    if (mode === 'fail') return { status: 500, json: { error: 'boom' } }
    if (mode === '429') return { status: 429, json: {} }
    if (url.pathname.endsWith('/fetch')) return mode === 'empty' ? { json: { title: '', content: '' } } : { json: { title: 'T', content: '# 正文' } }
    return { json: mode === 'empty' ? { results: [] } : HITS }
  }, { pricing })
  const u = await register(app)
  await adminCredits(app, u.user.id, 10)
  const call = (path: string, payload: object) => app.inject({ method: 'POST', url: path, headers: u.auth, payload })
  let r = await call('/v1/tools/search', { query: 'x' })
  assert.equal(r.statusCode, 200)
  assert.equal(r.headers['x-credits-balance'], '8')
  mode = 'empty'
  r = await call('/v1/tools/search', { query: 'x' })
  assert.deepEqual(r.json(), { results: [] })
  assert.equal(r.headers['x-credits-balance'], '8', '空结果退还')
  mode = 'fail'
  r = await call('/v1/tools/search', { query: 'x' })
  assert.equal(r.statusCode, 502)
  mode = '429'
  r = await call('/v1/tools/fetch', { url: 'https://x.example/' })
  assert.equal(r.statusCode, 429)
  mode = 'ok'
  r = await call('/v1/tools/fetch', { url: 'https://x.example/' })
  assert.deepEqual(r.json(), { title: 'T', content: '# 正文' })
  assert.equal(r.headers['x-credits-balance'], '5')
  mode = 'empty'
  r = await call('/v1/tools/fetch', { url: 'https://x.example/' })
  assert.equal(r.headers['x-credits-balance'], '5', '空正文退还')
  const bal = (await app.inject({ method: 'GET', url: '/v1/credits/ledger', headers: u.auth })).json()
  assert.ok(JSON.stringify(bal).includes('空结果自动退还'))
  await app.close()
})

test('search：积分不足 → 402，不请求上游', async () => {
  const pricing = { ...DEFAULT_PRICING, 'web.search': { perCall: 2 } }
  const { app, calls } = makeApp(() => ({ json: HITS }), { pricing })
  const u = await register(app)
  const r = await app.inject({ method: 'POST', url: '/v1/tools/search', headers: u.auth, payload: { query: 'x' } })
  assert.equal(r.statusCode, 402)
  assert.equal(calls.length, 0)
  await app.close()
})

test('fetch：只接受 http / https，不带账号密码；404 透传为可读提示', async () => {
  const { app, calls } = makeApp(() => ({ status: 404, json: {} }))
  const u = await register(app)
  for (const url of ['file:///etc/passwd', 'https://a:b@x.example/', 'nope']) {
    const r = await app.inject({ method: 'POST', url: '/v1/tools/fetch', headers: u.auth, payload: { url } })
    assert.equal(r.statusCode, 400, url)
  }
  assert.equal(calls.length, 0)
  const r = await app.inject({ method: 'POST', url: '/v1/tools/fetch', headers: u.auth, payload: { url: 'https://x.example/missing' } })
  assert.equal(r.statusCode, 404)
  assert.match(r.json().error, /没有可读取的内容/)
  await app.close()
})

test('DEEPSEEK_TOOLS_URL：默认由 DEEPSEEK_BASE_URL 推出（去掉结尾 /v1），也可单独指定', async () => {
  const { loadConfig } = await import('../src/config')
  assert.equal(loadConfig({}).deepseekToolsUrl, 'https://api.deepseek.com/v1/tools')
  assert.equal(loadConfig({ DEEPSEEK_BASE_URL: 'http://127.0.0.1:9701/v1/' }).deepseekToolsUrl, 'http://127.0.0.1:9701/v1/tools')
  assert.equal(loadConfig({ DEEPSEEK_TOOLS_URL: 'https://proxy.test/tools/' }).deepseekToolsUrl, 'https://proxy.test/tools')
})
