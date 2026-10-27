import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assertReadable, emptyUntilReady, READ_OUTSIDE_ERROR } from './read-guard'

const base = realpathSync(mkdtempSync(join(tmpdir(), 'rg-')))
const data = join(base, 'data'), ws = join(base, 'workspaces'), other = join(base, 'other')
for (const d of [data, ws, other]) mkdirSync(d)
writeFileSync(join(data, 'a.md'), 'a')
writeFileSync(join(ws, 'b.json'), '{}')
writeFileSync(join(other, 'secret.txt'), 's')
const roots = [data, ws]

test('readText 围栏：根内放行', async () => {
  assert.equal(await assertReadable(roots, join(data, 'a.md')), join(data, 'a.md'))
  assert.equal(await assertReadable(roots, join(ws, 'b.json')), join(ws, 'b.json'))
})
test('readText 围栏：根外 / 根本身 / 不存在被拒', async () => {
  await assert.rejects(assertReadable(roots, join(other, 'secret.txt')), { message: READ_OUTSIDE_ERROR })
  await assert.rejects(assertReadable(roots, data), { message: READ_OUTSIDE_ERROR })
  await assert.rejects(assertReadable(roots, join(data, 'nope.md')), { message: READ_OUTSIDE_ERROR })
  await assert.rejects(assertReadable([], join(data, 'a.md')), { message: READ_OUTSIDE_ERROR })
})
test('readText 围栏：.. 逃逸被拒', async () => {
  await assert.rejects(assertReadable(roots, join(data, '..', 'other', 'secret.txt')), { message: READ_OUTSIDE_ERROR })
})
test('readText 围栏：符号连结逃逸被拒（无权限创建连结时跳过）', async (t) => {
  const link = join(data, 'link.txt')
  try { symlinkSync(join(other, 'secret.txt'), link) } catch { return t.skip('无法创建符号连结') }
  await assert.rejects(assertReadable(roots, link), { message: READ_OUTSIDE_ERROR })
})

test('办公室 handler：初始化前返回空结果，就绪后走真实实现', async () => {
  let ready = false
  const employees = emptyUntilReady(() => ready, async () => ['e1'], [] as string[])
  const tasks = emptyUntilReady(() => ready, async () => ['t1'], [] as string[])
  assert.deepEqual(await employees(), [])
  assert.deepEqual(await tasks(), [])
  ready = true
  assert.deepEqual(await employees(), ['e1'])
  assert.deepEqual(await tasks(), ['t1'])
})
