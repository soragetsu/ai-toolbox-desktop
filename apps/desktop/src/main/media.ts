import { open, stat } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import type { TaskFile, TaskFileKind } from '@toolbox/office'
import { assertReadable } from './read-guard'
import { fencedFileOps, serveMedia, type Fence } from './file-fence'
import { ReadGrants } from './read-grants'
import { isAppUrl } from './app-origin'
import { BrowserWindow, dialog, ipcMain, protocol, shell, type CustomScheme } from 'electron'

/**
 * 本地媒体预览：toolbox-media://local/?path=<encodeURIComponent(绝对路径)>
 * - 不用 file://（渲染进程开发模式是 http 源，file:// 会被拦）
 * - 支持 Range 请求，<video> 可以拖动进度条
 * - 只放行音视频 / 图片 / 字幕扩展名
 * - 只读根围栏：data/、workspaces/ 与用户亲自选择过的路径（见 file-fence.ts / read-grants.ts），根外 403
 * 注意：registerSchemesAsPrivileged 全局只能调用一次，若其他模块也有自定义协议（如 toolbox-asset://），
 * 请把各自导出的 CustomScheme 合并到同一次调用里。
 */
export const MEDIA_SCHEME = 'toolbox-media'
export const mediaScheme: CustomScheme = {
  scheme: MEDIA_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
}

const FILTERS: Record<string, Electron.FileFilter[]> = {
  video: [{ name: '视频 / 图片', extensions: ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi', 'flv', 'png', 'jpg', 'jpeg', 'webp'] }],
  audio: [{ name: '音频', extensions: ['mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg'] }],
  subtitle: [{ name: '字幕', extensions: ['srt', 'ass'] }],
  image: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
  doc: [{ name: '文档', extensions: ['txt', 'md', 'markdown', 'docx', 'pdf'] }],
}

export interface OpenFilesOptions { kind?: keyof typeof FILTERS; multiple?: boolean; title?: string }

export function taskFileKind(path: string): TaskFileKind {
  const ext = extname(path).toLowerCase()
  if (/^\.(mp4|mov|m4v|webm|mkv|avi|flv|ts)$/.test(ext)) return 'video'
  if (/^\.(png|jpe?g|webp|gif|bmp)$/.test(ext)) return 'image'
  return 'file'
}

/** 在 app ready 之后调用：注册协议处理与文件相关 IPC */
export function registerMediaHandlers(readRoots: () => string[] = () => [], grants = new ReadGrants()) {
  const fence: Fence = { roots: readRoots, grants: () => grants.list() }
  const ops = fencedFileOps(fence, shell)
  protocol.handle(MEDIA_SCHEME, (req) => serveMedia(req, fence))
  // 拖进窗口的文件 / 文件夹：preload 的 files.pathOf 拿到真实 File 的路径后同步登记（只认应用自己的页面）
  ipcMain.on('files:grantDropped', (e, p: unknown) => {
    if (isAppUrl(e.senderFrame?.url ?? '')) grants.add([p])
    e.returnValue = true
  })
  ipcMain.handle('files:open', async (e, o: OpenFilesOptions = {}) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const opts: Electron.OpenDialogOptions = {
      title: o.title,
      properties: o.multiple ? ['openFile', 'multiSelections'] : ['openFile'],
      filters: [...(o.kind ? FILTERS[o.kind] : []), { name: '所有文件', extensions: ['*'] }],
    }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (r.canceled) return []
    grants.add(r.filePaths)
    return r.filePaths
  })
  ipcMain.handle('files:pickFile', async (e): Promise<TaskFile[]> => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const opts: Electron.OpenDialogOptions = {
      title: '选择要交给员工的文件',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: '视频 / 图片 / 文档', extensions: ['mp4', 'mov', 'm4v', 'webm', 'mkv', 'avi', 'flv', 'png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'txt', 'md', 'markdown', 'doc', 'docx', 'pdf', 'xls', 'xlsx', 'csv', 'ppt', 'pptx', 'srt', 'ass'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (r.canceled) return []
    grants.add(r.filePaths)
    return r.filePaths.map((path) => ({ path, name: basename(path), kind: taskFileKind(path) }))
  })
  ipcMain.handle('files:pickDir', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const opts: Electron.OpenDialogOptions = { properties: ['openDirectory', 'createDirectory'] }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (r.canceled || !r.filePaths[0]) return null
    grants.add([r.filePaths[0]])
    return r.filePaths[0]
  })
  // 打开 / 定位 / 探测：只对已存在、在只读根或用户授权内的路径生效；根外与不存在同样拒绝（isDir 返回 false）
  ipcMain.handle('files:showInFolder', (_e, p: unknown) => ops.showInFolder(p))
  ipcMain.handle('files:openPath', (_e, p: unknown) => ops.openPath(p))
  ipcMain.handle('files:openDir', (_e, p: unknown) => ops.openDir(p))
  ipcMain.handle('files:isDir', (_e, p: unknown) => ops.isDir(p))
  // 只读预览文本类产出（拆片报告 / analysis.json 等）：只认文本扩展名，最多读 512KB
  ipcMain.handle('files:readText', async (_e, p: string) => {
    const file = String(p ?? '')
    if (!TEXT_PREVIEW.test(file)) throw new Error('只支持预览文本类文件（.json / .md / .txt / .csv 等）')
    const real = await assertReadable(readRoots(), file)
    const info = await stat(real)
    if (!info.isFile()) throw new Error('不是文件')
    const max = 512 * 1024
    const fh = await open(real, 'r')
    try {
      const buf = Buffer.alloc(Math.min(info.size, max))
      const { bytesRead } = await fh.read(buf, 0, buf.length, 0)
      return { text: buf.subarray(0, bytesRead).toString('utf8'), truncated: info.size > max }
    } finally {
      await fh.close()
    }
  })
}

const TEXT_PREVIEW = /\.(json|jsonl|md|markdown|txt|csv|tsv|log|ya?ml|srt|ass|vtt)$/i
