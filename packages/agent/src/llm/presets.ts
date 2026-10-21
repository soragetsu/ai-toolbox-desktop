/**
 * 模型提供方的配置结构、预设模板与工具函数。
 * 纯数据模块（不依赖 node），渲染进程（设置页、浏览器预览 mock）也直接引用。
 */
import type { LlmProtocol } from './types'

/** 内置的「官方云端」提供方 id：经 server 中转，扣积分 */
export const CLOUD_PROVIDER_ID = 'cloud'
export const CLOUD_DEFAULT_MODEL = 'deepseek-chat'

/** 持久化在 settings.json 里的提供方配置（不含 API Key，Key 单独加密保存） */
export interface LlmProviderConfig {
  id: string
  name: string
  protocol: LlmProtocol
  baseUrl: string
  models: string[]
  defaultModel?: string
  /** 可选参数：留空则不发送，由服务商使用默认值 */
  temperature?: number
  maxTokens?: number
  /** 创建时使用的预设模板 id（仅用于显示） */
  preset?: string
}

/** 渲染进程看到的提供方：只有掩码，没有明文 Key */
export interface LlmProviderView extends LlmProviderConfig {
  hasKey: boolean
  /** 例如 sk-****abcd；无 Key 时为空串 */
  keyMasked: string
}

/** 渲染进程提交的新增 / 修改：apiKey 未传表示不修改，传空串表示清除 */
export interface LlmProviderInput extends Partial<Omit<LlmProviderConfig, 'temperature' | 'maxTokens'>> {
  temperature?: number | null
  maxTokens?: number | null
  apiKey?: string
}

/** 某个功能（AI 助手 / 智能客服）使用的模型 */
export interface LlmSelection {
  providerId: string
  /** 留空 = 提供方的默认模型 */
  model?: string
}

export type LlmFeature = 'assistant' | 'service'
export const DEFAULT_SELECTION: LlmSelection = { providerId: CLOUD_PROVIDER_ID }

export interface LlmTestResult {
  ok: boolean
  latencyMs?: number
  model?: string
  reply?: string
  error?: string
}

export const LLM_PROTOCOLS: { value: LlmProtocol; label: string; desc: string; baseUrl: string }[] = [
  { value: 'openai', label: 'OpenAI 兼容', desc: 'POST {Base URL}/chat/completions，Base URL 一般以 /v1 结尾', baseUrl: 'https://api.openai.com/v1' },
  { value: 'anthropic', label: 'Anthropic', desc: 'POST {Base URL}/v1/messages，Base URL 不含 /v1', baseUrl: 'https://api.anthropic.com' },
  { value: 'gemini', label: 'Google Gemini', desc: 'POST {Base URL}/models/{模型}:streamGenerateContent', baseUrl: 'https://generativelanguage.googleapis.com/v1beta' },
]

export interface LlmPreset {
  id: string
  name: string
  protocol: LlmProtocol
  baseUrl: string
  models: string[]
  /** 本地服务（Ollama / LM Studio）不需要 Key */
  keyOptional?: boolean
  /** 申请 Key 的页面 */
  keyUrl?: string
  note?: string
}

/** 常用服务商模板：预填 Base URL 与常见模型名，用户只需填 Key（模型名以各家文档为准，可「拉取模型列表」更新） */
export const LLM_PRESETS: LlmPreset[] = [
  { id: 'deepseek', name: 'DeepSeek', protocol: 'openai', baseUrl: 'https://api.deepseek.com/v1', models: ['deepseek-chat', 'deepseek-reasoner'], keyUrl: 'https://platform.deepseek.com/api_keys' },
  { id: 'openai', name: 'OpenAI', protocol: 'openai', baseUrl: 'https://api.openai.com/v1', models: ['gpt-5-mini', 'gpt-5', 'gpt-4.1', 'gpt-4o-mini'], keyUrl: 'https://platform.openai.com/api-keys' },
  { id: 'qwen', name: '通义千问', protocol: 'openai', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', models: ['qwen-plus', 'qwen-max', 'qwen-turbo', 'qwen-flash'], keyUrl: 'https://bailian.console.aliyun.com/?apiKey=1' },
  { id: 'kimi', name: 'Kimi（月之暗面）', protocol: 'openai', baseUrl: 'https://api.moonshot.cn/v1', models: ['kimi-k2-turbo-preview', 'kimi-k2-0905-preview', 'moonshot-v1-32k'], keyUrl: 'https://platform.moonshot.cn/console/api-keys' },
  { id: 'zhipu', name: '智谱 GLM', protocol: 'openai', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', models: ['glm-4.6', 'glm-4.5-air', 'glm-4-flash'], keyUrl: 'https://open.bigmodel.cn/usercenter/apikeys' },
  { id: 'siliconflow', name: 'SiliconFlow 硅基流动', protocol: 'openai', baseUrl: 'https://api.siliconflow.cn/v1', models: ['deepseek-ai/DeepSeek-V3', 'Qwen/Qwen3-32B', 'Qwen/Qwen2.5-72B-Instruct'], keyUrl: 'https://cloud.siliconflow.cn/account/ak' },
  { id: 'openrouter', name: 'OpenRouter', protocol: 'openai', baseUrl: 'https://openrouter.ai/api/v1', models: ['openai/gpt-5-mini', 'anthropic/claude-sonnet-4.5', 'google/gemini-2.5-flash', 'deepseek/deepseek-chat'], keyUrl: 'https://openrouter.ai/keys' },
  { id: 'ollama', name: 'Ollama（本地）', protocol: 'openai', baseUrl: 'http://127.0.0.1:11434/v1', models: ['qwen2.5:7b', 'llama3.1:8b'], keyOptional: true, note: '需先在本机运行 Ollama 并 pull 模型；工具调用需模型本身支持' },
  { id: 'lmstudio', name: 'LM Studio（本地）', protocol: 'openai', baseUrl: 'http://127.0.0.1:1234/v1', models: [], keyOptional: true, note: '在 LM Studio 的 Developer 页启动本地服务，模型名可点「拉取模型列表」' },
  { id: 'anthropic', name: 'Anthropic Claude', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com', models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'], keyUrl: 'https://console.anthropic.com/settings/keys' },
  { id: 'gemini', name: 'Google Gemini', protocol: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', models: ['gemini-2.5-flash', 'gemini-2.5-pro', 'gemini-2.5-flash-lite'], keyUrl: 'https://aistudio.google.com/apikey' },
  { id: 'custom', name: '自定义（OpenAI 兼容）', protocol: 'openai', baseUrl: '', models: [] },
]

/** API Key 掩码：sk-****abcd；短 Key 只露末 2 位 */
export function maskKey(key?: string | null): string {
  const k = String(key ?? '').trim()
  if (!k) return ''
  if (k.length < 12) return `****${k.slice(-2)}`
  const prefix = /^([A-Za-z]{2,8}-)/.exec(k)?.[1] ?? k.slice(0, 3)
  return `${prefix}****${k.slice(-4)}`
}

const num = (v: unknown) => (v === null || v === undefined || v === '' ? undefined : Number(v))

/** 校验并规整提供方配置（主进程保存前调用）；非法时抛出可直接展示给用户的错误 */
export function normalizeProviderConfig(input: LlmProviderInput, prev?: LlmProviderConfig): LlmProviderConfig {
  const merged = { ...prev, ...input }
  const protocol: LlmProtocol = LLM_PROTOCOLS.some((p) => p.value === merged.protocol) ? merged.protocol! : 'openai'
  const baseUrl = String(merged.baseUrl ?? '').trim().replace(/\/+$/, '')
  if (!/^https?:\/\/[^\s/]+/i.test(baseUrl)) throw new Error('Base URL 需以 http:// 或 https:// 开头')
  const models = [...new Set((Array.isArray(merged.models) ? merged.models : []).map((m) => String(m).trim()).filter(Boolean))].slice(0, 300)
  let defaultModel = String(merged.defaultModel ?? '').trim() || models[0]
  if (defaultModel && !models.includes(defaultModel)) models.unshift(defaultModel)
  const t = num(merged.temperature)
  const mt = num(merged.maxTokens)
  if (t !== undefined && !(t >= 0 && t <= 2)) throw new Error('temperature 需在 0 ~ 2 之间')
  if (mt !== undefined && !(Number.isInteger(mt) && mt >= 1 && mt <= 1_000_000)) throw new Error('max_tokens 需为 1 ~ 1000000 的整数')
  const preset = LLM_PRESETS.find((p) => p.id === merged.preset)
  return {
    id: prev?.id ?? (typeof input.id === 'string' && /^[\w-]{1,40}$/.test(input.id) && input.id !== CLOUD_PROVIDER_ID ? input.id : `p_${Math.random().toString(36).slice(2, 10)}`),
    name: String(merged.name ?? '').trim().slice(0, 40) || preset?.name || '自定义模型',
    protocol,
    baseUrl,
    models,
    ...(defaultModel ? { defaultModel } : {}),
    ...(t !== undefined ? { temperature: t } : {}),
    ...(mt !== undefined ? { maxTokens: mt } : {}),
    ...(preset ? { preset: preset.id } : {}),
  }
}

/** 规整功能选择：提供方不存在时回到官方云端 */
export function normalizeSelection(v: unknown, providers: LlmProviderConfig[]): LlmSelection {
  const s = (v ?? {}) as Partial<LlmSelection>
  const providerId = typeof s.providerId === 'string' ? s.providerId : CLOUD_PROVIDER_ID
  if (providerId !== CLOUD_PROVIDER_ID && !providers.some((p) => p.id === providerId)) return { ...DEFAULT_SELECTION }
  const model = typeof s.model === 'string' ? s.model.trim().slice(0, 200) : ''
  return providerId === CLOUD_PROVIDER_ID ? { providerId } : { providerId, ...(model ? { model } : {}) }
}
