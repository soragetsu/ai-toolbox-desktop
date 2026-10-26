import { definePlugin, defineTool, quoteCalls, type PluginContext } from '@toolbox/plugin-sdk'
import { ComfyClient } from './comfy'
import { WORKFLOWS, randomSeed, type WorkflowId } from './workflows'
import { listAssets } from './assets'
import { videoModelsTool, videoTool } from './video'
import { generateImagesViaGrsai } from './grsai'
import { GRSAI_IMAGE_MODELS, GRSAI_RATIOS, type GrsaiImageSize } from './grsai-models'
import { IMAGE_TEMPLATES, applyTemplate } from './templates'

export { ComfyClient, listAssets }
export type { ComfyStats, ComfyFetch } from './comfy'
export type { AssetItem } from './assets'
export * from './video'
export * from './video-workflows'
export * from './grsai-models'
export { generateImagesViaGrsai } from './grsai'
export type { GrsaiImageInput } from './grsai'
export * from './receipt'
export * from './templates'
export { GrsaiDirectClient, GRSAI_NODES, grsaiBaseOf, type GrsaiNode, type GrsaiOwnSettings } from './grsai-direct'

/** grsai：云端商用 API（默认）；local：本地 ComfyUI；cloud：云端 ComfyUI 集群（后两者为高级选项） */
export type ImageMode = 'grsai' | 'local' | 'cloud'

/**
 * 按当前设置创建 ComfyUI 客户端（每次调用都读 ctx.settings，设置修改后立即生效）。仅 ComfyUI 通道（高级）使用。
 * - 本地模式（grsai 模式下需要 ComfyUI 时也按本地处理）：连接用户电脑上的 ComfyUI（settings.comfyUrl，默认 http://127.0.0.1:8188）
 * - 云端模式：经 server 的 /v1/comfy 中转到我们部署的 ComfyUI 集群（鉴权计费）
 */
export function comfyFor(ctx: PluginContext, override?: { mode?: ImageMode; comfyUrl?: string }) {
  const mode: ImageMode = override?.mode ?? ctx.settings.imageMode ?? 'grsai'
  if (mode === 'cloud') {
    if (!ctx.cloudFetch) throw new Error('当前宿主不支持云端生图')
    return new ComfyClient(`${ctx.settings.cloudUrl ?? ''}/v1/comfy`, (p, init) => ctx.cloudFetch!(`/v1/comfy${p}`, init))
  }
  return new ComfyClient(override?.comfyUrl ?? ctx.settings.comfyUrl ?? 'http://127.0.0.1:8188')
}

type GenInput = {
  prompt: string; negative?: string; width?: number; height?: number; count?: number; seed?: number; workflow?: WorkflowId
  /** grsai 通道：模型、比例、分辨率档位、参考图本地路径 */
  model?: string; ratio?: string; size?: GrsaiImageSize; images?: string[]
}

export default definePlugin({
  id: 'image',
  name: 'AI 生图 / 生视频',
  version: '0.3.0',
  tools: [
    defineTool<GenInput, { images: string[]; seed: number }>({
      name: 'image.generate',
      requiresApproval: true,
      estimate: (i, route) => quoteCalls('image.generate', route, Math.max(1, Math.min(8, Math.round(i?.count ?? 1))), '按张'),
      description: '根据提示词生成图片（默认 grsai 云端模型，按张扣积分），返回本地图片路径列表。提示词建议包含主体、场景、风格、光线、构图；可传参考图做图生图 / 改图。',
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: '画面描述' },
          negative: { type: 'string', description: '负面提示词（不希望出现的内容）' },
          width: { type: 'number', default: 1024 },
          height: { type: 'number', default: 1024 },
          count: { type: 'number', default: 1, description: '张数 1-8' },
          seed: { type: 'number', description: '随机种子（仅 ComfyUI 通道生效），固定后可复现结果' },
          model: { type: 'string', enum: GRSAI_IMAGE_MODELS.map((m) => m.id), description: 'grsai 模型，不传用默认 nano-banana-2' },
          ratio: { type: 'string', description: '比例，如 1:1 / 3:4 / 9:16 / 16:9；不传按 width/height 推算' },
          size: { type: 'string', enum: ['1K', '2K', '4K'], description: '分辨率档位（部分 grsai 模型支持）' },
          images: { type: 'array', items: { type: 'string' }, description: '可选，参考图本地路径（图生图 / 改图）' },
          workflow: { type: 'string', enum: ['txt2img'], description: '仅 ComfyUI 通道' },
        },
        required: ['prompt'],
      },
      async run(input, ctx) {
        const seed = Number.isFinite(input.seed) ? Number(input.seed) : randomSeed()
        const count = Math.max(1, Math.min(8, Math.round(input.count ?? 1)))
        const mode: ImageMode = ctx.settings.imageMode ?? 'grsai'
        if (mode === 'grsai') {
          const r = GRSAI_RATIOS.find((x) => x.l === input.ratio)
          const { images } = await generateImagesViaGrsai(
            { ...input, count, seed, width: input.width ?? r?.w, height: input.height ?? r?.h },
            ctx, (p, note) => ctx.progress('image', p, note),
          )
          return { images, seed }
        }
        const params = { ...input, count, seed }
        const wf = WORKFLOWS[input.workflow ?? 'txt2img'](params)
        const meta = { prompt: input.prompt, negative: input.negative, width: input.width ?? 1024, height: input.height ?? 1024, count, seed, mode }
        const images = await comfyFor(ctx).runAndDownload(wf, ctx.dataDir, (p, note) => ctx.progress('image', p, note), { meta })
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
    defineTool<Record<string, never>, { models: typeof GRSAI_IMAGE_MODELS; ratios: typeof GRSAI_RATIOS }>({
      name: 'image.models',
      description: '列出 grsai 生图可用模型（名称、说明、可选分辨率档位）与比例',
      parameters: { type: 'object', properties: {} },
      async run() {
        return { models: GRSAI_IMAGE_MODELS, ratios: GRSAI_RATIOS }
      },
    }),
    defineTool<{ category?: string }, { templates: typeof IMAGE_TEMPLATES }>({
      name: 'image.templates',
      description: '列出生图工作流模板（电商 / 海报 / 插画 / 图生图 / 多模型对比），含变量、推荐模型与比例；不产生费用',
      parameters: { type: 'object', properties: { category: { type: 'string', description: '可选，按分类过滤' } } },
      async run(input) {
        return { templates: IMAGE_TEMPLATES.filter((t) => !input.category || t.category === input.category) }
      },
    }),
    defineTool<{ template: string; vars?: Record<string, string>; count?: number }, ReturnType<typeof applyTemplate>>({
      name: 'image.applyTemplate',
      description: '套用生图模板：把变量填进提示词骨架，返回可直接传给 image.generate 的参数（runs 每项调用一次）；本身不生成图片、不扣积分。needsRef 为 true 时需补参考图 images',
      parameters: {
        type: 'object',
        properties: {
          template: { type: 'string', enum: IMAGE_TEMPLATES.map((t) => t.id), description: '模板 id' },
          vars: { type: 'object', additionalProperties: { type: 'string' }, description: '模板变量，key 见 image.templates' },
          count: { type: 'number', description: '覆盖模板默认张数 1-8' },
        },
        required: ['template'],
      },
      async run(input) {
        return applyTemplate(input.template, input.vars, { count: input.count })
      },
    }),
    videoTool((ctx) => comfyFor(ctx)),
    videoModelsTool,
  ],
})
