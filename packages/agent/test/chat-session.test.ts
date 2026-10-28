/**
 * 对话改走 dsh 会话（ADR-002）：session 命名、复用、第 21 条重建、dsh 不可用回退、任务 session 不受影响。
 * 离线运行，假的会话引擎只记录调用序列。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import type { PluginContext, ToolDefinition } from '@toolbox/plugin-sdk'
import { buildPatch } from '../src/dsh/bridge'
import { taskSessionIdOf } from '@toolbox/office'
import {
  ChatSessionTracker, chatSessionIdOf, DshBridge, ExpertRunner, isChatSessionId,
  type AgentEvent, type ChatMessage, type ChatSessionEngine, type ExpertCore,
} from '../src/index'

const ctx: PluginContext = { dataDir: '.', settings: {}, log: () => {}, progress: () => {}, cloud: async () => ({}) }

function fakeSessions(ready = true) {
  const calls: { sessionId: string; text: string }[] = []
  const engine: ChatSessionEngine & { ok: boolean } = {
    ok: ready,
    ready: async () => engine.ok,
    promptChat: async (sessionId, text, o) => {
      calls.push({ sessionId, text })
      o.onEvent({ type: 'text', delta: `回复${calls.length}` })
    },
  }
  return { engine, calls }
}

function fakeCore() {
  const direct: ChatMessage[][] = []
  const core: ExpertCore = {
    toolsOf: () => [],
    chat: async (messages, onEvent) => {
      direct.push(messages)
      onEvent({ type: 'text', delta: '直连回复' })
      onEvent({ type: 'done' })
    },
  }
  return { core, direct }
}

/** 模拟渲染层：每次发送带上完整历史 */
async function send(runner: ExpertRunner, history: ChatMessage[], text: string, sessions: ChatSessionEngine | undefined, conversationId = 'conv1') {
  history.push({ role: 'user', content: text })
  const events: AgentEvent[] = []
  await runner.chat(history, (e) => events.push(e), { conversationId, sessions })
  history.push({ role: 'assistant', name: 'guan', content: '好的' })
  return events
}
const speaker = (events: AgentEvent[]) => events.find((e) => e.type === 'speaker') as Extract<AgentEvent, { type: 'speaker' }>

test('chatSessionIdOf：chat-<id>，私聊 / 重建带后缀，非法 id 拒绝', () => {
  assert.equal(chatSessionIdOf('abc'), 'chat-abc')
  assert.equal(chatSessionIdOf('abc', { expert: 'tu' }), 'chat-abc_dm_tu')
  assert.equal(chatSessionIdOf('abc', { rebuild: 'k2' }), 'chat-abc.k2')
  for (const bad of ['', 'a b', 'a/b', 'a@b', '../x', 'x'.repeat(81)]) assert.throws(() => chatSessionIdOf(bad), /对话 id/, bad)
  assert.throws(() => chatSessionIdOf('abc', { expert: 'a b' }))
  assert.equal(isChatSessionId('chat-abc'), true)
  assert.equal(isChatSessionId('office-butler@t1'), false)
})

test('同一对话连续三轮用同一个 session，只有第一轮折叠历史', async () => {
  const { engine, calls } = fakeSessions()
  const { core, direct } = fakeCore()
  const runner = new ExpertRunner(core)
  const history: ChatMessage[] = [{ role: 'user', content: '更早的问题' }, { role: 'assistant', name: 'guan', content: '更早的回答' }]
  for (const t of ['第一问', '第二问', '第三问']) await send(runner, history, t, engine)
  assert.deepEqual(calls.map((c) => c.sessionId), ['chat-conv1', 'chat-conv1', 'chat-conv1'])
  assert.match(calls[0].text, /更早的问题/, '新 session 的第一条带上历史')
  assert.doesNotMatch(calls[1].text, /更早的问题|第一问/, '之后每轮只发新消息')
  assert.match(calls[1].text, /第二问/)
  assert.equal(direct.length, 0)
})

test('第 21 条用户消息触发重建：换新 session、历史折叠进第一条、事件可追溯', async () => {
  const { engine, calls } = fakeSessions()
  const runner = new ExpertRunner(fakeCore().core)
  const history: ChatMessage[] = []
  const all: AgentEvent[][] = []
  for (let i = 1; i <= 21; i++) all.push(await send(runner, history, `问题${i}`, engine))
  const ids = calls.map((c) => c.sessionId)
  assert.equal(new Set(ids.slice(0, 20)).size, 1)
  assert.equal(ids[0], 'chat-conv1')
  assert.notEqual(ids[20], ids[0])
  assert.match(ids[20], /^chat-conv1\.[a-z0-9]+$/)
  assert.equal(speaker(all[20]).rebuilt, 'length')
  assert.equal(speaker(all[20]).sessionId, ids[20])
  assert.match(calls[20].text, /问题1\b[\s\S]*问题21/, '重建后的第一条带着完整历史')
  assert.equal(speaker(all[0]).rebuilt, undefined)
})

test('闲置超过 30 分钟也重建（假时钟）', () => {
  let now = 1_000
  const t = new ChatSessionTracker(() => now)
  const a = t.next('c')
  now += 29 * 60_000
  assert.equal(t.next('c').sessionId, a.sessionId)
  now += 31 * 60_000
  const b = t.next('c')
  assert.equal(b.rebuilt, 'idle')
  assert.notEqual(b.sessionId, a.sessionId)
})

test('dsh 不可用：回退直连，事件带 engine:direct；恢复后重建 session 不丢上下文', async () => {
  const { engine, calls } = fakeSessions(false)
  const { core, direct } = fakeCore()
  const runner = new ExpertRunner(core)
  const history: ChatMessage[] = []
  const ev1 = await send(runner, history, '第一问', engine)
  assert.equal(speaker(ev1).engine, 'direct')
  assert.match(speaker(ev1).reason ?? '', /dsh 不可用/)
  assert.equal(direct.length, 1)
  assert.equal(calls.length, 0)
  // 没带对话 id / 没有引擎 → 同样直连并留痕
  assert.equal(speaker(await send(runner, history, '第二问', undefined)).engine, 'direct')
  engine.ok = true
  const ev3 = await send(runner, history, '第三问', engine)
  assert.equal(speaker(ev3).engine, 'dsh')
  assert.match(calls[0].text, /第一问[\s\S]*第三问/, '回到 dsh 时把直连期间的历史补进新 session')
})

test('任务 session 不受影响：命名不变，桥只对 chat- 会话收窄，office- 会话照常执行', async () => {
  assert.equal(taskSessionIdOf('editor', 't1'), 'office-editor@t1')
  assert.equal(isChatSessionId(taskSessionIdOf('editor', 't1')), false)

  const tool: ToolDefinition = { name: 'probe.x', description: 'x', parameters: { type: 'object', properties: {} }, run: async () => ({ ran: true }) }
  const patch = buildPatch({ bridgeUrl: 'http://x', pluginPath: '/p.mjs', tools: [{ wireName: 'probe__x', def: tool }], model: 'm', contextWindow: 1, maxTokens: 1, toolTimeoutMs: 1, restrict: { 'office-editor': ['probe__x'] }, restrictPrefix: 'office-', chat: { prefix: 'chat-', tools: ['probe__x'] } })
  const cfg = (patch.find((r: any) => r.insert) as any).insert.find((r: any) => r.id === 'toolbox-bridge').config
  assert.deepEqual(cfg.restrict, { 'office-editor': ['probe__x'] })
  assert.equal(cfg.restrictPrefix, 'office-')
  assert.deepEqual(cfg.chat, { prefix: 'chat-', tools: ['probe__x'] })

  const bridge = new DshBridge(ctx, { kind: 'openai', baseURL: 'http://127.0.0.1:1' })
  bridge.setTools([tool])
  bridge.chatToolOf = (sid) => (sid === 'chat-allowed' ? tool : undefined)
  await bridge.start()
  try {
    const call = async (sessionId: string) => (await (await fetch(`${bridge.url}/tools/invoke`, { method: 'POST', headers: { authorization: `Bearer ${bridge.secret}` }, body: JSON.stringify({ name: 'probe__x', input: {}, sessionId }) })).json()) as any
    assert.equal((await call('office-editor@t1')).ok, true)
    assert.equal((await call('chat-allowed')).ok, true)
    const denied = await call('chat-other')
    assert.equal(denied.ok, false)
    assert.match(denied.error, /没有工具/)
  } finally {
    await bridge.stop()
  }
})
