/** 直连事件流水 agent-events.jsonl + 取消后只留 1 条终止记录 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PluginContext, ToolDefinition } from '@toolbox/plugin-sdk'
import { DirectAdapter, DirectOfficeEngine, SessionGuard, EVENT_LOG_FILE, type AgentEvent, type ToolGate } from '../src/index'

const ctx: PluginContext = { dataDir: '.', settings: {}, log: () => {}, progress: () => {}, cloud: async () => ({}) }
const tool = (name: string, run: ToolDefinition['run']): ToolDefinition => ({ name, description: name, parameters: { type: 'object', properties: {} }, run })
const call = (id: string, name: string, args: unknown) => ({ id, type: 'function' as const, function: { name: name.replace(/\./g, '__'), arguments: JSON.stringify(args) } })
const scripted = (...msgs: any[]) => { let i = 0; return { chat: async () => ({ message: msgs[Math.min(i++, msgs.length - 1)] }) } as any }
const read = (dir: string) => readFileSync(join(dir, EVENT_LOG_FILE), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
const mk = (provider: any, ws: string) => {
  const a = new DirectAdapter(ctx, () => ({ provider, model: 'm' }))
  a.workspaceOf = () => ws
  return a
}

test('直连回合落 agent-events.jsonl：tool_call / tool_result 可解析，command 与 Key 不落盘，最后一条 step_end', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'evlog-'))
  const a = mk(scripted({ role: 'assistant', content: '', tool_calls: [call('c1', 'x.ok', { command: 'rm -rf secret-dir', apiKey: 'sk-abcdefghijklmnop', n: 1 })] }, { role: 'assistant', content: '好了' }), ws)
  await a.chat([{ role: 'user', content: 'hi' }], [tool('x.ok', async () => ({ done: true }))], () => {}, { sessionId: 's1' })
  const rows = read(ws)
  assert.ok(rows.some((r) => r.type === 'tool_call' && r.name === 'x.ok'))
  assert.ok(rows.some((r) => r.type === 'tool_result' && r.name === 'x.ok'))
  const raw = readFileSync(join(ws, EVENT_LOG_FILE), 'utf8')
  assert.ok(!raw.includes('rm -rf') && !raw.includes('sk-abcdefghijklmnop'))
  assert.equal(rows.at(-1).type, 'step_end')
  assert.equal(rows.at(-1).status, 'ok')
  assert.equal(rows.at(-1).calls, 1)
})

test('工具报错：tool_error 带截断的错误原文', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'evlog-'))
  const a = mk(scripted({ role: 'assistant', content: '', tool_calls: [call('c1', 'x.bad', {})] }, { role: 'assistant', content: 'ok' }), ws)
  await a.chat([{ role: 'user', content: 'hi' }], [tool('x.bad', async () => { throw new Error('读图额度用完 ' + 'z'.repeat(2000)) })], () => {}, { sessionId: 's1' })
  const err = read(ws).find((r) => r.type === 'tool_error')
  assert.ok(err && err.error.startsWith('读图额度用完'))
  assert.ok(err.error.length < 700)
})

test('取消后再次请求工具：只留 1 条终止记录，不再逐条回「不再执行工具」', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'evlog-'))
  const guard = new SessionGuard()
  const ac = new AbortController()
  let ran = 0
  const t = tool('x.slow', async () => { ran++; return {} })
  const provider = scripted({ role: 'assistant', content: '', tool_calls: [call('a', 'x.slow', {}), call('b', 'x.slow', {}), call('c', 'x.slow', {})] }, { role: 'assistant', content: 'x' })
  const a = mk(provider, ws)
  const inner: ToolGate = { check: async () => { ac.abort(); guard.end('s1'); return { ok: true } } }
  a.gate = guard.wrap(inner)
  const evs: AgentEvent[] = []
  await a.chat([{ role: 'user', content: 'hi' }], [t], (e) => evs.push(e), { sessionId: 's1', signal: ac.signal })
  // 第 1 个调用在审批时被取消并已放行；其余 2 个不再执行、不再回拒绝
  assert.equal(evs.filter((e) => e.type === 'tool_result').length, 1)
  assert.equal(evs.filter((e) => e.type === 'tool_result' && e.error).length, 0)
  assert.equal(ran, 1)
  const rows = read(ws)
  assert.equal(rows.at(-1).type, 'step_end')
  assert.equal(rows.at(-1).status, 'cancelled')
  assert.equal(rows.filter((r) => r.type === 'step_end').length, 1)

  // 引擎出口：dsh 一类不会停的来源，已结束会话只放行 1 条终止记录
  guard.end('s2')
  const pass = [0, 1, 2, 3, 4].map(() => guard.forward('s2', { type: 'tool_result', name: 'x', output: { error: '任务已取消，不再执行工具' }, error: true } as AgentEvent))
  assert.deepEqual(pass, [true, false, false, false, false])
  assert.equal(guard.forward('s2', { type: 'tool_call', name: 'x', input: {} }), false)
})

test('DirectOfficeEngine：取消后正常结束本轮（抛已取消），不产生拒绝事件刷屏', async () => {
  const ws = mkdtempSync(join(tmpdir(), 'evlog-'))
  const guard = new SessionGuard()
  const ac = new AbortController()
  const a = mk(scripted({ role: 'assistant', content: '', tool_calls: [call('a', 'x.t', {}), call('b', 'x.t', {})] }), ws)
  a.gate = guard.wrap({ check: async () => { ac.abort(); return { ok: true } } })
  const seen: AgentEvent[] = []
  const eng = new DirectOfficeEngine(a, () => [tool('x.t', async () => ({}))], { guard, onEvent: (_s, e) => seen.push(e) })
  await assert.rejects(eng.prompt({ sessionId: 's9', employee: { tools: ['x.t'] } as any, text: 'go', taskId: 't', signal: ac.signal } as any), /已取消/)
  assert.equal(seen.filter((e) => e.type === 'tool_result' && e.error).length, 0)
  assert.ok(existsSync(join(ws, EVENT_LOG_FILE)))
})
