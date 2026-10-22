// 用 Helabogen 桌面端剪辑插件的真实 editor.batchMix（plugins/editor/src/index.ts）导出 V2
import plugin, { planVariants } from '/root/projects/ai-toolbox-promo-ui/plugins/editor/src/index.ts'
import { writeFileSync } from 'node:fs'
const A = '/root/projects/ai-toolbox-promo/v2/assets'
const S = '/tmp/claude-0/-root-projects/82ae139e-eb5f-45d5-99af-abf17df754b2/scratchpad/v2mix/src'
type Seg = { path: string; start?: number; duration: number; theme: string; label: string; text: string }
const segs: Seg[] = [
  { path: `${A}/clips/C1.mp4`, start: 0, duration: 2.55, theme: '香水', label: 'C1 0–2.55s', text: '一滴琥珀香，留住整晚的目光' },
  { path: `${A}/clips/C1.mp4`, start: 2.55, duration: 2.55, theme: '香水', label: 'C1 2.55–5.1s', text: '你的气味，就是你的名片' },
  { path: `${A}/clips/C2.mp4`, start: 0, duration: 2.55, theme: '月饼', label: 'C2 0–2.55s', text: '流心蛋黄，是团圆的味道' },
  { path: `${A}/clips/C2.mp4`, start: 2.55, duration: 2.55, theme: '月饼', label: 'C2 2.55–5.1s', text: '这个中秋，把月亮带回家' },
  { path: `${A}/clips/C3.mp4`, start: 0, duration: 2.8, theme: '跑鞋', label: 'C3 0–2.8s（后段有模型编造标记，弃用）', text: '轻一点，才能跑得更远' },
  { path: `${A}/clips/C4.mp4`, start: 0, duration: 2.55, theme: '茶饮', label: 'C4 0–2.55s', text: '冰爽一夏，一口解腻' },
  { path: `${A}/clips/C4.mp4`, start: 2.55, duration: 2.55, theme: '茶饮', label: 'C4 2.55–5.1s', text: '真果肉，看得见的新鲜' },
  { path: `${A}/clips/C5.mp4`, start: 0, duration: 2.55, theme: '珠宝', label: 'C5 0–2.55s', text: '一束光，一生的承诺' },
  { path: `${A}/clips/C5.mp4`, start: 2.55, duration: 2.55, theme: '珠宝', label: 'C5 2.55–5.1s', text: '火彩璀璨，只为懂你的人' },
  { path: `${A}/V1.mp4`, start: 0, duration: 2.55, theme: '咖啡', label: 'V1 0–2.55s', text: '热气升起的那一刻，就想喝' },
  { path: `${A}/V1.mp4`, start: 2.55, duration: 2.55, theme: '咖啡', label: 'V1 2.55–5.1s', text: '每一杯，都是现做的认真' },
  { path: `${A}/_candidates/video/V1_minimax1080.mp4`, start: 0.5, duration: 3, theme: '咖啡', label: 'V1_minimax1080 0.5–3.5s', text: '慢下来，喝一杯好咖啡' },
  { path: `${S}/A1_p_kb.mp4`, duration: 3, theme: '咖啡', label: 'A1_p 慢推', text: '一口醇香，唤醒整个清晨' },
  { path: `${S}/A2_l_pan.mp4`, duration: 3, theme: '香水', label: 'A2_l 横移', text: '香气，是最安静的告白' },
  { path: `${S}/A3_p_kb.mp4`, duration: 3, theme: '护肤', label: 'A3_p 慢拉', text: '一滴精华，水润一整天' },
  { path: `${S}/A4_l_pan.mp4`, duration: 3, theme: '月饼', label: 'A4_l 横移', text: '月圆人团圆，礼到心意到' },
  { path: `${S}/A5_l_pan.mp4`, duration: 3, theme: '跑鞋', label: 'A5_l 横移', text: '每一步，都有回弹' },
  { path: `${S}/A6_p_kb.mp4`, duration: 3, theme: '茶饮', label: 'A6_p 慢拉', text: '清清爽爽，刚刚好' },
  { path: `${S}/A7_l_pan.mp4`, duration: 3, theme: '珠宝', label: 'A7_l 横移', text: '把光，戴在手上' },
  { path: `${S}/A8_p_kb.mp4`, duration: 3, theme: '新能源车', label: 'A8_p 慢拉', text: '安静，是最好的驾驶体验' },
]
const N = 24, PICK = 8
const C = new Set([0, 1, 2, 3, 4, 5, 6, 7, 8])
// 选 seed：每条都含 C 片段、相邻两条首段题材不同、20 段全部被用到
const clipsPlan = segs.map((s) => ({ duration: s.duration }))
let seed = 1
for (; seed < 100000; seed++) {
  const ps = planVariants({ clips: clipsPlan, seed, keepFirstOrder: false, target: PICK }, N)
  if (!ps.every((p) => p.clips.some((k) => C.has(k)))) continue
  if (!ps.every((p, v) => v === 0 || segs[p.clips[0]].theme !== segs[ps[v - 1].clips[0]].theme)) continue
  if (new Set(ps.flatMap((p) => p.clips)).size !== segs.length) continue
  break
}
console.log('seed', seed)
if (process.argv.includes('--plan')) process.exit(0)
const tool = plugin.tools.find((t) => t.name === 'editor.batchMix')!
const out = process.argv[2]
const t0 = Date.now()
const r: any = await tool.run({
  clips: segs.map(({ path, start, duration }) => ({ path, start, duration })),
  clipCues: segs.map((s) => [{ start: (s.start ?? 0) + 0.05, end: (s.start ?? 0) + s.duration, text: s.text }]),
  subtitleStyles: ['classic', 'yellow', 'box', 'title', 'minimal'],
  bgms: ['/root/projects/ai-toolbox-promo/audio/promo60.m4a'],
  keepOriginalAudio: false, ratio: '9:16', fit: 'crop', fps: 30, variants: N, seed, keepFirstOrder: false,
  pick: { seconds: PICK }, coverAt: 1, outDir: out, prefix: 'V2',
} as any, {
  dataDir: out, settings: { ffmpegPath: 'ffmpeg', subtitleFont: 'Noto Sans CJK SC' }, log: () => {},
  progress: (_t: string, v: number, note?: string) => process.stdout.write(`\r${(v * 100).toFixed(0)}% ${note ?? ''}   `),
  cloud: async () => { throw new Error('offline') },
} as any)
console.log('\n用时', ((Date.now() - t0) / 1000).toFixed(0), 's')
writeFileSync(`${out}/result.json`, JSON.stringify({ seed, segments: segs, items: r.items.map((i: any) => ({ ...i, themes: i.clips.map((k: number) => segs[k].theme) })) }, null, 2))
