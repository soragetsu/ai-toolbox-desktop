import { app, ipcMain, safeStorage } from 'electron'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { maskKey } from '@toolbox/agent'
import { DEEPSEEK_BASE, webSearch } from '@toolbox/plugin-web'
import type { PluginContext } from '@toolbox/plugin-sdk'
import type { UserSettings } from './settings'

/**
 * 联网搜索（爆款导演的 web.search / web.fetch）· 自用 DeepSeek Key，写法与 grsai.ts 一致：
 * - 非敏感配置存 settings.json 的 office.search：{ mode: 'cloud' | 'own', baseUrl? }，默认 cloud（经 server 中转）；
 * - Key 用 safeStorage 加密后存 userData/search-key.bin；系统不支持加密时只保存在内存中，不落盘明文；
 * - 渲染进程只拿到掩码，走独立 IPC search:get / search:save / search:test；
 * - 插件读 ctx.settings['office.search'] 时拿到带解密 Key 的配置（只在主进程内存）。
 * 设置页入口待 feat/ui-settings-login 重做设置页后再加。
 */
export interface SearchPrefs {
  mode: 'cloud' | 'own'
  /** 自用 Key 直连的接口根，默认 https://api.deepseek.com */
  baseUrl?: string
}
export interface SearchView extends SearchPrefs { hasKey: boolean; keyMasked: string }
/** search:save 输入：apiKey undefined=不修改，空串=清除 */
export type SearchInput = Partial<SearchPrefs> & { apiKey?: string }

const KEY = 'office.search'
let key = ''
let keyLoaded = false
const keyFile = () => join(app.getPath('userData'), 'search-key.bin')
const encryptionAvailable = () => app.isReady() && safeStorage.isEncryptionAvailable()

function getKey() {
  if (!keyLoaded && app.isReady()) {
    keyLoaded = true
    try {
      if (existsSync(keyFile()) && safeStorage.isEncryptionAvailable()) key = safeStorage.decryptString(readFileSync(keyFile()))
    } catch {
      console.error('[search] 读取已保存的 DeepSeek Key 失败，需要重新填写')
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
    console.error('[search] 保存 DeepSeek Key 失败：', e?.code ?? e?.message)
  }
}

const trimUrl = (u: unknown) => String(u ?? '').trim().replace(/\/+$/, '')

export function searchOf(s: Record<string, unknown>): SearchPrefs {
  const v = (s[KEY] ?? {}) as Partial<SearchPrefs>
  return { mode: v.mode === 'own' ? 'own' : 'cloud', ...(typeof v.baseUrl === 'string' && v.baseUrl ? { baseUrl: v.baseUrl } : {}) }
}

/** 规整 office.search 输入（与当前值合并；丢弃 Key；baseUrl 只接受 http(s)） */
export function sanitizeSearch(patch: unknown, current: Record<string, unknown>): SearchPrefs {
  const out = searchOf(current)
  const p = (patch ?? {}) as Partial<SearchPrefs>
  if (p.mode === 'cloud' || p.mode === 'own') out.mode = p.mode
  if (typeof p.baseUrl === 'string') {
    const u = trimUrl(p.baseUrl)
    if (!u) delete out.baseUrl
    else if (/^https?:\/\/[^\s]+$/i.test(u)) out.baseUrl = u
    else throw new Error('接口地址需以 http:// 或 https:// 开头')
  }
  return out
}

export function searchView(s: Record<string, unknown>): SearchView {
  const k = getKey()
  return { ...searchOf(s), hasKey: Boolean(k), keyMasked: maskKey(k) }
}

/** 让 ctx.settings['office.search'] 每次读取都实时带上解密后的 Key（访问器属性，Object.assign 写入被忽略） */
export function bindSearchSettings(target: Record<string, unknown>, settings: () => UserSettings) {
  Object.defineProperty(target, KEY, { get: () => ({ ...searchOf(settings()), apiKey: getKey() }), set: () => {}, enumerable: true, configurable: true })
}

export interface SearchHost {
  settings(): UserSettings
  update(patch: Partial<UserSettings>): void
  ctx(): PluginContext
}

export function registerSearchIpc(host: SearchHost) {
  ipcMain.handle('search:get', () => ({ settings: searchView(host.settings()), encryption: encryptionAvailable() }))
  ipcMain.handle('search:save', (_e, input: SearchInput) => {
    const next = sanitizeSearch(input ?? {}, host.settings())
    if (typeof input?.apiKey === 'string') saveKey(input.apiKey.trim())
    host.update({ [KEY]: next })
    return searchView(host.settings())
  })
  /** 测试：用草稿（未填的字段用已保存的值）真实搜一次 */
  ipcMain.handle('search:test', async (_e, input?: SearchInput) => {
    try {
      const p = sanitizeSearch(input ?? {}, host.settings())
      const k = (typeof input?.apiKey === 'string' && input.apiKey.trim()) || getKey()
      if (p.mode === 'own' && !k) return { ok: false, error: '请先填写 DeepSeek API Key' }
      const ctx = host.ctx()
      const settings = { ...ctx.settings, [KEY]: { ...p, apiKey: k } }
      const r = await webSearch({ query: 'DeepSeek', count: 1 }, { ...ctx, settings })
      return { ok: true, route: r.route, results: r.results.length, base: p.mode === 'own' ? p.baseUrl || DEEPSEEK_BASE : undefined }
    } catch (e: any) {
      return { ok: false, error: String(e?.message ?? e) }
    }
  })
}
