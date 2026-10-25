/**
 * 模型提供方的配置结构、预设模板与工具函数。
 * 纯数据模块（不依赖 node），渲染进程（设置页、浏览器预览 mock）也直接引用。
 */
import type { LlmProtocol } from './types'

/** 内置的「官方云端」提供方 id：经 server 中转，扣积分 */
export const CLOUD_PROVIDER_ID = 'cloud'
export const CLOUD_DEFAULT_MODEL = 'deepseek-chat'
/** 官方云端的读图模型（DeepSeek 官方文档 guides/vision 2026-10-25 核实：deepseek-flash 接受图片，每图最多 1024 token） */
export const CLOUD_VISION_MODEL = 'deepseek-flash'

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

/** 某个板块使用的模型 */
export interface LlmSelection {
  providerId: string
  /** 留空 = 提供方的默认模型 */
  model?: string
}

/** 使用模型的板块；插件经 ctx.llm(feature) 调用 */
export type LlmFeature = 'assistant' | 'service' | 'leads' | 'editor' | 'clone.vision'

/** 板块列表（界面与主进程共用），顺序即设置页显示顺序 */
export const LLM_FEATURES: { id: LlmFeature; name: string; desc: string }[] = [
  { id: 'assistant', name: 'AI 助手 · 专家团', desc: '侧栏 AI 助手与专家团对话、工具调用' },
  { id: 'service', name: '智能客服', desc: '客服自动回复、知识库问答' },
  { id: 'leads', name: '获客', desc: '评论意向识别、视频相关度判断、回复起草' },
  { id: 'editor', name: '剪辑 · AI 文案', desc: '自动混剪里生成口播文案' },
  { id: 'clone.vision', name: '拆片 · 读图', desc: '爆款拆片时看拼图、读画面文字（需支持图片输入的模型）' },
]

/**
 * 不跟随统一模型的板块：统一模型可能不支持图片（如 deepseek-chat），没单独指定时直接用官方云端的读图模型。
 * 设置页这些板块的「跟随」项显示为官方云端读图模型。
 */
export const NO_DEFAULT_FEATURES: readonly string[] = ['clone.vision']
export const followsDefault = (feature: string) => !NO_DEFAULT_FEATURES.includes(feature)

/** 官方云端在某个板块用的模型 */
export const cloudModelOf = (feature: string) => (feature === 'clone.vision' ? CLOUD_VISION_MODEL : CLOUD_DEFAULT_MODEL)

export const isLlmFeature = (v: unknown): v is LlmFeature => LLM_FEATURES.some((f) => f.id === v)

/** 按板块细分的模型；没有的键 = 跟随统一模型 */
export type LlmFeatureSelections = Partial<Record<LlmFeature, LlmSelection>>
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
  { id: 'deepseek', name: 'DeepSeek', protocol: 'openai', baseUrl: 'https://api.deepseek.com/v1', models: ['deepseek-chat', 'deepseek-reasoner', 'deepseek-flash'], keyUrl: 'https://platform.deepseek.com/api_keys' },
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

const providerExists = (id: string, providers: LlmProviderConfig[]) => id === CLOUD_PROVIDER_ID || providers.some((p) => p.id === id)

/** 规整按板块细分：丢弃未知板块；提供方已不存在的板块回到跟随统一（删除该键） */
export function normalizeFeatureSelections(v: unknown, providers: LlmProviderConfig[]): LlmFeatureSelections {
  const out: LlmFeatureSelections = {}
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out
  for (const f of LLM_FEATURES) {
    const sel = (v as Record<string, unknown>)[f.id] as Partial<LlmSelection> | undefined
    if (!sel || typeof sel !== 'object' || typeof sel.providerId !== 'string' || !providerExists(sel.providerId, providers)) continue
    out[f.id] = normalizeSelection(sel, providers)
  }
  return out
}

const sameSelection = (a: LlmSelection, b: LlmSelection) => a.providerId === b.providerId && (a.model ?? '') === (b.model ?? '')

/**
 * 读取统一模型 + 按板块细分；旧设置（没有 llmDefault）按旧字段迁移，保证各板块实际用的模型不变：
 * - llmDefault = llmAssistant；
 * - llmService 与 llmAssistant 不同时，service / leads / editor 都细分为 llmService（升级前它们都跟着 llmService 走）；
 * - 相同时不细分，全部跟随统一。
 */
export function migrateLlmSettings(saved: Record<string, unknown>, providers: LlmProviderConfig[]): { llmDefault: LlmSelection; llmFeatures: LlmFeatureSelections; migrated: boolean } {
  if (saved.llmDefault !== undefined && saved.llmDefault !== null) {
    return { llmDefault: normalizeSelection(saved.llmDefault, providers), llmFeatures: normalizeFeatureSelections(saved.llmFeatures, providers), migrated: false }
  }
  // 旧版 llmTarget 遇到已删除的提供方会回到官方云端，规整后再比较与它一致
  const assistant = normalizeSelection(saved.llmAssistant, providers)
  const service = normalizeSelection(saved.llmService, providers)
  const llmFeatures: LlmFeatureSelections = {}
  if (!sameSelection(assistant, service)) for (const f of ['service', 'leads', 'editor'] as const) llmFeatures[f] = { ...service }
  return { llmDefault: assistant, llmFeatures, migrated: true }
}

/**
 * 解析某个板块使用的模型：细分 → 统一 → 官方云端（NO_DEFAULT_FEATURES 跳过统一）。未知板块用统一模型；
 * 引用的提供方已不存在时逐级回退。source 表示最终取自哪一级。
 */
export function resolveLlmSelection(
  s: { llmDefault?: LlmSelection; llmFeatures?: LlmFeatureSelections },
  feature: string,
  providers: LlmProviderConfig[],
): { selection: LlmSelection; source: 'feature' | 'default' | 'cloud' } {
  const own = isLlmFeature(feature) ? s.llmFeatures?.[feature] : undefined
  if (own && providerExists(own.providerId, providers)) return { selection: normalizeSelection(own, providers), source: 'feature' }
  const def = followsDefault(feature) ? s.llmDefault : undefined
  if (def && providerExists(def.providerId, providers)) return { selection: normalizeSelection(def, providers), source: 'default' }
  return { selection: { ...DEFAULT_SELECTION }, source: 'cloud' }
}

/** 删除提供方后：统一模型引用它时回到官方云端，细分引用它的板块回到跟随统一 */
export function dropProviderFromSelections(s: { llmDefault: LlmSelection; llmFeatures: LlmFeatureSelections }, providerId: string) {
  const llmFeatures: LlmFeatureSelections = {}
  for (const [k, v] of Object.entries(s.llmFeatures) as [LlmFeature, LlmSelection][]) if (v && v.providerId !== providerId) llmFeatures[k] = v
  return { llmDefault: s.llmDefault.providerId === providerId ? { ...DEFAULT_SELECTION } : s.llmDefault, llmFeatures }
}
