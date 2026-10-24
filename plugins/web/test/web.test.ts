/** web.search / web.fetch：参数校验、结果精简、自用 Key 直连（mock fetch）、云端中转（mock cloudFetch）、报价。全部离线 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { PluginContext } from '@toolbox/plugin-sdk'
import plugin, { checkQuery, checkUrl, normalizeHits, searchRoute, webFetch, webSearch, SearchNotConfiguredError } from '../src/index'

type Call = { url: string; init: any; body: any }
const mockFetch = (handler: (url: string, body: any) => { status?: number; json: any }) => {
  const calls: Call[] = []
  const fn = (async (input: any, init: any = {}) => {
    const body = JSON.parse(init.body ?? '{}')
    calls.push({ url: String(input), init, body })
    const r = handler(String(input), body)
    return new Response(JSON.stringify(r.json), { status: r.status ?? 200, headers: { 'content-type': 'application/json' } })
  }) as typeof fetch
  return { fn, calls }
}
const ctxOf = (settings: Record<string, any>, extra: Partial<PluginContext> = {}): PluginContext => ({
  dataDir: '/tmp', settings, log: () => {}, progress: () => {},
  cloud: async () => { throw new Error('不应调用 ctx.cloud') }, ...extra,
})

const HITS = {
  results: [
    { title: '扫地机器人 爆款视频 拆解', url: 'https://a.example/1', snippet: '开场 3 秒…', summary: '长摘要', date: '2026-10-20T08:00:00Z', site_name: 'A站', rerank_score: 2.1 },
    { title: '重复链接', url: 'https://a.example/1', snippet: 'dup' },
    { title: '没有链接', url: '', snippet: 'x' },
    { title: '', url: 'https://b.example/2', summary: '只有 summary', authority: 3 },
  ],
}

test('参数校验', () => {
  assert.throws(() => checkQuery('  '), /不能为空/)
  assert.throws(() => checkQuery('字'.repeat(129)), /太长/)
  assert.equal(checkQuery(' 扫地机 '), '扫地机')
  assert.throws(() => checkUrl('file:///etc/passwd'), /http/)
  assert.throws(() => checkUrl('https://u:p@x.example/'), /用户名/)
  assert.throws(() => checkUrl('not a url'), /有效/)
  assert.equal(checkUrl('https://x.example/a b'), 'https://x.example/a%20b')
})

test('结果精简：去重、去空链接、只留必要字段', () => {
  const hits = normalizeHits(HITS, 5)
  assert.deepEqual(hits, [
    { title: '扫地机器人 爆款视频 拆解', url: 'https://a.example/1', snippet: '开场 3 秒…', date: '2026-10-20T08:00:00Z', site: 'A站' },
    { title: 'https://b.example/2', url: 'https://b.example/2', snippet: '只有 summary' },
  ])
  assert.equal(normalizeHits(HITS, 1).length, 1)
  assert.deepEqual(normalizeHits(null, 5), [])
})

test('路由：默认云端，office.search.mode=own 走自用', () => {
  assert.equal(searchRoute({}), 'cloud')
  assert.equal(searchRoute({ 'office.search': { mode: 'own' } }), 'own')
  assert.equal(searchRoute({ 'office.search': { mode: 'weird' } }), 'cloud')
})

test('自用 Key：直连 DeepSeek /v1/tools/search，带 Bearer；count 夹到 1–10', async () => {
  const m = mockFetch(() => ({ json: HITS }))
  const ctx = ctxOf({ 'office.search': { mode: 'own', apiKey: 'sk-own', baseUrl: 'https://ds.test/v1/' } })
  const r = await webSearch({ query: '扫地机 爆款', count: 99, question: '找 3 条扫地机爆款' }, ctx, { fetch: m.fn })
  assert.equal(r.route, 'own')
  assert.equal(r.results.length, 2)
  assert.equal(m.calls[0].url, 'https://ds.test/v1/tools/search')
  assert.equal(m.calls[0].init.headers.authorization, 'Bearer sk-own')
  assert.deepEqual(m.calls[0].body, { query: '扫地机 爆款', count: 10, need_content: false, ori_question: '找 3 条扫地机爆款' })
})

test('自用 Key：没填 Key / Key 无效 / 限流 给出可读错误', async () => {
  await assert.rejects(webSearch({ query: 'x' }, ctxOf({ 'office.search': { mode: 'own' } })), SearchNotConfiguredError)
  const bad = mockFetch(() => ({ status: 401, json: { error: { message: 'Invalid token.' } } }))
  await assert.rejects(webSearch({ query: 'x' }, ctxOf({ 'office.search': { mode: 'own', apiKey: 'k' } }), { fetch: bad.fn }), /Key 无效/)
  const busy = mockFetch(() => ({ status: 429, json: {} }))
  await assert.rejects(webSearch({ query: 'x' }, ctxOf({ 'office.search': { mode: 'own', apiKey: 'k' } }), { fetch: busy.fn }), /太频繁/)
})

test('云端：经 cloudFetch 调 /v1/tools/search；503 → 未开通', async () => {
  const seen: { path: string; body: any }[] = []
  const ctx = ctxOf({}, {
    cloudFetch: async (path, init) => {
      seen.push({ path, body: JSON.parse(String(init?.body)) })
      return new Response(JSON.stringify(HITS), { status: 200 })
    },
  })
  const r = await webSearch({ query: '扫地机' }, ctx)
  assert.equal(r.route, 'cloud')
  assert.equal(seen[0].path, '/v1/tools/search')
  assert.equal(seen[0].body.count, 5)
  const off = ctxOf({}, { cloudFetch: async () => new Response(JSON.stringify({ error: '服务端未配置 DEEPSEEK_API_KEY' }), { status: 503 }) })
  await assert.rejects(webSearch({ query: 'x' }, off), (e: any) => e instanceof SearchNotConfiguredError && /DEEPSEEK_API_KEY/.test(e.message))
})

test('云端：旧宿主没有 cloudFetch 时回退 ctx.cloud', async () => {
  const ctx = ctxOf({}, { cloud: async (path, body: any) => (assert.equal(path, '/v1/tools/fetch'), assert.equal(body.url, 'https://x.example/'), { title: 'T', content: '正文' }) })
  const r = await webFetch({ url: 'https://x.example/' }, ctx)
  assert.deepEqual(r, { url: 'https://x.example/', title: 'T', content: '正文', chars: 2, truncated: false, route: 'cloud' })
})

test('web.fetch：正文截断、404 提示', async () => {
  const m = mockFetch(() => ({ json: { title: '标题', content: '字'.repeat(1000) } }))
  const ctx = ctxOf({ 'office.search': { mode: 'own', apiKey: 'k' } })
  const r = await webFetch({ url: 'https://x.example/', maxChars: 300 }, ctx, { fetch: m.fn })
  assert.equal(r.content.length, 300)
  assert.equal(r.chars, 1000)
  assert.ok(r.truncated)
  assert.equal(m.calls[0].url, 'https://api.deepseek.com/v1/tools/fetch')
  const nf = mockFetch(() => ({ status: 404, json: {} }))
  await assert.rejects(webFetch({ url: 'https://x.example/' }, ctx, { fetch: nf.fn }), /没有可读取的内容/)
})

test('报价：积分 0，云端写「云端 · 暂不计费」；积分为 0 期间不标审批', () => {
  const search = plugin.tools.find((t) => t.name === 'web.search')!
  const fetchTool = plugin.tools.find((t) => t.name === 'web.fetch')!
  assert.deepEqual(search.estimate!({ query: 'x' }, 'cloud'), {
    items: [{ tool: 'web.search', route: 'cloud', credits: 0, calls: 1, note: '云端 · 暂不计费' }], totalCredits: 0, ownCalls: 0, cloudCalls: 1,
  })
  assert.equal(fetchTool.estimate!({ url: 'x' }, 'own').items[0].note, '自用 API · 不扣积分')
  assert.ok(!search.requiresApproval && !fetchTool.requiresApproval)
})
