import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { definePlugin, defineTool, quoteCalls, type PluginContext } from '@toolbox/plugin-sdk'
import { resolveFont } from '@toolbox/plugin-analyze'
import { resolveTemplate, type ResolvedTimeline, type SlotVoice, type TargetScript } from '@toolbox/plugin-clone'
import { COMPONENT_IDS } from './components/index'
import { planId, planLayer, prepareCustoms, type LayerOptions } from './layer'
import { CUSTOM_EXAMPLES } from './custom-examples.gen'
import { scrubError } from './custom'
import { runPreview, runTemplates, type PreviewToolInput, type TemplatesToolInput } from './custom-tools'
import { renderHost } from './host'
import { assertCustomLayerEnabled } from './custom-gate'
import { renderLayer, type RenderResult } from './render'
import type { LayerCodec } from './ffmpeg'

export * from './html'
export * from './easing'
export * from './motion'
export * from './types'
export * from './params'
export * from './components/index'
export * from './layer'
export * from './page'
export * from './host'
export * from './shard'
export * from './ffmpeg'
export * from './render'
export * from './png'
export * from './custom'
export * from './custom-page'
export * from './custom-protocol'
export * from './custom-render'
export * from './custom-tools'
export * from './custom-gate'
export { CUSTOM_EXAMPLES, CUSTOM_GUIDE, CUSTOM_GUIDE_NAME } from './custom-examples.gen'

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
  try {
    return await runLayerInner(i, ctx)
  } catch (e) {
    // 给智能体看的报错 / 堆栈里不带本机绝对路径
    throw scrubError(e, agentRoots(ctx))
  }
}

/** 报错里要替换掉的本机路径前缀 */
export const agentRoots = (ctx: PluginContext): [string | undefined, string][] => [[ctx.workspace, '<workspace>'], [ctx.dataDir, '<data>'], [ctx.settings?.fontsDir as string | undefined, '<fonts>']]

async function runLayerInner(i: LayerInput, ctx: PluginContext): Promise<LayerResult> {
  const timeline = await timelineOf(i)
  const plan = planLayer(timeline, i)
  if (plan.customs.length) assertCustomLayerEnabled('render.layer 的自定义层（custom / motion / overlay-ui）不可用')
  const host = renderHost()
  if (!host) throw new Error('动画层渲染需要桌面端的离屏窗口（当前宿主没有注入渲染器）')
  // 自定义层：从本任务工作区加载（路径围栏 / 上限 / lint），失败抛中文错误（带报告摘要）
  const { loaded, warnings: customWarnings } = prepareCustoms(plan, ctx.workspace)
  const fontPath = resolveFont(ctx.settings)
  if (!fontPath) throw new Error('找不到内置字体得意黑（resources/fonts/SmileySans-Oblique.ttf）')
  const id = planId(plan)
  const task = `render-layer-${id}`
  ctx.progress(task, 0, `动画层：${plan.instances.length} 个组件${plan.customs.length ? ` + ${plan.customs.length} 个自定义层` : ''} · ${plan.totalFrames} 帧`)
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
    customs: loaded,
  })
  ctx.progress(task, 1, `动画层完成：${r.uniqueFrames} 张截图 · ${r.shards} 个窗口 · ${(r.timings.totalMs / 1000).toFixed(1)} 秒`)
  return { ...r, skipped: plan.skipped, unknownComponents: plan.unknownComponents, warnings: [...plan.warnings, ...customWarnings] }
}

export default definePlugin({
  id: 'render-kit',
  name: '动画层渲染',
  version: '0.1.0',
  tools: [
    defineTool<LayerInput, LayerResult>({
      name: 'render.layer',
      description:
        `动画层渲染（L4）：把复刻模板解析出的目标时间线（逐词字幕、关键词大字、榜单逐条揭晓 + 音效、贴纸、数字 / 进度条、转场遮罩）渲成透明动画层（layer.mov），给了主轨视频 base 就叠加出成片 composite.mp4。本机离屏逐帧截图，同一输入两次渲染帧级一致。组件：${COMPONENT_IDS.join(' / ')}；没有合适的组件时可用 custom 叠加 HTML/JS 自定义层——该功能受「自定义动效层」开关控制（开发版默认开，打包版默认关，用户在 设置 → 自定义动效层 里开启）；关闭时调用会返回说明，不要尝试绕过`,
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
          custom: {
            type: 'array',
            description: '自定义层（需开启「自定义动效层」；本任务工作区里的目录，契约见 render.templates）：[{ dir, at: 事件 id | startFrame, endFrame?, z?（默认 40，在字幕下面）, params? }]；模板事件 component 为 custom / motion / overlay-ui 且 params.dir 指向目录的也会渲染',
            items: {
              type: 'object',
              properties: {
                dir: { type: 'string' }, at: { type: 'string' }, startFrame: { type: 'number' }, endFrame: { type: 'number' }, z: { type: 'number' }, params: { type: 'object' }, id: { type: 'string' },
              },
              required: ['dir'],
            },
          },
        },
      },
      estimate: (_i, _route) => quoteCalls('render.layer', 'local', 1, '本机渲染 · 不扣积分'),
      run: (i, ctx) => runLayer(i, ctx),
    }),
    defineTool<PreviewToolInput, unknown>({
      name: 'render.preview',
      description:
        '预览自定义动画层（本机、免费、只读）：读本任务工作区里的自定义层目录（layer.json + main.js），渲几帧 PNG（默认第 0 / 中间 / 最后一帧），并做确定性自检（换窗口倒序再渲必须一致）和全透明检查。出错返回 { ok: false, report }：stage（path / load / lint / setup / frame / timeout / dom-limit / blank / nondeterministic / budget / blocked）、第几帧、报错与 main.js 行号、控制台末尾、被拦的请求、修改建议。写完代码先用它看，再正式出片',
      parameters: {
        type: 'object',
        properties: {
          dir: { type: 'string', description: '自定义层目录（工作区里的相对路径，如 motion/price-burst）' },
          frames: { type: 'array', items: { type: 'number' }, description: '要看的局部帧号（最多 12 个），默认 0 / 中间 / 最后一帧' },
          params: { type: 'object', description: '覆盖 layer.json 的 params' },
          width: { type: 'number', description: '画布宽，默认 1080' },
          height: { type: 'number', description: '画布高，默认 1920' },
          fps: { type: 'number', description: '帧率，默认 30（和时间线一致）' },
        },
        required: ['dir'],
      },
      estimate: () => quoteCalls('render.preview', 'local', 1, '本机渲染 · 不扣积分'),
      run: (i, ctx) => runPreview(i, ctx),
    }),
    defineTool<TemplatesToolInput, unknown>({
      name: 'render.templates',
      description:
        '动画模板清单（本机、免费）：内置组件（id、名称、参数说明）+ 自定义层契约（layer.json / main.js 写法、禁用 API、上限、报错含义）+ 参考示例（bar-chart 柱状图 / counter 数字滚动粒子 / shape-sequence CSS 图形序列）。example 传示例名返回源码；install: true 把示例复制到工作区 _templates/custom/、说明复制到 _skills/render-custom-layer/SKILL.md',
      parameters: {
        type: 'object',
        properties: {
          component: { type: 'string', description: '只看某个内置组件' },
          example: { type: 'string', enum: CUSTOM_EXAMPLES.map((e) => e.name), description: '返回这个参考示例的全部源码' },
          install: { type: 'boolean', description: '把示例和说明复制进本任务工作区（只读参考，不要直接改）' },
        },
      },
      estimate: () => quoteCalls('render.templates', 'local', 1, '本机 · 不扣积分'),
      run: (i, ctx) => runTemplates(i, ctx),
    }),
  ],
})
