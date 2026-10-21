/**
 * grsai 直连测试（设置里选「使用自己的 grsai Key」）：用 server 的 Mock grsai（server/src/mock-grsai.ts，按官方协议实现）
 * 跑通 生图 / 生视频 的 提交 → 轮询 → 下载 → meta.json，校验 Bearer Key、请求体映射、不经 ctx.cloud（离线体验模式可用）、
 * 错误提示（Key 无效、余额不足、违规、生成失败、连不上节点、未填 Key）、测试连接，以及与 server 字段映射的一致性。
 * 运行：pnpm --filter @toolbox/plugin-image test
 */
import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import plugin, { GrsaiDirectClient, grsaiBaseOf, listAssets } from '../src/index.ts'
import { generateImagesViaGrsai } from '../src/grsai.ts'
import { generateViaCloud } from '../src/video.ts'
import { grsaiImageBody, grsaiVideoBody } from '../src/grsai-direct.ts'
import { createMockGrsai } from '../../../server/src/mock-grsai.ts'

const root = join(tmpdir(), `toolbox-grsai-direct-test-${Date.now()}`)
mkdirSync(root, { recursive: true })
let pass = 0
const ok = async (name, fn) => { await fn(); pass++; console.log(`  ✓ ${name}`) }
const listen = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${server.address().port}`)))

const KEY = 'sk-own-test-key'
const mock = createMockGrsai({ key: KEY, durationMs: 120 })
const BASE = await listen(mock.server)

// 模拟余额不足 / 网关错误的节点
const broke = createServer((req, res) => {
  if (req.url.startsWith('/v1/api/generate')) { res.writeHead(402, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ code: -1, msg: 'insufficient balance' })) }
  res.writeHead(500); res.end('upstream error')
})
const BROKE = await listen(broke)

let cloudCalls = 0
const progress = []
const ctxWith = (grsai) => ({
  dataDir: root,
  settings: { 'image.grsai': grsai },
  log: () => {},
  progress: (taskId, value, note) => progress.push({ taskId, value, note }),
  // 离线体验模式：任何云端请求都会失败；直连不应该走到这里
  cloud: async () => { cloudCalls++; throw new Error('离线体验模式下不可用：该功能需要连接云端服务') },
})
const own = ctxWith({ mode: 'own', node: 'custom', baseUrl: BASE, apiKey: KEY })
const tool = (n) => plugin.tools.find((t) => t.name === n)
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const ref = join(root, '首帧.png')
writeFileSync(ref, PNG)
const gens = () => mock.requests.filter((r) => r.path === '/v1/api/generate')

console.log('▶ grsai 直连 · 生图')
await ok('节点地址：全球 / 国内 / 自定义', () => {
  assert.equal(grsaiBaseOf({ node: 'global' }), 'https://grsaiapi.com')
  assert.equal(grsaiBaseOf({ node: 'cn' }), 'https://grsai.dakka.com.cn')
  assert.equal(grsaiBaseOf({ node: 'custom', baseUrl: 'http://127.0.0.1:9703/' }), 'http://127.0.0.1:9703')
})
await ok('image.generate 直连：Bearer Key、请求体映射、轮询、下载、meta，不经 ctx.cloud', async () => {
  mock.requests.length = 0; progress.length = 0; cloudCalls = 0
  const r = await tool('image.generate').run({ prompt: '极简咖啡海报', negative: '水印', width: 896, height: 1152, count: 2, model: 'nano-banana-pro', size: '2K', images: [ref] }, own)
  assert.equal(cloudCalls, 0)
  const g = gens()
  assert.equal(g.length, 2)
  for (const x of g) assert.equal(x.auth, `Bearer ${KEY}`)
  const b = g[0].body
  assert.deepEqual([b.model, b.aspectRatio, b.imageSize, b.replyType], ['nano-banana-pro', '3:4', '2K', 'async'])
  assert.equal(b.prompt, '极简咖啡海报\n\n负面提示词：水印')
  assert.equal(b.images[0], `data:image/png;base64,${PNG.toString('base64')}`)
  assert.ok(mock.requests.some((x) => x.path.startsWith('/v1/api/result?id=')))
  assert.equal(r.images.length, 2)
  for (const p of r.images) assert.ok(existsSync(p))
  assert.match(r.images[0], /gi-[a-z0-9]+-[a-z0-9]+[\\/]image_1\.png$/)
  const meta = JSON.parse(readFileSync(join(r.images[0], '..', 'meta.json'), 'utf8'))
  assert.deepEqual([meta.provider, meta.channel, meta.model, meta.ratio, meta.count], ['grsai', 'own-key', 'nano-banana-pro', '3:4', 2])
  assert.ok(progress.every((p) => p.taskId === 'image'))
  assert.equal(progress.at(-1).value, 1)
  assert.ok((await listAssets(root, { kind: 'image' })).some((a) => a.meta?.channel === 'own-key'))
})
await ok('gpt-image-2.5-flare 按像素值与质量档位映射', async () => {
  mock.requests.length = 0
  await generateImagesViaGrsai({ prompt: '海报', model: 'gpt-image-2.5-flare', ratio: '16:9', size: '4K' }, own, () => {}, 20)
  const b = gens()[0].body
  assert.deepEqual([b.aspectRatio, b.quality], ['3840x2160', 'medium'])
})

console.log('▶ grsai 直连 · 生视频')
await ok('video 直连：首帧 data URL、时长 / 分辨率规整、下载 mp4、meta', async () => {
  mock.requests.length = 0; progress.length = 0; cloudCalls = 0
  const { file, meta } = await generateViaCloud({ prompt: '产品缓慢旋转', image: ref, seconds: 20, ratio: '9:16', model: 'minimax-h3', resolution: '1080p', seed: 7 }, own, (p, n) => progress.push({ value: p, note: n }), 20)
  assert.equal(cloudCalls, 0)
  const b = gens()[0].body
  assert.deepEqual([b.model, b.aspectRatio, b.resolution, b.duration, b.seed, b.replyType], ['minimax-h3', 'portrait', '1080p', 10, 7, 'async'])
  assert.match(b.images[0], /^data:image\/png;base64,/)
  assert.ok(existsSync(file))
  assert.match(file, /grsai-[a-z0-9]+-[a-z0-9]+[\\/]video\.mp4$/)
  assert.deepEqual([meta.provider, meta.channel, meta.model, meta.seconds, meta.resolution, meta.mode], ['grsai', 'own-key', 'minimax-h3', 10, '1080p', 'i2v'])
  assert.ok(progress.some((p) => p.note === 'grsai 生成中…'))
})
await ok('video.generate 工具默认模型走直连', async () => {
  mock.requests.length = 0
  const r = await tool('video.generate').run({ prompt: '海边日落', seconds: 5, ratio: '16:9', taskId: 'v-own' }, own)
  assert.equal(r.provider, 'grsai')
  assert.deepEqual([r.model, r.seconds, r.resolution], ['agnes-video-2.5', 5, '720p'])
  assert.equal(gens()[0].body.aspectRatio, '16:9')
  assert.ok(existsSync(r.videos[0]))
})

console.log('▶ grsai 直连 · 错误提示')
await ok('Key 无效：立即报错并提示去设置检查', async () => {
  const bad = ctxWith({ mode: 'own', node: 'custom', baseUrl: BASE, apiKey: 'sk-wrong' })
  await assert.rejects(generateImagesViaGrsai({ prompt: 'x' }, bad, () => {}, 20), /grsai API Key 无效或已失效.*设置 → 生图 \/ 生视频 · grsai/)
  await assert.rejects(generateViaCloud({ prompt: 'x' }, bad, () => {}, 20), /grsai API Key 无效/)
})
await ok('余额不足 / 违规 / 生成失败', async () => {
  const poor = ctxWith({ mode: 'own', node: 'custom', baseUrl: BROKE, apiKey: KEY })
  await assert.rejects(generateImagesViaGrsai({ prompt: 'x' }, poor, () => {}, 20), /grsai 账户余额不足/)
  await assert.rejects(generateViaCloud({ prompt: 'x' }, poor, () => {}, 20), /grsai 账户余额不足/)
  await assert.rejects(generateImagesViaGrsai({ prompt: 'VIOLATION' }, own, () => {}, 20), /内容违规：content violation/)
  await assert.rejects(generateViaCloud({ prompt: 'VIOLATION' }, own, () => {}, 20), /grsai 拒绝生成：内容违规/)
  await assert.rejects(generateImagesViaGrsai({ prompt: 'FAIL', count: 2 }, own, () => {}, 20), /grsai 生图失败：generate failed/)
  await assert.rejects(generateViaCloud({ prompt: 'FAIL' }, own, () => {}, 20), /grsai 生成失败：generate failed/)
})
await ok('连不上节点 / 未填 Key', async () => {
  const down = ctxWith({ mode: 'own', node: 'custom', baseUrl: 'http://127.0.0.1:9', apiKey: KEY })
  await assert.rejects(generateImagesViaGrsai({ prompt: 'x' }, down, () => {}, 20), /无法连接 grsai（http:\/\/127\.0\.0\.1:9）/)
  await assert.rejects(tool('image.generate').run({ prompt: 'x' }, ctxWith({ mode: 'own', node: 'global' })), /还没有填写 API Key/)
})
await ok('官方云端模式在离线体验下报错，并提示可改用自己的 Key', async () => {
  cloudCalls = 0
  await assert.rejects(tool('image.generate').run({ prompt: 'x' }, ctxWith({ mode: 'cloud', node: 'global' })), /离线体验模式.*改用自己的 grsai Key/)
  await assert.rejects(generateViaCloud({ prompt: 'x' }, ctxWith(undefined), () => {}, 20), /离线体验模式.*改用自己的 grsai Key/)
  assert.equal(cloudCalls, 2)
})
await ok('测试连接：Key 正确通过、错误 Key / 连不上失败', async () => {
  assert.deepEqual(await new GrsaiDirectClient(BASE, KEY).test(), { ok: true })
  const bad = await new GrsaiDirectClient(BASE, 'sk-wrong').test()
  assert.equal(bad.ok, false)
  assert.match(bad.error, /API Key 无效/)
  assert.match((await new GrsaiDirectClient('http://127.0.0.1:9', KEY).test()).error, /无法连接 grsai/)
  assert.match((await new GrsaiDirectClient(BROKE, KEY).test()).error, /grsai 接口错误 500/)
})

console.log('▶ 与 server 字段映射一致')
await ok('生图 / 生视频请求体与 server/src/grsai.ts 完全一致', async () => {
  const server = await import('../../../server/src/grsai.ts')
  const imgs = ['data:image/png;base64,AAAA', 'https://x/y.png']
  const imageCases = [
    { prompt: 'a' }, { prompt: 'a', negative: ' 水印 ', model: 'nano-banana-2', ratio: '1:8', size: '4K', images: imgs },
    { prompt: 'a', model: 'nano-banana-fast', ratio: '1:8' }, { prompt: 'a', model: 'nano-banana-pro', ratio: '7:3', size: '1K' },
    { prompt: 'a', model: 'gpt-image-2', ratio: '3:4' }, { prompt: 'a', model: 'gpt-image-2.5-flare', ratio: '9:21', size: '2K', quality: 'high' },
    { prompt: 'a', model: 'gpt-image-2.5-sunburst', ratio: 'auto', quality: 'max' }, { prompt: 'a', model: 'gpt-image-2-vip', ratio: '2:1', size: '4K', quality: 'high' },
  ]
  for (const fmt of ['dataUrl', 'base64']) {
    for (const c of imageCases) assert.deepEqual(grsaiImageBody(c, fmt), server.grsaiImageBody(c, fmt), JSON.stringify(c))
  }
  const videoCases = [
    { prompt: 'a' }, { prompt: 'a', negative: 'n', model: 'agnes-video-2.5', ratio: '21:9', seconds: 30, resolution: '2k', image: imgs[0], images: imgs, seed: 3 },
    { prompt: 'a', model: 'agnes-video-2.5', ratio: '2:3', seconds: 1, resolution: '4k' }, { prompt: 'a', model: 'minimax-h3', ratio: '3:4', seconds: 15, resolution: '1080p' },
    { prompt: 'a', model: 'minimax-h3', ratio: '1:1', seconds: 15, resolution: '768p', seed: 1.5, images: Array(12).fill(imgs[1]) },
    { prompt: 'a', mode: 't2v', image: imgs[0], images: imgs }, { prompt: 'a', mode: 'first', image: imgs[0], images: imgs },
    { prompt: 'a', mode: 'first', images: [imgs[1]] }, { prompt: 'a', mode: 'reference', images: Array(7).fill(imgs[0]) },
    { prompt: 'a', mode: 'reference', model: 'minimax-h3', image: imgs[1], images: Array(12).fill(imgs[0]) },
  ]
  for (const fmt of ['dataUrl', 'base64']) {
    for (const c of videoCases) assert.deepEqual(grsaiVideoBody(c, fmt), server.grsaiVideoBody(c, fmt), JSON.stringify(c))
  }
  assert.throws(() => grsaiImageBody({ prompt: 'a', model: 'sd-xl' }), /不支持的 grsai 生图模型/)
  assert.throws(() => grsaiVideoBody({ prompt: 'a', model: 'kling' }), /不支持的 grsai 视频模型/)
  for (const mode of ['first', 'reference']) {
    assert.throws(() => grsaiVideoBody({ prompt: 'a', mode }), /缺少参考图/)
    assert.throws(() => server.grsaiVideoBody({ prompt: 'a', mode }, 'dataUrl'), /缺少参考图/)
  }
})

mock.server.close()
broke.close()
rmSync(root, { recursive: true, force: true })
console.log(`\n全部通过：${pass} 项`)
