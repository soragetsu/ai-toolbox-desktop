import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createDebouncedSaver, HISTORY_MAX_CHARS, HISTORY_MAX_MESSAGES, restoreConversation, toHistory, withFileContext } from './useThreads'
import type { Item } from './types'

const user = (id: number, text: string, extra: Partial<Extract<Item, { kind: 'user' }>> = {}): Item => ({ kind: 'user', id: `u${id}`, text, mentions: [], ...extra })
const expert = (id: number, text: string): Item => ({ kind: 'expert', id: `e${id}`, expert: 'host', parts: [{ kind: 'text', text }], done: true })
const chars = (h: { content: string }[]) => h.reduce((n, m) => n + m.content.length, 0)

test('25 条消息：toHistory 返回 ≤24 条 + 1 条省略占位', () => {
  const items = Array.from({ length: 25 }, (_, i) => user(i, `第${i}条`))
  const h = toHistory(items)
  assert.equal(h.length, HISTORY_MAX_MESSAGES + 1)
  assert.match(h[0].content, /更早 1 条对话已省略/)
  assert.equal(h[1].content, '第1条')
  assert.equal(h[h.length - 1].content, '第24条')
  assert.equal(toHistory(items.slice(0, 24)).length, 24)
})

test('超长单条消息：截断而不是整条丢，总字符不超过上限', () => {
  const items: Item[] = [user(0, '问题'), expert(1, 'x'.repeat(100000)), user(2, '继续')]
  const h = toHistory(items)
  assert.equal(h.length, 3)
  assert.ok(chars(h) <= HISTORY_MAX_CHARS)
  assert.ok(h[1].content.length > 1000 && h[1].content.length < 100000)
  assert.equal(h[0].content, '问题')
  assert.equal(h[2].content, '继续')
})

test('带 files 的消息：文件段完整保留，截断只动正文', () => {
  const files = [{ kind: 'video' as const, name: 'a.mp4', path: 'C:\素材\a.mp4' }]
  const workDir = 'C:\proj'
  const fileBlock = withFileContext('', files, workDir)
  const items: Item[] = [user(0, 'y'.repeat(60000), { files, workDir }), expert(1, '好')]
  const h = toHistory(items)
  assert.ok(chars(h) <= HISTORY_MAX_CHARS)
  assert.ok(h[0].content.endsWith(fileBlock))
  // 不超限时与 withFileContext 的产出逐字相同
  const small = toHistory([user(0, '看看这个', { files, workDir })])
  assert.equal(small[0].content, withFileContext('看看这个', files, workDir))
})

test('restoreConversation：丢弃坏结构，流式中断的消息收尾', () => {
  assert.equal(restoreConversation(null), null)
  assert.equal(restoreConversation({ id: 1 }), null)
  const c = restoreConversation({
    id: 'c', createdAt: 5,
    threads: { group: [{ kind: 'expert', id: 'e', expert: 'host', parts: [{ kind: 'tool', id: 't', name: 'x', status: 'running' }] }] },
  })!
  const it = c.threads.group[0] as Extract<Item, { kind: 'expert' }>
  assert.equal(it.done, true)
  assert.equal((it.parts[0] as any).status, 'error')
})

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

test('hydrate 后无任何变更：保存一次，conversations 为 []', async () => {
  const saved: unknown[] = []
  // 全新配置：只有一条空白对话，过滤后为空；hydrate 完成时 effect 以此调用 schedule
  createDebouncedSaver((s) => void saved.push(s), 10).schedule({ active: 'c-1', conversations: [] })
  await wait(40)
  assert.deepEqual(saved, [{ active: 'c-1', conversations: [] }])
})

test('连续两次变更合并成一次写，写的是最后一次', async () => {
  const saved: unknown[] = []
  const saver = createDebouncedSaver((s) => void saved.push(s), 20)
  saver.schedule({ n: 1 })
  saver.schedule({ n: 2 })
  await wait(60)
  assert.deepEqual(saved, [{ n: 2 }])
  saver.schedule({ n: 3 })
  saver.cancel()
  await wait(40)
  assert.equal(saved.length, 1)
})

test('save 抛错 / reject：不崩，只 warn', async () => {
  const warns: unknown[][] = []
  const warn = (...a: unknown[]) => void warns.push(a)
  createDebouncedSaver(() => { throw new Error('同步炸') }, 5, warn).schedule({})
  createDebouncedSaver(async () => { throw new Error('磁盘只读') }, 5, warn).schedule({})
  await wait(40)
  assert.equal(warns.length, 2)
  assert.match(String(warns[0][0]), /保存对话失败/)
})
