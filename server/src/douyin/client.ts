import { createHash, timingSafeEqual } from 'node:crypto'
import type { DouyinConfig } from '../config'

/**
 * 抖音开放平台官方 OpenAPI 客户端（仅调用 open.douyin.com 官方接口，详见 docs/DOUYIN.md）
 */
export class DouyinApiError extends Error {
  constructor(message: string, public code: number, public httpStatus = 200, public logId?: string) { super(message) }
  get retryable() { return this.httpStatus >= 500 || RETRYABLE_CODES.has(this.code) }
  get tokenExpired() { return TOKEN_EXPIRED_CODES.has(this.code) }
}

/** 系统内部错误 / 请求频率过高 等可重试错误码 */
export const RETRYABLE_CODES = new Set([28001005, 28003018, 2100004, -1])
/** access_token 过期 / 无效：刷新后重试一次 */
export const TOKEN_EXPIRED_CODES = new Set([2190008, 28001003, 28001008, 10008])
/** refresh_token 过期 / 无效：需要用户重新授权 */
export const REFRESH_EXPIRED_CODES = new Set([10010, 10020, 2190005])

export interface TokenData {
  access_token: string
  expires_in: number
  refresh_token: string
  refresh_expires_in: number
  open_id: string
  scope?: string
}

export interface SearchVideo {
  item_id?: string; sec_item_id: string; title?: string; cover?: string; share_url?: string; nickname?: string; create_time?: number
  statistics?: { comment_count?: number; digg_count?: number }
}
export interface SearchComment { comment_id: string; comment_user_id?: string; content?: string; create_time?: number; digg_count?: number }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export class DouyinClient {
  constructor(private cfg: DouyinConfig, private fetchImpl: typeof fetch = globalThis.fetch) {}

  get configured() { return !!(this.cfg.clientKey && this.cfg.clientSecret) }

  /** 网站应用授权页（扫码授权）：https://open.douyin.com/platform/oauth/connect/ */
  authorizeUrl(state: string): string {
    const q = new URLSearchParams({ client_key: this.cfg.clientKey, response_type: 'code', scope: this.cfg.scopes, redirect_uri: this.cfg.redirectUri, state })
    return `${this.cfg.apiBase}/platform/oauth/connect/?${q}`
  }

  /** Webhook 验签：X-Douyin-Signature = sha1(client_secret + 原始请求体) 的十六进制 */
  verifySignature(rawBody: string, signature: string | undefined): boolean {
    if (!signature || !this.cfg.clientSecret) return false
    const given = Buffer.from(signature.trim().toLowerCase())
    const candidates = [rawBody, rawBody.replace(/\r?\n/g, '')] // 部分官方示例按行读取后拼接
    return candidates.some((body) => {
      const expected = Buffer.from(createHash('sha1').update(this.cfg.clientSecret + body).digest('hex'))
      return expected.length === given.length && timingSafeEqual(expected, given)
    })
  }

  private async request(path: string, init: { method?: string; query?: Record<string, string>; form?: Record<string, string>; json?: unknown; token?: string }) {
    const url = `${this.cfg.apiBase}${path}${init.query ? `?${new URLSearchParams(init.query)}` : ''}`
    const headers: Record<string, string> = {}
    let body: string | undefined
    if (init.form) { headers['content-type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(init.form).toString() }
    if (init.json !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(init.json) }
    if (init.token) headers['access-token'] = init.token
    let res: Response
    try {
      res = await this.fetchImpl(url, { method: init.method ?? 'POST', headers, body, signal: AbortSignal.timeout(10_000) })
    } catch (e: any) {
      throw new DouyinApiError(`抖音接口网络错误：${e?.message ?? e}`, -1, 599)
    }
    const text = await res.text()
    let j: any = {}
    try { j = text ? JSON.parse(text) : {} } catch { /* 非 JSON */ }
    // 兼容两种响应格式：{ data: { error_code, description }, extra: {...} } 与 { err_no, err_msg, data }
    const code = Number(j?.data?.error_code ?? j?.extra?.error_code ?? j?.err_no ?? (res.ok ? 0 : -1)) || 0
    const desc = j?.data?.description || j?.extra?.description || j?.err_msg || j?.message || text.slice(0, 200)
    const logId = j?.extra?.logid ?? j?.log_id ?? j?.data?.log_id
    if (!res.ok || code !== 0) {
      const sub = j?.extra?.sub_error_code
      throw new DouyinApiError(`抖音接口错误 ${code}${sub ? `/${sub}` : ''}：${desc}`, code || -1, res.status, logId)
    }
    return j
  }

  async exchangeCode(code: string): Promise<TokenData> {
    const j = await this.request('/oauth/access_token/', {
      form: { client_key: this.cfg.clientKey, client_secret: this.cfg.clientSecret, code, grant_type: 'authorization_code' },
    })
    return j.data
  }

  /** 刷新 access_token（不改变 refresh_token） */
  async refreshAccessToken(refreshToken: string): Promise<TokenData> {
    const j = await this.request('/oauth/refresh_token/', {
      form: { client_key: this.cfg.clientKey, grant_type: 'refresh_token', refresh_token: refreshToken },
    })
    return j.data
  }

  /** 续期 refresh_token（旧的立即失效，最多续 5 次） */
  async renewRefreshToken(refreshToken: string): Promise<{ refresh_token: string; expires_in: number }> {
    const j = await this.request('/oauth/renew_refresh_token/', { form: { client_key: this.cfg.clientKey, refresh_token: refreshToken } })
    return j.data
  }

  async userInfo(accessToken: string, openId: string): Promise<{ nickname?: string; avatar?: string }> {
    const j = await this.request('/oauth/userinfo/', { form: { access_token: accessToken, open_id: openId } })
    return j.data ?? {}
  }

  /** 回复视频评论（scope: item.comment），只能回复授权用户自己发布的视频 */
  async replyComment(accessToken: string, openId: string, p: { itemId: string; commentId?: string; content: string }) {
    const j = await this.request('/item/comment/reply/', {
      query: { open_id: openId }, token: accessToken,
      json: { item_id: p.itemId, ...(p.commentId ? { comment_id: p.commentId } : {}), content: p.content },
    })
    return { commentId: j?.data?.comment_id as string | undefined }
  }

  /** 发送私信（scope: im.direct_message），scene=im_reply_msg 回复用户 24 小时内的私信 */
  async sendMessage(accessToken: string, openId: string, p: { toUserId: string; msgId: string; conversationId: string; text: string }) {
    const j = await this.request('/im/send/msg/', {
      query: { open_id: openId }, token: accessToken,
      json: { scene: 'im_reply_msg', to_user_id: p.toUserId, msg_id: p.msgId, conversation_id: p.conversationId, content: { msg_type: 1, text: { text: p.text } } },
    })
    return { msgId: (j?.msg_id ?? j?.data?.msg_id) as string | undefined }
  }

  /** 关键词视频搜索（scope: video.search）：按关键词搜索全站公开视频 */
  async searchVideos(accessToken: string, openId: string, p: { keyword: string; cursor?: number; count?: number }) {
    const j = await this.request('/video/search/', {
      method: 'GET', token: accessToken,
      query: { open_id: openId, keyword: p.keyword, cursor: String(p.cursor ?? 0), count: String(p.count ?? 10) },
    })
    return { list: (j?.data?.list ?? []) as SearchVideo[], cursor: Number(j?.data?.cursor) || 0, hasMore: !!j?.data?.has_more }
  }

  /** 关键词视频评论列表（scope: video.search.comment） */
  async searchComments(accessToken: string, openId: string, p: { secItemId: string; cursor?: number; count?: number }) {
    const j = await this.request('/video/search/comment/list/', {
      method: 'GET', token: accessToken,
      query: { open_id: openId, sec_item_id: p.secItemId, cursor: String(p.cursor ?? 0), count: String(p.count ?? 20) },
    })
    return { list: (j?.data?.list ?? []) as SearchComment[], cursor: Number(j?.data?.cursor) || 0, hasMore: !!j?.data?.has_more }
  }

  /** 回复关键词视频的评论（scope: video.search.comment），以授权企业号身份公开回复 */
  async replySearchComment(accessToken: string, openId: string, p: { secItemId: string; commentId: string; content: string }) {
    const j = await this.request('/video/search/comment/reply/', {
      query: { open_id: openId }, token: accessToken,
      json: { sec_item_id: p.secItemId, comment_id: p.commentId, content: p.content },
    })
    return { commentId: j?.data?.comment_id as string | undefined }
  }
}

/** 失败重试：网络错误 / 5xx / 可重试错误码按退避间隔重试 */
export async function withRetry<T>(fn: (attempt: number) => Promise<T>, delays: number[]): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn(attempt)
    } catch (e) {
      if (!(e instanceof DouyinApiError) || !e.retryable || attempt >= delays.length) throw e
      await sleep(delays[attempt])
    }
  }
}

/** 滑动窗口限流（单进程内存；多实例部署请换 Redis） */
export class RateLimiter {
  private hits = new Map<string, number[]>()
  constructor(private limit: number, private windowMs: number) {}
  take(key: string, now = Date.now()): boolean {
    const arr = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs)
    if (arr.length >= this.limit) { this.hits.set(key, arr); return false }
    arr.push(now)
    this.hits.set(key, arr)
    return true
  }
}
