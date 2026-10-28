import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildSelfCheckReport, checkDuration, checkElements, countCaptions, parseBlackdetect, runSelfCheck } from '../src/selfcheck'

const events = [
  { id: 'e1', system: 'sys-caption', component: 'caption' },
  { id: 'e2', system: 'sys-caption', component: 'caption' },
  { id: 'g1', system: 'sys-graphic', component: 'graphic' },
  { id: 'p1', system: 'sys-person', component: 'person' },
  { id: 'b1', system: 'sys-broll', component: 'broll' },
]
const white = { level: 'P0' as const, text: '视频先用白底代替', why: '老板在任务目标里明确要求' }

test('读片有 graphic/broll/person 但产出缺对应元素：note 必须有缺失说明，不写原因判不达标', () => {
  const silent = checkElements(events, [{ event: 'g1', kind: 'color-card' }], [], white)
  assert.equal(silent.passed, false)
  assert.match(silent.reason!, /p1（person）、b1（broll） 没有对应元素，也没写缺失原因/)

  const explained = buildSelfCheckReport({
    actualMs: 10_000, targetMs: 10_000, black: [], captions: 2, events, directive: white,
    elements: [{ event: 'g1', kind: 'color-card', desc: '黄色色卡' }, { event: 'p1', kind: 'circle', desc: '圆框人像占位' }],
    missing: [{ event: 'b1', reason: '白底指令下不导入原片实拍，改用色卡过渡' }],
  })
  assert.equal(explained.passed, true)
  assert.match(explained.note, /b1（broll）未画：白底指令下不导入原片实拍/)
  assert.match(explained.note, /^生效指令（P0）：视频先用白底代替；为什么这样取/)
  assert.match(explained.note, /元素清单：color-card「黄色色卡」←g1，circle「圆框人像占位」←p1/)
})

test('只出一层文字：非 P0 只文字时不达标；P0 明确只要文字时允许', () => {
  const textOnlyOut = [{ event: 'e1', kind: 'caption' }, { kind: 'headline' }]
  const r = checkElements(events, textOnlyOut, [{ event: 'g1', reason: 'x' }, { event: 'p1', reason: 'x' }, { event: 'b1', reason: 'x' }], white)
  assert.equal(r.passed, false)
  assert.match(r.reason!, /只有一层文字/)
  const ok = checkElements(events, textOnlyOut, [], { level: 'P0', text: '只做文字', textOnly: true })
  assert.equal(ok.passed, true)
  assert.match(ok.detail, /按 P0 指令「只做文字」只用文字/)
})

test('自检：时长偏差 >10% 时 note 写原因，不静默', () => {
  const d = checkDuration(13_000, 10_000)
  assert.equal(d.passed, false)
  assert.match(d.reason!, /偏差 30% 超过 10%：成片偏长 3\.0s/)
  const r = buildSelfCheckReport({ actualMs: 13_000, targetMs: 10_000, black: [{ start: 2, end: 4, duration: 2 }], captions: 0, events, directive: white, elements: [{ event: 'g1', kind: 'card' }, { event: 'p1', kind: 'circle' }, { event: 'b1', kind: 'image' }] })
  assert.equal(r.passed, false)
  assert.match(r.note, /自检不达标/)
  assert.match(r.note, /原因·时长：偏差 30%/)
  assert.match(r.note, /原因·黑帧：长黑帧：2\.0–4\.0s/)
  assert.match(r.note, /原因·字幕：字幕只有 0 条/)
  assert.equal(checkDuration(10_500, 10_000).passed, true)
  // 没写生效指令也算不达标，并提示补上
  const nod = buildSelfCheckReport({ actualMs: 10_000, targetMs: 10_000, black: [], captions: 2, events: [] })
  assert.equal(nod.passed, false)
  assert.match(nod.note, /^生效指令：未写明/)
})

test('blackdetect 解析与字幕计数', async () => {
  assert.deepEqual(parseBlackdetect('[blackdetect @ 0x1] black_start:0 black_end:2.04 black_duration:2.04\n'), [{ start: 0, end: 2.04, duration: 2.04 }])
  const dir = mkdtempSync(join(tmpdir(), 'selfcheck-'))
  try {
    writeFileSync(join(dir, 'a.srt'), '1\n00:00:00,000 --> 00:00:01,000\n你好\n\n2\n00:00:01,000 --> 00:00:02,000\n世界\n')
    writeFileSync(join(dir, 'film.svml'), '<!-- style={st-caption} -->\n<typo:Flow id="c1" style={st-caption}/>\n<typo:Flow id="c2" style={st-caption}/>\n<typo:Flow id="h1" style={st-headline}/>')
    assert.equal(await countCaptions(join(dir, 'a.srt')), 2)
    assert.equal(await countCaptions(join(dir, 'film.svml')), 2)
    assert.equal(await countCaptions('7'), 7)
    assert.equal(await countCaptions(undefined), undefined)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

let ffmpeg = false
try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); ffmpeg = true } catch { /* 无 ffmpeg 时跳过 */ }

test('runSelfCheck 跑真实 ffmpeg：检出 2s 黑帧并写 selfcheck.json', { skip: !ffmpeg && '没有 ffmpeg' }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'selfcheck-run-'))
  try {
    const video = join(dir, '成片 测试.mp4')
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=160x284:d=2:r=10', '-f', 'lavfi', '-i', 'color=c=white:s=160x284:d=2:r=10', '-filter_complex', '[0][1]concat=n=2:v=1[v]', '-map', '[v]', '-pix_fmt', 'yuv420p', video])
    const r = await runSelfCheck({ video, targetMs: 4000, captions: 0, directive: white }, { settings: {}, dataDir: dir, log: () => {} } as any)
    assert.equal(r.ok, true)
    if (!r.ok) return
    assert.equal(r.checks.find((c) => c.id === 'black')!.passed, false)
    assert.equal(r.checks.find((c) => c.id === 'duration')!.passed, true)
    assert.match(r.note, /原因·黑帧/)
    assert.ok(r.file.endsWith('selfcheck.json'))
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
