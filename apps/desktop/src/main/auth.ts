import { app, ipcMain, safeStorage, type BrowserWindow } from 'electron'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { arch, cpus, hostname, networkInterfaces, platform } from 'node:os'
import { join } from 'node:path'

/**
 * 登录态：令牌用 Electron safeStorage（Windows DPAPI / macOS Keychain / libsecret）加密保存在 userData/auth.bin。
 * 系统不支持加密时只保存在内存中，不落盘明文。
 */
export interface AccountUser { id: number; phone: string | null; email: string | null; credits: number; vipUntil: number; vip: boolean; maxDevices: number }

/** 云端地址取自设置页（可随时修改） */
let server: () => string = () => ''
let token: string | null = null
let user: AccountUser | null = null
let getWin: () => BrowserWindow | undefined = () => undefined

const tokenFile = () => join(app.getPath('userData'), 'auth.bin')
const emit = (ch: string, payload: unknown) => getWin()?.webContents.send(ch, payload)

let loaded = false
/** 懒加载：safeStorage 在 Linux 上需 app ready 之后才可用 */
function loadToken() {
  if (loaded || !app.isReady()) return
  loaded = true
  try {
    if (existsSync(tokenFile()) && safeStorage.isEncryptionAvailable()) token = safeStorage.decryptString(readFileSync(tokenFile()))
  } catch {
    token = null
  }
}

function saveToken(t: string | null) {
  loaded = true
  token = t
  try {
    if (!t) rmSync(tokenFile(), { force: true })
    else if (safeStorage.isEncryptionAvailable()) writeFileSync(tokenFile(), safeStorage.encryptString(t))
  } catch (e) {
    console.error('保存登录令牌失败', e)
  }
}

/** 机器码：主机名 + 首个物理网卡 MAC + CPU 型号 + 平台 的哈希，不含可识别个人的原始信息 */
export function machineId(): string {
  const mac = Object.values(networkInterfaces()).flat().find((n) => n && !n.internal && n.mac && n.mac !== '00:00:00:00:00:00')?.mac ?? ''
  return createHash('sha256').update([hostname(), mac, cpus()[0]?.model ?? '', platform(), arch()].join('|')).digest('hex').slice(0, 32)
}

export const getToken = () => (loadToken(), token ?? '')

function setUser(u: AccountUser | null) {
  user = u
  emit('auth:changed', { loggedIn: !!token, user })
}

/** 每次云端调用后调用：同步积分余额，令牌失效时回到登录页 */
export function trackResponse(r: Response) {
  if (r.status === 401 && token) {
    saveToken(null)
    setUser(null)
    return
  }
  const bal = r.headers.get('x-credits-balance')
  if (bal !== null && user) {
    user = { ...user, credits: Number(bal) }
    emit('account:credits', user.credits)
  }
}

async function call(path: string, body?: unknown, auth = true) {
  let r: Response
  try {
    r = await fetch(`${server()}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(auth && token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body ?? {}),
    })
  } catch {
    throw new Error('无法连接云端服务，请检查网络')
  }
  if (auth) trackResponse(r)
  const j: any = await r.json().catch(() => ({}))
  if (!r.ok) throw new Error(j.error ?? `云端错误 ${r.status}`)
  return j
}

async function refreshMe() {
  if (!token) return null
  const j = await call('/v1/me')
  setUser(j.user)
  return j.user as AccountUser
}

export function registerAuthIpc(serverUrl: string | (() => string), win: () => BrowserWindow | undefined) {
  server = typeof serverUrl === 'function' ? serverUrl : () => serverUrl
  getWin = win

  ipcMain.handle('auth:state', async () => {
    loadToken()
    if (!token) return { loggedIn: false, user: null }
    try {
      return { loggedIn: true, user: await refreshMe() }
    } catch (e: any) {
      // 401 已在 trackResponse 中清除；其他错误（离线）保留登录态
      return token ? { loggedIn: true, user, offline: true, error: e.message } : { loggedIn: false, user: null }
    }
  })

  const session = async (path: string, account: string, password: string) => {
    const j = await call(path, { account, password, machineId: machineId(), deviceName: hostname() }, false)
    saveToken(j.token)
    setUser(j.user)
    return j.user as AccountUser
  }
  ipcMain.handle('auth:login', (_e, account: string, password: string) => session('/v1/auth/login', account, password))
  ipcMain.handle('auth:register', async (_e, account: string, password: string, code?: string) => {
    const u = await session('/v1/auth/register', account, password)
    if (!code) return u
    const r = await call('/v1/license/redeem', { code })
    setUser(r.user)
    return r.user as AccountUser
  })
  ipcMain.handle('auth:logout', async () => {
    await call('/v1/auth/logout').catch(() => {})
    saveToken(null)
    setUser(null)
  })
  ipcMain.handle('auth:redeem', async (_e, code: string) => {
    const r = await call('/v1/license/redeem', { code })
    setUser(r.user)
    return r
  })
  ipcMain.handle('auth:me', () => refreshMe())
  ipcMain.handle('auth:ledger', (_e, limit = 20) => call('/v1/credits/ledger', { limit }))
}
