/**
 * 付费回执（SPEC Q13）：生视频 / 生图提交成功立刻落盘任务 id，轮询中断后重跑按回执续取、不再提交；
 * 提交结果不明（网络断、没返回 id）不自动重提并提示核对；服务端明确拒绝（4xx）清掉回执。
 * 云端中转（假 ctx.cloud）与 grsai 直连（本地假 grsai）两条通道都测。离线，不需要 ffmpeg。
 * 运行：pnpm --filter @toolbox/plugin-image test
 */
import { createServer } from 'node:http'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { generateViaCloud, generateImagesViaGrsai, readReceipt, isDefinitiveRejection, UnconfirmedSubmitError, GrsaiDirectClient } from '../src/index.ts'
import { GrsaiError } from '../src/grsai-direct.ts'

const root = join(tmpdir(), `toolbox-receipt-test-${Date.now()}`)
mkdirSync(root, { recursive: true })
let pass = 0
const ok = async (name, fn) => { await fn(); pass++; console.log(`  ✓ ${name}`) }

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
// 假 grsai 直连 + 结果文件
const grsai = { submits: 0, results: 0, failResult: false, ext: '.png' }
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://x')
  const json = (o, s = 200) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)) }
  if (url.pathname === '/v1/api/generate') { grsai.submits++; return json({ id: `g-${grsai.submits}`, status: 'running' }) }
  if (url.pathname === '/v1/api/result') {
    grsai.results++
    if (grsai.failResult) { res.destroy(); return }
    const id = url.searchParams.get('id')
    return json({ id, status: 'succeeded', progress: 100, results: [{ url: `${BASE}/files/${id}${grsai.ext}` }] })
  }
  if (url.pathname.endsWith('.png')) { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(PNG) }
  if (url.pathname.endsWith('.mp4')) { res.writeHead(200, { 'content-type': 'video/mp4' }); return res.end(Buffer.from('fake-mp4')) }
  res.writeHead(404); res.end()
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const BASE = `http://127.0.0.1:${server.address().port}`

const ctxOf = (cloud, grsaiSettings) => ({ dataDir: root, settings: grsaiSettings ? { 'image.grsai': grsaiSettings } : {}, log() {}, progress() {}, cloud })
const own = { mode: 'own', node: 'custom', baseUrl: BASE, apiKey: 'sk-test' }
const noop = () => {}

function fakeCloud() {
  const calls = { submit: 0, status: 0 }
  const state = { crash: false, submitError: undefined }
  const cloud = async (path, body) => {
    if (path === '/v1/video/submit' || path === '/v1/grsai/image/submit') {
      calls.submit++
      if (state.submitError) throw state.submitError
      return { taskId: `c-${calls.submit}`, model: body.model }
    }
    if (path === '/v1/video/status') {
      calls.status++
      if (state.crash) throw Object.assign(new Error('进程中断'), { fatal: true })
      return { status: 'succeeded', videoUrl: `${BASE}/files/${body.taskId}.mp4` }
    }
    if (path === '/v1/grsai/image/status') {
      calls.status++
      if (state.crash) throw Object.assign(new Error('进程中断'), { fatal: true })
      return { status: 'succeeded', urls: [`${BASE}/files/${body.taskId}.png`], done: 1, total: 1 }
    }
    throw new Error(`没 mock：${path}`)
  }
  return { calls, state, cloud }
}

await ok('生视频（云端中转）：提交后轮询中断 → 回执 submitted；重跑按回执续取，不再提交；下载后回执标 collected', async () => {
  const f = fakeCloud()
  const receipt = join(root, 'v1.pending.json')
  f.state.crash = true
  await assert.rejects(generateViaCloud({ prompt: '猫', mode: 't2v' }, ctxOf(f.cloud), noop, 1, { receipt }), /任务已提交，回执在 .*v1\.pending\.json/)
  const r1 = JSON.parse(readFileSync(receipt, 'utf8'))
  assert.equal(r1.state, 'submitted'); assert.equal(r1.taskId, 'c-1'); assert.equal(r1.channel, 'cloud'); assert.equal(r1.media, 'video')
  f.state.crash = false
  const out = await generateViaCloud({ prompt: '猫', mode: 't2v' }, ctxOf(f.cloud), noop, 1, { receipt })
  assert.equal(f.calls.submit, 1, '有回执不重提')
  assert.ok(existsSync(out.file) && out.file.includes('c-1'))
  assert.equal(out.meta.resumed, true)
  const r2 = await readReceipt(receipt)
  assert.equal(r2.state, 'collected'); assert.deepEqual(r2.files, [out.file])
  // 下载完、调用方还没记缓存就崩溃：再跑直接取回本机文件，也不提交
  const again = await generateViaCloud({ prompt: '猫', mode: 't2v' }, ctxOf(f.cloud), noop, 1, { receipt })
  assert.equal(again.file, out.file); assert.equal(f.calls.submit, 1)
})

await ok('生视频（grsai 直连）：回执记远端任务 id，续取用它查结果；切换通道时拒绝续取', async () => {
  const receipt = join(root, 'v2.pending.json')
  grsai.ext = '.mp4'
  grsai.failResult = true
  const before = grsai.submits
  await assert.rejects(generateViaCloud({ prompt: '狗', mode: 't2v' }, ctxOf(undefined, own), noop, 1, { receipt }), /回执在/)
  const r = JSON.parse(readFileSync(receipt, 'utf8'))
  assert.equal(r.channel, 'own-key'); assert.deepEqual(r.remoteIds, [`g-${before + 1}`]); assert.match(r.taskId, /^grsai-/)
  // 换成官方云端设置：不能用另一条通道续取（会重复扣费）
  const f = fakeCloud()
  await assert.rejects(generateViaCloud({ prompt: '狗', mode: 't2v' }, ctxOf(f.cloud), noop, 1, { receipt }), /自己的 grsai Key.*切回原来的通道/)
  assert.equal(f.calls.submit, 0)
  grsai.failResult = false
  const out = await generateViaCloud({ prompt: '狗', mode: 't2v' }, ctxOf(undefined, own), noop, 1, { receipt })
  assert.equal(grsai.submits, before + 1, '直连也不重提')
  assert.ok(existsSync(out.file))
})

await ok('提交结果不明（网络断）→ 回执 unconfirmed，报「可能已经扣费，请到素材库 / 服务商后台核对」；重跑不提交', async () => {
  const f = fakeCloud()
  const receipt = join(root, 'v3.pending.json')
  f.state.submitError = new Error('fetch failed: ECONNRESET')
  await assert.rejects(generateViaCloud({ prompt: '鸟', mode: 't2v' }, ctxOf(f.cloud), noop, 1, { receipt }), (e) => e instanceof UnconfirmedSubmitError && /可能已经扣费，请到素材库 \/ 服务商后台核对/.test(e.message) && /删除回执文件/.test(e.message))
  assert.equal((await readReceipt(receipt)).state, 'unconfirmed')
  f.state.submitError = undefined
  await assert.rejects(generateViaCloud({ prompt: '鸟', mode: 't2v' }, ctxOf(f.cloud), noop, 1, { receipt }), UnconfirmedSubmitError)
  assert.equal(f.calls.submit, 1, '没有回执绝不自动重提')
  // 进程在提交途中被杀：回执停在 submitting / 写坏了，同样不提交
  for (const content of [JSON.stringify({ schemaVersion: 1, kind: 'grsai.receipt', media: 'video', state: 'submitting', channel: 'cloud', startedAt: '' }), '{"kind":"grsai.rec']) {
    writeFileSync(receipt, content)
    await assert.rejects(generateViaCloud({ prompt: '鸟', mode: 't2v' }, ctxOf(f.cloud), noop, 1, { receipt }), UnconfirmedSubmitError)
  }
  assert.equal(f.calls.submit, 1)
})

await ok('服务端明确拒绝（4xx / grsai 拒绝生成）→ 清掉回执，可以再试；没给回执路径时行为不变', async () => {
  const f = fakeCloud()
  const receipt = join(root, 'v4.pending.json')
  f.state.submitError = new Error('云端错误 402: 积分不足')
  await assert.rejects(generateViaCloud({ prompt: '鱼', mode: 't2v' }, ctxOf(f.cloud), noop, 1, { receipt }), /402/)
  assert.equal(existsSync(receipt), false)
  assert.equal(isDefinitiveRejection(new GrsaiError('Key 无效', 401)), true)
  assert.equal(isDefinitiveRejection(new GrsaiError('无法连接', 0, false)), false)
  assert.equal(isDefinitiveRejection(new Error('云端错误 502: bad gateway')), false)
  f.state.submitError = undefined
  const out = await generateViaCloud({ prompt: '鱼', mode: 't2v' }, ctxOf(f.cloud), noop, 1)
  assert.ok(existsSync(out.file))
})

await ok('生图（云端中转 / 直连）：同样按回执续取，不重复提交', async () => {
  const f = fakeCloud()
  const receipt = join(root, 'i1.pending.json')
  f.state.crash = true
  await assert.rejects(generateImagesViaGrsai({ prompt: '杯子' }, ctxOf(f.cloud), noop, 1, { receipt }), /回执在/)
  f.state.crash = false
  const r = await generateImagesViaGrsai({ prompt: '杯子' }, ctxOf(f.cloud), noop, 1, { receipt })
  assert.equal(f.calls.submit, 1)
  assert.equal(r.taskId, 'c-1')
  assert.ok(existsSync(r.images[0]))

  const receipt2 = join(root, 'i2.pending.json')
  grsai.ext = '.png'
  grsai.failResult = true
  const before = grsai.submits
  await assert.rejects(generateImagesViaGrsai({ prompt: '杯子' }, ctxOf(undefined, own), noop, 1, { receipt: receipt2 }), /回执在/)
  assert.deepEqual((await readReceipt(receipt2)).remoteIds, [`g-${before + 1}`])
  grsai.failResult = false
  const d = await generateImagesViaGrsai({ prompt: '杯子' }, ctxOf(undefined, own), noop, 1, { receipt: receipt2 })
  assert.equal(grsai.submits, before + 1)
  assert.ok(existsSync(d.images[0]))
  assert.equal(new GrsaiDirectClient(BASE, 'k').base, BASE)
})

server.close()
rmSync(root, { recursive: true, force: true })
console.log(`\n全部通过：${pass} 项`)
