/**
 * 读图：插件请求里的图片块 → 三种协议的消息格式；「拆片 · 读图」不跟随统一模型（纯函数，离线可跑）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { LlmContentPart } from '@toolbox/plugin-sdk'
import { toChatMessages, hasImages } from '../src/llm/multimodal'
import { toOpenAIMessages } from '../src/llm/openai'
import { toAnthropicMessages } from '../src/llm/anthropic'
import { toGeminiContents } from '../src/llm/gemini'
import { CLOUD_PROVIDER_ID, CLOUD_VISION_MODEL, LLM_FEATURES, cloudModelOf, followsDefault, resolveLlmSelection, type LlmProviderConfig } from '../src/llm/presets'

const parts: LlmContentPart[] = [{ type: 'text', text: '看图：' }, { type: 'image', mime: 'image/jpeg', data: 'QUJD' }, { type: 'text', text: '' }]
const req = [
  { role: 'system' as const, content: '你是拆片师' },
  { role: 'user' as const, content: parts },
  { role: 'assistant' as const, content: [{ type: 'text' as const, text: '好的' }] },
]

test('toChatMessages：只有 user 的带图消息保留 parts，其余压成文本', () => {
  const m = toChatMessages(req)
  assert.equal(hasImages(req), true)
  assert.equal(hasImages([{ role: 'user', content: '纯文本' }]), false)
  assert.deepEqual(m[0], { role: 'system', content: '你是拆片师' })
  assert.match(m[1].content, /^看图：\n\[图片\]/)
  assert.equal(m[1].parts, parts)
  assert.deepEqual(m[2], { role: 'assistant', content: '好的' })
})

test('OpenAI 兼容：user content 变为数组，图片为 data URL', () => {
  const o: any[] = toOpenAIMessages(toChatMessages(req))
  assert.equal(o[0].content, '你是拆片师')
  assert.deepEqual(o[1].content[1], { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,QUJD' } })
  assert.equal(o[1].content[0].text, '看图：')
  assert.ok(!('parts' in o[1]))
  assert.equal(o[2].content, '好的')
})

test('Anthropic：image base64 source，空文本块丢弃', () => {
  const a: any = toAnthropicMessages(toChatMessages(req))
  const msgs: any[] = Array.isArray(a) ? a : a.messages
  const user = msgs.find((x) => x.role === 'user')
  assert.ok(Array.isArray(user.content))
  assert.deepEqual(user.content.find((b: any) => b.type === 'image'), { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'QUJD' } })
  assert.ok(!user.content.some((b: any) => b.type === 'text' && !b.text))
})

test('Gemini：inlineData', () => {
  const g: any = toGeminiContents(toChatMessages(req))
  const contents: any[] = Array.isArray(g) ? g : g.contents
  const user = contents.find((x) => x.role === 'user')
  assert.deepEqual(user.parts.find((p: any) => p.inlineData), { inlineData: { mimeType: 'image/jpeg', data: 'QUJD' } })
})

test('「拆片 · 读图」：不跟随统一模型；云端默认 deepseek-flash', () => {
  const providers: LlmProviderConfig[] = [
    { id: 'p_ds', name: 'DeepSeek', protocol: 'openai', baseUrl: 'https://api.deepseek.com/v1', models: ['deepseek-chat', 'deepseek-flash'], defaultModel: 'deepseek-chat' },
  ]
  assert.ok(LLM_FEATURES.some((f) => f.id === 'clone.vision'))
  assert.equal(followsDefault('clone.vision'), false)
  assert.equal(followsDefault('assistant'), true)
  assert.equal(cloudModelOf('clone.vision'), CLOUD_VISION_MODEL)
  const unified = { llmDefault: { providerId: 'p_ds', model: 'deepseek-chat' }, llmFeatures: {} }
  assert.equal(resolveLlmSelection(unified, 'clone.vision', providers).selection.providerId, CLOUD_PROVIDER_ID)
  assert.equal(resolveLlmSelection(unified, 'assistant', providers).selection.providerId, 'p_ds')
  const own = { ...unified, llmFeatures: { 'clone.vision': { providerId: 'p_ds', model: 'deepseek-flash' } } }
  assert.deepEqual(resolveLlmSelection(own, 'clone.vision', providers).selection, { providerId: 'p_ds', model: 'deepseek-flash' })
})
