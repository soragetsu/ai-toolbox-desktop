import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PluginContext } from '@toolbox/plugin-sdk'
import { DshAdapter } from '../src/dsh-adapter'

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

test('DshAdapter：DeepSeek 默认宣告 1M 上下文，显式配置仍可覆盖', () => {
  const ctx: PluginContext = { dataDir: mkdtempSync(join(tmpdir(), 'dsh-context-')), settings: {}, log: () => {}, progress: () => {}, cloud: async () => ({}) }
  assert.equal(new DshAdapter(ctx).contextWindow, 1_000_000)
  assert.equal(new DshAdapter(ctx, { contextWindow: 128_000 }).contextWindow, 128_000)
})

/** 不起真实 dsh：替换 start / teardown / turn，只数生命周期调用次数 */
function fakeAdapter() {
  const ctx: PluginContext = { dataDir: mkdtempSync(join(tmpdir(), 'dsh-life-')), settings: {}, log: () => {}, progress: () => {}, cloud: async () => ({}) }
  const a = new DshAdapter(ctx, { sessionBuiltins: { 'office-editor': ['write'] } }) as any
  const stats = { starts: 0, teardowns: 0, alive: 0, maxAlive: 0, turns: 0, sessionIds: [] as string[] }
  a.start = async function (this: any, tools?: unknown) {
    stats.starts++
    this.tools = tools ?? this.tools
    this.dirty = false
    await sleep(20) // 启动耗时：并发的调用者在这段时间里都会到达
    stats.alive++
    stats.maxAlive = Math.max(stats.maxAlive, stats.alive)
    this.rpc = { alive: true }
  }
  a.teardown = async function (this: any) {
    stats.teardowns++
    if (this.rpc) stats.alive--
    this.rpc = undefined
    await sleep(5)
  }
  a.turn = async (sessionId: string) => { stats.turns++; stats.sessionIds.push(sessionId); await sleep(10); return { text: 'ok' } }
  return { a, stats }
}

test('DshAdapter：员工变更后并发 prompt 只重启一次，不留孤儿进程', async () => {
  const { a, stats } = fakeAdapter()
  await Promise.all(Array.from({ length: 5 }, (_, i) => a.promptSession(`office-e${i}`, 'hi')))
  assert.equal(stats.starts, 1, '冷启动：5 个并发 prompt 只启动一次')
  assert.equal(stats.turns, 5)

  a.updateSessions({ sessionBuiltins: { 'office-editor': ['write', 'pwsh'] } })
  await Promise.all(Array.from({ length: 5 }, (_, i) => a.promptSession(`office-e${i}`, 'hi')))
  assert.equal(stats.starts, 2, '配置变化：5 个并发 prompt 只重启一次')
  assert.equal(stats.maxAlive, 1, '任何时刻最多一个 dsh 进程')
  assert.equal(stats.alive, 1)
  assert.equal(a.active, 0, '回合计数归零')
})

test('DshAdapter：新任务会话不需要 updateSessions，也不会重启 dsh', async () => {
  const { a, stats } = fakeAdapter()
  await a.promptSession('office-editor@task_a', '第一次')
  await a.promptSession('office-editor@task_a', '同任务继续')
  await a.promptSession('office-editor@task_b', '新任务')
  assert.equal(stats.starts, 1)
  assert.equal(stats.teardowns, 1, '只有冷启动前的清理，没有新任务导致的重启')
  assert.equal(a.dirty, false)
  assert.deepEqual(stats.sessionIds, ['office-editor@task_a', 'office-editor@task_a', 'office-editor@task_b'])
})

test('DshAdapter：有进行中的回合时配置变化不重启，空闲后下一次 prompt 再重启', async () => {
  const { a, stats } = fakeAdapter()
  await a.promptSession('office-a', 'hi')
  let release!: () => void
  a.turn = () => new Promise((r) => { release = () => r({ text: 'ok' }) })
  const long = a.promptSession('office-a', 'long')
  await sleep(5)
  a.updateSessions({ sessionBuiltins: {} })
  a.turn = async () => ({ text: 'ok' })
  await a.promptSession('office-b', 'hi')
  assert.equal(stats.starts, 1, '还有回合在跑：不重启')
  release()
  await long
  await a.promptSession('office-b', 'hi')
  assert.equal(stats.starts, 2, '空闲后重启')
  assert.equal(stats.maxAlive, 1)
})

test('DshAdapter：启动失败不卡死后续调用', async () => {
  const { a, stats } = fakeAdapter()
  const ok = a.start
  let fail = true
  a.start = async function (this: any, tools: unknown) {
    if (fail) { stats.starts++; throw new Error('boom') }
    return ok.call(this, tools)
  }
  await assert.rejects(a.promptSession('office-a', 'hi'), /boom/)
  fail = false
  await a.promptSession('office-a', 'hi')
  assert.equal(a.active, 0)
  assert.equal(stats.alive, 1)
})
