import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { frameToSample, planLayer, sfxEventKey, sfxTrackArgs, writeEventWavs, type SfxEvent } from '../src/index'
import { makeTimeline } from './fixture'

const t = makeTimeline(12)
const plan = (id: string, component: string, params: any, start = 0, end = 300) =>
  planLayer(t, { width: 540, height: 960, captions: false, extra: [{ id, component: component as any, startFrame: start, endFrame: end, params }] }).sfx.filter((e) => e.source.startsWith(`${id}:`))

test('steps：节点弹出 / 打勾 / 完成按排期帧落点', () => {
  const ev = plan('s', 'steps', { steps: ['一', '二', '三'], done: '搞定' }, 10, 200)
  const pops = ev.filter((e) => e.kind === 'pop')
  assert.equal(pops.length, 3)
  assert.equal(pops[0].frame, 10)
  assert.equal(ev.filter((e) => e.kind === 'click').length, 3)
  assert.equal(ev.filter((e) => e.kind === 'ding').length, 1)
  assert.ok(ev.every((e) => e.frame >= 10 && e.frame < 200 && e.source.startsWith('s:')))
  // 不写确认文字：没有勾和完成音
  assert.deepEqual([...new Set(plan('s', 'steps', { steps: ['一', '二'] }, 0, 200).map((e) => e.kind))], ['pop'])
})

test('balance / points / stat / deck：落点与画面排期一致', () => {
  const b = plan('b', 'balance', { left: '买', right: '租', verdict: '租更划算' }, 0, 240)
  assert.equal(b.filter((e) => e.kind === 'hit').length, 2)
  const tilt = b.find((e) => e.kind === 'whoosh')!
  assert.equal(b.find((e) => e.kind === 'stamp')!.frame - tilt.frame, 42)
  const p = plan('p', 'points', { items: ['甲', '乙', '丙'] }, 20, 220)
  assert.deepEqual(p.map((e) => e.kind), ['stamp', 'stamp', 'stamp'])
  assert.equal(p[0].frame, 20 + 10 + 6)
  assert.equal(p[1].frame - p[0].frame, p[2].frame - p[1].frame)
  const st = plan('t', 'stat', { items: ['播放|128万|↑ 3%'] }, 0, 200)
  assert.deepEqual(st.map((e) => e.kind).sort(), ['pop', 'stamp'])
  const d = plan('d', 'deck', { items: ['甲|a', '乙|b', '丙|c'] }, 10, 200)
  assert.equal(d.filter((e) => e.kind === 'whoosh').length, 3)
  assert.equal(d.find((e) => e.source === 'd:land0')!.frame - d.find((e) => e.source === 'd:flip0')!.frame, 24)
})

test('chat / quote：消息弹出、AI 打字、揭开', () => {
  const c = plan('c', 'chat', { messages: ['你好', '你好，我能帮你做什么呢', '写个文案'], first: 'user' }, 0, 300)
  assert.equal(c.filter((e) => e.kind === 'pop').length, 3)
  const typing = c.filter((e) => e.kind === 'typing')
  assert.ok(typing.length >= 2 && typing.length <= 14)
  assert.ok(typing.every((e) => e.source.startsWith('c:msg1.')), '只有 AI 那条出打字声')
  const q = plan('q', 'quote', { text: '行动是治愈恐惧的良药', author: '某人', highlight: '良药' }, 0, 200)
  assert.ok(q.some((e) => e.kind === 'whoosh') && q.some((e) => e.kind === 'sparkle'))
})

test('窗口放不下时按组件报错，不额外出事件；已有 ranking / sfx 事件不受影响', () => {
  assert.throws(() => plan('p', 'points', { items: ['甲', '乙', '丙'] }, 0, 30), /至少需要/)
  const ev = planLayer(t, { width: 540, height: 960, captions: false }).sfx
  assert.ok(ev.length > 0 && ev.every((e) => ['appear', 'move', 'hit'].includes(e.kind)))
})

test('sfxTrackArgs：synth WAV 事件按帧 adelay；缺 WAV 的事件回退 aevalsrc', () => {
  const events: SfxEvent[] = [
    { frame: 30, kind: 'pop', source: 'a' },
    { frame: 45, kind: 'typing', source: 'b' },
    { frame: 60, kind: 'appear', source: 'c' },
  ]
  const wavs = { [sfxEventKey(events[0])]: 'w0.wav', [sfxEventKey(events[1])]: 'w1.wav' }
  const args = sfxTrackArgs({ events, fps: 30, totalFrames: 90, out: 's.wav', wavs })!
  const fc = args[args.indexOf('-filter_complex') + 1]
  assert.deepEqual(args.filter((x, i) => args[i - 1] === '-i' && x.endsWith('.wav')), ['w0.wav', 'w1.wav'])
  assert.equal(args.filter((x) => x === 'lavfi').length, 1, 'appear 回退到 aevalsrc')
  assert.match(fc, /\[1:a\]volume=0\.5,adelay=delays=48000S:all=1\[w0\]/)
  assert.match(fc, /\[2:a\]volume=0\.35,adelay=delays=72000S:all=1\[w1\]/)
  assert.match(fc, /adelay=delays=96000S:all=1/)
  assert.match(fc, /amix=inputs=3:normalize=0/)
  assert.equal(frameToSample(45, 30), 72000)
  // 完全没有 WAV（配方缺失 / 生成失败）：与旧行为一致，全部走 aevalsrc，新事件名借用旧音色
  const fb = sfxTrackArgs({ events, fps: 30, totalFrames: 90, out: 's.wav' })!
  assert.equal(fb.filter((x) => x === 'lavfi').length, 2)
  assert.ok(fb.filter((x, i) => fb[i - 1] === '-i').every((x) => x.startsWith('aevalsrc')))
})

test('writeEventWavs：同事件两次生成内容一致，未知事件名不写文件', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'rk-sfx-'))
  try {
    const events: SfxEvent[] = [{ frame: 3, kind: 'pop', source: 'x' }, { frame: 9, kind: 'hit', source: 'y' }, { frame: 5, kind: 'nope' as any, source: 'z' }]
    const a = await writeEventWavs(events, join(dir, 'a'))
    const b = await writeEventWavs(events, join(dir, 'b'))
    assert.equal(Object.keys(a.wavs).length, 2)
    for (const k of Object.keys(a.wavs)) assert.deepEqual(await readFile(a.wavs[k]), await readFile(b.wavs[k]))
  } finally { await rm(dir, { recursive: true, force: true }) }
})
