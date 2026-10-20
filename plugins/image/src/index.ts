import { definePlugin, defineTool } from '@toolbox/plugin-sdk'
import { ComfyClient } from './comfy'
import { WORKFLOWS, type WorkflowId } from './workflows'

export { ComfyClient }

/**
 * 生图 / 生视频插件，基座为 ComfyUI。
 * - 本地模式：连接用户电脑上的 ComfyUI（默认 http://127.0.0.1:8188）
 * - 云端模式：连接我们部署的 ComfyUI 集群（经 server 鉴权计费）
 */
let client: ComfyClient

export default definePlugin({
  id: 'image',
  name: 'AI 生图 / 生视频',
  version: '0.1.0',
  setup(ctx) {
    client = new ComfyClient(ctx.settings.comfyUrl ?? 'http://127.0.0.1:8188')
  },
  tools: [
    defineTool<{ prompt: string; negative?: string; width?: number; height?: number; count?: number; workflow?: WorkflowId }, { images: string[] }>({
      name: 'image.generate',
      description: '根据提示词生成图片，返回本地图片路径列表',
      parameters: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: '画面描述' },
          negative: { type: 'string' },
          width: { type: 'number', default: 1024 },
          height: { type: 'number', default: 1024 },
          count: { type: 'number', default: 1 },
          workflow: { type: 'string', enum: Object.keys(WORKFLOWS) },
        },
        required: ['prompt'],
      },
      async run(input, ctx) {
        const wf = WORKFLOWS[input.workflow ?? 'txt2img'](input)
        const images = await client.runAndDownload(wf, ctx.dataDir, (p) => ctx.progress('image', p))
        return { images }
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
        const videos = await client.runAndDownload(wf, ctx.dataDir, (p) => ctx.progress('video', p))
        return { videos }
      },
    }),
  ],
})
