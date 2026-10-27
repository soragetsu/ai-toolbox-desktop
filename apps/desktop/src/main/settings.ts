import { app } from 'electron'
import { join } from 'node:path'
import { readFileSync, writeFileSync, mkdirSync, renameSync } from 'node:fs'
import { DEFAULT_SELECTION, migrateLlmSettings, normalizeFeatureSelections, normalizeSelection, type LlmFeatureSelections, type LlmProviderConfig, type LlmSelection } from '@toolbox/agent'

export const THEMES = ['system', 'light', 'dark'] as const
export type ThemeSetting = (typeof THEMES)[number]

export function normalizeTheme(theme: unknown): ThemeSetting {
  if (theme === 'light' || theme === 'mist' || theme === 'dawn' || theme === 'mint' || theme === 'paper') return 'light'
  if (theme === 'dark' || theme === 'graphite' || theme === 'night' || theme === 'ink') return 'dark'
  return 'system'
}

/** 用户可编辑的设置（持久化到 userData/settings.json） */
export interface UserSettings {
  /** 生图模式：grsai 云端模型（默认）/ 本地 ComfyUI / 云端 ComfyUI 集群（后两者为高级选项） */
  imageMode: 'grsai' | 'local' | 'cloud'
  /** 本地 ComfyUI 地址 */
  comfyUrl: string
  /** 云端服务地址（账号积分、LLM 中转、云端生图） */
  cloudUrl: string
  /** 高级 Agent 模式（DeepSeek Harness）：需额外下载组件，未安装时自动走直连。重启后生效 */
  advancedAgent: boolean
  /** 设置文件版本，用于一次性迁移旧默认值 */
  settingsVersion: number
  /** 自定义模型提供方（不含 API Key；Key 用 safeStorage 加密保存在 userData/llm-keys.bin，见 llm.ts） */
  llmProviders: LlmProviderConfig[]
  /** 统一模型：所有板块默认使用，默认官方云端 */
  llmDefault: LlmSelection
  /** 按板块细分（见 LLM_FEATURES）；没有的键 = 跟随统一 */
  llmFeatures: LlmFeatureSelections
  /** 旧版 AI 助手的模型：只读，仅用于迁移到 llmDefault；不再写入，保留原值便于降级回旧版 */
  llmAssistant?: LlmSelection
  /** 旧版智能客服 · 获客的模型：只读，同上 */
  llmService?: LlmSelection
  /** 外观主题：浅色 / 深色 / 跟随系统 */
  theme: ThemeSetting
  /** 减少透明度：保留旧设置字段，原生材质开启时禁用 */
  reduceTransparency: boolean
  /** 原生毛玻璃：Win11 acrylic / macOS vibrancy，不支持时自动回退 CSS 背景 */
  nativeGlass: boolean
  /** 拆片 · 读图：本机每日读图上限（带图调用次数，0 = 不限，不设 = 50） */
  'clone.vision'?: { dailyLimit: number }
  /**
   * 免费模式（试用期不扣积分）：默认开。
   * 影响两件事：① 办公室不再弹「付费工具」审批（对外发送 / 命令行照旧要批）；
   * ② 付费工具失败不再「一次就停步」，按普通失败重试。**上游真实额度仍会重复消耗**。
   * 关掉（false）就恢复整套积分审批与停步策略。服务端对应的开关是 BILLING_MODE=free。
   */
  billingFree: boolean
  [key: string]: unknown
}

/** v2：生图 / 生视频默认改为 grsai；旧版本保存的 imageMode 是当时的默认值 local，迁移一次 */
const SETTINGS_VERSION = 2

export const DEFAULT_SETTINGS: UserSettings = {
  imageMode: 'grsai',
  comfyUrl: 'http://127.0.0.1:8188',
  cloudUrl: process.env.TOOLBOX_SERVER_URL ?? 'http://127.0.0.1:8787',
  advancedAgent: false,
  settingsVersion: SETTINGS_VERSION,
  llmProviders: [],
  llmDefault: { ...DEFAULT_SELECTION },
  llmFeatures: {},
  theme: 'system',
  reduceTransparency: false,
  nativeGlass: false,
  billingFree: true,
}

const file = () => join(app.getPath('userData'), 'settings.json')

export function loadSettings(): UserSettings {
  let s: UserSettings
  let saved: Record<string, unknown> = {}
  try {
    saved = JSON.parse(readFileSync(file(), 'utf8'))
    s = { ...DEFAULT_SETTINGS, ...saved }
    if (!(Number(saved.settingsVersion) >= 2)) {
      // 旧版只有 ComfyUI；云端集群用户（cloud）保留选择，本地默认值切到 grsai，ComfyUI 仍可在设置「高级」里改回
      if (s.imageMode === 'local') s.imageMode = 'grsai'
      s.settingsVersion = SETTINGS_VERSION
    }
  } catch {
    s = { ...DEFAULT_SETTINGS }
    saved = { llmDefault: s.llmDefault }
  }
  if (!Array.isArray(s.llmProviders)) s.llmProviders = []
  s.theme = normalizeTheme(saved.theme)
  // 统一模型 / 按板块细分：没有 llmDefault 的旧设置按 llmAssistant / llmService 迁移（各板块实际用的模型不变）
  const { llmDefault, llmFeatures } = migrateLlmSettings(saved, s.llmProviders)
  s.llmDefault = llmDefault
  s.llmFeatures = llmFeatures
  return s
}

/** 先写临时文件再 rename，避免写一半断电导致设置损坏 */
export function saveSettings(s: UserSettings) {
  mkdirSync(app.getPath('userData'), { recursive: true })
  const tmp = file() + '.tmp'
  writeFileSync(tmp, JSON.stringify(s, null, 2))
  renameSync(tmp, file())
}

const trimUrl = (u: unknown) => String(u ?? '').trim().replace(/\/+$/, '')

/**
 * 校验并规整前端传来的补丁，只接受已知字段的合法值。
 * llmProviders 不能经 settings:set 修改（走 llm:save / llm:remove，Key 需要加密处理）。
 */
export function sanitizePatch(patch: Record<string, unknown>, current: UserSettings = DEFAULT_SETTINGS): Partial<UserSettings> {
  const out: Partial<UserSettings> = {}
  if (patch.imageMode === 'grsai' || patch.imageMode === 'local' || patch.imageMode === 'cloud') out.imageMode = patch.imageMode
  if (typeof patch.comfyUrl === 'string') out.comfyUrl = trimUrl(patch.comfyUrl) || DEFAULT_SETTINGS.comfyUrl
  if (typeof patch.cloudUrl === 'string') out.cloudUrl = trimUrl(patch.cloudUrl) || DEFAULT_SETTINGS.cloudUrl
  if (typeof patch.advancedAgent === 'boolean') out.advancedAgent = patch.advancedAgent
  // 旧字段 llmAssistant / llmService 不再接受写入
  if (patch.llmDefault !== undefined) out.llmDefault = normalizeSelection(patch.llmDefault, current.llmProviders)
  if (patch.llmFeatures !== undefined) out.llmFeatures = normalizeFeatureSelections(patch.llmFeatures, current.llmProviders)
  if (typeof patch.theme === 'string') out.theme = normalizeTheme(patch.theme)
  if (typeof patch.reduceTransparency === 'boolean') out.reduceTransparency = patch.reduceTransparency
  if (typeof patch.nativeGlass === 'boolean') out.nativeGlass = patch.nativeGlass
  if (typeof patch.billingFree === 'boolean') out.billingFree = patch.billingFree
  // 命令行能力总开关 creative.shell 故意不在这里：只能经 creative:setShell（主窗口专用 IPC）修改，见 creative-shell.ts；自定义动效层开关 creative.customLayer 同理（creative-custom-layer.ts）
  const cv = patch['clone.vision'] as { dailyLimit?: unknown } | undefined
  if (cv && typeof cv === 'object' && Number.isFinite(Number(cv.dailyLimit))) out['clone.vision'] = { dailyLimit: Math.max(0, Math.min(1000, Math.floor(Number(cv.dailyLimit)))) }
  return out
}

/** 剪辑 · 语音（ASR 字幕 / TTS 配音）：settings['editor.speech']，不含 Key（Key 见 speech.ts，走 speech:save） */
export interface SpeechPrefs {
  /** cloud=经云端中转扣积分；own=使用自己的 Key 直连服务商 */
  mode: 'cloud' | 'own'
  vendor: 'volc' | 'openai'
  volc: { appId: string; asrResourceId?: string; ttsResourceId?: string; ttsCluster?: string; apiBase?: string }
  openai: { baseUrl: string; asrModel?: string; ttsModel?: string }
  defaultVoice?: string
  defaultSpeed: number
}

export const DEFAULT_SPEECH: SpeechPrefs = {
  mode: 'cloud',
  vendor: 'volc',
  volc: { appId: '' },
  openai: { baseUrl: 'https://api.openai.com/v1' },
  defaultSpeed: 1,
}

export function speechOf(s: Record<string, unknown>): SpeechPrefs {
  const v = (s['editor.speech'] ?? {}) as Partial<SpeechPrefs>
  return { ...DEFAULT_SPEECH, ...v, volc: { ...DEFAULT_SPEECH.volc, ...v.volc }, openai: { ...DEFAULT_SPEECH.openai, ...v.openai } }
}

/** 规整 editor.speech 输入（与当前值合并；丢弃 Key 等敏感字段） */
export function sanitizeSpeech(patch: unknown, current: Record<string, unknown>): SpeechPrefs {
  const cur = speechOf(current)
  const out: SpeechPrefs = { ...cur, volc: { ...cur.volc }, openai: { ...cur.openai } }
  if (!patch || typeof patch !== 'object') return out
  const p = patch as Record<string, any>
  const str = (v: unknown) => (typeof v === 'string' ? v.trim() : undefined)
  if (p.mode === 'cloud' || p.mode === 'own') out.mode = p.mode
  if (p.vendor === 'volc' || p.vendor === 'openai') out.vendor = p.vendor
  if (p.volc && typeof p.volc === 'object') {
    if (typeof p.volc.appId === 'string') out.volc.appId = str(p.volc.appId) ?? ''
    for (const k of ['asrResourceId', 'ttsResourceId', 'ttsCluster'] as const) if (typeof p.volc[k] === 'string') out.volc[k] = str(p.volc[k]) || undefined
    if (typeof p.volc.apiBase === 'string') out.volc.apiBase = trimUrl(p.volc.apiBase) || undefined
  }
  if (p.openai && typeof p.openai === 'object') {
    if (typeof p.openai.baseUrl === 'string') out.openai.baseUrl = trimUrl(p.openai.baseUrl) || DEFAULT_SPEECH.openai.baseUrl
    for (const k of ['asrModel', 'ttsModel'] as const) if (typeof p.openai[k] === 'string') out.openai[k] = str(p.openai[k]) || undefined
  }
  if (typeof p.defaultVoice === 'string') out.defaultVoice = p.defaultVoice.trim() || undefined
  if (typeof p.defaultSpeed === 'number' && Number.isFinite(p.defaultSpeed)) out.defaultSpeed = Math.max(0.5, Math.min(2, p.defaultSpeed))
  return out
}

/** 生图 / 生视频 · grsai：settings['image.grsai']，不含 Key（Key 见 grsai.ts，走 grsai:save） */
export interface GrsaiPrefs {
  /** cloud=官方云端（经 server 中转扣积分）；own=使用自己的 grsai Key 直连 */
  mode: 'cloud' | 'own'
  /** global=https://grsaiapi.com；cn=https://grsai.dakka.com.cn；custom=自定义 baseUrl */
  node: 'global' | 'cn' | 'custom'
  baseUrl?: string
}

export const DEFAULT_GRSAI: GrsaiPrefs = { mode: 'cloud', node: 'global' }

export function grsaiOf(s: Record<string, unknown>): GrsaiPrefs {
  return { ...DEFAULT_GRSAI, ...(s['image.grsai'] as Partial<GrsaiPrefs> | undefined) }
}

/** 规整 image.grsai 输入（与当前值合并；丢弃 Key） */
export function sanitizeGrsai(patch: unknown, current: Record<string, unknown>): GrsaiPrefs {
  const out = grsaiOf(current)
  if (!patch || typeof patch !== 'object') return out
  const p = patch as Record<string, unknown>
  if (p.mode === 'cloud' || p.mode === 'own') out.mode = p.mode
  if (p.node === 'global' || p.node === 'cn' || p.node === 'custom') out.node = p.node
  if (typeof p.baseUrl === 'string') out.baseUrl = trimUrl(p.baseUrl) || undefined
  return out
}
