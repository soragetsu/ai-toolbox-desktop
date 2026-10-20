import { app, BrowserWindow, ipcMain, shell } from 'electron'
import { join } from 'node:path'
import { mkdirSync } from 'node:fs'
import { AgentCore, DirectAdapter, DshAdapter, type ChatMessage } from '@toolbox/agent'
import type { PluginContext } from '@toolbox/plugin-sdk'
import imagePlugin from '@toolbox/plugin-image'
import editorPlugin from '@toolbox/plugin-editor'
import servicePlugin from '@toolbox/plugin-service'
import leadsPlugin from '@toolbox/plugin-leads'

const SERVER = process.env.TOOLBOX_SERVER_URL ?? 'http://127.0.0.1:8787'
let win: BrowserWindow
let core: AgentCore
let token = 'demo-token' // TODO: 登录后由 server 下发并安全存储（safeStorage）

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
  const dataDir = join(app.getPath('userData'), 'data')
  mkdirSync(dataDir, { recursive: true })
  const ctx: PluginContext = {
    dataDir,
    settings: {
      comfyUrl: 'http://127.0.0.1:8188',
      ffmpegPath: app.isPackaged ? join(process.resourcesPath, 'bin', 'ffmpeg.exe') : 'ffmpeg',
    },
    log: (...a) => console.log('[plugin]', ...a),
    progress: (taskId, value, note) => win?.webContents.send('task:progress', { taskId, value, note }),
    cloud: async (path, body) => {
      const r = await fetch(`${SERVER}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify(body ?? {}),
      })
      if (!r.ok) throw new Error(`云端错误 ${r.status}: ${await r.text()}`)
      return r.json()
    },
  }
  // 默认走 DeepSeek Harness，失败自动降级到直连（兼容模式）；TOOLBOX_AGENT=direct 可强制直连
  const direct = new DirectAdapter(ctx)
  core =
    process.env.TOOLBOX_AGENT === 'direct'
      ? new AgentCore(direct, ctx)
      : new AgentCore(
          new DshAdapter(ctx, {
            home: join(app.getPath('userData'), 'dsh'),
            workspace: dataDir,
            // 打包后：resources/bin/dsh（prepare-dsh-runtime 产物，含 node.exe）；开发时从 @toolbox/agent 依赖解析
            runtimeDirs: app.isPackaged
              ? [join(process.resourcesPath, 'bin', 'dsh')]
              : [join(app.getAppPath(), 'resources', 'bin', 'dsh'), join(app.getAppPath(), '..', '..', 'packages', 'agent')],
          }),
          ctx,
          { fallback: direct },
        )
  core.onStatus((s) => win?.webContents.send('agent:status', s))
  for (const p of [imagePlugin, editorPlugin, servicePlugin, leadsPlugin]) await core.use(p)
  await core.start().catch((e) => console.error('Agent 启动失败', e))
}

ipcMain.handle('win:minimize', () => win.minimize())
ipcMain.handle('win:maximize', () => (win.isMaximized() ? win.unmaximize() : win.maximize()))
ipcMain.handle('win:close', () => win.close())
ipcMain.handle('tools:list', () => core.tools.map((t) => ({ name: t.name, description: t.description })))
ipcMain.handle('tools:invoke', (_e, name: string, input: unknown) => core.invoke(name, input))
ipcMain.handle('agent:status', () => core?.status)
ipcMain.handle('agent:chat', async (e, id: string, messages: ChatMessage[]) => {
  await core.chat(messages, (ev) => e.sender.send(`agent:event:${id}`, ev))
})

app.whenReady().then(async () => {
  createWindow()
  await initCore()
})
app.on('window-all-closed', async () => {
  await core?.stop()
  app.quit()
})
