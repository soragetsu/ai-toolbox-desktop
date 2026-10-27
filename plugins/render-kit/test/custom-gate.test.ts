/** 自定义动效层总闸（离线）：环境默认、坏值 fail closed、关闭时各入口的中文错误、示例 / 说明不外露 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { PluginContext } from '@toolbox/plugin-sdk'
import renderKit, { customLayerEnabled, loadCustomLayer, resolveCustomLayerGate, runLayer, runPreview, runTemplates, setCustomLayerGate, setRenderHost } from '../src/index'
import { makeTimeline } from './fixture'

const ctxOf = (workspace?: string): PluginContext => ({ dataDir: mkdtempSync(join(tmpdir(), 'rk-gate-')), settings: {}, log() {}, progress() {}, cloud: async () => ({}), ...(workspace ? { workspace } : {}) }) as unknown as PluginContext
const off = async (fn: () => Promise<void> | void) => {
  setCustomLayerGate(() => false)
  try { await fn() } finally { setCustomLayerGate(undefined) }
}

test('默认值按环境：开发 / 测试开，打包版关；显式 true / false 优先', () => {
  assert.equal(resolveCustomLayerGate(undefined, false), true)
  assert.equal(resolveCustomLayerGate(undefined, true), false)
  assert.equal(resolveCustomLayerGate(true, true), true)
  assert.equal(resolveCustomLayerGate(false, false), false)
})

test('坏值 fail closed：打包版任何非严格布尔都是关闭；查询函数抛错 / 返回非 true 也是关闭', () => {
  for (const bad of ['true', 'false', 1, 0, null, {}, [], NaN]) {
    assert.equal(resolveCustomLayerGate(bad, true), false, `打包版 ${JSON.stringify(bad)}`)
    assert.equal(resolveCustomLayerGate(bad, false), true, `开发版 ${JSON.stringify(bad)} 跟随默认`)
  }
  setCustomLayerGate(() => { throw new Error('boom') })
  assert.equal(customLayerEnabled(), false)
  setCustomLayerGate(() => 'yes' as any)
  assert.equal(customLayerEnabled(), false)
  setCustomLayerGate(() => true)
  assert.equal(customLayerEnabled(), true)
  setCustomLayerGate(undefined)
})

test('关闭：render.preview / render.templates install / example / loadCustomLayer 都返回中文说明（指向设置并要求不要绕过）', async () => {
  await off(async () => {
    const ws = mkdtempSync(join(tmpdir(), 'rk-gate-ws-'))
    mkdirSync(join(ws, 'motion', 'a'), { recursive: true })
    writeFileSync(join(ws, 'motion', 'a', 'layer.json'), '{}')
    await assert.rejects(runPreview({ dir: 'motion/a' }, ctxOf(ws)), /render\.preview 不可用.*设置 → 自定义动效层.*不要尝试绕过/)
    await assert.rejects(runTemplates({ install: true }, ctxOf(ws)), /示例 \/ 安装不可用.*设置 → 自定义动效层/)
    await assert.rejects(runTemplates({ example: 'counter' }, ctxOf(ws)), /设置 → 自定义动效层/)
    assert.equal(existsSync(join(ws, '_templates')), false)
    assert.equal(existsSync(join(ws, '_skills')), false)
    assert.throws(() => loadCustomLayer('motion/a', ws), /自定义层不可用.*设置 → 自定义动效层/)
  })
})

test('关闭：render.templates 清单不列自定义层契约 / 示例 / 说明；开启时照旧', async () => {
  await off(async () => {
    const r = (await runTemplates({}, ctxOf())) as any
    assert.ok(r.components.length > 0)
    assert.equal(r.custom.enabled, false)
    assert.equal(r.custom.examples, undefined)
    assert.equal(r.custom.guide, undefined)
    assert.ok(!JSON.stringify(r).includes('__frame'))
  })
  const on = (await runTemplates({}, ctxOf())) as any
  assert.ok(on.custom.examples.length > 0 && on.custom.guide)
})

test('关闭：render.layer 带 custom 参数 → 中文错误；不带自定义层的 render.layer 不被闸门误伤', async () => {
  setRenderHost(undefined)
  const timeline = makeTimeline() as any
  await off(async () => {
    await assert.rejects(runLayer({ timeline, custom: [{ dir: 'motion/a', startFrame: 0, endFrame: 10 }] }, ctxOf()), /自定义层.*不可用.*设置 → 自定义动效层/)
    await assert.rejects(runLayer({ timeline }, ctxOf()), (e: any) => !/自定义动效层/.test(String(e?.message)))
  })
})

test('工具路径不能翻开关：工具集里没有改闸门的工具，查询函数只读', () => {
  assert.deepEqual(renderKit.tools.map((t) => t.name).sort(), ['render.layer', 'render.preview', 'render.templates'])
  setCustomLayerGate(() => false)
  assert.equal(customLayerEnabled(), false)
  setCustomLayerGate(undefined)
})
