/**
 * 时间线 → 动画层计划（纯函数）：把 ResolvedTimeline.events（整数帧）映射成组件实例，逐帧产出 HTML 快照。
 * 帧的内容只由「计划 + 帧号」决定：同一计划在任何进程、按任何顺序渲染，同一帧的 HTML 字符串完全一样（SPEC Q6）。
 */
import { createHash } from 'node:crypto'
import type { ResolvedEvent, ResolvedTimeline } from '@toolbox/plugin-clone'
import { COMPONENTS, buildCues, componentSfxEvents, iconFor, parseCounterText, rankingSfxEvents, type CaptionUnit, type RankingItem, type SfxEvent } from './components/index'
import { toHtml } from './html'
import { clone, isNum } from './params'
import { frameMs, makeStage, type ComponentId, type Instance, type Stage } from './types'

export const RENDER_KIT_VERSION = '0.1.0'

/** 叠放次序（大的在上） */
const Z: Record<ComponentId, number> = { progress: 10, ranking: 20, steps: 22, breakdown: 24, balance: 26, points: 28, chat: 29, stat: 27, quote: 25, deck: 23, sticker: 30, headline: 40, captions: 50, transition: 60 }

/** 模板组件名 → render-kit 组件；其余（broll / music / person / sfx …）不属于动画层 */
export const TEMPLATE_COMPONENT: Record<string, ComponentId | undefined> = {
  caption: 'captions', headline: 'headline', ranking: 'ranking', sticker: 'sticker', graphic: 'progress', transition: 'transition',
}

export interface LayerOptions {
  width?: number
  height?: number
  /** 字幕：false 关闭；对象 = 覆盖字幕参数 */
  captions?: boolean | Record<string, unknown>
  /** 按事件 id 覆盖组件参数 */
  params?: Record<string, Record<string, unknown>>
  /** 按组件覆盖默认参数 */
  defaults?: Partial<Record<ComponentId, Record<string, unknown>>>
  /** 全片看完进度条 */
  progressBar?: boolean
  /** 额外实例（审阅页手加的组件） */
  extra?: { id?: string; component: ComponentId; startFrame: number; endFrame: number; params?: Record<string, unknown> }[]
}

export interface LayerPlan {
  version: string
  width: number
  height: number
  fps: number
  totalFrames: number
  instances: Instance[]
  /** 音效事件（榜单揭晓 / 落位 + 模板 sfx 事件）：与画面共用同一张排期 */
  sfx: SfxEvent[]
  skipped: { event: string; component: string; reason: string }[]
  warnings: string[]
}

export class LayerError extends Error {
  constructor(readonly errors: string[]) {
    super(`动画层计划不能用：${errors.slice(0, 6).join('；')}${errors.length > 6 ? `（另有 ${errors.length - 6} 处）` : ''}`)
  }
}

// ---------- 模板 style → 组件参数 ----------

const Y_OF: Record<string, number> = { top: 0.18, upper: 0.26, center: 0.45, middle: 0.45, lower: 0.64, bottom: 0.72 }
const SIZE_OF: Record<string, number> = { s: 0.7, small: 0.7, 小: 0.7, m: 1, medium: 1, 中: 1, l: 1.25, large: 1.25, 大: 1.25, xl: 1.5, 特大: 1.5 }

function styleParams(component: ComponentId, style: Record<string, unknown> | undefined, base: number): Record<string, unknown> {
  if (!style) return {}
  const out: Record<string, any> = {}
  const box = Array.isArray(style.box) && style.box.length === 4 && style.box.every(isNum) ? (style.box as number[]) : null
  if (box) out.placement = { x: box[0] + box[2] / 2, y: box[1] + box[3] / 2, ...(component === 'headline' ? { width: Math.max(0.3, box[2]) } : {}), anchor: 'center' }
  else if (typeof style.position === 'string') {
    const pos = style.position.toLowerCase()
    const y = Object.entries(Y_OF).find(([k]) => pos.includes(k))?.[1] ?? (/上/.test(pos) ? 0.22 : /下/.test(pos) ? 0.7 : /中/.test(pos) ? 0.45 : undefined)
    if (y !== undefined) out.placement = { y }
  }
  const tier = typeof style.sizeTier === 'string' ? SIZE_OF[style.sizeTier.toLowerCase()] : undefined
  if (tier && component === 'headline') out.fontSize = Math.round(base * tier)
  if (tier && component === 'sticker') out.size = Math.round(base * tier)
  if (typeof style.color === 'string' && /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\))$/i.test(style.color)) out.color = style.color
  if (typeof style.motion === 'string') {
    const m = style.motion.toLowerCase()
    const pick = (list: string[]) => list.find((x) => m.includes(x))
    if (component === 'headline') { const v = pick(['pop', 'slam', 'rise', 'fade']); if (v) out.motion = { in: v } }
    if (component === 'sticker') { const v = pick(['pop', 'bounce', 'slide']); if (v) out.motion = { in: v } }
    if (component === 'transition') { const v = pick(['flash', 'wipe', 'circle', 'bars']); if (v) out.kind = v }
  }
  if (style.stroke === false && (component === 'headline')) out.stroke = 0
  return out
}

/** 深合并（参数对象，数组整体替换） */
function deep(a: Record<string, any>, b: Record<string, any> | undefined): Record<string, any> {
  if (!b) return a
  const out: Record<string, any> = { ...a }
  for (const [k, v] of Object.entries(b)) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k]) ? deep(out[k], v) : clone(v)
  }
  return out
}

/** 事件起点附近的语义标记（同槽位、起点最近、1 秒内） */
function markNear(t: ResolvedTimeline, e: ResolvedEvent) {
  let best: { startFrame: number; endFrame: number; units: [number, number] | null; slot: string } | undefined
  let d = Infinity
  for (const m of Object.values(t.marks ?? {})) {
    if (e.word && m.slot !== e.word.slot) continue
    const k = Math.abs(m.startFrame - e.startFrame)
    if (k < d && k <= t.fps) { d = k; best = m }
  }
  return best
}

/** 事件对应的那几个字（标记的显示单元；没有标记就取窗口开头 1 秒内念到的字） */
function spanText(t: ResolvedTimeline, e: ResolvedEvent): string {
  const m = markNear(t, e)
  if (m?.units) {
    const us = t.units.filter((u) => u.slot === m.slot && u.index >= m.units![0] && u.index <= m.units![1])
    if (us.length) return us.map((u) => u.show).join('')
  }
  const end = Math.min(e.endFrame, e.startFrame + t.fps)
  return t.units.filter((u) => u.endFrame > e.startFrame && u.startFrame < end).map((u) => u.show).join('')
}

const clean = (s: string) => s.replace(/[，。！？、；：,.!?;:…\s]+$/u, '').trim()

/**
 * 计划：事件 → 组件实例（参数已归一化、排期已算好）。errors 非空直接抛 LayerError（中文）。
 */
export function planLayer(timeline: ResolvedTimeline, o: LayerOptions = {}): LayerPlan {
  const width = Math.round(o.width ?? 1080)
  const height = Math.round(o.height ?? 1920)
  if (!(width >= 16 && height >= 16 && width <= 4096 && height <= 4096 && width % 2 === 0 && height % 2 === 0)) throw new LayerError([`画布尺寸 ${width}×${height} 不合法（16–4096 的偶数）`])
  const fps = timeline.fps
  const total = timeline.totalFrames
  if (!(fps > 0 && Number.isInteger(total) && total > 0)) throw new LayerError([`时间线为空（fps ${fps}，${total} 帧）`])
  const stage = makeStage(width, height, fps, total)
  const errors: string[] = []
  const warnings: string[] = [...(timeline.warnings ?? []).map((w) => `时间线：${w}`)]
  const skipped: LayerPlan['skipped'] = []
  const instances: Instance[] = []
  const sfx: SfxEvent[] = []

  const add = (id: string, component: ComponentId, start: number, end: number, raw: Record<string, unknown>, events?: string[]) => {
    const s = Math.max(0, Math.min(total, Math.round(start)))
    const e = Math.max(s, Math.min(total, Math.round(end)))
    if (e <= s) { warnings.push(`${id}：窗口为空，跳过`); return undefined }
    const params = deep(deep({}, o.defaults?.[component] as any), raw)
    const r = COMPONENTS[component].normalize(params, stage, [s, e])
    errors.push(...r.errors.map((x) => `${id}（${COMPONENTS[component].label}）：${x}`))
    warnings.push(...r.warnings.map((x) => `${id}（${COMPONENTS[component].label}）：${x}`))
    const inst: Instance = { id, component, startFrame: s, endFrame: e, z: Z[component], params: r.params, ...(events ? { events } : {}) }
    instances.push(inst)
    sfx.push(...componentSfxEvents(component, r.params, [s, e], id, stage))
    return inst
  }

  const events = [...(timeline.events ?? [])].sort((a, b) => a.startFrame - b.startFrame || a.id.localeCompare(b.id))
  const rankingGroups = new Map<string, ResolvedEvent[]>()
  const captionWindows: [number, number][] = []
  for (const e of events) {
    const component = TEMPLATE_COMPONENT[e.component]
    const own = o.params?.[e.id]
    if (e.component === 'sfx') {
      sfx.push({ frame: e.startFrame, kind: 'hit', source: e.id })
      continue
    }
    if (!component) { skipped.push({ event: e.id, component: e.component, reason: '不属于动画层（素材 / 音乐 / 人物在主轨，C5 合成接线）' }); continue }
    if (component === 'captions') { captionWindows.push([e.startFrame, e.endFrame]); continue }
    if (component === 'ranking') { rankingGroups.set(e.track, [...(rankingGroups.get(e.track) ?? []), e]); continue }
    if (component === 'headline') {
      const text = clean(e.text || spanText(timeline, e))
      add(e.id, 'headline', e.startFrame, e.endFrame, deep({ text, ...styleParams('headline', e.style, 132) }, own), [e.id])
    } else if (component === 'sticker') {
      const text = clean(e.text ?? '')
      add(e.id, 'sticker', e.startFrame, e.endFrame, deep({ text, icon: iconFor(`${text} ${e.serves}`), ...styleParams('sticker', e.style, 120) }, own), [e.id])
    } else if (component === 'progress') {
      const text = clean(e.text || spanText(timeline, e))
      const n = parseCounterText(text)
      const p = n ? { mode: 'counter', from: 0, to: n.value, decimals: n.decimals, prefix: n.prefix, suffix: n.suffix } : { mode: 'bar', bar: { y: 0.12 } }
      add(e.id, 'progress', e.startFrame, e.endFrame, deep({ ...p, ...styleParams('progress', e.style, 150) }, own), [e.id])
    } else if (component === 'transition') {
      const frames = Math.max(2, Math.round(Number((own as any)?.frames ?? o.defaults?.transition?.frames ?? 10)))
      const half = Math.floor(frames / 2)
      add(e.id, 'transition', e.startFrame - half, e.startFrame - half + frames, deep({ frames, ...styleParams('transition', e.style, 1) }, own), [e.id])
    }
  }

  // 榜单：同一轨的事件 = 一个榜单的逐条揭晓；揭晓窗口 = 念到这一条的那几个字（语义标记），没有标记就最多 1 秒
  for (const [track, list] of rankingGroups) {
    const own = Object.assign({}, ...list.map((e) => o.params?.[e.id] ?? {}))
    const outer: [number, number] = [list[0].startFrame, Math.max(...list.map((e) => e.endFrame))]
    const items: RankingItem[] = list.map((e, k) => {
      const m = markNear(timeline, e)
      const cap = e.startFrame + timeline.fps
      let end = Math.min(e.endFrame, m && m.endFrame > e.startFrame ? Math.max(m.endFrame, e.startFrame + 2) : cap)
      if (end - e.startFrame < 2 && e.endFrame - e.startFrame >= 2) end = e.startFrame + 2
      return { label: clean(e.text || spanText(timeline, e)) || `第 ${k + 1} 条`, rank: k + 1, window: [e.startFrame, end] }
    })
    const inst = add(`ranking-${track}`, 'ranking', outer[0], outer[1], deep({ items, outer }, own), list.map((e) => e.id))
    if (inst) sfx.push(...rankingSfxEvents(inst.params.schedule, inst.id))
  }

  // 字幕：贯穿全片（或模板 caption 事件的窗口）；槽位边界强制断块
  if (o.captions !== false && timeline.units?.length) {
    const units: CaptionUnit[] = timeline.units.map((u) => ({ text: u.show, startFrame: u.startFrame, endFrame: u.endFrame }))
    // 句读挂回前一个字（标记后紧跟标点时，clone 的显示单元会把「，」挂到后一个字上）；只动显示，不动时间
    for (let i = 1; i < units.length; i++) {
      const m = /^[，。！？、；：,.!?;:…）」』”]+/u.exec(units[i].text)
      if (m && m[0].length < units[i].text.length && timeline.units[i].slot === timeline.units[i - 1].slot) {
        units[i - 1].text += m[0]
        units[i].text = units[i].text.slice(m[0].length)
      }
    }
    const over = typeof o.captions === 'object' ? o.captions : {}
    const layout = deep(COMPONENTS.captions.defaults.layout, (deep(o.defaults?.captions ?? {}, over) as any).layout)
    const breaks = timeline.units.map((u, i) => (i > 0 && u.slot !== timeline.units[i - 1].slot ? i : -1)).filter((i) => i > 0)
    const cues = buildCues(units, { maxUnits: layout.maxUnitsPerLine * layout.maxLines, breaks })
    add('captions', 'captions', 0, total, deep({ units, cues, windows: captionWindows.length ? captionWindows : null }, over))
  }
  if (o.progressBar) add('progress-bar', 'progress', 0, total, deep({ mode: 'bar' }, o.params?.['progress-bar']))
  for (const [k, x] of (o.extra ?? []).entries()) {
    if (!COMPONENTS[x.component]) { errors.push(`extra[${k}]：没有组件 ${x.component}`); continue }
    add(x.id || `extra-${k + 1}`, x.component, x.startFrame, x.endFrame, x.params ?? {})
  }

  if (errors.length) throw new LayerError(errors)
  instances.sort((a, b) => a.z - b.z || a.startFrame - b.startFrame || a.id.localeCompare(b.id))
  sfx.sort((a, b) => a.frame - b.frame || a.source.localeCompare(b.source))
  return { version: RENDER_KIT_VERSION, width, height, fps, totalFrames: total, instances, sfx: sfx.filter((x) => x.frame >= 0 && x.frame < total), skipped, warnings: [...new Set(warnings)] }
}

// ---------- 逐帧 ----------

/**
 * 确定性守卫：组件求值期间 Date.now / Math.random / performance.now / fetch 一律抛错。
 * 组件是同步纯函数，守卫只在这一段同步代码里生效，不影响宿主别处。
 */
export function withDeterminismGuard<T>(fn: () => T): T {
  const g = globalThis as any
  const saved = { now: Date.now, random: Math.random, perf: g.performance?.now, fetch: g.fetch }
  const no = (name: string) => () => { throw new Error(`render-kit 组件不允许调用 ${name}（只能由帧号驱动）`) }
  Date.now = no('Date.now')
  Math.random = no('Math.random')
  if (g.performance) g.performance.now = no('performance.now')
  g.fetch = no('fetch')
  try {
    return fn()
  } finally {
    Date.now = saved.now
    Math.random = saved.random
    if (g.performance) g.performance.now = saved.perf
    g.fetch = saved.fetch
  }
}

/** 第 f 帧的 HTML（空串 = 这一帧全透明） */
export function frameHtml(plan: LayerPlan, frame: number, stage: Stage = makeStage(plan.width, plan.height, plan.fps, plan.totalFrames)): string {
  return withDeterminismGuard(() => {
    let out = ''
    for (const inst of plan.instances) {
      if (frame < inst.startFrame || frame >= inst.endFrame) continue
      const node = COMPONENTS[inst.component].renderFrame(inst.params, frameMs(frame, plan.fps), { frame, stage, startFrame: inst.startFrame, endFrame: inst.endFrame })
      if (node) out += `<div class="rk-layer" data-id="${inst.id}" style="z-index:${inst.z}">${toHtml(node)}</div>`
    }
    return out
  })
}

/** 构建 id：计划内容的哈希（同一计划 = 同一 id，可复用 / 比对） */
export function planId(plan: LayerPlan): string {
  return createHash('sha1').update(JSON.stringify({ v: plan.version, w: plan.width, h: plan.height, fps: plan.fps, n: plan.totalFrames, i: plan.instances })).digest('hex').slice(0, 12)
}

/** 全部帧的 HTML 与去重：相同内容只截一次（静止的榜单 / 空白帧很多） */
export function frameTable(plan: LayerPlan): { unique: string[]; index: number[] } {
  const stage = makeStage(plan.width, plan.height, plan.fps, plan.totalFrames)
  const seen = new Map<string, number>()
  const unique: string[] = []
  const index: number[] = []
  for (let f = 0; f < plan.totalFrames; f++) {
    const html = frameHtml(plan, f, stage)
    let k = seen.get(html)
    if (k === undefined) { k = unique.length; unique.push(html); seen.set(html, k) }
    index.push(k)
  }
  return { unique, index }
}
