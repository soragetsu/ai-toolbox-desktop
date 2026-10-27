// 改编声明见 plugins/render-kit/THIRD-PARTY-NOTICES.md（adu-motion-video 音效配方思路，MIT）

export const SYNTH_RATE = 48000

export type FilterKind = 'lowpass' | 'highpass' | 'bandpass'

/** 双二阶滤波器（RBJ cookbook），状态用 Float64，支持逐样本改截止频率（扫频） */
export class Biquad {
  private b0 = 1
  private b1 = 0
  private b2 = 0
  private a1 = 0
  private a2 = 0
  private x1 = 0
  private x2 = 0
  private y1 = 0
  private y2 = 0
  constructor(public kind: FilterKind, freq: number, public q = 0.707, public rate = SYNTH_RATE) {
    this.set(freq, q)
  }
  set(freq: number, q = this.q) {
    const f = Math.min(Math.max(freq, 20), this.rate * 0.45)
    const w = (2 * Math.PI * f) / this.rate
    const cos = Math.cos(w)
    const alpha = Math.sin(w) / (2 * Math.max(q, 0.05))
    let b0: number, b1: number, b2: number
    if (this.kind === 'lowpass') { b0 = (1 - cos) / 2; b1 = 1 - cos; b2 = b0 }
    else if (this.kind === 'highpass') { b0 = (1 + cos) / 2; b1 = -(1 + cos); b2 = b0 }
    else { b0 = alpha; b1 = 0; b2 = -alpha }
    const a0 = 1 + alpha
    this.b0 = b0 / a0
    this.b1 = b1 / a0
    this.b2 = b2 / a0
    this.a1 = (-2 * cos) / a0
    this.a2 = (1 - alpha) / a0
  }
  tick(x: number): number {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2
    this.x2 = this.x1
    this.x1 = x
    this.y2 = this.y1
    this.y1 = y
    return y
  }
  /** 整段滤波（返回新数组） */
  run(buf: Float32Array): Float32Array {
    const out = new Float32Array(buf.length)
    for (let i = 0; i < buf.length; i++) out[i] = this.tick(buf[i])
    return out
  }
}

export const lowpass = (buf: Float32Array, freq: number, q?: number) => new Biquad('lowpass', freq, q).run(buf)
export const highpass = (buf: Float32Array, freq: number, q?: number) => new Biquad('highpass', freq, q).run(buf)
export const bandpass = (buf: Float32Array, freq: number, q?: number) => new Biquad('bandpass', freq, q).run(buf)

export const samples = (seconds: number, rate = SYNTH_RATE) => Math.max(1, Math.round(seconds * rate))

/** 白噪声 [-1,1) */
export function noise(rnd: () => number, n: number): Float32Array {
  const out = new Float32Array(n)
  for (let i = 0; i < n; i++) out[i] = rnd() * 2 - 1
  return out
}

/** 指数衰减包络（t 秒） */
export const expDecay = (t: number, rate: number) => Math.exp(-rate * t)

/** 线性起音 + 指数衰减：attack 秒内从 0 升到 1 */
export const attackDecay = (t: number, attack: number, rate: number) => (t < attack ? t / attack : Math.exp(-rate * (t - attack)))

/** 正弦窗（0 → 1 → 0），用于嗖声整体起落 */
export const hump = (k: number) => Math.sin(Math.PI * Math.min(Math.max(k, 0), 1))

/** 首尾各 ms 毫秒的线性淡入淡出，避免咔哒 */
export function edgeFade(buf: Float32Array, inMs = 1, outMs = 5, rate = SYNTH_RATE) {
  const a = Math.round((inMs * rate) / 1000)
  const b = Math.round((outMs * rate) / 1000)
  for (let i = 0; i < a && i < buf.length; i++) buf[i] *= i / a
  for (let i = 0; i < b && i < buf.length; i++) buf[buf.length - 1 - i] *= i / b
}

/** 峰值归一到 peak（0–1）；全零保持全零 */
export function normalizePeak(buf: Float32Array, peak: number) {
  let m = 0
  for (let i = 0; i < buf.length; i++) m = Math.max(m, Math.abs(buf[i]))
  if (m < 1e-9) return
  const g = peak / m
  for (let i = 0; i < buf.length; i++) buf[i] *= g
}

/** 把 src 按 gain 叠加到 dst 的 offset 处（超出部分丢弃） */
export function mixInto(dst: Float32Array, src: Float32Array, offset = 0, gain = 1) {
  for (let i = 0; i < src.length && offset + i < dst.length; i++) dst[offset + i] += src[i] * gain
}
