import test from 'node:test'
import assert from 'node:assert/strict'
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HYPIT_EASINGS, MOTION_MIN_FRAMES, SCAFFOLD_PLACEHOLDER, buildSvml, buildSvs, motionSpecOf, scaffoldSvml, type ClipEvent, type HypitProjectInput } from './svml'
import { WARN_MOTION, WARN_STATIC, buildViaHypit, filmNotice } from './run'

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

test('脚手架不含 typo:Motion / typo:Stroke（动效只在自动模式里写）', () => {
  const input = base([
    { id: 'c', system: 'sys-caption', at: { cue: 's1' }, motion: { kind: 'reveal' } },
    { id: 'h', system: 'headline', text: '大字', at: { cue: 's2' }, motion: { kind: 'emphasis' } },
  ])
  const { svml } = scaffoldSvml(input)
  assert.doesNotMatch(svml, /typo:Stroke|typo:Motion|ItemKeyframe/)
})

// ---- TASK-SVML-PRIMITIVE-MOTION：事件 → 原语关键帧 ----

interface Kf { at: number; attrs: string; easing?: string }
/** 解析 svml：每个 Motion id → 关键帧；每个元素 id → { motion, window } */
function parseMotion(svml: string) {
  const motions = new Map<string, Kf[]>()
  for (const m of svml.matchAll(/<typo:Motion id="([^"]+)">([\s\S]*?)<\/typo:Motion>/g)) {
    motions.set(m[1], [...m[2].matchAll(/<typo:ItemKeyframe at="(\d+)"([^/]*)\/>/g)].map((k) => ({ at: Number(k[1]), attrs: k[2], easing: /easing="([^"]+)"/.exec(k[2])?.[1] })))
  }
  const windows = new Map([...svml.matchAll(/<time:Window id="([^"]+)" from="(\d+)f" until="(\d+)f"\/>/g)].map((m) => [m[1], Number(m[3]) - Number(m[2])]))
  const elems = [...svml.matchAll(/<typo:(?:Flow|Point) id="([^"]+)"[^>]*during=\{t\.([^}]+)\}[^>]*?(?: motion=\{([^}]+)\})?[^>]*\/>/g)]
    .map((m) => ({ id: m[1], len: windows.get(m[2])!, kfs: m[3] ? motions.get(m[3]) : undefined }))
  return { motions, elems }
}

test('三类事件（headline / caption / sticker）各生成 motion，at 在窗口内且 start+dur ≤ 窗口', () => {
  const { svml, warnings } = buildSvml(base([
    { id: 'h', system: 'headline', text: '大字金句', at: { cue: 's1' } },
    { id: 'c', system: 'sys-caption', at: { cue: 's2' } },
    { id: 's', system: 'sticker', text: '限时', at: { cue: 's3' } },
  ]))
  const { elems } = parseMotion(svml)
  assert.equal(elems.length, 3)
  for (const e of elems) {
    assert.ok(e.kfs && e.kfs.length === 2, `${e.id} 有两帧关键帧（起点 0 时不补 at=0）`)
    for (const k of e.kfs!) assert.ok(k.at >= 0 && k.at < e.len, `${e.id} at=${k.at} 在窗口 ${e.len} 帧内`)
    const dur = e.kfs![1].at - e.kfs![0].at
    assert.ok(dur >= MOTION_MIN_FRAMES, `${e.id} 时长 ${dur} ≥ ${MOTION_MIN_FRAMES}`)
    assert.ok(e.kfs![0].at + dur <= e.len)
  }
  const byId = new Map(elems.map((e) => [e.id, e.kfs!]))
  assert.match(byId.get('ev-h')![0].attrs, /y="60" opacity="0"/)
  assert.match(byId.get('ev-h')![1].attrs, /y="0" opacity="1"/)
  assert.match(byId.get('ev-c')![0].attrs, /clip-left="100"/)
  assert.match(byId.get('ev-s')![0].attrs, /scale="0.7" opacity="0"/)
  // 30fps × 420ms = 12.6 → 13 帧
  assert.equal(byId.get('ev-h')![1].at - byId.get('ev-h')![0].at, 13)
  assert.deepEqual(warnings, [])
  assert.deepEqual(motionSpecOf({ id: 'x', system: 'headline' }, 30), { kind: 'rise', from: 'bottom', startFrame: 0, durationFrames: 13, easing: 'ease-out' })
  assert.equal(motionSpecOf({ id: 'g', system: 'sys-graphic' }, 30), undefined)
  assert.equal(motionSpecOf({ id: 'g', system: 'sys-graphic' }, 30, { firstInWindow: true })?.kind, 'settle')
})

test('窗口很短（< 6 帧）：缩短 duration 并记 warning，不生成越界关键帧', () => {
  const input = base([{ id: 'h', system: 'headline', text: '快', at: { cue: 'tiny' } }])
  input.slots = [...slots, { id: 'tiny', startFrame: 10, endFrame: 14 }]
  const { svml, warnings } = buildSvml(input)
  const [e] = parseMotion(svml).elems
  assert.equal(e.len, 4)
  for (const k of e.kfs!) assert.ok(k.at >= 0 && k.at < e.len, `at=${k.at} 越界`)
  assert.equal(e.kfs![0].at, 0)
  assert.equal(e.kfs![1].at, 3)
  assert.ok(warnings.some((w) => w.startsWith('事件 h：窗口只有 4 帧') && w.includes('缩短')), warnings.join('\n'))
})

test('同 cue 两条事件：startFrame 依次错开 duration/2', () => {
  const { svml } = buildSvml(base([
    { id: 'a', system: 'headline', text: '第一句', at: { cue: 's2' } },
    { id: 'b', system: 'sticker', text: '第二句', at: { cue: 's2' } },
  ]))
  const byId = new Map(parseMotion(svml).elems.map((e) => [e.id, e.kfs!]))
  assert.equal(byId.get('ev-a')![0].at, 0)
  assert.equal(byId.get('ev-a')!.length, 2)
  // 错开的条目：at=0 先压住起始态（真机实测首帧前不保持），再在 ⌊13/2⌋=6 帧起动
  const b = byId.get('ev-b')!
  assert.deepEqual(b.map((k) => k.at), [0, 6, 19])
  assert.equal(b[0].attrs, b[1].attrs)
  assert.match(b[0].attrs, /opacity="0"/)
})

test('easing 非法输入 → 规整为 ease-out 并记 warning；合法值原样', () => {
  const { svml, warnings } = buildSvml(base([
    { id: 'bad', system: 'headline', text: '大字', at: { cue: 's1' }, motion: { easing: 'spring' } },
    { id: 'ok', system: 'sys-caption', at: { cue: 's2' }, motion: { easing: 'ease-in-out' } },
  ]))
  const byId = new Map(parseMotion(svml).elems.map((e) => [e.id, e.kfs!]))
  assert.equal(byId.get('ev-bad')![1].easing, 'ease-out')
  assert.equal(byId.get('ev-ok')![1].easing, 'ease-in-out')
  assert.equal(warnings.filter((w) => w.includes('easing') && w.includes('spring') && w.includes('ease-out')).length, 1)
  assert.ok(!warnings.some((w) => w.includes('ease-in-out') && w.includes('ok')))
})

test('输出扫描：自动模式不含 typo:Stroke，easing 全在白名单，不改 color', () => {
  const { svml } = buildSvml(base([
    { id: 'c', system: 'sys-caption', at: { cue: 's1' }, motion: { kind: 'reveal', easing: 'out-quint' } },
    { id: 'h', system: 'headline', text: '大字', at: { cue: 's1' }, motion: { kind: 'emphasis', easing: 'settle' } },
    { id: 's', system: 'sticker', text: '限时', at: { cue: 's3' }, motion: { easing: 'in-back' } },
  ]))
  assert.doesNotMatch(svml, /typo:Stroke/)
  assert.match(svml, /<typo:Motion /)
  const easings = [...svml.matchAll(/easing="([^"]*)"/g)].map((m) => m[1])
  assert.ok(easings.length >= 3)
  for (const e of easings) assert.ok((HYPIT_EASINGS as readonly string[]).includes(e), `非法 easing：${e}`)
  assert.doesNotMatch(svml, /out-quint|settle"|in-back/)
  assert.doesNotMatch(svml.match(/<typo:Motion[\s\S]*<\/typo:Motion>/)![0], /color=/)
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
      // 自动模式有 motion：按实际说「规则化关键帧」，不再误报静态版（TASK-HYPIT-WARN-FIX）
      assert.ok(r.warnings.some((w) => w.includes('规则化关键帧')), r.warnings.join('\n'))
      assert.ok(!r.warnings.some((w) => w.includes('静态版')), r.warnings.join('\n'))
    }
    const film = await readFile(join(dir, 'hypit', 'film.svml'), 'utf8')
    assert.match(film, /<typo:Flow id="ev-c1"/)
    assert.doesNotMatch(film, /typo:Stroke/)
    assert.ok((await readFile(join(dir, 'hypit', 'film.scaffold.svml'), 'utf8')).includes(SCAFFOLD_PLACEHOLDER))
    assert.match(await readFile(join(dir, 'hypit', 'build.log'), 'utf8'), /规则化关键帧/)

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

test('告警 1/3：自动模式 + 有 typo:Motion → 「规则化关键帧」，不含「静态版」', () => {
  const { svml } = buildSvml(base([{ id: 'h1', system: 'text-headline', text: '大字金句', at: { cue: 's1' } }]))
  assert.ok(svml.includes('<typo:Motion'))
  const w = filmNotice(svml, { skill: true })
  assert.equal(w, WARN_MOTION)
  assert.ok(w?.includes('规则化关键帧') && !w.includes('静态版'))
  assert.equal(filmNotice(svml, { skill: false }), WARN_MOTION)
})

test('告警 2/3：只有占位注释（无 motion）→ 「脚手架静态版」', () => {
  const { svml } = scaffoldSvml(base([]))
  assert.ok(svml.includes(SCAFFOLD_PLACEHOLDER) && !svml.includes('<typo:Motion'))
  const w = filmNotice(svml, { skill: true })
  assert.equal(w, WARN_STATIC)
  assert.ok(w?.includes('脚手架静态版') && w.includes('无动效'))
})

test('告警 3/3：员工改写（无占位、无 motion）→ 不告警', () => {
  const authored = ['<?svml using="@hypit/markup@1"?>', '<svml>', '  <film:Film id="film"/>', '</svml>'].join('\n')
  const warnings = [filmNotice(authored, { authored: true, skill: true })].filter(Boolean)
  assert.deepEqual(warnings, [])
  assert.equal(filmNotice(authored, { skill: true }), undefined)
})
