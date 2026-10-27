/**
 * 自定义层页面的专用协议（替代 loadFile / file:）：每个窗口一个独立分区，分区上注册 rk-layer:，
 * 只伺服三类东西，其余一律 403：
 *   rk-layer://layer/page.html          → <渲染目录>/page.html
 *   rk-layer://layer/assets/<文件名>     → <渲染目录>/assets/<文件名>（文件名白名单 + 图片扩展名）
 *   rk-layer://layer/__rk/font.ttf       → 内置得意黑
 * 解析（纯函数，可离线测）拒绝 ..、反斜杠、冒号（盘符 / 备用数据流）、%00、空段、点开头的段、别的 host / 端口 / 账号；
 * 读文件时再逐级 lstat（拒绝链接 / junction / 硬链接）并比较 realpath 必须在渲染目录（或就是字体文件）里。
 * 同一分区上 file: / http: / https: 也注册成一律 403（默认拒绝），webRequest 白名单另外再挡一层。
 */
import { lstatSync, realpathSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, relative, resolve, sep, isAbsolute } from 'node:path'

export const RK_SCHEME = 'rk-layer'
export const RK_HOST = 'layer'
export const RK_ORIGIN = `${RK_SCHEME}://${RK_HOST}`
export const RK_PAGE_URL = `${RK_ORIGIN}/page.html`
export const RK_FONT_URL = `${RK_ORIGIN}/__rk/font.ttf`

/**
 * 主进程在 app ready 前要把它放进 protocol.registerSchemesAsPrivileged 的数组（全局只能调用一次）。
 * standard：相对路径 / 同源解析正常；不给 bypassCSP / supportFetchAPI / corsEnabled / stream / allowServiceWorkers。
 */
export const RK_SCHEME_PRIVILEGES = { scheme: RK_SCHEME, privileges: { standard: true, secure: true, bypassCSP: false, supportFetchAPI: false, corsEnabled: false, stream: false, allowServiceWorkers: false, codeCache: false } } as const

/** 同一分区上一律拒绝的内置协议（Electron 的 session.protocol.handle 可以接管这些） */
export const RK_DENIED_SCHEMES = ['file', 'http', 'https'] as const

const MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml',
}
const ASSET_NAME = /^[\w][\w.-]{0,79}$/

export interface LayerMount {
  /** 渲染目录（page.html + assets/），只读这里 */
  root: string
  /** 内置字体文件 */
  font: string
}

export type LayerTarget = { kind: 'page' | 'asset' | 'font'; path: string; mime: string }

/** URL → 允许伺服的文件；不在白名单里返回 undefined（纯函数，不碰磁盘） */
export function resolveLayerUrl(url: string, m: LayerMount): LayerTarget | undefined {
  if (typeof url !== 'string' || url.length > 2048) return undefined
  // 原始字符串里就不允许反斜杠 / %5c / %2f / %00 / %2e（解析器会把 %2e%2e 当成 ..，这里直接拒绝）
  if (/[\\\0]|%5c|%2f|%00|%2e/i.test(url)) return undefined
  let u: URL
  try { u = new URL(url) } catch { return undefined }
  if (u.protocol !== `${RK_SCHEME}:` || u.hostname !== RK_HOST || u.port || u.username || u.password) return undefined
  const raw = u.pathname.split('/').slice(1)
  let segs: string[]
  try { segs = raw.map((s) => decodeURIComponent(s)) } catch { return undefined }
  if (!segs.length || segs.some((s) => !s || s === '.' || s === '..' || s.startsWith('.') || /[\\/:\0*?"<>|]/.test(s) || /[\u0000-\u001f]/.test(s) || /[ .]$/.test(s))) return undefined
  if (segs.length === 1 && segs[0] === 'page.html') return { kind: 'page', path: join(m.root, 'page.html'), mime: 'text/html; charset=utf-8' }
  if (segs.length === 2 && segs[0] === '__rk' && segs[1] === 'font.ttf') return { kind: 'font', path: m.font, mime: 'font/ttf' }
  if (segs.length === 2 && segs[0] === 'assets' && ASSET_NAME.test(segs[1])) {
    const ext = /\.([a-z]+)$/i.exec(segs[1])?.[1]?.toLowerCase()
    const mime = ext ? MIME[ext] : undefined
    if (!mime) return undefined
    if (/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(segs[1])) return undefined
    return { kind: 'asset', path: join(m.root, 'assets', segs[1]), mime }
  }
  return undefined
}

const under = (t: string, r: string) => {
  const rel = relative(r, t)
  return !!rel && rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

/**
 * 读允许的文件：从渲染目录起逐级 lstat，任何一级是链接 / junction 都拒绝；文件必须是普通文件、没有硬链接；
 * realpath 必须仍在 realpath(渲染目录) 里（字体则 realpath 必须等于配置的字体文件）。失败返回 undefined。
 */
export async function readLayerTarget(t: LayerTarget, m: LayerMount): Promise<Buffer | undefined> {
  try {
    if (t.kind === 'font') {
      const st = lstatSync(t.path)
      if (!st.isFile() && !st.isSymbolicLink()) return undefined
      if (realpathSync.native(t.path) !== realpathSync.native(m.font)) return undefined
      return await readFile(t.path)
    }
    const root = resolve(m.root)
    const target = resolve(t.path)
    if (!under(target, root)) return undefined
    if (lstatSync(root).isSymbolicLink()) return undefined
    let cur = root
    for (const seg of relative(root, target).split(sep)) {
      cur = join(cur, seg)
      const st = lstatSync(cur)
      if (st.isSymbolicLink()) return undefined
      if (cur === target && (!st.isFile() || st.nlink > 1)) return undefined
    }
    const realRoot = realpathSync.native(root)
    if (!under(realpathSync.native(target), realRoot)) return undefined
    return await readFile(target)
  } catch {
    return undefined
  }
}

/** 所有自定义层响应都带的头：page.html 再加一份 CSP 响应头（和 meta 里的 CSP 取交集，更严的那份生效） */
export const RK_PAGE_CSP = [
  "default-src 'none'", "script-src 'unsafe-inline'", "style-src 'unsafe-inline'", `img-src ${RK_ORIGIN} data:`, `font-src ${RK_ORIGIN}`,
  "media-src 'none'", "connect-src 'none'", "worker-src 'none'", "frame-src 'none'", "child-src 'none'", "object-src 'none'",
  "manifest-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
].join('; ')

/** 请求白名单（webRequest 那一层用；同一套解析）：只放行能解析到白名单文件的 rk-layer: 与 data: */
export function layerRequestAllowed(url: string, m: LayerMount): boolean {
  if (url.startsWith('data:')) return true
  return resolveLayerUrl(url, m) !== undefined
}

/** 协议处理函数（Electron 的 session.protocol.handle 用；只依赖全局 Response，离线可测） */
export function layerProtocolHandler(m: LayerMount, onDeny?: (url: string) => void) {
  return async (req: { url: string; method?: string }): Promise<Response> => {
    const deny = (status: number) => { onDeny?.(req.url); return new Response(null, { status, headers: { 'cache-control': 'no-store' } }) }
    if (req.method && req.method !== 'GET' && req.method !== 'HEAD') return deny(405)
    const t = resolveLayerUrl(req.url, m)
    if (!t) return deny(403)
    const data = await readLayerTarget(t, m)
    if (!data) return deny(404)
    const headers: Record<string, string> = { 'content-type': t.mime, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-dns-prefetch-control': 'off', 'referrer-policy': 'no-referrer' }
    if (t.kind === 'page') headers['content-security-policy'] = RK_PAGE_CSP
    return new Response(new Uint8Array(data), { status: 200, headers })
  }
}

/** 同一分区上 file: / http: / https: 一律拒绝 */
export function deniedProtocolHandler(onDeny?: (url: string) => void) {
  return async (req: { url: string }): Promise<Response> => {
    onDeny?.(req.url)
    return new Response(null, { status: 403 })
  }
}
