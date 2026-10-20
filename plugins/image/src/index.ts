import { definePlugin, defineTool } from '@toolbox/plugin-sdk'
import { ComfyClient } from './comfy'
import { WORKFLOWS, type WorkflowId } from './workflows'
import { videoModelsTool, videoTool } from './video'

export { ComfyClient }
export * from './video'
export * from './video-workflows'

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
    videoTool(() => client),
    videoModelsTool,
  ],
})
