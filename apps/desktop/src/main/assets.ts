import { protocol, net, shell, clipboard, nativeImage, type CustomScheme } from 'electron'
import { isInside, isInsideAny } from './asset-roots'
import { assertReadable } from './read-guard'
import { serveAsset } from './file-fence'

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
 * 校验含 realpath 复核（符号连结 / junction 逃逸、不存在一律 404），见 file-fence.ts 的 serveAsset。
 */
export function handleAssetProtocol(roots: { dataDir: string; extraReadRoots?: string[] }) {
  const readRoots = [roots.dataDir, ...(roots.extraReadRoots ?? [])]
  protocol.handle(ASSET_SCHEME, (req) => serveAsset(req, readRoots, (url, init) => net.fetch(url, init)))
}

export const ASSET_OUTSIDE_ERROR = '只能操作素材库内的文件'

export function assertInside(dataDir: string, p: string) {
  if (typeof p !== 'string' || !isInside(dataDir, p)) throw new Error(ASSET_OUTSIDE_ERROR)
}

/** 在文件夹中显示：只读，可用于所有读根；须已存在且 realpath 仍在根内 */
export async function revealAsset(roots: string[], p: string) {
  shell.showItemInFolder(await assertReadable(roots, p, { error: ASSET_OUTSIDE_ERROR }))
}

/** 复制图片到剪贴板（同时带上文件路径文本，方便粘贴到聊天软件或文件管理器）；仍只认 dataDir，并做 realpath 复核 */
export async function copyAsset(dataDir: string, p: string) {
  assertInside(dataDir, p)
  const real = await assertReadable([dataDir], p, { error: ASSET_OUTSIDE_ERROR })
  const img = nativeImage.createFromPath(real)
  if (img.isEmpty()) {
    clipboard.writeText(p)
    return { image: false }
  }
  clipboard.write({ image: img, text: p })
  return { image: true }
}
