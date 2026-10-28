import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildSvml, buildSvs, type ClipEvent, type HypitProjectInput } from './svml'
import { buildViaHypit } from './run'

const slots = [
  { id: 's1', startFrame: 0, endFrame: 90 },
  { id: 's2', startFrame: 90, endFrame: 200 },
  { id: 's3', startFrame: 200, endFrame: 300 },
]
const base = (events: ClipEvent[]): HypitProjectInput => ({
  events, slots, fps: 30, durationFrames: 300, canvas: { width: 1080, height: 1920 },
  text: [{ slotId: 's1', text: '第一段字幕' }, { slotId: 's2', text: '第二段字幕' }, { slotId: 's3', text: '第三段字幕' }],
})
const ids = (svml: string) => [...svml.matchAll(/\bid="([^"]+)"/g)].map((m) => m[1])

test('3 段 caption + 1 headline → 4 个 typo:Flow，id 不冲突，during 全指向 time:Window', () => {
  const { svml } = buildSvml(base([
    { id: 'c', system: 'sys-caption', at: { cue: 's1' } },
    { id: 'c', system: 'sys-caption', at: { cue: 's2' } },
    { id: 'c', system: 'caption', at: { cue: 's3' } },
    { id: 'h1', system: 'text-headline', text: '大字金句', at: { cue: 's1' } },
  ]))
  const flows = [...svml.matchAll(/<typo:Flow id="([^"]+)"[^>]*during=\{t\.([^}]+)\}/g)]
  assert.equal(flows.length, 4)
  const all = ids(svml)
  assert.equal(new Set(all).size, all.length, `id 重复：${all.join(',')}`)
  const windows = new Set([...svml.matchAll(/<time:Window id="([^"]+)"/g)].map((m) => m[1]))
  for (const f of flows) {
    assert.ok(f[1].startsWith('ev-'), 'id 带 ev- 前缀')
    assert.ok(windows.has(f[2]), `during 指向已声明的 Window：${f[2]}`)
  }
  // within 只引用已声明的 space:Frame
  const frames = new Set([...svml.matchAll(/<space:Frame id="([^"]+)"/g)].map((m) => m[1]))
  for (const m of svml.matchAll(/<typo:Flow [^>]*within=\{([^}]+)\}/g)) assert.ok(frames.has(m[1]))
})

test('不生成 typo:Motion / typo:Keyframe，motion 传入时每个事件记一条 warning', () => {
  const events: ClipEvent[] = [
    { id: 'r', system: 'sys-caption', at: { cue: 's1' }, motion: { kind: 'reveal', durationMs: 500 } },
    { id: 'e', system: 'sys-headline', text: '大字', at: { cue: 's2' }, motion: { kind: 'emphasis', easing: 'out-quint' } },
    { id: 's', system: 'sys-sticker', text: '限时', at: { cue: 's3' }, motion: { kind: 'stagger', units: 2 } },
    { id: 'n', system: 'sys-caption', at: { cue: 's3' } },
  ]
  const { svml, warnings } = buildSvml(base(events))
  assert.doesNotMatch(svml, /typo:Motion|typo:Keyframe|typo:ItemKeyframe|typo:Sequence|motion=|opacity=|easing=/)
  for (const id of ['r', 'e', 's']) assert.equal(warnings.filter((w) => w === `motion 已按 ADR-004 忽略：${id}`).length, 1, id)
  assert.equal(warnings.filter((w) => w.includes('motion 已按')).length, 3)
})

test('文字样式静态高对比：caption 白字，描边 ≤ 4', () => {
  const { svml } = buildSvml(base([{ id: 'c', system: 'sys-caption', at: { cue: 's1' } }]))
  assert.match(svml, /<typo:Style id="st-caption"[^>]*>\s*<typo:Fill color="#ffffff"\/>/)
  for (const m of svml.matchAll(/<typo:Stroke [^>]*width="(\d+)"/g)) assert.ok(Number(m[1]) <= 4, m[1])
})

test('graphic / broll 事件不进 svml，进 warnings', () => {
  const { svml, warnings } = buildSvml(base([
    { id: 'g1', system: 'sys-graphic', text: '图卡', at: { cue: 's1' } },
    { id: 'b1', system: 'sys-broll', at: { cue: 's2' } },
    { id: 'c1', system: 'sys-caption', at: { cue: 's3' } },
  ]))
  assert.doesNotMatch(svml, /ev-g1|ev-b1|图卡/)
  assert.ok(warnings.some((w) => w.includes('g1')))
  assert.ok(warnings.some((w) => w.includes('b1')))
  assert.match(svml, /ev-c1/)
})

test('快照：同一输入两次生成逐字节相同', () => {
  const input = base([
    { id: 'c1', system: 'sys-caption', at: { cue: 's1' }, motion: { kind: 'emphasis' } },
    { id: 'st', system: 'sys-sticker', text: '限时', at: { cue: 's2' }, motion: { kind: 'stagger', units: 2 } },
    { id: 'h', system: 'headline', text: '<金句> & {x}', at: { cue: 's3' } },
  ])
  const a = buildSvml(input)
  const b = buildSvml(structuredClone(input))
  assert.equal(a.svml, b.svml)
  assert.deepEqual(a.warnings, b.warnings)
  assert.equal(buildSvs(), buildSvs())
  assert.match(a.svml, /&lt;金句&gt; &amp; ｛x｝/)
})

test('hypit 不存在 → buildViaHypit 返回 ok:false「组件未安装」，不抛错', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hypit-missing-'))
  try {
    const r = await buildViaHypit({ workDir: dir, input: base([]), bin: join(dir, 'no-such-hypit') })
    assert.equal(r.ok, false)
    if (!r.ok) assert.equal(r.error, '组件未安装')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
