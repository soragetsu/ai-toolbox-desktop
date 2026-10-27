import { protocol, net, shell, clipboard, nativeImage, type CustomScheme } from 'electron'
import { pathToFileURL } from 'node:url'
import { existsSync } from 'node:fs'
import { isInside, isInsideAny } from './asset-roots'

export { isInside, isInsideAny }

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

/**
 * 只读预览的根：dataDir 之外可加 extraReadRoots（agent 产物目录 <userData>/workspaces）。
 * 写操作（copyAsset 等）仍只认 dataDir，见下面的 assertInside。
 */
export function handleAssetProtocol(roots: { dataDir: string; extraReadRoots?: string[] }) {
  const readRoots = [roots.dataDir, ...(roots.extraReadRoots ?? [])]
  protocol.handle(ASSET_SCHEME, async (req) => {
    try {
      const u = new URL(req.url)
      const p = decodeURIComponent(u.pathname.replace(/^\/+/, ''))
      if (!isInsideAny(readRoots, p) || !existsSync(p)) return new Response('Not Found', { status: 404 })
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

/** 在文件夹中显示：只读，可用于所有读根 */
export function revealAsset(roots: string[], p: string) {
  if (typeof p !== 'string' || !isInsideAny(roots, p)) throw new Error('只能操作素材库内的文件')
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
