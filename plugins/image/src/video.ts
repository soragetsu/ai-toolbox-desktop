import { spawn } from 'node:child_process'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { defineTool, type PluginContext } from '@toolbox/plugin-sdk'
import type { ComfyClient } from './comfy'
import { buildWanWorkflow, checkWorkflowLinks, resolveVideoParams, VIDEO_MODELS, type VideoModelId, type VideoRatio } from './video-workflows'

export type VideoProvider = 'auto' | 'comfy' | 'cloud'

export interface VideoGenerateInput {
  prompt: string
  negative?: string
  /** 首帧图片本地路径（有则为图生视频） */
  image?: string
  seconds?: number
  ratio?: VideoRatio
  model?: VideoModelId
  provider?: VideoProvider
  /** 云端通道的厂商/模型（由 server 配置决定可选值） */
  cloudModel?: string
  seed?: number
  steps?: number
  taskId?: string
}

export interface VideoGenerateOutput {
  videos: string[]
  provider: 'comfy' | 'cloud'
  model: string
  width?: number
  height?: number
  frames?: number
}

// ---------------- 云端商用 API 兜底通道（经 server 中转，鉴权 + 扣积分，厂商在 server 配置） ----------------

/** 提交给 server 的请求，server 再转给具体厂商（可灵 / 即梦 / 海螺 / Runway…） */
export interface CloudVideoSubmit {
  prompt: string
  negative?: string
  /** 首帧图片 data URL */
  image?: string
  seconds: number
  ratio: VideoRatio
  model?: string
}
export interface CloudVideoStatus {
  status: 'queued' | 'running' | 'succeeded' | 'failed'
  progress?: number
  /** 成功后的视频下载地址（厂商临时 URL 或 server 转存地址） */
  videoUrl?: string
  error?: string
}

export async function generateViaCloud(i: VideoGenerateInput, ctx: PluginContext, onProgress: (p: number, note?: string) => void, pollMs = 3000) {
  const body: CloudVideoSubmit = { prompt: i.prompt, negative: i.negative, seconds: i.seconds ?? 5, ratio: i.ratio ?? '16:9', model: i.cloudModel }
  if (i.image) body.image = `data:${mimeOf(i.image)};base64,${(await readFile(i.image)).toString('base64')}`
  const { taskId } = (await ctx.cloud('/v1/video/submit', body)) as { taskId: string }
  if (!taskId) throw new Error('云端未返回任务 ID')
  const t0 = Date.now()
  for (;;) {
    if (Date.now() - t0 > 30 * 60_000) throw new Error('云端生成超时')
    const s = (await ctx.cloud('/v1/video/status', { taskId })) as CloudVideoStatus
    if (s.status === 'failed') throw new Error(`云端生成失败：${s.error ?? '未知原因'}`)
    if (s.status === 'succeeded') {
      if (!s.videoUrl) throw new Error('云端未返回视频地址')
      onProgress(0.97, '下载视频…')
      const r = await fetch(s.videoUrl)
      if (!r.ok) throw new Error(`下载视频失败：${r.status}`)
      const dir = join(ctx.dataDir, 'assets', `cloud-${taskId}`)
      await mkdir(dir, { recursive: true })
      const file = join(dir, `video${extname(new URL(s.videoUrl).pathname) || '.mp4'}`)
      await writeFile(file, Buffer.from(await r.arrayBuffer()))
      return file
    }
    onProgress(s.progress ?? 0.9 * (1 - Math.exp(-(Date.now() - t0) / 120_000)), s.status === 'queued' ? '云端排队中…' : '云端生成中…')
    await new Promise((r) => setTimeout(r, pollMs))
  }
}

const mimeOf = (p: string) => ({ '.png': 'image/png', '.webp': 'image/webp' } as Record<string, string>)[extname(p).toLowerCase()] ?? 'image/jpeg'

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

export const videoModelsTool = defineTool<Record<string, never>, { models: (typeof VIDEO_MODELS)[VideoModelId][] }>({
  name: 'video.models',
  description: '列出可用的视频模型预设（支持文生/图生、建议显存、各比例分辨率、帧率）',
  parameters: { type: 'object', properties: {} },
  async run() {
    return { models: Object.values(VIDEO_MODELS) }
  },
})

/** getClient 每次按当前设置创建 ComfyUI 客户端（本地直连 / 云端经 server 中转） */
export function videoTool(getClient: (ctx: PluginContext) => ComfyClient) {
  return defineTool<VideoGenerateInput, VideoGenerateOutput>({
    name: 'video.generate',
    description:
      '文生视频或图生视频：本地/自建 ComfyUI 跑 Wan2.1/2.2 工作流，不可用时走云端商用 API 兜底。可选时长（秒）、比例（16:9/9:16/1:1）、首帧图片，返回本地 mp4 路径',
    parameters: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: '画面与运镜描述' },
        negative: { type: 'string' },
        image: { type: 'string', description: '可选，首帧图片本地路径（图生视频）' },
        seconds: { type: 'number', default: 5, description: '时长（秒），Wan 最长约 10 秒' },
        ratio: { type: 'string', enum: ['16:9', '9:16', '1:1'], default: '16:9' },
        model: { type: 'string', enum: Object.keys(VIDEO_MODELS), default: 'wan2.2-5b' },
        provider: { type: 'string', enum: ['auto', 'comfy', 'cloud'], default: 'auto', description: 'auto：ComfyUI 不可用时自动走云端' },
      },
      required: ['prompt'],
    },
    async run(input, ctx) {
      const taskId = input.taskId ?? 'video'
      const report = (p: number, note?: string) => ctx.progress(taskId, p, note)
      const client = getClient(ctx)
      let provider = input.provider ?? 'auto'
      if (provider === 'auto') {
        report(0, '检测 ComfyUI…')
        provider = (await client.health().catch(() => false)) ? 'comfy' : 'cloud'
      }
      if (provider === 'cloud') {
        report(0.01, '提交到云端…')
        const file = await generateViaCloud(input, ctx, report)
        report(1, '完成')
        return { videos: [file], provider: 'cloud', model: input.cloudModel ?? 'cloud-default' }
      }

      const overrides = (ctx.settings.videoModels ?? {})[input.model ?? 'wan2.2-5b']
      const params = resolveVideoParams({ ...input, image: input.image ? 'x' : undefined, files: overrides })
      let image: string | undefined
      if (input.image) {
        report(0.01, '上传首帧图片…')
        image = await client.uploadImage(input.image)
      }
      const wf = checkWorkflowLinks(buildWanWorkflow({ ...input, image, seed: params.seed, files: overrides }))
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
