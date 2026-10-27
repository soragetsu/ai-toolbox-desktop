import { app, ipcMain, net, safeStorage } from 'electron'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  CLOUD_PROVIDER_ID, CloudLlmProvider, cloudModelOf, hasImages, toChatMessages, createLlmProvider, dropProviderFromSelections, maskKey, normalizeProviderConfig, resolveLlmSelection, testLlmProvider,
  type FetchLike, type LlmFeature, type LlmProviderConfig, type LlmProviderInput, type LlmProviderView, type LlmTarget, type LlmTestResult,
} from '@toolbox/agent'
import type { LlmCallRequest, LlmCallResult, PluginContext } from '@toolbox/plugin-sdk'
import type { UserSettings } from './settings'

/**
 * 模型提供方（用户自带 Key）：
 * - 配置（名称、接口类型、Base URL、模型、参数）存 settings.json 的 llmProviders，不含 Key；
 * - API Key 用 Electron safeStorage 加密后存 userData/llm-keys.bin（{ [providerId]: key } 的 JSON 整体加密）；
 *   系统不支持加密时只保存在内存中（重启后需重新填写），不落盘明文；
 * - 渲染进程只拿到掩码（sk-****abcd），所有请求都在主进程发起（net.fetch，走系统代理），日志不打印 Key。
 */
let keys: Record<string, string> = {}
let keysLoaded = false
const keyFile = () => join(app.getPath('userData'), 'llm-keys.bin')
export const encryptionAvailable = () => app.isReady() && safeStorage.isEncryptionAvailable()

function loadKeys() {
  if (keysLoaded || !app.isReady()) return
  keysLoaded = true
  try {
    if (existsSync(keyFile()) && safeStorage.isEncryptionAvailable()) keys = JSON.parse(safeStorage.decryptString(readFileSync(keyFile())))
  } catch {
    console.error('[llm] 读取已保存的 API Key 失败，需要重新填写')
    keys = {}
  }
}

function saveKeys() {
  try {
    if (!Object.keys(keys).length) rmSync(keyFile(), { force: true })
    else if (safeStorage.isEncryptionAvailable()) writeFileSync(keyFile(), safeStorage.encryptString(JSON.stringify(keys)))
  } catch (e: any) {
    console.error('[llm] 保存 API Key 失败：', e?.code ?? e?.message)
  }
}

const getKey = (id: string) => (loadKeys(), keys[id] ?? '')
const fetchImpl: FetchLike = (url, init) => net.fetch(url, init)

export function toView(p: LlmProviderConfig): LlmProviderView {
  const k = getKey(p.id)
  return { ...p, hasKey: Boolean(k), keyMasked: maskKey(k) }
}

const CLOUD_LABEL = '官方云端'

export interface LlmHost {
  settings(): UserSettings
  /** 写入设置（持久化并同步到 ctx.settings） */
  update(patch: Partial<UserSettings>): void
  ctx(): PluginContext
}

/** 解析某个板块当前使用的模型：细分 → 统一 → 官方云端；未知板块用统一模型 */
export function llmTarget(host: LlmHost, feature: LlmFeature | string): LlmTarget & { label: string; custom: boolean } {
  const s = host.settings()
  const sel = resolveLlmSelection(s, feature, s.llmProviders).selection
  const p = sel.providerId !== CLOUD_PROVIDER_ID ? s.llmProviders.find((x) => x.id === sel.providerId) : undefined
  if (!p) return { provider: new CloudLlmProvider(host.ctx()), model: cloudModelOf(feature), label: CLOUD_LABEL, custom: false }
  const model = sel.model || p.defaultModel || p.models[0] || ''
  if (!model) throw new Error(`「${p.name}」还没有配置模型，请在 设置 → 模型 中填写`)
  return {
    provider: createLlmProvider({ id: p.id, protocol: p.protocol, baseUrl: p.baseUrl, apiKey: getKey(p.id) }, { fetch: fetchImpl }),
    model,
    temperature: p.temperature,
    maxTokens: p.maxTokens,
    label: p.name,
    custom: true,
  }
}

const PROTOCOL_LABEL: Record<string, string> = { openai: 'OpenAI 兼容', anthropic: 'Anthropic', gemini: 'Google Gemini' }

/**
 * 高级模式（dsh）能用的模型上游：官方云端，或 **OpenAI 兼容**的自建提供方。
 * dsh 里的模型适配器是 `dsh-llm-pi-ai`，它说 `openai-completions`；本地桥 `DshBridge` 也有
 * `{ kind: 'openai', baseURL, apiKey }` 的直连分支（原样转发到 `${baseURL}/chat/completions`）。
 * 所以自建提供方里只要是 OpenAI 兼容协议（DeepSeek / OpenAI / 通义 / Kimi / SiliconFlow / OpenRouter /
 * Ollama / LM Studio / 中转站…）都能直接当 dsh 的上游，不必退回直连。
 * Anthropic / Gemini 说的是各自的原生协议，pi-ai 说不通 → 返回 ok:false 并给出可行动原因。
 */
export type DshUpstream =
  | { ok: true; upstream: { kind: 'cloud' } | { kind: 'openai'; baseURL: string; apiKey?: string }; model: string; label: string; custom: boolean }
  | { ok: false; reason: string }

export function dshUpstream(host: LlmHost, feature: LlmFeature | string = 'assistant'): DshUpstream {
  const s = host.settings()
  const sel = resolveLlmSelection(s, feature, s.llmProviders).selection
  const p = sel.providerId !== CLOUD_PROVIDER_ID ? s.llmProviders.find((x) => x.id === sel.providerId) : undefined
  if (!p) return { ok: true, upstream: { kind: 'cloud' }, model: cloudModelOf(feature), label: CLOUD_LABEL, custom: false }
  const model = sel.model || p.defaultModel || p.models[0] || ''
  if (!model) return { ok: false, reason: `「${p.name}」还没有配置模型，请在 设置 → 模型 里填写` }
  if (p.protocol !== 'openai') {
    const label = PROTOCOL_LABEL[p.protocol] ?? p.protocol
    return { ok: false, reason: `「${p.name}」用的是 ${label} 接口，高级模式只认识 OpenAI 兼容接口：把它换成 OpenAI 兼容，或让 AI 助手走官方云端` }
  }
  return { ok: true, upstream: { kind: 'openai', baseURL: p.baseUrl, apiKey: getKey(p.id) }, model, label: p.name, custom: true }
}

/** ctx.llm 的实现：插件（客服 / 获客 / 剪辑）按板块调用所选模型，非流式 */
export async function llmCall(host: LlmHost, feature: string, req: LlmCallRequest): Promise<LlmCallResult> {
  const t = llmTarget(host, feature)
  const r = await t.provider.chat({
    model: t.model,
    // content 可为内容块数组（读图）：转成 ChatMessage.parts，各协议适配器各自转换
    messages: toChatMessages(req.messages),
    // 插件给的 temperature 只用于官方云端；自定义提供方以用户填写的参数为准
    temperature: t.custom ? t.temperature : (req.temperature ?? t.temperature),
    // 自定义提供方填了最大输出长度时以它为准：推理模型的思考也计入长度，插件给的上限可能不够
    maxTokens: t.custom ? (t.maxTokens ?? req.maxTokens) : (req.maxTokens ?? t.maxTokens),
    // 带图请求（拆片读图，一次多张拼图）上游处理更慢
    signal: AbortSignal.timeout(hasImages(req.messages) ? 240_000 : 120_000),
  })
  const content = r.message.content.replace(/<think>[\s\S]*?<\/think>/g, '').trim()
  if (!content) {
    if (/length|max_tokens/i.test(r.finishReason ?? '')) throw new Error(`「${t.label}」还没输出正文就到了长度上限，多半是推理模型的思考占满了输出长度：请换非推理模型，或在 设置 → 模型 调大该提供方的最大输出长度`)
    throw new Error(`「${t.label}」返回了空内容${r.finishReason ? `（${r.finishReason}）` : ''}`)
  }
  return { content, provider: t.label, model: t.model }
}

/** 测试 / 拉取模型时：未保存的草稿也可以测，Key 未重新填写时沿用已保存的 */
function draftProvider(host: LlmHost, input: LlmProviderInput) {
  const prev = input.id ? host.settings().llmProviders.find((p) => p.id === input.id) : undefined
  const cfg = normalizeProviderConfig({ ...input, id: undefined }, prev)
  const apiKey = typeof input.apiKey === 'string' ? input.apiKey.trim() : prev ? getKey(prev.id) : ''
  return { cfg, provider: createLlmProvider({ protocol: cfg.protocol, baseUrl: cfg.baseUrl, apiKey }, { fetch: fetchImpl }) }
}

const errMsg = (e: any) => String(e?.message ?? e)

export function registerLlmIpc(host: LlmHost) {
  ipcMain.handle('llm:list', () => ({ providers: host.settings().llmProviders.map(toView), encryption: encryptionAvailable() }))

  ipcMain.handle('llm:save', (_e, input: LlmProviderInput) => {
    const list = host.settings().llmProviders
    const prev = input?.id ? list.find((p) => p.id === input.id) : undefined
    const cfg = normalizeProviderConfig(input ?? {}, prev)
    if (typeof input?.apiKey === 'string') {
      loadKeys()
      const k = input.apiKey.trim()
      if (k) keys[cfg.id] = k
      else delete keys[cfg.id]
      saveKeys()
    }
    host.update({ llmProviders: prev ? list.map((p) => (p.id === cfg.id ? cfg : p)) : [...list, cfg] })
    return toView(cfg)
  })

  ipcMain.handle('llm:remove', (_e, id: string) => {
    const s = host.settings()
    loadKeys()
    delete keys[id]
    saveKeys()
    // 统一模型用到它时回到官方云端；细分用到它的板块回到跟随统一
    host.update({ llmProviders: s.llmProviders.filter((p) => p.id !== id), ...dropProviderFromSelections(s, id) })
    return { ok: true }
  })

  ipcMain.handle('llm:test', async (_e, input: LlmProviderInput & { model?: string }): Promise<LlmTestResult> => {
    try {
      const { cfg, provider } = draftProvider(host, input ?? {})
      return await testLlmProvider(provider, String(input?.model ?? '').trim() || cfg.defaultModel || '')
    } catch (e) {
      return { ok: false, error: errMsg(e) }
    }
  })

  ipcMain.handle('llm:models', async (_e, input: LlmProviderInput) => {
    try {
      const { provider } = draftProvider(host, input ?? {})
      const models = (await provider.listModels?.(AbortSignal.timeout(20_000))) ?? []
      return models.length ? { ok: true, models } : { ok: false, error: '服务商没有返回模型列表，请手动填写' }
    } catch (e) {
      return { ok: false, error: `${errMsg(e)}；可手动填写模型名` }
    }
  })
}
