import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { escapeFilterValue, runFfmpeg, toFfmpegPath } from '@toolbox/plugin-editor'
import { fitText, loadMetrics, type FontMetrics } from './font'
import { ffmpegFilters } from './media'
import { findPhrase } from './words'

/**
 * 证据产物（C1-C2-BRIEF §1.3 §3）：按时间印词的拼图页、单帧、截片段。全部本机 ffmpeg，产物放任务目录 evidence/，
 * 文件名带源时间，证据 id = 相对任务目录的路径（拼图页另有 id，格号用 #n）。
 * 取帧按帧号对齐：时间先落到源帧率的整帧上再 seek（-ss 在 -i 前 + 转码 = 精确 seek），同输入同参数两次输出一致。
 */

export interface EvidenceWord {
  id: string
  text: string
  startMs: number
  endMs: number
  approx?: boolean
}

export interface TilePageCell {
  n: number
  atMs: number
  wordIds: string[]
}

export interface TilePage {
  /** 证据 id，如 p-overview-01；引用某一格写 p-overview-01#3 */
  id: string
  /** 相对任务目录：evidence/overview-01.jpg（同名 .json 记录每格时间与词） */
  path: string
  startMs: number
  endMs: number
  cells: TilePageCell[]
}

export interface TileStyle {
  columns: number
  rows: number
  /** 格内画面宽（缩放前），竖屏默认 320、横屏 448 */
  cell: number
}

export interface TileLayout {
  columns: number
  rows: number
  cellW: number
  frameH: number
  labelH: number
  gap: number
  margin: number
  pageW: number
  pageH: number
  pad: number
  font: { line1: number; line2: number; line3: number }
  y: { line1: number; line2: number; line3: number }
}

/** 拼图标签与底色（BRIEF §3） */
export const TILE_COLORS = { page: '0x111111', label: '0x000000', white: '0xFFFFFF', yellow: '0xFFD84D', gray: '0x9A9A9A', dim: '0xC8C8C8' }
export const MAX_LONG_SIDE = 1536
export const MAX_CELLS = 90

const even = (n: number) => Math.max(2, 2 * Math.round(n / 2))

/** 版式：先按规格算整页，再等比缩到长边 ≤ 1536，标签按缩放后的尺寸直接画（字更清楚） */
export function tileLayout(srcW: number, srcH: number, o: Partial<TileStyle> = {}): TileLayout {
  const landscape = srcW > srcH * 1.2
  const columns = Math.max(1, Math.min(6, Math.round(o.columns ?? 3)))
  const rows = Math.max(1, Math.min(6, Math.round(o.rows ?? 3)))
  const cell = Math.max(160, Math.min(1080, o.cell ?? (landscape ? 448 : 320)))
  const ratio = srcW > 0 && srcH > 0 ? srcH / srcW : 16 / 9
  const raw = { cellW: cell, frameH: cell * ratio, labelH: 72, gap: 6, margin: 12 }
  const W = 2 * raw.margin + columns * raw.cellW + (columns - 1) * raw.gap
  const H = 2 * raw.margin + rows * (raw.frameH + raw.labelH) + (rows - 1) * raw.gap
  const k = Math.min(1, MAX_LONG_SIDE / Math.max(W, H))
  const cellW = even(raw.cellW * k)
  const frameH = even(raw.frameH * k)
  const labelH = even(raw.labelH * k)
  const gap = Math.max(2, Math.round(raw.gap * k))
  const margin = Math.max(4, Math.round(raw.margin * k))
  const s = (v: number) => Math.max(10, Math.round(v * k))
  return {
    columns, rows, cellW, frameH, labelH, gap, margin,
    pageW: even(2 * margin + columns * cellW + (columns - 1) * gap),
    pageH: even(2 * margin + rows * (frameH + labelH) + (rows - 1) * gap),
    pad: Math.round(8 * k),
    // 字号按 BRIEF §3：22 / 26 / 18（缩放前），三行塞进固定 72 高的标签区
    font: { line1: s(22), line2: s(26), line3: s(18) },
    y: { line1: Math.round(2 * k), line2: Math.round(24 * k), line3: Math.round(51 * k) },
  }
}

// ---------- 时间 ----------

/** 落到源帧率的整帧：返回该帧的毫秒时间与 seek 用的秒数（比帧时间早 1ms，保证取到这一帧） */
export function snapToFrame(atMs: number, fps: number): { atMs: number; seek: number; frame: number } {
  if (!(fps > 0)) return { atMs: Math.max(0, Math.round(atMs)), seek: Math.max(0, atMs) / 1000, frame: -1 }
  const frame = Math.max(0, Math.floor((atMs * fps) / 1000 + 1e-6))
  const exact = (frame * 1000) / fps
  return { atMs: Math.round(exact), seek: frame ? Math.max(0, exact - 1) / 1000 : 0, frame }
}

/** 标签时间码 mm:ss.cc */
export function clockCs(ms: number) {
  const cs = Math.round(Math.max(0, ms) / 10)
  const m = Math.floor(cs / 6000)
  const s = Math.floor((cs % 6000) / 100)
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`
}

/** 单帧时间码 mm:ss.mmm（与文件名同精度） */
export const clockMs = (ms: number) => {
  const v = Math.max(0, Math.round(ms))
  return `${String(Math.floor(v / 60000)).padStart(2, '0')}:${String(Math.floor((v % 60000) / 1000)).padStart(2, '0')}.${String(v % 1000).padStart(3, '0')}`
}

/** 文件名里的时间：t012.340（秒，毫秒精度） */
export const fileTime = (ms: number) => {
  const v = Math.max(0, Math.round(ms))
  return `t${String(Math.floor(v / 1000)).padStart(3, '0')}.${String(v % 1000).padStart(3, '0')}`
}

export interface SampleOptions {
  /** 每隔多少毫秒一格 */
  everyMs?: number
  /** 一共取几格 */
  frames?: number
  /** 都不给时：整片按约 1 秒一格（最多 36 格），给了时间段按时长取 4–9 格 */
  overview?: boolean
}

/** 取样时间：把区间切成 n 段，取每段中点（SPEC 附 A） */
export function sampleTimes(startMs: number, endMs: number, o: SampleOptions = {}): { atMs: number; from: number; to: number }[] {
  const span = Math.max(1, endMs - startMs)
  let n: number
  if (o.everyMs && o.everyMs > 0) n = Math.max(1, Math.round(span / o.everyMs))
  else if (o.frames && o.frames > 0) n = Math.round(o.frames)
  else n = o.overview ? Math.max(4, Math.min(36, Math.round(span / 1000))) : Math.max(4, Math.min(9, Math.round(span / 1000)))
  if (n > MAX_CELLS) throw new Error(`一次最多 ${MAX_CELLS} 格（现在要 ${n} 格），请缩小时间段或加大 every`)
  const step = span / n
  return Array.from({ length: n }, (_, i) => ({ atMs: Math.round(startMs + step * (i + 0.5)), from: Math.round(startMs + step * i), to: Math.round(startMs + step * (i + 1)) }))
}

// ---------- 标签 ----------

export interface LabelPiece { text: string; color: string; x: number; y: number; size: number }

const latinEdge = (a: string, b: string) => /[A-Za-z0-9]$/.test(a) && /^[A-Za-z0-9]/.test(b)
const joinWords = (ws: EvidenceWord[]) => ws.reduce((s, w) => s + (s && latinEdge(s, w.text) ? ' ' : '') + w.text, '')
const shown = (w: EvidenceWord) => w.text + (w.approx ? '≈' : '')

/** 这一刻正在说的词：atMs 落在 [start, end) */
export const wordsAt = (words: EvidenceWord[], atMs: number) => words.filter((w) => w.startMs <= atMs && atMs < w.endMs)

/** 截掉左边（保留靠近当前词的部分） */
function fitLeft(m: FontMetrics, text: string, size: number, max: number) {
  if (m.width(text, size) <= max) return text
  const cs = [...text]
  while (cs.length && m.width('…' + cs.join(''), size) > max) cs.shift()
  return '…' + cs.join('')
}

/**
 * 每格三行（BRIEF §3）：#格号 + 源时间码；此刻：正在说的字（黄色，approx 加 ≈；没有写「（无口播）」灰色）；
 * 前后各 4 个词的上下文，当前词方括号黄色、其余灰白。超宽截断加「…」，不折行。
 */
export function cellLabel(n: number, atMs: number, words: EvidenceWord[], L: TileLayout, m: FontMetrics, hasWords: boolean): LabelPiece[] {
  const max = L.cellW - 2 * L.pad
  const x0 = L.pad
  const out: LabelPiece[] = [{ text: fitText(m, `#${n}   ${clockCs(atMs)}`, L.font.line1, max), color: TILE_COLORS.white, x: x0, y: L.y.line1, size: L.font.line1 }]
  const cur = wordsAt(words, atMs)
  const prefix = '此刻：'
  const pw = m.width(prefix, L.font.line2)
  out.push({ text: prefix, color: TILE_COLORS.dim, x: x0, y: L.y.line2, size: L.font.line2 })
  if (cur.length) out.push({ text: fitText(m, cur.map(shown).join(' '), L.font.line2, max - pw), color: TILE_COLORS.yellow, x: x0 + Math.round(pw), y: L.y.line2, size: L.font.line2 })
  else out.push({ text: hasWords ? '（无口播）' : '（无转写）', color: TILE_COLORS.gray, x: x0 + Math.round(pw), y: L.y.line2, size: L.font.line2 })
  if (!words.length) return out
  // 第 3 行：上下文
  const idx = cur.length ? words.indexOf(cur[0]) : words.findIndex((w) => w.startMs > atMs)
  const curEnd = cur.length ? words.indexOf(cur[cur.length - 1]) + 1 : idx < 0 ? words.length : idx
  const curStart = cur.length ? idx : curEnd
  const before = words.slice(Math.max(0, curStart - 4), curStart)
  const after = words.slice(curEnd, curEnd + 4)
  const size = L.font.line3
  const mid = cur.length ? `[${joinWords(cur)}]` : ' | '
  const midW = m.width(mid, size)
  const side = Math.max(0, (max - midW) / 2)
  const left = (curStart - 4 > 0 ? '…' : '') + joinWords(before)
  const right = joinWords(after) + (curEnd + 4 < words.length ? '…' : '')
  const lt = left ? fitLeft(m, left + (cur.length && latinEdge(left, cur[0].text) ? ' ' : ''), size, side) : ''
  const lw = m.width(lt, size)
  const rt = right ? fitText(m, (cur.length && latinEdge(cur[cur.length - 1].text, right) ? ' ' : '') + right, size, max - lw - midW) : ''
  let x = x0
  if (lt) { out.push({ text: lt, color: TILE_COLORS.dim, x, y: L.y.line3, size }); x += Math.round(lw) }
  out.push({ text: mid, color: TILE_COLORS.yellow, x, y: L.y.line3, size })
  x += Math.round(midW)
  if (rt) out.push({ text: rt, color: TILE_COLORS.dim, x, y: L.y.line3, size })
  return out
}

const drawtext = (font: string, p: LabelPiece, yBase: number) =>
  `drawtext=fontfile=${escapeFilterValue(toFfmpegPath(font))}:expansion=none:text=${escapeFilterValue(p.text)}:fontsize=${p.size}:fontcolor=${p.color}:x=${p.x}:y=${yBase + p.y}`

// ---------- 拼图页 ----------

export interface TilesSource {
  path: string
  width: number
  height: number
  fps: number
  durationMs: number
}

export interface RenderTilesInput {
  source: TilesSource
  /** 任务目录（产物写到 dir/evidence/） */
  dir: string
  /** 页名前缀（不含页号），如 overview、t012.340-t015.000 */
  name: string
  samples: { atMs: number; from: number; to: number }[]
  words: EvidenceWord[]
  style?: Partial<TileStyle>
  ffmpeg: string
  /** 得意黑字体文件；没有或 ffmpeg 不带 drawtext 时不印标签（.json 照写） */
  font?: string
  onPage?: (done: number, total: number) => void
}

export interface RenderTilesResult {
  pages: TilePage[]
  /** 标签没印上的原因（ffmpeg 不带 drawtext / 找不到字体） */
  unlabeled?: string
}

export async function renderTiles(i: RenderTilesInput): Promise<RenderTilesResult> {
  const L = tileLayout(i.source.width, i.source.height, i.style)
  const per = L.columns * L.rows
  const outDir = join(i.dir, 'evidence')
  await mkdir(outDir, { recursive: true })
  let unlabeled: string | undefined
  if (!i.font) unlabeled = '找不到得意黑字体文件（resources/fonts/SmileySans-Oblique.ttf）'
  else if (!(await ffmpegFilters(i.ffmpeg)).has('drawtext')) unlabeled = '当前 FFmpeg 没有编译 drawtext（libfreetype）'
  const metrics = !unlabeled && i.font ? loadMetrics(i.font) : undefined
  const snapped = i.samples.map((s) => ({ ...s, snap: snapToFrame(Math.min(s.atMs, Math.max(0, i.source.durationMs - 1)), i.source.fps) }))
  const total = Math.ceil(snapped.length / per)
  const pages: TilePage[] = []
  for (let p = 0; p < total; p++) {
    const chunk = snapped.slice(p * per, (p + 1) * per)
    const base = `${i.name}-${String(p + 1).padStart(2, '0')}`
    const args = ['-y', '-hide_banner', '-loglevel', 'error', '-nostdin']
    for (const c of chunk) args.push('-ss', c.snap.seek.toFixed(6), '-i', i.source.path)
    // 最后一页不满时只保留用到的行
    const usedRows = Math.ceil(chunk.length / L.columns)
    const pageH = even(L.pageH - (L.rows - usedRows) * (L.frameH + L.labelH + L.gap))
    const f: string[] = [`color=c=${TILE_COLORS.page}:s=${L.pageW}x${pageH}:d=1,format=rgb24[bg0]`]
    const cells: TilePageCell[] = []
    chunk.forEach((c, k) => {
      const n = k + 1
      const atMs = c.snap.atMs
      const chain = [
        `[${k}:v]trim=end_frame=1,setpts=PTS-STARTPTS`,
        `scale=${L.cellW}:${L.frameH}:force_original_aspect_ratio=decrease`,
        `pad=${L.cellW}:${L.frameH}:(ow-iw)/2:(oh-ih)/2:color=black`,
        'setsar=1,format=rgb24',
        `pad=${L.cellW}:${L.frameH + L.labelH}:0:0:color=${TILE_COLORS.label}`,
      ]
      if (metrics && i.font) for (const piece of cellLabel(n, atMs, i.words, L, metrics, i.words.length > 0)) chain.push(drawtext(i.font, piece, L.frameH))
      f.push(`${chain.join(',')}[c${k}]`)
      const col = k % L.columns
      const row = Math.floor(k / L.columns)
      const x = L.margin + col * (L.cellW + L.gap)
      const y = L.margin + row * (L.frameH + L.labelH + L.gap)
      f.push(`[bg${k}][c${k}]overlay=${x}:${y}:eof_action=repeat[bg${k + 1}]`)
      cells.push({ n, atMs, wordIds: wordsAt(i.words, atMs).map((w) => w.id) })
    })
    const jpg = join(outDir, `${base}.jpg`)
    args.push('-filter_complex', f.join(';'), '-map', `[bg${chunk.length}]`, '-frames:v', '1', '-q:v', '3', '-fflags', '+bitexact', '-flags:v', '+bitexact', '-update', '1', jpg)
    await runFfmpeg(args, { ffmpegPath: i.ffmpeg })
    const page: TilePage = { id: `p-${base}`, path: `evidence/${base}.jpg`, startMs: chunk[0].from, endMs: chunk[chunk.length - 1].to, cells }
    await writeFile(join(outDir, `${base}.json`), JSON.stringify({ id: page.id, startMs: page.startMs, endMs: page.endMs, cells }, null, 2), 'utf8')
    pages.push(page)
    i.onPage?.(p + 1, total)
  }
  return { pages, ...(unlabeled ? { unlabeled } : {}) }
}

// ---------- 按短语定位 ----------

/** around 规则（SPEC 附 A）：多处匹配且没给 occurrence → 报错并列出每处时间；occurrence 从 1 开始 */
export function locatePhrase(words: EvidenceWord[], phrase: string, occurrence?: number) {
  const hits = findPhrase(words, phrase)
  if (!hits.length) throw new Error(`转写里找不到「${phrase}」（按字匹配，去掉标点、空白、大小写后要连续相等）`)
  const list = hits.map((h, k) => `第 ${k + 1} 处 ${clockCs(h.startMs)}–${clockCs(h.endMs)}`).join('；')
  if (occurrence === undefined) {
    if (hits.length > 1) throw new Error(`「${phrase}」出现了 ${hits.length} 处：${list}。请用 occurrence 指定第几处`)
    return hits[0]
  }
  if (!Number.isInteger(occurrence) || occurrence < 1 || occurrence > hits.length) throw new Error(`occurrence 超出范围：「${phrase}」只有 ${hits.length} 处（${list}）`)
  return hits[occurrence - 1]
}

// ---------- 单帧 / 截片段 ----------

/** 单帧：文件名 t012.340.jpg，右下角烧源时间码（得意黑，黑底白字）；宽最多 720 */
export async function grabEvidenceFrame(o: { source: TilesSource; dir: string; atMs: number; ffmpeg: string; font?: string; drawtext: boolean }): Promise<{ path: string; atMs: number }> {
  const snap = snapToFrame(Math.min(o.atMs, Math.max(0, o.source.durationMs - 1)), o.source.fps)
  const outDir = join(o.dir, 'evidence')
  await mkdir(outDir, { recursive: true })
  const name = `${fileTime(snap.atMs)}.jpg`
  const w = even(Math.min(720, o.source.width || 720))
  const vf = [`scale=${w}:-2`]
  if (o.drawtext && o.font) {
    const size = Math.max(14, Math.round(w / 22))
    vf.push(`drawtext=fontfile=${escapeFilterValue(toFfmpegPath(o.font))}:expansion=none:text=${escapeFilterValue(clockMs(snap.atMs))}:fontsize=${size}:fontcolor=white:box=1:boxcolor=black@0.7:boxborderw=${Math.round(size / 3)}:x=w-tw-${Math.round(size / 2)}:y=h-th-${Math.round(size / 2)}`)
  }
  await runFfmpeg(['-y', '-hide_banner', '-loglevel', 'error', '-nostdin', '-ss', snap.seek.toFixed(6), '-i', o.source.path, '-frames:v', '1', '-vf', vf.join(','), '-q:v', '3', '-fflags', '+bitexact', '-flags:v', '+bitexact', '-update', '1', join(outDir, name)], { ffmpegPath: o.ffmpeg })
  return { path: `evidence/${name}`, atMs: snap.atMs }
}

/** 截片段：mp4（H.264 + AAC），labelTime 时左上角烧源时间码（随画面走） */
export async function cutEvidence(o: { source: TilesSource & { hasAudio: boolean }; dir: string; startMs: number; endMs: number; ffmpeg: string; font?: string; labelTime: boolean }): Promise<{ path: string; startMs: number; endMs: number }> {
  const a = snapToFrame(o.startMs, o.source.fps)
  const endMs = Math.min(o.source.durationMs, Math.max(a.atMs + 1, Math.round(o.endMs)))
  const outDir = join(o.dir, 'evidence')
  await mkdir(outDir, { recursive: true })
  const name = `cut-${fileTime(a.atMs)}-${fileTime(endMs)}.mp4`
  const w = even(Math.min(720, o.source.width || 720))
  const vf = [`scale=${w}:-2`, 'format=yuv420p']
  if (o.labelTime && o.font) {
    const size = Math.max(14, Math.round(w / 22))
    // 源时间 = 片段内时间 + 起点；pts 的 hms 格式只到毫秒
    const text = `%{pts:hms:${(a.atMs / 1000).toFixed(3)}}`
    vf.push(`drawtext=fontfile=${escapeFilterValue(toFfmpegPath(o.font))}:text=${escapeFilterValue(text)}:fontsize=${size}:fontcolor=white:box=1:boxcolor=black@0.7:boxborderw=${Math.round(size / 3)}:x=${Math.round(size / 2)}:y=${Math.round(size / 2)}`)
  }
  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-nostdin', '-ss', a.seek.toFixed(6), '-i', o.source.path, '-t', ((endMs - a.atMs) / 1000).toFixed(3), '-vf', vf.join(','), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20']
  if (o.source.hasAudio) args.push('-c:a', 'aac', '-b:a', '128k')
  else args.push('-an')
  args.push('-movflags', '+faststart', join(outDir, name))
  await runFfmpeg(args, { ffmpegPath: o.ffmpeg })
  return { path: `evidence/${name}`, startMs: a.atMs, endMs }
}
