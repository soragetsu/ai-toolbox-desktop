import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { generateImagesViaGrsai, generateViaCloud, type GrsaiImageInput, type VideoGenerateInput } from '@toolbox/plugin-image'
import { quoteCalls, type PluginContext, type ToolQuote } from '@toolbox/plugin-sdk'

export interface MainAssetInput {
  prompt?: string
  path?: string
  params?: Record<string, unknown>
}

export interface DerivedAssetInput {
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

export interface AssetDeps {
  image?(input: GrsaiImageInput, ctx: PluginContext): Promise<string>
  video?(input: VideoGenerateInput, ctx: PluginContext): Promise<string>
}

const safeId = (v: unknown) => (typeof v === 'string' && /^[\w-]{1,64}$/.test(v) ? v : '')
const stable = (v: any): any => Array.isArray(v) ? v.map(stable) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, stable(v[k])])) : v
const hashOf = (v: unknown) => createHash('sha256').update(JSON.stringify(stable(v))).digest('hex')

async function fileHash(path: string) {
  return createHash('sha256').update(await readFile(path)).digest('hex')
}

async function defaultImage(input: GrsaiImageInput, ctx: PluginContext) {
  const r = await generateImagesViaGrsai({ ...input, count: 1 }, ctx, (p, note) => ctx.progress('clone-assets-image', p, note))
  if (!r.images[0]) throw new Error('主图生成没有返回文件')
  return r.images[0]
}

async function defaultVideo(input: VideoGenerateInput, ctx: PluginContext) {
  const r = await generateViaCloud(input, ctx, (p, note) => ctx.progress('clone-assets-video', p, note))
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
    if (!x.path && !String(x.prompt ?? '').trim()) throw new Error(`${role}/${id} 缺提示词`)
    return { ...x, id, prompt: String(x.prompt ?? '').trim(), params: x.params ?? {} }
  })
}

export async function generateAssets(i: AssetsInput, ctx: PluginContext, deps: AssetDeps = {}): Promise<AssetsResult> {
  const project = safeId(i.project)
  if (!project) throw new Error('project 只能用字母、数字、- 和 _（最多 64 字）')
  if (!i.main?.path && !String(i.main?.prompt ?? '').trim()) throw new Error('请给主图提示词，或提供已有主图 path')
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

  const make = async (node: Omit<AssetNode, 'hash' | 'cached'>, generate?: () => Promise<string>): Promise<AssetNode> => {
    const hash = hashOf({ role: node.role, kind: node.kind, prompt: node.prompt, params: node.params, upstreamHash: node.upstreamHash })
    const cachePath = join(cacheDir, `${hash}.json`)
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
    const path = await generate()
    if (!path || !existsSync(path)) throw new Error(`${node.role}/${node.id} 生成结果不存在：${path || '空路径'}`)
    generated++
    const done = { ...node, path, hash, cached: false }
    await writeFile(cachePath, JSON.stringify(done, null, 2), 'utf8')
    nodes.push(done)
    return done
  }

  const mainParams = i.main.params ?? {}
  const mainLocalHash = i.main.path ? await fileHash(i.main.path) : ''
  const main = await make({
    id: 'main', role: 'main', kind: 'image', depth: 1, prompt: String(i.main.prompt ?? '').trim(), params: mainParams,
    upstream: [], upstreamHash: mainLocalHash, path: i.main.path ?? '',
  }, i.main.path ? undefined : () => image({ prompt: String(i.main.prompt).trim(), ...mainParams }, ctx))

  for (const [role, list] of [['broll', broll], ['aroll', aroll]] as const) {
    for (const [index, item] of list.entries()) {
      ctx.progress(`clone-assets-${project}`, (index + 1) / (list.length + 1), `${role === 'broll' ? 'B-roll' : 'A-roll'} ${index + 1}/${list.length}`)
      edges.push({ from: main.id, to: item.id })
      await make({
        id: item.id, role, kind: item.kind, depth: 2, prompt: item.prompt, params: item.params,
        upstream: [main.id], upstreamHash: main.hash, path: item.path ?? '',
      }, item.path ? undefined : async () => {
        if (item.kind === 'video') return video({ prompt: item.prompt, ratio: '9:16', seconds: 5, ...item.params, image: main.path }, ctx)
        return image({ prompt: item.prompt, ratio: '9:16', ...item.params, images: [main.path] }, ctx)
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
