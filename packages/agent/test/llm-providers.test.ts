/**
 * 三种协议适配器（OpenAI 兼容 / Anthropic Messages / Gemini）单元测试。
 *   pnpm --filter @toolbox/agent test
 *
 * 起一个本地 mock HTTP 服务，按各家官方的流式格式返回：第一轮分片下发工具调用，
 * 拿到工具结果后流式返回文本。验证：请求体转换（tools / tool_result / functionResponse /
 * thinking 签名 / thoughtSignature 回传）、流式 text 事件、工具调用循环、模型列表、错误与 Key 脱敏。
 */
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { definePlugin, defineTool, type PluginContext } from '@toolbox/plugin-sdk'
import {
  AgentCore, DirectAdapter, createLlmProvider, testLlmProvider, maskKey, normalizeProviderConfig, normalizeSelection,
  toAnthropicMessages, toGeminiContents, toGeminiTools,
  type AgentAdapter, type AgentEvent, type ChatMessage, type LlmProtocol,
} from '../src/index'

const KEY = 'sk-test-1234567890abcd'
type Req = { method: string; url: string; headers: IncomingMessage['headers']; body: any }
const reqs: Req[] = []
const last = (pred: (r: Req) => boolean) => [...reqs].reverse().find(pred)!

const sse = (res: ServerResponse, frames: (object | string)[], named = false) => {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  for (const f of frames) {
    if (typeof f === 'string') res.write(`data: ${f}\n\n`)
    else res.write(`${named ? `event: ${(f as any).type}\n` : ''}data: ${JSON.stringify(f)}\n\n`)
  }
  res.end()
}
const json = (res: ServerResponse, code: number, body: unknown) => {
  res.writeHead(code, { 'content-type': 'application/json' })
  res.end(JSON.stringify(body))
}
const chunks = (s: string, n: number) => s.match(new RegExp(`.{1,${n}}`, 'gsu')) ?? []
const ARGS = JSON.stringify({ prompt: '一只橘猫', count: 2 })

// ---------- OpenAI 兼容：/v1/chat/completions ----------
function openai(body: any, res: ServerResponse) {
  const lastMsg = body.messages.at(-1)
  const id = 'cmpl-1'
  const frame = (delta: object, finish: string | null = null) => ({ id, choices: [{ index: 0, delta, finish_reason: finish }] })
  if (lastMsg.role === 'tool') {
    return sse(res, [...chunks(`图片已生成：${JSON.parse(lastMsg.content).url}`, 3).map((c) => frame({ content: c })), frame({}, 'stop'), '[DONE]'])
  }
  return sse(res, [
    frame({ role: 'assistant', content: '好的，' }),
    frame({ content: '马上生成。' }),
    frame({ tool_calls: [{ index: 0, id: 'call_abc', type: 'function', function: { name: 'image__generate', arguments: '' } }] }),
    ...chunks(ARGS, 7).map((a) => frame({ tool_calls: [{ index: 0, function: { arguments: a } }] })),
    frame({}, 'tool_calls'),
    { id, choices: [], usage: { prompt_tokens: 10, completion_tokens: 5 } },
    '[DONE]',
  ])
}

// ---------- Anthropic Messages：/v1/messages ----------
function anthropic(body: any, res: ServerResponse) {
  const lastMsg = body.messages.at(-1)
  const toolResult = Array.isArray(lastMsg.content) && lastMsg.content.find((b: any) => b.type === 'tool_result')
  const start = { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', content: [], model: body.model, stop_reason: null, usage: { input_tokens: 12, output_tokens: 1 } } }
  if (toolResult) {
    const text = `图片已生成：${JSON.parse(toolResult.content).url}`
    return sse(res, [
      start,
      { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
      { type: 'ping' },
      ...chunks(text, 4).map((t) => ({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: t } })),
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 9 } },
      { type: 'message_stop' },
    ], true)
  }
  return sse(res, [
    start,
    { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '用户要图' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'SIG123' } },
    { type: 'content_block_stop', index: 0 },
    { type: 'content_block_start', index: 1, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: '好的，' } },
    { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: '马上生成。' } },
    { type: 'content_block_stop', index: 1 },
    { type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'toolu_01', name: 'image__generate', input: {} } },
    ...chunks(ARGS, 6).map((p) => ({ type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: p } })),
    { type: 'content_block_stop', index: 2 },
    { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 30 } },
    { type: 'message_stop' },
  ], true)
}

// ---------- Gemini：/v1beta/models/{model}:streamGenerateContent?alt=sse ----------
function gemini(body: any, res: ServerResponse) {
  const lastParts = body.contents.at(-1).parts
  const fr = lastParts.find((p: any) => p.functionResponse)
  const cand = (parts: object[], finishReason?: string) => ({ candidates: [{ content: { role: 'model', parts }, ...(finishReason ? { finishReason } : {}) }] })
  if (fr) {
    const text = `图片已生成：${fr.functionResponse.response.url}`
    return sse(res, [...chunks(text, 5).map((t) => cand([{ text: t }])), { ...cand([], 'STOP'), usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 8 } }])
  }
  return sse(res, [
    cand([{ text: '好的，' }]),
    cand([{ text: '马上生成。' }]),
    cand([{ functionCall: { name: 'image__generate', args: JSON.parse(ARGS) }, thoughtSignature: 'THOUGHT_SIG' }], 'STOP'),
  ])
}

const server = createServer((req, res) => {
  let b = ''
  req.on('data', (c) => (b += c))
  req.on('end', () => {
    const body = b ? JSON.parse(b) : undefined
    const url = req.url ?? '/'
    reqs.push({ method: req.method ?? '', url, headers: req.headers, body })
    // 鉴权：模拟错误响应里回显 Key 的服务商
    const auth = req.headers.authorization ?? req.headers['x-api-key'] ?? req.headers['x-goog-api-key']
    if (auth && !String(auth).includes(KEY)) return json(res, 401, { error: { message: `Incorrect API key provided: ${String(auth).replace('Bearer ', '')}` } })
    if (url === '/openai/v1/chat/completions') return openai(body, res)
    if (url === '/openai/v1/models') return json(res, 200, { object: 'list', data: [{ id: 'gpt-b' }, { id: 'gpt-a' }] })
    if (url === '/anthropic/v1/messages') return anthropic(body, res)
    if (url.startsWith('/anthropic/v1/models')) return json(res, 200, { data: [{ id: 'claude-x', type: 'model' }], has_more: false })
    if (/^\/gemini\/v1beta\/models\/[^/]+:streamGenerateContent\?alt=sse$/.test(url)) return gemini(body, res)
    if (url.startsWith('/gemini/v1beta/models?')) return json(res, 200, { models: [{ name: 'models/gemini-ok', supportedGenerationMethods: ['generateContent'] }, { name: 'models/embed', supportedGenerationMethods: ['embedContent'] }] })
    json(res, 404, { error: { message: 'not found' } })
  })
})
await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()))
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
after(() => server.close())

const BASES: Record<LlmProtocol, string> = { openai: `${base}/openai/v1`, anthropic: `${base}/anthropic`, gemini: `${base}/gemini/v1beta` }
const provider = (protocol: LlmProtocol, apiKey = KEY) => createLlmProvider({ protocol, baseUrl: BASES[protocol], apiKey })

const ctx: PluginContext = {
  dataDir: '/tmp', settings: {}, log: () => {}, progress: () => {},
  cloud: async () => { throw new Error('不应调用云端') },
}
const toolInputs: unknown[] = []
const fakeImage = definePlugin({
  id: 'fake-image', name: '假生图', version: '0.0.0',
  tools: [defineTool<{ prompt: string; count?: number }, { url: string }>({
    name: 'image.generate', description: '生成图片',
    parameters: { type: 'object', properties: { prompt: { type: 'string' }, count: { type: 'number' } }, required: ['prompt'] },
    async run(input) { toolInputs.push(input); return { url: `file:///fake/${input.count}.png` } },
  })],
})

async function runAgent(protocol: LlmProtocol) {
  const core = new AgentCore(new DirectAdapter(ctx, () => ({ provider: provider(protocol), model: `${protocol}-model` })), ctx)
  await core.use(fakeImage)
  const events: AgentEvent[] = []
  await core.chat([{ role: 'system', content: '你是助手' }, { role: 'user', content: '画 2 张橘猫' }], (e) => events.push(e))
  return events
}

function assertAgentEvents(events: AgentEvent[]) {
  const texts = events.filter((e) => e.type === 'text').map((e: any) => e.delta)
  assert.ok(texts.length >= 4, `应逐段推送文本，实际 ${texts.length} 段`)
  assert.equal(texts.join(''), '好的，马上生成。图片已生成：file:///fake/2.png')
  const call = events.find((e) => e.type === 'tool_call') as any
  assert.equal(call.name, 'image.generate')
  assert.deepEqual(call.input, { prompt: '一只橘猫', count: 2 })
  const result = events.find((e) => e.type === 'tool_result') as any
  assert.deepEqual(result.output, { url: 'file:///fake/2.png' })
  assert.equal(result.error, false)
  assert.equal(result.id, call.id)
  assert.equal(events.at(-1)!.type, 'done')
  assert.ok(!events.some((e) => e.type === 'error'), JSON.stringify(events.filter((e) => e.type === 'error')))
}

test('OpenAI 兼容：流式文本 + 分片 tool_calls 拼接 + 工具循环', async () => {
  reqs.length = 0
  assertAgentEvents(await runAgent('openai'))
  const [first, second] = reqs.filter((r) => r.url.endsWith('/chat/completions'))
  assert.equal(first.headers.authorization, `Bearer ${KEY}`)
  assert.equal(first.body.stream, true)
  assert.equal(first.body.model, 'openai-model')
  assert.deepEqual(first.body.tools[0], { type: 'function', function: { name: 'image__generate', description: '生成图片', parameters: fakeImage.tools[0].parameters } })
  assert.equal('temperature' in first.body, false, '未设置时不发送 temperature')
  const msgs = second.body.messages
  assert.equal(msgs[2].role, 'assistant')
  assert.equal(msgs[2].tool_calls[0].id, 'call_abc')
  assert.equal(msgs[2].tool_calls[0].function.arguments, ARGS)
  assert.deepEqual(msgs[3], { role: 'tool', tool_call_id: 'call_abc', content: JSON.stringify({ url: 'file:///fake/2.png' }) })
  assert.ok(msgs.every((m: any) => !('raw' in m)))
})

test('OpenAI 兼容：可选参数与 max_tokens 字段', async () => {
  reqs.length = 0
  await provider('openai').chat({ model: 'm', messages: [{ role: 'user', content: 'hi' }], temperature: 0.2, maxTokens: 99 })
  const b = last((r) => r.url.endsWith('/chat/completions')).body
  assert.equal(b.temperature, 0.2)
  assert.equal(b.max_tokens, 99)
  assert.equal('tools' in b, false)
})

test('Anthropic：thinking 签名 / text / input_json_delta 拼接，tool_result 回传', async () => {
  reqs.length = 0
  assertAgentEvents(await runAgent('anthropic'))
  const [first, second] = reqs.filter((r) => r.url === '/anthropic/v1/messages')
  assert.equal(first.headers['x-api-key'], KEY)
  assert.equal(first.headers['anthropic-version'], '2023-06-01')
  assert.equal(first.headers.authorization, undefined)
  assert.equal(first.body.system, '你是助手')
  assert.equal(first.body.max_tokens, 8192)
  assert.equal(first.body.stream, true)
  assert.deepEqual(first.body.tools[0], { name: 'image__generate', description: '生成图片', input_schema: fakeImage.tools[0].parameters })
  assert.deepEqual(first.body.messages, [{ role: 'user', content: [{ type: 'text', text: '画 2 张橘猫' }] }])
  const [, asst, user] = second.body.messages
  assert.equal(asst.role, 'assistant')
  assert.deepEqual(asst.content, [
    { type: 'thinking', thinking: '用户要图', signature: 'SIG123' },
    { type: 'text', text: '好的，马上生成。' },
    { type: 'tool_use', id: 'toolu_01', name: 'image__generate', input: { prompt: '一只橘猫', count: 2 } },
  ])
  assert.deepEqual(user, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_01', content: JSON.stringify({ url: 'file:///fake/2.png' }) }] })
})

test('Anthropic：消息转换（system 合并、连续 tool 合并、空文本丢弃、/v1 结尾的 Base URL）', async () => {
  const msgs: ChatMessage[] = [
    { role: 'system', content: 'A' }, { role: 'system', content: 'B' },
    { role: 'user', content: '问' },
    { role: 'assistant', content: '', tool_calls: [
      { id: 't1', type: 'function', function: { name: 'x', arguments: '{"a":1}' } },
      { id: 't2', type: 'function', function: { name: 'y', arguments: 'oops' } },
    ] },
    { role: 'tool', tool_call_id: 't1', content: '{"ok":true}' },
    { role: 'tool', tool_call_id: 't2', content: '' },
    { role: 'user', content: '继续' },
  ]
  const { system, messages } = toAnthropicMessages(msgs)
  assert.equal(system, 'A\n\nB')
  assert.equal(messages.length, 3)
  assert.deepEqual(messages[1].content.map((b) => b.type), ['tool_use', 'tool_use'])
  assert.deepEqual(messages[1].content[1].input, {})
  assert.deepEqual(messages[2].content.map((b) => b.type), ['tool_result', 'tool_result', 'text'])
  reqs.length = 0
  const p = createLlmProvider({ protocol: 'anthropic', baseUrl: `${base}/anthropic/v1`, apiKey: KEY })
  assert.deepEqual(await p.listModels!(), ['claude-x'])
})

test('Gemini：functionCall + thoughtSignature 原样回传，functionResponse 带函数名', async () => {
  reqs.length = 0
  assertAgentEvents(await runAgent('gemini'))
  const [first, second] = reqs.filter((r) => r.url.includes(':streamGenerateContent'))
  assert.equal(first.url, '/gemini/v1beta/models/gemini-model:streamGenerateContent?alt=sse')
  assert.equal(first.headers['x-goog-api-key'], KEY)
  assert.ok(!first.url.includes(KEY), 'Key 不应出现在 URL 中')
  assert.deepEqual(first.body.systemInstruction, { parts: [{ text: '你是助手' }] })
  assert.deepEqual(first.body.contents, [{ role: 'user', parts: [{ text: '画 2 张橘猫' }] }])
  assert.equal(first.body.tools[0].functionDeclarations[0].name, 'image__generate')
  const [, model, user] = second.body.contents
  assert.equal(model.role, 'model')
  assert.deepEqual(model.parts.at(-1), { functionCall: { name: 'image__generate', args: { prompt: '一只橘猫', count: 2 } }, thoughtSignature: 'THOUGHT_SIG' })
  assert.deepEqual(user, { role: 'user', parts: [{ functionResponse: { name: 'image__generate', response: { url: 'file:///fake/2.png' } } }] })
})

test('Gemini：Schema 规整、无参工具省略 parameters、非对象结果包装', () => {
  const [decl] = toGeminiTools([
    { name: 'a', description: 'd', parameters: { type: 'object', properties: { x: { type: ['string', 'null'], default: 'q', additionalProperties: false } }, additionalProperties: false } },
    { name: 'b', description: 'd', parameters: { type: 'object', properties: {} } },
  ])!
  assert.deepEqual(decl.functionDeclarations[0].parameters, { type: 'object', properties: { x: { type: 'string', nullable: true } } })
  assert.equal('parameters' in decl.functionDeclarations[1], false)
  const { contents } = toGeminiContents([
    { role: 'user', content: 'q' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'fc_1', type: 'function', function: { name: 'a', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'fc_1', content: '[1,2]' },
  ])
  assert.deepEqual(contents[1].parts[0], { functionCall: { name: 'a', args: {}, id: 'fc_1' } })
  assert.deepEqual(contents[2].parts[0], { functionResponse: { name: 'a', response: { result: [1, 2] }, id: 'fc_1' } })
})

test('拉取模型列表', async () => {
  assert.deepEqual(await provider('openai').listModels!(), ['gpt-a', 'gpt-b'])
  assert.deepEqual(await provider('gemini').listModels!(), ['gemini-ok'])
})

test('测试连接：成功给出延迟；失败给出错误且不泄露 Key', async () => {
  for (const protocol of ['openai', 'anthropic', 'gemini'] as const) {
    const ok = await testLlmProvider(provider(protocol), 'm')
    assert.equal(ok.ok, true, `${protocol}: ${ok.error}`)
    assert.ok(typeof ok.latencyMs === 'number')
    const wrong = 'sk-wrong-key-abcdefgh9999'
    const bad = await testLlmProvider(provider(protocol, wrong), 'm')
    assert.equal(bad.ok, false)
    assert.match(bad.error!, /HTTP 401（API Key 无效或未填写）/)
    assert.ok(!bad.error!.includes(wrong), `${protocol} 错误信息泄露了 Key：${bad.error}`)
    assert.ok(bad.error!.includes(maskKey(wrong)))
  }
  const down = await testLlmProvider(createLlmProvider({ protocol: 'openai', baseUrl: 'http://127.0.0.1:1/v1', apiKey: KEY }), 'm')
  assert.equal(down.ok, false)
  assert.match(down.error!, /无法连接 127\.0\.0\.1:1/)
  assert.equal((await testLlmProvider(provider('openai'), '')).error, '请先填写或选择模型')
})

test('配置规整与 Key 掩码', () => {
  assert.equal(maskKey('sk-abcdefghijklmnop1234'), 'sk-****1234')
  assert.equal(maskKey('short'), '****rt')
  assert.equal(maskKey(''), '')
  const c = normalizeProviderConfig({ name: ' 我的 ', protocol: 'gemini', baseUrl: 'https://x.com/v1beta/', models: ['a', 'a', ' b '], defaultModel: 'c', temperature: null, maxTokens: 100 })
  assert.deepEqual({ ...c, id: '' }, { id: '', name: '我的', protocol: 'gemini', baseUrl: 'https://x.com/v1beta', models: ['c', 'a', 'b'], defaultModel: 'c', maxTokens: 100 })
  assert.throws(() => normalizeProviderConfig({ baseUrl: 'ftp://x' }), /Base URL/)
  assert.throws(() => normalizeProviderConfig({ baseUrl: 'http://x', temperature: 3 }), /temperature/)
  assert.deepEqual(normalizeSelection({ providerId: 'nope', model: 'x' }, [c]), { providerId: 'cloud' })
  assert.deepEqual(normalizeSelection({ providerId: c.id, model: ' x ' }, [c]), { providerId: c.id, model: 'x' })
})

test('AgentCore.preferFallback：选自定义提供方时绕过首选适配器，不触发降级', async () => {
  const calls: string[] = []
  const fake = (id: string): AgentAdapter => ({
    id, async start() { calls.push(`${id}.start`) }, async stop() {},
    async chat(_m, _t, on) { calls.push(`${id}.chat`); on({ type: 'text', delta: id }); on({ type: 'done' }) },
  })
  let custom = true
  const core = new AgentCore(fake('dsh'), ctx, { fallback: fake('direct'), preferFallback: () => custom })
  await core.start()
  const ev: AgentEvent[] = []
  await core.chat([{ role: 'user', content: 'x' }], (e) => ev.push(e))
  custom = false
  await core.chat([{ role: 'user', content: 'x' }], (e) => ev.push(e))
  assert.deepEqual(calls, ['dsh.start', 'direct.start', 'direct.chat', 'dsh.chat'])
  assert.equal(core.status.mode, 'native')
  assert.ok(!ev.some((e) => e.type === 'fallback'))
})
