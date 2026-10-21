import { app, BrowserWindow, ipcMain, protocol, shell } from 'electron'
import { join } from 'node:path'
import { existsSync, mkdirSync } from 'node:fs'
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
import { llmCall, llmTarget, registerLlmIpc, type LlmHost } from './llm'
import { bindSpeechSettings, registerSpeechIpc } from './speech'

// 自定义协议须在 ready 前注册，且 registerSchemesAsPrivileged 全局只能调用一次：所有 scheme 放在同一个数组里
protocol.registerSchemesAsPrivileged([assetScheme, mediaScheme])

let win: BrowserWindow
let core: AgentCore
let ctx: PluginContext
let dataDir = ''
let userSettings: UserSettings

/** 写入设置：持久化 + 原地同步到插件 ctx.settings，并通知界面刷新内核状态 */
function updateSettings(patch: Partial<UserSettings>) {
  userSettings = { ...userSettings, ...patch }
  saveSettings(userSettings)
  if (ctx) Object.assign(ctx.settings, userSettings)
  win?.webContents.send('agent:status', agentStatus())
  return userSettings
}
const llmHost: LlmHost = { settings: () => userSettings, update: updateSettings, ctx: () => ctx }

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
    // 插件（客服）按功能调用设置页选择的模型：官方云端或用户自带 Key 的提供方
    llm: (feature, req) => llmCall(llmHost, feature, req),
  }
  // 剪辑 · 语音：插件读取时实时带上解密后的 Key（只在主进程内存）
  bindSpeechSettings(ctx.settings, () => userSettings)
  // Agent 内核：默认直连 DeepSeek（经云端中转）。
  // 设置里开启「高级 Agent 模式」且已安装 DeepSeek Harness 组件时，改用 DshAdapter，出错自动降级到直连（兼容模式）。
  // 环境变量 TOOLBOX_AGENT=direct|dsh 可强制指定（调试用）。切换设置后重启生效。
  // AI 助手的模型每轮对话开始时按设置解析：官方云端（默认）或自定义提供方（直连，不扣积分）；
  // dsh 只支持官方云端，选了自定义提供方时本轮直接走 DirectAdapter（preferFallback）。
  const direct = new DirectAdapter(ctx, () => llmTarget(llmHost, 'assistant'))
  const dshDirs = dshRuntimeDirs()
  const useDsh = process.env.TOOLBOX_AGENT ? process.env.TOOLBOX_AGENT === 'dsh' : Boolean(userSettings.advancedAgent) && dshInstalled(dshDirs)
  core = useDsh
    ? new AgentCore(
        new DshAdapter(ctx, { home: join(app.getPath('userData'), 'dsh'), workspace: dataDir, runtimeDirs: dshDirs }),
        ctx,
        { fallback: direct, preferFallback: () => assistantCustom() },
      )
    : new AgentCore(direct, ctx)
  core.onStatus(() => win?.webContents.send('agent:status', agentStatus()))
  for (const p of [imagePlugin, editorPlugin, servicePlugin, leadsPlugin]) await core.use(p)
  await core.start().catch((e) => console.error('Agent 启动失败', e))
}

/** dsh 运行时候选目录：用户下载的组件 → 安装包内置（可选打包 dist:win:dsh）→ 开发时的 packages/agent */
function dshRuntimeDirs() {
  const dirs = [join(app.getPath('userData'), 'components', 'dsh')]
  if (app.isPackaged) dirs.push(join(process.resourcesPath, 'bin', 'dsh'))
  else dirs.push(join(app.getAppPath(), 'resources', 'bin', 'dsh'), join(app.getAppPath(), '..', '..', 'packages', 'agent'))
  return dirs
}
function dshInstalled(dirs = dshRuntimeDirs()) {
  return dirs.some((d) => existsSync(join(d, 'node_modules', '@deepseek-ai', 'dsh', 'lib', 'bin.js')))
}
function assistantCustom() {
  try {
    return llmTarget(llmHost, 'assistant').custom
  } catch {
    return true
  }
}
function agentStatus() {
  const s = core?.status ?? { adapter: 'direct', mode: 'native' as const }
  let model: { provider: string; model: string; custom: boolean } | undefined
  try {
    if (userSettings) { const t = llmTarget(llmHost, 'assistant'); model = { provider: t.label, model: t.model, custom: t.custom } }
  } catch {}
  // 选了自定义提供方时 dsh 不参与，界面显示为直连
  const adapter = model?.custom && s.adapter === 'dsh' ? 'direct' : s.adapter
  return { ...s, adapter, advancedAgent: Boolean(userSettings?.advancedAgent), dshInstalled: dshInstalled(), model }
}

registerAuthIpc(() => userSettings?.cloudUrl ?? process.env.TOOLBOX_SERVER_URL ?? 'http://127.0.0.1:8787', () => win)
ipcMain.handle('win:minimize', () => win.minimize())
ipcMain.handle('win:maximize', () => (win.isMaximized() ? win.unmaximize() : win.maximize()))
ipcMain.handle('win:close', () => win.close())
ipcMain.handle('tools:list', () => core.tools.map((t) => ({ name: t.name, description: t.description })))
ipcMain.handle('tools:invoke', (_e, name: string, input: unknown) => core.invoke(name, input))
ipcMain.handle('settings:get', () => userSettings)
ipcMain.handle('settings:set', (_e, patch: Record<string, unknown>) => updateSettings(sanitizePatch(patch ?? {}, userSettings)))
registerLlmIpc(llmHost)
registerSpeechIpc(llmHost)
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
ipcMain.handle('agent:status', () => agentStatus())
// TODO: 从 CDN 下载 prepare-dsh-runtime 产物（含 node.exe，目前约 1 GB，待裁剪）解压到 userData/components/dsh，校验 sha256 后提示重启
ipcMain.handle('agent:installDsh', () => ({ ok: false, error: '高级模式组件下载暂未开放，请使用含组件的安装包或手动放置到 ' + join(app.getPath('userData'), 'components', 'dsh') }))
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
