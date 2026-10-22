// 背景色经过 ACES 色调映射后会变暗变灰。这里把目标色（sRGB hex）反解成线性输入，
// 让纯色背景在成片里正好是墨 / 宣（PLAN-v2 §1.1 只允许这三种颜色）。
import * as THREE from 'three'

const IN = [[0.59719, 0.35458, 0.04823], [0.07600, 0.90834, 0.01566], [0.02840, 0.13383, 0.83777]]   // 行主序
const OUT = [[1.60475, -0.53108, -0.07367], [-0.10208, 1.10813, -0.00605], [-0.00327, -0.07276, 1.07602]]
const mul = (m, v) => [0, 1, 2].map((i) => m[i][0] * v[0] + m[i][1] * v[1] + m[i][2] * v[2])
const fit = (v) => v.map((x) => (x * (x + 0.0245786) - 0.000090537) / (x * (0.983729 * x + 0.432951) + 0.238081))

export function aces(lin, exposure = 1) {
  const c = mul(OUT, fit(mul(IN, lin.map((x) => x * exposure / 0.6))))
  return c.map((x) => Math.min(1, Math.max(0, x)))
}

const cache = new Map()
/** 返回一个线性 THREE.Color：经 ACES(exposure) 后等于 hex */
export function preTone(hex, exposure = 1) {
  const key = hex + '|' + exposure.toFixed(3)
  if (cache.has(key)) return cache.get(key).clone()
  const target = new THREE.Color(hex)   // 线性
  const tgt = [target.r, target.g, target.b]
  let x = tgt.slice()
  for (let it = 0; it < 200; it++) {
    const y = aces(x, exposure)
    let err = 0
    x = x.map((v, i) => { const d = tgt[i] - y[i]; err += Math.abs(d); return Math.max(0, v + d * (1 + v) * 1.5) })
    if (err < 1e-5) break
  }
  const c = new THREE.Color().setRGB(x[0], x[1], x[2], THREE.LinearSRGBColorSpace)
  cache.set(key, c)
  return c.clone()
}

/** 在 sRGB 编码空间里插值两种 hex，再反解（墨 ↔ 宣 过渡时颜色不发灰） */
export function preToneMix(hexA, hexB, k, exposure = 1) {
  const ch = (h, s) => (h >> s) & 255
  const m = (s) => Math.round(ch(hexA, s) + (ch(hexB, s) - ch(hexA, s)) * k)
  return preTone((m(16) << 16) | (m(8) << 8) | m(0), exposure)
}
