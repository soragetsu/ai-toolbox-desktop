/**
 * 最小 PNG 读取（只为「这一帧是不是全透明」）：8 位、非隔行的 RGBA / RGB / 灰度(+alpha)。读不了的格式返回 undefined（不判定）。
 */
import { inflateSync } from 'node:zlib'

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 }

/** 全部像素 alpha = 0 → true；有不透明像素 → false；格式不支持 → undefined */
export function pngFullyTransparent(png: Buffer): boolean | undefined {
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
  if (type === 0 || type === 2) return false // 没有 alpha 通道 = 不透明
  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * ch
  const prev = Buffer.alloc(stride)
  const cur = Buffer.alloc(stride)
  for (let y = 0; y < height; y++) {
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
    for (let i = ch - 1; i < stride; i += ch) if (cur[i] !== 0) return false
    cur.copy(prev)
  }
  return true
}
