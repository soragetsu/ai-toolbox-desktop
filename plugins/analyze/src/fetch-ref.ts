import { createWriteStream } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

/**
 * analyze.fetchRef（C1-C2-BRIEF §1.4）：在**用户自己的抖音窗口登录态**下把一条参考视频取到本机，只做本机拆片。
 * 主进程（main/douyin-browser.ts）实现 DouyinRefHost：打开 / 复用抖音窗口导航到视频页，从页面自己请求到的
 * aweme/detail 响应里拿作品详情（douyin-capture 只读网络响应，不发额外请求）；下载用同一个 session。
 * 选码率、落盘、大小 / 时长上限与失败分类都在这里（纯逻辑，测试用假 host + 本地 http 文件）。
 */

export interface DouyinRefPage {
  /** 页面最终地址（短链跳转后） */
  finalUrl: string
  awemeId?: string
  /** 页面自身请求到的 aweme_detail 原样；null = 接口明确返回作品不存在 / 不可见；undefined = 没等到 */
  detail?: Record<string, any> | null
  /** 抖音窗口登录态（cookie / 接口判断），未知为 undefined */
  loggedIn?: boolean
}

export interface DouyinRefHost {
  openVideo(url: string): Promise<DouyinRefPage>
  /** 用抖音窗口同一个 session 发 GET（带 Referer），不改其他请求头 */
  fetch(url: string, init?: { signal?: AbortSignal }): Promise<Response>
}

let host: DouyinRefHost | undefined
/** 主进程注册 / 注销（抖音窗口所在的主窗口关闭时传 undefined） */
export function setDouyinRefHost(h: DouyinRefHost | undefined) { host = h }
export const getDouyinRefHost = () => host

export type RefErrorCode = 'bad-url' | 'no-host' | 'not-logged-in' | 'unavailable' | 'not-video' | 'no-play-url' | 'too-large' | 'too-long' | 'download-failed'

export class RefError extends Error {
  constructor(public code: RefErrorCode, message: string) {
    super(message)
    this.name = 'RefError'
  }
}

const MANUAL = '可以在抖音 App / 网页里手动保存视频，再把本机路径交给 analyze.video'
export const MAX_REF_BYTES = 300 * 1024 * 1024

const DOUYIN = /(^|\.)(douyin\.com|iesdouyin\.com)$/i

/** 分享口令 / 链接 / 作品 id → 可在抖音窗口打开的地址（只认抖音域名） */
export function parseDouyinInput(raw: string): { url: string; awemeId?: string } {
  const text = String(raw ?? '').trim()
  if (/^\d{15,21}$/.test(text)) return { url: `https://www.douyin.com/video/${text}`, awemeId: text }
  const m = /https?:\/\/[^\s"'<>，。！？、]+/i.exec(text)
  if (!m) throw new RefError('bad-url', '没找到抖音链接：请粘贴抖音的分享链接（v.douyin.com/…）或视频页地址（www.douyin.com/video/…）')
  let u: URL
  try { u = new URL(m[0]) } catch { throw new RefError('bad-url', `链接格式不对：${m[0]}`) }
  if (!DOUYIN.test(u.hostname)) throw new RefError('bad-url', `只支持抖音链接（douyin.com），收到的是 ${u.hostname}`)
  u.protocol = 'https:'
  const id = awemeIdOf(u.toString())
  if (id && !/^v\./i.test(u.hostname)) return { url: `https://www.douyin.com/video/${id}`, awemeId: id }
  return { url: u.toString(), ...(id ? { awemeId: id } : {}) }
}

/** /video/<id>、/note/<id>、/share/video/<id>，或 modal_id 参数 */
export function awemeIdOf(raw: string): string | undefined {
  try {
    const u = new URL(raw)
    return /\/(?:share\/)?(?:video|note|slides)\/(\d{8,})/.exec(u.pathname)?.[1] ?? (u.searchParams.get('modal_id') || u.searchParams.get('aweme_id') || undefined)
  } catch { return undefined }
}

export interface PlayChoice {
  url: string
  /** 同一档的备用地址 */
  fallbacks: string[]
  width: number
  height: number
  bitRate: number
  h265: boolean
}

const urlsOf = (addr: any): string[] => (Array.isArray(addr?.url_list) ? addr.url_list : []).filter((x: unknown): x is string => typeof x === 'string' && /^https?:\/\//.test(x))

/**
 * 选播放地址：只用 play_addr（无水印），不用 download_addr（带水印）；在短边 ≤ 1080 的档里取码率最高的，
 * 同码率优先 H.264。都没有时退回 video.play_addr。
 */
export function pickPlayUrl(detail: Record<string, any>): PlayChoice {
  const v = detail?.video ?? {}
  const list: PlayChoice[] = []
  for (const b of Array.isArray(v.bit_rate) ? v.bit_rate : []) {
    const urls = urlsOf(b?.play_addr)
    if (!urls.length) continue
    const width = Number(b.play_addr?.width ?? b.width ?? v.width) || 0
    const height = Number(b.play_addr?.height ?? b.height ?? v.height) || 0
    list.push({ url: urls[0], fallbacks: urls.slice(1), width, height, bitRate: Number(b.bit_rate) || 0, h265: Number(b.is_h265) === 1 || /h265|bytevc1/i.test(String(b.gear_name ?? '')) })
  }
  const ok = list.filter((c) => !(c.width && c.height) || Math.min(c.width, c.height) <= 1080)
  ok.sort((a, b) => b.bitRate - a.bitRate || Number(a.h265) - Number(b.h265))
  if (ok.length) return ok[0]
  const urls = urlsOf(v.play_addr_h264).length ? urlsOf(v.play_addr_h264) : urlsOf(v.play_addr)
  if (!urls.length) throw new RefError('no-play-url', `页面里拿不到这条视频的播放地址（抖音页面结构可能变了）。${MANUAL}`)
  return { url: urls[0], fallbacks: urls.slice(1), width: Number(v.width) || 0, height: Number(v.height) || 0, bitRate: 0, h265: false }
}

/** 图文 / 图集不是视频 */
export function isImagePost(detail: Record<string, any>) {
  return (Array.isArray(detail?.images) && detail.images.length > 0) || [2, 68, 150].includes(Number(detail?.aweme_type))
}

export function durationOfDetail(detail: Record<string, any>): number {
  const d = Number(detail?.duration ?? detail?.video?.duration)
  return Number.isFinite(d) && d > 0 ? Math.round(d) : 0
}

/** 流式下载到 dest（先写 .part 再改名），超过 maxBytes 中止并删除 */
export async function downloadTo(res: Response, dest: string, maxBytes: number, onBytes?: (n: number, total?: number) => void) {
  if (!res.ok || !res.body) throw new RefError('download-failed', `下载视频失败（HTTP ${res.status}）。${MANUAL}`)
  const total = Number(res.headers.get('content-length')) || undefined
  if (total && total > maxBytes) throw new RefError('too-large', `视频太大（${Math.round(total / 1048576)} MB），最多取 ${Math.round(maxBytes / 1048576)} MB。${MANUAL}`)
  const part = `${dest}.part`
  let n = 0
  try {
    const src = Readable.fromWeb(res.body as any)
    src.on('data', (c: Buffer) => {
      n += c.length
      if (n > maxBytes) src.destroy(new RefError('too-large', `视频太大（超过 ${Math.round(maxBytes / 1048576)} MB）。${MANUAL}`))
      else onBytes?.(n, total)
    })
    await pipeline(src, createWriteStream(part))
  } catch (e) {
    await rm(part, { force: true })
    if (e instanceof RefError) throw e
    throw new RefError('download-failed', `下载视频中断：${String((e as Error)?.message ?? e).slice(0, 120)}。${MANUAL}`)
  }
  if (!n) { await rm(part, { force: true }); throw new RefError('download-failed', `下载到的视频是空的。${MANUAL}`) }
  await rename(part, dest)
  return n
}

export interface FetchRefResult {
  /** 本机路径：dataDir/refs/<awemeId>.mp4（同目录 <awemeId>.json 记录来源，analyze.video 据此写 source.origin） */
  path: string
  awemeId: string
  title: string
  author: string
  durationMs: number
  bytes: number
  width: number
  height: number
}

export async function fetchRef(input: { url: string }, o: { dataDir: string; maxBytes?: number; maxDurationMs: number; host?: DouyinRefHost; progress?: (v: number, note: string) => void }): Promise<FetchRefResult> {
  const { url } = parseDouyinInput(input?.url)
  const h = o.host ?? host
  if (!h) throw new RefError('no-host', '抖音窗口不可用（只有桌面版能取片）。请先把参考片保存到本机，再用 analyze.video 拆')
  o.progress?.(0.05, '在你的抖音窗口打开视频页')
  const page = await h.openVideo(url)
  const awemeId = page.awemeId ?? awemeIdOf(page.finalUrl)
  if (page.loggedIn === false) throw new RefError('not-logged-in', '抖音窗口还没登录：请在弹出的抖音窗口里扫码登录后再试')
  if (page.detail === null) throw new RefError('unavailable', '这条视频看不了（私密、已删除或仅作者可见）')
  if (!page.detail || !awemeId) throw new RefError('no-play-url', `没等到视频详情${page.loggedIn === undefined ? '（也可能是没登录）' : ''}，抖音页面结构可能变了。${MANUAL}`)
  const detail = page.detail
  if (isImagePost(detail)) throw new RefError('not-video', '这是图文作品，不是视频')
  const durationMs = durationOfDetail(detail)
  if (durationMs > o.maxDurationMs) throw new RefError('too-long', `视频太长（${Math.round(durationMs / 60000)} 分钟），最多拆 ${Math.round(o.maxDurationMs / 60000)} 分钟`)
  const choice = pickPlayUrl(detail)
  const dir = join(o.dataDir, 'refs')
  await mkdir(dir, { recursive: true })
  const path = join(dir, `${awemeId}.mp4`)
  const max = o.maxBytes ?? MAX_REF_BYTES
  let bytes = 0
  let lastErr: unknown
  for (const u of [choice.url, ...choice.fallbacks].slice(0, 3)) {
    try {
      o.progress?.(0.15, `下载视频（${choice.width && choice.height ? `${choice.width}×${choice.height}` : '默认清晰度'}）`)
      bytes = await downloadTo(await h.fetch(u), path, max, (n, total) => total && o.progress?.(0.15 + 0.8 * (n / total), `下载 ${(n / 1048576).toFixed(1)}/${(total / 1048576).toFixed(1)} MB`))
      lastErr = undefined
      break
    } catch (e) {
      lastErr = e
      if (e instanceof RefError && e.code === 'too-large') throw e
    }
  }
  if (lastErr) throw lastErr instanceof RefError ? lastErr : new RefError('download-failed', `下载视频失败。${MANUAL}`)
  const title = String(detail.desc ?? detail.preview_title ?? '').trim()
  const author = String(detail.author?.nickname ?? '').trim()
  await writeFile(join(dir, `${awemeId}.json`), JSON.stringify({ kind: 'douyin', awemeId, title, author, url: `https://www.douyin.com/video/${awemeId}`, durationMs, fetchedAt: new Date().toISOString(), note: '仅用于本机拆片，不上传、不二次分发' }, null, 2), 'utf8')
  o.progress?.(1, `已保存到本机：${awemeId}.mp4`)
  return { path, awemeId, title, author, durationMs, bytes, width: choice.width, height: choice.height }
}
