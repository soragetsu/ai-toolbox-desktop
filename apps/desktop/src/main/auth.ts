import { app, ipcMain, safeStorage, type BrowserWindow } from 'electron'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { arch, cpus, hostname, networkInterfaces, platform } from 'node:os'
import { join } from 'node:path'

/**
 * 登录态：令牌用 Electron safeStorage（Windows DPAPI / macOS Keychain / libsecret）加密保存在 userData/auth.bin。
 * 系统不支持加密时只保存在内存中，不落盘明文。
 */
export interface AccountUser { id: number; phone: string | null; email: string | null; username: string | null; credits: number; vipUntil: number; vip: boolean; maxDevices: number }

/**
 * 离线 / 本地体验模式：不连接云端服务也能进入主界面测试本地功能（本地 ComfyUI、FFmpeg 剪辑、知识库等）。
 * - 登录页点「离线体验」进入，选择保存在 userData/offline.flag，下次启动直接进入；退出登录即清除。
 * - 环境变量 TOOLBOX_OFFLINE=1 或启动参数 --offline 强制离线（不可在界面退出）。
 * - 离线时所有云端调用（AI 助手、积分、卡密、云端生图/生视频、抖音获客）直接抛出 OFFLINE_ERROR，不会发起请求。
 */
export const OFFLINE_USER: AccountUser = { id: 0, phone: null, email: '离线体验账号', username: null, credits: 0, vipUntil: 0, vip: false, maxDevices: 1 }
export const OFFLINE_ERROR = '离线体验模式下不可用：该功能需要连接云端服务。请退出离线体验并登录，或在「设置 → 云端服务」中配置服务器地址'
export const offlineForced = () => process.env.TOOLBOX_OFFLINE === '1' || process.env.TOOLBOX_OFFLINE === 'true' || process.argv.includes('--offline')
let offlineChosen: boolean | null = null
const offlineFile = () => join(app.getPath('userData'), 'offline.flag')
export function isOffline(): boolean {
  if (offlineForced()) return true
  if (offlineChosen === null && app.isReady()) offlineChosen = existsSync(offlineFile())
  return Boolean(offlineChosen)
}
function setOffline(on: boolean) {
  offlineChosen = on
  try {
    if (on) writeFileSync(offlineFile(), String(Date.now()))
    else rmSync(offlineFile(), { force: true })
  } catch (e) {
    console.error('保存离线模式失败', e)
  }
}
/** 发给渲染进程的登录态 */
const authState = () =>
  isOffline() ? { loggedIn: true, user: OFFLINE_USER, localMode: true, forced: offlineForced() } : { loggedIn: !!token, user, localMode: false }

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
  emit('auth:changed', authState())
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
  if (isOffline()) throw new Error(OFFLINE_ERROR)
  let r: Response
  try {
    r = await fetch(`${server()}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(auth && token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body ?? {}),
    })
  } catch {
    throw new Error(`无法连接云端服务（${server() || '未配置地址'}），请检查网络或服务器地址`)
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
    if (isOffline()) return authState()
    if (!token) return { loggedIn: false, user: null }
    try {
      return { loggedIn: true, user: await refreshMe() }
    } catch (e: any) {
      // 401 已在 trackResponse 中清除；其他错误（离线）保留登录态
      return token ? { loggedIn: true, user, offline: true, error: e.message } : { loggedIn: false, user: null }
    }
  })

  const session = async (path: string, account: string, password: string, extra?: { code?: string }) => {
    const j = await call(path, { account, password, machineId: machineId(), deviceName: hostname(), ...extra }, false)
    saveToken(j.token)
    setUser(j.user)
    return j.user as AccountUser
  }
  ipcMain.handle('auth:login', (_e, account: string, password: string) => session('/v1/auth/login', account, password))
  // 卡密随注册一并提交，服务端在同一事务里建号 + 兑换 + 绑定设备；不要再单独调用 /v1/license/redeem，否则同一张卡会兑换两次
  ipcMain.handle('auth:register', (_e, account: string, password: string, code?: string) =>
    session('/v1/auth/register', account, password, code ? { code } : undefined))
  /** 云端注册开关：读 /health；连不上或旧版服务端没有该字段时按选填处理，由服务端兜底报错 */
  ipcMain.handle('auth:serverInfo', async () => {
    if (isOffline()) return { requireLicenseToRegister: false }
    try {
      const r = await fetch(`${server().replace(/\/+$/, '')}/health`, { signal: AbortSignal.timeout(5000) })
      const j: any = await r.json().catch(() => ({}))
      return { requireLicenseToRegister: r.ok && j?.requireLicenseToRegister === true }
    } catch {
      return { requireLicenseToRegister: false }
    }
  })
  ipcMain.handle('auth:enterOffline', () => {
    setOffline(true)
    emit('auth:changed', authState())
    return authState()
  })
  ipcMain.handle('auth:logout', async () => {
    if (isOffline()) {
      if (offlineForced()) throw new Error('已通过 TOOLBOX_OFFLINE=1 / --offline 强制离线，去掉后重启即可登录')
      setOffline(false)
      return emit('auth:changed', authState())
    }
    await call('/v1/auth/logout').catch(() => {})
    saveToken(null)
    setUser(null)
  })
  ipcMain.handle('auth:redeem', async (_e, code: string) => {
    const r = await call('/v1/license/redeem', { code })
    setUser(r.user)
    return r
  })
  ipcMain.handle('auth:me', () => (isOffline() ? OFFLINE_USER : refreshMe()))
  ipcMain.handle('auth:ledger', (_e, limit = 20) => (isOffline() ? { balance: 0, items: [] } : call('/v1/credits/ledger', { limit })))
}
