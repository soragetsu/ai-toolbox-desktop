/**
 * 出片自检（TASK-EDITOR-OWNERSHIP §2.3）：成片出来后跑三项检查 + 元素对账，结果写成一段步骤 note，不达标必须写原因（不静默）。
 *   ① 时长与目标时长偏差 ≤ 10%
 *   ② 无长黑帧（> 1.5s 的全黑段 = 0；ffmpeg blackdetect，参数走 spawn 数组，不经 shell）
 *   ③ 有字幕事件时：成片字幕条数 ≥ caption 事件数的 60%
 *   + 元素对账：读片里的 graphic / broll / person 事件，每条要么有对应元素，要么写明缺失原因；
 *     除非本次生效指令（P0）就要求只用文字，否则「只出一层文字」判不达标。
 * 本模块不决定画面怎么画（那是剪辑师的事），只核对与留痕。
 */
import { spawn } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'
import { ffprobeFrom, probeMedia } from '@toolbox/plugin-editor'
import type { PluginContext } from '@toolbox/plugin-sdk'
import { loadTemplate, TEMPLATE_FILE, type Template } from './template'
import { hypitInputFrom } from './hypit/tool'

export const SELFCHECK_FILE = 'selfcheck.json'
export const DURATION_TOLERANCE = 0.1
export const BLACK_MIN_SEC = 1.5
export const CAPTION_RATIO = 0.6
/** 读片里需要画出 / 安排对应元素的视觉事件 */
export const VISUAL_KINDS = ['graphic', 'broll', 'person'] as const
/** 只算「文字层」的元素种类；其余（色卡 / 圆框 / 卡片 / 箭头 / 图片 / 实拍 …）都算非文字图形元素 */
export const TEXT_KINDS = new Set(['caption', 'captions', 'subtitle', 'headline', 'sticker', 'text', 'title', '字幕', '大字', '贴纸', '文字'])

export type DirectiveLevel = 'P0' | 'P1' | 'P2'
export interface Directive {
  /** P0 用户指令 / P1 读片证据 / P2 默认 */
  level: DirectiveLevel
  /** 本次生效的指令（P0 写老板原话；P1 / P2 写所依据的读片结论或「无指令、无明确元素」） */
  text: string
  /** 为什么这样取 */
  why?: string
  /** P0 指令明确要求只用文字（如「只做文字」）：此时只有文字层不算违规 */
  textOnly?: boolean
}
export interface PlacedElement {
  /** 对应的读片事件 id（没有对应事件的装饰元素可不填） */
  event?: string
  /** 元素种类：color-card / circle / card / arrow / image / broll / person / caption / headline … */
  kind: string
  desc?: string
}
export interface MissingElement { event: string; reason: string }

export interface CheckItem { id: 'duration' | 'black' | 'captions' | 'elements'; name: string; passed: boolean; detail: string; reason?: string }
export interface SelfCheckReport { passed: boolean; directive?: Directive; checks: CheckItem[]; elements: PlacedElement[]; note: string }

const normKind = (s: string | undefined) => (s ?? '').toLowerCase().replace(/^(sys|text)-/, '').trim()
export const isTextKind = (k: string) => TEXT_KINDS.has(normKind(k))
const pct = (x: number) => `${Math.round(x * 100)}%`
const sec = (ms: number) => `${(ms / 1000).toFixed(1)}s`

/** ① 时长 */
export function checkDuration(actualMs: number, targetMs: number | undefined, tolerance = DURATION_TOLERANCE): CheckItem {
  if (!targetMs || !(targetMs > 0)) return { id: 'duration', name: '时长', passed: false, detail: `成片 ${sec(actualMs)}，没有目标时长`, reason: '缺目标时长（没给 targetMs / 时间线 / 模板），无法判定偏差' }
  const dev = Math.abs(actualMs - targetMs) / targetMs
  const detail = `成片 ${sec(actualMs)} / 目标 ${sec(targetMs)}，偏差 ${pct(dev)}`
  if (dev <= tolerance) return { id: 'duration', name: '时长', passed: true, detail }
  return {
    id: 'duration', name: '时长', passed: false, detail,
    reason: `偏差 ${pct(dev)} 超过 ${pct(tolerance)}：成片${actualMs > targetMs ? '偏长' : '偏短'} ${sec(Math.abs(actualMs - targetMs))}，请核对配音时长 / 槽位估时是否与目标时间线一致`,
  }
}

export interface BlackSegment { start: number; end: number; duration: number }
/** 解析 ffmpeg blackdetect 的 stderr */
export function parseBlackdetect(stderr: string): BlackSegment[] {
  const out: BlackSegment[] = []
  for (const m of stderr.matchAll(/black_start:\s*([\d.]+)\s+black_end:\s*([\d.]+)\s+black_duration:\s*([\d.]+)/g)) {
    out.push({ start: Number(m[1]), end: Number(m[2]), duration: Number(m[3]) })
  }
  return out
}

/** ② 长黑帧 */
export function checkBlack(segments: BlackSegment[] | undefined, minSec = BLACK_MIN_SEC): CheckItem {
  if (!segments) return { id: 'black', name: '黑帧', passed: false, detail: '未检测', reason: '黑帧检测没跑成（FFmpeg 不可用或读不了成片）' }
  const long = segments.filter((s) => s.duration > minSec)
  if (!long.length) return { id: 'black', name: '黑帧', passed: true, detail: `> ${minSec}s 的全黑段 0 处` }
  return {
    id: 'black', name: '黑帧', passed: false, detail: `> ${minSec}s 的全黑段 ${long.length} 处`,
    reason: `长黑帧：${long.slice(0, 4).map((s) => `${s.start.toFixed(1)}–${s.end.toFixed(1)}s`).join('、')}，多半是主轨缺素材或图层没覆盖到这段`,
  }
}

/** ③ 字幕条数 */
export function checkCaptions(placed: number | undefined, captionEvents: number, ratio = CAPTION_RATIO): CheckItem {
  if (captionEvents <= 0) return { id: 'captions', name: '字幕', passed: true, detail: '读片没有字幕事件，不要求' }
  const need = Math.ceil(captionEvents * ratio)
  if (placed === undefined) return { id: 'captions', name: '字幕', passed: false, detail: `读片字幕事件 ${captionEvents} 条，成片条数未知`, reason: '没给成片字幕条数（captions 传数字、.srt 或 .svml 路径），无法判定' }
  const detail = `成片字幕 ${placed} 条 / 字幕事件 ${captionEvents} 条（至少 ${need}）`
  if (placed >= need) return { id: 'captions', name: '字幕', passed: true, detail }
  return { id: 'captions', name: '字幕', passed: false, detail, reason: `字幕只有 ${placed} 条，不到字幕事件的 ${pct(ratio)}，请检查字幕是否被关掉或时间窗过少` }
}

const visualOf = (e: { system?: string; component?: string }) => {
  const k = [normKind(e.component), normKind(e.system)].find((x) => (VISUAL_KINDS as readonly string[]).includes(x))
  return k as (typeof VISUAL_KINDS)[number] | undefined
}
export const visualEvents = (events: { id: string; system?: string; component?: string }[]) =>
  events.flatMap((e) => { const kind = visualOf(e); return kind ? [{ id: e.id, kind }] : [] })
export const captionEventCount = (events: { system?: string; component?: string }[]) =>
  events.filter((e) => [normKind(e.component), normKind(e.system)].some((k) => k === 'caption' || k === 'captions')).length

/** 元素对账：每条 graphic / broll / person 事件要有对应元素或缺失说明；非 P0 只文字时不许只出一层文字 */
export function checkElements(events: { id: string; system?: string; component?: string }[], elements: PlacedElement[] = [], missing: MissingElement[] = [], directive?: Directive): CheckItem {
  const visual = visualEvents(events)
  const covered = new Set(elements.filter((x) => x.event && !isTextKind(x.kind)).map((x) => x.event!))
  const explained = new Map(missing.filter((m) => m.event && m.reason?.trim()).map((m) => [m.event, m.reason.trim()]))
  const graphic = elements.filter((x) => !isTextKind(x.kind))
  const kinds = [...new Set(graphic.map((x) => normKind(x.kind)))]
  const textOnly = directive?.level === 'P0' && directive.textOnly === true
  const uncovered = visual.filter((v) => !covered.has(v.id))
  const silent = textOnly ? [] : uncovered.filter((v) => !explained.has(v.id))
  const parts = [`读片视觉事件 ${visual.length} 条（graphic/broll/person），已对应 ${visual.length - uncovered.length} 条`, `非文字元素 ${graphic.length} 个${kinds.length ? `（${kinds.join(' / ')}）` : ''}`]
  const reasons: string[] = []
  if (textOnly && uncovered.length) parts.push(`按 P0 指令「${directive!.text}」只用文字，${uncovered.length} 条视觉事件不画`)
  for (const v of uncovered) if (explained.has(v.id)) reasons.push(`${v.id}（${v.kind}）未画：${explained.get(v.id)}`)
  if (silent.length) reasons.push(`${silent.map((v) => `${v.id}（${v.kind}）`).join('、')} 没有对应元素，也没写缺失原因`)
  if (!textOnly && visual.length && !graphic.length) reasons.push('读片有 graphic / broll / person 事件，成片却只有一层文字（只有 P0 指令要求只用文字时才允许）')
  const passed = silent.length === 0 && (textOnly || !visual.length || graphic.length > 0)
  return { id: 'elements', name: '元素', passed, detail: parts.join('；'), ...(reasons.length ? { reason: reasons.join('；') } : {}) }
}

/** 汇总成一段步骤 note：第一行是生效指令（P0/P1/P2 + 理由），再列各项自检与不达标原因 */
export function formatSelfCheckNote(r: Omit<SelfCheckReport, 'note'>): string {
  const d = r.directive
  const L: string[] = []
  L.push(d ? `生效指令（${d.level}）：${d.text}${d.why ? `；为什么这样取：${d.why}` : ''}` : '生效指令：未写明（请按 P0 用户指令 > P1 读片证据 > P2 默认 补上）')
  L.push(`自检${r.passed ? '通过' : '不达标'}：` + r.checks.map((c) => `${c.name}${c.passed ? '✓' : '✗'} ${c.detail}`).join('｜'))
  for (const c of r.checks) if (c.reason) L.push(`${c.passed ? '说明' : '原因'}·${c.name}：${c.reason}`)
  if (r.elements.length) L.push('元素清单：' + r.elements.map((x) => `${x.kind}${x.desc ? `「${x.desc}」` : ''}${x.event ? `←${x.event}` : ''}`).join('，'))
  return L.join('\n')
}

export function buildSelfCheckReport(o: {
  actualMs: number; targetMs?: number; black?: BlackSegment[]; captions?: number
  events: { id: string; system?: string; component?: string }[]
  elements?: PlacedElement[]; missing?: MissingElement[]; directive?: Directive
}): SelfCheckReport {
  const checks = [
    checkDuration(o.actualMs, o.targetMs),
    checkBlack(o.black),
    checkCaptions(o.captions, captionEventCount(o.events)),
    checkElements(o.events, o.elements, o.missing, o.directive),
  ]
  const base = { passed: checks.every((c) => c.passed) && !!o.directive?.text, directive: o.directive, checks, elements: o.elements ?? [] }
  return { ...base, note: formatSelfCheckNote(base) }
}

/** 字幕条数：数字原样；.srt 数块；.svml 数 st-caption 的实例 */
export async function countCaptions(v: unknown): Promise<number | undefined> {
  if (typeof v === 'number' && Number.isFinite(v)) return Math.max(0, Math.floor(v))
  if (typeof v !== 'string' || !v.trim()) return undefined
  if (/^\d+$/.test(v.trim())) return Number(v.trim())
  const text = await readFile(v.trim(), 'utf8')
  const ext = extname(v.trim()).toLowerCase()
  if (ext === '.srt') return text.split(/\r?\n\s*\r?\n/).filter((b) => /-->/.test(b)).length
  if (ext === '.svml') return (text.replace(/<!--[\s\S]*?-->/g, '').match(/style=\{st-caption\}/g) ?? []).length
  return undefined
}

/** blackdetect：参数数组直接给 spawn，不拼 shell（Windows 引号 / 中文路径） */
export function detectBlack(ffmpeg: string, video: string, minSec = BLACK_MIN_SEC): Promise<BlackSegment[]> {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpeg, ['-hide_banner', '-nostats', '-i', video, '-vf', `blackdetect=d=${minSec}:pix_th=0.10`, '-an', '-f', 'null', '-'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    p.stderr.on('data', (d) => { err = (err + d).slice(-200_000) })
    p.on('error', reject)
    p.on('close', (code) => (code === 0 ? resolve(parseBlackdetect(err)) : reject(new Error(`ffmpeg 退出码 ${code}`))))
  })
}

export interface SelfCheckInput {
  /** 成片 mp4 */
  video: string
  /** 目标时长（毫秒）；不给就用 timeline，再不给按模板槽位估 */
  targetMs?: number
  taskId?: string
  template?: unknown
  timeline?: unknown
  /** 成片字幕条数：数字，或 .srt / film.svml 路径 */
  captions?: number | string
  directive?: Directive
  elements?: PlacedElement[]
  missing?: MissingElement[]
}
export type SelfCheckResult = SelfCheckReport & { ok: true; file: string } | { ok: false; error: string }

async function jsonOf(v: unknown): Promise<unknown> {
  if (typeof v !== 'string') return v
  const t = v.trim()
  return JSON.parse(t.startsWith('{') ? t : await readFile(t, 'utf8'))
}

export async function runSelfCheck(i: SelfCheckInput, ctx: PluginContext): Promise<SelfCheckResult> {
  try {
    if (typeof i?.video !== 'string' || !i.video.trim()) return { ok: false, error: '请给 video（成片路径）' }
    const video = i.video.trim()
    const ffmpeg = ctx.settings.ffmpegPath || 'ffmpeg'
    const info = await probeMedia(video, ctx.settings.ffprobePath || ffprobeFrom(ffmpeg))
    const id = typeof i.taskId === 'string' && /^[\w-]{1,64}$/.test(i.taskId) ? i.taskId : ''
    const tplRaw = i.template ?? (id ? join(ctx.dataDir, 'assets', id, TEMPLATE_FILE) : undefined)
    let template: Template | undefined
    try { template = tplRaw ? loadTemplate(await jsonOf(tplRaw)) : undefined } catch { template = undefined }
    const timeline = i.timeline ? (await jsonOf(i.timeline)) as { durationMs?: number; totalFrames?: number; fps?: number } : undefined
    let targetMs = typeof i.targetMs === 'number' && i.targetMs > 0 ? i.targetMs : undefined
    if (!targetMs && timeline) targetMs = timeline.durationMs || (timeline.totalFrames && timeline.fps ? (timeline.totalFrames * 1000) / timeline.fps : undefined)
    if (!targetMs && template) { const h = hypitInputFrom(template); targetMs = (h.durationFrames * 1000) / h.fps }
    let black: BlackSegment[] | undefined
    try { black = await detectBlack(ffmpeg, video) } catch (e: any) { ctx.log('[selfcheck] blackdetect 失败', String(e?.message ?? e).slice(0, 200)) }
    const report = buildSelfCheckReport({
      actualMs: info.duration * 1000, targetMs, black, captions: await countCaptions(i.captions).catch(() => undefined),
      events: template?.events ?? [], elements: Array.isArray(i.elements) ? i.elements : [], missing: Array.isArray(i.missing) ? i.missing : [], directive: i.directive,
    })
    const file = join(dirname(video), SELFCHECK_FILE)
    await writeFile(file, JSON.stringify({ video, at: new Date().toISOString(), ...report }, null, 2))
    return { ok: true, file, ...report }
  } catch (e: any) {
    return { ok: false, error: String(e?.message ?? e) }
  }
}
