import { app, BrowserWindow, ipcMain, protocol, shell } from 'electron'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { AgentCore, DirectAdapter, DshAdapter, type ChatMessage } from '@toolbox/agent'
import type { PluginContext } from '@toolbox/plugin-sdk'
import imagePlugin, { comfyFor, listAssets } from '@toolbox/plugin-image'
import editorPlugin from '@toolbox/plugin-editor'
import servicePlugin from '@toolbox/plugin-service'
import leadsPlugin from '@toolbox/plugin-leads'
import { setupUpdater } from './updater'
import { getToken, registerAuthIpc, trackResponse } from './auth'
import { loadSettings, saveSettings, sanitizePatch, type UserSettings } from './settings'
import { assetScheme, handleAssetProtocol, revealAsset, copyAsset } from './assets'
import { mediaScheme, registerMediaHandlers } from './media'

// 自定义协议须在 ready 前注册，且 registerSchemesAsPrivileged 全局只能调用一次：所有 scheme 放在同一个数组里
protocol.registerSchemesAsPrivileged([assetScheme, mediaScheme])

let win: BrowserWindow
let core: AgentCore
let ctx: PluginContext
let dataDir = ''
let userSettings: UserSettings

function createWindow() {
  win = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 1100,
    minHeight: 700,
    frame: false, // 无边框，自绘标题栏
    backgroundColor: '#0b0b12',
    titleBarStyle: 'hidden',
    show: false,
    webPreferences: { preload: join(__dirname, '../preload/index.js'), sandbox: false, contextIsolation: true },
  })
  win.once('ready-to-show', () => win.show())
  win.webContents.setWindowOpenHandler(({ url }) => (shell.openExternal(url), { action: 'deny' }))
  if (process.env.ELECTRON_RENDERER_URL) win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else win.loadFile(join(__dirname, '../renderer/index.html'))
}

async function initCore() {
  const cloudFetch = (path: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers)
    const t = getToken()
    if (t) headers.set('authorization', `Bearer ${t}`)
    // 同步积分余额；401 时回到登录页（流式响应也会带 x-credits-balance）
    return fetch(`${userSettings.cloudUrl}${path}`, { ...init, headers }).then((r) => (trackResponse(r), r))
  }
  ctx = {
    dataDir,
    // 同一个对象原地更新：插件每次读取 ctx.settings 都拿到最新设置
    settings: {
      ...userSettings,
      // 打包后使用内置的 resources/bin/ffmpeg.exe / ffprobe.exe（见 scripts/fetch-ffmpeg.ps1）
      ffmpegPath: app.isPackaged ? join(process.resourcesPath, 'bin', 'ffmpeg.exe') : 'ffmpeg',
      ffprobePath: app.isPackaged ? join(process.resourcesPath, 'bin', 'ffprobe.exe') : 'ffprobe',
    },
    log: (...a) => console.log('[plugin]', ...a),
    progress: (taskId, value, note) => win?.webContents.send('task:progress', { taskId, value, note }),
    cloudFetch,
    cloud: async (path, body) => {
      const r = await cloudFetch(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body ?? {}),
      })
      if (!r.ok) throw new Error(`云端错误 ${r.status}: ${await r.text()}`)
      return r.json()
    },
  }
  const adapter = process.env.TOOLBOX_AGENT === 'dsh' ? new DshAdapter() : new DirectAdapter(ctx)
  core = new AgentCore(adapter, ctx)
  for (const p of [imagePlugin, editorPlugin, servicePlugin, leadsPlugin]) await core.use(p)
  await core.start().catch((e) => console.error('Agent 启动失败', e))
}

registerAuthIpc(() => userSettings?.cloudUrl ?? process.env.TOOLBOX_SERVER_URL ?? 'http://127.0.0.1:8787', () => win)
ipcMain.handle('win:minimize', () => win.minimize())
ipcMain.handle('win:maximize', () => (win.isMaximized() ? win.unmaximize() : win.maximize()))
ipcMain.handle('win:close', () => win.close())
ipcMain.handle('tools:list', () => core.tools.map((t) => ({ name: t.name, description: t.description })))
ipcMain.handle('tools:invoke', (_e, name: string, input: unknown) => core.invoke(name, input))
ipcMain.handle('settings:get', () => userSettings)
ipcMain.handle('settings:set', (_e, patch: Record<string, unknown>) => {
  userSettings = { ...userSettings, ...sanitizePatch(patch ?? {}) }
  saveSettings(userSettings)
  if (ctx) Object.assign(ctx.settings, userSettings)
  return userSettings
})
ipcMain.handle('settings:testComfy', (_e, url?: string) => comfyFor(ctx, { mode: 'local', comfyUrl: url || userSettings.comfyUrl }).stats())
ipcMain.handle('settings:testCloud', async (_e, url?: string) => {
  const base = (url || userSettings.cloudUrl).replace(/\/+$/, '')
  try {
    const r = await fetch(`${base}/health`, { signal: AbortSignal.timeout(5000) })
    return { ok: r.ok, error: r.ok ? undefined : `HTTP ${r.status}` }
  } catch (e: any) {
    return { ok: false, error: e?.name === 'TimeoutError' ? '连接超时' : String(e?.cause?.code ?? e?.message ?? e) }
  }
})
ipcMain.handle('assets:list', (_e, opts?: { kind?: 'image' | 'video'; limit?: number }) => listAssets(dataDir, opts))
ipcMain.handle('assets:reveal', (_e, p: string) => revealAsset(dataDir, p))
ipcMain.handle('assets:copy', (_e, p: string) => copyAsset(dataDir, p))
ipcMain.handle('agent:chat', async (e, id: string, messages: ChatMessage[]) => {
  await core.chat(messages, (ev) => e.sender.send(`agent:event:${id}`, ev))
})

app.whenReady().then(async () => {
  dataDir = join(app.getPath('userData'), 'data')
  mkdirSync(dataDir, { recursive: true })
  userSettings = loadSettings()
  handleAssetProtocol(dataDir)
  registerMediaHandlers()
  createWindow()
  setupUpdater(() => win)
  await initCore()
})
app.on('window-all-closed', async () => {
  await core?.stop()
  app.quit()
})
