// 自动更新：检查更新 → 下载（带进度）→ 重启安装
// 更新源由打包时 electron-builder 的 publish 配置写入 resources/app-update.yml（见 electron-builder.config.cjs）
// 运行时覆盖（便于内测 / 切换服务器）：
//   TOOLBOX_UPDATE_URL   改用 generic 更新源，如 https://download.example.com/ai-toolbox/win/
//   TOOLBOX_UPDATE_TOKEN 私有 GitHub 仓库的只读令牌（仅限内部测试，切勿随正式包分发）
import { app, ipcMain, type BrowserWindow } from 'electron'
import { autoUpdater, type ProgressInfo, type UpdateInfo } from 'electron-updater'

export type UpdateStatus =
  | { state: 'disabled'; reason: string }
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'available'; version: string; releaseNotes?: string; releaseDate?: string }
  | { state: 'not-available'; version: string }
  | { state: 'downloading'; percent: number; transferred: number; total: number; bytesPerSecond: number }
  | { state: 'downloaded'; version: string }
  | { state: 'error'; message: string }

let status: UpdateStatus = { state: 'idle' }
let getWin: () => BrowserWindow | undefined = () => undefined

function emit(s: UpdateStatus) {
  status = s
  getWin()?.webContents.send('update:status', s)
}

const notes = (i: UpdateInfo) =>
  typeof i.releaseNotes === 'string' ? i.releaseNotes : i.releaseNotes?.map((n) => n.note).join('\n') ?? undefined

export function setupUpdater(win: () => BrowserWindow | undefined) {
  getWin = win
  ipcMain.handle('update:status', () => status)
  ipcMain.handle('update:check', () => check())
  ipcMain.handle('update:download', async () => {
    if (status.state !== 'available') return status
    await autoUpdater.downloadUpdate()
    return status
  })
  ipcMain.handle('update:install', () => {
    if (status.state === 'downloaded') setImmediate(() => autoUpdater.quitAndInstall(false, true))
    return status
  })

  if (!app.isPackaged && !process.env.TOOLBOX_UPDATE_DEV) {
    status = { state: 'disabled', reason: '开发模式不检查更新' }
    return
  }

  autoUpdater.autoDownload = false // 由用户确认后再下载
  autoUpdater.autoInstallOnAppQuit = true
  autoUpdater.logger = console
  if (process.env.TOOLBOX_UPDATE_URL) autoUpdater.setFeedURL({ provider: 'generic', url: process.env.TOOLBOX_UPDATE_URL })
  if (process.env.TOOLBOX_UPDATE_TOKEN) autoUpdater.addAuthHeader(`token ${process.env.TOOLBOX_UPDATE_TOKEN}`)

  autoUpdater.on('checking-for-update', () => emit({ state: 'checking' }))
  autoUpdater.on('update-available', (i) =>
    emit({ state: 'available', version: i.version, releaseNotes: notes(i), releaseDate: i.releaseDate }),
  )
  autoUpdater.on('update-not-available', (i) => emit({ state: 'not-available', version: i.version }))
  autoUpdater.on('download-progress', (p: ProgressInfo) =>
    emit({ state: 'downloading', percent: p.percent, transferred: p.transferred, total: p.total, bytesPerSecond: p.bytesPerSecond }),
  )
  autoUpdater.on('update-downloaded', (i) => emit({ state: 'downloaded', version: i.version }))
  autoUpdater.on('error', (e) => emit({ state: 'error', message: e?.message ?? String(e) }))

  // 启动 10 秒后静默检查一次
  setTimeout(() => void check(), 10_000)
}

async function check(): Promise<UpdateStatus> {
  if (status.state === 'disabled') return status
  try {
    await autoUpdater.checkForUpdates()
  } catch (e) {
    emit({ state: 'error', message: (e as Error).message })
  }
  return status
}
