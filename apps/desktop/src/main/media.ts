import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { basename, dirname, extname } from 'node:path'
import type { TaskFile, TaskFileKind } from '@toolbox/office'
import { Readable } from 'node:stream'
import { BrowserWindow, dialog, ipcMain, protocol, shell, type CustomScheme } from 'electron'

/**
 * 本地媒体预览：toolbox-media://local/?path=<encodeURIComponent(绝对路径)>
 * - 不用 file://（渲染进程开发模式是 http 源，file:// 会被拦）
 * - 支持 Range 请求，<video> 可以拖动进度条
 * - 只放行音视频 / 图片 / 字幕扩展名
 * 注意：registerSchemesAsPrivileged 全局只能调用一次，若其他模块也有自定义协议（如 toolbox-asset://），
 * 请把各自导出的 CustomScheme 合并到同一次调用里。
 */
export const MEDIA_SCHEME = 'toolbox-media'
export const mediaScheme: CustomScheme = {
  scheme: MEDIA_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
}

const MIME: Record<string, string> = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo', '.flv': 'video/x-flv', '.ts': 'video/mp2t',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.wav': 'audio/wav', '.flac': 'audio/flac', '.ogg': 'audio/ogg',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp',
  '.srt': 'text/plain; charset=utf-8', '.ass': 'text/plain; charset=utf-8', '.vtt': 'text/vtt',
}

export async function handleMedia(req: Request) {
  const path = new URL(req.url).searchParams.get('path') ?? ''
  const type = MIME[extname(path).toLowerCase()]
  if (!path || !type) return new Response('forbidden', { status: 403 })
  let size: number
  try {
    const s = await stat(path)
    if (!s.isFile()) throw new Error('not file')
    size = s.size
  } catch {
    return new Response('not found', { status: 404 })
  }
  const headers: Record<string, string> = { 'content-type': type, 'accept-ranges': 'bytes', 'cache-control': 'no-cache' }
  const range = /bytes=(\d*)-(\d*)/.exec(req.headers.get('range') ?? '')
  if (range && size > 0) {
    let start = range[1] ? Number(range[1]) : size - Number(range[2])
    let end = range[1] && range[2] ? Number(range[2]) : size - 1
    start = Math.max(0, start)
    end = Math.min(end, size - 1)
    if (start > end) return new Response(null, { status: 416, headers: { 'content-range': `bytes */${size}` } })
    const body = Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream
    return new Response(body, {
      status: 206,
      headers: { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': String(end - start + 1) },
    })
  }
  return new Response(Readable.toWeb(createReadStream(path)) as ReadableStream, { status: 200, headers: { ...headers, 'content-length': String(size) } })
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
export function registerMediaHandlers() {
  protocol.handle(MEDIA_SCHEME, handleMedia)
  ipcMain.handle('files:open', async (e, o: OpenFilesOptions = {}) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const opts: Electron.OpenDialogOptions = {
      title: o.title,
      properties: o.multiple ? ['openFile', 'multiSelections'] : ['openFile'],
      filters: [...(o.kind ? FILTERS[o.kind] : []), { name: '所有文件', extensions: ['*'] }],
    }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    return r.canceled ? [] : r.filePaths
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
    return r.canceled ? [] : r.filePaths.map((path) => ({ path, name: basename(path), kind: taskFileKind(path) }))
  })
  ipcMain.handle('files:pickDir', async (e) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const opts: Electron.OpenDialogOptions = { properties: ['openDirectory', 'createDirectory'] }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    return r.canceled ? null : r.filePaths[0]
  })
  ipcMain.handle('files:showInFolder', (_e, p: string) => shell.showItemInFolder(p))
  ipcMain.handle('files:openPath', (_e, p: string) => shell.openPath(p))
  ipcMain.handle('files:openDir', (_e, p: string) => shell.openPath(dirname(p)))
  ipcMain.handle('files:isDir', (_e, p: string) => stat(String(p)).then((s) => s.isDirectory(), () => false))
}
