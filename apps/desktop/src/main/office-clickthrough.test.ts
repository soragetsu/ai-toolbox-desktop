import { test } from 'node:test'
import assert from 'node:assert/strict'
import { outputPreviewKind } from '../renderer/src/lib/output-preview'
import { chatForTask, resolveTaskFocus } from '../renderer/src/lib/office-focus'

const out = (kind: any, ref?: string) => ({ kind, ref })

test('outputPreviewKind：video / image 以 kind 为准，有无后缀都进窗内预览', () => {
  assert.equal(outputPreviewKind(out('video', 'C:\w\final.mp4')), 'video')
  assert.equal(outputPreviewKind(out('video', 'C:\w\noext')), 'video')
  assert.equal(outputPreviewKind(out('image', 'a.png')), 'image')
})

test('outputPreviewKind：kind=file 但后缀是图片 / 视频，也走窗内预览（不再落到 other）', () => {
  assert.equal(outputPreviewKind(out('file', 'x/final.MP4')), 'video')
  assert.equal(outputPreviewKind(out('file', 'x/cover.jpeg')), 'image')
  assert.equal(outputPreviewKind(out('card', 'x/clip.webm')), 'video')
})

test('outputPreviewKind：json / md / 文本 / 其它 / 无 ref', () => {
  assert.equal(outputPreviewKind(out('file', 'a/analysis.json')), 'json')
  assert.equal(outputPreviewKind(out('file', 'a/拆片报告.md')), 'markdown')
  assert.equal(outputPreviewKind(out('file', 'a/s.srt')), 'text')
  assert.equal(outputPreviewKind(out('file', 'a/pack.zip')), 'other')
  assert.equal(outputPreviewKind(out('text')), 'text')
})

test('resolveTaskFocus：存在才聚焦，active 取活动任务，未同步返回 null', () => {
  const tasks = { t1: {}, t2: {} }
  assert.deepEqual(resolveTaskFocus('t2', 't1', tasks), { id: 't2' })
  assert.deepEqual(resolveTaskFocus('active', 't1', tasks), { id: 't1' })
  assert.equal(resolveTaskFocus('active', null, tasks), null)
  assert.equal(resolveTaskFocus('t9', 't1', tasks), null)
  assert.equal(resolveTaskFocus(null, 't1', tasks), null)
  assert.equal(resolveTaskFocus('toString', 't1', tasks), null)
})

test('resolveTaskFocus：同一任务连点两次，每次（新 query）都能再次解析出聚焦', () => {
  const tasks = { t1: {} }
  const first = resolveTaskFocus('t1', null, tasks)
  const second = resolveTaskFocus('t1', null, tasks)
  assert.deepEqual(first, { id: 't1' })
  assert.deepEqual(second, { id: 't1' })
})

test('chatForTask：有 taskId 关联的会话则返回，没有则 undefined', () => {
  const chats = [{ id: 'c1' }, { id: 'c2', taskId: 't1' }, { id: 'c3', taskId: 't2' }]
  assert.equal(chatForTask(chats, 't1')?.id, 'c2')
  assert.equal(chatForTask(chats, 't9'), undefined)
  assert.equal(chatForTask(undefined, 't1'), undefined)
})
