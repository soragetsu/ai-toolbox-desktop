/**
 * C3 L2 模板（CLONE-PLAN §4.3 验收）：全部离线、假配音（按字数 + 抖动 + 停顿造词级时间），不调任何模型。
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { PluginContext } from '@toolbox/plugin-sdk'
import type { Structure, TimedWord } from '@toolbox/plugin-analyze'
import clonePlugin, {
  FORMATS, RESOLVE_RULES, TemplateError, loadTemplate, parseSlotScript, resolveTemplate, runTemplate, templateFromAnalysis, templateFromFormat, validateTemplate,
  type Analysis, type ResolvedTimeline, type SlotVoice, type Template, type Timeline, type TimelineEvent,
} from '../src/index'

// ---------- 假配音 ----------

/** 可复现的伪随机 */
function rng(seed: number) {
  let s = seed >>> 0 || 1
  return () => {
    s ^= s << 13; s >>>= 0
    s ^= s >>> 17
    s ^= s << 5; s >>>= 0
    return s / 2 ** 32
  }
}

/**
 * 假 TTS：按脚本口播侧逐词出时间（中文约 4.5 字 / 秒、英文按音节），词时长 ±20% 抖动，句读后停顿；
 * 每隔几个汉字把两个字合成一个识别词（模拟服务端切分不同），开头 / 结尾留静音。
 */
function fakeVoice(text: string, seed = 1, o: { msPerWeight?: number; mergeEvery?: number } = {}): SlotVoice {
  const r = rng(seed)
  const p = parseSlotScript('x', text)
  const per = o.msPerWeight ?? 222
  const words: TimedWord[] = []
  let t = 120
  for (const u of p.units) {
    for (const [k, tok] of u.sayUnits.entries()) {
      const d = Math.round(tok.weight * per * (0.8 + 0.4 * r()))
      const prev = words[words.length - 1]
      const merge = o.mergeEvery && words.length % o.mergeEvery === 1 && prev && /^\p{Script=Han}+$/u.test(tok.core) && /^\p{Script=Han}$/u.test(prev.text)
      if (merge) { prev.text += tok.core; prev.endMs = t + d } else words.push({ text: tok.core, startMs: t, endMs: t + d })
      t += d
      if (k === u.sayUnits.length - 1 && /[，。！？：,.!?:—]$/.test(u.show)) t += 260
    }
  }
  return { words, durationMs: t + 200 }
}
const voiceOf = (script: Record<string, string>, seed = 1, o?: Parameters<typeof fakeVoice>[2]) =>
  Object.fromEntries(Object.entries(script).map(([k, v], i) => [k, fakeVoice(v, seed * 31 + i, o)]))

// ---------- 假 L1 产物（一条约 22 秒的榜单片） ----------

const REF: [string, string][] = [
  ['数字钩子', '这三种手机千万别买！'],
  ['第一种', '第一种，电池不到四千毫安的，用半天就没电了。'],
  ['中间几条', '第二种，没有防抖的，拍视频全是晃的，看着头晕。'],
  ['压轴', '最后一种最坑：发烫的旗舰机，贵还烫手，夏天根本拿不住。'],
  ['号召', '你踩过哪种坑？评论区告诉我。'],
]

function fakeL1() {
  const words: Structure['speech']['words'] = []
  const segments: Structure['speech']['segments'] = []
  const arc: Analysis['arc'] = []
  let offset = 0
  REF.forEach(([phase, text], k) => {
    const v = fakeVoice(text, 100 + k)
    const p = parseSlotScript('ref', text)
    const first = words.length
    // 参考片转写：一个显示单元一个词（带标点），与 analyze 的 speech.words 同形
    let wi = 0
    for (const u of p.units) {
      const toks = u.sayUnits.length
      const ws = v.words.slice(wi, wi + toks)
      wi += toks
      words.push({ id: `w${words.length + 1}`, seg: `u${k + 1}`, text: u.show, startMs: offset + ws[0].startMs, endMs: offset + ws[ws.length - 1].endMs })
    }
    segments.push({ id: `u${k + 1}`, startMs: offset + 120, endMs: offset + v.durationMs - 200, text })
    arc.push({ phase, words: [words[first].id, words[words.length - 1].id], startMs: offset, endMs: offset + v.durationMs })
    offset += v.durationMs
  })
  const D = offset
  const byText = (s: string, from = 0) => {
    const k = words.findIndex((w, i) => i >= from && w.text.startsWith(s))
    assert.ok(k >= 0, `参考词 ${s}`)
    return words[k]
  }
  const structure: Structure = {
    schemaVersion: 2, tool: 'analyze.video', createdAt: '2026-10-26T00:00:00.000Z',
    source: { path: 'ref.mp4', durationMs: D, width: 1080, height: 1920, fps: 30, hasAudio: true, aspect: '9:16' },
    shots: [{ id: 's1', startMs: 0, endMs: D, changeScore: 0 }],
    speech: { status: 'ok', language: 'zh', segments, words, wordLevel: 'exact' },
    subtitles: [], transcript: REF.map((x) => x[1]).join(''), timeline: [],
    metrics: { shotCount: 1, avgShotMs: D, firstCutMs: null, cutsInHook: 0, hookSpeech: '', speechChars: 0, charsPerSecond: 4.5, speechCoverage: 0.9 },
    evidence: { frames: [], grids: [] }, warnings: [],
  }
  const hook0 = words[0]
  const hookEnd = byText('买')
  const first = byText('第')
  const second = byText('第', words.indexOf(first) + 1)
  const reveal = byText('发')
  const revealEnd = byText('烫')
  const cta0 = byText('评')
  const ctaEnd = byText('我')
  const ev = (id: string, system: string, kind: string, atMs: number, anchor: TimelineEvent['anchor'], extra: Partial<TimelineEvent> = {}): TimelineEvent =>
    ({ id, system, kind, atMs, anchor, serves: `${system} ${kind}`, detail: {}, evidence: ['p-overview-01#1'], confidence: 'checked', ...extra })
  const analysis: Analysis = {
    schemaVersion: 1, structure: 'structure.json',
    format: { id: 'listicle', confidence: 0.9, why: '三条清单' }, thesis: '清单 + 压轴反转',
    hook: { mechanism: ['否定式断言', '具体数字'], words: [hook0.id, hookEnd.id], visual: '大字', evidence: ['p-overview-01#1'] },
    systems: [
      { id: 'sys-head', kind: 'headline', role: '大字', behavior: '开场大字', evidence: ['p-overview-01#1'] },
      { id: 'sys-board', kind: 'graphic', role: '榜单', behavior: '逐条累积', evidence: ['p-overview-01#2'] },
      { id: 'sys-sfx', kind: 'sfx', role: '音效', behavior: '揭晓咚一声', evidence: ['p-overview-01#3'] },
    ],
    arc, payoff: { mechanism: '反转揭晓', words: [reveal.id, revealEnd.id] }, cta: { text: '评论区告诉我', words: [cta0.id, ctaEnd.id] },
    pacing: { avgShotMs: D, cutsInHook: 0, charsPerSecond: 4.5, note: '' },
    transferable: ['逐条累积的榜单', '压轴前停顿 + 音效'], notTransferable: ['原片的手机型号'],
    openQuestions: [], checks: { passed: 5, dropped: 0, downgraded: 0, unverified: 0 },
    meta: { depth: 'full', promptVersion: 'x', createdAt: '2026-10-26T00:00:00.000Z', calls: 1, images: 1, wordLevel: 'exact' },
  }
  const events = [
    ev('e1', 'sys-head', 'enter', hook0.startMs - 100, { word: hook0.id, edge: 'start' }, { detail: { text: '这三种手机千万别买', sizeTier: 'XL', color: '#FFE14D' } }),
    ev('e2', 'sys-head', 'exit', hookEnd.endMs, { word: hookEnd.id, edge: 'end' }),
    ev('e3', 'sys-board', 'enter', first.startMs, { word: first.id, edge: 'start' }, { detail: { text: '第一种' } }),
    ev('e4', 'sys-board', 'change', second.startMs, { word: second.id, edge: 'start' }, { detail: { text: '第二种' } }),
    ev('e5', 'sys-board', 'change', reveal.startMs, { word: reveal.id, edge: 'start' }, { untilMs: D }),
    ev('e6', 'sys-sfx', 'enter', reveal.startMs - 120, { word: reveal.id, edge: 'start' }),
    ev('e7', 'sys-head', 'enter', reveal.startMs + 2000, { atMs: reveal.startMs + 2000 }, { detail: { text: '拿不住' } }),
  ]
  const sections = arc.map((p, k) => ({ id: `t${k + 1}`, startMs: p.startMs, endMs: p.endMs, phase: p.phase, words: p.words, events: events.filter((e) => e.atMs >= p.startMs && e.atMs < p.endMs), onScreenText: [] as Timeline['sections'][number]['onScreenText'], shots: [], pages: [], openQuestions: [] }))
  sections[4].onScreenText.push({ id: 'ot1', text: '评论区见', role: 'sticker', startMs: cta0.startMs, endMs: ctaEnd.endMs, style: { color: '#FFFFFF' }, evidence: ['p-overview-01#4'], confidence: 'checked' })
  const timeline: Timeline = { schemaVersion: 1, sections }
  return { structure, analysis, timeline, reveal, D }
}

// ---------- 两套新文案（≈18 秒 / ≈26 秒）与英文版，都把 {reveal} 放在「答案」上 ----------

const SHORT = {
  hook: '{count}三种充电宝，真的别买！',
  item1: '{item1}第一种，虚标容量的，充不满一次手机。',
  items: '{items}第二种，没有认证的，用着发烫。',
  final: '最坑的是：{reveal}续航虚标{/reveal}的杂牌货，便宜没好货。',
  cta: '你中过招吗？{cta}评论区说说。',
}
const LONG = {
  hook: '这{count}三种充电宝，千万千万别买！',
  item1: '{item1}第一种，虚标容量的，标着两万毫安，实际一万都不到。',
  items: '{items}第二种，没有3C认证的，鼓包发热都有可能。',
  final: '最后一种最坑，很多人在用：{reveal}续航虚标{/reveal}的杂牌货，便宜是便宜，可用不了多久。',
  cta: '你中过哪一种的招？{cta}评论区说说你的经历。',
}
const ENGLISH = {
  hook: 'Never buy these {count}three power banks!',
  item1: '{item1}Number one: fake capacity.',
  items: '{items}Number two: no safety certificate.',
  final: 'And the worst one: {reveal}fake battery{/reveal} life from no-name brands.',
  cta: 'Got burned before? {cta}Tell me in the comments.',
}

const frameOfMs = (ms: number, fps = 30) => Math.floor(ms / (1000 / fps) + 1e-9)

function checkInvariants(r: ResolvedTimeline, label = '') {
  assert.equal(r.slots[0]?.startFrame ?? 0, 0, label)
  for (let k = 1; k < r.slots.length; k++) assert.equal(r.slots[k].startFrame, r.slots[k - 1].endFrame, `${label} 槽位首尾相接`)
  assert.equal(r.totalFrames, r.slots.length ? r.slots[r.slots.length - 1].endFrame : 0)
  for (const s of r.slots) {
    const us = r.units.filter((u) => u.slot === s.id)
    for (const [k, u] of us.entries()) {
      assert.ok(u.startFrame >= s.startFrame && u.endFrame <= s.endFrame && u.startFrame <= u.endFrame, `${label} 单元越界 ${JSON.stringify(u)} in ${JSON.stringify(s)}`)
      if (k) assert.ok(u.startFrame >= us[k - 1].endFrame, `${label} 单元不单调 ${JSON.stringify(us[k - 1])} → ${JSON.stringify(u)}`)
    }
  }
  for (const m of Object.values(r.marks)) assert.ok(m.startFrame >= 0 && m.startFrame <= m.endFrame && m.endFrame <= r.totalFrames, `${label} 标记越界 ${JSON.stringify(m)}`)
  const tracks = new Map<string, typeof r.events>()
  for (const e of r.events) {
    assert.ok(e.startFrame >= 0 && e.endFrame <= r.totalFrames && e.endFrame - e.startFrame >= 1, `${label} 事件越界或为空 ${JSON.stringify(e)}（共 ${r.totalFrames} 帧）`)
    tracks.set(e.track, [...(tracks.get(e.track) ?? []), e])
  }
  for (const [t, list] of tracks) {
    const xs = [...list].sort((a, b) => a.startFrame - b.startFrame)
    for (let k = 1; k < xs.length; k++) assert.ok(xs[k].startFrame >= xs[k - 1].endFrame, `${label} 轨道 ${t} 重叠：${JSON.stringify(xs[k - 1])} / ${JSON.stringify(xs[k])}`)
  }
}

// ---------- 测试 ----------

test('新脚本写法：标记、区间、显示 / 口播双写、标点附着', () => {
  const p = parseSlotScript('hook', '{hook}三种人{/hook}[¥19.9|十九块九]千万{key}别做！')
  assert.deepEqual(p.units.map((u) => u.show), ['三', '种', '人', '¥19.9', '千', '万', '别', '做！'])
  assert.deepEqual(p.marks.get('hook'), [0, 2])
  assert.deepEqual(p.marks.get('key'), [6, 6])
  assert.equal(p.units[3].say, '十九块九')
  assert.equal(p.units[3].sayUnits.length, 4)
  const q = parseSlotScript('x', 'Tell me {cta}in the comments.{end}')
  assert.deepEqual(q.marks.get('cta'), [2, 2])
  assert.deepEqual(q.marks.get('end'), [q.units.length - 1, q.units.length - 1])
  assert.ok(parseSlotScript('x', '{a}一{a}二').warnings.some((w) => /不止一次/.test(w)))
  assert.equal(RESOLVE_RULES.length, 5)
})

test('由 L1 产物生成模板：槽位 / 标记 / 事件 / 偏移；参考秒数只在 source', () => {
  const { structure, analysis, timeline } = fakeL1()
  const { template: t, warnings } = templateFromAnalysis({ structure, analysis, timeline })
  assert.deepEqual(t.slots.map((x) => x.id), ['hook', 'item1', 'items', 'final', 'cta'])
  assert.equal(t.format.id, 'listicle')
  assert.ok(t.slots.every((x) => x.chars[0] > 0 && x.chars[1] > x.chars[0] && x.sourceText))
  const names = t.marks.map((m) => m.name)
  for (const n of ['hook', 'reveal', 'cta']) assert.ok(names.includes(n), n)
  const reveal = t.marks.find((m) => m.name === 'reveal')!
  assert.equal(reveal.cue, 'final')
  assert.equal(reveal.sourceWord?.text, '发烫')
  assert.ok(reveal.ratio > 0.2 && reveal.ratio < 0.5, String(reveal.ratio))
  // 音效：锚在 reveal 起边，偏移 -120ms；榜单揭晓也锚在 reveal
  const sfx = t.events.find((e) => e.system === 'sys-sfx')!
  assert.deepEqual(sfx.at, { cue: 'final', word: 'reveal', edge: 'start', offsetMs: -120 })
  assert.equal(sfx.component, 'sfx')
  assert.ok(t.events.some((e) => e.system === 'sys-board' && e.at.word === 'reveal'))
  // exit 并入开场大字的 until；开场大字锚在 hook 上、提前 100ms
  const head = t.events.find((e) => e.system === 'sys-head' && e.kind === 'enter' && e.at.word === 'hook')!
  assert.equal(head.at.offsetMs, -100)
  assert.equal(head.until?.word, 'hook')
  assert.equal(head.until?.edge, 'end')
  assert.ok(!t.events.some((e) => e.kind === 'exit'))
  // 只跟时间走的事件：不强制的比例标记
  const timed = t.events.find((e) => e.text === '拿不住')!
  assert.equal(t.marks.find((m) => m.name === timed.at.word)!.required, false)
  // 没被事件覆盖的贴纸变成事件
  assert.ok(t.events.some((e) => e.component === 'sticker' && e.text === '评论区见'))
  // 锚点里不出现参考片秒数
  for (const e of t.events) for (const a of [e.at, e.until].filter(Boolean)) assert.ok(Math.abs(a!.offsetMs) <= 1500)
  assert.ok(Array.isArray(warnings))
  assert.deepEqual(validateTemplate(JSON.parse(JSON.stringify(t))).errors, [])
})

test('验收 1：同一模板换 ≈18 秒 / ≈26 秒两套文案，揭晓点仍落在同一个意思的词上', () => {
  const { structure, analysis, timeline, reveal: refReveal, D } = fakeL1()
  const { template } = templateFromAnalysis({ structure, analysis, timeline })
  const results: ResolvedTimeline[] = []
  for (const [label, script] of [['短', SHORT], ['长', LONG]] as const) {
    const r = resolveTemplate(template, script, voiceOf(script, label === '短' ? 3 : 4, { mergeEvery: 5 }))
    checkInvariants(r, label)
    results.push(r)
    const m = r.marks.reveal
    assert.equal(m.found, true)
    // 「续」的起点在识别词边界上；假配音把它和前一个字合成一个识别词时，字内切分必须标 approx
    const v = voiceOf(script, label === '短' ? 3 : 4, { mergeEvery: 5 }).final
    const slot0 = r.slots.find((s) => s.id === 'final')!.startFrame
    assert.ok(v.words.some((w) => frameOfMs(w.startMs) + slot0 === m.startFrame) || m.approx, `${label}：reveal 起点不在识别词边界上却没标 approx`)
    const unit = r.units.find((u) => u.slot === 'final' && u.index === m.units![0])!
    assert.equal(unit.show, '续')
    const board = r.events.find((e) => e.track === 'sys-board' && e.startFrame === m.startFrame)
    assert.ok(board, `${label}：榜单揭晓应在 reveal 帧 ${m.startFrame}`)
    assert.equal(board!.word?.show, '续')
    const sfx = r.events.find((e) => e.track === 'sys-sfx')!
    assert.equal(sfx.startFrame, m.startFrame - Math.round(120 / (1000 / 30)))
    assert.ok(!r.warnings.some((w) => /没放标记 \{reveal\}/.test(w)), r.warnings.join('\n'))
  }
  const [a, b] = results
  assert.ok(a.durationMs > 15500 && a.durationMs < 20500, `短文案 ${a.durationMs}ms`)
  assert.ok(b.durationMs > 23500 && b.durationMs < 28500, `长文案 ${b.durationMs}ms`)
  // 揭晓时刻随新文案变化，与参考片的秒数（或按片长比例缩放）无关
  assert.notEqual(a.marks.reveal.startFrame, b.marks.reveal.startFrame)
  const naive = frameOfMs((refReveal.startMs / D) * b.durationMs)
  assert.ok(Math.abs(naive - b.marks.reveal.startFrame) > 10, '不应等于按比例缩放的参考时间')
})

test('验收 2：中 → 英不跑位（揭晓 / 号召落在英文的对应词上）', () => {
  const { structure, analysis, timeline } = fakeL1()
  const { template } = templateFromAnalysis({ structure, analysis, timeline })
  const zh = resolveTemplate(template, SHORT, voiceOf(SHORT, 5))
  const en = resolveTemplate(template, { slots: Object.entries(ENGLISH).map(([id, text]) => ({ id, text })), language: 'en' }, voiceOf(ENGLISH, 6, { msPerWeight: 260 }))
  checkInvariants(en, 'en')
  const word = (r: ResolvedTimeline, name: string) => r.units.find((u) => u.slot === r.marks[name].slot && u.index === r.marks[name].units![0])!.show
  assert.equal(word(en, 'reveal'), 'fake')
  assert.equal(word(en, 'cta'), 'Tell')
  assert.equal(word(zh, 'reveal'), '续')
  assert.equal(word(zh, 'cta'), '评')
  // reveal 区间覆盖 fake battery 两个词
  const rv = en.marks.reveal
  assert.deepEqual(en.units.filter((u) => u.slot === 'final' && u.index >= rv.units![0] && u.index <= rv.units![1]).map((u) => u.show), ['fake', 'battery'])
  // 每个锚在标记上、偏移为 0 的事件，起点都正好是该标记单元的起点
  for (const e of template.events) {
    if (typeof e.at.word !== 'string' || e.at.offsetMs !== 0 || e.at.edge !== 'start') continue
    const m = template.marks.find((x) => x.name === e.at.word)!
    if (!m.required) continue
    const r = en.events.find((x) => x.id === e.id)
    if (r && !r.approx) assert.equal(r.startFrame, en.marks[m.name].startFrame, `${e.id} 应落在 {${m.name}}`)
  }
  const sfx = en.events.find((e) => e.track === 'sys-sfx')!
  assert.equal(sfx.startFrame, rv.startFrame - 4)
})

test('验收 3：手改的 template.json 直接能跑（改字数、删事件、改锚点、按单元序号锚、加未放置的标记）', () => {
  const { structure, analysis, timeline } = fakeL1()
  const { template } = templateFromAnalysis({ structure, analysis, timeline })
  const j: any = JSON.parse(JSON.stringify(template))
  j.slots[0].chars = [12, 6] // 写反了：归一化
  delete j.slots[1].estimateMs
  j.events = j.events.filter((e: any) => e.system !== 'sys-sfx')
  const head = j.events.find((e: any) => e.system === 'sys-head' && e.at.word === 'hook')
  head.at.offsetMs = 0
  delete head.until
  j.marks.push({ name: 'price', cue: 'items', meaning: '新加的价格点', ratio: 0.5 })
  j.events.push({ id: 'my1', system: 'sticker', component: 'sticker', at: { cue: 'items', word: 'price', edge: 'start' } })
  j.events.push({ id: 'my2', system: 'emoji', component: 'sticker', at: { cue: 'item1', word: 2, edge: 'end', offsetMs: 100 }, until: { cue: 'item1', word: null, edge: 'end' } })
  const text = JSON.stringify(j, null, 4)
  const r = resolveTemplate(text, SHORT, voiceOf(SHORT, 7))
  checkInvariants(r, '手改')
  assert.ok(!r.events.some((e) => e.track === 'sys-sfx'))
  const h = r.events.find((e) => e.id === head.id)!
  assert.equal(h.startFrame, r.marks.hook.startFrame)
  const my1 = r.events.find((e) => e.id === 'my1')!
  assert.equal(my1.approx, true)
  assert.ok(r.warnings.some((w) => /没放标记 \{price\}/.test(w)))
  const my2 = r.events.find((e) => e.id === 'my2')!
  const u2 = r.units.find((u) => u.slot === 'item1' && u.index === 2)!
  assert.equal(my2.startFrame, u2.endFrame + 3)
  assert.equal(my2.endFrame, r.slots.find((s) => s.id === 'item1')!.endFrame)
  assert.deepEqual(loadTemplate(text).slots[0].chars, [6, 12])

  // 改坏了：中文报错，指出哪里
  const bad = JSON.parse(text)
  bad.events[0].at.word = 'nope'
  bad.marks.push({ name: 'x', cue: 'ghost' })
  assert.throws(() => resolveTemplate(bad, SHORT, {}), (e: any) => e instanceof TemplateError && /标记「nope」不存在/.test(e.message) && /槽位「ghost」不存在/.test(e.message))
  assert.throws(() => loadTemplate('{ 不是 json'), /不是合法 JSON/)
})

test('槽位别名归一：cue / slot / slotId / segment 都认；报错带可用槽位、正确字段与最小示例', () => {
  const tpl: any = {
    schemaVersion: 1,
    slots: [{ id: 'hook', chars: [1, 10] }, { id: 'final', chars: [1, 10] }],
    marks: [
      { name: 'm1', slot: 'final', meaning: '揭晓', ratio: 0.5 },
      { name: 'm2', slotId: 'hook', meaning: '钩子', ratio: 0.1 },
      { name: 'm3', segment: 'hook', meaning: '开场', ratio: 0.2 },
    ],
    events: [
      { id: 'e1', system: 'head', at: { slot: 'hook', word: 'm2', edge: 'start' }, until: { segment: 'hook', word: null, edge: 'end' } },
    ],
  }
  const ok = validateTemplate(tpl)
  assert.deepEqual(ok.errors, [])
  assert.deepEqual(ok.template.marks.map((m) => m.cue), ['final', 'hook', 'hook'])
  assert.equal(ok.template.events[0].at.cue, 'hook')
  assert.equal(ok.template.events[0].until?.cue, 'hook')
  assert.ok(ok.notes.some((n) => /m1.*slot.*cue/.test(n)), ok.notes.join('；'))
  assert.ok(ok.notes.some((n) => /m2.*slotId.*cue/.test(n)), ok.notes.join('；'))
  // 归一后仍能直接解析（手改 JSON 直接能跑）
  assert.deepEqual(loadTemplate(JSON.parse(JSON.stringify(tpl))).marks.map((m) => m.cue), ['final', 'hook', 'hook'])

  // 标记槽位不存在：标记名、拿到的值、可用槽位 id、正确字段名、最小示例
  const bad = JSON.parse(JSON.stringify(tpl))
  bad.marks[0].slot = 'ghost'
  const em = validateTemplate(bad).errors.find((e) => /标记 m1/.test(e))!
  assert.ok(em, '应报标记 m1 的槽位问题')
  for (const part of ['标记 m1', '「ghost」', '可用槽位 id 是 hook、final', '"cue"', '{"name":"m1","cue":"hook"']) assert.ok(em.includes(part), `${part} 不在错误里：${em}`)

  // 事件锚点同样接受别名；槽位不存在时示例给到锚点字段
  const bad2 = JSON.parse(JSON.stringify(tpl))
  bad2.events[0].at = { slotId: 'nope', word: null, edge: 'start' }
  const ea = validateTemplate(bad2).errors.find((e) => /事件 e1\.at/.test(e))!
  assert.ok(ea, '应报事件 e1.at 的槽位问题')
  for (const part of ['事件 e1.at', '「nope」', '可用槽位 id 是 hook、final', '"cue"', '{"cue":"hook","word":null,"edge":"start"}']) assert.ok(ea.includes(part), `${part} 不在错误里：${ea}`)

  // 别名值是空的也照实报，不按位置猜
  const bad3 = validateTemplate({ slots: [{ id: 'hook', chars: [1, 10] }], marks: [{ name: 'm1', slot: '', cue: '' }] })
  assert.match(bad3.errors[0], /标记 m1 的槽位「」不存在.*可用槽位 id 是 hook/)
})

test('锚点别名：wordIndex 归一到 word，frame 按 fps 换算、ms 直接归一到 offsetMs，并给 notes', () => {
  const tpl: any = {
    schemaVersion: 1, fps: 25,
    slots: [{ id: 'hook', chars: [1, 10] }], marks: [],
    events: [
      { id: 'e1', system: 'sticker', at: { cue: 'hook', wordIndex: 2, edge: 'end', frame: 5 } },
      { id: 'e2', system: 'sticker', at: { slot: 'hook', wordIndex: null, edge: 'start', ms: -125 } },
    ],
  }
  const r = validateTemplate(tpl)
  assert.deepEqual(r.errors, [])
  assert.deepEqual(r.template.events.map((e) => e.at), [
    { cue: 'hook', word: 2, edge: 'end', offsetMs: 200 },
    { cue: 'hook', word: null, edge: 'start', offsetMs: -125 },
  ])
  assert.ok(r.notes.some((n) => /e1\.at.*wordIndex.*word/.test(n)), r.notes.join('；'))
  assert.ok(r.notes.some((n) => /e1\.at.*frame.*25 fps.*offsetMs/.test(n)), r.notes.join('；'))
  assert.ok(r.notes.some((n) => /e2\.at.*ms.*offsetMs/.test(n)), r.notes.join('；'))

  const full = '完整 events[0] 示例：{"id":"e1","system":"sticker","component":"sticker","at":{"cue":"hook","word":null,"edge":"start"},"serves":"说明这个事件服务哪句话"}'
  const missing = validateTemplate({ ...tpl, events: [{ id: 'bad', system: 'sticker' }] }).errors.join('；')
  assert.ok(missing.includes(full), missing)
  const unknown = validateTemplate({ ...tpl, events: [{ id: 'bad', system: 'sticker', at: { cue: 'hook', nope: 1 } }] }).errors.join('；')
  assert.ok(unknown.includes(full), unknown)
})

test('槽位缺 chars 在校验阶段明确要求补齐，不再下游误导为 0–0；malformed 保留原报错', () => {
  const tpl = { schemaVersion: 1, slots: [{ id: 's1' }], marks: [], events: [] }
  const r = validateTemplate(tpl)
  assert.ok(r.errors.some((e) => e === '槽位 s1 请先补 chars: [最少, 最多]'), r.errors.join('；'))
  assert.ok(!r.errors.some((e) => /0–0/.test(e)), r.errors.join('；'))
  assert.throws(() => loadTemplate(tpl), (e: any) => e instanceof TemplateError && /槽位 s1 请先补 chars: \[最少, 最多\]/.test(e.message) && !/0–0/.test(e.message))
  const malformed = validateTemplate({ ...tpl, slots: [{ id: 's1', chars: [1] }] })
  assert.ok(malformed.errors.some((e) => e === '槽位 s1 的 chars 要写成 [最少, 最多]'), malformed.errors.join('；'))
  assert.ok(!malformed.errors.some((e) => /请先补 chars/.test(e)), malformed.errors.join('；'))
})

test('格式库 7 类：每类默认模板都能直接跑，按槽位放好标记就没有兜底提示', () => {
  assert.equal(FORMATS.length, 7)
  for (const f of FORMATS) {
    const t = templateFromFormat(f.id)
    assert.equal(t.meta.from, 'format')
    assert.equal(t.events.length, f.defaults.events.length)
    const script: Record<string, string> = {}
    for (const s of t.slots) {
      const n = Math.max(4, s.chars[0])
      const ms = t.marks.filter((m) => m.cue === s.id)
      const body = '这是一段用来测试模板的示例文字内容大家好我们开始吧'.repeat(4).slice(0, n)
      const at = Math.floor(n / 2)
      script[s.id] = ms.map((m) => (m.ratioEnd !== undefined ? `{${m.name}}` : '')).join('') + body.slice(0, at) + ms.map((m) => (m.ratioEnd === undefined ? `{${m.name}}` : '')).join('') + body.slice(at) + ms.filter((m) => m.ratioEnd !== undefined).map((m) => `{/${m.name}}`).join('')
    }
    const r = resolveTemplate(t, script, voiceOf(script, 9))
    checkInvariants(r, f.id)
    assert.ok(!r.warnings.some((w) => /没放标记/.test(w)), `${f.id}: ${r.warnings.join('\n')}`)
    assert.equal(r.events.length, t.events.length, `${f.id}: ${r.warnings.join('\n')}`)
  }
  assert.throws(() => templateFromFormat('nope'), /不认识的格式/)
})

test('性质测试：随机模板 × 随机脚本 × 随机配音 → 单调、不越界、同轨不重叠、确定性', () => {
  const HAN = '的一是在不了有和人这中大为上个国我以要他时来用们生到作地于出就分对成会可主发年动同工也能下过子说产种面而方后多定行学法所民得经十三之进着等部度家电力里如水化高自二理起小物现实加量都两体制机当使点从业本去把性好应开它合还因由其些然前外天政四日那社义事平形相全表间样与关各重新线内数正心反你明看原又么利比或但质气第向道命此变条只没结解问意建月公无系军很情者最立代想已通并提直题党程展五果料象员革位入常文总次品式活设及管特件长求老头基资边流路级少图山统接知较将组见计别她手角期根论运农指几九区强放决西被干做必战先回则任取据处府美再采安五'
  for (let seed = 1; seed <= 300; seed++) {
    const r = rng(seed)
    const pick = <T>(xs: T[]) => xs[Math.floor(r() * xs.length)]
    const nSlots = 1 + Math.floor(r() * 5)
    const slots = Array.from({ length: nSlots }, (_, k) => ({ id: `s${k}`, name: `槽${k}`, purpose: '', chars: [2, 30] as [number, number] }))
    const marks = Array.from({ length: Math.floor(r() * 7) }, (_, k) => {
      const ratio = +r().toFixed(2)
      return { name: `m${k}`, cue: pick(slots).id, meaning: '', ratio, ...(r() < 0.3 ? { ratioEnd: Math.min(1, ratio + r() * 0.5) } : {}), required: r() < 0.7 }
    })
    const anchor = () => {
      const kind = r()
      const cue = pick(slots).id
      const word = kind < 0.5 && marks.length ? pick(marks).name : kind < 0.75 ? Math.floor(r() * 12) : null
      return { cue: typeof word === 'string' ? marks.find((m) => m.name === word)!.cue : cue, word, edge: r() < 0.5 ? 'start' : 'end', offsetMs: Math.round((r() - 0.5) * 4000) }
    }
    const events = Array.from({ length: Math.floor(r() * 10) }, (_, k) => ({ id: `e${k}`, system: pick(['a', 'b', 'c']), kind: 'enter', component: 'headline', at: anchor(), ...(r() < 0.4 ? { until: anchor() } : {}), serves: '' }))
    const tpl = { schemaVersion: 1, kind: 'clone.template', format: { id: 'custom' }, fps: pick([24, 25, 30, 60]), slots, marks, events, transferable: [], notTransferable: [], meta: { from: 'format' } }
    const script: Record<string, string> = {}
    const voice: Record<string, SlotVoice> = {}
    for (const s of slots) {
      if (r() < 0.1) continue // 缺槽位
      const n = Math.floor(r() * 25)
      let text = ''
      for (let k = 0; k < n; k++) {
        const here = marks.filter((m) => m.cue === s.id && r() < 0.15)
        for (const m of here) if (!text.includes(`{${m.name}}`)) text += `{${m.name}}`
        text += r() < 0.08 ? `[${k}|${pick([...HAN])}${pick([...HAN])}]` : r() < 0.1 ? ' Tesla ' : pick([...HAN])
        if (r() < 0.1) text += '，'
      }
      for (const m of marks) if (text.includes(`{${m.name}}`) && m.ratioEnd !== undefined && r() < 0.7) text += `{/${m.name}}`
      script[s.id] = text
      const v = fakeVoice(text, seed * 7 + s.id.length)
      const mode = r()
      if (mode < 0.15) voice[s.id] = { words: [], durationMs: Math.floor(r() * 3000) } // 没有词级时间
      else if (mode < 0.3) voice[s.id] = { ...v, words: v.words.filter(() => r() < 0.7) } // 漏读
      else if (mode < 0.4) voice[s.id] = { ...v, words: [...v.words, { text: '嗯', startMs: v.durationMs - 150, endMs: v.durationMs - 50 }] } // 多读
      else voice[s.id] = v
    }
    const res = resolveTemplate(tpl, script, voice)
    checkInvariants(res, `seed ${seed}`)
    assert.deepEqual(resolveTemplate(JSON.stringify(tpl), script, voice), res, `seed ${seed} 不确定`)
    // 兜底单调：同一槽位里没放置的标记，比例越大起点越不早
    for (const s of slots) {
      const fb = marks.filter((m) => m.cue === s.id && !res.marks[m.name].found).sort((a, b) => a.ratio - b.ratio)
      for (let k = 1; k < fb.length; k++) assert.ok(res.marks[fb[k].name].startFrame >= res.marks[fb[k - 1].name].startFrame, `seed ${seed} 兜底不单调`)
    }
  }
})

function ctxOf(dataDir: string): PluginContext {
  return { dataDir, settings: {}, log() {}, progress() {}, cloud: async () => { throw new Error('不该走云端') } }
}

test('clone.template 工具：生成 → 手改后沿用 → 改坏报错 → force 重生成并备份；只给格式出默认模板', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'clone-tpl-'))
  const dir = join(dataDir, 'assets', 'task1')
  mkdirSync(dir, { recursive: true })
  const { structure, analysis, timeline } = fakeL1()
  writeFileSync(join(dir, 'structure.json'), JSON.stringify(structure))
  const ctx = ctxOf(dataDir)
  await assert.rejects(runTemplate({ taskId: 'task1' }, ctx), /请先用 clone\.read 读片/)
  writeFileSync(join(dir, 'analysis.json'), JSON.stringify(analysis))
  writeFileSync(join(dir, 'timeline.json'), JSON.stringify(timeline))

  const tool = clonePlugin.tools.find((t) => t.name === 'clone.template')!
  assert.ok(tool && !tool.requiresApproval)
  const r1 = await tool.run({ taskId: 'task1' }, ctx)
  assert.equal(r1.reused, false)
  assert.equal(r1.summary.format, 'listicle')
  assert.ok(r1.summary.marks.some((m: any) => m.name === 'reveal' && m.required))
  const t: Template = JSON.parse(readFileSync(r1.path, 'utf8'))
  assert.equal(t.kind, 'clone.template')

  // 手改：删掉一个槽位的参考文字、改名字 → 再跑沿用，不覆盖
  const j: any = JSON.parse(readFileSync(r1.path, 'utf8'))
  j.slots[0].name = '老板改的钩子'
  writeFileSync(r1.path, JSON.stringify(j, null, 2))
  const r2 = await runTemplate({ taskId: 'task1' }, ctx)
  assert.equal(r2.reused, true)
  assert.equal(r2.summary.slots[0].name, '老板改的钩子')
  // 手改的模板直接解析
  checkInvariants(resolveTemplate(readFileSync(r1.path, 'utf8'), SHORT, voiceOf(SHORT, 8)), '工具产物')

  j.events[0].at.cue = 'nope'
  writeFileSync(r1.path, JSON.stringify(j))
  await assert.rejects(runTemplate({ taskId: 'task1' }, ctx), /校验不过.*槽位「nope」不存在/)
  const r3 = await runTemplate({ taskId: 'task1', force: true }, ctx)
  assert.equal(r3.reused, false)
  assert.ok(existsSync(join(dir, 'template.bak.json')))
  assert.equal(JSON.parse(readFileSync(r3.path, 'utf8')).slots[0].name, '数字钩子')

  const r4 = await runTemplate({ format: 'commerce' }, ctx)
  assert.match(r4.path, /templates[\\/]commerce\.json$/)
  assert.equal(r4.summary.slots.length, 5)
  await assert.rejects(runTemplate({}, ctx), /taskId/)
})

test('事件 params 过大 / 过深：忽略并给 notes', () => {
  const deep: any = {}
  let cur = deep
  for (let i = 0; i < 8; i++) { cur.a = {}; cur = cur.a }
  const base = { id: 't', slots: [], marks: [] }
  const mk = (params: unknown) => ({ ...templateFromFormat('listicle'), events: [{ id: 'e1', component: 'chat', at: { cue: 'hook', word: null }, params }] })
  const big = validateTemplate(mk({ text: 'x'.repeat(9000) }))
  assert.ok(big.notes.some((n) => /e1.*params.*超过/.test(n)))
  assert.equal(big.template.events.find((e) => e.id === 'e1')?.params, undefined)
  const dp = validateTemplate(mk(deep))
  assert.ok(dp.notes.some((n) => /e1.*params.*嵌套/.test(n)))
  const ok = validateTemplate(mk({ text: 'ok' }))
  assert.deepEqual(ok.template.events.find((e) => e.id === 'e1')?.params, { text: 'ok' })
  void base
})

test('motion / overlay-ui 系统：记成自定义层 custom，并提示要写自定义层目录', () => {
  const { structure, analysis, timeline } = fakeL1()
  analysis.systems.push({ id: 'sys-mo', kind: 'motion' as any, role: '动效', behavior: '抖动', evidence: ['p-overview-01#1'] })
  timeline.sections[0].events.push({ ...timeline.sections[0].events[0], id: 'em', system: 'sys-mo', kind: 'enter' })
  const { template, warnings } = templateFromAnalysis({ structure, analysis, timeline })
  assert.ok(warnings.some((w) => /「motion」已识别.*custom.*params\.dir/.test(w)))
  assert.ok(template.events.some((e) => e.system === 'sys-mo' && e.component === 'custom'))
  assert.ok(validateTemplate(template).notes.some((n) => /自定义层.*params\.dir/.test(n)))
  assert.ok(!warnings.some((w) => /「motion」不认识/.test(w)))
})
