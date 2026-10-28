/**
 * 读片事件 → hypit 的 .svml / .svs / runtime 配置（纯函数，可单测；TASK-HYPIT-BUILD §2.1、TASK-HYPIT-SKILL-EMPLOYEE）。
 *
 * 分工（ADR-004「Skill 结合方式」）：组件选择与编排由**员工 + hypit skill** 完成，这里不内置组件知识。
 *   - `scaffoldSvml`：只出骨架——imports、time:Clock / Timeline + 每段文案的 time:Window、space:Canvas + safe / f-headline / f-caption、
 *     media:Font、typo:Style，以及一段占位注释（员工照 skill 在那里补组件实例）。不含任何组件实例。
 *     纯脚手架（仍留着 SCAFFOLD_PLACEHOLDER、无 typo:Motion）= 「脚手架静态版（无动效）」，run.ts 据此告警。
 *   - `buildSvml`：自动模式（没装 skill / 员工没写 film.svml 时用；有动效，run.ts 告警写「规则化关键帧出片」，不再说「静态版」）：骨架 + caption / headline / sticker 文字 +
 *     **按读片事件规则化写出的原语关键帧**（TASK-SVML-PRIMITIVE-MOTION：rise / wipe / pop / settle，`typo:Motion` + `typo:ItemKeyframe`），
 *     graphic / broll / person 等进 warnings。复刻 = 原语关键帧，不是组件映射；这里不做组件库。
 * 遵守 CLONE-HYPIT-BRIDGE §8 的坑：
 *   ① id 全局唯一：段窗口 `w-<槽位>`，事件 `ev-<id>`，配套节点再加前缀（w- 窗口 / c- 文案 / p- 锚点），重名自动加序号；
 *   ② 关键帧的 `at` 是 during 窗口内的相对帧，且 start + duration ≤ 窗口最后一帧（越界按窗口缩短并记 warning）；
 *      不改 color（text-fine 只允许 Sequence 单元级改色）；easing 只出四个白名单值（非法输入规整为 ease-out 并记 warning）；
 *   ③ 样式 recipe 走 `caption.*` / `film.main`；
 *   ④ during 一律指向 time:Timeline 下声明的 time:Window；
 *   ⑤ within 先声明 space:Frame（canvas.bounds 只给最外层 safe）。
 * 不输出 `typo:Stroke`（TASK-HYPIT-SKILL-EMPLOYEE §2.4：实测 placement="outside" 会吞掉字形填充，白字变深灰）；
 * 需要描边时在 look.svs 的 recipe 里用 stroke-width / stroke-color。
 * 同一输入两次生成逐字节相同：不带时间戳、不依赖对象遍历之外的顺序。
 */

export type HypitEasing = 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out'
export const HYPIT_EASINGS: readonly HypitEasing[] = ['linear', 'ease-in', 'ease-out', 'ease-in-out']

/** 事件上的运动语义（CLONE-HYPIT-BRIDGE §4，与 render-kit EventMotion 同形） */
export interface ClipMotion {
  kind?: string
  staggerMs?: number
  from?: string
  easing?: string
  durationMs?: number
  target?: string
  /** 逐元素单元数（已知时 stagger 才生成 Sequence；中文字数不确定时不用 Sequence，§8 坑 5） */
  units?: number
}

/** template.json 的事件（或 target-timeline.json 已解析出帧的事件） */
export interface ClipEvent {
  id: string
  system: string
  component?: string
  kind?: string
  at?: { cue?: string } | null
  text?: string
  style?: { position?: string; color?: string; box?: number[] } & Record<string, unknown>
  params?: Record<string, unknown>
  motion?: ClipMotion
  /** 已解析的绝对帧（有就优先用；没有就用 at.cue 槽位的时间窗） */
  startFrame?: number
  /** 不含 */
  endFrame?: number
}

/** 一条事件的原语动效（相对 occurrence 窗口；TASK-SVML-PRIMITIVE-MOTION §2.1） */
export interface MotionSpec {
  kind: 'rise' | 'wipe' | 'settle' | 'pop' | 'slide'
  from?: 'bottom' | 'top' | 'left' | 'right'
  /** 相对 occurrence 窗口 */
  startFrame: number
  /** 由 420ms×fps/1000 换算（事件 motion.durationMs 优先），最少 6 帧 */
  durationFrames: number
  easing?: HypitEasing
}

/** 默认动效时长（毫秒）与最少帧数 */
export const MOTION_DEFAULT_MS = 420
export const MOTION_MIN_FRAMES = 6

/**
 * 事件 → 动效规则（v1，简单可预期；不是组件库）：
 *   headline → rise（自下升起淡入）｜ caption → wipe（左侧擦除揭开）｜ sticker → pop（缩放弹出淡入）；
 *   其它可导出事件若是所在窗口的第 1 条 → settle（轻缩放落定淡入）；再其它 → undefined（静态）。
 * startFrame 恒为 0：同 cue 错开与按窗口缩短由 buildSvml 统一做（需要看到同窗口的其它事件）。
 * easing 取事件 motion.easing 规整后的值（非法值由 buildSvml 记 warning）。
 */
export function motionSpecOf(e: ClipEvent, fps: number, opts: { firstInWindow?: boolean } = {}): MotionSpec | undefined {
  const role = roleOf(e)
  const kind: MotionSpec['kind'] | undefined = role === 'headline' ? 'rise' : role === 'caption' ? 'wipe' : role === 'sticker' ? 'pop' : opts.firstInWindow ? 'settle' : undefined
  if (!kind) return undefined
  const f = Number.isFinite(fps) && fps > 0 ? fps : 30
  const ms = typeof e.motion?.durationMs === 'number' && Number.isFinite(e.motion.durationMs) && e.motion.durationMs > 0 ? e.motion.durationMs : MOTION_DEFAULT_MS
  const durationFrames = Math.max(MOTION_MIN_FRAMES, int((ms * f) / 1000))
  const easing = normalizeEasing(e.motion?.easing).easing
  return {
    kind,
    ...(kind === 'rise' ? { from: 'bottom' as const } : kind === 'wipe' ? { from: 'left' as const } : {}),
    startFrame: 0,
    durationFrames,
    easing,
  }
}

/** 关键帧两端的属性（只用 y / scale / opacity / clip-left，不改 color） */
const KEYFRAMES: Record<MotionSpec['kind'], [string, string]> = {
  rise: ['y="60" opacity="0"', 'y="0" opacity="1"'],
  wipe: ['clip-left="100"', 'clip-left="0"'],
  pop: ['scale="0.7" opacity="0"', 'scale="1" opacity="1"'],
  settle: ['scale="0.94" opacity="0"', 'scale="1" opacity="1"'],
  slide: ['x="-80" opacity="0"', 'x="0" opacity="1"'],
}

/** 一个 typo:Motion 块（at 为窗口内相对帧） */
function motionLines(id: string, m: MotionSpec): string[] {
  const [a, b] = KEYFRAMES[m.kind]
  const easing = normalizeEasing(m.easing).easing
  return [
    `  <typo:Motion id="${id}">`,
    // 真机实测：hypit 在首个关键帧之前不保持它的值（错开的条目会先完整闪现）→ 起点 > 0 时在 at=0 补一帧起始态
    ...(m.startFrame > 0 ? [`    <typo:ItemKeyframe at="0" ${a}/>`] : []),
    `    <typo:ItemKeyframe at="${m.startFrame}" ${a}/>`,
    `    <typo:ItemKeyframe at="${m.startFrame + m.durationFrames}" ${b} easing="${easing}"/>`,
    '  </typo:Motion>',
  ]
}

/** 槽位 → 时间窗（帧，endFrame 不含） */
export interface Slot { id: string; startFrame: number; endFrame: number }

export interface HypitProjectInput {
  events: ClipEvent[]
  slots: Slot[]
  text: { slotId: string; text: string }[]
  canvas: { width: number; height: number }
  durationFrames: number
  fps: number
}

/** 项目里字体文件的相对路径（run.ts 把内置得意黑拷到这里） */
export const HYPIT_FONT_FILE = 'fonts/SmileySans-Oblique.ttf'

type Role = 'caption' | 'headline' | 'sticker'
const SKIP_V1 = new Set(['graphic', 'broll', 'person', 'circle-layout', 'motion', 'custom', 'transition', 'music', 'sfx', 'chart', 'list', 'ranking', 'stat', 'steps', 'breakdown'])

/** system / component → 角色；null = v1 不导出 */
function roleOf(e: ClipEvent): Role | null {
  const names = [e.system, e.component].filter((s): s is string => typeof s === 'string' && Boolean(s)).map((s) => s.trim().toLowerCase().replace(/^(sys|text)-/, ''))
  for (const n of names) {
    if (n === 'caption' || n === 'captions') return 'caption'
    if (n === 'headline') return 'headline'
    if (n === 'sticker') return 'sticker'
  }
  return null
}

/** 规整 easing：合法值原样；out-* / settle / spring / back → ease-out；in-out-* → ease-in-out；in-* → ease-in；其余 ease-out */
export function normalizeEasing(v: unknown): { easing: HypitEasing; changed: boolean } {
  if (v === undefined || v === null || v === '') return { easing: 'ease-out', changed: false }
  const s = String(v).trim().toLowerCase()
  if ((HYPIT_EASINGS as readonly string[]).includes(s)) return { easing: s as HypitEasing, changed: false }
  if (/^(ease-)?in-?out/.test(s)) return { easing: 'ease-in-out', changed: true }
  if (/^(ease-)?in(-|$)/.test(s)) return { easing: 'ease-in', changed: true }
  if (s === 'none' || s === 'step') return { easing: 'linear', changed: true }
  return { easing: 'ease-out', changed: true }
}

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
/** 正文里的花括号可能被当成引用，换成全角 */
const body = (s: string) => xml(s.replace(/\{/g, '｛').replace(/\}/g, '｝').replace(/\s+/g, ' ').trim())
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'x'
const int = (n: number) => Math.round(Number.isFinite(n) ? n : 0)

interface Planned {
  id: string
  role: Role
  text: string
  start: number
  end: number
  point?: { x: number; y: number }
  motion?: MotionSpec
}

function stickerPoint(e: ClipEvent, W: number, H: number, n: number): { x: number; y: number } {
  const b = e.style?.box
  if (Array.isArray(b) && b.length === 4 && b.every((v) => typeof v === 'number' && Number.isFinite(v))) {
    const frac = b.every((v) => v >= 0 && v <= 1)
    const [x, y, w, h] = frac ? [b[0] * W, b[1] * H, b[2] * W, b[3] * H] : b
    return { x: int(Math.min(W, Math.max(0, x + w / 2))), y: int(Math.min(H, Math.max(0, y + h / 2))) }
  }
  // 没有位置证据：右上、左上交替
  return { x: int(W * (n % 2 ? 0.28 : 0.72)), y: int(H * 0.3) }
}

/** 骨架里的占位注释（员工照 hypit skill 在这里补组件实例；run.ts 据此判断 film.svml 是否已被员工改写） */
export const SCAFFOLD_PLACEHOLDER = '<!-- 在这里按 hypit skill 的组件词汇补 typo:Flow / 其他组件 -->'
/** 静态兜底版的标记行：带这一行的 film.svml 视为生成器产物，重跑会覆盖 */
export const STATIC_FALLBACK_MARK = '<!-- clone:static-fallback 生成器写入的静态版；员工改写后请删掉本行 -->'

interface SegWindow { id: string; start: number; end: number }

/** 每段文案一个 time:Window（帧数取 slots；没有对应槽位或不足 2 帧的跳过并记 warning） */
function segmentWindows(input: HypitProjectInput, total: number, used: Set<string>, warnings: string[]): SegWindow[] {
  const slots = new Map(input.slots.map((s) => [s.id, s]))
  const out: SegWindow[] = []
  for (const t of input.text) {
    const s = slots.get(t.slotId)
    if (!s) { warnings.push(`文案段 ${t.slotId}：没有对应槽位，跳过时间窗`); continue }
    const start = Math.max(0, int(s.startFrame))
    const end = Math.min(total, int(s.endFrame))
    if (end - start < 2) { warnings.push(`文案段 ${t.slotId}：时间窗不足 2 帧（${start}–${end}），跳过`); continue }
    let id = `w-${slug(t.slotId)}`
    for (let k = 2; used.has(id); k++) id = `w-${slug(t.slotId)}-${k}`
    used.add(id)
    out.push({ id, start, end })
  }
  return out
}

/** 读片事件 → 可导出的静态文字（只有兜底版用） */
function planEvents(input: HypitProjectInput, total: number, W: number, H: number, used: Set<string>, warnings: string[]): Planned[] {
  const slots = new Map(input.slots.map((s) => [s.id, s]))
  const textOf = new Map(input.text.map((t) => [t.slotId, t.text]))
  const planned: Planned[] = []
  /** 每个 cue（无 cue 时按起始帧）已排了几条：首条判 settle、后续错开 */
  const cueCount = new Map<string, number>()
  let stickers = 0
  for (const e of input.events) {
    const label = String(e?.id ?? '?')
    const role = roleOf(e)
    if (!role) {
      const sys = String(e?.system ?? e?.component ?? '')
      const why = SKIP_V1.has(sys.toLowerCase().replace(/^(sys|text)-/, '')) ? 'v1 先跳过（下一单接 visual clip）' : 'v1 不导出'
      warnings.push(`事件 ${label}（${sys}）：${why}`)
      continue
    }
    const cue = e.at && typeof e.at === 'object' ? e.at.cue : undefined
    const slot = cue ? slots.get(cue) : undefined
    let start = typeof e.startFrame === 'number' ? int(e.startFrame) : slot ? int(slot.startFrame) : NaN
    let end = typeof e.endFrame === 'number' ? int(e.endFrame) : slot ? int(slot.endFrame) : NaN
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      warnings.push(`事件 ${label}：找不到时间窗（没有帧，槽位 ${cue ?? '—'} 也不存在），跳过`)
      continue
    }
    start = Math.max(0, start)
    end = Math.min(total, end)
    if (end - start < 2) {
      warnings.push(`事件 ${label}：时间窗不足 2 帧（${start}–${end}），跳过`)
      continue
    }
    const raw = role === 'caption' ? (cue && textOf.get(cue)) || e.text : e.text || (cue && textOf.get(cue))
    const text = raw ? body(String(raw)) : ''
    if (!text) {
      warnings.push(`事件 ${label}：没有文案，跳过`)
      continue
    }
    let id = `ev-${slug(label)}`
    for (let k = 2; used.has(id); k++) id = `ev-${slug(label)}-${k}`
    used.add(id)
    const p: Planned = {
      id, role, text, start, end,
      ...(role === 'sticker' ? { point: stickerPoint(e, W, H, stickers++) } : {}),
    }
    const groupKey = cue ? `cue:${cue}` : `frame:${start}`
    const firstInWindow = !cueCount.has(groupKey)
    const order = cueCount.get(groupKey) ?? 0
    cueCount.set(groupKey, order + 1)
    const ez = normalizeEasing(e.motion?.easing)
    if (ez.changed) warnings.push(`事件 ${label}：easing「${String(e.motion?.easing)}」不在白名单（linear / ease-in / ease-out / ease-in-out），已规整为 ${ez.easing}`)
    const spec = motionSpecOf(e, input.fps, { firstInWindow })
    if (spec) p.motion = fitMotion(spec, order, end - start, label, warnings)
    planned.push(p)
  }
  return planned
}

/**
 * 把动效塞进窗口：同 cue 第 order 条错开 order × ⌊dur/2⌋ 帧；
 * 末关键帧不得超过窗口最后一帧（len-1）——放不下先前移起点，仍放不下就缩短 duration，并记 warning。
 */
function fitMotion(spec: MotionSpec, order: number, len: number, label: string, warnings: string[]): MotionSpec {
  const last = Math.max(1, len - 1)
  let dur = spec.durationFrames
  let start = spec.startFrame + order * Math.floor(dur / 2)
  if (start + dur > last) {
    const want = `${start}+${dur}`
    if (dur > last) dur = last
    start = Math.max(0, Math.min(start, last - dur))
    warnings.push(`事件 ${label}：窗口只有 ${len} 帧，动效 ${spec.kind}（${want} 帧）已按窗口缩短为 ${start}+${dur}`)
  }
  return { ...spec, startFrame: start, durationFrames: dur }
}

/** 骨架 + 可选的静态文字；planned 为 null = 纯骨架（占位注释，不含组件实例） */
function renderSvml(input: HypitProjectInput, planned: Planned[] | null, segs: SegWindow[], W: number, H: number, total: number): string {
  const fps = input.fps > 0 ? input.fps : 30
  const items = planned ?? []
  const L: string[] = []
  L.push('<?svml using="@hypit/markup@1"?>')
  L.push('<svml>')
  if (planned) L.push(`  ${STATIC_FALLBACK_MARK}`)
  L.push('  <import as="time" from="@hypit/timeline-author@1"/>')
  L.push('  <import as="space" from="@hypit/spatial@1"/>')
  L.push('  <import as="media" from="@hypit/media@1"/>')
  L.push('  <import as="copy" from="@hypit/text@1"/>')
  L.push('  <import as="typo" from="@hypit/text-fine@1"/>')
  L.push('  <import as="film" from="@hypit/film@1"/>')
  L.push('  <import as="html" from="@hypit/html-video@1"/>')
  L.push('  <import as="look" source="./look.svs"/>')
  L.push('')
  L.push(`  <time:Clock id="clock" frame-rate="${fps}"/>`)
  L.push(`  <time:Timeline id="t" clock={clock} end="${total}f">`)
  for (const w of segs) L.push(`    <time:Window id="${w.id}" from="${w.start}f" until="${w.end}f"/>`)
  for (const p of items) L.push(`    <time:Window id="w-${p.id}" from="${p.start}f" until="${p.end}f"/>`)
  L.push('  </time:Timeline>')
  L.push('')
  L.push(`  <space:Canvas id="canvas" width="${W}" height="${H}"/>`)
  L.push('  <space:Frame id="safe" within={canvas.bounds} left="8%" top="8%" right="92%" bottom="92%"/>')
  L.push('  <space:Frame id="f-headline" within={safe} left="0%" top="12%" right="100%" bottom="40%"/>')
  L.push('  <space:Frame id="f-caption" within={safe} left="0%" top="70%" right="100%" bottom="90%"/>')
  for (const p of items) if (p.point) L.push(`  <space:Point id="p-${p.id}" x="${p.point.x}" y="${p.point.y}"/>`)
  L.push('')
  // 只用 Fill（+ 贴纸的 Box）；不输出 typo:Stroke（§2.4：会吞掉字形填充）。要描边改 look.svs 的 stroke-width / stroke-color。
  L.push(`  <media:Font id="face-cn" src="./${HYPIT_FONT_FILE}" weight="400" style="oblique"/>`)
  L.push('  <typo:Style id="st-caption" recipe={look.caption.points} font={face-cn}>')
  L.push('    <typo:Fill color="#ffffff"/>')
  L.push('  </typo:Style>')
  L.push('  <typo:Style id="st-headline" recipe={look.caption.hook} font={face-cn}>')
  L.push('    <typo:Fill color="#ffd400"/>')
  L.push('  </typo:Style>')
  L.push('  <typo:Style id="st-sticker" recipe={look.caption.accent} font={face-cn}>')
  L.push('    <typo:Fill color="#111111"/>')
  L.push('    <typo:Box target="content" color="#ffd400" padding="10 22" radius="14"/>')
  L.push('  </typo:Style>')

  if (!planned) {
    L.push('')
    L.push(`  ${SCAFFOLD_PLACEHOLDER}`)
    L.push('  <!-- 时间窗：' + (segs.length ? segs.map((w) => `t.${w.id}`).join(' / ') : '（无）') + '；区域：safe / f-headline / f-caption；样式：st-caption / st-headline / st-sticker -->')
    L.push('')
    L.push('  <!-- 补完组件后：在 film:Film 里为每个组件加一行 film:Track（source 指向组件的 .visual），并加 html:Video 输出 final -->')
    L.push('</svml>')
    return L.join('\n') + '\n'
  }

  for (const p of items) {
    L.push('')
    L.push(`  <copy:Value id="c-${p.id}">${p.text}</copy:Value>`)
    if (p.motion) L.push(...motionLines(`m-${p.id}`, p.motion))
    const common = `timeline={t.timeline} content={c-${p.id}} during={t.w-${p.id}}${p.motion ? ` motion={m-${p.id}}` : ''}`
    if (p.role === 'sticker') {
      L.push(`  <typo:Point id="${p.id}" ${common} point={p-${p.id}} style={st-sticker} z="60"/>`)
    } else if (p.role === 'headline') {
      L.push(`  <typo:Flow id="${p.id}" ${common} within={f-headline} style={st-headline} z="50" align="center" block-align="center" overflow="shrink" minimum-scale="0.5"/>`)
    } else {
      L.push(`  <typo:Flow id="${p.id}" ${common} within={f-caption} style={st-caption} z="40" align="center" block-align="center" overflow="shrink" minimum-scale="0.5"/>`)
    }
  }

  L.push('')
  L.push('  <film:Film id="main" canvas={canvas.canvas} timeline={t.timeline} appearance={look.film.main}>')
  for (const p of items) L.push(`    <film:Track source={${p.id}.visual}/>`)
  L.push('  </film:Film>')
  L.push('  <html:Video id="final" composition={main.composition} timeline={t.timeline}/>')
  L.push('</svml>')
  return L.join('\n') + '\n'
}

function dims(input: HypitProjectInput) {
  return {
    W: int(input.canvas.width) || 1080,
    H: int(input.canvas.height) || 1920,
    total: Math.max(1, int(input.durationFrames)),
  }
}

/** 骨架：给员工照 hypit skill 补组件实例用；不含任何组件实例、不含 motion / Stroke */
export function scaffoldSvml(input: HypitProjectInput): { svml: string; warnings: string[] } {
  const warnings: string[] = []
  const { W, H, total } = dims(input)
  const used = new Set<string>()
  const segs = segmentWindows(input, total, used, warnings)
  return { svml: renderSvml(input, null, segs, W, H, total), warnings }
}

/** 自动模式（兜底）：骨架 + 文字 + 规则化原语关键帧；没装 skill / 员工没写 film.svml 时直接出片用 */
export function buildSvml(input: HypitProjectInput): { svml: string; warnings: string[] } {
  const warnings: string[] = []
  const { W, H, total } = dims(input)
  // 只声明用到的事件窗口（与此前真机出片验证过的结构一致，避免多出未引用的段窗口）
  const planned = planEvents(input, total, W, H, new Set<string>(), warnings)
  if (!planned.length) warnings.push('没有可导出的 caption / headline / sticker 事件：片子只有底色')
  return { svml: renderSvml(input, planned, [], W, H, total), warnings }
}

/** 本地 runtime：只有 html.local + media.local，无任何 provider（零外部费用） */
export function buildRuntimeProfile(): string {
  return JSON.stringify({
    format: 'hypit.runtime-local@1',
    dataRoot: '.hypit/runtimes/local',
    endpoints: {
      'media.local': { use: '@hypit/media-local', config: { defaultConcurrency: 2 } },
      'html.local': { use: '@hypit/provider-html-local', config: { workers: 2, defaultConcurrency: 1 } },
    },
  }, null, 2) + '\n'
}

/** 样式表：film.main + caption.hook / points / quote / accent（§8 坑 3：只用 caption.* 与 film.main） */
export function buildSvs(): string {
  return [
    '<?svml using="@hypit/recipe@1"?>',
    '<sheet version="1">',
    '  film.main { background: #15171c; }',
    '  caption.hook { size: 132; weight: 400; font-style: oblique; line-height: 1.15; }',
    '  caption.points { size: 72; weight: 400; font-style: oblique; line-height: 1.25; }',
    '  caption.quote { size: 96; weight: 400; font-style: oblique; line-height: 1.2; }',
    '  caption.accent { size: 56; weight: 400; font-style: oblique; line-height: 1.1; }',
    '</sheet>',
    '',
  ].join('\n')
}

export function buildSvrun(): string {
  return [
    '<?svml using="@hypit/markup/run@1"?>',
    '',
    '<svrun version="1">',
    '  <author source="./film.svml"/>',
    '  <target output="final.video"/>',
    '</svrun>',
    '',
  ].join('\n')
}

export function buildProjectPackage(): string {
  return JSON.stringify({ name: 'clone-hypit-project', private: true, hypit: { project: true } }, null, 2) + '\n'
}
