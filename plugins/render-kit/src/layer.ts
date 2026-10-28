/**
 * 时间线 → 动画层计划（纯函数）：把 ResolvedTimeline.events（整数帧）映射成组件实例，逐帧产出 HTML 快照。
 * 帧的内容只由「计划 + 帧号」决定：同一计划在任何进程、按任何顺序渲染，同一帧的 HTML 字符串完全一样（SPEC Q6）。
 */
import { createHash } from 'node:crypto'
import type { ResolvedEvent, ResolvedTimeline } from '@toolbox/plugin-clone'
import { COMPONENTS, COMPONENT_IDS, buildCues, iconFor, parseCounterText, rankingSfxEvents, type CaptionUnit, type RankingItem, type SfxEvent } from './components/index'
import { toHtml } from './html'
import { applyEventMotion } from './motion'
import { clone, isNum } from './params'
import { CUSTOM_LIMITS, checkParams, customHash, loadCustomLayer, validCustomId, type LoadedCustom } from './custom'
import { frameMs, makeStage, type ComponentId, type Instance, type Stage } from './types'

export const RENDER_KIT_VERSION = '0.1.0'

/** 叠放次序（大的在上） */
const Z: Record<ComponentId, number> = { progress: 10, ranking: 20, steps: 22, breakdown: 24, balance: 26, points: 28, chat: 29, stat: 27, quote: 25, compare: 23, sticker: 30, headline: 40, captions: 50, transition: 60 }

/** 别名 → 组件（模板里常见的叫法） */
const COMPONENT_ALIAS: Record<string, ComponentId> = { caption: 'captions', graphic: 'progress', chart: 'stat', list: 'points', flow: 'steps', dialog: 'chat' }

/** 模板组件名 → render-kit 组件：全部组件 id 本身 + 别名；其余（broll / music / person / sfx …）不属于动画层 */
export const TEMPLATE_COMPONENT: Record<string, ComponentId | undefined> = {
  ...(Object.fromEntries(COMPONENT_IDS.map((id) => [id, id])) as Record<string, ComponentId>),
  ...COMPONENT_ALIAS,
}

/** 合法但不在动画层的组件名（素材 / 音乐 / 人物 / 其他；sfx 另有音效通道） */
const NON_LAYER = ['broll', 'music', 'person', 'other', 'sfx']

/** 自定义层（智能体写的 HTML/JS，见 custom.ts）：motion / overlay-ui（读片识别出的小动效 / 片内界面）也走这里 */
export const CUSTOM_COMPONENTS = ['custom', 'motion', 'overlay-ui'] as const
/** 自定义层默认叠在字幕（z=50）下面 */
export const CUSTOM_Z = 40

/** 一个自定义层实例：dir 是工作区里的目录（加载 / 校验在 prepareCustoms，计划阶段只排窗口） */
export interface CustomInstance {
  id: string
  dir: string
  startFrame: number
  /** 不含；没给时 = startFrame + layer.json 的 durationFrames（prepareCustoms 填上） */
  endFrame?: number
  z: number
  params: Record<string, unknown>
  events?: string[]
  /** 源码 + 资源 + params 的哈希（prepareCustoms 填上，planId 用它） */
  hash?: string
}

/** render.layer / clone.build 的 layer.custom：直接指定一个自定义层（at = 模板事件 id，取它的窗口） */
export interface CustomSpec {
  id?: string
  dir: string
  startFrame?: number
  at?: string
  endFrame?: number
  z?: number
  params?: Record<string, unknown>
}

/** 整场组件：文字从 params 来（模板事件 params / LayerOptions.params），缺了按事件文字推导；推不出来的必须给 params */
const SCENE: ComponentId[] = ['steps', 'breakdown', 'balance', 'points', 'chat', 'stat', 'quote', 'compare']
const NEEDS_PARAMS: Partial<Record<ComponentId, string>> = {
  chat: '{"messages":["怎么做才对？","先看数据，再下结论"]}',
  balance: '{"left":"方案A","right":"方案B","win":"right"}',
  breakdown: '{"concept":"增长","parts":["流量","转化","留存"],"conclusion":"三个环节缺一不可"}',
  compare: '{"left":"手工|耗时","right":"自动化|省心","labels":"之前|之后","winner":"right"}',
}

function editDistance(a: string, b: string): number {
  const m = [...a]
  const n = [...b]
  let prev = Array.from({ length: n.length + 1 }, (_, j) => j)
  for (let i = 1; i <= m.length; i++) {
    const cur = [i]
    for (let j = 1; j <= n.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (m[i - 1] === n[j - 1] ? 0 : 1))
    prev = cur
  }
  return prev[n.length]
}

/** 事件 text 按中文逗号 / 顿号 / 分号拆成条目（保留「|」，它是主词|小注的分隔） */
const splitItems = (text: string) => text.split(/[，、；;,]/).map((x) => clean(x)).filter(Boolean)

/** 整场组件从事件文字推导参数（params 优先，推导只补缺） */
function deriveScene(component: ComponentId, text: string): Record<string, unknown> {
  if (!text) return {}
  if (component === 'points') return { items: splitItems(text) }
  if (component === 'steps') return { steps: splitItems(text) }
  if (component === 'stat') return { items: [text] }
  if (component === 'quote') return { text }
  return {}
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
  /** 自定义层（工作区里的目录，契约见 render.templates） */
  custom?: CustomSpec[]
}

export interface LayerPlan {
  version: string
  width: number
  height: number
  fps: number
  totalFrames: number
  instances: Instance[]
  /** 自定义层（单独渲成透明层，按 z 叠进成片） */
  customs: CustomInstance[]
  /** 音效事件（榜单揭晓 / 落位 + 模板 sfx 事件）：与画面共用同一张排期 */
  sfx: SfxEvent[]
  skipped: { event: string; component: string; reason: string }[]
  /** 动画层不认识的 component 名（拼错 / 乱写）：已进 warnings，这里给结构化版本 */
  unknownComponents: { event: string; component: string; suggest: string[] }[]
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

const STYLE_KEYS = ['position', 'sizeTier', 'color', 'motion', 'box', 'stroke']

function styleParams(component: ComponentId, style: Record<string, unknown> | undefined, base: number, warn: (m: string) => void = () => {}): Record<string, unknown> {
  if (!style) return {}
  for (const k of Object.keys(style)) if (!STYLE_KEYS.includes(k)) warn(`style.${k} 不认识，已忽略（可用：${STYLE_KEYS.join('、')}）`)
  const out: Record<string, any> = {}
  const box = Array.isArray(style.box) && style.box.length === 4 && style.box.every(isNum) ? (style.box as number[]) : null
  if (box) out.placement = { x: box[0] + box[2] / 2, y: box[1] + box[3] / 2, ...(component === 'headline' ? { width: Math.max(0.3, box[2]) } : {}), anchor: 'center' }
  else if (typeof style.position === 'string') {
    const pos = style.position.toLowerCase()
    const y = Object.entries(Y_OF).find(([k]) => pos.includes(k))?.[1] ?? (/上/.test(pos) ? 0.22 : /下/.test(pos) ? 0.7 : /中/.test(pos) ? 0.45 : undefined)
    if (y !== undefined) out.placement = { y }
    else warn(`style.position「${style.position}」不认识，已忽略（可用：${Object.keys(Y_OF).join('、')}，或写 box）`)
  } else if (style.position !== undefined) warn('style.position 要是字符串，已忽略')
  if (style.box !== undefined && !box) warn('style.box 要是 [x, y, w, h]（四个数），已忽略')
  const tier = typeof style.sizeTier === 'string' ? SIZE_OF[style.sizeTier.toLowerCase()] : undefined
  if (style.sizeTier !== undefined && !tier) warn(`style.sizeTier「${style.sizeTier}」不认识，已忽略（可用：s / m / l / xl）`)
  else if (tier && component !== 'headline' && component !== 'sticker') warn(`style.sizeTier 对 ${component} 不生效，已忽略`)
  if (tier && component === 'headline') out.fontSize = Math.round(base * tier)
  if (tier && component === 'sticker') out.size = Math.round(base * tier)
  if (typeof style.color === 'string' && /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\))$/i.test(style.color)) out.color = style.color
  else if (style.color !== undefined) warn(`style.color「${style.color}」不是 #rrggbb / rgb() 写法，已忽略`)
  if (typeof style.motion === 'string') {
    const m = style.motion.toLowerCase()
    const pick = (list: string[]) => list.find((x) => m.includes(x))
    if (component === 'headline') { const v = pick(['pop', 'slam', 'rise', 'fade']); if (v) out.motion = { in: v } }
    if (component === 'sticker') { const v = pick(['pop', 'bounce', 'slide']); if (v) out.motion = { in: v } }
    if (component === 'transition') { const v = pick(['flash', 'wipe', 'circle', 'bars']); if (v) out.kind = v }
    const supported = component === 'headline' ? ['pop', 'slam', 'rise', 'fade'] : component === 'sticker' ? ['pop', 'bounce', 'slide'] : component === 'transition' ? ['flash', 'wipe', 'circle', 'bars'] : null
    if (!supported) warn(`style.motion 对 ${component} 不生效，已忽略`)
    else if (!pick(supported)) warn(`style.motion「${style.motion}」不认识，已忽略（${component} 可用：${supported.join(' / ')}）`)
  } else if (style.motion !== undefined) warn('style.motion 要是字符串，已忽略')
  if (style.stroke === false && (component === 'headline')) out.stroke = 0
  else if (style.stroke !== undefined && component !== 'headline') warn(`style.stroke 对 ${component} 不生效，已忽略`)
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
  const unknownComponents: LayerPlan['unknownComponents'] = []
  const instances: Instance[] = []
  const customs: CustomInstance[] = []
  const sfx: SfxEvent[] = []

  /** 自定义层：params.dir 是目录，params.z 是叠放次序，其余原样作为 window.__params 的覆盖 */
  const addCustom = (id: string, raw: Record<string, unknown>, start: number, end: number | undefined, events?: string[]) => {
    const { dir, z, ...params } = raw as Record<string, any>
    if (typeof dir !== 'string' || !dir.trim()) return false
    // id 会拼进渲染目录（custom/<id>、custom-<id>.mov、input/custom/<id>）：事件 id 来自智能体给的时间线，必须先校验
    if (!validCustomId(id)) { errors.push(`事件 id「${String(id).slice(0, 60)}」不能用作自定义层：只能用字母、数字、_、-（1–40 个字符），不能含 .. / \\ 或盘符`); return true }
    if (z !== undefined && !(isNum(z) && z >= 0 && z <= 100)) { errors.push(`${id}（自定义层）：z 要是 0–100 的数（默认 ${CUSTOM_Z}，字幕是 50）`); return true }
    const s = Math.max(0, Math.min(total, Math.round(start)))
    const e = end === undefined ? undefined : Math.max(s, Math.min(total, Math.round(end)))
    if (s >= total || (e !== undefined && e <= s)) { warnings.push(`${id}（自定义层）：窗口为空，跳过`); return true }
    customs.push({ id, dir: dir.trim(), startFrame: s, ...(e !== undefined ? { endFrame: e } : {}), z: z ?? CUSTOM_Z, params, ...(events ? { events } : {}) })
    return true
  }

  const add = (id: string, component: ComponentId, start: number, end: number, raw: Record<string, unknown>, events?: string[], motion?: Instance['motion']) => {
    const s = Math.max(0, Math.min(total, Math.round(start)))
    const e = Math.max(s, Math.min(total, Math.round(end)))
    if (e <= s) { warnings.push(`${id}：窗口为空，跳过`); return undefined }
    const params = deep(deep({}, o.defaults?.[component] as any), raw)
    const r = COMPONENTS[component].normalize(params, stage, [s, e])
    errors.push(...r.errors.map((x) => `${id}（${COMPONENTS[component].label}）：${x}`))
    warnings.push(...r.warnings.map((x) => `${id}（${COMPONENTS[component].label}）：${x}`))
    const inst: Instance = { id, component, startFrame: s, endFrame: e, z: Z[component], params: r.params, ...(events ? { events } : {}), ...(motion ? { motion } : {}) }
    instances.push(inst)
    return inst
  }

  const events = [...(timeline.events ?? [])].sort((a, b) => a.startFrame - b.startFrame || a.id.localeCompare(b.id))
  const motionOf = (e: ResolvedEvent) => (e as ResolvedEvent & { motion?: Instance['motion'] }).motion
  const rankingGroups = new Map<string, ResolvedEvent[]>()
  const captionWindows: [number, number][] = []
  for (const e of events) {
    const component = TEMPLATE_COMPONENT[e.component]
    const own = deep(deep({}, e.params as any), o.params?.[e.id])
    const warnStyle = (m: string) => warnings.push(`${e.id}（${e.component}）：${m}`)
    if (e.component === 'sfx') {
      sfx.push({ frame: e.startFrame, kind: 'hit', source: e.id })
      continue
    }
    if ((CUSTOM_COMPONENTS as readonly string[]).includes(e.component)) {
      if (!addCustom(e.id, own, e.startFrame, e.endFrame, [e.id])) {
        const why = `事件 ${e.id}（${e.component}）需要一个自定义层才能渲染：在任务工作区写自定义层目录（layer.json + main.js，render.templates 有契约和示例），先 render.preview 预览，再把事件的 params.dir（或 layer.params["${e.id}"].dir）指向它；这次没有渲染`
        skipped.push({ event: e.id, component: e.component, reason: why })
        warnings.push(why)
      }
      continue
    }
    if (!component) {
      const name = e.component
      if (NON_LAYER.includes(name)) { skipped.push({ event: e.id, component: name, reason: '不属于动画层（素材 / 音乐 / 人物在主轨，C5 合成接线）' }); continue }
      const known = [...COMPONENT_IDS, ...Object.keys(COMPONENT_ALIAS), ...CUSTOM_COMPONENTS]
      const suggest = known.filter((k) => editDistance(k, name.toLowerCase()) <= 2)
      unknownComponents.push({ event: e.id, component: name, suggest })
      warnings.push(`事件 ${e.id} 的 component「${name}」动画层不认识，这个事件没有渲染${suggest.length ? `；是不是想写 ${suggest.join(' / ')}` : ''}。可用：${known.join('、')}；是素材 / 音乐 / 人物就写 broll / music / person`)
      continue
    }
    if (SCENE.includes(component)) {
      if (e.style && Object.keys(e.style).length) warnStyle(`style 对整场组件 ${component} 不生效，已忽略（版式由 params 控制）`)
      const hint = NEEDS_PARAMS[component]
      if (hint && !Object.keys(own).length && !Object.keys(o.defaults?.[component] ?? {}).length) {
        errors.push(`事件 ${e.id}（${component}）必须给 params（模板事件的 params，或 layer.params["${e.id}"]），例如 ${hint}`)
        continue
      }
      add(e.id, component, e.startFrame, e.endFrame, deep(deriveScene(component, clean(e.text || spanText(timeline, e))), own), [e.id], motionOf(e))
      continue
    }
    if (component === 'captions') { captionWindows.push([e.startFrame, e.endFrame]); continue }
    if (component === 'ranking') { rankingGroups.set(e.track, [...(rankingGroups.get(e.track) ?? []), e]); continue }
    if (component === 'headline') {
      const text = clean(e.text || spanText(timeline, e))
      add(e.id, 'headline', e.startFrame, e.endFrame, deep({ text, ...styleParams('headline', e.style, 132, warnStyle) }, own), [e.id], motionOf(e))
    } else if (component === 'sticker') {
      const text = clean(e.text ?? '')
      add(e.id, 'sticker', e.startFrame, e.endFrame, deep({ text, icon: iconFor(`${text} ${e.serves}`), ...styleParams('sticker', e.style, 120, warnStyle) }, own), [e.id], motionOf(e))
    } else if (component === 'progress') {
      const text = clean(e.text || spanText(timeline, e))
      const n = parseCounterText(text)
      const p = n ? { mode: 'counter', from: 0, to: n.value, decimals: n.decimals, prefix: n.prefix, suffix: n.suffix } : { mode: 'bar', bar: { y: 0.12 } }
      add(e.id, 'progress', e.startFrame, e.endFrame, deep({ ...p, ...styleParams('progress', e.style, 150, warnStyle) }, own), [e.id], motionOf(e))
    } else if (component === 'transition') {
      const frames = Math.max(2, Math.round(Number((own as any)?.frames ?? o.defaults?.transition?.frames ?? 10)))
      const half = Math.floor(frames / 2)
      add(e.id, 'transition', e.startFrame - half, e.startFrame - half + frames, deep({ frames, ...styleParams('transition', e.style, 1, warnStyle) }, own), [e.id], motionOf(e))
    }
  }

  // 榜单：同一轨的事件 = 一个榜单的逐条揭晓；揭晓窗口 = 念到这一条的那几个字（语义标记），没有标记就最多 1 秒
  for (const [track, list] of rankingGroups) {
    const own = Object.assign({}, ...list.map((e) => deep(deep({}, e.params as any), o.params?.[e.id])))
    const outer: [number, number] = [list[0].startFrame, Math.max(...list.map((e) => e.endFrame))]
    const items: RankingItem[] = list.map((e, k) => {
      const m = markNear(timeline, e)
      const cap = e.startFrame + timeline.fps
      let end = Math.min(e.endFrame, m && m.endFrame > e.startFrame ? Math.max(m.endFrame, e.startFrame + 2) : cap)
      if (end - e.startFrame < 2 && e.endFrame - e.startFrame >= 2) end = e.startFrame + 2
      return { label: clean(e.text || spanText(timeline, e)) || `第 ${k + 1} 条`, rank: k + 1, window: [e.startFrame, end] }
    })
    const inst = add(`ranking-${track}`, 'ranking', outer[0], outer[1], deep({ items, outer }, own), list.map((e) => e.id), list.map(motionOf).find(Boolean))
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
  for (const [k, x] of (Array.isArray(o.custom) ? o.custom : []).entries()) {
    if (x?.id !== undefined && !validCustomId(x.id)) { errors.push(`custom[${k}]：id「${String(x.id).slice(0, 60)}」不合法（只能用字母、数字、_、-，1–40 个字符）`); continue }
    const id = x?.id !== undefined ? (x.id as string) : `custom-${k + 1}`
    if (!x || typeof x.dir !== 'string' || !x.dir.trim()) { errors.push(`custom[${k}]：缺少 dir（工作区里自定义层目录的相对路径，如 "motion/price-burst"）`); continue }
    let start = x.startFrame
    let end = x.endFrame
    if (x.at !== undefined) {
      const ev = events.find((e) => e.id === x.at)
      if (!ev) { errors.push(`custom[${k}]：at「${x.at}」不是时间线里的事件 id（可用：${events.slice(0, 12).map((e) => e.id).join('、')}${events.length > 12 ? ' …' : ''}）`); continue }
      start ??= ev.startFrame
      end ??= ev.endFrame
    }
    if (!(isNum(start) && Number.isInteger(start) && start >= 0)) { errors.push(`custom[${k}]：要给 startFrame（整数帧）或 at（事件 id）`); continue }
    if (end !== undefined && !(isNum(end) && end > start)) { errors.push(`custom[${k}]：endFrame 要大于 startFrame`); continue }
    if (customs.some((c) => c.id === id)) { errors.push(`custom[${k}]：id「${id}」重复`); continue }
    if (x.params !== undefined && (!x.params || typeof x.params !== 'object' || Array.isArray(x.params))) { errors.push(`custom[${k}]：params 要是对象`); continue }
    addCustom(id, { ...(x.params ?? {}), dir: x.dir, ...(x.z !== undefined ? { z: x.z } : {}) }, start, end)
  }
  if (customs.length > CUSTOM_LIMITS.maxLayers) errors.push(`自定义层有 ${customs.length} 个，一次最多 ${CUSTOM_LIMITS.maxLayers} 个：合并几个层，或拆成几段出片`)

  if (errors.length) throw new LayerError(errors)
  instances.sort((a, b) => a.z - b.z || a.startFrame - b.startFrame || a.id.localeCompare(b.id))
  sfx.sort((a, b) => a.frame - b.frame || a.source.localeCompare(b.source))
  customs.sort((a, b) => a.z - b.z || a.startFrame - b.startFrame || a.id.localeCompare(b.id))
  return { version: RENDER_KIT_VERSION, width, height, fps, totalFrames: total, instances, customs, sfx: sfx.filter((x) => x.frame >= 0 && x.frame < total), skipped, unknownComponents, warnings: [...new Set(warnings)] }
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
      const ctx = { frame, stage, startFrame: inst.startFrame, endFrame: inst.endFrame }
      const rendered = COMPONENTS[inst.component].renderFrame(inst.params, frameMs(frame, plan.fps), ctx)
      const node = rendered && inst.motion ? applyEventMotion(rendered, inst.motion, ctx) : rendered
      if (node) out += `<div class="rk-layer" data-id="${inst.id}" style="z-index:${inst.z}">${toHtml(node)}</div>`
    }
    return out
  })
}

/** 构建 id：计划内容的哈希（同一计划 = 同一 id，可复用 / 比对） */
export function planId(plan: LayerPlan): string {
  const customs = (plan.customs ?? []).map((c) => ({ id: c.id, s: c.startFrame, e: c.endFrame, z: c.z, h: c.hash ?? c.dir }))
  return createHash('sha1').update(JSON.stringify({ v: plan.version, w: plan.width, h: plan.height, fps: plan.fps, n: plan.totalFrames, i: plan.instances, ...(customs.length ? { c: customs } : {}) })).digest('hex').slice(0, 12)
}

/**
 * 把加载好的自定义层挂到计划上：params = layer.json 的 params 被实例 params 覆盖；hash = 源码 + 资源 + params；
 * 没给 endFrame 的按 durationFrames 补上；层比窗口长时提示会被截断。返回 warnings。
 */
export function attachCustoms(plan: LayerPlan, loaded: Map<string, LoadedCustom>): string[] {
  const warnings: string[] = []
  for (const c of plan.customs) {
    if (!validCustomId(c.id)) throw new LayerError([`自定义层 id「${String(c.id).slice(0, 60)}」不合法`])
    const l = loaded.get(c.id)
    if (!l) throw new LayerError([`自定义层 ${c.id}（${c.dir}）没有加载`])
    warnings.push(...l.warnings)
    c.params = checkParams(l.label, c.params)
    c.hash = customHash(l, { ...(l.manifest.params ?? {}), ...c.params })
    const n = l.manifest.durationFrames
    if (c.endFrame === undefined) c.endFrame = Math.min(plan.totalFrames, c.startFrame + n)
    if (n > c.endFrame - c.startFrame) warnings.push(`自定义层 ${c.id}（${c.dir}）有 ${n} 帧，窗口只有 ${c.endFrame - c.startFrame} 帧，超出部分不会出现`)
  }
  return warnings
}

/** 从任务工作区加载计划里的全部自定义层（路径围栏 / 上限 / lint 都在这一步，失败抛 CustomLayerError） */
export function prepareCustoms(plan: LayerPlan, workspace: string | undefined): { loaded: Map<string, LoadedCustom>; warnings: string[] } {
  const loaded = new Map<string, LoadedCustom>()
  for (const c of plan.customs) {
    if (!validCustomId(c.id)) throw new LayerError([`自定义层 id「${String(c.id).slice(0, 60)}」不合法`])
    loaded.set(c.id, loadCustomLayer(c.dir, workspace))
  }
  return { loaded, warnings: attachCustoms(plan, loaded) }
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
