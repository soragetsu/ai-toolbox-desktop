import { protocol, net, shell, clipboard, nativeImage, type CustomScheme } from 'electron'
import { resolve, relative, isAbsolute, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { existsSync } from 'node:fs'

/**
 * toolbox-asset:// 自定义协议：渲染层用它展示 dataDir 内的素材，不依赖 file://。
 * URL 形如 toolbox-asset://local/<encodeURIComponent(绝对路径)>，主进程校验路径必须位于 dataDir 内。
 */
export const ASSET_SCHEME = 'toolbox-asset'

/**
 * 需在 app ready 之前与其他 scheme（如 toolbox-media）一起传给 protocol.registerSchemesAsPrivileged ——
 * 该 API 全局只能调用一次，见 main/index.ts
 */
export const assetScheme: CustomScheme = {
  scheme: ASSET_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true },
}

export function isInside(root: string, p: string) {
  const rel = relative(resolve(root), resolve(p))
  return rel !== '' && !rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel)
}

export function handleAssetProtocol(dataDir: string) {
  protocol.handle(ASSET_SCHEME, async (req) => {
    try {
      const u = new URL(req.url)
      const p = decodeURIComponent(u.pathname.replace(/^\/+/, ''))
      if (!isInside(dataDir, p) || !existsSync(p)) return new Response('Not Found', { status: 404 })
      // 透传 Range 等请求头，视频可拖动
      return net.fetch(pathToFileURL(p).toString(), { headers: req.headers })
    } catch {
      return new Response('Bad Request', { status: 400 })
    }
  })
}

export function assertInside(dataDir: string, p: string) {
  if (typeof p !== 'string' || !isInside(dataDir, p)) throw new Error('只能操作素材库内的文件')
}

export function revealAsset(dataDir: string, p: string) {
  assertInside(dataDir, p)
  shell.showItemInFolder(p)
}

/** 复制图片到剪贴板（同时带上文件路径文本，方便粘贴到聊天软件或文件管理器） */
export function copyAsset(dataDir: string, p: string) {
  assertInside(dataDir, p)
  const img = nativeImage.createFromPath(p)
  if (img.isEmpty()) {
    clipboard.writeText(p)
    return { image: false }
  }
  clipboard.write({ image: img, text: p })
  return { image: true }
}
