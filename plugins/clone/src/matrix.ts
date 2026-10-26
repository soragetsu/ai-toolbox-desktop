import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PluginContext, ToolQuote, ToolQuoteItem, ToolRoute } from '@toolbox/plugin-sdk'
import { generateAssets, assetsEstimate, type AssetsInput, type AssetsResult } from './assets'
import { buildClone, readBuildRecord, type BuildInput, type BuildRecord, type BuildResult } from './build'
import { writeScript, scriptEstimate, type ProductFacts, type ScriptResult } from './script'
import { synthesizeVoice, voiceEstimate, type VoiceResult } from './voice'
import { normalizeScript, type TargetScript } from './resolve'
import { buildHash } from './derived'

export interface MatrixSubject { id: string; assets?: unknown; assetsInput?: AssetsInput; base?: string; clips?: BuildInput['clips'] }
export interface MatrixProduct { id: string; product: ProductFacts }
export interface MatrixHook { id: string; text?: string; slot?: string }
export interface MatrixRatio { id: string; width: number; height: number }
export interface MatrixLanguage { id: string; language: string }

export interface MatrixInput {
  from: string
  subjects?: MatrixSubject[]
  products?: MatrixProduct[]
  hooks?: MatrixHook[]
  ratios?: MatrixRatio[]
  languages?: MatrixLanguage[]
  matrixId?: string
  /** false 只展开与报价，不执行；默认 true */
  execute?: boolean
}

export interface MatrixVariant {
  id: string
  subject: string
  product: string
  hook: string
  ratio: string
  language: string
  contentKey: string
  build?: BuildResult
}

export interface MatrixResult {
  path: string
  id: string
  variants: MatrixVariant[]
  quote: ToolQuote
  executed: boolean
  outputs: string[]
}

export interface MatrixDeps {
  script?(input: any, ctx: PluginContext): Promise<ScriptResult>
  voice?(input: any, ctx: PluginContext): Promise<VoiceResult>
  assets?(input: AssetsInput, ctx: PluginContext): Promise<AssetsResult>
  build?(input: any, ctx: PluginContext): Promise<BuildResult>
}

const safeId = (v: unknown, fallback: string) => {
  const id = typeof v === 'string' ? v.replace(/[^\w-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 48) : ''
  return id || fallback
}
const list = <T>(value: T[] | undefined, fallback: T): T[] => value?.length ? value : [fallback]
const even = (v: number) => Math.max(2, Math.round(v / 2) * 2)

export function expandMatrix(i: MatrixInput, parent: BuildRecord) {
  const subjects = list(i.subjects, { id: 'original' } as MatrixSubject)
  const products = list(i.products, { id: 'original', product: { name: '', facts: [] } } as MatrixProduct)
  const hooks = list(i.hooks, { id: 'original' } as MatrixHook)
  const ratios = list(i.ratios, { id: 'original', width: parent.params.width, height: parent.params.height } as MatrixRatio)
  const languages = list(i.languages, { id: 'original', language: 'zh' } as MatrixLanguage)
  const variants: MatrixVariant[] = []
  for (const subject of subjects) for (const product of products) for (const hook of hooks) for (const language of languages) for (const ratio of ratios) {
    const contentKey = [product.id, hook.id, language.id].map((x) => safeId(x, 'x')).join('--')
    const id = [subject.id, contentKey, ratio.id].map((x) => safeId(x, 'x')).join('--')
    variants.push({ id, subject: subject.id, product: product.id, hook: hook.id, ratio: ratio.id, language: language.language, contentKey })
  }
  return { subjects, products, hooks, ratios, languages, variants }
}

function sumQuotes(items: ToolQuoteItem[]): ToolQuote {
  return {
    items,
    totalCredits: items.reduce((n, x) => n + x.credits, 0),
    ownCalls: items.reduce((n, x) => n + (x.route === 'own' ? x.calls : 0), 0),
    cloudCalls: items.reduce((n, x) => n + (x.route === 'cloud' ? x.calls : 0), 0),
  }
}

function multiply(q: ToolQuote, n: number, label: string): ToolQuoteItem[] {
  if (!n) return []
  return q.items.map((x) => ({ ...x, stepId: label, calls: x.calls * n, credits: x.credits * n, note: `${label} × ${n}${x.note ? ` · ${x.note}` : ''}` }))
}

export function matrixEstimate(i: MatrixInput, parent: BuildRecord, parentScript: any, route: ToolRoute): ToolQuote {
  const { subjects, products, hooks, languages, variants } = expandMatrix(i, parent)
  const contentCount = new Set(variants.map((v) => v.contentKey)).size
  const regenerate = Boolean(i.products?.length || i.hooks?.length || i.languages?.length)
  const n = regenerate ? contentCount : 0
  const templatePath = parent.snapshots.template
  const items: ToolQuoteItem[] = [
    ...multiply(scriptEstimate({ template: templatePath }, route), n, '内容改写'),
    ...multiply(voiceEstimate({ script: parentScript }, route), n, '配音与对齐'),
  ]
  for (const subject of subjects) if (subject.assetsInput) items.push(...assetsEstimate(subject.assetsInput, route).items.map((x) => ({ ...x, stepId: `主体 ${subject.id}` })))
  items.push({ stepId: '合成', tool: 'clone.build', route: 'local', credits: 0, calls: 0, note: `${variants.length} 条成片；比例变化只换画布，不重跑生成` })
  return sumQuotes(items)
}

function routeOf(ctx: PluginContext): ToolRoute {
  const selected = ctx.settings.llmFeatures?.editor?.providerId ?? ctx.settings.llmDefault?.providerId
  return selected && selected !== 'cloud' ? 'own' : 'cloud'
}

export async function runMatrix(i: MatrixInput, ctx: PluginContext, deps: MatrixDeps = {}): Promise<MatrixResult> {
  const parent = await readBuildRecord(i.from)
  const parentScript = JSON.parse(await readFile(parent.snapshots.script, 'utf8'))
  const { subjects, products, hooks, ratios, languages, variants } = expandMatrix(i, parent)
  const quote = matrixEstimate(i, parent, parentScript, routeOf(ctx))
  const id = safeId(i.matrixId, `matrix-${Date.now().toString(36)}`)
  const dir = join(ctx.dataDir, 'clone', parent.project, 'matrices', id)
  await mkdir(dir, { recursive: true })
  const path = join(dir, 'matrix.json')
  const regenerate = Boolean(i.products?.length || i.hooks?.length || i.languages?.length)
  const scriptFn = deps.script ?? writeScript
  const voiceFn = deps.voice ?? synthesizeVoice
  const assetsFn = deps.assets ?? generateAssets
  const buildFn = deps.build ?? buildClone
  const content = new Map<string, { script: TargetScript; voice: string }>()
  const subjectAssets = new Map<string, { assets?: unknown; base?: string; clips?: any[] }>()
  const outputs: string[] = []

  if (i.execute !== false) {
    for (const product of products) for (const hook of hooks) for (const language of languages) {
      const contentKey = [product.id, hook.id, language.id].map((x) => safeId(x, 'x')).join('--')
      if (!regenerate && contentKey === 'original--original--original') {
        content.set(contentKey, { script: parentScript, voice: parent.snapshots.voice })
        continue
      }
      const originalProduct = parentScript.product as ProductFacts | undefined
      const productFacts = product.id === 'original' && !product.product.name ? originalProduct : product.product
      if (!productFacts?.name) throw new Error('父构建脚本没有产品资料；请显式提供 products')
      const extra = [productFacts.extra, language.id === 'original' ? '' : `请用${language.language}改写，保留所有语义标记`, hook.id === 'original' || hook.text ? '' : `钩子方向：${hook.id}`].filter(Boolean).join('；')
      const result = await scriptFn({ project: parent.project, template: parent.snapshots.template, product: { ...productFacts, ...(extra ? { extra } : {}) } }, ctx)
      let script = result.script as TargetScript
      if (hook.text) {
        const slots = normalizeScript(script).map((slot) => ({ ...slot }))
        const at = hook.slot ? slots.findIndex((x) => x.id === hook.slot) : Math.max(0, slots.findIndex((x) => x.id === 'hook'))
        if (!slots.length || at < 0) throw new Error(`钩子 ${hook.id} 的槽位不存在：${hook.slot ?? 'hook'}`)
        slots[at] = { ...slots[at], text: hook.text }
        script = { ...script, slots }
      }
      const voice = await voiceFn({ project: parent.project, template: parent.snapshots.template, script, voiceId: buildHash(contentKey).slice(0, 16) }, ctx)
      content.set(contentKey, { script, voice: voice.path })
    }
    for (const subject of subjects) {
      if (subject.assetsInput) {
        const graph = await assetsFn({ ...subject.assetsInput, project: parent.project }, ctx)
        subjectAssets.set(subject.id, { assets: graph.graph })
      } else subjectAssets.set(subject.id, { assets: subject.assets, base: subject.base, clips: subject.clips })
    }
    for (const variant of variants) {
      const ratio = ratios.find((x) => x.id === variant.ratio)!
      const contentValue = content.get(variant.contentKey)!
      const subject = subjectAssets.get(variant.subject) ?? {}
      ctx.progress(`clone-matrix-${id}`, outputs.length / variants.length, `出片 ${outputs.length + 1}/${variants.length}：${variant.id}`)
      const build = await buildFn({
        project: parent.project, from: i.from, template: parent.snapshots.template, script: contentValue.script, voice: contentValue.voice,
        ...subject, width: even(ratio.width), height: even(ratio.height), buildId: `${id.slice(0, 32)}-${buildHash(variant.id).slice(0, 12)}`,
      }, ctx)
      variant.build = build
      outputs.push(...build.outputs)
    }
  }
  const result: MatrixResult = { path, id, variants, quote, executed: i.execute !== false, outputs }
  await writeFile(path, JSON.stringify({ schemaVersion: 1, kind: 'clone.matrix', parent: i.from, ...result }, null, 2), 'utf8')
  ctx.progress(`clone-matrix-${id}`, 1, `矩阵完成：${variants.length} 个变体`)
  return result
}
