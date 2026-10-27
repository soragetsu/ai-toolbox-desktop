/**
 * 自定义层渲染（docs/AGENT-DRIVEN-CREATION.md §3.3–§3.5）：
 * - 拼装：页面 + assets 写到渲染目录（不再回读工作区），经 rk-layer: 协议只伺服这个目录 + 字体（不用 file:）；
 * - 确定性自检：抽首 / 中 / 尾 + 均匀 8 帧 + 按层 hash 定种子挑 4 帧（限时，超时后只保证首中尾），窗口 A 顺序、新窗口 B 倒序，比较 PNG 哈希；同时判「全透明」；
 * - 正式渲染：分批、每批开头一张空白帧（同 render.ts）、每帧 ≤ 2 秒、整层 ≤ max(60 秒, 帧数 × 0.5 秒)，PNG 序列 → 透明层；
 * - 预览：只渲指定的几帧 + 自检，失败返回 { ok: false, report }（不抛异常，免得智能体改三版就被连续失败刹车）。
 */
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { CUSTOM_LIMITS, CustomLayerError, assertInside, customHash, safeRmDir, type CustomReport, type CustomStage, type LoadedCustom } from './custom'
import { customPageHtml, whereInMain } from './custom-page'
import { LAYER_EXT, alphaEncodeArgs, runFfmpeg, type LayerCodec } from './ffmpeg'
import type { CustomStep, CustomSurface, RenderHost } from './host'
import { pngFullyTransparent } from './png'
import { frameBatches, runBatches, shardCount } from './shard'

export interface CustomEnv {
  host: RenderHost
  fontPath: string
  width: number
  height: number
  fps: number
}

export interface Assembled {
  /** 渲染目录（rk-layer: 协议只伺服这里的 page.html / assets/ + 字体） */
  dir: string
  pagePath: string
  mainLine: number
  font: string
}

const pad = (n: number) => String(n).padStart(6, '0')
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')

/** 拼装渲染目录：dir 必须在 parent 里（任何 rm / 写入之前断言） */
export async function assembleCustom(c: LoadedCustom, params: Record<string, unknown>, env: CustomEnv, dir: string, parent: string): Promise<Assembled> {
  if (c.manifest.fps !== undefined && c.manifest.fps !== env.fps)
    throw new CustomLayerError({ layer: c.label, stage: 'load', message: `layer.json 的 fps 是 ${c.manifest.fps}，时间线是 ${env.fps}`, hint: '删掉 layer.json 里的 fps（不写就继承时间线），或改成一致' })
  await safeRmDir(dir, parent)
  await mkdir(join(dir, 'assets'), { recursive: true })
  for (const a of c.assets) await writeFile(assertInside(join(dir, 'assets', a.name), join(dir, 'assets'), `assets/${a.name}`), a.data)
  const page = customPageHtml({ width: env.width, height: env.height, fps: env.fps, manifest: c.manifest, sources: c.sources, params })
  const pagePath = join(dir, 'page.html')
  await writeFile(pagePath, page.html, 'utf8')
  return { dir, pagePath, mainLine: page.mainLine, font: env.fontPath }
}

export function hintFor(stage: CustomStage | string, message: string): string {
  if (/不允许创建/.test(message)) return '不要创建 iframe / object / embed / script / link 等元素：只用普通 DOM / SVG / canvas，脚本都写在 main.js'
  if (/canvas 尺寸/.test(message)) return `canvas 尺寸按 ctx.width / ctx.height 设置（单边 ≤ ${CUSTOM_LIMITS.canvasSide}）`
  if (/背景图|SVG 图片/.test(message)) return '背景图 / SVG 图片只能用本层 assets/ 里的文件，写相对路径 url(assets/xxx.png)'
  if (/不允许调用|不允许 new Date/.test(message)) return '按报错里的说明改写：画面只能由帧号 f 决定，随机数用 __rk.random(种子)'
  if (/Content Security Policy|EvalError|unsafe-eval/i.test(message)) return '页面禁止 eval / new Function / 外部脚本：直接把代码写进 main.js'
  if (/图片/.test(message)) return '图片只能放在本层的 assets/ 目录，用相对路径 assets/xxx.png 引用'
  switch (stage) {
    case 'setup-timeout': return '__setup 只做一次性的建 DOM / 预载图片，不要在里面等待外部资源或死循环'
    case 'timeout': return '__frame 要同步算完这一帧（返回 Promise 时 2 秒内 resolve）；检查是否有死循环或过重的计算'
    case 'dom-limit': return `元素太多：在 __setup 里建好固定数量的元素，__frame 只改样式；粒子 / 大量图形用一个 <canvas> 画`
    case 'blank': return '抽样帧全透明：检查元素是否挂在 #stage（__rk.stage）里、宽高 / 颜色 / opacity，以及按 f 计算的位置是否在画布内'
    case 'nondeterministic': return '同一帧两次画得不一样：__frame 不要依赖上一帧留下的状态（每帧从 f 重新算），随机数用 __rk.random(固定种子) 并在 __frame 里按需重建'
    case 'budget': return '整层渲染太慢：减少每帧的计算量 / DOM 数量，或把层拆短'
    case 'load': return /__frame/.test(message) ? '在 main.js 里写 window.__frame = (f, ctx) => { ... }' : '看 where 指出的行，main.js 顶层代码报错了；修好后先用 render.preview 预览'
    case 'blocked': return '自定义层不能联网、不能嵌套页面（iframe 等）、也不能读本层目录外的文件：数据写进 params，图片放进 assets/'
    case 'memory': return '内存用量太大：canvas 不要超过画布尺寸，不要在 __frame 里反复创建大数组 / 大图，粒子数量减少'
    case 'crashed': return '渲染进程退出了：多半是内存或计算量过大，减少每帧的计算 / 元素数量后用 render.preview 再试'
  }
  if (/null|undefined/.test(message)) return '多半是元素不存在：DOM 请在 index.html 或 __setup 里建好，__frame 里只改样式 / 属性'
  return '看 where 指出的行修改，修好后先用 render.preview 预览几帧再正式出片'
}

async function failReport(c: LoadedCustom, a: Assembled, step: Exclude<CustomStep, { ok: true }>, surface?: CustomSurface, extra: Partial<CustomReport> = {}): Promise<CustomReport> {
  const d = surface ? await surface.diag().catch(() => ({ console: [], blocked: [] })) : { console: [], blocked: [] }
  const where = whereInMain(step, a.mainLine)
  const blocked = [...new Set(d.blocked)]
  const stage = ((step.stage === 'frame' || step.stage === 'setup' || step.stage === 'load') && (/不允许创建/.test(step.message) || (blocked.length && /图片|fetch|网络/.test(step.message))) ? 'blocked' : step.stage) as CustomStage
  return {
    layer: c.label, stage, ...(step.frame !== undefined ? { frame: step.frame } : {}), message: step.message, ...(where ? { where } : {}),
    ...(d.console.length ? { console: d.console } : {}), ...(blocked.length ? { blocked } : {}), hint: hintFor(stage, step.message), ...extra,
  }
}

async function openReady(c: LoadedCustom, a: Assembled, env: CustomEnv): Promise<CustomSurface> {
  if (!env.host.openCustom) throw new CustomLayerError({ layer: c.label, stage: 'host', message: '当前渲染宿主不支持自定义层', hint: '请在桌面应用里运行（离屏窗口宿主）' })
  let s: CustomSurface
  try {
    s = await env.host.openCustom({ width: env.width, height: env.height, root: a.dir, font: a.font })
  } catch (e: any) {
    throw new CustomLayerError({ layer: c.label, stage: 'load', message: String(e?.message ?? e).slice(0, 300), hint: hintFor('load', String(e?.message ?? e)) })
  }
  const r = await s.setup(CUSTOM_LIMITS.setupMs)
  if (!r.ok) {
    const report = await failReport(c, a, r, s)
    await s.close().catch(() => {})
    throw new CustomLayerError(report)
  }
  return s
}

async function shot(c: LoadedCustom, a: Assembled, s: CustomSurface, f: number, extra: Partial<CustomReport> = {}): Promise<Buffer> {
  const r = await s.frame(f, CUSTOM_LIMITS.frameMs)
  if (r.ok) return r.png
  throw new CustomLayerError(await failReport(c, a, r, s, extra))
}

/** 首 / 中 / 尾：自检总会比这三帧，预览默认也渲这三帧 */
export const coreFrames = (n: number) => [...new Set([0, Math.floor((n - 1) / 2), n - 1])].filter((f) => f >= 0 && f < n)

/**
 * 确定性抽样帧：首 / 中 / 尾 + 均匀分布的 8 帧 + 按种子（层的 hash）挑的 4 帧（同一层每次挑的一样，不同层不一样）。
 */
export function probeFrames(n: number, seed = ''): number[] {
  const out = new Set(coreFrames(n))
  for (let k = 1; k <= 8; k++) out.add(Math.round((k * (n - 1)) / 9))
  let h = 2166136261
  for (const ch of seed) { h ^= ch.codePointAt(0)!; h = Math.imul(h, 16777619) }
  let a = h >>> 0
  const rnd = () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
  for (let k = 0; k < 4; k++) out.add(Math.floor(rnd() * n))
  return [...out].filter((f) => f >= 0 && f < n).sort((x, y) => x - y)
}

export interface CheckOptions {
  /** 两遍合计的时间预算（毫秒）：超出后不再加抽样帧（首 / 中 / 尾和要保存的帧总会渲） */
  budgetMs?: number
  now?: () => number
}

/**
 * 确定性自检 + 全透明判定：窗口 A 顺序渲「要保存的帧 ∪ 抽样帧」、新窗口 B 倒序渲抽样帧（每帧前一张空白帧），PNG 哈希必须一致。
 * keep 里的帧回调 onShot（预览写 PNG）。返回窗口 A 的截图与实际比较过的帧。
 */
export async function checkCustom(c: LoadedCustom, a: Assembled, env: CustomEnv, keep: number[], onShot?: (f: number, png: Buffer) => Promise<void>, o: CheckOptions = {}): Promise<{ shots: Map<number, Buffer>; compared: number[] }> {
  const now = o.now ?? (() => performance.now())
  const budget = o.budgetMs ?? CUSTOM_LIMITS.checkBudgetMs
  const t0 = now()
  const n = c.manifest.durationFrames
  const core = new Set(coreFrames(n))
  const keepSet = new Set(keep)
  const out = new Map<number, Buffer>()
  const pass = async (order: number[], save: boolean, limit: number) => {
    const s = await openReady(c, a, env)
    const hashes = new Map<number, string>()
    try {
      for (const f of order) {
        if (!core.has(f) && !(save && keepSet.has(f)) && now() - t0 > limit) continue
        await s.blank()
        const png = await shot(c, a, s, f)
        hashes.set(f, sha(png))
        if (save) { out.set(f, png); if (keepSet.has(f)) await onShot?.(f, png) }
      }
    } finally {
      await s.close().catch(() => {})
    }
    return hashes
  }
  const probes = probeFrames(n, c.hash)
  const ha = await pass([...new Set([...keep, ...probes])].sort((x, y) => x - y), true, budget / 2)
  const hb = await pass(probes.filter((f) => ha.has(f)).reverse(), false, budget)
  const compared = probes.filter((f) => ha.has(f) && hb.has(f))
  const bad = compared.filter((f) => ha.get(f) !== hb.get(f))
  if (bad.length) throw new CustomLayerError({ layer: c.label, stage: 'nondeterministic', frames: bad, message: `第 ${bad.join('、')} 帧两次渲染结果不一致（换窗口、倒序渲染；共比了 ${compared.length} 帧）`, hint: hintFor('nondeterministic', '') })
  if (compared.length && compared.every((f) => pngFullyTransparent(out.get(f)!) === true))
    throw new CustomLayerError({ layer: c.label, stage: 'blank', frames: compared, message: `抽样的第 ${compared.join('、')} 帧全部透明`, hint: hintFor('blank', '') })
  return { shots: out, compared }
}
export interface PreviewInput {
  layer: LoadedCustom
  params?: Record<string, unknown>
  env: CustomEnv
  outDir: string
  frames?: number[]
}

export type PreviewResult =
  | { ok: true; layer: string; hash: string; durationFrames: number; frames: { frame: number; path: string }[]; determinism: 'ok'; warnings: string[] }
  | { ok: false; report: CustomReport; frames: { frame: number; path: string }[]; warnings: string[] }

/** 预览：渲指定的几帧（默认 0 / 中间 / 最后一帧）+ 确定性（抽样约 15 帧，限时）/ 全透明自检；任何失败都作为 { ok: false, report } 返回 */
export async function previewCustom(i: PreviewInput): Promise<PreviewResult> {
  const c = i.layer
  const n = c.manifest.durationFrames
  const params = { ...(c.manifest.params ?? {}), ...(i.params ?? {}) }
  const want = [...new Set([...coreFrames(n), ...(i.frames ?? []).map((f) => Math.round(Number(f)))])].filter((f) => Number.isInteger(f) && f >= 0 && f < n).sort((x, y) => x - y)
  const warnings = [...c.warnings]
  const dropped = (i.frames ?? []).filter((f) => !(Number.isInteger(Math.round(Number(f))) && f >= 0 && f < n))
  if (dropped.length) warnings.push(`frames 里的 ${dropped.join('、')} 不在 0–${n - 1} 内，已忽略`)
  const frames = want.slice(0, CUSTOM_LIMITS.previewFrames)
  if (want.length > frames.length) warnings.push(`一次最多预览 ${CUSTOM_LIMITS.previewFrames} 帧，已截断`)
  const shots: { frame: number; path: string }[] = []
  try {
    const a = await assembleCustom(c, params, i.env, join(i.outDir, 'page'), i.outDir)
    await checkCustom(c, a, i.env, frames, async (f, png) => {
      const path = join(i.outDir, `f${pad(f)}.png`)
      await writeFile(path, png)
      shots.push({ frame: f, path })
    })
    return { ok: true, layer: c.label, hash: customHash(c, params), durationFrames: n, frames: shots, determinism: 'ok', warnings }
  } catch (e) {
    if (!(e instanceof CustomLayerError)) throw e
    const report = { ...e.report, ...(shots.length && !e.report.snapshot ? { snapshot: shots[shots.length - 1].path } : {}) }
    return { ok: false, report, frames: shots, warnings }
  }
}

export interface CustomRenderInput {
  layer: LoadedCustom
  params: Record<string, unknown>
  env: CustomEnv
  /** 本层工作目录（页面 / 帧序列） */
  dir: string
  /** dir 必须在这个目录里（render.ts 传 <outDir>/custom） */
  root?: string
  /** 编码输出（不含扩展名） */
  out: string
  /** 渲多少帧（局部帧 0..frames-1） */
  frames: number
  ffmpeg: string
  codec: LayerCodec
  concurrency?: number
  keepFrames?: boolean
  onProgress?(done: number, total: number): void
}

/** 正式渲染一层：自检 → 分批截图 → 透明层视频。失败抛 CustomLayerError（message 是报告摘要） */
export async function renderCustom(i: CustomRenderInput): Promise<{ file: string; frames: number; ms: number }> {
  const t0 = performance.now()
  const c = i.layer
  const n = Math.max(1, Math.min(i.frames, c.manifest.durationFrames))
  if (i.root) assertInside(i.dir, i.root, '自定义层渲染目录')
  const a = await assembleCustom(c, i.params, i.env, join(i.dir, 'page'), i.dir)
  await checkCustom(c, a, i.env, [])
  const seq = join(i.dir, 'seq')
  await safeRmDir(seq, i.dir)
  await mkdir(seq, { recursive: true })
  const deadline = t0 + Math.max(CUSTOM_LIMITS.minBudgetMs, n * CUSTOM_LIMITS.perFrameBudgetMs)
  const batches = frameBatches(n, Math.max(1, Math.round(i.env.fps)))
  let done = 0
  await runBatches<CustomSurface>(
    batches,
    shardCount(i.concurrency ?? 2, batches.length),
    () => openReady(c, a, i.env),
    async (s, [from, to]) => {
      await s.blank()
      for (let f = from; f < to; f++) {
        if (performance.now() > deadline)
          throw new CustomLayerError({ layer: c.label, stage: 'budget', frame: f, message: `整层渲染超过 ${Math.round((deadline - t0) / 1000)} 秒（${n} 帧）`, hint: hintFor('budget', '') })
        await writeFile(join(seq, `${pad(f)}.png`), await shot(c, a, s, f))
        i.onProgress?.(++done, n)
      }
    },
    (s) => s.close(),
    { retries: 0 },
  )
  const file = `${i.out}${LAYER_EXT[i.codec]}`
  await runFfmpeg(i.ffmpeg, alphaEncodeArgs({ pattern: join(seq, '%06d.png'), fps: i.env.fps, codec: i.codec, out: file }))
  if (!i.keepFrames) await safeRmDir(seq, i.dir)
  return { file, frames: n, ms: Math.round(performance.now() - t0) }
}
