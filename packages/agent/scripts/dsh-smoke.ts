/**
 * DshAdapter 冒烟测试（不需要 Electron，也不需要真实 DeepSeek Key）。
 *
 *   pnpm --filter @toolbox/agent test:dsh
 *
 * 起一个本地“假云端”：POST /v1/llm/chat 返回 OpenAI 兼容的非流式 JSON——
 * 第一次返回固定的 tool_call（image__generate），拿到工具结果后返回文本。
 * 依次验证：
 *   1. dsh 启动 → 注册假工具 → 一句话触发工具调用 → 结果回传 → 文本 → done
 *   2. 同一对话第二轮复用 dsh 会话
 *   3. dsh 启动失败 → AgentCore 自动降级到 DirectAdapter，并发出 fallback 事件
 *   4. dsh 会话出错 → 自动降级并用 DirectAdapter 重跑
 */
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { definePlugin, defineTool, type PluginContext } from '@toolbox/plugin-sdk'
import { AgentCore, DirectAdapter, DshAdapter, DSH_VERSION, type AgentEvent, type ChatMessage } from '../src/index'

let failSystemPrompted = false
const llmRequests: any[] = []
const server = createServer((req, res) => {
  let b = ''
  req.on('data', (c) => (b += c))
  req.on('end', () => {
    const body = JSON.parse(b || '{}')
    llmRequests.push(body)
    const fromDsh = body.messages?.[0]?.role === 'system'
    if (failSystemPrompted && fromDsh) {
      res.writeHead(400, { 'content-type': 'application/json' })
      return res.end(JSON.stringify({ error: { message: '模拟的上游错误' } }))
    }
    if (body.stream) throw new Error('云端模式不应收到 stream=true')
    const last = body.messages[body.messages.length - 1]
    const message =
      last.role === 'tool'
        ? { role: 'assistant', content: `图片已生成：${JSON.parse(last.content).url}` }
        : /再来/.test(JSON.stringify(last.content))
          ? { role: 'assistant', content: '好的，这是第二轮回复。' }
          : {
              role: 'assistant',
              content: '',
              tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'image__generate', arguments: JSON.stringify({ prompt: '一只橘猫' }) } }],
            }
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ id: 'cmpl-1', object: 'chat.completion', created: 1, model: body.model, choices: [{ index: 0, message, finish_reason: message.tool_calls ? 'tool_calls' : 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }))
  })
})
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
const cloudUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`

const tmp = mkdtempSync(join(tmpdir(), 'toolbox-dsh-'))
const toolCalls: unknown[] = []
const ctx: PluginContext = {
  dataDir: join(tmp, 'data'),
  settings: {},
  log: (...a) => console.log('  [ctx]', ...a),
  progress: () => {},
  cloud: async (path, body) => {
    const r = await fetch(cloudUrl + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body ?? {}) })
    if (!r.ok) throw new Error(`云端错误 ${r.status}: ${await r.text()}`)
    return r.json()
  },
}
mkdirSync(ctx.dataDir, { recursive: true })
const fakeImage = definePlugin({
  id: 'fake-image',
  name: '假生图',
  version: '0.0.0',
  tools: [
    defineTool<{ prompt: string }, { url: string }>({
      name: 'image.generate',
      description: '根据提示词生成一张图片，返回图片地址',
      parameters: { type: 'object', properties: { prompt: { type: 'string', description: '提示词' } }, required: ['prompt'] },
      async run(input) {
        toolCalls.push(input)
        return { url: `file:///fake/${encodeURIComponent(input.prompt)}.png` }
      },
    }),
  ],
})

function collect(core: AgentCore, messages: ChatMessage[]) {
  const events: AgentEvent[] = []
  return core.chat(messages, (e) => events.push(e)).then(() => events)
}
function assert(cond: unknown, msg: string, extra?: unknown): asserts cond {
  if (!cond) {
    console.error('✗', msg, extra !== undefined ? JSON.stringify(extra, null, 2) : '')
    process.exitCode = 1
    throw new Error(msg)
  }
  console.log('✓', msg)
}
const textOf = (ev: AgentEvent[]) => ev.flatMap((e) => (e.type === 'text' ? [e.delta] : [])).join('')

const cores: AgentCore[] = []
try {
  // ---- 1 & 2：dsh 正常路径 ----
  console.log(`\n# dsh ${DSH_VERSION}：启动 + 工具调用`)
  const dsh = new DshAdapter(ctx, { home: join(tmp, 'dsh-home') })
  const core = new AgentCore(dsh, ctx, { fallback: new DirectAdapter(ctx) })
  cores.push(core)
  await core.use(fakeImage)
  const t0 = Date.now()
  await core.start()
  assert(core.status.mode === 'native' && core.status.adapter === 'dsh', `dsh 启动成功（${Date.now() - t0}ms）`, core.status)

  const history: ChatMessage[] = [{ role: 'user', content: '帮我画一只橘猫' }]
  const ev1 = await collect(core, history)
  console.log('  events:', JSON.stringify(ev1))
  assert(ev1.some((e) => e.type === 'tool_call' && e.name === 'image.generate'), 'dsh 会话发出 tool_call(image.generate)')
  assert(toolCalls.length === 1, '宿主侧真实执行了假工具', toolCalls)
  assert(ev1.some((e) => e.type === 'tool_result' && (e.output as any)?.url?.includes('fake')), '工具结果回传为 tool_result')
  assert(textOf(ev1).includes('图片已生成'), '模型拿到工具结果后输出文本')
  assert(ev1.at(-1)?.type === 'done' && !ev1.some((e) => e.type === 'error' || e.type === 'fallback'), '以 done 结束，无错误/降级')
  assert(llmRequests.every((r) => !r.stream), '经本地桥转发到云端时已去掉 stream')

  history.push({ role: 'assistant', content: textOf(ev1) }, { role: 'user', content: '再来一张' })
  const before = llmRequests.length
  const ev2 = await collect(core, history)
  assert(textOf(ev2).includes('第二轮'), '第二轮对话正常')
  const req2 = llmRequests[before]
  assert(req2.messages.some((m: any) => m.role === 'tool'), '第二轮复用同一 dsh 会话（上游请求带有第一轮的工具历史）')

  await core.stop()
  cores.pop()

  // ---- 3：启动失败 → 降级 ----
  console.log('\n# 启动失败自动降级')
  const broken = join(tmp, 'broken-dsh')
  mkdirSync(join(broken, 'lib'), { recursive: true })
  writeFileSync(join(broken, 'package.json'), JSON.stringify({ name: '@deepseek-ai/dsh', version: DSH_VERSION }))
  writeFileSync(join(broken, 'lib', 'bin.js'), 'console.error("boom"); process.exit(3)\n')
  const core3 = new AgentCore(new DshAdapter(ctx, { home: join(tmp, 'dsh-home-3'), dshEntry: join(broken, 'lib', 'bin.js') }), ctx, { fallback: new DirectAdapter(ctx) })
  cores.push(core3)
  const statuses: unknown[] = []
  core3.onStatus((s) => statuses.push(s))
  await core3.use(fakeImage)
  await core3.start()
  assert(core3.status.mode === 'compat' && core3.status.adapter === 'direct', 'dsh 启动失败后切换到 direct', core3.status)
  assert(statuses.length === 1, 'onStatus 收到降级通知')
  const ev3 = await collect(core3, [{ role: 'user', content: '帮我画一只橘猫' }])
  assert(ev3[0]?.type === 'fallback' && (ev3[0] as any).message === '已切换到兼容模式', '聊天事件流首条为 fallback（已切换到兼容模式）', ev3[0])
  assert(ev3.some((e) => e.type === 'tool_call') && textOf(ev3).includes('图片已生成'), '兼容模式下工具调用照常工作')
  await core3.stop()
  cores.pop()

  // ---- 4：会话出错 → 降级并重跑 ----
  console.log('\n# 会话出错自动降级')
  const core4 = new AgentCore(new DshAdapter(ctx, { home: join(tmp, 'dsh-home-4') }), ctx, { fallback: new DirectAdapter(ctx) })
  cores.push(core4)
  await core4.use(fakeImage)
  await core4.start()
  assert(core4.status.mode === 'native', 'dsh 启动成功')
  failSystemPrompted = true
  const ev4 = await collect(core4, [{ role: 'user', content: '帮我画一只橘猫' }])
  console.log('  events:', JSON.stringify(ev4).slice(0, 600))
  assert(ev4.some((e) => e.type === 'fallback'), '会话出错时发出 fallback 事件')
  assert(textOf(ev4).includes('图片已生成') && ev4.at(-1)?.type === 'done', 'DirectAdapter 重跑成功')
  assert((core4.status as { mode: string }).mode === 'compat', '之后保持兼容模式')
  console.log('\n全部通过 ✅')
} catch (e) {
  console.error(e)
  process.exitCode = 1
} finally {
  for (const c of cores) await c.stop().catch(() => {})
  server.close()
}
