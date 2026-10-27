import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CustomLayerSwitch, CREATIVE_CUSTOM_LAYER_KEY } from './custom-layer-switch'
import { readFileSync } from 'node:fs'

test('默认值按环境：开发（非打包）开，打包版关', () => {
  const dev = new CustomLayerSwitch(() => false)
  dev.init(undefined)
  assert.equal(dev.enabled(), true)
  assert.equal(dev.isDefault(), true)
  const prod = new CustomLayerSwitch(() => true)
  prod.init(undefined)
  assert.equal(prod.enabled(), false)
})

test('显式 true / false 优先于环境默认；set 立即生效', () => {
  const prod = new CustomLayerSwitch(() => true)
  prod.init(true)
  assert.equal(prod.enabled(), true)
  prod.set(false)
  assert.equal(prod.enabled(), false)
  assert.equal(prod.isDefault(), false)
  const dev = new CustomLayerSwitch(() => false)
  dev.init(false)
  assert.equal(dev.enabled(), false)
})

test('坏值 fail closed：打包版损坏的设置 = 关闭；环境探测抛错 = 关闭', () => {
  for (const bad of ['true', 1, null, {}, [], 'yes']) {
    const prod = new CustomLayerSwitch(() => true)
    prod.init(bad)
    assert.equal(prod.enabled(), false, JSON.stringify(bad))
  }
  const broken = new CustomLayerSwitch(() => { throw new Error('x') })
  broken.init(true)
  assert.equal(broken.enabled(), false)
})

test('settings:set（sanitizePatch）白名单里没有 creative.customLayer，工具 / 渲染进程改不了', () => {
  const src = readFileSync(new URL('./settings.ts', import.meta.url), 'utf8')
  const body = src.slice(src.indexOf('export function sanitizePatch')).replace(/\/\/.*$/gm, '')
  assert.ok(!body.includes(CREATIVE_CUSTOM_LAYER_KEY))
  assert.ok(!/patch\[.creative\./.test(body.replace(/\/\/.*$/gm, '')))
})