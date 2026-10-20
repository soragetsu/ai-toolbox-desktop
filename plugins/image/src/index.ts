import { definePlugin, defineTool, type PluginContext } from '@toolbox/plugin-sdk'
import { ComfyClient } from './comfy'
import { WORKFLOWS, randomSeed, type WorkflowId } from './workflows'
import { listAssets } from './assets'

export { ComfyClient, listAssets }
export type { ComfyStats, ComfyFetch } from './comfy'
export type { AssetItem } from './assets'

export type ImageMode = 'local' | 'cloud'

/**
 * 按当前设置创建 ComfyUI 客户端（每次调用都读 ctx.settings，设置修改后立即生效）。
 * - 本地模式：连接用户电脑上的 ComfyUI（settings.comfyUrl，默认 http://127.0.0.1:8188）
 * - 云端模式：经 server 的 /v1/comfy 中转到我们部署的 ComfyUI 集群（鉴权计费）
 */
export function comfyFor(ctx: PluginContext, override?: { mode?: ImageMode; comfyUrl?: string }) {
  const mode: ImageMode = override?.mode ?? ctx.settings.imageMode ?? 'local'
  if (mode === 'cloud') {
    if (!ctx.cloudFetch) throw new Error('当前宿主不支持云端生图')
    return new ComfyClient(`${ctx.settings.cloudUrl ?? ''}/v1/comfy`, (p, init) => ctx.cloudFetch!(`/v1/comfy${p}`, init))
  }
  return new ComfyClient(override?.comfyUrl ?? ctx.settings.comfyUrl ?? 'http://127.0.0.1:8188')
}

type GenInput = { prompt: string; negative?: string; width?: number; height?: number; count?: number; seed?: number; workflow?: WorkflowId }

export default definePlugin({
  id: 'image',
  name: 'AI 生图 / 生视频',
  version: '0.2.0',
  tools: [
    defineTool<GenInput, { images: string[]; seed: number }>({
      name: 'image.generate',
      description: '根据提示词生成图片，返回本地图片路径列表。提示词建议包含主体、场景、风格、光线、构图。',
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: '画面描述' },
          negative: { type: 'string', description: '负面提示词（不希望出现的内容）' },
          width: { type: 'number', default: 1024 },
          height: { type: 'number', default: 1024 },
          count: { type: 'number', default: 1, description: '张数 1-8' },
          seed: { type: 'number', description: '随机种子，固定后可复现结果' },
          workflow: { type: 'string', enum: ['txt2img'] },
        },
        required: ['prompt'],
      },
      async run(input, ctx) {
        const seed = Number.isFinite(input.seed) ? Number(input.seed) : randomSeed()
        const count = Math.max(1, Math.min(8, Math.round(input.count ?? 1)))
        const params = { ...input, count, seed }
        const wf = WORKFLOWS[input.workflow ?? 'txt2img'](params)
        const meta = { prompt: input.prompt, negative: input.negative, width: input.width ?? 1024, height: input.height ?? 1024, count, seed, mode: ctx.settings.imageMode ?? 'local' }
        const images = await comfyFor(ctx).runAndDownload(wf, ctx.dataDir, (p, note) => ctx.progress('image', p, note), meta)
        return { images, seed }
      },
    }),
    defineTool<{ limit?: number }, { images: { path: string; prompt?: string; time: number }[] }>({
      name: 'image.history',
      description: '列出最近生成的图片（素材库），返回路径和提示词，按时间倒序',
      parameters: { type: 'object', properties: { limit: { type: 'number', default: 20 } } },
      async run(input, ctx) {
        const items = await listAssets(ctx.dataDir, { kind: 'image', limit: input.limit ?? 20 })
        return { images: items.map((i) => ({ path: i.path, prompt: i.meta?.prompt, time: i.mtime })) }
      },
    }),
    defineTool<{ prompt: string; image?: string; seconds?: number }, { videos: string[] }>({
      name: 'video.generate',
      description: '文生视频或图生视频（ComfyUI 视频工作流，如 Wan / HunyuanVideo），返回视频路径',
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string' },
          image: { type: 'string', description: '可选，首帧图片路径' },
          seconds: { type: 'number', default: 5 },
        },
        required: ['prompt'],
      },
      async run(input, ctx) {
        const wf = WORKFLOWS[input.image ? 'img2video' : 'txt2video'](input)
        const videos = await comfyFor(ctx).runAndDownload(wf, ctx.dataDir, (p, note) => ctx.progress('video', p, note))
        return { videos }
      },
    }),
  ],
})
