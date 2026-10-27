// 配方思路改编自 adu-motion-video（MIT），声明见 plugins/render-kit/THIRD-PARTY-NOTICES.md；全部代码合成，不含任何采样素材
import { SYNTH_RATE, Biquad, attackDecay, bandpass, edgeFade, expDecay, highpass, hump, lowpass, mixInto, noise, normalizePeak, samples } from './dsp'
import { mulberry32, seedFrom } from './prng'

export type RecipeName = 'whoosh' | 'click' | 'pop' | 'hit' | 'stamp' | 'ding' | 'riser' | 'typing' | 'sparkle' | 'tick'

export interface Recipe {
  name: RecipeName
  /** 一句话说明音色意图（音色需人耳试听调整） */
  desc: string
  seconds: number
  /** 建议混音增益（ffmpeg volume），合成输出峰值已归一到 PEAK */
  gain: number
  /** 可被调用方覆盖的参数默认值 */
  params: Record<string, number>
  render(rnd: () => number, p: Record<string, number>, n: number): Float32Array
}

/** 合成输出的峰值（留余量，后级再加增益 / 叠加前不会削波） */
export const PEAK = 0.85

const TAU = 2 * Math.PI
/** 在 base 上做 ±spread（比例）的随机偏移 */
const jitter = (rnd: () => number, base: number, spread: number) => base * (1 + (rnd() * 2 - 1) * spread)

function sine(n: number, freqAt: (t: number) => number, ampAt: (t: number) => number): Float32Array {
  const out = new Float32Array(n)
  let ph = 0
  for (let i = 0; i < n; i++) {
    const t = i / SYNTH_RATE
    ph += (TAU * freqAt(t)) / SYNTH_RATE
    out[i] = Math.sin(ph) * ampAt(t)
  }
  return out
}

export const RECIPES: Record<RecipeName, Recipe> = {
  whoosh: {
    name: 'whoosh', desc: '带通噪声扫频的嗖声，整体呈山形', seconds: 0.45, gain: 0.35,
    params: { from: 500, to: 3200, q: 1.2 },
    render(rnd, p, n) {
      const src = noise(rnd, n)
      const f = new Biquad('bandpass', p.from, p.q)
      const out = new Float32Array(n)
      for (let i = 0; i < n; i++) {
        const k = i / n
        if (i % 32 === 0) f.set(p.from * Math.pow(p.to / p.from, k), p.q)
        out[i] = f.tick(src[i]) * hump(k) ** 1.5
      }
      return out
    },
  },
  click: {
    name: 'click', desc: '短促高频点按（高通噪声 + 小音高衰减）', seconds: 0.08, gain: 0.4,
    params: { freq: 2600, decay: 70 },
    render(rnd, p, n) {
      const f = jitter(rnd, p.freq, 0.08)
      const out = sine(n, () => f, (t) => expDecay(t, p.decay))
      const nz = highpass(noise(rnd, n), 3500)
      for (let i = 0; i < n; i++) out[i] = out[i] * 0.7 + nz[i] * 0.5 * expDecay(i / SYNTH_RATE, p.decay * 1.6)
      return out
    },
  },
  pop: {
    name: 'pop', desc: '气泡 / 弹出：音高快速下滑的短正弦', seconds: 0.18, gain: 0.5,
    params: { from: 720, to: 260, sweep: 38, decay: 22 },
    render(rnd, p, n) {
      const from = jitter(rnd, p.from, 0.1)
      return sine(n, (t) => p.to + (from - p.to) * Math.exp(-p.sweep * t), (t) => attackDecay(t, 0.002, p.decay))
    },
  },
  hit: {
    name: 'hit', desc: '低频重击：下滑正弦 + 低通噪声冲击', seconds: 0.5, gain: 0.5,
    params: { from: 170, to: 48, sweep: 22, decay: 8 },
    render(rnd, p, n) {
      const from = jitter(rnd, p.from, 0.06)
      const body = sine(n, (t) => p.to + (from - p.to) * Math.exp(-p.sweep * t), (t) => attackDecay(t, 0.002, p.decay))
      const thump = lowpass(noise(rnd, n), 900)
      for (let i = 0; i < n; i++) body[i] += thump[i] * 0.5 * expDecay(i / SYNTH_RATE, 30)
      return body
    },
  },
  stamp: {
    name: 'stamp', desc: '盖章 / 砸落：重击上叠一记短促中频拍击', seconds: 0.32, gain: 0.5,
    params: { from: 220, to: 70, sweep: 30, decay: 14 },
    render(rnd, p, n) {
      const from = jitter(rnd, p.from, 0.06)
      const body = sine(n, (t) => p.to + (from - p.to) * Math.exp(-p.sweep * t), (t) => attackDecay(t, 0.001, p.decay))
      const slap = bandpass(noise(rnd, n), jitter(rnd, 1800, 0.1), 0.9)
      for (let i = 0; i < n; i++) body[i] += slap[i] * 1.4 * expDecay(i / SYNTH_RATE, 55)
      return body
    },
  },
  ding: {
    name: 'ding', desc: '完成提示：基频 + 非整数倍泛音的铃声', seconds: 0.9, gain: 0.35,
    params: { freq: 1320, decay: 5.5 },
    render(rnd, p, n) {
      const f = jitter(rnd, p.freq, 0.03)
      const out = new Float32Array(n)
      for (const [mul, amp, dec] of [[1, 1, 1], [2.76, 0.35, 1.8], [5.4, 0.12, 3]] as const) {
        mixInto(out, sine(n, () => f * mul, (t) => attackDecay(t, 0.002, p.decay * dec)), 0, amp)
      }
      return out
    },
  },
  riser: {
    name: 'riser', desc: '蓄势上升：噪声带通上扫 + 上升正弦，渐强', seconds: 0.9, gain: 0.3,
    params: { from: 300, to: 4200, tone: 220 },
    render(rnd, p, n) {
      const src = noise(rnd, n)
      const f = new Biquad('bandpass', p.from, 2)
      const out = new Float32Array(n)
      for (let i = 0; i < n; i++) {
        const k = i / n
        if (i % 32 === 0) f.set(p.from * Math.pow(p.to / p.from, k * k), 2)
        out[i] = f.tick(src[i]) * k * k
      }
      mixInto(out, sine(n, (t) => p.tone * Math.pow(4, t / (n / SYNTH_RATE)), (t) => 0.25 * (t / (n / SYNTH_RATE)) ** 2), 0, 1)
      return out
    },
  },
  typing: {
    name: 'typing', desc: '单次键盘敲击（每个按键事件各自种子，音高略不同）', seconds: 0.07, gain: 0.35,
    params: { freq: 1500, decay: 90 },
    render(rnd, p, n) {
      const f = jitter(rnd, p.freq, 0.35)
      const nz = bandpass(noise(rnd, n), f, 1.4)
      const out = new Float32Array(n)
      for (let i = 0; i < n; i++) out[i] = nz[i] * expDecay(i / SYNTH_RATE, p.decay)
      return out
    },
  },
  sparkle: {
    name: 'sparkle', desc: '闪亮：4–5 个错开的高频短铃音', seconds: 0.6, gain: 0.3,
    params: { count: 5, base: 3200, decay: 16 },
    render(rnd, p, n) {
      const out = new Float32Array(n)
      for (let k = 0; k < p.count; k++) {
        const off = Math.round(rnd() * 0.25 * SYNTH_RATE)
        const f = p.base * (0.8 + rnd() * 1.1)
        mixInto(out, sine(n - off, () => f, (t) => attackDecay(t, 0.001, p.decay)), off, 0.5 + rnd() * 0.5)
      }
      return out
    },
  },
  tick: {
    name: 'tick', desc: '数字滚动的细碎滴答', seconds: 0.04, gain: 0.3,
    params: { freq: 1900, decay: 140 },
    render(rnd, p, n) {
      const f = jitter(rnd, p.freq, 0.05)
      return sine(n, () => f, (t) => attackDecay(t, 0.0005, p.decay))
    },
  },
}

export const RECIPE_NAMES = Object.keys(RECIPES) as RecipeName[]
export const isRecipe = (name: string): name is RecipeName => Object.prototype.hasOwnProperty.call(RECIPES, name)

/** 合成一个音效：同 name + 同 eventId + 同 params 恒得同一波形；峰值归一到 PEAK，首尾淡化防咔哒 */
export function synthesize(name: RecipeName, eventId: string, over: Record<string, number> = {}): Float32Array {
  const r = RECIPES[name]
  if (!r) throw new Error(`没有音效配方 ${name}`)
  const params = { ...r.params, ...over }
  const n = samples(r.seconds)
  const buf = r.render(mulberry32(seedFrom(`${name}:${eventId}`)), params, n)
  for (let i = 0; i < buf.length; i++) if (!Number.isFinite(buf[i])) buf[i] = 0
  edgeFade(buf, 0.5, 4)
  normalizePeak(buf, PEAK)
  return buf
}
