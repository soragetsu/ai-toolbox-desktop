import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import type { PluginContext } from '@toolbox/plugin-sdk'
import { DEFAULT_GRSAI_IMAGE_MODEL, ratioOf, type GrsaiImageSize } from './grsai-models'
import { GRSAI_SETTINGS_HINT, GrsaiError, grsaiDirectOf, grsaiImageBody, localTaskId, mapState, type GrsaiDirectClient } from './grsai-direct'
import { clearReceipt, readReceipt, resumable, submitWithReceipt, writeReceipt } from './receipt'

/**
 * grsai 通道（AI 生图 / 生视频默认）：默认经 server 中转（鉴权 + 扣积分，Key 只在 server）；
 * 设置里选了「使用自己的 grsai Key」时改为主进程直连 grsai（见 grsai-direct.ts，不扣积分，离线体验模式可用）。
 *   生图：POST /v1/grsai/image/submit → 轮询 /v1/grsai/image/status → 下载 urls
 *   生视频：POST /v1/video/submit → 轮询 /v1/video/status → 下载 videoUrl（见 video.ts generateViaCloud）
 * grsai 的结果链接是临时地址，完成后立即下载到 dataDir/assets/<任务ID>/ 并写 meta.json。
 */

const MIME: Record<string, string> = { '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' }
export const mimeOf = (p: string) => MIME[extname(p).toLowerCase()] ?? 'image/jpeg'

/** 本地图片 → data URL（http 链接原样返回） */
export async function toDataUrl(p: string) {
  if (/^(https?:|data:)/i.test(p)) return p
  return `data:${mimeOf(p)};base64,${(await readFile(p)).toString('base64')}`
}

const EXT_BY_TYPE: Record<string, string> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif', 'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov' }

/** 下载结果到 dir，文件名 <prefix>_<序号><扩展名>；扩展名优先取 URL，其次 content-type */
export async function downloadResults(urls: string[], dir: string, prefix: string, fallbackExt: string) {
  await mkdir(dir, { recursive: true })
  const files: string[] = []
  for (const [i, url] of urls.entries()) {
    const r = await fetch(url, { signal: AbortSignal.timeout(10 * 60_000) })
    if (!r.ok) throw new Error(`下载结果失败：${r.status} ${url}`)
    let ext = extname(new URL(url).pathname).toLowerCase()
    if (!/^\.(png|jpe?g|webp|gif|mp4|webm|mov)$/.test(ext)) ext = EXT_BY_TYPE[(r.headers.get('content-type') ?? '').split(';')[0].trim()] ?? fallbackExt
    const file = join(dir, urls.length > 1 ? `${prefix}_${i + 1}${ext}` : `${prefix}${ext}`)
    await writeFile(file, Buffer.from(await r.arrayBuffer()))
    files.push(file)
  }
  return files
}

export async function writeMeta(dir: string, meta: Record<string, unknown>) {
  await writeFile(join(dir, 'meta.json'), JSON.stringify({ ...meta, createdAt: Date.now() }, null, 2))
}

/** 轮询 server 中转的任务状态；网络抖动时容忍连续若干次失败 */
export function pollCloud<T extends { status: string; progress?: number; error?: string }>(
  ctx: PluginContext, path: string, taskId: string, onTick: (s: T, elapsed: number) => void, opts: { pollMs: number; timeoutMs: number },
): Promise<T> {
  return pollStatus(async () => (await ctx.cloud(path, { taskId })) as T, onTick, opts)
}

/** 轮询到 succeeded / failed；Key 无效、余额不足等不可重试的错误立即抛出 */
export async function pollStatus<T extends { status: string; progress?: number; error?: string }>(
  get: () => Promise<T>, onTick: (s: T, elapsed: number) => void, opts: { pollMs: number; timeoutMs: number },
): Promise<T> {
  const t0 = Date.now()
  let errors = 0
  for (;;) {
    if (Date.now() - t0 > opts.timeoutMs) throw new Error('云端生成超时')
    let s: T
    try {
      s = await get()
      errors = 0
    } catch (e) {
      if (++errors >= 5 || (e as any)?.fatal || /\b40[0-4]\b/.test(String((e as any)?.message))) throw e
      await new Promise((r) => setTimeout(r, opts.pollMs))
      continue
    }
    if (s.status === 'succeeded' || s.status === 'failed') return s
    onTick(s, Date.now() - t0)
    await new Promise((r) => setTimeout(r, opts.pollMs))
  }
}

export interface GrsaiImageInput {
  prompt: string
  negative?: string
  model?: string
  /** 比例，如 1:1 / 3:4；不传时按 width / height 推算 */
  ratio?: string
  width?: number
  height?: number
  size?: GrsaiImageSize
  /** 参考图本地路径（图生图） */
  images?: string[]
  count?: number
  seed?: number
}

export interface GrsaiImageStatus { status: 'queued' | 'running' | 'succeeded' | 'failed'; progress?: number; urls: string[]; error?: string; done: number; total: number }

/** 官方云端（server 中转）在离线体验模式下不可用：错误里提示可改用自己的 grsai Key */
export async function cloudWithHint<T>(p: Promise<T>): Promise<T> {
  try {
    return await p
  } catch (e: any) {
    if (/离线体验模式/.test(String(e?.message))) throw new Error(`${e.message}；也可以在${GRSAI_SETTINGS_HINT}改用自己的 grsai Key（直连、不扣积分、离线可用）`)
    throw e
  }
}

/**
 * grsai 生图：提交 → 轮询 → 下载到 dataDir/assets/<任务ID>/ + meta.json，返回本地图片路径。
 * opts.receipt：付费回执路径，提交成功立刻写任务 id，重跑按回执续取、不重复提交（见 receipt.ts）。
 */
export async function generateImagesViaGrsai(input: GrsaiImageInput, ctx: PluginContext, onProgress: (p: number, note?: string) => void, pollMs = 2000, opts: { receipt?: string } = {}) {
  const model = input.model || DEFAULT_GRSAI_IMAGE_MODEL
  const ratio = input.ratio || ratioOf(input.width, input.height)
  const count = Math.max(1, Math.min(8, Math.round(input.count ?? 1)))
  const direct = grsaiDirectOf(ctx)
  const channel = direct ? 'own-key' as const : 'cloud' as const
  const receiptPath = opts.receipt
  const prior = receiptPath ? resumable(receiptPath, await readReceipt(receiptPath), 'image') : undefined
  if (prior?.state === 'collected' && prior.files?.length && prior.files.every((f) => existsSync(f))) {
    onProgress(1, '按回执取回已下载的图片')
    return { images: prior.files, taskId: prior.taskId!, model: prior.model ?? model }
  }
  onProgress(0, prior ? '按回执续取上次已提交的任务（不重新提交）' : '提交任务')
  let taskId: string
  let get: () => Promise<GrsaiImageStatus>
  if (prior) {
    if (prior.channel !== channel) throw new Error(`回执 ${receiptPath} 是用${prior.channel === 'own-key' ? '自己的 grsai Key' : '官方云端'}提交的，现在设置是${direct ? '自己的 grsai Key' : '官方云端'}：请切回原来的通道续取，避免重复扣费`)
    taskId = prior.taskId!
    get = direct
      ? directImageStatus(direct, (prior.remoteIds ?? []).map((id) => ({ id, done: false, urls: [] })))
      : async () => (await ctx.cloud('/v1/grsai/image/status', { taskId })) as GrsaiImageStatus
  } else {
    const images = await Promise.all((input.images ?? []).filter(Boolean).map(toDataUrl))
    const req = { prompt: input.prompt, negative: input.negative, model, ratio, size: input.size, images: images.length ? images : undefined, count }
    if (direct) {
      const { value: sub } = await submitWithReceipt(receiptPath, { media: 'image', channel }, () => submitImagesDirect(direct, req, count), (sub) => ({ taskId: sub.taskId, remoteIds: sub.ids, model }))
      taskId = sub.taskId
      get = sub.status
    } else {
      const { value: sub } = await submitWithReceipt(receiptPath, { media: 'image', channel }, async () => (await cloudWithHint(ctx.cloud('/v1/grsai/image/submit', req))) as { taskId: string; count: number },
        (sub) => ({ taskId: sub?.taskId, model }))
      if (!sub?.taskId) throw new Error('云端未返回任务 ID')
      taskId = sub.taskId
      get = async () => (await ctx.cloud('/v1/grsai/image/status', { taskId })) as GrsaiImageStatus
    }
  }
  const s = await pollStatus<GrsaiImageStatus>(get, (st, ms) => {
    // grsai 有进度时用它，否则按时间估算（单张约 10~40 秒）
    const est = 0.9 * (1 - Math.exp(-ms / 25_000))
    onProgress(Math.min(0.95, 0.03 + 0.92 * Math.max(st.progress ?? 0, est)), st.total > 1 ? `生成中 ${st.done}/${st.total}` : '生成中')
  }, { pollMs, timeoutMs: 15 * 60_000 }).catch((e) => {
    throw receiptPath ? new Error(`${String(e?.message ?? e)}；任务已提交，回执在 ${receiptPath}，重跑会按回执续取、不会重新提交`) : e
  })
  if (s.status === 'failed') {
    if (receiptPath) await clearReceipt(receiptPath)
    throw new Error(`grsai 生图失败：${s.error ?? '未知原因'}`)
  }
  onProgress(0.97, '下载结果')
  const dir = join(ctx.dataDir, 'assets', taskId)
  const files = await downloadResults(s.urls, dir, 'image', '.png')
  await writeMeta(dir, {
    prompt: input.prompt, negative: input.negative, width: input.width, height: input.height, ratio, size: input.size, count: files.length,
    seed: input.seed, model, mode: 'grsai', provider: 'grsai', taskId, refImages: input.images?.length ? input.images : undefined,
    ...(direct ? { channel: 'own-key' } : {}),
    ...(s.error ? { partialError: s.error } : {}),
    ...(prior ? { resumed: true } : {}),
  })
  if (receiptPath) {
    const r = (await readReceipt(receiptPath)) ?? prior
    if (r) await writeReceipt(receiptPath, { ...r, state: 'collected', files })
  }
  onProgress(1, '完成')
  return { images: files, taskId, model }
}

type DirectSub = { id: string; done: boolean; ok?: boolean; urls: string[]; progress?: number; error?: string }

/** 直连：每张图一个 grsai 任务（与 server 中转一致），聚合成一个本地任务；部分提交失败时继续，全部失败才报错 */
async function submitImagesDirect(client: GrsaiDirectClient, req: Parameters<typeof grsaiImageBody>[0], count: number) {
  const body = grsaiImageBody(req)
  const settled = await Promise.allSettled(Array.from({ length: count }, () => client.submit(body)))
  const subs: DirectSub[] = []
  let lastErr: unknown
  for (const r of settled) {
    if (r.status === 'rejected') { lastErr = r.reason; continue }
    const m = mapState(r.value)
    if (!r.value.id || m.status === 'failed') { lastErr = new GrsaiError(`grsai 拒绝生成：${m.error ?? '未返回任务 ID'}`); continue }
    subs.push({ id: r.value.id, done: m.status === 'succeeded', ok: m.status === 'succeeded' || undefined, urls: m.urls, progress: m.progress })
  }
  if (!subs.length) throw lastErr instanceof Error ? lastErr : new Error('grsai 提交失败')
  const submitErr = subs.length < count && lastErr ? String((lastErr as any)?.message ?? lastErr) : undefined
  return { taskId: localTaskId('gi'), ids: subs.map((x) => x.id), status: directImageStatus(client, subs, submitErr) }
}

function directImageStatus(client: GrsaiDirectClient, subs: DirectSub[], submitErr?: string) {
  return async (): Promise<GrsaiImageStatus> => {
    await Promise.all(subs.filter((x) => !x.done).map(async (x) => {
      const m = mapState(await client.result(x.id))
      x.progress = m.progress
      if (m.status === 'running') return
      Object.assign(x, { done: true, ok: m.status === 'succeeded', urls: m.urls, error: m.error })
    }))
    const total = subs.length
    const done = subs.filter((x) => x.done).length
    if (done < total) return { status: 'running', progress: subs.reduce((a, x) => a + (x.done ? 1 : x.progress ?? 0), 0) / total, urls: [], done, total }
    const urls = subs.flatMap((x) => (x.ok ? x.urls : []))
    const error = subs.find((x) => x.error)?.error ?? submitErr
    return urls.length ? { status: 'succeeded', progress: 1, urls, error, done: total, total } : { status: 'failed', error: error ?? '生成失败', urls: [], done: total, total }
  }
}
