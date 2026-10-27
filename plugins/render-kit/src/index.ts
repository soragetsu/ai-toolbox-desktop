import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { definePlugin, defineTool, quoteCalls, type PluginContext } from '@toolbox/plugin-sdk'
import { resolveFont } from '@toolbox/plugin-analyze'
import { resolveTemplate, type ResolvedTimeline, type SlotVoice, type TargetScript } from '@toolbox/plugin-clone'
import { COMPONENT_IDS } from './components/index'
import { planId, planLayer, type LayerOptions } from './layer'
import { renderHost } from './host'
import { renderLayer, type RenderResult } from './render'
import type { LayerCodec } from './ffmpeg'

export * from './html'
export * from './easing'
export * from './types'
export * from './params'
export * from './components/index'
export * from './layer'
export * from './page'
export * from './host'
export * from './shard'
export * from './ffmpeg'
export * from './render'

export interface LayerInput extends LayerOptions {
  /** 目标时间线（clone 的 resolveTemplate 结果）：对象或 JSON 文件路径 */
  timeline?: ResolvedTimeline | string
  /** 或：模板（对象 / 路径）+ 新脚本 + 每槽配音词级时间，就地解析 */
  template?: unknown
  script?: TargetScript
  voice?: Record<string, SlotVoice>
  codec?: LayerCodec
  /** 主轨视频：给了就 overlay 出成片 composite.mp4 */
  base?: string
  concurrency?: number
  keepFrames?: boolean
}

export interface LayerResult extends RenderResult {
  skipped: { event: string; component: string; reason: string }[]
  unknownComponents?: { event: string; component: string; suggest: string[] }[]
  warnings: string[]
}

async function loadJson(v: unknown, what: string): Promise<any> {
  if (typeof v !== 'string') return v
  const s = v.trim()
  if (s.startsWith('{')) return JSON.parse(s)
  try {
    return JSON.parse(await readFile(s, 'utf8'))
  } catch (e: any) {
    throw new Error(`读不了${what}（${s}）：${String(e?.message ?? e).slice(0, 120)}`)
  }
}

export async function timelineOf(i: LayerInput): Promise<ResolvedTimeline> {
  if (i?.timeline) {
    const t = await loadJson(i.timeline, '时间线')
    if (!t || !Array.isArray(t.events) || !(t.totalFrames > 0)) throw new Error('timeline 不是 resolveTemplate 的结果（缺 events / totalFrames）')
    return t
  }
  if (i?.template && i.script && i.voice) return resolveTemplate(await loadJson(i.template, '模板'), i.script, i.voice)
  throw new Error('请提供 timeline（目标时间线），或 template + script + voice')
}

export async function runLayer(i: LayerInput, ctx: PluginContext): Promise<LayerResult> {
  const host = renderHost()
  if (!host) throw new Error('动画层渲染需要桌面端的离屏窗口（当前宿主没有注入渲染器）')
  const fontPath = resolveFont(ctx.settings)
  if (!fontPath) throw new Error('找不到内置字体得意黑（resources/fonts/SmileySans-Oblique.ttf）')
  const timeline = await timelineOf(i)
  const plan = planLayer(timeline, i)
  const id = planId(plan)
  const task = `render-layer-${id}`
  ctx.progress(task, 0, `动画层：${plan.instances.length} 个组件 · ${plan.totalFrames} 帧`)
  const r = await renderLayer(plan, {
    outDir: join(ctx.dataDir, 'render', id),
    host,
    ffmpeg: ctx.settings.ffmpegPath || 'ffmpeg',
    ffprobe: ctx.settings.ffprobePath || 'ffprobe',
    fontPath,
    codec: i.codec === 'vp9' ? 'vp9' : 'qtrle',
    ...(i.base ? { base: i.base } : {}),
    ...(i.concurrency ? { concurrency: i.concurrency } : {}),
    ...(i.keepFrames ? { keepFrames: true } : {}),
    onProgress: (d, n, note) => ctx.progress(task, (d / n) * 0.9, note),
  })
  ctx.progress(task, 1, `动画层完成：${r.uniqueFrames} 张截图 · ${r.shards} 个窗口 · ${(r.timings.totalMs / 1000).toFixed(1)} 秒`)
  return { ...r, skipped: plan.skipped, unknownComponents: plan.unknownComponents, warnings: plan.warnings }
}

export default definePlugin({
  id: 'render-kit',
  name: '动画层渲染',
  version: '0.1.0',
  tools: [
    defineTool<LayerInput, LayerResult>({
      name: 'render.layer',
      description:
        `动画层渲染（L4）：把复刻模板解析出的目标时间线（逐词字幕、关键词大字、榜单逐条揭晓 + 音效、贴纸、数字 / 进度条、转场遮罩）渲成透明动画层（layer.mov），给了主轨视频 base 就叠加出成片 composite.mp4。本机离屏逐帧截图，同一输入两次渲染帧级一致。组件：${COMPONENT_IDS.join(' / ')}`,
      parameters: {
        type: 'object',
        properties: {
          timeline: { type: 'string', description: '目标时间线 JSON 文件路径（resolveTemplate 的结果）' },
          template: { type: 'string', description: '或 template.json 路径（与 script + voice 一起就地解析）' },
          script: { type: 'object', description: '新脚本：{槽位 id: 文字}（标记写法同 clone.template）' },
          voice: { type: 'object', description: '每槽配音的词级时间：{槽位 id: {durationMs, words:[{text,startMs,endMs}]}}' },
          base: { type: 'string', description: '主轨视频路径：给了就 overlay 出成片' },
          width: { type: 'number', description: '画布宽，默认 1080' },
          height: { type: 'number', description: '画布高，默认 1920' },
          codec: { type: 'string', enum: ['qtrle', 'vp9'], description: '透明层编码：qtrle（默认，无损、快）/ vp9（体积小）' },
          captions: { type: 'boolean', description: '是否渲染逐词字幕（默认是）' },
          progressBar: { type: 'boolean', description: '加一条全片看完进度条' },
          params: { type: 'object', description: '按事件 id 覆盖组件参数' },
          defaults: { type: 'object', description: '按组件覆盖默认参数（captions / headline / ranking / sticker / progress / transition / steps / breakdown / balance / points / chat / stat / quote / compare）' },
        },
      },
      estimate: (_i, _route) => quoteCalls('render.layer', 'local', 1, '本机渲染 · 不扣积分'),
      run: (i, ctx) => runLayer(i, ctx),
    }),
  ],
})
