import { app, ipcMain, safeStorage } from 'electron'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { maskKey } from '@toolbox/agent'
import { GrsaiDirectClient, grsaiBaseOf } from '@toolbox/plugin-image'
import { grsaiOf, sanitizeGrsai, type GrsaiPrefs, type UserSettings } from './settings'

/**
 * 生图 / 生视频 · grsai 自有 Key，写法与 speech.ts 一致：
 * - 非敏感配置存 settings.json 的 image.grsai；
 * - API Key 用 safeStorage 加密后存 userData/grsai-key.bin；系统不支持加密时只保存在内存中，不落盘明文；
 * - 渲染进程只拿到掩码，走独立 IPC grsai:get / grsai:save / grsai:test（不经 settings:set）；
 * - 插件读 ctx.settings['image.grsai'] 时拿到带解密 Key 的配置（只在主进程内存）。
 */
let key = ''
let keyLoaded = false
const keyFile = () => join(app.getPath('userData'), 'grsai-key.bin')
const encryptionAvailable = () => app.isReady() && safeStorage.isEncryptionAvailable()

function getKey() {
  if (!keyLoaded && app.isReady()) {
    keyLoaded = true
    try {
      if (existsSync(keyFile()) && safeStorage.isEncryptionAvailable()) key = safeStorage.decryptString(readFileSync(keyFile()))
    } catch {
      console.error('[grsai] 读取已保存的 grsai Key 失败，需要重新填写')
      key = ''
    }
  }
  return key
}

function saveKey(v: string) {
  getKey()
  key = v
  try {
    if (!key) rmSync(keyFile(), { force: true })
    else if (safeStorage.isEncryptionAvailable()) writeFileSync(keyFile(), safeStorage.encryptString(key))
  } catch (e: any) {
    console.error('[grsai] 保存 grsai Key 失败：', e?.code ?? e?.message)
  }
}

export interface GrsaiView extends GrsaiPrefs { hasKey: boolean; keyMasked: string }
/** grsai:save 输入：apiKey undefined=不修改，空串=清除 */
export type GrsaiInput = Partial<GrsaiPrefs> & { apiKey?: string }

export function grsaiView(s: Record<string, unknown>): GrsaiView {
  const k = getKey()
  return { ...grsaiOf(s), hasKey: Boolean(k), keyMasked: maskKey(k) }
}

/** 让 ctx.settings['image.grsai'] 每次读取都实时带上解密后的 Key（访问器属性，Object.assign 写入被忽略） */
export function bindGrsaiSettings(target: Record<string, unknown>, settings: () => UserSettings) {
  Object.defineProperty(target, 'image.grsai', { get: () => ({ ...grsaiOf(settings()), apiKey: getKey() }), set: () => {}, enumerable: true, configurable: true })
}

export interface GrsaiHost {
  settings(): UserSettings
  update(patch: Partial<UserSettings>): void
}

export function registerGrsaiIpc(host: GrsaiHost) {
  ipcMain.handle('grsai:get', () => ({ settings: grsaiView(host.settings()), encryption: encryptionAvailable() }))
  ipcMain.handle('grsai:save', (_e, input: GrsaiInput) => {
    if (typeof input?.apiKey === 'string') saveKey(input.apiKey.trim())
    host.update({ 'image.grsai': sanitizeGrsai(input ?? {}, host.settings()) })
    return grsaiView(host.settings())
  })
  /** 测试连接：可传未保存的草稿，未填的字段用已保存的值 */
  ipcMain.handle('grsai:test', async (_e, input?: GrsaiInput) => {
    const p = sanitizeGrsai(input ?? {}, host.settings())
    const k = (typeof input?.apiKey === 'string' && input.apiKey.trim()) || getKey()
    if (!k) return { ok: false, error: '请先填写 grsai API Key' }
    if (p.node === 'custom' && !p.baseUrl) return { ok: false, error: '请填写自定义 Base URL' }
    const base = grsaiBaseOf(p)
    const r = await new GrsaiDirectClient(base, k).test()
    return { ...r, base }
  })
}
