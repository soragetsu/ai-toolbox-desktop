/**
 * 专家团（ExpertRunner）单元测试，离线运行：
 *   pnpm --filter @toolbox/agent test
 *
 * 前半部分用假的 core 验证分诊与交接：粘性发言、@ 顺序、handoff 切换与上限、私聊不注入 handoff。
 * 后半部分接真实的 AgentCore + DirectAdapter（假 LlmProvider），验证交接后中止本段、越权工具不被执行、
 * 不支持按轮工具的首选适配器自动让给兜底适配器。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { definePlugin, defineTool, type PluginContext, type ToolDefinition } from '@toolbox/plugin-sdk'
import {
  AgentCore, DirectAdapter, ExpertRunner, HANDOFF_TOOL, toConversation, BUILTIN_EXPERTS,
  type AgentAdapter, type AgentEvent, type ChatMessage, type CoreChatOptions, type ExpertCore, type LlmProvider, type LlmRequest,
} from '../src/index'

const ctx: PluginContext = {
  dataDir: '/tmp', settings: {}, log: () => {}, progress: () => {},
  cloud: async () => { throw new Error('不应调用云端') },
}

/** 从 system prompt 里认出当前是哪位专家 */
const whoIs = (messages: ChatMessage[]) => BUILTIN_EXPERTS.find((e) => messages[0].content.startsWith(`你是「AI 工具箱专家团」里的${e.name}`))!.id

type Turn = { expert: string; system: string; tools: string[] }
/** 假 core：script 决定每位专家这段做什么（返回要交接的对象，或只说话） */
function fakeCore(script: (expert: string, n: number) => { handoff?: string; text?: string }) {
  const turns: Turn[] = []
  const core: ExpertCore = {
    toolsOf: (ids) => ids.map((id) => ({ name: `${id}.do`, description: id, parameters: { type: 'object', properties: {} }, run: async () => ({ ok: id }) })),
    async chat(messages, onEvent, opts?: CoreChatOptions) {
      const expert = whoIs(messages)
      turns.push({ expert, system: messages[0].content, tools: (opts?.tools ?? []).map((t) => t.name) })
      const step = script(expert, turns.length)
      if (step.text) onEvent({ type: 'text', delta: step.text })
      if (step.handoff) {
        const t = opts!.tools!.find((x) => x.name === HANDOFF_TOOL)!
        onEvent({ type: 'tool_call', id: 'h', name: HANDOFF_TOOL, input: { expert: step.handoff } })
        const output = await t.run({ expert: step.handoff, reason: '接力' }, ctx)
        onEvent({ type: 'tool_result', id: 'h', name: HANDOFF_TOOL, output })
      }
      onEvent({ type: 'done' })
    },
  }
  return { core, turns }
}
async function collect(runner: ExpertRunner, messages: ChatMessage[], opts?: Parameters<ExpertRunner['chat']>[2]) {
  const events: AgentEvent[] = []
  await runner.chat(messages, (e) => events.push(e), opts)
  return events
}
const user = (content: string): ChatMessage => ({ role: 'user', content })
const speakers = (events: AgentEvent[]) => events.filter((e) => e.type === 'speaker').map((e) => (e as any).expert)

test('群聊：没有历史时由管家接待，之后沿用上一位发言的专家', async () => {
  const { core, turns } = fakeCore(() => ({ text: '好' }))
  const runner = new ExpertRunner(core)
  assert.deepEqual(speakers(await collect(runner, [user('你好')])), ['guan'])
  const history: ChatMessage[] = [user('出图'), { role: 'assistant', name: 'ya', content: '好了' }, user('再来一张')]
  const events = await collect(runner, history)
  assert.deepEqual(speakers(events), ['ya'])
  assert.equal(events.filter((e) => e.type === 'done').length, 1)
  assert.ok(turns[1].tools.includes('image.do') && turns[1].tools.includes(HANDOFF_TOOL))
})

test('@ 多位专家时按顺序依次发言，不注入 handoff，后一位能看到前一位的产出', async () => {
  const { core, turns } = fakeCore((e) => ({ text: e === 'nuan' ? '先道歉再补偿' : '私信送券' }))
  const events = await collect(new ExpertRunner(core), [user('差评怎么办')], { mentions: ['nuan', 'tuo', 'nobody'] })
  assert.deepEqual(speakers(events), ['nuan', 'tuo'])
  assert.ok(turns.every((t) => !t.tools.includes(HANDOFF_TOOL)))
  assert.match(turns[1].system, /暖暖（客服主管）[\s\S]*先道歉再补偿/)
})

test('handoff：切换专家与工具子集，交接工具的事件不外发', async () => {
  const { core, turns } = fakeCore((e) => (e === 'guan' ? { text: '请小雅来', handoff: 'ya' } : e === 'ya' ? { text: '图好了', handoff: 'jian' } : { text: '剪好了' }))
  const events = await collect(new ExpertRunner(core), [user('生成海报再剪成视频')])
  assert.deepEqual(events.map((e) => e.type), ['speaker', 'text', 'handoff', 'speaker', 'text', 'handoff', 'speaker', 'text', 'done'])
  assert.deepEqual(events.filter((e) => e.type === 'handoff').map((e: any) => [e.from, e.to, e.reason]), [['guan', 'ya', '接力'], ['ya', 'jian', '接力']])
  assert.deepEqual(turns.map((t) => t.expert), ['guan', 'ya', 'jian'])
  assert.deepEqual(turns[0].tools, [HANDOFF_TOOL])
  assert.ok(turns[2].tools.includes('editor.do') && !turns[2].tools.includes('image.do'))
  assert.match(turns[2].system, /小雅（视觉设计师）\n  说：图好了/)
})

test('handoff 最多 3 次，之后不再注入交接工具', async () => {
  const { core, turns } = fakeCore((e, n) => (n <= 3 ? { handoff: e === 'ya' ? 'jian' : 'ya' } : { text: '我直接回答' }))
  const events = await collect(new ExpertRunner(core), [user('来回踢')])
  assert.equal(events.filter((e) => e.type === 'handoff').length, 3)
  assert.equal(turns.length, 4)
  assert.ok(!turns[3].tools.includes(HANDOFF_TOOL))
})

test('私聊：固定专家，不注入 handoff', async () => {
  const { core, turns } = fakeCore(() => ({ text: '加好字幕了' }))
  const history: ChatMessage[] = [user('hi'), { role: 'assistant', name: 'ya', content: '在' }, user('加字幕')]
  const events = await collect(new ExpertRunner(core), history, { expert: 'jian' })
  assert.deepEqual(speakers(events), ['jian'])
  assert.deepEqual(turns[0].tools, ['editor.do'])
  assert.match(turns[0].system, /私聊/)
})

test('toConversation：去掉 system 与 name，其他专家的发言标名字，连续 assistant 合并', () => {
  const out = toConversation([
    { role: 'system', content: '旧的' }, user('做海报再剪'),
    { role: 'assistant', name: 'ya', content: '图好了' }, { role: 'assistant', name: 'jian', content: '剪好了' }, user('谢谢'),
  ], 'jian', BUILTIN_EXPERTS)
  assert.deepEqual(out, [user('做海报再剪'), { role: 'assistant', content: '[小雅（视觉设计师）]\n图好了\n\n剪好了' }, user('谢谢')])
})

/* ---------- 办公室名册 ---------- */

const ROSTER = [
  { id: 'butler', name: '管家', role: '经理 · 拆解派活' },
  { id: 'director', name: '爆款导演', role: '拆片 · 结构卡' },
]

test('办公室名册注入 system prompt：专家知道员工是谁，并引导用 @名字 派活', async () => {
  const { core, turns } = fakeCore(() => ({ text: '好' }))
  await collect(new ExpertRunner(core), [user('@爆款导演 你呢')], { roster: ROSTER })
  assert.match(turns[0].system, /办公室同事/)
  assert.match(turns[0].system, /爆款导演（拆片 · 结构卡）/)
  assert.match(turns[0].system, /@名字/)
})

test('没有名册时不追加办公室段落', async () => {
  const { core, turns } = fakeCore(() => ({ text: '好' }))
  await collect(new ExpertRunner(core), [user('你好')])
  assert.doesNotMatch(turns[0].system, /办公室同事/)
})

test('mentions 混入员工 id 时被忽略，专家 @ 路由与私聊仍正常', async () => {
  const { core, turns } = fakeCore((expert) => ({ text: expert }))
  const runner = new ExpertRunner(core)
  const events = await collect(runner, [user('@爆款导演 你呢')], { mentions: ['director', 'ya'] })
  assert.deepEqual(speakers(events), ['ya'])
  assert.deepEqual(turns.map((t) => t.expert), ['ya'])
  assert.ok(!turns[0].tools.includes(HANDOFF_TOOL))
  const priv = await collect(runner, [user('嗨')], { expert: 'jian', roster: ROSTER })
  assert.deepEqual(speakers(priv), ['jian'])
  assert.match(turns[1].system, /办公室同事/)
})

/* ---------- 接真实 AgentCore + DirectAdapter ---------- */

const ran: string[] = []
const plugin = (id: string) => definePlugin({
  id, name: id, version: '0.0.0',
  tools: [defineTool({ name: `${id}.run`, description: id, parameters: { type: 'object', properties: {} }, run: async () => (ran.push(id), { ok: true }) })],
})
/** 假模型：按专家返回预设的 assistant 消息（工具名已按 DirectAdapter 规则把 . 换成 __） */
function fakeProvider(script: (expert: string, req: LlmRequest) => ChatMessage) {
  const calls: { expert: string; tools: string[] }[] = []
  const provider: LlmProvider = {
    id: 'fake', protocol: 'openai',
    async chat(req, onText) {
      const expert = whoIs(req.messages)
      calls.push({ expert, tools: (req.tools ?? []).map((t) => t.name) })
      const message = script(expert, req)
      if (message.content) onText?.(message.content)
      return { message }
    },
  }
  return { provider, calls }
}
const callTool = (name: string, args: object): ChatMessage => ({ role: 'assistant', content: '', tool_calls: [{ id: name, type: 'function', function: { name, arguments: JSON.stringify(args) } }] })

test('真实内核：交接后本段立即结束，越权工具不被执行', async () => {
  ran.length = 0
  const { provider, calls } = fakeProvider((expert, req) => {
    const answered = req.messages.some((m) => m.role === 'tool')
    if (expert === 'guan') return callTool(HANDOFF_TOOL, { expert: 'ya', reason: '出图' })
    if (!answered) return callTool('editor__run', {})
    return { role: 'assistant', content: '剪辑不归我管' }
  })
  const core = new AgentCore(new DirectAdapter(ctx, () => ({ provider, model: 'm' })), ctx)
  for (const id of ['image', 'editor']) await core.use(plugin(id))
  const events = await collect(new ExpertRunner(core), [user('出图')])
  assert.deepEqual(calls.map((c) => c.expert), ['guan', 'ya', 'ya'])
  assert.deepEqual(calls[0].tools, [HANDOFF_TOOL])
  assert.deepEqual(calls[1].tools.sort(), [HANDOFF_TOOL, 'image__run'].sort())
  assert.deepEqual(ran, [])
  const blocked = events.find((e) => e.type === 'tool_result' && e.name === 'editor.run') as any
  assert.equal(blocked.error, true)
  assert.equal(events.filter((e) => e.type === 'done').length, 1)
})

test('首选适配器不支持按轮工具时，专家对话自动走兜底适配器且不算降级', async () => {
  const used: string[] = []
  const mk = (id: string, perTurnTools: boolean): AgentAdapter => ({
    id, perTurnTools, async start() {}, async stop() {},
    async chat(_m, tools: ToolDefinition[], onEvent) { used.push(`${id}:${tools.length}`); onEvent({ type: 'done' }) },
  })
  const core = new AgentCore(mk('dsh', false), ctx, { fallback: mk('direct', true) })
  await core.use(plugin('image'))
  await core.chat([user('hi')], () => {})
  await core.chat([user('hi')], () => {}, { tools: [] })
  assert.deepEqual(used, ['dsh:1', 'direct:0'])
  assert.equal(core.status.mode, 'native')
})
