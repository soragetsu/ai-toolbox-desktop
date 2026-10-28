/**
 * 产出浮层锚点：墙上第 n 个画框按「当前任务第 n 条」取数，锚点解析失败兜底到老板桌（不许静默）。
 * 回归的是 docs/TASK-OUTPUT-ANCHOR.md 的 bug：17 条产出时第 9 条以后 gallery:9..17 没有画框。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { OutputRef } from '@toolbox/office'
import { ANCHOR_FALLBACK, resolveAnchor, wallOutput, wallOutputs } from './output-anchor'

const out = (id: string, taskId: string): OutputRef => ({ id, taskId, stepId: 's', employeeId: 'e', kind: 'video', name: `${id}.mp4`, at: 0 })
/** 一条任务就有 17 条产出（真机现场：第 9 条起是视频） */
const many = Array.from({ length: 17 }, (_, i) => out(`o${i + 1}`, 'A'))
const mixed = [out('a1', 'A'), out('a2', 'A'), out('b1', 'B'), out('b2', 'B'), out('b3', 'B')]

test('wallOutput：墙上第 n 个画框取当前任务第 n 条，不是全局第 n 条', () => {
  assert.equal(wallOutput(mixed, 'B', 1)?.id, 'b1')
  assert.equal(wallOutput(mixed, 'B', 3)?.id, 'b3')
  assert.equal(wallOutput(mixed, 'B', 4), null, '当前任务只有 3 条，第 4 个画框没有产出')
  assert.equal(wallOutput(mixed, 'A', 2)?.id, 'a2')
})

test('wallOutput：第 9 / 13 / 17 条在当前任务里取得出来（原来这些 slot 超出 8 个画框）', () => {
  assert.equal(wallOutput(many, 'A', 9)?.id, 'o9')
  assert.equal(wallOutput(many, 'A', 13)?.id, 'o13')
  assert.equal(wallOutput(many, 'A', 17)?.id, 'o17')
})

test('wallOutput：没有当前任务时退回全局列表，越界 / 非数字都给 null', () => {
  assert.equal(wallOutput(mixed, null, 4)?.id, 'b2')
  assert.equal(wallOutput(mixed, null, 0), null)
  assert.equal(wallOutput(mixed, null, -1), null)
  assert.equal(wallOutput(mixed, null, Number.NaN), null)
  assert.equal(wallOutput([], 'A', 1), null)
})

test('wallOutputs：成果墙只画当前任务的产出，没有任务才画全局', () => {
  assert.deepEqual(wallOutputs(mixed, 'B').map((o) => o.id), ['b1', 'b2', 'b3'])
  assert.deepEqual(wallOutputs(mixed, null).map((o) => o.id), ['a1', 'a2', 'b1', 'b2', 'b3'])
})

test('resolveAnchor：gallery:9 / 17 解析失败兜底到 bossDesk，并报告 fellBack（调用方负责 warn）', () => {
  const gallery = new Set(['gallery:1', 'gallery:8'])
  const probe = (t: string) => (gallery.has(t) || t === ANCHOR_FALLBACK ? { t } : null)
  for (const target of ['gallery:9', 'gallery:13', 'gallery:17']) {
    const r = resolveAnchor(target, probe)
    assert.deepEqual(r.pos, { t: ANCHOR_FALLBACK })
    assert.equal(r.used, ANCHOR_FALLBACK)
    assert.equal(r.fellBack, true)
  }
})

test('resolveAnchor：画框存在就用画框，不算兜底', () => {
  const probe = (t: string) => (t === 'gallery:3' || t === ANCHOR_FALLBACK ? { t } : null)
  const r = resolveAnchor('gallery:3', probe)
  assert.deepEqual(r.pos, { t: 'gallery:3' })
  assert.equal(r.used, 'gallery:3')
  assert.equal(r.fellBack, false)
})

test('resolveAnchor：老板桌也解析不出来（场景未就绪）不递归、不自造坐标', () => {
  const r = resolveAnchor('gallery:9', () => null)
  assert.equal(r.pos, null)
  assert.equal(r.used, null)
  assert.equal(r.fellBack, true)
  const desk = resolveAnchor(ANCHOR_FALLBACK, () => null)
  assert.equal(desk.pos, null)
  assert.equal(desk.fellBack, false)
})
