/**
 * 字幕样式模板（ASS force_style）。
" * 使用时由 srtToAss 生成完整 ASS 文件，9:16 / 16:9 / 1:1 下字幕视觉大小一致。
 * 颜色为 ASS 的 &HAABBGGRR（注意是 BGR 顺序，AA=00 不透明）。
 */
export type SubtitleStyleId = 'classic' | 'yellow' | 'box' | 'brand' | 'title' | 'minimal'

export interface SubtitleStyle {
  id: SubtitleStyleId
  name: string
  desc: string
  /** 给前端做样式预览用的 CSS 近似 */
  preview: { color: string; stroke?: string; bg?: string; position: 'bottom' | 'top'; bold?: boolean }
  ass: Record<string, string | number>
}

export const SUBTITLE_STYLES: Record<SubtitleStyleId, SubtitleStyle> = {
  classic: {
    id: 'classic',
    name: '经典白字',
    desc: '白字黑描边，适配大多数场景',
    preview: { color: '#ffffff', stroke: '#000000', position: 'bottom' },
    ass: {
      FontSize: 15,
      PrimaryColour: '&H00FFFFFF',
      OutlineColour: '&H00000000',
      BorderStyle: 1,
      Outline: 2,
      Shadow: 0,
      Alignment: 2,
      MarginV: 40,
    },
  },
  yellow: {
    id: 'yellow',
    name: '带货黄字',
    desc: '粗体亮黄 + 厚描边，强调卖点',
    preview: { color: '#ffd400', stroke: '#000000', position: 'bottom', bold: true },
    ass: {
      FontSize: 18,
      Bold: 1,
      PrimaryColour: '&H0000D4FF',
      OutlineColour: '&H00000000',
      BorderStyle: 1,
      Outline: 3,
      Shadow: 1,
      Alignment: 2,
      MarginV: 44,
    },
  },
  box: {
    id: 'box',
    name: '黑底白字',
    desc: '半透明底框，背景复杂也清晰',
    preview: { color: '#ffffff', bg: 'rgba(0,0,0,.6)', position: 'bottom' },
    ass: {
      FontSize: 15,
      PrimaryColour: '&H00FFFFFF',
      OutlineColour: '&H66000000',
      BackColour: '&H66000000',
      BorderStyle: 3,
      Outline: 4,
      Shadow: 0,
      Alignment: 2,
      MarginV: 40,
    },
  },
  brand: {
    id: 'brand',
    name: '品牌紫边',
    desc: '白字 + 紫色描边，品牌感',
    preview: { color: '#ffffff', stroke: '#8b5cf6', position: 'bottom', bold: true },
    ass: {
      FontSize: 17,
      Bold: 1,
      PrimaryColour: '&H00FFFFFF',
      OutlineColour: '&H00F65C8B',
      BackColour: '&H80EED322',
      BorderStyle: 1,
      Outline: 3,
      Shadow: 2,
      Alignment: 2,
      MarginV: 42,
    },
  },
  title: {
    id: 'title',
    name: '顶部标题',
    desc: '大字放在画面上方，适合口播标题',
    preview: { color: '#ffffff', stroke: '#000000', position: 'top', bold: true },
    ass: {
      FontSize: 21,
      Bold: 1,
      PrimaryColour: '&H00FFFFFF',
      OutlineColour: '&H00000000',
      BorderStyle: 1,
      Outline: 3,
      Shadow: 1,
      Alignment: 8,
      MarginV: 36,
    },
  },
  minimal: {
    id: 'minimal',
    name: '简约细字',
    desc: '小字号细描边，不抢画面',
    preview: { color: '#f4f4f5', stroke: 'rgba(0,0,0,.6)', position: 'bottom' },
    ass: {
      FontSize: 13,
      PrimaryColour: '&H00F5F4F4',
      OutlineColour: '&H99000000',
      BorderStyle: 1,
      Outline: 1,
      Shadow: 1,
      Alignment: 2,
      MarginV: 30,
    },
  },
}

const PLATFORM = (globalThis as { process?: { platform?: string } }).process?.platform

export const DEFAULT_SUBTITLE_FONT =
  // 该文件也会被渲染进程（浏览器环境）导入，不能直接访问 process
  PLATFORM === 'win32' ? 'Microsoft YaHei' : PLATFORM === 'darwin' ? 'PingFang SC' : 'Noto Sans CJK SC'

const assTime = (t: number) => {
  const cs = Math.max(0, Math.round(t * 100))
  const h = Math.floor(cs / 360000),
    m = Math.floor((cs % 360000) / 6000),
    sec = Math.floor((cs % 6000) / 100)
  return `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`
}
const srtTime = (s: string) => {
  const m = /(\d+):(\d{1,2}):(\d{1,2})[,.](\d{1,3})/.exec(s)
  return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4].padEnd(3, '0') / 1000 : NaN
}

export interface Cue {
  start: number
  end: number
  text: string
}

/** 解析 SRT（容忍 BOM、CRLF、缺序号） */
export function parseSrt(src: string): Cue[] {
  const cues: Cue[] = []
  for (const block of src
    .replace(/^\ufeff/, '')
    .replace(/\r/g, '')
    .split(/\n\s*\n/)) {
    const lines = block.split('\n').filter((l) => l.trim() !== '')
    const ti = lines.findIndex((l) => l.includes('-->'))
    if (ti < 0) continue
    const [a, b] = lines[ti].split('-->')
    const start = srtTime(a),
      end = srtTime(b)
    const text = lines
      .slice(ti + 1)
      .join('\n')
      .trim()
    if (Number.isFinite(start) && Number.isFinite(end) && end > start && text) cues.push({ start, end, text })
  }
  return cues
}

/**
 * 按模板把 SRT 转为完整 ASS（自带 PlayRes 与样式）。
 * 不用 force_style：不同 libass 版本对 Alignment 等覆盖字段解释不一致（会把 8 当旧 SSA 值），转成 ASS 结果稳定。
 * 字号/边距以“画面短边 = 288 单位”为基准，竖屏字号放大 1.2 倍并抬高底边距，避开抖音等平台底部 UI。
 */
export function srtToAss(srt: string, id: SubtitleStyleId = 'classic', font = DEFAULT_SUBTITLE_FONT, width = 1080, height = 1920) {
  const st = SUBTITLE_STYLES[id] ?? SUBTITLE_STYLES.classic
  const portrait = height / width > 1.2
  const unit = Math.min(width, height) / (portrait ? 240 : 288)
  const a = st.ass
  const num = (k: string, d: number) => Number(a[k] ?? d)
  const col = (k: string, d: string) => String(a[k] ?? d)
  const style = [
    'Default',
    font.replace(/,/g, ' '),
    num('FontSize', 16),
    col('PrimaryColour', '&H00FFFFFF'),
    '&H000000FF',
    col('OutlineColour', '&H00000000'),
    col('BackColour', '&H80000000'),
    num('Bold', 0) ? -1 : 0,
    0,
    0,
    0,
    100,
    100,
    0,
    0,
    num('BorderStyle', 1),
    num('Outline', 2),
    num('Shadow', 0),
    num('Alignment', 2),
    16,
    16,
    Math.round(num('MarginV', 30) * (portrait ? 2.6 : 1)),
    1,
  ].join(',')
  const esc = (t: string) =>
    t
      .replace(/[{}]/g, (c) => (c === '{' ? '｛' : '｝'))
      .replace(/<\s*(b|i|u|s)\s*>/gi, (_m, k) => `{\\${k.toLowerCase()}1}`)
      .replace(/<\s*\/\s*(b|i|u|s)\s*>/gi, (_m, k) => `{\\${k.toLowerCase()}0}`)
      .replace(/<[^>]+>/g, '')
      .replace(/\n/g, '\\N')
  return [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${Math.round(width / unit)}`,
    `PlayResY: ${Math.round(height / unit)}`,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: ${style}`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...parseSrt(srt).map((c) => `Dialogue: 0,${assTime(c.start)},${assTime(c.end)},Default,,0,0,0,,${esc(c.text)}`),
    '',
  ].join('\n')
}
