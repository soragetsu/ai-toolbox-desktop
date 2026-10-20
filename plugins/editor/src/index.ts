import { definePlugin, defineTool } from '@toolbox/plugin-sdk'
import { buildMixCommand, runFfmpeg, type MixSpec } from './ffmpeg'

export * from './ffmpeg'

/**
 * 信息流视频剪辑插件：脚本 → 素材 → 字幕/配音 → 模板合成 → 批量导出。
 * 卖点：一组素材批量混剪出 N 个版本（调整片段顺序 + 换 BGM + 换字幕样式）。
 */
export default definePlugin({
  id: 'editor',
  name: '信息流剪辑',
  version: '0.1.0',
  tools: [
    defineTool<MixSpec & { variants?: number }, { outputs: string[] }>({
      name: 'editor.batchMix',
      description: '把多个视频片段批量混剪成多个版本（竖屏 1080x1920），可加 BGM 和 SRT 字幕',
      parameters: {
        type: 'object',
        properties: {
          clips: { type: 'array', items: { type: 'string' }, description: '片段文件路径' },
          bgm: { type: 'string' },
          subtitles: { type: 'string', description: 'SRT 文件路径' },
          outDir: { type: 'string' },
          variants: { type: 'number', default: 3 },
        },
        required: ['clips', 'outDir'],
      },
      async run(input, ctx) {
        const n = input.variants ?? 3
        const outputs: string[] = []
        for (let v = 0; v < n; v++) {
          const clips = v === 0 ? input.clips : shuffle(input.clips)
          const out = `${input.outDir}/mix_${Date.now()}_${v + 1}.mp4`
          await runFfmpeg(buildMixCommand({ ...input, clips, output: out }), ctx.settings.ffmpegPath)
          outputs.push(out)
          ctx.progress('editor', (v + 1) / n, `已导出 ${v + 1}/${n}`)
        }
        return { outputs }
      },
    }),
  ],
})

function shuffle<T>(a: T[]) {
  const b = [...a]
  for (let i = b.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[b[i], b[j]] = [b[j], b[i]]
  }
  return b
}
