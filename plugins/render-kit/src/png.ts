/**
 * 最小 PNG 读取：8 位、非隔行的 RGBA / RGB / 灰度(+alpha)。读不了的格式返回 undefined（不判定）。
 * - pngFullyTransparent：这一帧是不是全透明；
 * - decodePng / pngDiff：确定性自检按「解码后的像素」比较两次截图（不比 PNG 字节：同样的像素换个滤波 / 压缩参数字节就不同），
 *   并给出差异像素比例、最大通道差、差异外接框，让智能体看得出「差在哪个角」。
 */
import { inflateSync } from 'node:zlib'

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 }

interface Header { width: number; height: number; type: number; ch: number; idat: Buffer[] }

function header(png: Buffer): Header | undefined {
  if (png.length < 33 || png.readUInt32BE(0) !== 0x89504e47) return undefined
  let off = 8
  let width = 0
  let height = 0
  let depth = 0
  let type = -1
  let interlace = 0
  const idat: Buffer[] = []
  while (off + 8 <= png.length) {
    const len = png.readUInt32BE(off)
    const kind = png.toString('latin1', off + 4, off + 8)
    const data = png.subarray(off + 8, off + 8 + len)
    if (kind === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      depth = data[8]
      type = data[9]
      interlace = data[12]
    } else if (kind === 'IDAT') idat.push(data)
    else if (kind === 'IEND') break
    off += 12 + len
  }
  const ch = CHANNELS[type]
  if (!ch || depth !== 8 || interlace !== 0 || !width || !height) return undefined
  return { width, height, type, ch, idat }
}

/** 逐行反滤波；onRow 返回 false 时提前停止。数据坏 / 不够 → 返回 false（调用方当作读不了） */
function eachRow(h: Header, onRow: (row: Buffer, y: number) => boolean | void): boolean {
  let raw: Buffer
  try { raw = inflateSync(Buffer.concat(h.idat)) } catch { return false }
  const { ch } = h
  const stride = h.width * ch
  if (raw.length < h.height * (stride + 1)) return false
  const prev = Buffer.alloc(stride)
  const cur = Buffer.alloc(stride)
  for (let y = 0; y < h.height; y++) {
    const base = y * (stride + 1)
    const filter = raw[base]
    for (let i = 0; i < stride; i++) {
      const x = raw[base + 1 + i]
      const a = i >= ch ? cur[i - ch] : 0
      const b = prev[i]
      const c = i >= ch ? prev[i - ch] : 0
      let v: number
      switch (filter) {
        case 1: v = x + a; break
        case 2: v = x + b; break
        case 3: v = x + ((a + b) >> 1); break
        case 4: {
          const p = a + b - c
          const pa = Math.abs(p - a)
          const pb = Math.abs(p - b)
          const pc = Math.abs(p - c)
          v = x + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c)
          break
        }
        default: v = x
      }
      cur[i] = v & 0xff
    }
    if (onRow(cur, y) === false) return true
    cur.copy(prev)
  }
  return true
}

/** 全部像素 alpha = 0 → true；有不透明像素 → false；格式不支持 → undefined */
export function pngFullyTransparent(png: Buffer): boolean | undefined {
  const h = header(png)
  if (!h) return undefined
  if (h.type === 0 || h.type === 2) return false // 没有 alpha 通道 = 不透明
  let clear = true
  const ok = eachRow(h, (row) => {
    for (let i = h.ch - 1; i < row.length; i += h.ch) if (row[i] !== 0) { clear = false; return false }
  })
  return ok ? clear : undefined
}

/** 解码成 RGBA（每像素 4 字节）；格式不支持 → undefined */
export function decodePng(png: Buffer): { width: number; height: number; rgba: Buffer } | undefined {
  const h = header(png)
  if (!h) return undefined
  const rgba = Buffer.alloc(h.width * h.height * 4)
  const ok = eachRow(h, (row, y) => {
    const o = y * h.width * 4
    for (let x = 0; x < h.width; x++) {
      const s = x * h.ch
      const d = o + x * 4
      if (h.type === 6) { rgba[d] = row[s]; rgba[d + 1] = row[s + 1]; rgba[d + 2] = row[s + 2]; rgba[d + 3] = row[s + 3] }
      else if (h.type === 2) { rgba[d] = row[s]; rgba[d + 1] = row[s + 1]; rgba[d + 2] = row[s + 2]; rgba[d + 3] = 255 }
      else if (h.type === 4) { rgba[d] = rgba[d + 1] = rgba[d + 2] = row[s]; rgba[d + 3] = row[s + 1] }
      else { rgba[d] = rgba[d + 1] = rgba[d + 2] = row[s]; rgba[d + 3] = 255 }
    }
  })
  return ok ? { width: h.width, height: h.height, rgba } : undefined
}

export interface PngDiff {
  /** 两张图尺寸不同（此时 changed = total） */
  sizeMismatch?: { a: [number, number]; b: [number, number] }
  width: number
  height: number
  /** 有任一通道不同的像素数 */
  changed: number
  total: number
  /** changed / total */
  ratio: number
  /** 所有不同像素里最大的单通道差（0–255）：1–2 多半是抗锯齿 / 局部重绘抖动，大的是画面内容不同 */
  maxDelta: number
  /** 差异像素的外接框（左上角 x, y 与宽高） */
  box?: { x: number; y: number; w: number; h: number }
}

/** 逐像素比较两张 PNG（解码后 RGBA）；任一张读不了 → undefined（调用方退回字节比较） */
export function pngDiff(a: Buffer, b: Buffer): PngDiff | undefined {
  const da = decodePng(a)
  const db = decodePng(b)
  if (!da || !db) return undefined
  if (da.width !== db.width || da.height !== db.height) {
    const total = Math.max(da.width * da.height, db.width * db.height)
    return { sizeMismatch: { a: [da.width, da.height], b: [db.width, db.height] }, width: da.width, height: da.height, changed: total, total, ratio: 1, maxDelta: 255 }
  }
  const { width, height } = da
  let changed = 0
  let maxDelta = 0
  let x0 = width
  let y0 = height
  let x1 = -1
  let y1 = -1
  for (let p = 0, y = 0; y < height; y++) {
    for (let x = 0; x < width; x++, p += 4) {
      let d = 0
      for (let k = 0; k < 4; k++) { const v = Math.abs(da.rgba[p + k] - db.rgba[p + k]); if (v > d) d = v }
      if (!d) continue
      changed++
      if (d > maxDelta) maxDelta = d
      if (x < x0) x0 = x
      if (x > x1) x1 = x
      if (y < y0) y0 = y
      if (y > y1) y1 = y
    }
  }
  const total = width * height
  return { width, height, changed, total, ratio: changed / total, maxDelta, ...(changed ? { box: { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 } } : {}) }
}

/** 差异框在画面的哪个位置（中文：左上 / 正中 / 右下 / 整幅…） */
export function boxRegion(box: { x: number; y: number; w: number; h: number }, width: number, height: number): string {
  if (box.w >= width * 0.8 && box.h >= height * 0.8) return '几乎整幅'
  const cx = (box.x + box.w / 2) / width
  const cy = (box.y + box.h / 2) / height
  const col = cx < 1 / 3 ? '左' : cx > 2 / 3 ? '右' : '中'
  const row = cy < 1 / 3 ? '上' : cy > 2 / 3 ? '下' : '中'
  if (row === '中' && col === '中') return '正中'
  if (row === '中') return col === '左' ? '左侧中部' : '右侧中部'
  if (col === '中') return row === '上' ? '上方中间' : '下方中间'
  return `${col}${row}角`
}
