/**
 * AI 生视频测试：启动一个模拟 ComfyUI（/system_stats /upload/image /prompt /history /view），
 * 校验 Wan 工作流结构（节点引用、必填输入、帧数 4k+1、分辨率），并跑通 video.generate 的
 * 文生 / 图生（含首帧上传）/ 云端（grsai）三条通道。ComfyUI 通道需要 ffmpeg（生成样例视频、转 mp4），找不到时跳过这几项。
 * 运行：pnpm --filter @toolbox/plugin-image test
 */
import { createServer } from 'node:http'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import plugin, { buildWanWorkflow, VIDEO_MODELS, wanFrames } from '../src/index.ts'
import { WORKFLOWS } from '../src/workflows.ts'

const FFMPEG = process.env.FFMPEG_PATH ?? 'ffmpeg'
const HAS_FFMPEG = spawnSync(FFMPEG, ['-version']).status === 0
const root = join(tmpdir(), `toolbox-video-test-${Date.now()}`)
mkdirSync(root, { recursive: true })
let pass = 0
let skipped = 0
const ok = async (name, fn) => { await fn(); pass++; console.log(`  ✓ ${name}`) }
const okFfmpeg = async (name, fn) => (HAS_FFMPEG ? ok(name, fn) : (skipped++, console.log(`  - 跳过（未找到 ffmpeg）：${name}`)))

// ComfyUI 核心节点的必填输入（与官方节点定义一致）
const REQUIRED = {
  CLIPLoader: ['clip_name', 'type'], VAELoader: ['vae_name'], UNETLoader: ['unet_name', 'weight_dtype'],
  CLIPTextEncode: ['text', 'clip'], VAEDecode: ['samples', 'vae'], SaveWEBM: ['images', 'filename_prefix', 'codec', 'fps', 'crf'],
  LoadImage: ['image'], ModelSamplingSD3: ['model', 'shift'], EmptyHunyuanLatentVideo: ['width', 'height', 'length', 'batch_size'],
  Wan22ImageToVideoLatent: ['vae', 'width', 'height', 'length', 'batch_size'], CLIPVisionLoader: ['clip_name'],
  CLIPVisionEncode: ['clip_vision', 'image', 'crop'], WanImageToVideo: ['positive', 'negative', 'vae', 'width', 'height', 'length', 'batch_size'],
  KSampler: ['model', 'seed', 'steps', 'cfg', 'sampler_name', 'scheduler', 'positive', 'negative', 'latent_image', 'denoise'],
  KSamplerAdvanced: ['model', 'add_noise', 'noise_seed', 'steps', 'cfg', 'sampler_name', 'scheduler', 'positive', 'negative', 'latent_image', 'start_at_step', 'end_at_step', 'return_with_leftover_noise'],
}
const OUTPUTS = { WanImageToVideo: 3, LoadImage: 2 }
function validate(wf) {
  for (const [id, n] of Object.entries(wf)) {
    assert.ok(REQUIRED[n.class_type], `未知节点 ${n.class_type}`)
    for (const k of REQUIRED[n.class_type]) assert.ok(n.inputs[k] !== undefined && n.inputs[k] !== null, `${id}(${n.class_type}) 缺少 ${k}`)
    for (const v of Object.values(n.inputs)) if (Array.isArray(v)) {
      assert.ok(wf[v[0]], `${id} 引用不存在的节点 ${v[0]}`)
      assert.ok(v[1] < (OUTPUTS[wf[v[0]].class_type] ?? 1), `${id} 引用了 ${v[0]} 不存在的输出 ${v[1]}`)
    }
  }
  return wf
}

// ---------- 模拟 ComfyUI ----------
const sample = join(root, 'sample.webm')
if (HAS_FFMPEG) execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=832x480:rate=16:duration=2', '-c:v', 'libvpx-vp9', '-b:v', '200k', sample])
else writeFileSync(sample, 'fake-video')
const prompts = new Map()
const uploads = []
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x')
  const body = await new Promise((r) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => r(Buffer.concat(c))) })
  const json = (o, s = 200) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)) }
  if (url.pathname === '/system_stats') return json({ system: {} })
  if (url.pathname === '/upload/image') {
    assert.match(req.headers['content-type'], /multipart\/form-data/)
    const name = /filename="([^"]+)"/.exec(body.toString('latin1'))?.[1]
    uploads.push({ name, size: body.length })
    return json({ name, subfolder: 'toolbox', type: 'input' })
  }
  if (url.pathname === '/prompt') {
    const { prompt } = JSON.parse(body)
    try { validate(prompt) } catch (e) { return json({ error: { message: e.message } }, 400) }
    const id = `p${prompts.size + 1}`
    prompts.set(id, { prompt, t: Date.now() })
    return json({ prompt_id: id })
  }
  if (url.pathname.startsWith('/history/')) {
    const id = url.pathname.split('/').pop()
    const p = prompts.get(id)
    if (!p || Date.now() - p.t < 600) return json({})
    if (p.prompt['6'].inputs.text === 'FAIL') return json({ [id]: { outputs: {}, status: { status_str: 'error', completed: false, messages: [['execution_error', { node_type: 'KSampler', exception_message: 'CUDA out of memory' }]] } } })
    return json({ [id]: { outputs: { 47: { images: [{ filename: `ComfyUI_${id}.webm`, subfolder: 'toolbox', type: 'output' }], animated: [true] } }, status: { status_str: 'success', completed: true } } })
  }
  if (url.pathname === '/view') { res.writeHead(200, { 'content-type': 'video/webm' }); return res.end(readFileSync(sample)) }
  if (url.pathname === '/cloud.mp4') { res.writeHead(200); return res.end(readFileSync(sample)) }
  json({ error: 'not found' }, 404)
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${server.address().port}`

const progress = []
let cloudCalls = []
const ctx = {
  dataDir: root,
  settings: { comfyUrl: base, ffmpegPath: FFMPEG },
  log: () => {},
  progress: (taskId, value, note) => progress.push({ taskId, value, note }),
  cloud: async (path, body) => {
    cloudCalls.push({ path, body })
    if (path === '/v1/video/submit') return { taskId: 'c1' }
    if (path === '/v1/video/status') return cloudCalls.filter((c) => c.path === path).length < 2 ? { status: 'running', progress: 0.5 } : { status: 'succeeded', videoUrl: `${base}/cloud.mp4` }
    throw new Error('unexpected')
  },
}
await plugin.setup?.(ctx) // 合并后 image 插件不再需要 setup：每次按 ctx.settings 创建 ComfyUI 客户端
const tool = plugin.tools.find((t) => t.name === 'video.generate')

console.log('▶ 工作流结构')
await ok('帧数为 4k+1', () => {
  assert.equal(wanFrames(5, 24), 121)
  assert.equal(wanFrames(5, 16), 81)
  assert.equal(wanFrames(2, 16), 33)
  assert.equal(wanFrames(30, 24), 241) // 上限
  for (const s of [1, 2.5, 3, 7, 10]) assert.equal((wanFrames(s, 24) - 1) % 4, 0)
})
for (const id of Object.keys(VIDEO_MODELS)) {
  for (const mode of VIDEO_MODELS[id].modes) {
    await ok(`${id} ${mode}：节点完整、参数注入`, () => {
      for (const ratio of ['16:9', '9:16', '1:1']) {
        const wf = validate(buildWanWorkflow({ prompt: '一杯拿铁', model: id, ratio, seconds: 3, image: mode === 'i2v' ? 'toolbox/first.png' : undefined, seed: 1 }))
        const json = JSON.stringify(wf)
        assert.ok(json.includes('一杯拿铁'))
        const lat = Object.values(wf).find((n) => ['EmptyHunyuanLatentVideo', 'Wan22ImageToVideoLatent', 'WanImageToVideo'].includes(n.class_type))
        const [w, h] = VIDEO_MODELS[id].sizes[ratio]
        assert.equal(lat.inputs.width, w); assert.equal(lat.inputs.height, h)
        assert.equal(lat.inputs.length, wanFrames(3, VIDEO_MODELS[id].fps))
        assert.equal(w % 16 + h % 16, 0)
        if (mode === 'i2v') assert.equal(Object.values(wf).find((n) => n.class_type === 'LoadImage').inputs.image, 'toolbox/first.png')
        else assert.ok(!json.includes('LoadImage'))
      }
    })
  }
}
await ok('不支持的模式给出明确错误', () => {
  assert.throws(() => buildWanWorkflow({ prompt: 'x', model: 'wan2.1-1.3b', image: 'a.png' }), /不支持图生视频/)
  assert.throws(() => buildWanWorkflow({ prompt: 'x', model: 'wan2.1-14b-i2v' }), /不支持文生视频/)
})
await ok('WORKFLOWS.txt2video / img2video 已替换 TODO', () => {
  validate(WORKFLOWS.txt2video({ prompt: 'a' }))
  validate(WORKFLOWS.img2video({ prompt: 'a', image: 'x.png' }))
})

console.log('▶ video.generate（模拟 ComfyUI）')
await okFfmpeg('文生视频：提交 → 轮询 → 下载 → 转 mp4', async () => {
  progress.length = 0
  const r = await tool.run({ prompt: '海边日落延时', seconds: 2, ratio: '9:16', taskId: 'v1', provider: 'comfy' }, ctx)
  assert.equal(r.provider, 'comfy')
  assert.equal(r.frames, 49)
  assert.deepEqual([r.width, r.height], [704, 1280])
  assert.match(r.videos[0], /\.mp4$/)
  assert.ok(existsSync(r.videos[0]))
  assert.equal(progress.at(-1).value, 1)
  assert.ok(progress.every((p) => p.taskId === 'v1'))
})
const img = join(root, '首帧 图.png')
if (HAS_FFMPEG) execFileSync(FFMPEG, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=640x640', '-frames:v', '1', img])
else writeFileSync(img, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'))
await okFfmpeg('图生视频：先 /upload/image 上传首帧，再注入 LoadImage', async () => {
  const r = await tool.run({ prompt: '产品缓慢旋转', image: img, model: 'wan2.1-14b-i2v', ratio: '1:1', provider: 'comfy' }, ctx)
  assert.match(uploads.at(-1).name, /^first_[0-9a-f]{16}\.png$/)
  const last = [...prompts.values()].at(-1).prompt
  assert.equal(last['52'].inputs.image, `toolbox/${uploads.at(-1).name}`)
  assert.ok(existsSync(r.videos[0]))
})
await okFfmpeg('ComfyUI 执行出错时抛出节点错误', async () => {
  await assert.rejects(tool.run({ prompt: 'FAIL', provider: 'comfy' }, ctx), /KSampler: CUDA out of memory/)
})

console.log('▶ 云端（grsai）通道')
await ok('provider=cloud：submit → status 轮询 → 下载', async () => {
  cloudCalls = []
  const gen = plugin.tools.find((t) => t.name === 'video.generate')
  const { generateViaCloud } = await import('../src/video.ts')
  const { file } = await generateViaCloud({ prompt: '咖啡', image: img, seconds: 5, ratio: '9:16' }, ctx, () => {}, 10)
  assert.ok(existsSync(file))
  assert.equal(cloudCalls[0].path, '/v1/video/submit')
  assert.match(cloudCalls[0].body.image, /^data:image\/png;base64,/)
  assert.equal(cloudCalls[0].body.ratio, '9:16')
  assert.ok(gen)
})
await ok('grsai 多图参考 / 文生模式：images 转 data URL，按模型上限截断；文生不带图', async () => {
  const { generateViaCloud } = await import('../src/video.ts')
  cloudCalls = []
  const { meta } = await generateViaCloud({ prompt: '参考', mode: 'reference', images: Array(7).fill(img), seconds: 5, ratio: '9:16', model: 'agnes-video-2.5' }, ctx, () => {}, 10)
  assert.equal(cloudCalls[0].body.mode, 'reference')
  assert.equal(cloudCalls[0].body.image, undefined)
  assert.equal(cloudCalls[0].body.images.length, 5)
  assert.ok(cloudCalls[0].body.images.every((x) => /^data:image\/png;base64,/.test(x)))
  assert.equal(meta.refMode, 'reference')
  assert.equal(meta.images.length, 5)
  cloudCalls = []
  await generateViaCloud({ prompt: '文生', mode: 't2v', image: img, seconds: 5, ratio: '9:16' }, ctx, () => {}, 10)
  assert.equal(cloudCalls[0].body.image, undefined)
  assert.equal(cloudCalls[0].body.images, undefined)
  await assert.rejects(tool.run({ prompt: 'x', mode: 'reference', images: [img], provider: 'comfy' }, ctx), /只支持文生视频/)
})
await ok('provider=auto：ComfyUI 不可用时自动走 grsai', async () => {
  cloudCalls = []
  const off = { ...ctx, settings: { ...ctx.settings, comfyUrl: 'http://127.0.0.1:9' } }
  await plugin.setup?.(off)
  const { generateViaCloud } = await import('../src/video.ts')
  assert.ok(generateViaCloud)
  const r = await Promise.race([tool.run({ prompt: '咖啡', provider: 'auto' }, off), new Promise((_, j) => setTimeout(() => j(new Error('超时')), 20000))])
  assert.equal(r.provider, 'grsai')
  assert.equal(cloudCalls[0].path, '/v1/video/submit')
  await plugin.setup?.(ctx)
})

server.close()
rmSync(root, { recursive: true, force: true })
console.log(`\n全部通过：${pass} 项${skipped ? `（跳过 ${skipped} 项，需要 ffmpeg）` : ''}`)
