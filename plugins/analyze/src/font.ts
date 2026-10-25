import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/**
 * 拼图标签字体：得意黑 Smiley Sans（SIL OFL 1.1，随包在 apps/desktop/resources/fonts/，许可见同目录 SmileySans-OFL.txt）。
 * 只读 TrueType 的 cmap / hmtx 算字宽（标签分色、截断加「…」要知道每段文字多宽），不渲染、不加依赖。
 */

export const FONT_FILE = 'SmileySans-Oblique.ttf'

/** 字体路径：settings.fontsDir（主进程传入）→ 环境变量 → 从当前目录往上找仓库里的 resources/fonts（开发 / 测试） */
export function resolveFont(settings: Record<string, any> = {}): string | undefined {
  const dirs = [settings.fontsDir, process.env.TOOLBOX_FONTS_DIR].filter((d): d is string => typeof d === 'string' && Boolean(d))
  let d = process.cwd()
  for (let k = 0; k < 6; k++) {
    dirs.push(join(d, 'apps', 'desktop', 'resources', 'fonts'), join(d, 'resources', 'fonts'))
    const up = dirname(d)
    if (up === d) break
    d = up
  }
  return dirs.map((x) => join(x, FONT_FILE)).find((p) => existsSync(p))
}

export interface FontMetrics {
  /** 字号 size 下一段文字的宽度（像素） */
  width(text: string, size: number): number
  has(ch: string): boolean
}

const cache = new Map<string, FontMetrics>()

export function loadMetrics(path: string): FontMetrics {
  const hit = cache.get(path)
  if (hit) return hit
  const b = readFileSync(path)
  const tables: Record<string, number> = {}
  const n = b.readUInt16BE(4)
  for (let i = 0; i < n; i++) tables[b.toString('latin1', 12 + i * 16, 16 + i * 16)] = b.readUInt32BE(20 + i * 16)
  if (!(tables.head && tables.hhea && tables.hmtx && tables.cmap)) throw new Error(`字体缺少必要的表：${path}`)
  const upm = b.readUInt16BE(tables.head + 18)
  const numH = b.readUInt16BE(tables.hhea + 34)
  const adv = (g: number) => b.readUInt16BE(tables.hmtx + 4 * Math.min(g, numH - 1))
  const map = new Map<number, number>()
  const cm = tables.cmap
  const subs = b.readUInt16BE(cm + 2)
  let f12 = -1
  let f4 = -1
  for (let i = 0; i < subs; i++) {
    const pid = b.readUInt16BE(cm + 4 + i * 8)
    const eid = b.readUInt16BE(cm + 6 + i * 8)
    const off = cm + b.readUInt32BE(cm + 8 + i * 8)
    const fmt = b.readUInt16BE(off)
    if (fmt === 12 && (pid === 0 || (pid === 3 && eid === 10))) f12 = off
    if (fmt === 4 && (pid === 0 || (pid === 3 && eid === 1))) f4 = off
  }
  if (f12 >= 0) {
    const groups = b.readUInt32BE(f12 + 12)
    for (let i = 0; i < groups; i++) {
      const p = f12 + 16 + i * 12
      const s = b.readUInt32BE(p)
      const e = b.readUInt32BE(p + 4)
      const g = b.readUInt32BE(p + 8)
      for (let c = s; c <= e && c - s < 0x30000; c++) map.set(c, g + c - s)
    }
  } else if (f4 >= 0) {
    const segX2 = b.readUInt16BE(f4 + 6)
    const ends = f4 + 14
    const starts = ends + segX2 + 2
    const deltas = starts + segX2
    const ranges = deltas + segX2
    for (let i = 0; i < segX2 / 2; i++) {
      const e = b.readUInt16BE(ends + i * 2)
      const s = b.readUInt16BE(starts + i * 2)
      const delta = b.readInt16BE(deltas + i * 2)
      const ro = b.readUInt16BE(ranges + i * 2)
      for (let c = s; c <= e && c !== 0xffff; c++) {
        let g: number
        if (!ro) g = (c + delta) & 0xffff
        else {
          const gi = b.readUInt16BE(ranges + i * 2 + ro + (c - s) * 2)
          g = gi ? (gi + delta) & 0xffff : 0
        }
        if (g) map.set(c, g)
      }
    }
  }
  const m: FontMetrics = {
    has: (ch) => map.has(ch.codePointAt(0)!),
    width: (text, size) => {
      let u = 0
      for (const ch of text) u += adv(map.get(ch.codePointAt(0)!) ?? 0)
      return (u * size) / upm
    },
  }
  cache.set(path, m)
  return m
}

/** 按宽度截断：超出时截到能放下「…」为止（不折行，标签高度固定） */
export function fitText(m: FontMetrics, text: string, size: number, maxWidth: number): string {
  if (m.width(text, size) <= maxWidth) return text
  const cs = [...text]
  while (cs.length && m.width(cs.join('') + '…', size) > maxWidth) cs.pop()
  return cs.join('') + '…'
}
