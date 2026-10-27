/**
 * 自定义层渲染（docs/AGENT-DRIVEN-CREATION.md §3.3–§3.5）：
 * - 拼装：页面 + assets 写到渲染目录（不再回读工作区），经 rk-layer: 协议只伺服这个目录 + 字体（不用 file:）；
 * - 确定性自检：抽首 / 中 / 尾 + 均匀 8 帧 + 按层 hash 定种子挑 4 帧（限时，超时后只保证首中尾），窗口 A 顺序、新窗口 B 倒序，逐像素比较（必须完全相同）；
 *   不一致时给每帧的像素差异比例 / 差异范围 / 两次截图路径，并在同一窗口重渲一次做定性；同时判「全透明」；
 * - 正式渲染：分批、每批开头一张空白帧（同 render.ts）、每帧 ≤ 2 秒、整层 ≤ max(60 秒, 帧数 × 0.5 秒)，PNG 序列 → 透明层；
 * - 预览：只渲指定的几帧 + 自检，失败返回 { ok: false, report }（不抛异常，免得智能体改三版就被连续失败刹车）。
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { CUSTOM_LIMITS, CustomLayerError, assertInside, customHash, safeRmDir, type CustomReport, type CustomStage, type FrameDiffEvidence, type LoadedCustom } from './custom'
import { customPageHtml, whereInMain } from './custom-page'
import { LAYER_EXT, alphaEncodeArgs, runFfmpeg, type LayerCodec } from './ffmpeg'
import type { CustomStep, CustomSurface, RenderHost } from './host'
import { boxRegion, pngDiff, pngFullyTransparent, type PngDiff } from './png'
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
  const stage = (/\bRangeError\b/.test(step.message) && /allocation|out of memory|heap/i.test(step.message) ? 'memory'
    : (step.stage === 'frame' || step.stage === 'setup' || step.stage === 'load') && (/不允许创建/.test(step.message) || (blocked.length && /图片|fetch|网络/.test(step.message))) ? 'blocked' : step.stage) as CustomStage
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
  /** 不一致时两次截图写到哪里（默认渲染目录旁的 nondeterministic/） */
  evidenceDir?: string
}

/** 两次截图是否一致：先比字节，字节不同再逐像素比（同样的像素换个 PNG 编码参数字节就不同，那不是渲染差异）；判定仍是「像素完全相同」，没有容差 */
function samePixels(x: Buffer, y: Buffer): { same: boolean; diff?: PngDiff } {
  if (x.equals(y)) return { same: true }
  const diff = pngDiff(x, y)
  if (!diff) return { same: false } // 读不了的 PNG 格式：退回字节比较
  return { same: diff.changed === 0, diff }
}

const pct = (r: number) => (r === 0 ? '0%' : r >= 0.001 ? `${(r * 100).toFixed(2)}%` : `${(r * 100).toPrecision(2)}%`)

/** 一帧证据的中文摘要（报错 message 用） */
export function evidenceText(e: FrameDiffEvidence): string {
  const px = e.ratio === undefined ? '像素差异未知（PNG 格式无法逐像素比较，只比了字节）'
    : `像素差异 ${pct(e.ratio)}（${e.changedPixels} / ${e.totalPixels} 像素，最大通道差 ${e.maxDelta}${e.box ? `，差异范围 x=${e.box.x} y=${e.box.y} ${e.box.w}×${e.box.h}，在画面${e.region}` : ''}）`
  const rep = e.repeat === 'changed' ? `；同一窗口紧接着重渲这一帧又变了（${e.b2}）` : e.repeat === 'stable' ? '；同一窗口紧接着重渲这一帧结果不变' : ''
  return `第 ${e.frame} 帧 ${px}，截图 A=${e.a} B=${e.b}${rep}`
}

/**
 * 不一致的定性（docs/AGENT-DRIVEN-CREATION.md「自定义层确定性自检：不一致从哪来」）：
 * - 同一窗口连着渲两次同一帧都不一样 → __frame 每调一次就累积一次状态（模块级计数器、不清空的 canvas、不断 append 的元素），一定是脚本的问题；
 * - 同一窗口重渲稳定、但和顺序渲的窗口 A 不同 → 画面取决于之前渲过哪些帧（记住了上一帧 / 第一次到达某帧时的值、按需创建后不复位），
 *   或画进 canvas 的图片没挂进 DOM、没等加载完；
 * - 只有零星像素、最大通道差 ≤ 2 → 像抗锯齿 / 局部重绘抖动（宿主侧），仍判失败，但提示把截图交给开发者。
 */
export function nondeterministicHint(ev: FrameDiffEvidence[]): string {
  const base = hintFor('nondeterministic', '')
  if (ev.some((e) => e.repeat === 'changed')) return `同一窗口里连着渲两次同一帧结果都不同：__frame 每被调用一次就改变一次状态（模块级计数器 / 累加变量、没 clearRect 的 canvas、每帧 append 新元素）。改成每帧只由 f 算出画面：canvas 先 clearRect，元素在 __setup 建好、__frame 只改属性。${base}`
  if (ev.length && ev.every((e) => e.maxDelta !== undefined && e.maxDelta <= 2 && (e.ratio ?? 1) < 0.001)) return `只差零星几个像素、每个通道最多差 ${Math.max(...ev.map((e) => e.maxDelta ?? 0))}：像抗锯齿 / 局部重绘抖动，可能不是脚本的问题——把报告里的两张截图交给开发者；同时检查是否有亚像素位移（transform 的小数）叠加阴影 / 模糊。`
  return `画面取决于之前渲过哪些帧（顺序渲和倒序渲结果不同，但同一窗口重渲稳定）：__frame 里不要记「上一帧」「第一次到达某帧」的值，不要按需创建元素后不复位；画进 canvas 的图片要在 __setup 里建好并挂进 DOM（或等它 decode 完）。对照报告里两张截图的差异范围找对应元素。${base}`
}

/**
 * 确定性自检 + 全透明判定：窗口 A 顺序渲「要保存的帧 ∪ 抽样帧」、新窗口 B 倒序渲抽样帧（每帧前一张空白帧），两次截图的像素必须完全相同。
 * 不一致时：在窗口 B 里紧接着再渲一次这一帧（定性用），把 A / B 两张截图写到 evidenceDir（f<帧>-a.png / f<帧>-b.png），
 * 报告里给每帧的像素差异比例、最大通道差、差异范围与截图路径。抽样帧数与「完全相同」的判定都不放宽。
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
  const probes = probeFrames(n, c.hash)
  const probeSet = new Set(probes)
  const pngA = new Map<number, Buffer>()
  const pngB = new Map<number, Buffer>()
  const diffs = new Map<number, { diff?: PngDiff; again?: Buffer }>()
  // 窗口 A：顺序渲，保存抽样帧的截图
  {
    const s = await openReady(c, a, env)
    try {
      for (const f of [...new Set([...keep, ...probes])].sort((x, y) => x - y)) {
        if (!core.has(f) && !keepSet.has(f) && now() - t0 > budget / 2) continue
        await s.blank()
        const png = await shot(c, a, s, f)
        out.set(f, png)
        if (probeSet.has(f)) pngA.set(f, png)
        if (keepSet.has(f)) await onShot?.(f, png)
      }
    } finally {
      await s.close().catch(() => {})
    }
  }
  // 窗口 B：新窗口倒序渲；不一致的帧紧接着在同一窗口再渲一次（区分「每调一次就变」与「取决于渲染顺序」）
  {
    const s = await openReady(c, a, env)
    try {
      for (const f of probes.filter((x) => pngA.has(x)).reverse()) {
        if (!core.has(f) && now() - t0 > budget) continue
        await s.blank()
        const png = await shot(c, a, s, f)
        pngB.set(f, png)
        const cmp = samePixels(pngA.get(f)!, png)
        if (cmp.same) continue
        await s.blank()
        diffs.set(f, { diff: cmp.diff, again: await shot(c, a, s, f) })
      }
    } finally {
      await s.close().catch(() => {})
    }
  }
  const compared = probes.filter((f) => pngA.has(f) && pngB.has(f))
  const bad = compared.filter((f) => diffs.has(f))
  if (bad.length) {
    const dir = o.evidenceDir ?? join(dirname(a.dir), 'nondeterministic')
    await safeRmDir(dir, dirname(dir))
    await mkdir(dir, { recursive: true })
    const evidence: FrameDiffEvidence[] = []
    for (const f of bad) {
      const { diff, again } = diffs.get(f)!
      const e: FrameDiffEvidence = { frame: f, a: join(dir, `f${f}-a.png`), b: join(dir, `f${f}-b.png`) }
      await writeFile(e.a, pngA.get(f)!)
      await writeFile(e.b, pngB.get(f)!)
      if (diff) Object.assign(e, { ratio: diff.ratio, changedPixels: diff.changed, totalPixels: diff.total, maxDelta: diff.maxDelta, ...(diff.box ? { box: diff.box, region: boxRegion(diff.box, diff.width, diff.height) } : {}) })
      if (again) {
        if (samePixels(pngB.get(f)!, again).same) e.repeat = 'stable'
        else { e.repeat = 'changed'; e.b2 = join(dir, `f${f}-b2.png`); await writeFile(e.b2, again) }
      }
      evidence.push(e)
    }
    throw new CustomLayerError({
      layer: c.label, stage: 'nondeterministic', frames: bad, diffs: evidence,
      message: `第 ${bad.join('、')} 帧两次渲染结果不一致（窗口 A 顺序渲、新窗口 B 倒序渲，两边同尺寸 / 1 倍缩放 / 每帧前空白帧；共比了 ${compared.length} 帧）：${evidence.map(evidenceText).join('；')}`,
      hint: nondeterministicHint(evidence),
    })
  }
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
