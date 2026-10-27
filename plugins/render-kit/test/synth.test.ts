import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { PEAK, RECIPES, RECIPE_NAMES, SYNTH_RATE, encodeWav, mulberry32, quantize16, seedFrom, synthesize } from '../src/synth/index'

const sha = (b: Float32Array) => createHash('sha256').update(Buffer.from(quantize16(b).buffer)).digest('hex')

test('mulberry32：同种子同序列，不同种子不同', () => {
  const a = mulberry32(7), b = mulberry32(7), c = mulberry32(8)
  const xs = [a(), a(), a()]
  assert.deepEqual(xs, [b(), b(), b()])
  assert.notEqual(xs[0], c())
  assert.ok(xs.every((x) => x >= 0 && x < 1))
  assert.equal(seedFrom('a'), seedFrom('a'))
  assert.notEqual(seedFrom('a'), seedFrom('b'))
})

test('配方清单：至少 8 种，且都有名字 / 时长 / 参数', () => {
  assert.ok(RECIPE_NAMES.length >= 8)
  for (const n of RECIPE_NAMES) {
    assert.equal(RECIPES[n].name, n)
    assert.ok(RECIPES[n].seconds > 0 && RECIPES[n].gain > 0)
    assert.ok(Object.keys(RECIPES[n].params).length > 0)
  }
})

for (const name of RECIPE_NAMES) {
  test(`配方 ${name}：确定性 / 时长 / 峰值 / 无 NaN`, () => {
    const a = synthesize(name, 'ev-1')
    const b = synthesize(name, 'ev-1')
    assert.equal(sha(a), sha(b))
    assert.equal(a.length, Math.round(RECIPES[name].seconds * SYNTH_RATE))
    let peak = 0
    for (const v of a) { assert.ok(Number.isFinite(v)); peak = Math.max(peak, Math.abs(v)) }
    assert.ok(peak > 0.3, `${name} 峰值过小 ${peak}`)
    assert.ok(peak <= PEAK + 1e-6, `${name} 峰值 ${peak} 超过 ${PEAK}`)
    const q = quantize16(a)
    assert.ok(q.every((v) => v > -32768 && v < 32767), '量化后不削波')
  })
}

test('不同 eventId 得到不同波形（带随机成分的配方）', () => {
  for (const n of ['whoosh', 'typing', 'sparkle', 'pop'] as const) assert.notEqual(sha(synthesize(n, 'a')), sha(synthesize(n, 'b')), n)
})

test('参数可覆盖，WAV 头部与长度正确', () => {
  const long = synthesize('ding', 'x', { decay: 2 })
  assert.notEqual(sha(long), sha(synthesize('ding', 'x')))
  const w = encodeWav(synthesize('click', 'x'))
  assert.equal(w.toString('ascii', 0, 4), 'RIFF')
  assert.equal(w.toString('ascii', 8, 12), 'WAVE')
  assert.equal(w.readUInt32LE(24), SYNTH_RATE)
  assert.equal(w.readUInt32LE(40), RECIPES.click.seconds * SYNTH_RATE * 2)
  assert.equal(w.length, 44 + w.readUInt32LE(40))
})
