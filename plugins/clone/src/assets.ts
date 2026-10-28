import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { generateImagesViaGrsai, generateViaCloud, readReceipt, UnconfirmedSubmitError, type GrsaiImageInput, type VideoGenerateInput } from '@toolbox/plugin-image'
import { quoteCalls, type PluginContext, type ToolQuote } from '@toolbox/plugin-sdk'
import { promptTemplate, renderPrompt } from './prompts/index'

/** 分块模板提示词：给了 template 就由 renderPrompt 生成（axes 覆盖默认轴值，slots 填运行时空位），不再用 prompt */
export interface PromptSpec {
  template?: string
  axes?: Record<string, string>
  slots?: Record<string, string>
}

export interface MainAssetInput extends PromptSpec {
  prompt?: string
  path?: string
  params?: Record<string, unknown>
}

export interface DerivedAssetInput extends PromptSpec {
  id: string
  kind: 'image' | 'video'
  prompt: string
  path?: string
  params?: Record<string, unknown>
}

export interface AssetsInput {
  project: string
  main: MainAssetInput
  broll?: DerivedAssetInput[]
  aroll?: DerivedAssetInput[]
}

export interface AssetNode {
  id: string
  role: 'main' | 'broll' | 'aroll'
  kind: 'image' | 'video'
  depth: 1 | 2
  prompt: string
  axes?: Record<string, string>
  params: Record<string, unknown>
  upstream: string[]
  upstreamHash: string
  hash: string
  path: string
  cached: boolean
}

export interface AssetGraph {
  schemaVersion: 1
  kind: 'clone.assets'
  project: string
  maxDepth: 2
  nodes: AssetNode[]
  edges: { from: string; to: string }[]
}

export interface AssetsResult {
  path: string
  graph: AssetGraph
  generated: number
  reused: number
  outputs: string[]
}

/** receipt：付费回执路径（assets/cache/<hash>.pending.json），提交成功后写远端任务 id，重跑按它续取 */
export interface AssetCallOptions { receipt: string }

export interface AssetDeps {
  image?(input: GrsaiImageInput, ctx: PluginContext, o: AssetCallOptions): Promise<string>
  video?(input: VideoGenerateInput, ctx: PluginContext, o: AssetCallOptions): Promise<string>
}

/** 模板提示词 → 文本；没给 template 时返回自由 prompt（trim 后） */
function promptOf(x: PromptSpec & { prompt?: string }, what: string): string {
  if (!x.template) return String(x.prompt ?? '').trim()
  try {
    return renderPrompt(promptTemplate(x.template), { ...x.axes, ...x.slots })
  } catch (e: any) {
    throw new Error(`${what} 提示词模板有误：${String(e?.message ?? e)}`)
  }
}

const safeId = (v: unknown) => (typeof v === 'string' && /^[\w-]{1,64}$/.test(v) ? v : '')
const stable = (v: any): any => Array.isArray(v) ? v.map(stable) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, stable(v[k])])) : v
const hashOf = (v: unknown) => createHash('sha256').update(JSON.stringify(stable(v))).digest('hex')

async function fileHash(path: string) {
  return createHash('sha256').update(await readFile(path)).digest('hex')
}

async function defaultImage(input: GrsaiImageInput, ctx: PluginContext, o: AssetCallOptions) {
  const r = await generateImagesViaGrsai({ ...input, count: 1 }, ctx, (p, note) => ctx.progress('clone-assets-image', p, note), undefined, { receipt: o.receipt })
  if (!r.images[0]) throw new Error('主图生成没有返回文件')
  return r.images[0]
}

async function defaultVideo(input: VideoGenerateInput, ctx: PluginContext, o: AssetCallOptions) {
  const r = await generateViaCloud(input, ctx, (p, note) => ctx.progress('clone-assets-video', p, note), undefined, { receipt: o.receipt })
  if (!r.file) throw new Error('视频生成没有返回文件')
  return r.file
}

function checkDerived(list: DerivedAssetInput[] | undefined, role: 'broll' | 'aroll') {
  const ids = new Set<string>()
  return (list ?? []).map((x) => {
    const id = safeId(x.id)
    if (!id || ids.has(id)) throw new Error(`${role} 素材 id 为空、重复或含非法字符：${x.id}`)
    ids.add(id)
    if (x.kind !== 'image' && x.kind !== 'video') throw new Error(`${role}/${id} 只支持 image / video`)
    const prompt = x.path ? String(x.prompt ?? '').trim() : promptOf(x, `${role}/${id}`)
    if (!x.path && !prompt) throw new Error(`${role}/${id} 缺提示词`)
    return { ...x, id, prompt, params: x.params ?? {} }
  })
}

export async function generateAssets(i: AssetsInput, ctx: PluginContext, deps: AssetDeps = {}): Promise<AssetsResult> {
  const project = safeId(i.project)
  if (!project) throw new Error('project 只能用字母、数字、- 和 _（最多 64 字）')
  const mainPrompt = i.main?.path ? String(i.main?.prompt ?? '').trim() : promptOf(i.main ?? {}, 'main')
  if (!i.main?.path && !mainPrompt) throw new Error('请给主图提示词（prompt 或 template + slots），或提供已有主图 path')
  const broll = checkDerived(i.broll, 'broll')
  const aroll = checkDerived(i.aroll, 'aroll')
  if (broll.length + aroll.length > 20) throw new Error('单条复刻最多 20 个派生素材，请先缩减范围')
  const dir = join(ctx.dataDir, 'clone', project)
  const cacheDir = join(dir, 'assets', 'cache')
  await mkdir(cacheDir, { recursive: true })
  const image = deps.image ?? defaultImage
  const video = deps.video ?? defaultVideo
  const nodes: AssetNode[] = []
  const edges: AssetGraph['edges'] = []
  let generated = 0
  let reused = 0

  const make = async (node: Omit<AssetNode, 'hash' | 'cached'>, generate?: (o: AssetCallOptions) => Promise<string>): Promise<AssetNode> => {
    const hash = hashOf({ role: node.role, kind: node.kind, prompt: node.prompt, params: node.params, upstreamHash: node.upstreamHash })
    const cachePath = join(cacheDir, `${hash}.json`)
    const receipt = join(cacheDir, `${hash}.pending.json`)
    if (!generate) {
      if (!existsSync(node.path)) throw new Error(`素材文件不存在：${node.path}`)
      reused++
      const local = { ...node, hash, cached: true }
      nodes.push(local)
      return local
    }
    if (existsSync(cachePath)) {
      try {
        const cached = JSON.parse(await readFile(cachePath, 'utf8')) as AssetNode
        if (cached.hash === hash && cached.path && existsSync(cached.path)) {
          reused++
          const hit = { ...cached, cached: true }
          nodes.push(hit)
          return hit
        }
      } catch { /* 损坏缓存重新生成 */ }
    }
    // 上次提交了但没拿到回执（崩溃 / 结果不明）：可能已扣费，不自动重提（SPEC Q13）
    const pending = await readReceipt(receipt)
    if (pending && (pending.state === 'submitting' || pending.state === 'unconfirmed')) {
      throw new Error(`${node.role}/${node.id}：${new UnconfirmedSubmitError(receipt, pending.error).message}`)
    }
    let path: string
    try {
      path = await generate({ receipt })
    } catch (e: any) {
      throw new Error(`${node.role}/${node.id} 生成失败：${String(e?.message ?? e)}`)
    }
    if (!path || !existsSync(path)) throw new Error(`${node.role}/${node.id} 生成结果不存在：${path || '空路径'}`)
    generated++
    const done = { ...node, path, hash, cached: false }
    await writeFile(cachePath, JSON.stringify(done, null, 2), 'utf8')
    // 结果已记进缓存，回执结清
    await rm(receipt, { force: true })
    nodes.push(done)
    return done
  }

  const mainParams = i.main.params ?? {}
  const mainLocalHash = i.main.path ? await fileHash(i.main.path) : ''
  const main = await make({
    id: 'main', role: 'main', kind: 'image', depth: 1, prompt: mainPrompt, ...(i.main.template && i.main.axes ? { axes: i.main.axes } : {}), params: mainParams,
    upstream: [], upstreamHash: mainLocalHash, path: i.main.path ?? '',
  }, i.main.path ? undefined : (o) => image({ prompt: mainPrompt, ...mainParams }, ctx, o))

  for (const [role, list] of [['broll', broll], ['aroll', aroll]] as const) {
    for (const [index, item] of list.entries()) {
      ctx.progress(`clone-assets-${project}`, (index + 1) / (list.length + 1), `${role === 'broll' ? 'B-roll' : 'A-roll'} ${index + 1}/${list.length}`)
      edges.push({ from: main.id, to: item.id })
      await make({
        id: item.id, role, kind: item.kind, depth: 2, prompt: item.prompt, ...(item.template && item.axes ? { axes: item.axes } : {}), params: item.params,
        upstream: [main.id], upstreamHash: main.hash, path: item.path ?? '',
      }, item.path ? undefined : async (o) => {
        if (item.kind === 'video') return video({ prompt: item.prompt, ratio: '9:16', seconds: 5, ...item.params, image: main.path }, ctx, o)
        return image({ prompt: item.prompt, ratio: '9:16', ...item.params, images: [main.path] }, ctx, o)
      })
    }
  }
  const graph: AssetGraph = { schemaVersion: 1, kind: 'clone.assets', project, maxDepth: 2, nodes, edges }
  const path = join(dir, 'assets.json')
  await writeFile(path, JSON.stringify(graph, null, 2), 'utf8')
  ctx.progress(`clone-assets-${project}`, 1, `素材依赖图完成：新生成 ${generated} · 缓存 / 本地复用 ${reused}`)
  return { path, graph, generated, reused, outputs: nodes.map((x) => x.path) }
}

export function assetsEstimate(i: Partial<AssetsInput>, route: 'cloud' | 'own' | 'local'): ToolQuote {
  const count = (i.main?.path ? 0 : 1) + [...(i.broll ?? []), ...(i.aroll ?? [])].filter((x) => !x.path).length
  return quoteCalls('clone.assets', route, Math.max(1, count), `${count} 个待生成素材；主图 → 派生素材，哈希命中不重复生成`)
}
