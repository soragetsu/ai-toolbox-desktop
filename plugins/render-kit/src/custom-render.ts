/**
 * 自定义层渲染（docs/AGENT-DRIVEN-CREATION.md §3.3–§3.5）：
 * - 拼装：页面 + assets 写到渲染目录（不再回读工作区），file: 白名单 = 这个目录 + 字体文件；
 * - 确定性自检：抽 0 / 中间 / 最后一帧，窗口 A 顺序渲一遍、新窗口 B 倒序渲一遍，比较 PNG 哈希；同时判「全透明」；
 * - 正式渲染：分批、每批开头一张空白帧（同 render.ts）、每帧 ≤ 2 秒、整层 ≤ max(60 秒, 帧数 × 0.5 秒)，PNG 序列 → 透明层；
 * - 预览：只渲指定的几帧 + 自检，失败返回 { ok: false, report }（不抛异常，免得智能体改三版就被连续失败刹车）。
 */
import { createHash } from 'node:crypto'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { CUSTOM_LIMITS, CustomLayerError, customHash, type CustomReport, type CustomStage, type LoadedCustom } from './custom'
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
  dir: string
  pagePath: string
  mainLine: number
  allow: string[]
}

const pad = (n: number) => String(n).padStart(6, '0')
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex')

export async function assembleCustom(c: LoadedCustom, params: Record<string, unknown>, env: CustomEnv, dir: string): Promise<Assembled> {
  if (c.manifest.fps !== undefined && c.manifest.fps !== env.fps)
    throw new CustomLayerError({ layer: c.label, stage: 'load', message: `layer.json 的 fps 是 ${c.manifest.fps}，时间线是 ${env.fps}`, hint: '删掉 layer.json 里的 fps（不写就继承时间线），或改成一致' })
  await rm(dir, { recursive: true, force: true })
  await mkdir(join(dir, 'assets'), { recursive: true })
  for (const a of c.assets) await writeFile(join(dir, 'assets', a.name), a.data)
  const page = customPageHtml({ width: env.width, height: env.height, fps: env.fps, fontPath: env.fontPath, manifest: c.manifest, sources: c.sources, params })
  const pagePath = join(dir, 'page.html')
  await writeFile(pagePath, page.html, 'utf8')
  return { dir, pagePath, mainLine: page.mainLine, allow: [dir, env.fontPath] }
}

export function hintFor(stage: CustomStage | string, message: string): string {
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
    case 'blocked': return '自定义层不能联网、也不能读本层目录外的文件：数据写进 params，图片放进 assets/'
  }
  if (/null|undefined/.test(message)) return '多半是元素不存在：DOM 请在 index.html 或 __setup 里建好，__frame 里只改样式 / 属性'
  return '看 where 指出的行修改，修好后先用 render.preview 预览几帧再正式出片'
}

async function failReport(c: LoadedCustom, a: Assembled, step: Exclude<CustomStep, { ok: true }>, surface?: CustomSurface, extra: Partial<CustomReport> = {}): Promise<CustomReport> {
  const d = surface ? await surface.diag().catch(() => ({ console: [], blocked: [] })) : { console: [], blocked: [] }
  const where = whereInMain(step, a.mainLine)
  const blocked = [...new Set(d.blocked)]
  const stage = (blocked.length && (step.stage === 'frame' || step.stage === 'setup') && /图片|fetch|网络/.test(step.message) ? 'blocked' : step.stage) as CustomStage
  return {
    layer: c.label, stage, ...(step.frame !== undefined ? { frame: step.frame } : {}), message: step.message, ...(where ? { where } : {}),
    ...(d.console.length ? { console: d.console } : {}), ...(blocked.length ? { blocked } : {}), hint: hintFor(stage, step.message), ...extra,
  }
}

async function openReady(c: LoadedCustom, a: Assembled, env: CustomEnv): Promise<CustomSurface> {
  if (!env.host.openCustom) throw new CustomLayerError({ layer: c.label, stage: 'host', message: '当前渲染宿主不支持自定义层', hint: '请在桌面应用里运行（离屏窗口宿主）' })
  let s: CustomSurface
  try {
    s = await env.host.openCustom({ width: env.width, height: env.height, pagePath: a.pagePath, allow: a.allow })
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

export const probeFrames = (n: number) => [...new Set([0, Math.floor((n - 1) / 2), n - 1])].filter((f) => f >= 0 && f < n)

/**
 * 确定性自检 + 全透明判定：窗口 A 顺序、新窗口 B 倒序渲抽样帧（每帧前一张空白帧），PNG 哈希必须一致。
 * 返回窗口 A 的截图（预览直接用）。
 */
export async function checkCustom(c: LoadedCustom, a: Assembled, env: CustomEnv, frames: number[], onShot?: (f: number, png: Buffer) => Promise<void>): Promise<Map<number, Buffer>> {
  const out = new Map<number, Buffer>()
  const pass = async (order: number[], keep: boolean) => {
    const s = await openReady(c, a, env)
    const hashes = new Map<number, string>()
    try {
      for (const f of order) {
        await s.blank()
        const png = await shot(c, a, s, f)
        hashes.set(f, sha(png))
        if (keep) { out.set(f, png); await onShot?.(f, png) }
      }
    } finally {
      await s.close().catch(() => {})
    }
    return hashes
  }
  const sorted = [...new Set(frames)].sort((x, y) => x - y)
  const ha = await pass(sorted, true)
  const probes = probeFrames(c.manifest.durationFrames).filter((f) => ha.has(f))
  const hb = await pass([...probes].reverse(), false)
  const bad = probes.filter((f) => ha.get(f) !== hb.get(f))
  if (bad.length) throw new CustomLayerError({ layer: c.label, stage: 'nondeterministic', frames: bad, message: `第 ${bad.join('、')} 帧两次渲染结果不一致（换窗口、倒序渲染）`, hint: hintFor('nondeterministic', '') })
  if (probes.length && probes.every((f) => pngFullyTransparent(out.get(f)!) === true))
    throw new CustomLayerError({ layer: c.label, stage: 'blank', frames: probes, message: `抽样的第 ${probes.join('、')} 帧全部透明`, hint: hintFor('blank', '') })
  return out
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

/** 预览：渲指定的几帧（默认 0 / 中间 / 最后一帧）+ 确定性 / 全透明自检；任何失败都作为 { ok: false, report } 返回 */
export async function previewCustom(i: PreviewInput): Promise<PreviewResult> {
  const c = i.layer
  const n = c.manifest.durationFrames
  const params = { ...(c.manifest.params ?? {}), ...(i.params ?? {}) }
  const want = [...new Set([...probeFrames(n), ...(i.frames ?? []).map((f) => Math.round(Number(f)))])].filter((f) => Number.isInteger(f) && f >= 0 && f < n).sort((x, y) => x - y)
  const warnings = [...c.warnings]
  const dropped = (i.frames ?? []).filter((f) => !(Number.isInteger(Math.round(Number(f))) && f >= 0 && f < n))
  if (dropped.length) warnings.push(`frames 里的 ${dropped.join('、')} 不在 0–${n - 1} 内，已忽略`)
  const frames = want.slice(0, CUSTOM_LIMITS.previewFrames)
  if (want.length > frames.length) warnings.push(`一次最多预览 ${CUSTOM_LIMITS.previewFrames} 帧，已截断`)
  const shots: { frame: number; path: string }[] = []
  try {
    const a = await assembleCustom(c, params, i.env, join(i.outDir, 'page'))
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
  const a = await assembleCustom(c, i.params, i.env, join(i.dir, 'page'))
  await checkCustom(c, a, i.env, probeFrames(c.manifest.durationFrames))
  const seq = join(i.dir, 'seq')
  await rm(seq, { recursive: true, force: true })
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
  if (!i.keepFrames) await rm(seq, { recursive: true, force: true })
  return { file, frames: n, ms: Math.round(performance.now() - t0) }
}
