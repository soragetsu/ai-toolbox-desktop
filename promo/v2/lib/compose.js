// 截图合成：把真实界面截图画进 canvas，再在上面做「还没发生」的状态——
// 用左右两侧的真实背景逐行插值补出一块干净背景，盖住之后才会出现的卡片 / 消息 / 数字。
// 不画任何新界面，只是按时间把截图里本来就有的内容逐步露出来。
import * as THREE from 'three'
import * as A from './assets.js'

export class ScreenCanvas {
  /** 读取截图（正向位图），按 maxW 缩放 */
  static async load(path, maxW) {
    const bm = await A.image(path, { max: maxW })
    return bm ? new ScreenCanvas(bm) : null
  }
  constructor(bm) {
    this.bm = bm
    this.W = bm.width; this.H = bm.height
    this.canvas = document.createElement('canvas')
    this.canvas.width = this.W; this.canvas.height = this.H
    this.g = this.canvas.getContext('2d', { willReadFrequently: true })
    this.g.drawImage(bm, 0, 0)
    this.tex = new THREE.CanvasTexture(this.canvas)
    this.tex.colorSpace = THREE.SRGBColorSpace
    this.tex.anisotropy = 8
    this.tex.userData.aspect = this.W / this.H
    this.users = []      // 共用这张 canvas 的贴图（glassScreen 会 clone），刷新时一起标记
  }
  /** 0..1 的截图坐标 → 像素矩形 */
  px([x0, y0, x1, y1]) { return [Math.round(x0 * this.W), Math.round(y0 * this.H), Math.round(x1 * this.W), Math.round(y1 * this.H)] }
  /**
   * 生成一块「干净背景」补丁：矩形 r（0..1 坐标）内每一行，用左侧 sl、右侧 sr 两段采样列（0..1 的 x 范围）的平均色做线性插值。
   * 返回 canvas，可以反复 drawImage。
   */
  bgPatch(r, sl, sr, src = this.bm) {
    const [x0, y0, x1, y1] = this.px(r)
    const w = Math.max(1, x1 - x0), h = Math.max(1, y1 - y0)
    const tmp = document.createElement('canvas'); tmp.width = this.W; tmp.height = this.H
    const tg = tmp.getContext('2d', { willReadFrequently: true }); tg.drawImage(src, 0, 0)
    const col = (xa, xb) => {
      const a = Math.round(xa * this.W), b = Math.max(a + 1, Math.round(xb * this.W))
      const d = tg.getImageData(a, y0, b - a, h).data, n = b - a
      const out = new Float32Array(h * 3)
      for (let y = 0; y < h; y++) for (let x = 0; x < n; x++) for (let c = 0; c < 3; c++) out[y * 3 + c] += d[(y * n + x) * 4 + c] / n
      return out
    }
    const L = col(sl[0], sl[1]), R = col(sr[0], sr[1])
    const p = document.createElement('canvas'); p.width = w; p.height = h
    const pg = p.getContext('2d'), img = pg.createImageData(w, h)
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const k = (x + 0.5) / w, i = (y * w + x) * 4
      for (let c = 0; c < 3; c++) img.data[i + c] = L[y * 3 + c] * (1 - k) + R[y * 3 + c] * k
      img.data[i + 3] = 255
    }
    pg.putImageData(img, 0, 0)
    tmp.width = tmp.height = 1
    return { canvas: p, x: x0, y: y0, w, h }
  }
  /** 矩形里最亮的像素颜色（用来取数字的字色） */
  brightest(r) {
    const [x0, y0, x1, y1] = this.px(r)
    const d = this.g.getImageData(x0, y0, Math.max(1, x1 - x0), Math.max(1, y1 - y0)).data
    let best = 0, rgb = [200, 200, 200]
    for (let i = 0; i < d.length; i += 4) { const l = d[i] + d[i + 1] + d[i + 2]; if (l > best) { best = l; rgb = [d[i], d[i + 1], d[i + 2]] } }
    return `rgb(${rgb.join(',')})`
  }
  reset() { this.g.drawImage(this.bm, 0, 0) }
  flush() { this.tex.needsUpdate = true; for (const t of this.users) t.needsUpdate = true }
}
