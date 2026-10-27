/**
 * 主窗口只允许停留在应用自己的页面：开发时是 dev server 的 origin，打包后是本地 file: 页面。
 * 纯函数，不依赖 electron，便于单测。
 */
export function isAppUrl(url: string, devUrl: string | undefined = process.env.ELECTRON_RENDERER_URL): boolean {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  if (devUrl) {
    try {
      return u.origin === new URL(devUrl).origin && u.origin !== 'null'
    } catch {
      return false
    }
  }
  return u.protocol === 'file:'
}
