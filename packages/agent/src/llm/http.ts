import { maskKey } from './presets'
import type { LlmEndpoint } from './types'

export class LlmError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message)
    this.name = 'LlmError'
  }
}

export const joinUrl = (base: string, path: string) => `${base.replace(/\/+$/, '')}${path}`

/** 把错误文本里出现的 Key 换成掩码（部分服务商会在报错里回显 Key） */
export function redact(text: string, key?: string) {
  return key && key.length >= 6 ? text.split(key).join(maskKey(key)) : text
}

const STATUS_HINT: Record<number, string> = {
  400: '请求参数有误',
  401: 'API Key 无效或未填写',
  403: '无权访问（Key 权限或地区限制）',
  404: '地址或模型不存在，请检查 Base URL 与模型名',
  429: '请求过于频繁或额度不足',
  500: '服务商内部错误',
  502: '服务商网关错误',
  503: '服务暂不可用',
}

/** 从各家的错误体里提取 message：{error:{message}} / [{error:{message}}] / {message} / 纯文本 */
export function errorText(text: string): string {
  try {
    const j = JSON.parse(text)
    const o = Array.isArray(j) ? j[0] : j
    const e = o?.error
    const m = (typeof e === 'string' ? e : e?.message) || o?.message || o?.detail
    if (m) return String(m)
  } catch {}
  return text.trim()
}

export async function errorFromResponse(r: Response, key?: string) {
  const body = await r.text().catch(() => '')
  const hint = STATUS_HINT[r.status]
  const msg = errorText(body).slice(0, 400)
  return new LlmError(redact(`HTTP ${r.status}${hint ? `（${hint}）` : ''}${msg ? `：${msg}` : ''}`, key), r.status)
}

/** 发请求：网络错误 / 超时 / 非 2xx 统一转成 LlmError（不含明文 Key） */
export async function send(ep: LlmEndpoint, url: string, init: RequestInit): Promise<Response> {
  const f = ep.fetch ?? fetch
  let r: Response
  try {
    r = await f(url, init)
  } catch (e: any) {
    if (e?.name === 'TimeoutError') throw new LlmError('请求超时')
    if (e?.name === 'AbortError') throw new LlmError('请求已取消')
    const cause = e?.cause?.code ?? e?.cause?.message ?? e?.message ?? String(e)
    throw new LlmError(redact(`无法连接 ${new URL(url).host}：${cause}`, ep.apiKey))
  }
  if (!r.ok) throw await errorFromResponse(r, ep.apiKey)
  return r
}

export const isEventStream = (r: Response) => (r.headers.get('content-type') ?? '').includes('text/event-stream')

export function parseJsonObject(s: string): Record<string, unknown> {
  try {
    const v = JSON.parse(s || '{}')
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {}
  } catch {
    return {}
  }
}
