/**
 * 读片事件 → hypit 的 .svml / .svs / runtime 配置（纯函数，可单测；TASK-HYPIT-BUILD §2.1）。
 *
 * v1 只导出文字三类：caption（逐段字幕）/ headline（大字）/ sticker（小标签）；graphic / broll / person 等进 warnings。
 * 遵守 CLONE-HYPIT-BRIDGE §8 的五个坑：
 *   ① id 全局唯一：事件一律 `ev-<id>`，配套节点再加前缀（w- 窗口 / c- 文案 / m- 动效 / p- 锚点），重名自动加序号；
 *   ② easing 只输出 linear | ease-in | ease-out | ease-in-out，别的值规整并记 warning；
 *   ③ 样式 recipe 走 `caption.*` / `film.main`；
 *   ④ during 一律指向 time:Timeline 下声明的 time:Window；
 *   ⑤ within 先声明 space:Frame（canvas.bounds 只给最外层 safe）。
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
  motion: string[]
  point?: { x: number; y: number }
}

function motionFrames(ms: number | undefined, fps: number, fallback: number, max: number) {
  const f = typeof ms === 'number' && ms > 0 ? Math.round((ms * fps) / 1000) : fallback
  return Math.max(1, Math.min(f, Math.max(1, max - 1)))
}

/** 角色默认入场 + 事件 motion.kind → typo:Motion 的子元素 */
function motionOf(e: ClipEvent, role: Role, span: number, fps: number, label: string, warnings: string[]): string[] {
  const m = e.motion
  const { easing, changed } = normalizeEasing(m?.easing)
  if (changed) warnings.push(`${label}：easing「${String(m?.easing)}」hypit 不支持，已规整为 ${easing}`)
  const dur = motionFrames(m?.durationMs, fps, role === 'caption' ? 8 : 14, span)
  const rise = (dy: number) => [
    `<typo:ItemKeyframe at="0" y="${dy}" opacity="0"/>`,
    `<typo:ItemKeyframe at="${dur}" y="0" opacity="1" easing="${easing}"/>`,
  ]
  const base = role === 'headline' ? rise(60)
    : role === 'sticker' ? [`<typo:ItemKeyframe at="0" scale="0.6" opacity="0"/>`, `<typo:ItemKeyframe at="${dur}" scale="1" opacity="1" easing="${easing}"/>`]
    : rise(24)
  const kind = m?.kind ? String(m.kind) : ''
  if (!kind) return base
  if (kind === 'reveal') {
    const side = m?.from === 'bottom' ? 'clip-top' : 'clip-left'
    return [`<typo:ItemKeyframe at="0" ${side}="100" opacity="1"/>`, `<typo:ItemKeyframe at="${dur}" ${side}="0" opacity="1" easing="${easing}"/>`]
  }
  if (kind === 'emphasis') {
    const color = typeof e.style?.color === 'string' && /^#[0-9a-f]{3,8}$/i.test(e.style.color) ? e.style.color : '#ffd400'
    const peak = Math.min(dur, Math.max(1, span - 1))
    // 每个关键帧写全同一组属性（y / opacity / color），先上浮淡入再变色
    return [
      `<typo:ItemKeyframe at="0" y="24" opacity="0" color="#ffffff"/>`,
      ...(peak >= 2 ? [`<typo:ItemKeyframe at="${Math.floor(peak / 2)}" y="0" opacity="1" color="#ffffff" easing="${easing}"/>`] : []),
      `<typo:ItemKeyframe at="${peak}" y="0" opacity="1" color="${color}" easing="${easing}"/>`,
    ]
  }
  if (kind === 'stagger') {
    const units = typeof m?.units === 'number' && Number.isInteger(m.units) && m.units > 0 ? m.units : 0
    if (!units) {
      warnings.push(`${label}：stagger 未给单元数（motion.units），v1 退回整段入场（§8 坑 5）`)
      return base
    }
    const step = Math.max(1, Math.round(((m?.staggerMs && m.staggerMs > 0 ? m.staggerMs : 60) * fps) / 1000))
    const unitDur = Math.max(1, Math.min(dur, span - 1))
    return [
      `<typo:Sequence id="s-${label}" unit="grapheme" start-index="0" end-index="${units}" duration-frames="${unitDur}" stagger-frames="${step}">`,
      `  <typo:Keyframe at="0" y="24" opacity="0"/>`,
      `  <typo:Keyframe at="1" y="0" opacity="1" easing="${easing}"/>`,
      `</typo:Sequence>`,
    ]
  }
  warnings.push(`${label}：motion.kind「${kind}」v1 不导出，用默认入场`)
  return base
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

export function buildSvml(input: HypitProjectInput): { svml: string; warnings: string[] } {
  const warnings: string[] = []
  const W = int(input.canvas.width) || 1080
  const H = int(input.canvas.height) || 1920
  const fps = input.fps > 0 ? input.fps : 30
  const total = Math.max(1, int(input.durationFrames))
  const slots = new Map(input.slots.map((s) => [s.id, s]))
  const textOf = new Map(input.text.map((t) => [t.slotId, t.text]))
  const used = new Set<string>()
  const planned: Planned[] = []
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
    planned.push({
      id, role, text, start, end,
      motion: motionOf(e, role, end - start, fps, id, warnings),
      ...(role === 'sticker' ? { point: stickerPoint(e, W, H, stickers++) } : {}),
    })
  }

  const L: string[] = []
  L.push('<?svml using="@hypit/markup@1"?>')
  L.push('<svml>')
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
  for (const p of planned) L.push(`    <time:Window id="w-${p.id}" from="${p.start}f" until="${p.end}f"/>`)
  L.push('  </time:Timeline>')
  L.push('')
  L.push(`  <space:Canvas id="canvas" width="${W}" height="${H}"/>`)
  L.push('  <space:Frame id="safe" within={canvas.bounds} left="8%" top="8%" right="92%" bottom="92%"/>')
  L.push('  <space:Frame id="f-headline" within={safe} left="0%" top="12%" right="100%" bottom="40%"/>')
  L.push('  <space:Frame id="f-caption" within={safe} left="0%" top="70%" right="100%" bottom="90%"/>')
  for (const p of planned) if (p.point) L.push(`  <space:Point id="p-${p.id}" x="${p.point.x}" y="${p.point.y}"/>`)
  L.push('')
  L.push(`  <media:Font id="face-cn" src="./${HYPIT_FONT_FILE}" weight="400" style="oblique"/>`)
  L.push('  <typo:Style id="st-caption" recipe={look.caption.points} font={face-cn}>')
  L.push('    <typo:Fill color="#ffffff"/>')
  L.push('    <typo:Stroke color="#111111" width="6" placement="outside"/>')
  L.push('  </typo:Style>')
  L.push('  <typo:Style id="st-headline" recipe={look.caption.hook} font={face-cn}>')
  L.push('    <typo:Fill color="#ffd400"/>')
  L.push('    <typo:Stroke color="#111111" width="8" placement="outside"/>')
  L.push('  </typo:Style>')
  L.push('  <typo:Style id="st-sticker" recipe={look.caption.accent} font={face-cn}>')
  L.push('    <typo:Fill color="#111111"/>')
  L.push('    <typo:Box target="content" color="#ffd400" padding="10 22" radius="14"/>')
  L.push('  </typo:Style>')

  for (const p of planned) {
    L.push('')
    L.push(`  <copy:Value id="c-${p.id}">${p.text}</copy:Value>`)
    L.push(`  <typo:Motion id="m-${p.id}">`)
    for (const k of p.motion) L.push(`    ${k}`)
    L.push('  </typo:Motion>')
    const common = `timeline={t.timeline} content={c-${p.id}} motion={m-${p.id}} during={t.w-${p.id}}`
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
  for (const p of planned) L.push(`    <film:Track source={${p.id}.visual}/>`)
  L.push('  </film:Film>')
  L.push('  <html:Video id="final" composition={main.composition} timeline={t.timeline}/>')
  L.push('</svml>')
  if (!planned.length) warnings.push('没有可导出的 caption / headline / sticker 事件：片子只有底色')
  return { svml: L.join('\n') + '\n', warnings }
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
