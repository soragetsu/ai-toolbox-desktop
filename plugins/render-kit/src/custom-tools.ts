/**
 * 自定义层的两个智能体工具（本机、免费、只读工作区）：
 * - render.preview：渲几帧 + 确定性 / 全透明自检，失败返回 { ok: false, report }（不算工具失败）；
 * - render.templates：内置组件清单 + 自定义层契约 + 参考示例源码；install 时把示例 / 说明复制进工作区 _templates/、_skills/。
 */
import { lstatSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { outsideWorkspace, workspaceTampered, type PluginContext } from '@toolbox/plugin-sdk'
import { resolveFont } from '@toolbox/plugin-analyze'
import { COMPONENTS, COMPONENT_IDS } from './components/index'
import { CUSTOM_LIMITS, CustomLayerError, loadCustomLayer, scrubError, scrubReport, type CustomReport } from './custom'
import { CUSTOM_EXAMPLES, CUSTOM_GUIDE, CUSTOM_GUIDE_NAME } from './custom-examples.gen'
import { previewCustom, type PreviewResult } from './custom-render'
import { renderHost } from './host'
import { assertCustomLayerEnabled, customLayerEnabled, CUSTOM_LAYER_OFF_HINT } from './custom-gate'

export interface PreviewToolInput {
  dir: string
  frames?: number[]
  width?: number
  height?: number
  fps?: number
  params?: Record<string, unknown>
  /** false = 本次预览跳过静态预检 */
  prelint?: boolean
}

const bad = (layer: string, message: string, hint: string): { ok: false; report: CustomReport; frames: []; warnings: [] } => ({ ok: false, report: { layer, stage: 'load', message, hint }, frames: [], warnings: [] })

export async function runPreview(i: PreviewToolInput, ctx: PluginContext): Promise<PreviewResult> {
  assertCustomLayerEnabled('render.preview 不可用')
  const roots: [string | undefined, string][] = [[ctx.workspace, '<workspace>'], [ctx.dataDir, '<data>'], [ctx.settings?.fontsDir as string | undefined, '<fonts>']]
  let r: PreviewResult
  try {
    r = await previewInner(i, ctx)
  } catch (e) {
    throw scrubError(e, roots)
  }
  // 报错里的本机路径换成占位（帧截图的路径是结果，保留）
  return r.ok ? r : { ...r, report: { ...scrubReport(r.report, roots), ...(r.report.snapshot ? { snapshot: r.report.snapshot } : {}) } }
}

async function previewInner(i: PreviewToolInput, ctx: PluginContext): Promise<PreviewResult> {
  const label = typeof i?.dir === 'string' ? i.dir : String(i?.dir)
  const width = Math.round(i?.width ?? 1080)
  const height = Math.round(i?.height ?? 1920)
  const fps = i?.fps ?? 30
  if (!(width >= 16 && height >= 16 && width <= 4096 && height <= 4096 && width % 2 === 0 && height % 2 === 0)) return bad(label, `画布尺寸 ${width}×${height} 不合法`, '用 16–4096 的偶数，默认 1080×1920')
  if (!(typeof fps === 'number' && fps > 0 && fps <= 120)) return bad(label, `fps ${fps} 不合法`, '一般用 30（和时间线一致）')
  if (i?.frames !== undefined && !Array.isArray(i.frames)) return bad(label, 'frames 要是帧号数组', '例如 [0, 15, 44]')
  if (i?.params !== undefined && (!i.params || typeof i.params !== 'object' || Array.isArray(i.params))) return bad(label, 'params 要是对象', '例如 {"price":"49.9"}')
  let layer
  try {
    layer = loadCustomLayer(i?.dir, ctx.workspace, i?.prelint === false ? { prelint: false } : {})
  } catch (e) {
    if (e instanceof CustomLayerError) return { ok: false, report: e.report, frames: [], warnings: [] }
    throw e
  }
  const host = renderHost()
  if (!host?.openCustom) return { ok: false, report: { layer: label, stage: 'host', message: '当前宿主没有离屏渲染窗口', hint: '请在桌面应用里运行（静态检查已通过）' }, frames: [], warnings: layer.warnings }
  const fontPath = resolveFont(ctx.settings)
  if (!fontPath) return { ok: false, report: { layer: label, stage: 'host', message: '找不到内置字体得意黑', hint: '检查安装目录 resources/fonts' }, frames: [], warnings: layer.warnings }
  const outDir = join(ctx.dataDir, 'render', `preview-${layer.hash.slice(0, 12)}`)
  ctx.progress(`render-preview-${layer.hash.slice(0, 8)}`, 0, `预览自定义层 ${label}`)
  const r = await previewCustom({ layer, ...(i.params ? { params: i.params } : {}), env: { host, fontPath, width, height, fps }, outDir, ...(i.frames ? { frames: i.frames } : {}) })
  ctx.progress(`render-preview-${layer.hash.slice(0, 8)}`, 1, r.ok ? `预览完成：${r.frames.length} 帧，确定性自检通过` : `预览失败：${r.report.stage}`)
  return r
}

export interface TemplatesToolInput {
  component?: string
  example?: string
  install?: boolean
}

export const CUSTOM_CONTRACT = {
  summary: '内置组件都不合适时，在任务工作区写一个自定义层目录（layer.json + main.js [+ style.css / index.html / assets/]），main.js 定义 window.__frame(f, ctx)：只由帧号 f 和 params 决定画面。先 render.preview 预览，再用 render.layer 的 custom 或模板事件 component:"custom" + params.dir 出片。完整说明见 guide。',
  layerJson: '{"kind":"render-kit.custom","version":1,"name":"价格爆炸","durationFrames":45,"params":{"price":"39.9"},"seekCss":false}',
  mainJs: 'window.__setup = (ctx) => { /* 建 DOM */ }\nwindow.__frame = (f, ctx) => { /* ctx = { t, fps, width, height, u, durationFrames, params, stage }；随机数用 __rk.random(种子) */ }',
  limits: CUSTOM_LIMITS,
}

export async function runTemplates(i: TemplatesToolInput, ctx: PluginContext) {
  const pick = typeof i?.component === 'string' ? i.component : undefined
  const components = COMPONENT_IDS.filter((id) => !pick || id === pick).map((id) => ({ id, label: COMPONENTS[id].label, params: COMPONENTS[id].doc }))
  const examples = CUSTOM_EXAMPLES.map((e) => ({ name: e.name, title: e.title, description: e.description, files: Object.keys(e.files) }))
  const on = customLayerEnabled()
  // 关闭时不列自定义层契约 / 示例 / 说明（不把功能宣传成可用）
  const out: Record<string, unknown> = on ? { components, custom: { ...CUSTOM_CONTRACT, examples, guide: CUSTOM_GUIDE } } : { components, custom: { enabled: false, message: CUSTOM_LAYER_OFF_HINT } }
  if (!on && (i?.install || i?.example !== undefined)) throw new Error(`render.templates 的自定义层示例 / 安装不可用：${CUSTOM_LAYER_OFF_HINT}`)
  if (pick && !components.length && pick !== 'custom') out.warning = `没有内置组件「${pick}」；可用：${COMPONENT_IDS.join('、')}${on ? '，或自己写 custom' : ''}`
  if (i?.example !== undefined) {
    const ex = CUSTOM_EXAMPLES.find((e) => e.name === i.example)
    if (!ex) out.warning = `没有示例「${i.example}」；可用：${CUSTOM_EXAMPLES.map((e) => e.name).join('、')}`
    else out.example = ex
  }
  if (i?.install) out.installed = installGuides(ctx.workspace)
  return out
}

/** 把示例与说明写进工作区（只写 _templates/custom/<name>/ 与 _skills/render-custom-layer/SKILL.md；路径逐个过工作区围栏） */
export function installGuides(workspace: string | undefined): { root: string; files: string[] } {
  assertCustomLayerEnabled('render.templates install 不可用')
  if (!workspace) throw new Error('当前调用没有任务工作区：install 只能在办公室任务里用')
  const tampered = workspaceTampered(workspace)
  if (tampered) throw new Error(tampered)
  const files: [string, string][] = [
    ...CUSTOM_EXAMPLES.flatMap((e) => Object.entries(e.files).map(([f, text]) => [join('_templates', 'custom', e.name, f), text] as [string, string])),
    [join('_skills', CUSTOM_GUIDE_NAME, 'SKILL.md'), CUSTOM_GUIDE],
  ]
  const written: string[] = []
  for (const [rel, text] of files) {
    const why = outsideWorkspace(rel, workspace)
    if (why) throw new Error(`示例写入被拒绝：${why}`)
    const abs = join(workspace, rel)
    for (let d = dirname(abs); d.length > workspace.length; d = dirname(d)) {
      try { if (lstatSync(d).isSymbolicLink()) throw new Error(`示例写入被拒绝：${d} 是链接 / junction`) } catch (e: any) { if (e?.code !== 'ENOENT') throw e }
    }
    try { if (lstatSync(abs).isSymbolicLink() || lstatSync(abs).nlink > 1) throw new Error(`示例写入被拒绝：${rel} 是链接`) } catch (e: any) { if (e?.code !== 'ENOENT') throw e }
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, text, 'utf8')
    written.push(rel.replace(/\\/g, '/'))
  }
  return { root: workspace, files: written }
}
