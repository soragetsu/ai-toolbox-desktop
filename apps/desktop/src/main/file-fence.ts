import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { dirname, extname } from 'node:path'
import { Readable } from 'node:stream'
import { pathToFileURL } from 'node:url'
import { ACCESS_OUTSIDE_ERROR, assertReadable } from './read-guard'

/**
 * 主进程「能读 / 探测 / 打开本机文件」入口的统一围栏（纯 node，不依赖 electron，便于单测）。
 * 只读根 = data/ 与 workspaces/（roots）+ 用户亲自选择过的路径（grants，见 read-grants.ts）；
 * 根外、不存在、符号连结 / junction 逃逸一律同样拒绝，不泄露存在与否。
 */
export interface Fence {
  roots: () => string[]
  grants: () => string[]
}

const check = (f: Fence, p: unknown) => assertReadable(f.roots(), typeof p === 'string' ? p : '', { granted: f.grants(), error: ACCESS_OUTSIDE_ERROR })

export const MEDIA_MIME: Record<string, string> = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo', '.flv': 'video/x-flv', '.ts': 'video/mp2t',
  '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.wav': 'audio/wav', '.flac': 'audio/flac', '.ogg': 'audio/ogg',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp',
  '.srt': 'text/plain; charset=utf-8', '.ass': 'text/plain; charset=utf-8', '.vtt': 'text/vtt',
}

/** toolbox-media://local/?path=<绝对路径>：扩展名白名单 + 只读根围栏（根外 403），支持 Range */
export async function serveMedia(req: Request, f: Fence): Promise<Response> {
  const path = new URL(req.url).searchParams.get('path') ?? ''
  const type = MEDIA_MIME[extname(path).toLowerCase()]
  if (!path || !type) return new Response('forbidden', { status: 403 })
  let real: string
  try {
    real = await check(f, path)
  } catch {
    return new Response('forbidden', { status: 403 })
  }
  let size: number
  try {
    const s = await stat(real)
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
    const body = Readable.toWeb(createReadStream(real, { start, end })) as ReadableStream
    return new Response(body, {
      status: 206,
      headers: { ...headers, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': String(end - start + 1) },
    })
  }
  return new Response(Readable.toWeb(createReadStream(real)) as ReadableStream, { status: 200, headers: { ...headers, 'content-length': String(size) } })
}

/** toolbox-asset://local/<绝对路径>：只认 data/ + workspaces/（不含用户授权），realpath 复核后交给 fetchFile（net.fetch file:） */
export async function serveAsset(req: Request, roots: string[], fetchFile: (url: string, init: { headers: Headers }) => Promise<Response>): Promise<Response> {
  let p: string
  try {
    p = decodeURIComponent(new URL(req.url).pathname.replace(/^\/+/, ''))
  } catch {
    return new Response('Bad Request', { status: 400 })
  }
  let real: string
  try {
    real = await assertReadable(roots, p)
  } catch {
    return new Response('Not Found', { status: 404 })
  }
  // 透传 Range 等请求头，视频可拖动
  return fetchFile(pathToFileURL(real).toString(), { headers: req.headers })
}

export interface ShellLike {
  showItemInFolder(p: string): void
  openPath(p: string): Promise<string>
}

/** files:* 里打开 / 定位 / 探测类入口：只对已存在、在只读根或用户授权内的路径生效 */
export function fencedFileOps(f: Fence, sh: ShellLike) {
  return {
    showInFolder: async (p: unknown) => sh.showItemInFolder(await check(f, p)),
    openPath: async (p: unknown) => sh.openPath(await check(f, p)),
    openDir: async (p: unknown) => sh.openPath(dirname(await check(f, p))),
    /** 根外 / 不存在 / 非目录一律 false，与「不存在」不可区分 */
    isDir: (p: unknown) => check(f, p).then((real) => stat(real)).then((s) => s.isDirectory(), () => false),
  }
}
