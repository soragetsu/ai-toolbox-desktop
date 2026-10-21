import type { BrowserHost } from './types'
import { setAutoDeps } from './tools-auto'
import { scoreVideo } from './relevance'
import { draftText } from './draft'
import { getMerchantProfile, recordFailure, recordSent, today } from './daily'

let browserHost: BrowserHost | undefined

export function setBrowserHost(host: BrowserHost | undefined) {
  browserHost = host
  // C 档托管接线：同一个 host 与 B 的打分 / 起草 / 计数 / 商户画像
  setAutoDeps(host ? { host, scoreVideo, draftText, daily: { today, recordSent, recordFailure }, profile: getMerchantProfile } : undefined)
}

export function getBrowserHost(): BrowserHost {
  if (!browserHost) throw new Error('请先打开内置浏览器')
  return browserHost
}