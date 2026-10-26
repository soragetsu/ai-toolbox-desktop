import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { defineTool, quoteCalls, type PluginContext } from '@toolbox/plugin-sdk'
import type { ComfyClient } from './comfy'
import { cloudWithHint, downloadResults, pollStatus, toDataUrl, writeMeta } from './grsai'
import { GrsaiError, grsaiDirectOf, grsaiVideoBody, localTaskId, mapState } from './grsai-direct'
import { clearReceipt, readReceipt, resumable, submitWithReceipt, writeReceipt } from './receipt'
import { DEFAULT_GRSAI_VIDEO_MODEL, GRSAI_VIDEO_MODELS, isGrsaiVideoModel, type GrsaiVideoMode } from './grsai-models'
import { buildWanWorkflow, checkWorkflowLinks, resolveVideoParams, VIDEO_MODELS, type VideoModelId, type VideoModelPreset, type VideoRatio } from './video-workflows'

/** grsai：云端商用 API（默认，经 server 中转）；comfy：本地 / 云端 ComfyUI（高级）；auto：ComfyUI 可用时用它，否则 grsai；cloud：grsai 的旧名 */
export type VideoProvider = 'grsai' | 'auto' | 'comfy' | 'cloud'

export interface VideoGenerateInput {
  prompt: string
  negative?: string
  /** 首帧图片本地路径（有则为图生视频） */
  image?: string
  /** 多图参考：参考图本地路径（仅 grsai） */
  images?: string[]
  /** t2v / first / reference；不传则有图即首帧（兼容旧调用） */
  mode?: GrsaiVideoMode
  seconds?: number
  ratio?: VideoRatio
  /** grsai 通道为 grsai 模型（如 agnes-video-2.5），ComfyUI 通道为 Wan 预设 ID */
  model?: string
  provider?: VideoProvider
  /** 云端通道的模型（旧字段，等同于 grsai 通道的 model） */
  cloudModel?: string
  /** grsai 分辨率（如 720p / 1080p），不传用模型默认 */
  resolution?: string
  seed?: number
  steps?: number
  taskId?: string
}

export interface VideoGenerateOutput {
  videos: string[]
  provider: 'comfy' | 'grsai'
  model: string
  width?: number
  height?: number
  frames?: number
  seconds?: number
  resolution?: string
}

// ---------------- grsai 云端商用 API 通道（默认；经 server 中转，鉴权 + 扣积分，Key 在 server） ----------------

/** 提交给 server 的请求（/v1/video/submit），server 再按 grsai 文档映射字段 */
export interface CloudVideoSubmit {
  prompt: string
  negative?: string
  /** 首帧图片 data URL */
  image?: string
  /** 其余参考图 data URL */
  images?: string[]
  mode?: GrsaiVideoMode
  seconds: number
  ratio: VideoRatio
  model?: string
  resolution?: string
  seed?: number
}
export interface CloudVideoStatus {
  status: 'queued' | 'running' | 'succeeded' | 'failed'
  /** 0~1 */
  progress?: number
  /** 成功后的视频下载地址（grsai 临时 URL，约 2 小时有效） */
  videoUrl?: string
  error?: string
}

export interface CloudCallOptions {
  /**
   * 付费回执路径（如 clone 的 assets/cache/<hash>.pending.json）：提交成功立刻写远端任务 id，重跑时按回执续取、不重复提交；
   * 提交结果不明时不自动重提（见 receipt.ts）。不给就是原来的一次性提交。
   */
  receipt?: string
}

/**
 * 云端生视频：submit → status 轮询 → 下载到 dataDir/assets/<任务ID>/video.mp4 + meta.json。
 * 默认经 server 中转（/v1/video/*）；设置里选了自己的 grsai Key 时直连 grsai（不扣积分）。
 */
export async function generateViaCloud(i: VideoGenerateInput, ctx: PluginContext, onProgress: (p: number, note?: string) => void, pollMs = 3000, opts: CloudCallOptions = {}) {
  const model = i.cloudModel ?? (isGrsaiVideoModel(i.model) ? i.model : DEFAULT_GRSAI_VIDEO_MODEL)
  const body: CloudVideoSubmit = { prompt: i.prompt, negative: i.negative, seconds: i.seconds ?? 5, ratio: i.ratio ?? '16:9', model, resolution: i.resolution, seed: i.seed, ...(i.mode ? { mode: i.mode } : {}) }
  const direct = grsaiDirectOf(ctx)
  const channel = direct ? 'own-key' as const : 'cloud' as const
  const receiptPath = opts.receipt
  const prior = receiptPath ? resumable(receiptPath, await readReceipt(receiptPath), 'video') : undefined
  if (prior?.state === 'collected' && prior.files?.[0] && existsSync(prior.files[0])) {
    onProgress(1, '按回执取回已下载的视频')
    return { file: prior.files[0], meta: { model: prior.model ?? model, seconds: prior.seconds ?? body.seconds, resolution: prior.resolution ?? i.resolution, taskId: prior.taskId!, provider: 'grsai', resumed: true } as Record<string, any> }
  }
  let sub: { taskId: string; model?: string; seconds?: number; resolution?: string }
  let get: () => Promise<CloudVideoStatus>
  const directGet = (client: NonNullable<typeof direct>, id: string) => async (): Promise<CloudVideoStatus> => {
    const r = mapState(await client.result(id))
    return { status: r.status, progress: r.progress, videoUrl: r.urls[0], error: r.error }
  }
  if (prior) {
    // 有回执：续轮询，不再提交（不重复扣费）
    if (prior.channel !== channel) throw new Error(`回执 ${receiptPath} 是用${prior.channel === 'own-key' ? '自己的 grsai Key' : '官方云端'}提交的，现在设置是${direct ? '自己的 grsai Key' : '官方云端'}：请切回原来的通道续取，避免重复扣费`)
    sub = { taskId: prior.taskId!, model: prior.model, seconds: prior.seconds, resolution: prior.resolution }
    get = direct ? directGet(direct, prior.remoteIds?.[0] ?? '') : async () => (await ctx.cloud('/v1/video/status', { taskId: sub.taskId })) as CloudVideoStatus
    onProgress(0.02, '按回执续取上次已提交的任务（不重新提交）…')
  } else {
    if (i.mode !== 't2v') {
      const max = GRSAI_VIDEO_MODELS.find((m) => m.id === model)?.maxImages ?? 9
      if (i.image) body.image = await toDataUrl(i.image)
      if (i.mode !== 'first' && i.images?.length) body.images = await Promise.all(i.images.slice(0, max - (i.image ? 1 : 0)).map(toDataUrl))
    }
    if (direct) {
      const v = grsaiVideoBody(body)
      const { value: t } = await submitWithReceipt(receiptPath, { media: 'video', channel }, async () => {
        const t = await direct.submit(v.body)
        const m = mapState(t)
        if (m.status === 'failed') throw new GrsaiError(`grsai 拒绝生成：${m.error}`)
        if (!t.id) throw new Error('grsai 未返回任务 ID')
        return { t, local: localTaskId('grsai') }
      }, ({ t, local }) => ({ taskId: local, remoteIds: [t.id], model: v.model, seconds: v.seconds, resolution: v.resolution }))
      sub = { taskId: t.local, model: v.model, seconds: v.seconds, resolution: v.resolution }
      get = directGet(direct, t.t.id)
    } else {
      const { value } = await submitWithReceipt(receiptPath, { media: 'video', channel }, async () => (await cloudWithHint(ctx.cloud('/v1/video/submit', body))) as typeof sub,
        (s) => ({ taskId: s?.taskId, model: s?.model ?? model, seconds: s?.seconds, resolution: s?.resolution }))
      sub = value
      get = async () => (await ctx.cloud('/v1/video/status', { taskId: sub.taskId })) as CloudVideoStatus
    }
  }
  const taskId = sub?.taskId
  if (!taskId) throw new Error('云端未返回任务 ID')
  const s = await pollStatus<CloudVideoStatus>(get, (st, ms) => {
    onProgress(Math.min(0.95, Math.max(st.progress ?? 0, 0.9 * (1 - Math.exp(-ms / 180_000)))), st.status === 'queued' ? '云端排队中…' : direct ? 'grsai 生成中…' : '云端生成中…')
  }, { pollMs, timeoutMs: 40 * 60_000 }).catch((e) => {
    throw receiptPath ? new Error(`${String(e?.message ?? e)}；任务已提交，回执在 ${receiptPath}，重跑会按回执续取、不会重新提交`) : e
  })
  if (s.status === 'failed') {
    // 远端明确失败：这张回执已结清（再生成是一次新的付费提交，交给老板决定）
    if (receiptPath) await clearReceipt(receiptPath)
    throw new Error(`${direct ? 'grsai 生成失败' : '云端生成失败'}：${s.error ?? '未知原因'}`)
  }
  if (!s.videoUrl) throw new Error('云端未返回视频地址')
  onProgress(0.97, '下载视频…')
  const dir = join(ctx.dataDir, 'assets', taskId)
  const [file] = await downloadResults([s.videoUrl], dir, 'video', '.mp4')
  const meta = {
    kind: 'video', prompt: i.prompt, negative: i.negative, mode: (prior ? i.mode !== 't2v' && (i.image || i.images?.length) : body.image || body.images) ? 'i2v' : 't2v', refMode: i.mode, image: (prior ? i.mode !== 't2v' && i.image : body.image) ? i.image : undefined,
    images: body.images ? i.images?.slice(0, body.images.length) : undefined, ratio: body.ratio,
    seconds: sub.seconds ?? body.seconds, resolution: sub.resolution ?? i.resolution, model: sub.model ?? model, seed: i.seed, provider: 'grsai', taskId,
    ...(direct ? { channel: 'own-key' } : {}),
    ...(prior ? { resumed: true } : {}),
  }
  await writeMeta(dir, meta)
  if (receiptPath) {
    const r = (await readReceipt(receiptPath)) ?? prior
    if (r) await writeReceipt(receiptPath, { ...r, state: 'collected', files: [file] })
  }
  return { file, meta }
}

/** ComfyUI 输出 webm → mp4（H.264），便于直接进剪辑和上传平台；失败则保留原文件 */
async function toMp4(file: string, ffmpegPath = 'ffmpeg') {
  if (!/\.(webm|mkv|mov)$/i.test(file)) return file
  const out = file.replace(/\.[^.]+$/, '.mp4')
  const ok = await new Promise<boolean>((resolve) => {
    const p = spawn(ffmpegPath, ['-y', '-hide_banner', '-loglevel', 'error', '-i', file, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-preset', 'veryfast', '-movflags', '+faststart', '-an', out], { windowsHide: true })
    p.on('error', () => resolve(false))
    p.on('close', (c) => resolve(c === 0))
  })
  if (!ok) return file
  await rm(file, { force: true })
  return out
}

export const videoModelsTool = defineTool<Record<string, never>, { models: VideoModelPreset[]; grsai: typeof GRSAI_VIDEO_MODELS }>({
  name: 'video.models',
  description: '列出可用的视频模型：grsai（默认通道，云端商用 API）与 ComfyUI Wan 预设（高级，本地显卡）',
  parameters: { type: 'object', properties: {} },
  async run() {
    return { models: Object.values(VIDEO_MODELS), grsai: GRSAI_VIDEO_MODELS }
  },
})

/** getClient 每次按当前设置创建 ComfyUI 客户端（本地直连 / 云端经 server 中转），仅 ComfyUI 通道使用 */
export function videoTool(getClient: (ctx: PluginContext) => ComfyClient) {
  return defineTool<VideoGenerateInput, VideoGenerateOutput>({
    name: 'video.generate',
    requiresApproval: true,
    estimate: (_i, route) => quoteCalls('video.generate', route, 1, '按条'),
    description:
      '文生视频或图生视频：默认走 grsai 云端商用 API（agnes-video-2.5 / minimax-h3，按条扣积分）；高级选项可用本地 ComfyUI 跑 Wan2.1/2.2。可选时长（秒）、比例（16:9/9:16/1:1）、首帧图片，返回本地 mp4 路径',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: '画面与运镜描述' },
        negative: { type: 'string' },
        image: { type: 'string', description: '可选，首帧图片本地路径（图生视频）' },
        images: { type: 'array', items: { type: 'string' }, description: '可选，多图参考的图片本地路径（仅 grsai，agnes-video-2.5 最多 5 张、minimax-h3 最多 9 张，含 image）' },
        mode: { type: 'string', enum: ['t2v', 'first', 'reference'], description: 't2v 文生；first 首帧；reference 多图参考（仅 grsai）。不传则有 image 即首帧' },
        seconds: { type: 'number', default: 5, description: '时长（秒）：agnes-video-2.5 为 4~12，minimax-h3 为 1~15' },
        ratio: { type: 'string', enum: ['16:9', '9:16', '1:1'], default: '16:9' },
        model: { type: 'string', enum: [...GRSAI_VIDEO_MODELS.map((m) => m.id), ...Object.keys(VIDEO_MODELS)], default: DEFAULT_GRSAI_VIDEO_MODEL, description: 'grsai 模型或 ComfyUI Wan 预设（后者需 provider=comfy）' },
        resolution: { type: 'string', description: 'grsai 分辨率，如 720p / 1080p，不传用模型默认' },
        provider: { type: 'string', enum: ['grsai', 'auto', 'comfy'], default: 'grsai', description: 'grsai：云端商用 API（默认）；comfy：本地 ComfyUI；auto：ComfyUI 可用时用它，否则 grsai' },
      },
      required: ['prompt'],
    },
    async run(input, ctx) {
      const taskId = input.taskId ?? 'video'
      const report = (p: number, note?: string) => ctx.progress(taskId, p, note)
      let provider = input.provider ?? 'grsai'
      if (provider === 'auto') {
        report(0, '检测 ComfyUI…')
        provider = (await getClient(ctx).health().catch(() => false)) ? 'comfy' : 'grsai'
      }
      if (provider === 'grsai' || provider === 'cloud') {
        report(0.01, '提交到 grsai…')
        const { file, meta } = await generateViaCloud(input, ctx, report)
        report(1, '完成')
        return { videos: [file], provider: 'grsai', model: meta.model, seconds: meta.seconds, resolution: meta.resolution }
      }

      if (input.mode === 'reference') throw new Error('本地 ComfyUI 只支持文生视频 / 首帧，多图参考请用 grsai 云端模型')
      if (input.mode === 't2v') input = { ...input, image: undefined }
      const client = getClient(ctx)
      const model = (input.model && input.model in VIDEO_MODELS ? input.model : 'wan2.2-5b') as VideoModelId
      const overrides = (ctx.settings.videoModels ?? {})[model]
      const params = resolveVideoParams({ ...input, model, image: input.image ? 'x' : undefined, files: overrides })
      let image: string | undefined
      if (input.image) {
        report(0.01, '上传首帧图片…')
        image = await client.uploadImage(input.image)
      }
      const wf = checkWorkflowLinks(buildWanWorkflow({ ...input, model, image, seed: params.seed, files: overrides }))
      report(0.02, '已提交 ComfyUI，生成中…')
      // 粗估：每帧像素量 × 帧数 × 步数，5B 720p 5 秒约 4-8 分钟（4090）
      const expectedMs = Math.max(60_000, (params.width * params.height * params.frames * params.steps) / 5e6 * 1000 * (params.preset.vram >= 24 ? 2 : 1))
      const files = await client.runAndDownload(wf, ctx.dataDir, (p) => report(0.02 + p * 0.9, '生成中…'), { timeoutMs: 60 * 60_000, expectedMs })
      report(0.95, '转码 mp4…')
      const videos = await Promise.all(files.map((f) => toMp4(f, ctx.settings.ffmpegPath)))
      report(1, '完成')
      return { videos, provider: 'comfy', model: params.preset.id, width: params.width, height: params.height, frames: params.frames }
    },
  })
}
