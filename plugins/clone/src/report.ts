import type { Structure } from '@toolbox/plugin-analyze'
import { EVENT_KIND_LABELS, FRAMING_LABELS, SYSTEM_KIND_LABELS, TEXT_ROLE_LABELS, formatOf } from './formats'
import type { Analysis, Confidence, Downgrade, DowngradeCode, Timeline } from './types'

/**
 * 拆片报告.md：只由 analysis.json + timeline.json（+ structure.json 的转写 / 拼图）渲染，不让模型直接写 Markdown。
 * 图片用相对任务目录的路径，链接带 #t=秒，审阅页（C6）据此跳到原片时间。
 */
export const REPORT_FILE = '拆片报告.md'

const clock = (ms?: number) => {
  if (ms === undefined || !Number.isFinite(ms)) return '—'
  const v = Math.max(0, Math.round(ms))
  return `${String(Math.floor(v / 60000)).padStart(2, '0')}:${String(Math.floor((v % 60000) / 1000)).padStart(2, '0')}.${String(Math.floor((v % 1000) / 10)).padStart(2, '0')}`
}
const sec = (ms: number) => (ms / 1000).toFixed(2)
const cell = (s: unknown) => String(s ?? '').replace(/\|/g, '\\|').replace(/\n+/g, ' ').trim() || '—'
const REASON_LABELS: Record<DowngradeCode, string> = { 'no-evidence': '没进核对图', 'word-missing': '字不存在', 'out-of-range': '时间越界', unverifiable: '核对没给结论', conflict: '核对自相矛盾', 'round-failed': '整轮失败' }
/** 条目的置信度标记：已核对 ✓；否则「未核对」+ 原因码与说明 */
const conf = (c?: Confidence, d?: Downgrade) => [c === 'checked' ? '✓' : c === 'unverified' ? '未核对' : '', d ? `${REASON_LABELS[d.code]}（${d.code}）：${d.note}` : ''].filter(Boolean).join(' · ')
const ev = (refs?: string[]) => (refs?.length ? refs.map((r) => `\`${r}\``).join(' ') : '—')

export function renderReport(a: Analysis, t: Timeline, s: Structure): string {
  const words = new Map(s.speech.words.map((w) => [w.id, w]))
  const pages = new Map((s.evidence.pages ?? []).map((p) => [p.id, p]))
  /** 词 id 区间 → 原文 + 时间 */
  const span = (ids?: string[]) => {
    if (!ids?.length) return ''
    const a0 = words.get(ids[0])
    const b0 = words.get(ids[ids.length - 1])
    if (!a0 || !b0) return ''
    const list = s.speech.words.filter((w) => w.startMs >= a0.startMs && w.endMs <= b0.endMs)
    return `「${list.map((w) => w.text).join('')}」（${clock(a0.startMs)}–${clock(b0.endMs)}）`
  }
  const fmt = formatOf(a.format.id)
  const title = s.source.origin?.kind === 'douyin' && s.source.origin.title ? s.source.origin.title : s.source.path.split(/[\\/]/).pop()
  const L: string[] = []
  L.push(`# 拆片报告：${title}`, '')
  L.push(`> ${a.thesis || '（粗读未得出结论）'}`, '')
  L.push(`- 格式：**${fmt ? `${fmt.name}（${fmt.id}）` : a.format.id}**，置信度 ${Math.round(a.format.confidence * 100)}%。${a.format.why}`)
  L.push(`- 原片：${sec(s.source.durationMs)} 秒 · ${s.source.width}×${s.source.height} · ${s.metrics.shotCount} 个镜头 · 口播 ${s.metrics.speechChars} 字`)
  const wl = a.meta.wordLevel === 'exact' ? '逐字时间来自语音识别' : a.meta.wordLevel === 'approx' ? '部分逐字时间按字数插值（≈）' : '没有口播转写'
  L.push(`- 读片：${a.meta.depth === 'full' ? '完整读片' : '快速读片'} · ${a.meta.provider ?? ''} ${a.meta.model ?? ''} · ${a.meta.calls} 次调用 / ${a.meta.images} 张图 · ${wl} · ${a.meta.createdAt.slice(0, 16).replace('T', ' ')}`)
  L.push(`- 核对：通过 ${a.checks.passed} 条，删除 ${a.checks.dropped} 条，降级 ${a.checks.downgraded} 条，未核对 ${a.checks.unverified} 条`)
  const rs = Object.entries(a.checks.reasons ?? {})
  if (rs.length) L.push(`- 降级原因：${rs.map(([k, n]) => `${REASON_LABELS[k as DowngradeCode] ?? k}（${k}）${n}`).join('，')}`)
  L.push('')

  L.push('## 钩子（开场 3 秒）', '')
  L.push(`- 手法：${a.hook.mechanism.length ? a.hook.mechanism.join('、') : '—'}`)
  L.push(`- 口播：${span(a.hook.words) || s.metrics.hookSpeech || '—'}`)
  L.push(`- 画面：${a.hook.visual || '—'}`)
  L.push(`- 证据：${ev(a.hook.evidence)}${a.hook.confidence ? `（${conf(a.hook.confidence, a.hook.downgrade)}）` : ''}`, '')
  const first = (s.evidence.pages ?? [])[0]
  if (first) L.push(`[![开场拼图 ${first.id}](${first.path})](${first.path}#t=${sec(first.startMs)})`, '')

  L.push('## 结构弧线', '', '| 阶段 | 时间 | 口播 |', '| --- | --- | --- |')
  for (const p of a.arc) L.push(`| ${cell(p.phase)} | ${clock(p.startMs)}–${clock(p.endMs)} | ${cell(span(p.words))} |`)
  L.push('')

  L.push('## 持续系统', '')
  if (!a.systems.length) L.push('（无）')
  for (const x of a.systems) L.push(`- **${SYSTEM_KIND_LABELS[x.kind] ?? x.kind} \`${x.id}\`** · ${x.role}：${x.behavior}（证据 ${ev(x.evidence)}${x.confidence === 'unverified' ? `，${conf(x.confidence, x.downgrade)}` : ''}）`)
  L.push('')

  L.push('## 分段时间线', '')
  for (const sct of t.sections) {
    L.push(`### ${sct.id} ${sct.phase}（${clock(sct.startMs)}–${clock(sct.endMs)}）`, '')
    const said = span(sct.words)
    if (said) L.push(`口播：${said}`, '')
    const pg = sct.pages.map((id) => pages.get(id) ?? { id, path: `evidence/${id.replace(/^p-/, '')}.jpg`, startMs: sct.startMs }).slice(0, 1)
    for (const p of pg) L.push(`[![${p.id}](${p.path})](${p.path}#t=${sec(p.startMs)})`, '')
    if (sct.events.length) {
      L.push('| 时间 | 系统 | 动作 | 落在 | 服务 | 细节 | 证据 |', '| --- | --- | --- | --- | --- | --- | --- |')
      for (const e of sct.events) {
        const at = 'word' in e.anchor ? `${words.get(e.anchor.word)?.text ?? e.anchor.word}（${e.anchor.word}·${e.anchor.edge === 'end' ? '止' : '起'}）` : '画面 / 动作'
        const d = [e.detail.text && `「${e.detail.text}」`, e.detail.position, e.detail.sizeTier, e.detail.color, e.detail.motion].filter(Boolean).join(' · ')
        L.push(`| ${clock(e.atMs)}${e.untilMs !== undefined ? `–${clock(e.untilMs)}` : ''} | \`${e.system}\` | ${EVENT_KIND_LABELS[e.kind] ?? e.kind} | ${cell(at)} | ${cell(e.serves)} | ${cell(d)} | ${ev(e.evidence)}${e.confidence === 'checked' ? ' ✓' : ''}${e.downgrade ? ` ⚠ ${conf(undefined, e.downgrade)}` : e.confidence === 'unverified' ? ' 未核对' : ''} |`)
      }
      L.push('')
    }
    if (sct.onScreenText.length) {
      L.push('画面文字：', '')
      for (const o of sct.onScreenText) L.push(`- ${clock(o.startMs)} ${TEXT_ROLE_LABELS[o.role] ?? o.role}「${o.text}」${[o.style.sizeTier, o.style.color, o.style.stroke ? '描边' : ''].filter(Boolean).join(' · ')}（${ev(o.evidence)}；${conf(o.confidence, o.downgrade) || o.confidence}）`)
      L.push('')
    }
    if (sct.shots.length) L.push(`镜头：${sct.shots.map((x) => `${x.id} ${FRAMING_LABELS[x.framing] ?? x.framing}${x.face ? ' · 有人脸' : ''}${x.subjectPos ? ` · ${x.subjectPos}` : ''}`).join('；')}`, '')
    if (!sct.events.length && !sct.onScreenText.length && !sct.shots.length) L.push('（这段没有细读）', '')
  }

  L.push('## 节奏', '')
  L.push(`- 平均镜头 ${sec(a.pacing.avgShotMs)} 秒 · 开场 3 秒切镜 ${a.pacing.cutsInHook} 次 · 语速 ${a.pacing.charsPerSecond ?? '—'} 字 / 秒`)
  if (a.pacing.note) L.push(`- ${a.pacing.note}`)
  L.push('')

  L.push('## 复刻建议', '', '**必须保留：**', '')
  L.push(...(a.transferable.length ? a.transferable.map((x) => `- ${x}`) : ['- —']), '', '**必须重做：**', '')
  L.push(...(a.notTransferable.length ? a.notTransferable.map((x) => `- ${x}`) : ['- —']), '')
  if (a.payoff) L.push(`- 揭晓点：${a.payoff.mechanism}${span(a.payoff.words) ? ` ${span(a.payoff.words)}` : ''}`)
  if (a.cta) L.push(`- 结尾号召：${a.cta.text}${span(a.cta.words) ? ` ${span(a.cta.words)}` : ''}`)
  if (a.payoff || a.cta) L.push('')

  L.push('## 待确认问题', '')
  const qs = [...a.openQuestions, ...t.sections.flatMap((x) => x.openQuestions)]
  if (!qs.length) L.push('（无）')
  for (const q of qs) L.push(`- ${q.atMs !== undefined ? `${clock(q.atMs)} ` : ''}${q.q}${q.evidence?.length ? `（${ev(q.evidence)}）` : ''}`)
  L.push('', '---', '', '证据 id：拼图页 `p-…#格号`、帧文件 `evidence/t…jpg`、词 `w…`。✓ = 核对轮通过。时间均为原片时间，只作参考证据。', '')
  return L.join('\n')
}
