/**
 * 工具的 ctx.workspace：DshBridge / DirectAdapter 执行工具时按会话注入任务工作区（render-kit 自定义层等用它做路径围栏）。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import type { PluginContext, ToolDefinition } from '@toolbox/plugin-sdk'
import { DirectAdapter, DshBridge } from '../src/index'

const ctx: PluginContext = { dataDir: '.', settings: {}, log: () => {}, progress: () => {}, cloud: async () => ({}) }
const echo: ToolDefinition = { name: 'probe.ws', description: 'x', parameters: { type: 'object', properties: {} }, run: async (_i, c) => ({ workspace: c.workspace ?? null }) }

test('DshBridge：/tools/invoke 按 sessionId 注入 ctx.workspace；没有映射时不带', async () => {
  const bridge = new DshBridge(ctx, { kind: 'openai', baseURL: 'http://127.0.0.1:1' })
  bridge.setTools([echo])
  bridge.workspaceOf = (sid) => (sid === 'office-editor' ? 'C:\\ws\\task-1' : undefined)
  await bridge.start()
  try {
    const call = async (sessionId?: string) => (await (await fetch(`${bridge.url}/tools/invoke`, { method: 'POST', headers: { authorization: `Bearer ${bridge.secret}` }, body: JSON.stringify({ name: 'probe__ws', input: {}, ...(sessionId ? { sessionId } : {}) }) })).json()) as any
    assert.deepEqual((await call('office-editor')).output, { workspace: 'C:\\ws\\task-1' })
    assert.deepEqual((await call('chat-1')).output, { workspace: null })
    assert.deepEqual((await call()).output, { workspace: null })
  } finally {
    await bridge.stop()
  }
})

test('DirectAdapter：工具调用按会话注入 ctx.workspace', async () => {
  let step = 0
  const provider = {
    chat: async () => (step++ === 0
      ? { message: { role: 'assistant', content: '', tool_calls: [{ id: 't1', type: 'function', function: { name: 'probe__ws', arguments: '{}' } }] } }
      : { message: { role: 'assistant', content: '好了' } }),
  }
  const a = new DirectAdapter(ctx, () => ({ provider: provider as any, model: 'm' }))
  a.workspaceOf = (sid) => (sid === 's1' ? '/ws/t1' : undefined)
  const out: any[] = []
  await a.chat([{ role: 'user', content: 'hi' }], [echo], (e) => { if (e.type === 'tool_result') out.push(e.output) }, { sessionId: 's1' })
  assert.deepEqual(out, [{ workspace: '/ws/t1' }])
})
