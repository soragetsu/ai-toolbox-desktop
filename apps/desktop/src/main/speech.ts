import { app, ipcMain, safeStorage } from 'electron'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { maskKey } from '@toolbox/agent'
import { sanitizeSpeech, speechOf, type SpeechPrefs, type UserSettings } from './settings'

/**
 * 剪辑 · 语音（ASR 字幕 / TTS 配音），写法与 llm.ts 一致：
 * - 非敏感配置存 settings.json 的 editor.speech；
 * - 火山 Access Token / OpenAI 兼容 API Key 用 safeStorage 加密后存 userData/speech-keys.bin；
 *   系统不支持加密时只保存在内存中，不落盘明文；
 * - 渲染进程只拿到掩码，走独立 IPC speech:get / speech:save（不经 settings:set）；
 * - 插件读 ctx.settings['editor.speech'] 时拿到带解密 Key 的配置（只在主进程内存）。
 */
type KeyName = 'volc' | 'volcKey' | 'openai'
let keys: Partial<Record<KeyName, string>> = {}
let keysLoaded = false
const keyFile = () => join(app.getPath('userData'), 'speech-keys.bin')
const encryptionAvailable = () => app.isReady() && safeStorage.isEncryptionAvailable()

function loadKeys() {
  if (keysLoaded || !app.isReady()) return
  keysLoaded = true
  try {
    if (existsSync(keyFile()) && safeStorage.isEncryptionAvailable()) keys = JSON.parse(safeStorage.decryptString(readFileSync(keyFile())))
  } catch {
    console.error('[speech] 读取已保存的语音 Key 失败，需要重新填写')
    keys = {}
  }
}

function saveKeys() {
  try {
    if (!Object.values(keys).some(Boolean)) rmSync(keyFile(), { force: true })
    else if (safeStorage.isEncryptionAvailable()) writeFileSync(keyFile(), safeStorage.encryptString(JSON.stringify(keys)))
  } catch (e: any) {
    console.error('[speech] 保存语音 Key 失败：', e?.code ?? e?.message)
  }
}

const getKey = (k: KeyName) => (loadKeys(), keys[k] ?? '')

export interface SpeechView extends Omit<SpeechPrefs, 'volc' | 'openai'> {
  volc: SpeechPrefs['volc'] & { hasKey: boolean; keyMasked: string; hasApiKey: boolean; apiKeyMasked: string }
  openai: SpeechPrefs['openai'] & { hasKey: boolean; keyMasked: string }
}
/** speech:save 输入：Key 字段 undefined=不修改，空串=清除 */
export type SpeechInput = Partial<Omit<SpeechPrefs, 'volc' | 'openai'>> & {
  volc?: Partial<SpeechPrefs['volc']> & { accessToken?: string; apiKey?: string }
  openai?: Partial<SpeechPrefs['openai']> & { apiKey?: string }
}

export function speechView(s: Record<string, unknown>): SpeechView {
  const p = speechOf(s)
  const v = getKey('volc'),
    vk = getKey('volcKey'),
    o = getKey('openai')
  return {
    ...p,
    volc: { ...p.volc, hasKey: Boolean(v), keyMasked: maskKey(v), hasApiKey: Boolean(vk), apiKeyMasked: maskKey(vk) },
    openai: { ...p.openai, hasKey: Boolean(o), keyMasked: maskKey(o) },
  }
}

/** 插件用：带解密后的 Key */
export function speechForPlugin(s: Record<string, unknown>) {
  const p = speechOf(s)
  return { ...p, volc: { ...p.volc, accessToken: getKey('volc'), apiKey: getKey('volcKey') }, openai: { ...p.openai, apiKey: getKey('openai') } }
}

/**
 * 让 ctx.settings['editor.speech'] 每次读取都实时带上解密后的 Key：
 * 用访问器属性，其他地方 Object.assign(ctx.settings, userSettings) 时写入被忽略，不会覆盖成无 Key 的版本。
 */
export function bindSpeechSettings(target: Record<string, unknown>, settings: () => UserSettings) {
  Object.defineProperty(target, 'editor.speech', { get: () => speechForPlugin(settings()), set: () => {}, enumerable: true, configurable: true })
}

export interface SpeechHost {
  settings(): UserSettings
  update(patch: Partial<UserSettings>): void
}

export function registerSpeechIpc(host: SpeechHost) {
  ipcMain.handle('speech:get', () => ({ settings: speechView(host.settings()), encryption: encryptionAvailable() }))
  ipcMain.handle('speech:save', (_e, input: SpeechInput) => {
    const pick = (v: unknown, k: KeyName) => {
      if (typeof v !== 'string') return false
      const t = v.trim()
      if (t) keys[k] = t
      else delete keys[k]
      return true
    }
    loadKeys()
    const changed = [pick(input?.volc?.accessToken, 'volc'), pick(input?.volc?.apiKey, 'volcKey'), pick(input?.openai?.apiKey, 'openai')].some(Boolean)
    if (changed) saveKeys()
    host.update({ 'editor.speech': sanitizeSpeech(input ?? {}, host.settings()) })
    return speechView(host.settings())
  })
}
