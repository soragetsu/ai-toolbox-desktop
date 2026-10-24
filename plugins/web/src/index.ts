import { definePlugin, defineTool, quoteCalls, type PluginContext, type ToolRoute } from '@toolbox/plugin-sdk'

/**
 * 联网搜索 / 读网页（DeepSeek Search / Fetch API，见 docs/DSH.md §4）：
 * - cloud（默认）：经 server 中转 POST /v1/tools/search、/v1/tools/fetch（server/src/routes/search.ts），Key 只在 server；
 * - own：用户自己的 DeepSeek Key 直连 https://api.deepseek.com/v1/tools/*（Key 由主进程 safeStorage 保存，
 *   插件读 ctx.settings['office.search'].apiKey 时才拿到，见 apps/desktop/src/main/search.ts）。
 * 积分为 0 期间不标 requiresApproval（TALENT-MARKET-PLAN Q7）；计费开始后再加。
 */

export const DEEPSEEK_BASE = 'https://api.deepseek.com'
export const MAX_QUERY = 128
export const MAX_URL = 8192
/** 给模型看的搜索结果条数上限（接口允许 1–50，结果全塞给模型太费 token） */
export const MAX_COUNT = 10
/** web.fetch 返回给模型的正文上限（字） */
export const DEFAULT_FETCH_CHARS = 6000
export const MAX_FETCH_CHARS = 20000

export interface SearchPrefs {
  mode: 'cloud' | 'own'
  /** 自用 Key 直连时的接口根地址，默认 https://api.deepseek.com（联调可指向 mock） */
  baseUrl?: string
  /** 仅主进程内存里有（访问器注入），不落盘到 settings.json */
  apiKey?: string
}

export interface SearchInput {
  query: string
  /** 1–10，默认 5 */
  count?: number
  /** 用户原始问题，帮助上游重排 */
  question?: string
}

export interface SearchHit {
  title: string
  url: string
  snippet: string
  date?: string
  site?: string
}

export interface SearchResult {
  query: string
  results: SearchHit[]
  route: Exclude<ToolRoute, 'local'>
}

export interface FetchInput {
  url: string
  /** 返回正文最多多少字，默认 6000，最多 20000 */
  maxChars?: number
}

export interface FetchResult {
  url: string
  title: string
  content: string
  /** 正文被截断前的字数 */
  chars: number
  truncated: boolean
  route: Exclude<ToolRoute, 'local'>
}

export function searchPrefs(settings: Record<string, any> | undefined): SearchPrefs {
  const s = (settings?.['office.search'] ?? {}) as Partial<SearchPrefs>
  return { mode: s.mode === 'own' ? 'own' : 'cloud', baseUrl: typeof s.baseUrl === 'string' ? s.baseUrl : undefined, apiKey: typeof s.apiKey === 'string' ? s.apiKey : undefined }
}

/** 与 packages/office 的 routeFromSettings 同规则：office.search.mode=own 走自用，其余走云端 */
export const searchRoute = (settings: Record<string, any> | undefined): 'cloud' | 'own' => searchPrefs(settings).mode

export class SearchNotConfiguredError extends Error {
  code = 'SEARCH_NOT_CONFIGURED' as const
  constructor(detail: string) {
    super(`联网搜索不可用：${detail}`)
    this.name = 'SearchNotConfiguredError'
  }
}

export function checkQuery(q: unknown): string {
  const s = typeof q === 'string' ? q.trim() : ''
  if (!s) throw new Error('搜索词不能为空')
  if ([...s].length > MAX_QUERY) throw new Error(`搜索词太长（${[...s].length} 字），最多 ${MAX_QUERY} 字`)
  return s
}

export function checkUrl(u: unknown): string {
  const s = typeof u === 'string' ? u.trim() : ''
  if (!s) throw new Error('网址不能为空')
  if (s.length > MAX_URL) throw new Error('网址太长')
  let url: URL
  try {
    url = new URL(s)
  } catch {
    throw new Error(`不是有效的网址：${s.slice(0, 80)}`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('只支持 http / https 网址')
  if (url.username || url.password) throw new Error('网址里不能带用户名或密码')
  return url.toString()
}

const clampInt = (v: unknown, min: number, max: number, def: number) => {
  const n = Math.round(Number(v))
  return Number.isFinite(n) && v !== undefined && v !== null ? Math.min(max, Math.max(min, n)) : def
}
const cut = (s: unknown, n: number) => {
  const t = typeof s === 'string' ? s.replace(/\s+/g, ' ').trim() : ''
  return [...t].length > n ? [...t].slice(0, n).join('') + '…' : t
}

/** 上游 results → 精简给模型（只留标题 / 链接 / 摘要 / 日期 / 站点，去掉空链接与重复链接） */
export function normalizeHits(raw: unknown, count: number): SearchHit[] {
  const list: any[] = Array.isArray((raw as any)?.results) ? (raw as any).results : []
  const seen = new Set<string>()
  const out: SearchHit[] = []
  for (const r of list) {
    const url = typeof r?.url === 'string' ? r.url.trim() : ''
    if (!/^https?:\/\//i.test(url) || seen.has(url)) continue
    seen.add(url)
    out.push({
      title: cut(r.title, 80) || url,
      url,
      snippet: cut(r.snippet || r.summary, 240),
      ...(typeof r.date === 'string' && r.date ? { date: r.date } : {}),
      ...(typeof r.site_name === 'string' && r.site_name ? { site: cut(r.site_name, 30) } : {}),
    })
    if (out.length >= count) break
  }
  return out
}

type Fetch = typeof fetch

/** 发请求：cloud 经 ctx.cloudFetch（没有时 ctx.cloud）；own 直连 DeepSeek */
async function call(ctx: PluginContext, kind: 'search' | 'fetch', body: Record<string, unknown>, deps: { fetch?: Fetch } = {}) {
  const p = searchPrefs(ctx.settings)
  const route = p.mode
  const label = kind === 'search' ? '联网搜索' : '读取网页'
  if (route === 'own') {
    if (!p.apiKey) throw new SearchNotConfiguredError('选择了自用 DeepSeek Key，但还没有填写 Key')
    const base = (p.baseUrl || DEEPSEEK_BASE).replace(/\/+$/, '').replace(/\/v1$/, '')
    const r = await (deps.fetch ?? globalThis.fetch)(`${base}/v1/tools/${kind}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${p.apiKey}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(kind === 'search' ? 30_000 : 60_000),
    })
    const text = await r.text()
    if (r.status === 401) throw new SearchNotConfiguredError('DeepSeek Key 无效，请检查后重新填写')
    if (kind === 'fetch' && r.status === 404) throw new Error('这个网页没有可读取的内容（不存在、拒绝访问或类型不支持），换一个网址试试')
    if (r.status === 429) throw new Error(`${label}太频繁，请稍后再试`)
    if (!r.ok) throw new Error(`${label}服务错误 ${r.status}: ${text.slice(0, 200)}`)
    try {
      return { route, data: JSON.parse(text) }
    } catch {
      throw new Error(`${label}返回的不是 JSON`)
    }
  }
  const path = `/v1/tools/${kind}`
  if (ctx.cloudFetch) {
    const r = await ctx.cloudFetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const text = await r.text()
    let j: any
    try { j = text ? JSON.parse(text) : {} } catch { j = undefined }
    if (r.status === 503) throw new SearchNotConfiguredError(j?.error ?? '云端未开通联网搜索')
    if (!r.ok) throw new Error(j?.error ? String(j.error) : `云端错误 ${r.status}: ${text.slice(0, 200)}`)
    if (j === undefined) throw new Error('云端返回的不是 JSON')
    return { route, data: j }
  }
  return { route, data: await ctx.cloud(path, body) }
}

export async function webSearch(i: SearchInput, ctx: PluginContext, deps: { fetch?: Fetch } = {}): Promise<SearchResult> {
  const query = checkQuery(i?.query)
  const count = clampInt(i?.count, 1, MAX_COUNT, 5)
  const question = typeof i?.question === 'string' && i.question.trim() ? [...i.question.trim()].slice(0, MAX_QUERY).join('') : undefined
  const { route, data } = await call(ctx, 'search', { query, count, need_content: false, ...(question ? { ori_question: question } : {}) }, deps)
  return { query, results: normalizeHits(data, count), route }
}

export async function webFetch(i: FetchInput, ctx: PluginContext, deps: { fetch?: Fetch } = {}): Promise<FetchResult> {
  const url = checkUrl(i?.url)
  const max = clampInt(i?.maxChars, 200, MAX_FETCH_CHARS, DEFAULT_FETCH_CHARS)
  const { route, data } = await call(ctx, 'fetch', { url }, deps)
  const content = typeof data?.content === 'string' ? data.content : ''
  const chars = [...content].length
  return { url, title: cut(data?.title, 120), content: chars > max ? [...content].slice(0, max).join('') : content, chars, truncated: chars > max, route }
}

const quoteNote = (route: ToolRoute) => (route === 'own' ? '自用 API · 不扣积分' : '云端 · 暂不计费')

export default definePlugin({
  id: 'web',
  name: '联网搜索',
  version: '0.1.0',
  tools: [
    defineTool<SearchInput, SearchResult>({
      name: 'web.search',
      description: '联网搜索（DeepSeek Search）：按关键词返回网页标题、链接、摘要和日期。支持 site:、"短语"、after:2026-01-01 等写法。一次一个关键词，引用结果时写出链接',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: `搜索词，最多 ${MAX_QUERY} 字` },
          count: { type: 'number', description: `返回条数 1-${MAX_COUNT}，默认 5` },
          question: { type: 'string', description: '老板的原始问题（可选，帮助排序）' },
        },
        required: ['query'],
      },
      estimate: (_i, route) => quoteCalls('web.search', route, 1, quoteNote(route)),
      run: (i, ctx) => webSearch(i, ctx),
    }),
    defineTool<FetchInput, FetchResult>({
      name: 'web.fetch',
      description: '读取网页正文（DeepSeek Fetch）：把一个 http(s) 网址转成 Markdown 正文，过长会截断',
      parameters: {
        type: 'object',
        properties: {
          url: { type: 'string', description: '网址（http / https）' },
          maxChars: { type: 'number', description: `正文最多返回多少字，默认 ${DEFAULT_FETCH_CHARS}` },
        },
        required: ['url'],
      },
      estimate: (_i, route) => quoteCalls('web.fetch', route, 1, quoteNote(route)),
      run: (i, ctx) => webFetch(i, ctx),
    }),
  ],
})
