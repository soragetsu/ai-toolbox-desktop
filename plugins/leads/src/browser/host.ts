import type { BrowserHost } from './types'

let browserHost: BrowserHost | undefined

export function setBrowserHost(host: BrowserHost | undefined) {
  browserHost = host
}

export function getBrowserHost(): BrowserHost {
  if (!browserHost) throw new Error('请先打开内置浏览器')
  return browserHost
}