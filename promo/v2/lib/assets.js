// 素材加载：按 assets/CONTRACT.md 的约定路径取文件。
// 缺失的素材只在控制台警告并返回 null，调用方必须跳过对应元素——绝不画占位图。
import * as THREE from 'three'

const BASE = new URL('../assets/', import.meta.url)
let files = null            // 素材目录清单（相对 assets/ 的路径集合）
const warned = new Set()

export function warn(msg) {
  if (warned.has(msg)) return
  warned.add(msg)
  console.warn('[素材缺失] ' + msg)
}

/** 读取素材清单：优先用本地服务的 /__manifest（实时列目录），否则读 assets/manifest.json */
export async function initAssets() {
  for (const u of [new URL('/__manifest', location.href), new URL('manifest.json', BASE)]) {
    try {
      const r = await fetch(u)
      if (r.ok) { files = new Set(await r.json()); return files }
    } catch { /* 换下一个 */ }
  }
  console.warn('[素材] 拿不到素材清单，按需逐个尝试加载')
  files = null
  return null
}

export const has = (p) => (files ? files.has(p) : true)
export const url = (p) => new URL(p, BASE).href

/** 列出某目录下（不含子目录）符合正则的文件，按名字排序 */
export function list(dir, re = /\.jpe?g$/i) {
  if (!files) return []
  const pre = dir.endsWith('/') ? dir : dir + '/'
  return [...files].filter((f) => f.startsWith(pre) && !f.slice(pre.length).includes('/') && re.test(f)).sort()
}
/** 列出某目录下的一级子目录 */
export function subdirs(dir) {
  if (!files) return []
  const pre = dir.endsWith('/') ? dir : dir + '/'
  const s = new Set()
  for (const f of files) if (f.startsWith(pre)) { const rest = f.slice(pre.length); if (rest.includes('/')) s.add(rest.split('/')[0]) }
  return [...s].sort()
}

export async function text(p) {
  if (!has(p)) { warn(p); return null }
  try { const r = await fetch(url(p)); if (!r.ok) throw 0; return await r.text() } catch { warn(p); return null }
}
export async function json(p) {
  const s = await text(p)
  if (s == null) return null
  try { return JSON.parse(s) } catch (e) { console.warn('[素材] JSON 解析失败 ' + p, e); return null }
}

// ---------- 图片 ----------
let texMax = 2048
export const setTexMax = (n) => { texMax = n }
export const getTexMax = () => texMax

// 大图（比如 5461×3072 的海报）用 <img>.decode() 会失败，所以统一走 fetch → createImageBitmap，
// 解码时直接缩到 texMax 以内。贴图用上下翻转的位图（flipY=false），画进 canvas 的用正向位图。
async function bitmap(p, { max = texMax, flip = false, quiet = false } = {}) {
  if (!has(p)) { if (!quiet) warn(p); return null }
  try {
    const r = await fetch(url(p))
    if (!r.ok) throw new Error('HTTP ' + r.status)
    const blob = await r.blob()
    const probe = await createImageBitmap(blob)
    const w = probe.width, h = probe.height
    const k = Math.min(1, max / Math.max(w, h))
    if (k >= 1 && !flip) return probe
    probe.close()
    const o = { imageOrientation: flip ? 'flipY' : 'from-image', resizeQuality: 'high' }
    if (k < 1) { o.resizeWidth = Math.round(w * k); o.resizeHeight = Math.round(h * k) }
    return await createImageBitmap(blob, o)
  } catch (e) { if (!quiet) warn(p + '（解码失败：' + e.message + '）'); return null }
}

/** 正向位图（用于画进 canvas） */
export function image(p, opts = {}) { return bitmap(p, opts) }

function bitmapTexture(bm) {
  const t = new THREE.Texture(bm)
  t.flipY = false                      // 位图已经上下翻转过
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 8
  t.needsUpdate = true
  t.userData.aspect = bm.width / bm.height
  return t
}

const texCache = new Map()
/** 静态贴图（预加载 + 缓存）。返回 THREE.Texture 或 null */
export function texture(p, { max } = {}) {
  const key = p + '|' + (max || texMax)
  if (!texCache.has(key)) texCache.set(key, bitmap(p, { max: max || texMax, flip: true }).then((bm) => (bm ? bitmapTexture(bm) : null)))
  return texCache.get(key)
}

/** 第一个存在的路径 */
export function first(...ps) { return ps.find((p) => has(p)) || null }

// ---------- JPEG 序列 ----------
/**
 * 视频帧序列：按时间选帧、换纹理。同一个 Texture 对象反复换 image。
 * 解码结果放 LRU 缓存，__seek 时 await 当前帧，并顺手预取后面几帧。
 * flip=true：给贴图用（上下翻转的位图）；false：给 canvas 图集用。
 */
export class FrameSeq {
  constructor(dir, { fps = 60, max = 0, re = /\.jpe?g$/i, loop = false, flip = true, cache = 24 } = {}) {
    this.dir = dir
    this.frames = list(dir, re)
    this.fps = fps
    this.loop = loop
    this.flip = flip
    this.max = max || texMax
    this.cache = new Map()
    this.cacheSize = cache
    this.tex = null
    this.cur = -1
    if (!this.frames.length) warn(dir + '/（帧序列为空）')
  }
  get ok() { return this.frames.length > 0 }
  get count() { return this.frames.length }
  get duration() { return this.frames.length / this.fps }
  indexAt(local) {
    const n = this.frames.length
    let i = Math.floor(local * this.fps + 1e-6)
    if (this.loop) i = ((i % n) + n) % n
    return Math.min(n - 1, Math.max(0, i))
  }
  _load(i) {
    if (this.cache.has(i)) { const v = this.cache.get(i); this.cache.delete(i); this.cache.set(i, v); return v }
    const pr = bitmap(this.frames[i], { max: this.max, flip: this.flip, quiet: true })
    this.cache.set(i, pr)
    while (this.cache.size > this.cacheSize) {
      const [k, v] = this.cache.entries().next().value
      this.cache.delete(k)
      if (k !== this.cur) v.then((bm) => bm && bm.close && bm.close())
    }
    return pr
  }
  /** 返回某一帧的位图 */
  async imageAt(local) {
    if (!this.ok) return null
    const i = this.indexAt(local)
    const im = await this._load(i)
    for (let k = 1; k <= 2; k++) { const j = this.loop ? (i + k) % this.count : i + k; if (j < this.count) this._load(j) }
    return im
  }
  /** 把纹理切到 local 秒对应的帧 */
  async seek(local) {
    if (!this.ok) return null
    const i = this.indexAt(local)
    const im = await this.imageAt(local)
    if (!im) return this.tex
    if (!this.tex) this.tex = bitmapTexture(im)
    if (this.cur !== i) { this.tex.image = im; this.tex.needsUpdate = true; this.cur = i }
    return this.tex
  }
  /** setup 阶段预加载首帧，拿到宽高比 */
  async prime() { return this.seek(0) }
}

/**
 * 视频墙纹理图集：N 条竖屏片段，每条占图集里的一格；每次 seek 把每条的当前帧画进格子，再整张上传。
 */
export class Atlas {
  constructor(seqs, { cellW = 256, cellH = 455, cols = 8 } = {}) {
    this.seqs = seqs
    this.cellW = cellW; this.cellH = cellH
    this.cols = Math.min(cols, Math.max(1, seqs.length))
    this.rows = Math.ceil(seqs.length / this.cols)
    this.canvas = document.createElement('canvas')
    this.canvas.width = this.cols * cellW
    this.canvas.height = this.rows * cellH
    this.g = this.canvas.getContext('2d')
    this.g.fillStyle = '#0B0B0C'
    this.g.fillRect(0, 0, this.canvas.width, this.canvas.height)
    this.tex = new THREE.CanvasTexture(this.canvas)
    this.tex.colorSpace = THREE.SRGBColorSpace
    this.tex.anisotropy = 8
    this.last = -1
  }
  /** 第 i 条在图集里的 UV 矩形 [u0, v0, u1, v1]（v 向上） */
  uv(i) {
    const c = i % this.cols, r = Math.floor(i / this.cols)
    const W = this.canvas.width, H = this.canvas.height
    return [c * this.cellW / W, 1 - (r + 1) * this.cellH / H, (c + 1) * this.cellW / W, 1 - r * this.cellH / H]
  }
  async seek(local) {
    const key = Math.round(local * 1000)
    if (key === this.last) return this.tex
    const ims = await Promise.all(this.seqs.map((s) => s.imageAt(local)))
    ims.forEach((im, i) => {
      if (!im) return
      const c = i % this.cols, r = Math.floor(i / this.cols)
      // cover 适配到 9:16 格子
      const k = Math.max(this.cellW / im.width, this.cellH / im.height)
      const w = im.width * k, h = im.height * k
      this.g.save()
      this.g.beginPath(); this.g.rect(c * this.cellW, r * this.cellH, this.cellW, this.cellH); this.g.clip()
      this.g.drawImage(im, c * this.cellW + (this.cellW - w) / 2, r * this.cellH + (this.cellH - h) / 2, w, h)
      this.g.restore()
    })
    this.tex.needsUpdate = true
    this.last = key
    return this.tex
  }
}
