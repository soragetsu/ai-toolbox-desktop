/**
 * grsai 通道测试（默认生图 / 生视频）：模拟 server 中转接口（/v1/grsai/image/* 与 /v1/video/*）和 grsai 结果文件地址，
 * 校验提交参数（模型、比例、参考图 / 首帧 data URL）、进度上报、下载到 dataDir/assets/<任务ID>/ 与 meta.json、
 * 素材库列出、失败报错、默认通道选择。不需要 ffmpeg / 显卡。
 * 运行：pnpm --filter @toolbox/plugin-image test
 */
import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import plugin, { listAssets, ratioOf, GRSAI_VIDEO_MODELS } from '../src/index.ts'

const root = join(tmpdir(), `toolbox-grsai-test-${Date.now()}`)
mkdirSync(root, { recursive: true })
let pass = 0
const ok = async (name, fn) => { await fn(); pass++; console.log(`  ✓ ${name}`) }

// grsai 结果文件（临时 URL）
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const files = createServer((req, res) => {
  if (req.url.endsWith('.png')) { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(PNG) }
  if (req.url.startsWith('/noext/')) { res.writeHead(200, { 'content-type': 'image/webp' }); return res.end(PNG) }
  if (req.url.endsWith('.mp4')) { res.writeHead(200, { 'content-type': 'video/mp4' }); return res.end(Buffer.from('fake-mp4')) }
  res.writeHead(404); res.end()
})
await new Promise((r) => files.listen(0, '127.0.0.1', r))
const FILES = `http://127.0.0.1:${files.address().port}`

// 模拟 server 中转：第 1 次查询 running，第 2 次出结果；prompt 含 FAIL 则失败
let calls = []
const polls = new Map()
const cloud = async (path, body) => {
  calls.push({ path, body })
  if (path === '/v1/grsai/image/submit') {
    const id = `gi-${calls.length}`
    polls.set(id, { n: 0, body })
    return { taskId: id, model: body.model, count: body.count }
  }
  if (path === '/v1/grsai/image/status') {
    const t = polls.get(body.taskId)
    if (!t) throw new Error('云端错误 404: {"error":"任务不存在"}')
    if (t.n++ < 1) return { status: 'running', progress: 0.4, urls: [], done: 0, total: t.body.count }
    if (t.body.prompt.includes('FAIL')) return { status: 'failed', error: 'generate failed', urls: [], done: t.body.count, total: t.body.count }
    const urls = Array.from({ length: t.body.count }, (_, i) => (i === 1 ? `${FILES}/noext/${i}` : `${FILES}/r/${body.taskId}_${i}.png`))
    return { status: 'succeeded', progress: 1, urls, done: t.body.count, total: t.body.count }
  }
  if (path === '/v1/video/submit') {
    const id = `grsai-v${calls.length}`
    polls.set(id, { n: 0, body })
    return { taskId: id, model: body.model, seconds: Math.max(4, body.seconds), resolution: body.resolution ?? '720p' }
  }
  if (path === '/v1/video/status') {
    const t = polls.get(body.taskId)
    if (t.n++ < 1) return { status: 'running', progress: 0.3 }
    if (t.body.prompt.includes('FAIL')) return { status: 'failed', error: '内容违规：content violation' }
    return { status: 'succeeded', progress: 1, videoUrl: `${FILES}/v/${body.taskId}.mp4` }
  }
  throw new Error(`unexpected ${path}`)
}
const progress = []
const ctx = {
  dataDir: root,
  settings: {}, // 未设置 imageMode：默认 grsai
  log: () => {},
  progress: (taskId, value, note) => progress.push({ taskId, value, note }),
  cloud,
}
const tool = (n) => plugin.tools.find((t) => t.name === n)
// 测试里把轮询间隔压到最低
const { generateImagesViaGrsai } = await import('../src/grsai.ts')
const { generateViaCloud } = await import('../src/video.ts')

console.log('▶ grsai 生图')
await ok('宽高推算比例', () => {
  assert.equal(ratioOf(896, 1152), '3:4')
  assert.equal(ratioOf(1344, 768), '16:9')
  assert.equal(ratioOf(768, 1344), '9:16')
  assert.equal(ratioOf(), '1:1')
})
await ok('image.generate 默认走 grsai：提交 → 轮询 → 下载 → meta.json', async () => {
  calls = []; progress.length = 0
  const r = await tool('image.generate').run({ prompt: '极简咖啡海报', negative: '水印', width: 896, height: 1152, count: 2, seed: 42 }, ctx)
  assert.equal(calls[0].path, '/v1/grsai/image/submit')
  assert.deepEqual({ ...calls[0].body, prompt: undefined }, { prompt: undefined, negative: '水印', model: 'nano-banana-2', ratio: '3:4', size: undefined, images: undefined, count: 2 })
  assert.equal(r.images.length, 2)
  assert.equal(r.seed, 42)
  for (const p of r.images) assert.ok(existsSync(p))
  assert.match(r.images[0], /gi-1[\\/]image_1\.png$/)
  assert.match(r.images[1], /image_2\.webp$/) // URL 无扩展名时按 content-type
  const meta = JSON.parse(readFileSync(join(root, 'assets', 'gi-1', 'meta.json'), 'utf8'))
  assert.equal(meta.prompt, '极简咖啡海报')
  assert.equal(meta.model, 'nano-banana-2')
  assert.equal(meta.provider, 'grsai')
  assert.deepEqual([meta.width, meta.height, meta.seed, meta.ratio, meta.count], [896, 1152, 42, '3:4', 2])
  assert.ok(progress.every((p) => p.taskId === 'image'))
  assert.ok(progress.some((p) => p.note === '生成中 0/2'))
  assert.equal(progress.at(-1).value, 1)
})
await ok('参考图转 data URL，指定模型 / 比例 / 分辨率', async () => {
  calls = []
  const ref = join(root, '参考 图.png')
  writeFileSync(ref, PNG)
  const r = await generateImagesViaGrsai({ prompt: '换成红色包装', model: 'nano-banana-pro', ratio: '1:1', size: '2K', images: [ref] }, ctx, () => {}, 5)
  const b = calls[0].body
  assert.equal(b.model, 'nano-banana-pro')
  assert.equal(b.size, '2K')
  assert.equal(b.count, 1)
  assert.equal(b.images[0], `data:image/png;base64,${PNG.toString('base64')}`)
  assert.match(r.images[0], /image\.png$/)
})
await ok('素材库能列出 grsai 生成的图片（含 meta）', async () => {
  const items = await listAssets(root, { kind: 'image' })
  assert.equal(items.length, 3)
  assert.ok(items.every((i) => i.meta?.provider === 'grsai'))
})
await ok('生成失败抛出 grsai 错误信息', async () => {
  await assert.rejects(tool('image.generate').run({ prompt: 'FAIL' }, ctx), /grsai 生图失败：generate failed/)
})
await ok('imageMode=local 时仍走 ComfyUI（高级选项保留）', async () => {
  calls = []
  const local = { ...ctx, settings: { imageMode: 'local', comfyUrl: 'http://127.0.0.1:9' } }
  await assert.rejects(tool('image.generate').run({ prompt: 'x' }, local))
  assert.equal(calls.length, 0)
})
await ok('image.models 列出 grsai 模型', async () => {
  const r = await tool('image.models').run({}, ctx)
  assert.ok(r.models.some((m) => m.id === 'nano-banana-2'))
})

console.log('▶ grsai 生视频')
await ok('video.generate 默认走 grsai：首帧 data URL → 轮询 → 下载 → meta.json', async () => {
  calls = []; progress.length = 0
  const img = join(root, '参考 图.png')
  const r = await tool('video.generate').run({ prompt: '产品缓慢旋转', image: img, seconds: 5, ratio: '9:16', taskId: 'v1' }, { ...ctx, cloud: (p, b) => cloud(p, b) })
  assert.equal(r.provider, 'grsai')
  assert.equal(r.model, 'agnes-video-2.5')
  assert.equal(r.resolution, '720p')
  const b = calls[0].body
  assert.equal(calls[0].path, '/v1/video/submit')
  assert.match(b.image, /^data:image\/png;base64,/)
  assert.deepEqual([b.ratio, b.seconds, b.model], ['9:16', 5, 'agnes-video-2.5'])
  assert.ok(existsSync(r.videos[0]))
  assert.match(r.videos[0], /grsai-v1[\\/]video\.mp4$/)
  const meta = JSON.parse(readFileSync(join(root, 'assets', 'grsai-v1', 'meta.json'), 'utf8'))
  assert.deepEqual([meta.kind, meta.mode, meta.model, meta.provider, meta.seconds], ['video', 'i2v', 'agnes-video-2.5', 'grsai', 5])
  assert.ok(progress.every((p) => p.taskId === 'v1'))
  assert.equal(progress.at(-1).value, 1)
  assert.equal((await listAssets(root, { kind: 'video' })).length, 1)
})
await ok('指定 minimax-h3 + 分辨率；Wan 模型 ID 在 grsai 通道回落到默认模型', async () => {
  calls = []
  await generateViaCloud({ prompt: '海边日落', model: 'minimax-h3', resolution: '1080p', seconds: 10, ratio: '16:9' }, ctx, () => {}, 5)
  assert.deepEqual([calls[0].body.model, calls[0].body.resolution], ['minimax-h3', '1080p'])
  calls = []
  await generateViaCloud({ prompt: '海边日落', model: 'wan2.2-5b' }, ctx, () => {}, 5)
  assert.equal(calls[0].body.model, GRSAI_VIDEO_MODELS[0].id)
})
await ok('失败时抛出云端错误（含违规原因）', async () => {
  await assert.rejects(generateViaCloud({ prompt: 'FAIL' }, ctx, () => {}, 5), /云端生成失败：内容违规/)
})
await ok('video.models 同时返回 grsai 与 Wan 预设', async () => {
  const r = await tool('video.models').run({}, ctx)
  assert.ok(r.grsai.length >= 2 && r.models.length >= 4)
})

files.close()
rmSync(root, { recursive: true, force: true })
console.log(`\n全部通过：${pass} 项`)
