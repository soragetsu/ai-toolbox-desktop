import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { createMockGrsai } from '../src/mock-grsai'
import { grsaiImageBody, grsaiVideoBody } from '../src/grsai'
import type { Config } from '../src/config'
import { makeApp, register, adminCredits } from './helpers'

// 真实 HTTP 的 Mock grsai（与 pnpm mock 同一实现），生成耗时 150ms
const mock = createMockGrsai({ key: 'sk-grsai-test', durationMs: 150 })
await new Promise<void>((r) => mock.server.listen(0, '127.0.0.1', r))
const GRSAI = `http://127.0.0.1:${(mock.server.address() as AddressInfo).port}`
after(() => mock.server.close())

const grsaiApp = (over: Partial<Config> = {}) =>
  makeApp(undefined, { fetch: globalThis.fetch, grsaiApiKey: 'sk-grsai-test', grsaiBaseUrl: GRSAI, ...over })
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const balance = async (app: any, auth: any) => (await app.inject({ method: 'GET', url: '/v1/credits/ledger', headers: auth })).json()

async function poll(app: any, auth: any, url: string, taskId: string) {
  for (let i = 0; i < 50; i++) {
    const r = await app.inject({ method: 'POST', url, headers: auth, payload: { taskId } })
    assert.equal(r.statusCode, 200, r.body)
    const s = r.json()
    if (s.status === 'succeeded' || s.status === 'failed') return s
    assert.ok(s.progress === undefined || (s.progress >= 0 && s.progress <= 1), `progress 应为 0~1：${s.progress}`)
    await sleep(40)
  }
  throw new Error('轮询超时')
}

test('grsai 字段映射：nano-banana / gpt-image vip 像素值 / agnes / minimax', () => {
  const b = grsaiImageBody({ prompt: '猫', negative: '水印', ratio: '3:4', size: '2K', images: ['data:image/png;base64,AAAA'] }, 'dataUrl')
  assert.deepEqual(b, { model: 'nano-banana-2', prompt: '猫\n\n负面提示词：水印', images: ['data:image/png;base64,AAAA'], aspectRatio: '3:4', imageSize: '2K' })
  assert.equal(grsaiImageBody({ prompt: 'x', model: 'nano-banana-fast', ratio: '7:3' }, 'dataUrl').aspectRatio, 'auto')
  const vip = grsaiImageBody({ prompt: 'x', model: 'gpt-image-2.5-flare', ratio: '16:9', size: '4K' }, 'base64')
  assert.equal(vip.aspectRatio, '3840x2160')
  assert.equal(vip.quality, 'medium')
  assert.equal(grsaiImageBody({ prompt: 'x', model: 'gpt-image-2', ratio: '1:1', images: ['data:image/png;base64,QQ=='] }, 'base64').images[0], 'QQ==')
  assert.throws(() => grsaiImageBody({ prompt: 'x', model: 'sd-xl' }, 'dataUrl'), /不支持/)

  const a = grsaiVideoBody({ prompt: 'x', ratio: '9:16', seconds: 30, image: 'https://a/b.png' }, 'dataUrl')
  assert.deepEqual(a.body, { model: 'agnes-video-2.5', prompt: 'x', aspectRatio: '9:16', resolution: '720p', duration: 12, images: ['https://a/b.png'] })
  const m = grsaiVideoBody({ prompt: 'x', model: 'minimax-h3', ratio: '9:16', seconds: 15, resolution: '1080p', seed: 7 }, 'dataUrl')
  assert.equal(m.body.aspectRatio, 'portrait')
  assert.equal(m.seconds, 10) // 1080p 最多 10 秒
  assert.equal(m.body.seed, 7)
  assert.equal(grsaiVideoBody({ prompt: 'x', model: 'minimax-h3', ratio: '1:1' }, 'dataUrl').body.aspectRatio, 'landscape')
})

test('grsai 生视频模式：文生 / 首帧 / 多图参考都映射到 images，旧客户端只传 image 不变', () => {
  const imgs = Array.from({ length: 12 }, (_, i) => `https://a/${i}.png`)
  const v = (req: Record<string, unknown>) => grsaiVideoBody({ prompt: 'x', ...req }, 'dataUrl').body.images
  assert.equal(v({ mode: 't2v', image: imgs[0], images: imgs }), undefined)
  assert.deepEqual(v({ mode: 'first', image: imgs[0], images: imgs.slice(1) }), [imgs[0]])
  assert.deepEqual(v({ mode: 'first', images: imgs.slice(3) }), [imgs[3]])
  assert.deepEqual(v({ mode: 'reference', images: imgs }), imgs.slice(0, 5)) // agnes 最多 5 张
  assert.deepEqual(v({ mode: 'reference', model: 'minimax-h3', image: imgs[0], images: imgs.slice(1) }), imgs.slice(0, 9)) // minimax 最多 9 张
  assert.deepEqual(v({ image: imgs[0] }), [imgs[0]])
  assert.deepEqual(v({ image: imgs[0], images: imgs.slice(1, 3) }), imgs.slice(0, 3))
  assert.deepEqual(grsaiVideoBody({ prompt: 'x', mode: 'reference', images: ['data:image/png;base64,QQ=='] }, 'base64').body.images, ['QQ=='])
  assert.throws(() => grsaiVideoBody({ prompt: 'x', mode: 'reference' }, 'dataUrl'), /缺少参考图/)
  assert.throws(() => grsaiVideoBody({ prompt: 'x', mode: 'first', images: [] }, 'dataUrl'), /缺少参考图/)
})

test('grsai 生图：按张预扣 → async 提交 → 轮询 → 返回结果地址', async () => {
  const { app } = grsaiApp()
  const u = await register(app)
  await adminCredits(app, u.user.id, 100)
  const before = mock.requests.length
  const big = 'data:image/png;base64,' + Buffer.alloc(3 * 1024 * 1024, 1).toString('base64') // 超过默认 2MB 请求体上限
  const r = await app.inject({ method: 'POST', url: '/v1/grsai/image/submit', headers: u.auth, payload: { prompt: '咖啡海报', model: 'nano-banana-pro', ratio: '3:4', count: 2, images: [big] } })
  assert.equal(r.statusCode, 200, r.body)
  assert.equal(r.json().count, 2)
  assert.equal(r.headers['x-credits-balance'], '92') // 2 张 × 4
  const sent = mock.requests.slice(before)
  assert.equal(sent.length, 2)
  assert.ok(sent.every((x) => x.path === '/v1/api/generate' && x.auth === 'Bearer sk-grsai-test')) // Key 只在服务端
  assert.equal(sent[0].body.replyType, 'async')
  assert.equal(sent[0].body.aspectRatio, '3:4')
  assert.equal(sent[0].body.images[0].length, big.length)

  const s = await poll(app, u.auth, '/v1/grsai/image/status', r.json().taskId)
  assert.equal(s.status, 'succeeded')
  assert.equal(s.urls.length, 2)
  assert.match(s.urls[0], /\/file\/.+\.png$/)
  assert.ok(mock.requests.some((x) => x.path.startsWith('/v1/api/result?id=')))
  assert.equal((await balance(app, u.auth)).balance, 92)

  // 他人不能查询
  const v = await register(app, 'other@example.com', 'machine-0002')
  assert.equal((await app.inject({ method: 'POST', url: '/v1/grsai/image/status', headers: v.auth, payload: { taskId: r.json().taskId } })).statusCode, 404)
  await app.close()
})

test('grsai 生图：生成失败按张退还，违规提交直接退还，按模型计价', async () => {
  const { app } = grsaiApp({ pricing: { ...(await import('../src/billing')).DEFAULT_PRICING, 'grsai.image:nano-banana-pro': { perCall: 10 } } })
  const u = await register(app)
  await adminCredits(app, u.user.id, 100)
  const r = await app.inject({ method: 'POST', url: '/v1/grsai/image/submit', headers: u.auth, payload: { prompt: 'FAIL', model: 'nano-banana-pro', count: 3 } })
  assert.equal(r.statusCode, 200, r.body)
  assert.equal(r.headers['x-credits-balance'], '70')
  const s = await poll(app, u.auth, '/v1/grsai/image/status', r.json().taskId)
  assert.equal(s.status, 'failed')
  assert.match(s.error, /generate failed/)
  const l = await balance(app, u.auth)
  assert.equal(l.balance, 100)
  assert.equal(l.items.filter((i: any) => i.kind === 'refund').length, 3)

  const bad = await app.inject({ method: 'POST', url: '/v1/grsai/image/submit', headers: u.auth, payload: { prompt: 'VIOLATION', count: 1 } })
  assert.equal(bad.statusCode, 422)
  assert.match(bad.json().error, /violation/)
  assert.equal((await balance(app, u.auth)).balance, 100)

  const poor = await register(app, 'poor@example.com', 'machine-0003')
  assert.equal((await app.inject({ method: 'POST', url: '/v1/grsai/image/submit', headers: poor.auth, payload: { prompt: 'x' } })).statusCode, 402)
  await app.close()
})

test('grsai 未配置返回 501；Key 错误返回 502 并退还', async () => {
  const off = grsaiApp({ grsaiApiKey: '' })
  const u = await register(off.app)
  assert.equal((await off.app.inject({ method: 'POST', url: '/v1/grsai/image/submit', headers: u.auth, payload: { prompt: 'x' } })).statusCode, 501)
  assert.equal((await off.app.inject({ method: 'POST', url: '/v1/video/submit', headers: u.auth, payload: { prompt: 'x' } })).statusCode, 501)
  await off.app.close()

  const wrong = grsaiApp({ grsaiApiKey: 'sk-wrong' })
  const w = await register(wrong.app)
  await adminCredits(wrong.app, w.user.id, 100)
  const r = await wrong.app.inject({ method: 'POST', url: '/v1/video/submit', headers: w.auth, payload: { prompt: 'x' } })
  assert.equal(r.statusCode, 502)
  assert.match(r.json().error, /401.*invalid api key/)
  assert.equal((await balance(wrong.app, w.auth)).balance, 100)
  await wrong.app.close()
})

test('grsai 生视频：/v1/video/submit + status（首帧、时长规整、失败退还）', async () => {
  const { app } = grsaiApp()
  const u = await register(app)
  await adminCredits(app, u.user.id, 200)
  const before = mock.requests.length
  const r = await app.inject({ method: 'POST', url: '/v1/video/submit', headers: u.auth, payload: { prompt: '产品旋转', image: 'data:image/png;base64,AAAA', seconds: 5, ratio: '9:16', model: 'minimax-h3', resolution: '768p' } })
  assert.equal(r.statusCode, 200, r.body)
  assert.deepEqual({ ...(r.json() as object), taskId: undefined }, { taskId: undefined, model: 'minimax-h3', seconds: 5, resolution: '768p' })
  assert.equal(r.headers['x-credits-balance'], '140')
  const sent = mock.requests.slice(before)[0].body
  assert.deepEqual([sent.aspectRatio, sent.duration, sent.images, sent.replyType], ['portrait', 5, ['data:image/png;base64,AAAA'], 'async'])
  const s = await poll(app, u.auth, '/v1/video/status', r.json().taskId)
  assert.equal(s.status, 'succeeded')
  assert.match(s.videoUrl, /\.mp4$/)

  // 多图参考：images 原样转发，计价与首帧相同
  const refs = ['data:image/png;base64,AAAA', 'data:image/png;base64,BBBB', 'https://x/c.png']
  const before2 = mock.requests.length
  const rr = await app.inject({ method: 'POST', url: '/v1/video/submit', headers: u.auth, payload: { prompt: '多图', mode: 'reference', images: refs, seconds: 5, ratio: '9:16', model: 'minimax-h3', resolution: '768p' } })
  assert.equal(rr.statusCode, 200, rr.body)
  assert.equal(rr.headers['x-credits-balance'], '80')
  assert.deepEqual(mock.requests.slice(before2)[0].body.images, refs)
  assert.equal((await poll(app, u.auth, '/v1/video/status', rr.json().taskId)).status, 'succeeded')
  // 缺图：400，不扣积分
  const bad = await app.inject({ method: 'POST', url: '/v1/video/submit', headers: u.auth, payload: { prompt: 'x', mode: 'reference' } })
  assert.equal(bad.statusCode, 400)
  assert.equal((await balance(app, u.auth)).balance, 80)

  const f = await app.inject({ method: 'POST', url: '/v1/video/submit', headers: u.auth, payload: { prompt: 'FAIL', seconds: 8 } })
  assert.equal(f.json().model, 'agnes-video-2.5')
  const fs = await poll(app, u.auth, '/v1/video/status', f.json().taskId)
  assert.equal(fs.status, 'failed')
  await poll(app, u.auth, '/v1/video/status', f.json().taskId) // 重复查询不重复退款
  const l = await balance(app, u.auth)
  assert.equal(l.balance, 80)
  assert.equal(l.items.filter((i: any) => i.kind === 'refund').length, 1)
  await app.close()
})
