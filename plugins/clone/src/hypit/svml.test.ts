import test from 'node:test'
import assert from 'node:assert/strict'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SCAFFOLD_PLACEHOLDER, buildSvml, buildSvs, scaffoldSvml, type ClipEvent, type HypitProjectInput } from './svml'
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

test('文字样式静态高对比：caption 白字，只有 Fill', () => {
  const { svml } = buildSvml(base([{ id: 'c', system: 'sys-caption', at: { cue: 's1' } }]))
  assert.match(svml, /<typo:Style id="st-caption"[^>]*>\s*<typo:Fill color="#ffffff"\/>\s*<\/typo:Style>/)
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

const noComments = (svml: string) => svml.replace(/<!--[\s\S]*?-->/g, '')

test('scaffoldSvml：含 Window / Frame / Style 与占位注释，不含任何组件实例', () => {
  const { svml } = scaffoldSvml(base([
    { id: 'c', system: 'sys-caption', at: { cue: 's1' } },
    { id: 'h', system: 'headline', text: '大字', at: { cue: 's2' } },
    { id: 's', system: 'sticker', text: '限时', at: { cue: 's3' } },
  ]))
  assert.match(svml, /<time:Clock id="clock"/)
  assert.match(svml, /<time:Window id="/)
  for (const f of ['safe', 'f-headline', 'f-caption']) assert.match(svml, new RegExp(`<space:Frame id="${f}"`))
  assert.match(svml, /<media:Font id="face-cn"/)
  for (const st of ['st-caption', 'st-headline', 'st-sticker']) assert.match(svml, new RegExp(`<typo:Style id="${st}"`))
  assert.ok(svml.includes(SCAFFOLD_PLACEHOLDER), '含占位注释')
  const code = noComments(svml)
  assert.doesNotMatch(code, /<typo:(Flow|Point|Path|Motion)\b|<copy:Value\b|<film:Track\b|<space:Point\b|大字|限时|第一段字幕/)
  const all = ids(code)
  assert.equal(new Set(all).size, all.length, `id 重复：${all.join(',')}`)
})

test('scaffoldSvml：3 段文案 → 3 个 time:Window，帧数与 slots 一致', () => {
  const { svml, warnings } = scaffoldSvml(base([]))
  const wins = [...svml.matchAll(/<time:Window id="([^"]+)" from="(\d+)f" until="(\d+)f"\/>/g)].map((m) => ({ id: m[1], start: Number(m[2]), end: Number(m[3]) }))
  assert.deepEqual(wins, slots.map((s) => ({ id: `w-${s.id}`, start: s.startFrame, end: s.endFrame })))
  assert.deepEqual(warnings, [])
})

test('输出里不含 typo:Stroke 也不含 typo:Motion（脚手架与静态兜底都一样）', () => {
  const input = base([
    { id: 'c', system: 'sys-caption', at: { cue: 's1' }, motion: { kind: 'reveal' } },
    { id: 'h', system: 'headline', text: '大字', at: { cue: 's2' }, motion: { kind: 'emphasis' } },
    { id: 's', system: 'sticker', text: '限时', at: { cue: 's3' } },
  ])
  for (const { svml } of [scaffoldSvml(input), buildSvml(input)]) {
    assert.doesNotMatch(svml, /typo:Stroke/)
    assert.doesNotMatch(svml, /typo:Motion/)
  }
})

test('skill 不存在 → buildViaHypit 走脚手架静态版兜底仍能出片（mock hypit）', { skip: process.platform === 'win32' && 'mock 用 shebang 脚本' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hypit-noskill-'))
  try {
    const bin = join(dir, 'fake-hypit')
    await writeFile(bin, [
      '#!/usr/bin/env node',
      "const fs = require('node:fs')",
      'const a = process.argv.slice(2)',
      "if (a[0] === 'version') { console.log(JSON.stringify({ version: '0.0.0-mock' })); process.exit(0) }",
      "if (a[0] === 'build') { console.log(JSON.stringify({ buildId: 'b-mock-0001' })); process.exit(0) }",
      "if (a[0] === 'get') { fs.writeFileSync(a[a.indexOf('--to') + 1], 'mp4'); process.exit(0) }",
      'process.exit(0)',
      '',
    ].join('\n'))
    await chmod(bin, 0o755)
    const font = join(dir, 'font.ttf')
    await writeFile(font, 'ttf')
    const r = await buildViaHypit({
      workDir: dir, bin, fontPath: font, skillDir: join(dir, 'no-such-skill'),
      input: base([{ id: 'c1', system: 'sys-caption', at: { cue: 's1' } }]),
    })
    assert.equal(r.ok, true, JSON.stringify(r))
    if (r.ok) {
      assert.ok(existsSync(r.mp4))
      assert.ok(r.warnings.some((w) => w.includes('未装 hypit skill') && w.includes('动效缺失')), r.warnings.join('\n'))
    }
    const film = await readFile(join(dir, 'hypit', 'film.svml'), 'utf8')
    assert.match(film, /<typo:Flow id="ev-c1"/)
    assert.doesNotMatch(film, /typo:Stroke/)
    assert.ok((await readFile(join(dir, 'hypit', 'film.scaffold.svml'), 'utf8')).includes(SCAFFOLD_PLACEHOLDER))
    assert.match(await readFile(join(dir, 'hypit', 'build.log'), 'utf8'), /未装 hypit skill/)

    // 员工照 skill 写好的 film.svml（有 film:Film、无静态版标记）→ 原样使用，不被覆盖
    const authored = film.replace(/\s*<!-- clone:static-fallback[^>]*-->/, '')
    await writeFile(join(dir, 'hypit', 'film.svml'), authored)
    const r2 = await buildViaHypit({ workDir: dir, bin, fontPath: font, skillDir: join(dir, 'no-such-skill'), input: base([]) })
    assert.equal(r2.ok, true)
    assert.equal(await readFile(join(dir, 'hypit', 'film.svml'), 'utf8'), authored)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
