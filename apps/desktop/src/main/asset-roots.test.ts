import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join, sep } from 'node:path'
import { isInsideAny } from './asset-roots'
import { outputsOf } from './office-outputs'

const A = join(process.cwd(), 'ra'), B = join(process.cwd(), 'rb')

test('isInsideAny: 命中任一根', () => {
  assert.equal(isInsideAny([A, B], join(A, 'x.mp4')), true)
  assert.equal(isInsideAny([A, B], join(B, 'sub', 'y.mp4')), true)
})
test('isInsideAny: 越界 / 根本身 / 兄弟目录 / 非字符串均为 false', () => {
  assert.equal(isInsideAny([A, B], join(A, '..', 'c', 'x.mp4')), false)
  assert.equal(isInsideAny([A, B], join(A, '..', 'ab', 'x.mp4')), false)
  assert.equal(isInsideAny([A, B], A), false)
  assert.equal(isInsideAny([A, B], A + sep), false)
  assert.equal(isInsideAny([], join(A, 'x')), false)
  assert.equal(isInsideAny([A], 123 as any), false)
})
test('isInsideAny: 尾分隔符的根也能命中', () => {
  assert.equal(isInsideAny([A + sep], join(A, 'x.mp4')), true)
})

test('outputsOf: composite → images → path，去重，kind 按扩展名', () => {
  const r = outputsOf({ composite: 'D:/o/final.mp4', images: ['D:/o/a.png', 'D:/o/final.mp4'], path: 'D:/o/a.png' })
  assert.deepEqual(r.map((x) => x.ref), ['D:/o/final.mp4', 'D:/o/a.png'])
  assert.deepEqual(r.map((x) => x.kind), ['video', 'image'])
  assert.equal(r[0].name, 'final.mp4')
})
test('outputsOf: layer / sfxTrack 紧随 composite；上限 20', () => {
  const r = outputsOf({ composite: 'c.mp4', layer: 'l.mov', sfxTrack: 's.wav', images: Array.from({ length: 30 }, (_, i) => `i${i}.png`) })
  assert.deepEqual(r.slice(0, 3).map((x) => x.kind), ['video', 'video', 'audio'])
  assert.equal(r.length, 20)
})
test('outputsOf: 旧字段行为不变；非对象不抛', () => {
  assert.deepEqual(outputsOf({ videos: [{ path: 'v.webm' }] }).map((x) => x.kind), ['video'])
  assert.deepEqual(outputsOf(null), [])
})
