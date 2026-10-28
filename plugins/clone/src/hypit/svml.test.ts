import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildSvml, buildSvs, HYPIT_EASINGS, type ClipEvent, type HypitProjectInput } from './svml'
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

test('motion.kind = reveal → typo:Motion 含 clip-left', () => {
  const { svml } = buildSvml(base([{ id: 'r', system: 'sys-caption', at: { cue: 's2' }, motion: { kind: 'reveal', durationMs: 500 } }]))
  const m = /<typo:Motion id="m-ev-r">([\s\S]*?)<\/typo:Motion>/.exec(svml)
  assert.ok(m)
  assert.match(m[1], /clip-left="100"/)
  assert.match(m[1], /clip-left="0"/)
})

test('非法 easing 被规整成合法值 + 一条 warning', () => {
  const { svml, warnings } = buildSvml(base([{ id: 'e', system: 'sys-headline', text: '大字', at: { cue: 's1' }, motion: { kind: 'reveal', easing: 'out-quint' } }]))
  assert.doesNotMatch(svml, /out-quint/)
  for (const m of svml.matchAll(/easing="([^"]+)"/g)) assert.ok((HYPIT_EASINGS as readonly string[]).includes(m[1]), m[1])
  assert.equal(warnings.filter((w) => w.includes('out-quint')).length, 1)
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
