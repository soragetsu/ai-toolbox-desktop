import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { lexicalUnits } from '@toolbox/plugin-analyze'
import type { TtsResult } from '@toolbox/plugin-editor'
import type { PluginContext } from '@toolbox/plugin-sdk'
import { buildClone, readBuildRecord, synthesizeVoice, type BuildRenderOptions, type ResolvedTimeline, type Template } from '../src/index'

const FFMPEG = process.env.FFMPEG_PATH ?? 'ffmpeg'
const FFPROBE = process.env.FFPROBE_PATH ?? FFMPEG.replace(/ffmpeg(\.exe)?$/, 'ffprobe$1')
let hasFfmpeg = true
try { execFileSync(FFMPEG, ['-version'], { stdio: 'ignore' }) } catch { hasFfmpeg = false }

const template: Template = {
  schemaVersion: 1, kind: 'clone.template', format: { id: 'listicle', name: '盘点', def: '' }, fps: 30,
  slots: [
    { id: 'hook', name: '钩子', purpose: '点名产品价值', chars: [6, 12], sourceText: '别错过这款旧产品', estimateMs: 1800 },
    { id: 'proof', name: '证据', purpose: '说一个真实卖点', chars: [6, 14], estimateMs: 2200 },
  ],
  marks: [
    { name: 'hook', cue: 'hook', meaning: '开场钩子', ratio: 0, required: true },
    { name: 'proof', cue: 'proof', meaning: '真实卖点', ratio: 0.2, required: true },
  ],
  events: [{ id: 'e1', system: 'headline', track: 'headline', kind: 'enter', component: 'headline', at: { cue: 'proof', word: 'proof', edge: 'start', offsetMs: 0 }, serves: '强调卖点' }],
  transferable: [], notTransferable: [], meta: { from: 'format', generator: 'test', createdAt: '2026-10-28T00:00:00.000Z' },
}
const script = { kind: 'clone.script', slots: [{ id: 'hook', text: '{hook}选省心杯{/hook}真的省心！' }, { id: 'proof', text: '{proof}杯盖能拆洗，日常清洁方便。' }] }

function ctxOf(dataDir: string): PluginContext {
  return { dataDir, settings: { ffmpegPath: FFMPEG, ffprobePath: FFPROBE }, log() {}, progress() {}, cloud: async () => { throw new Error('测试不应走云端') } }
}

function fakeTts(root: string) {
  let sequence = 0
  return async (text: string) => {
    const file = join(root, `tts-${sequence++}.mp3`)
    execFileSync(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:a', 'libmp3lame', '-b:a', '32k', file])
    const units = lexicalUnits(text)
    const words = units.map((u, k) => ({ text: u.core, start: k / units.length, end: (k + 1) / units.length }))
    const result: TtsResult = { audio: await readFile(file), format: 'mp3', duration: 1, sentences: [{ text, start: 0, end: 1, words }], words, wordLevel: 'exact' }
    return { result }
  }
}

const event = (id: string, cue = 'hook'): Template['events'][number] => ({
  id, system: id, track: id, kind: 'enter', component: 'sticker', at: { cue, word: null, edge: 'start', offsetMs: 0 }, serves: '直接排动效',
})

async function setup(project: string) {
  const root = await mkdtemp(join(tmpdir(), `clone-freeform-${project}-`))
  const dataDir = join(root, 'data')
  await mkdir(dataDir, { recursive: true })
  const voice = await synthesizeVoice({ project, template, script }, ctxOf(dataDir), { synthesize: fakeTts(root) })
  const seen: ResolvedTimeline[] = []
  const render = async (timeline: ResolvedTimeline, _ctx: PluginContext, o: BuildRenderOptions) => {
    seen.push(timeline)
    const layer = join(o.dir, 'layer.mov')
    const composite = join(o.dir, 'rendered.mp4')
    await writeFile(layer, 'offline-render-placeholder')
    await copyFile(o.base, composite)
    return { layer, composite }
  }
  return { root, dataDir, voice, seen, render }
}

test('无模板 + 合法 events：从 script 构造骨架出片，构建记录 eventsOrigin=agent', { skip: !hasFfmpeg && '没有 ffmpeg' }, async () => {
  const { dataDir, voice, seen, render } = await setup('agent')
  const result = await buildClone({ project: 'agent', script, voice: voice.path, events: [event('agent-1')], background: '#fff', width: 360, height: 640, buildId: 'b1' }, ctxOf(dataDir), { render })
  assert.ok(existsSync(result.composite))
  assert.deepEqual(seen[0].events.map((e) => e.id), ['agent-1'])
  const record = await readBuildRecord(result.recordPath)
  assert.equal(record.inputs.eventsOrigin, 'agent')
  assert.equal(record.inputs.templateOrigin, undefined)
  const snapshot = JSON.parse(await readFile(record.snapshots.template, 'utf8'))
  assert.deepEqual(snapshot.slots.map((s: any) => s.id), ['hook', 'proof'])
  assert.ok(snapshot.slots.every((s: any) => s.chars[0] > 0 && s.chars[1] >= s.chars[0]))
  assert.deepEqual(snapshot.marks, [])
})

test('无模板 + 错误锚点：复用中文校验并附完整 events[0] 示例', async () => {
  const root = await mkdtemp(join(tmpdir(), 'clone-freeform-bad-anchor-'))
  const bad = { ...event('bad'), at: { cue: 'hook', word: null, edge: 'start', note: '写错了' } }
  await assert.rejects(
    buildClone({ project: 'bad', script, voice: { audio: 'not-read', slots: {} }, events: [bad], buildId: 'b1' }, ctxOf(root)),
    (e: Error) => /模板不能用：事件 bad\.at 有不认识的字段 note/.test(e.message)
      && e.message.includes('完整 events[0] 示例：{"id":"e1","system":"sticker","component":"sticker","at":{"cue":"hook","word":null,"edge":"start"},"serves":"说明这个事件服务哪句话"}'),
  )
})

test('无模板 + 无 events：明确给两条路径且不产 mp4', async () => {
  const root = await mkdtemp(join(tmpdir(), 'clone-freeform-empty-'))
  await assert.rejects(
    buildClone({ project: 'empty', script, voice: { audio: 'not-read', slots: {} }, buildId: 'b1' }, ctxOf(root)),
    (e: Error) => /没有可用模板，也没有给 events/.test(e.message) && /clone\.read.*clone\.template/.test(e.message) && /直接按结构卡.*events/.test(e.message),
  )
  const files = await readdir(root, { recursive: true })
  assert.equal(files.some((path) => String(path).toLowerCase().endsWith('.mp4')), false)
})

test('有模板 + 追加 events：两类事件都进最终时间线，重复 id 明确报错', { skip: !hasFfmpeg && '没有 ffmpeg' }, async () => {
  const { dataDir, voice, seen, render } = await setup('append')
  const result = await buildClone({ project: 'append', template, script, voice: voice.path, events: [event('agent-2')], background: '#fff', width: 360, height: 640, buildId: 'b1' }, ctxOf(dataDir), { render })
  assert.deepEqual(seen[0].events.map((e) => e.id).sort(), ['agent-2', 'e1'])
  const timeline = JSON.parse(await readFile(result.timeline, 'utf8'))
  assert.deepEqual(timeline.events.map((e: any) => e.id).sort(), ['agent-2', 'e1'])
  const record = await readBuildRecord(result.recordPath)
  assert.equal(record.inputs.templateOrigin, 'inline')
  assert.equal(record.inputs.eventsOrigin, 'agent')
  await assert.rejects(
    buildClone({ project: 'append', template, script, voice: voice.path, events: [event('e1')], background: '#fff', buildId: 'duplicate' }, ctxOf(dataDir), { render }),
    /事件 id 重复：e1/,
  )
  assert.equal(existsSync(join(dataDir, 'clone', 'append', 'builds', 'duplicate')), false)
})

test('有模板 + 无 events：原模板时间线与来源记录保持回归', { skip: !hasFfmpeg && '没有 ffmpeg' }, async () => {
  const { dataDir, voice, seen, render } = await setup('regression')
  const result = await buildClone({ project: 'regression', template, script, voice: voice.path, background: '#fff', width: 360, height: 640, buildId: 'b1' }, ctxOf(dataDir), { render })
  assert.deepEqual(seen[0].events.map((e) => e.id), ['e1'])
  const record = await readBuildRecord(result.recordPath)
  assert.equal(record.inputs.templateOrigin, 'inline')
  assert.equal(record.inputs.eventsOrigin, 'template')
  assert.deepEqual(JSON.parse(await readFile(record.snapshots.template, 'utf8')).events, template.events)
})
