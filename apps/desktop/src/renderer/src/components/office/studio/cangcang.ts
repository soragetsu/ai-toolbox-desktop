/**
 * 仓仓（docs/ui-calm/mascot-cangcang，v3 灰阶吉祥物）在办公室里的立牌版：
 * 同一只仓仓，靠灰阶道具区分岗位；姿势是手写 SVG，按「道具 × 姿势 × 帧」栅格化缓存成位图，场景里当面向镜头的立牌画。
 * 身体与道具图形移植自 docs/ui-calm/mascot-cangcang/src/cangcang.mjs（viewBox 200，脚底 y≈190）。
 */
import type { EmployeeProp } from '@toolbox/office'
import type { Act, Dir, Face } from '../shared/actors'
import { iso, VV } from './iso'

/** 立牌高度（世界高度单位，含耳朵） */
export const CANG_H = 1.0
/** 头顶高度：气泡、思考点、Zz 都挂在这上面 */
export const BUDDY_TOP = CANG_H * 0.86

export type Pose = 'idle' | 'type' | 'coffee' | 'file' | 'done' | 'nap' | 'think' | 'walk' | 'sad' | 'surprised'
  | 'sit' | 'sitType' | 'sitThink' | 'sitCoffee' | 'sitHappy' | 'sitSad'
/** 坐姿：画在桌子后面，脚收起来，两只爪子单独一层画在桌面上（SIT_PAWS） */
export const isSitPose = (p: Pose) => p.startsWith('sit')
export const POSES: { pose: Pose; label: string }[] = [
  { pose: 'idle', label: '待命' }, { pose: 'type', label: '敲键盘' }, { pose: 'coffee', label: '端咖啡' }, { pose: 'file', label: '拿文件 / 等审批' },
  { pose: 'done', label: '完成' }, { pose: 'nap', label: '打盹' }, { pose: 'walk', label: '走路' }, { pose: 'think', label: '思考' },
  { pose: 'sad', label: '被拒' }, { pose: 'surprised', label: '被拎起来' },
  { pose: 'sit', label: '坐着看屏幕' }, { pose: 'sitType', label: '坐着敲键盘' }, { pose: 'sitThink', label: '坐着想' },
  { pose: 'sitCoffee', label: '坐着喝咖啡' }, { pose: 'sitHappy', label: '坐着开心' }, { pose: 'sitSad', label: '坐着委屈' },
]

const C = { ink: '#141414', belly: '#E4E4E4', eyeW: '#FFFFFF', pupil: '#141414', nose: '#BDBDBD', blush: '#F3C4C4', p1: '#C9C9C9', p2: '#8E8E8E', p3: '#FFFFFF' }

// ---------- 身体（移植自 cangcang.mjs body()） ----------
type EyeMode = 'open' | 'happy' | 'closed' | 'wide'
type Paws = 'rest' | 'hold' | 'chin' | 'none' | 'run'
interface BodyOpts { look?: [number, number]; eyeMode?: EyeMode; blush?: number; paws?: Paws; cheeks?: boolean; feet?: 'sit' | 'run' | 'run2' | 'none' }
const EY = 97, EX = [82, 118]
function eyes(look: [number, number], mode: EyeMode) {
  let s = ''
  for (const cx of EX) {
    if (mode === 'happy') { s += `<path d="M${cx - 8.5} ${EY + 4}Q${cx} ${EY - 9} ${cx + 8.5} ${EY + 4}" fill="none" stroke="${C.eyeW}" stroke-width="5.5" stroke-linecap="round"/>`; continue }
    if (mode === 'closed') { s += `<path d="M${cx - 8.5} ${EY - 1}Q${cx} ${EY + 8} ${cx + 8.5} ${EY - 1}" fill="none" stroke="${C.eyeW}" stroke-width="5" stroke-linecap="round"/>`; continue }
    s += `<circle cx="${cx}" cy="${EY}" r="13" fill="${C.eyeW}"/>`
    const r = mode === 'wide' ? 5 : 7.6
    s += `<circle cx="${cx + look[0]}" cy="${EY + look[1]}" r="${r}" fill="${C.pupil}"/><circle cx="${cx + look[0] - 2.3}" cy="${EY + look[1] - 2.5}" r="2.2" fill="${C.eyeW}"/>`
  }
  return s
}
const BODY = 'M80 52H120Q156 52 162 92L170 150Q174 182 142 182H58Q26 182 30 150L38 92Q44 52 80 52Z'
const paw = (x: number, y: number) => `<ellipse cx="${x}" cy="${y}" rx="8.5" ry="7.5" fill="${C.ink}"/>`
function body(o: BodyOpts = {}) {
  const { look = [1, -3], eyeMode = 'open', blush = 0, paws = 'rest', cheeks = false, feet = 'sit' } = o
  const ink = C.ink
  let s = `<circle cx="61" cy="58" r="10.5" fill="${ink}"/><circle cx="139" cy="58" r="10.5" fill="${ink}"/><path d="${BODY}" fill="${ink}"/>`
  s += cheeks ? `<circle cx="39" cy="114" r="19" fill="${ink}"/><circle cx="161" cy="114" r="19" fill="${ink}"/>`
    : `<ellipse cx="42" cy="113" rx="12" ry="14" fill="${ink}"/><ellipse cx="158" cy="113" rx="12" ry="14" fill="${ink}"/>`
  if (feet === 'sit') s += `<ellipse cx="72" cy="183" rx="14" ry="6.5" fill="${ink}"/><ellipse cx="128" cy="183" rx="14" ry="6.5" fill="${ink}"/>`
  if (feet === 'run') s += `<ellipse cx="62" cy="182" rx="15" ry="7" fill="${ink}" transform="rotate(-22 62 182)"/><ellipse cx="136" cy="186" rx="15" ry="7" fill="${ink}" transform="rotate(8 136 186)"/>`
  if (feet === 'run2') s += `<ellipse cx="64" cy="186" rx="15" ry="7" fill="${ink}" transform="rotate(-8 64 186)"/><ellipse cx="138" cy="182" rx="15" ry="7" fill="${ink}" transform="rotate(22 138 182)"/>`
  s += `<ellipse cx="100" cy="157" rx="30" ry="22" fill="${C.belly}"/>`
  if (blush > 0) s += `<g fill="${C.blush}"><ellipse cx="${cheeks ? 56 : 61}" cy="115" rx="9.5" ry="5.5"/><ellipse cx="${cheeks ? 144 : 139}" cy="115" rx="9.5" ry="5.5"/></g>`
  s += eyes(look, eyeMode) + `<ellipse cx="100" cy="111" rx="3.6" ry="2.8" fill="${C.nose}"/>`
  if (paws === 'rest') s += paw(89, 125) + paw(111, 125)
  if (paws === 'hold') s += paw(84, 127) + paw(116, 127)
  if (paws === 'chin') s += paw(89, 125) + paw(118, 117)
  if (paws === 'run') s += paw(124, 122) + paw(78, 128)
  return s
}

// ---------- 道具：穿戴（一直在）+ 手持（只在待命时拿在手里，其余时候缩小别在身侧） ----------
const WEAR: Partial<Record<EmployeeProp, string>> = {
  bowtie: `<path d="M100 127L85 119Q81 118 81 122V132Q81 136 85 135L100 127L115 135Q119 136 119 132V122Q119 118 115 119Z" fill="${C.p1}"/><rect x="95.5" y="122.5" width="9" height="9" rx="3" fill="${C.p2}"/>`,
  beret: `<g transform="rotate(-10 90 52)"><ellipse cx="90" cy="52" rx="38" ry="13" fill="${C.p1}"/><path d="M89 39q1-8 7-9" fill="none" stroke="${C.p1}" stroke-width="5" stroke-linecap="round"/></g>`,
  glasses: `<g fill="none" stroke="${C.p2}" stroke-width="4" stroke-linecap="round"><circle cx="82" cy="97" r="16.5"/><circle cx="118" cy="97" r="16.5"/><path d="M98.5 95Q100 92 101.5 95"/><path d="M65.5 95L52 91M134.5 95L148 91"/></g>`,
  headset: `<path d="M40 92Q40 34 100 34Q160 34 160 92" fill="none" stroke="${C.p1}" stroke-width="7" stroke-linecap="round"/><rect x="30" y="82" width="18" height="30" rx="8" fill="${C.p1}"/><rect x="152" y="82" width="18" height="30" rx="8" fill="${C.p1}"/><path d="M40 110Q44 121 64 120" fill="none" stroke="${C.p2}" stroke-width="4" stroke-linecap="round"/><ellipse cx="69" cy="120" rx="6" ry="5" fill="${C.p2}"/>`,
}
/** 手持道具：[待命时拿在手里的图形, 待命时的两只爪子] */
const HAND: Partial<Record<EmployeeProp, [string, string]>> = {
  beret: [`<g transform="translate(2 -12) rotate(30 124 136)"><rect x="120" y="92" width="8" height="48" rx="4" fill="${C.p1}"/><rect x="119" y="108" width="10" height="6" rx="1.5" fill="${C.p2}"/><path d="M120.5 94Q124 74 127.5 94Z" fill="${C.p2}" stroke="${C.p2}" stroke-width="3" stroke-linejoin="round"/></g>`, paw(89, 125) + paw(122, 122)],
  glasses: [`<g transform="translate(4 -10) rotate(28 124 136)"><rect x="120" y="96" width="8" height="42" rx="1.5" fill="${C.p1}"/><rect x="120" y="96" width="8" height="7" rx="2" fill="${C.p2}"/><path d="M120 138L124 149L128 138Z" fill="${C.p3}" stroke="${C.p2}" stroke-width="1.5" stroke-linejoin="round"/></g>`, paw(89, 125) + paw(122, 122)],
  megaphone: [`<path d="M118 116L156 98Q163 112 157 128L118 124Z" fill="${C.p1}"/><ellipse cx="157" cy="113" rx="5.5" ry="15.5" fill="${C.p2}" transform="rotate(-8 157 113)"/><rect x="110" y="114" width="10" height="12" rx="3" fill="${C.p2}"/><path d="M126 124l-2 14" stroke="${C.p2}" stroke-width="6" stroke-linecap="round"/>`, paw(89, 125) + paw(124, 138)],
  clapper: [`<rect x="74" y="136" width="52" height="34" rx="5" fill="${C.p1}"/><path d="M82 148H118M82 158H106" stroke="${C.p2}" stroke-width="3" stroke-linecap="round"/><g transform="rotate(-12 74 134)"><rect x="74" y="124" width="52" height="11" rx="3" fill="${C.p2}"/><path d="M84 124l-5 11M96 124l-5 11M108 124l-5 11M120 124l-5 11" stroke="${C.p1}" stroke-width="4"/></g>`, paw(74, 156) + paw(126, 156)],
  magnifier: [`<path d="M148 146L158 129" stroke="${C.p2}" stroke-width="8" stroke-linecap="round"/><circle cx="166" cy="116" r="14" fill="${C.p3}" stroke="${C.p1}" stroke-width="6"/>`, paw(89, 125) + paw(150, 144)],
}
/** 手里忙的时候，手持道具缩小别在左侧腰间（只留一个能认出岗位的轮廓） */
const TUCK: Partial<Record<EmployeeProp, string>> = {
  megaphone: `<g transform="translate(8 168) rotate(-90) scale(.55) translate(-138 -116)">${HAND.megaphone![0]}</g>`,
  clapper: `<g transform="translate(30 160) rotate(-10) scale(.5) translate(-100 -150)">${HAND.clapper![0]}</g>`,
  magnifier: `<g transform="translate(24 158) rotate(-30) scale(.6) translate(-160 -126)">${HAND.magnifier![0]}</g>`,
}

const cup = (x: number, y: number, steam: number) =>
  `<g transform="translate(${x} ${y})"><path d="M-10 -12H10L8 10Q8 13 5 13H-5Q-8 13 -8 10Z" fill="${C.p3}" stroke="${C.p2}" stroke-width="2.4" stroke-linejoin="round"/><path d="M10 -6Q17 -6 16 1Q15 6 8 5" fill="none" stroke="${C.p2}" stroke-width="2.4"/>`
  + `<path d="M-3 ${-18 - steam}q-4 -5 0 -10M4 ${-17 - steam}q-4 -5 0 -10" fill="none" stroke="${C.p1}" stroke-width="2.4" stroke-linecap="round"/></g>`
const paper = (rot: number) =>
  `<g transform="rotate(${rot} 100 132)"><rect x="80" y="110" width="40" height="46" rx="3" fill="${C.p3}" stroke="${C.p2}" stroke-width="2.2"/><path d="M87 121H113M87 129H113M87 137H104" stroke="${C.p1}" stroke-width="2.6" stroke-linecap="round"/></g>`
const star = (x: number, y: number, r: number) =>
  `<path d="M${x} ${y - r}Q${x + r * 0.18} ${y - r * 0.18} ${x + r} ${y}Q${x + r * 0.18} ${y + r * 0.18} ${x} ${y + r}Q${x - r * 0.18} ${y + r * 0.18} ${x - r} ${y}Q${x - r * 0.18} ${y - r * 0.18} ${x} ${y - r}Z" fill="${C.p2}"/>`

/** 坐姿时搭在桌面上的两只爪子（viewBox 坐标）：敲键盘两帧交替，看屏幕时平放 */
export const SIT_PAWS: Record<'sit' | 'sitType', [[number, number], [number, number]][]> = {
  sit: [[[80, 150], [112, 152]]],
  sitType: [[[78, 148], [110, 153]], [[78, 153], [110, 148]]],
}
const sitPaws = (pose: Pose, frame: number) => {
  const set = SIT_PAWS[pose as 'sit' | 'sitType']
  return set ? set[frame % set.length].map(([x, y]) => paw(x, y)).join('') : ''
}

/** 一帧仓仓的 SVG 内部（viewBox 0 0 200 200） */
export function cangSvg(prop: EmployeeProp, pose: Pose, frame = 0, withPaws = true): string {
  const wear = WEAR[prop] ?? ''
  const tuck = TUCK[prop] ?? ''
  const hand = HAND[prop]
  switch (pose) {
    case 'idle':
      return hand ? body({ paws: 'none' }) + wear + hand[0] + hand[1] : body({}) + wear
    case 'type': {
      const a = frame ? 4 : 0, b = frame ? 0 : 4
      return tuck + body({ paws: 'none', look: [0, 2] }) + wear + paw(84, 130 + a) + paw(116, 130 + b)
    }
    case 'coffee':
      return tuck + body({ paws: 'none', look: [3, -1] }) + wear + cup(122, 120, frame * 3) + paw(89, 127) + paw(116, 130)
    case 'file':
      return tuck + body({ paws: 'none', look: [1, -4] }) + wear + paper(-6) + paw(80, 136) + paw(120, 132)
    case 'done':
      return tuck + body({ paws: 'none', eyeMode: 'happy', blush: 1 }) + wear + paw(46, 84 - frame * 4) + paw(154, 84 - (1 - frame) * 4) + star(28, 56, 8) + star(172, 46, 6) + `<circle cx="178" cy="74" r="2.4" fill="${C.p2}"/>`
    case 'nap':
      return tuck + `<g transform="rotate(${frame ? -4 : -3} 100 184)">` + body({ eyeMode: 'closed', paws: 'hold' }) + wear + '</g>'
    case 'think':
      return tuck + body({ cheeks: true, look: [-3, -5], paws: 'chin' }) + wear
    case 'walk':
      return tuck + `<g transform="translate(0 ${frame ? 0 : -3})">` + body({ feet: frame ? 'run2' : 'run', paws: 'run', look: [4, -1] }) + wear + '</g>'
    case 'sad':
      return tuck + body({ look: [0, 4], paws: 'hold' }) + wear + `<path d="M154 66q-6 9 0 12q6-3 0-12Z" fill="${C.p1}"/>`
    case 'sit': case 'sitType':
      return tuck + body({ paws: 'none', feet: 'none', look: pose === 'sitType' ? [-4, 3] : [-3, 0] }) + wear + (withPaws ? sitPaws(pose, frame) : '')
    case 'sitThink':
      return tuck + body({ cheeks: true, look: [-3, -5], paws: 'chin', feet: 'none' }) + wear
    case 'sitCoffee':
      return tuck + body({ paws: 'none', feet: 'none', look: [3, -1] }) + wear + cup(122, 120, frame * 3) + paw(89, 127) + paw(116, 130)
    case 'sitHappy':
      return tuck + body({ paws: 'none', feet: 'none', eyeMode: 'happy', blush: 1 }) + wear + paw(46, 84 - frame * 4) + paw(154, 84 - (1 - frame) * 4)
    case 'sitSad':
      return tuck + body({ look: [0, 4], paws: 'hold', feet: 'none' }) + wear + `<path d="M154 66q-6 9 0 12q6-3 0-12Z" fill="${C.p1}"/>`
    case 'surprised':
      return tuck + body({ eyeMode: 'wide', look: [0, 0], paws: 'none' }) + wear + paw(48, 92) + paw(152, 92) + `<g stroke="${C.p2}" stroke-width="3" stroke-linecap="round"><path d="M100 30V20M78 36L72 28M122 36L128 28"/></g>`
  }
}

/** 动作 / 表情 → 姿势与帧 */
export function poseOf(act: Act, face: Face, prop: string | null, t: number, now: number, ghost: boolean, seated = false, still = false): { pose: Pose; frame: number } {
  const r = poseOf0(act, face, prop, t, now, ghost, seated)
  return still ? { pose: r.pose, frame: 0 } : r
}
function poseOf0(act: Act, face: Face, prop: string | null, t: number, now: number, ghost: boolean, seated: boolean): { pose: Pose; frame: number } {
  const blink = (hz: number) => (Math.floor(t * hz) % 2) as 0 | 1
  if (seated && !ghost) {
    if (act === 'type') return { pose: 'sitType', frame: blink(6) }
    if (act === 'think' || face === 'think') return { pose: 'sitThink', frame: 0 }
    if (act === 'coffee' || act === 'water') return { pose: 'sitCoffee', frame: blink(1.5) }
    if (act === 'jump' || act === 'wave' || act === 'selfie' || face === 'done' || face === 'happy') return { pose: 'sitHappy', frame: blink(3) }
    if (act === 'sad' || face === 'sad' || face === 'fail' || act === 'scratch') return { pose: 'sitSad', frame: 0 }
    return { pose: 'sit', frame: 0 }
  }
  if (ghost || face === 'surprised') return { pose: 'surprised', frame: 0 }
  if (act === 'walk') return { pose: 'walk', frame: blink(5) }
  if (face === 'wait' || act === 'give' || act === 'hang' || prop === 'file' || prop === 'frame') return { pose: 'file', frame: 0 }
  if (act === 'type') return { pose: 'type', frame: blink(6) }
  if (act === 'coffee' || act === 'water') return { pose: 'coffee', frame: blink(1.5) }
  if (act === 'nap' || face === 'sleep') return { pose: 'nap', frame: blink(0.5) }
  if (act === 'jump' || act === 'wave' || act === 'selfie' || face === 'done' || face === 'happy') return { pose: 'done', frame: blink(3) }
  if (act === 'sad' || face === 'sad' || face === 'fail' || act === 'scratch') return { pose: 'sad', frame: 0 }
  if (act === 'think' || face === 'think') return { pose: 'think', frame: 0 }
  void now
  return { pose: 'idle', frame: 0 }
}

// ---------- 栅格化缓存 ----------
const RES = 300 // 栅格边长（px），对应 viewBox 200
const cache = new Map<string, HTMLImageElement>()
export function cangImage(prop: EmployeeProp, pose: Pose, frame: number): HTMLImageElement | null {
  // 坐姿的爪子由场景单独画在桌面那一层，位图里不带
  if (pose === 'sit' || pose === 'sitType') frame = 0
  const key = `${prop}|${pose}|${frame}`
  let img = cache.get(key)
  if (!img) {
    img = new Image()
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" width="${RES}" height="${RES}">${cangSvg(prop, pose, frame, false)}</svg>`
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
    cache.set(key, img)
  }
  return img.complete && img.naturalWidth ? img : null
}
/** 预热：所有员工 × 常用姿势 */
export function warmCang(props: EmployeeProp[]) {
  for (const p of props) for (const { pose } of POSES) { cangImage(p, pose, 0); if (pose === 'type' || pose === 'walk' || pose === 'done' || pose === 'coffee' || pose === 'nap' || pose === 'sitCoffee' || pose === 'sitHappy') cangImage(p, pose, 1) }
}

export interface CangPose {
  gx: number; gy: number; lift: number; dir: Dir
  act: Act; t: number; face: Face; prop: EmployeeProp; carry: string | null; now: number
  highlight?: boolean; ghost?: boolean
  /** 0 = 站着，1 = 坐好；中间是坐下 / 起身的过程（身子往下沉，过半换坐姿） */
  sit?: number
  /** 减少动画：不弹跳、不呼吸，动作只取第一帧 */
  still?: boolean
}

/** 坐好时立牌往下沉多少（世界像素，缩放 1）：让桌面挡住身子下半截 */
export const SIT_SINK = 20
const SIZE = (CANG_H * VV * 200) / 156 // viewBox 里身体（耳尖 47 → 脚底 190）约占 143/200，再留一点道具余量

function cangPose(p: CangPose) {
  const sit = p.sit ?? 0
  return poseOf(p.act, p.face, p.carry, p.t, p.now, !!p.ghost, sit >= 0.5, !!p.still)
}
const sink = (p: CangPose) => SIT_SINK * Math.min(1, Math.max(0, p.sit ?? 0))

/** 在世界坐标（缩放 1 的像素）里画一只仓仓立牌；脚底对准 (gx, gy, lift) */
export function drawCang(ctx: CanvasRenderingContext2D, p: CangPose) {
  const { pose, frame } = cangPose(p)
  const img = cangImage(p.prop, pose, frame)
  if (!img) return
  const foot = iso(p.gx, p.gy, p.lift)
  const flip = pose === 'walk' && (p.dir === 1 || p.dir === 2)
  const hop = p.still ? 0 : pose === 'done' ? Math.abs(Math.sin(p.t * 5.2)) * 0.12 * VV : pose === 'idle' ? Math.sin(p.now / 520) * 0.008 * VV : 0
  ctx.save()
  ctx.translate(foot.x, foot.y - hop + sink(p))
  if (flip) ctx.scale(-1, 1)
  if (p.ghost) ctx.globalAlpha = 0.95
  if (p.highlight) ctx.filter = 'drop-shadow(0 0 3px rgba(20,20,20,.35))'
  ctx.drawImage(img, -SIZE / 2, -SIZE * (190 / 200), SIZE, SIZE)
  ctx.restore()
}

/** 坐姿的爪子：画在桌子之后（搭在桌面上），和身体同一套变换 */
export function drawCangPaws(ctx: CanvasRenderingContext2D, p: CangPose) {
  const { pose, frame } = cangPose(p)
  const set = SIT_PAWS[pose as 'sit' | 'sitType']
  if (!set) return
  const foot = iso(p.gx, p.gy, p.lift)
  const k = SIZE / 200
  ctx.save()
  ctx.translate(foot.x - SIZE / 2, foot.y + sink(p) - SIZE * (190 / 200))
  ctx.scale(k, k)
  ctx.fillStyle = C.ink
  for (const [x, y] of set[frame % set.length]) { ctx.beginPath(); ctx.ellipse(x, y, 8.5, 7.5, 0, 0, Math.PI * 2); ctx.fill() }
  ctx.restore()
}

export function rr(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath()
}
