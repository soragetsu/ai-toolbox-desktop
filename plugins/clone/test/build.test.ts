import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { lexicalUnits } from '@toolbox/plugin-analyze'
import { probeMedia, type TtsResult } from '@toolbox/plugin-editor'
import { needsApproval, type LlmCallRequest, type PluginContext } from '@toolbox/plugin-sdk'
import { routeFromSettings, toolLabel } from '@toolbox/office'
import clonePlugin, {
  addReviewComment, applyReviewRevision, buildClone, checkSlotScript, generateAssets, matrixEstimate, readBuildRecord, readReview, runMatrix, scriptEstimate, synthesizeVoice, unsupportedNumbers, writeScript,
  type BuildRecord, type Template,
} from '../src/index'
import { makeSample } from '../../analyze/test/sample'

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
    { name: 'hook', cue: 'hook', meaning: '开场钩子', ratio: 0, ratioEnd: 0.4, required: true },
    { name: 'proof', cue: 'proof', meaning: '真实卖点', ratio: 0.2, required: true },
  ],
  events: [{ id: 'e1', system: 'headline', track: 'headline', kind: 'enter', component: 'headline', at: { cue: 'proof', word: 'proof', edge: 'start', offsetMs: 0 }, serves: '强调卖点' }],
  transferable: ['直接点题'], notTransferable: [], meta: { from: 'format', generator: 'test', createdAt: '2026-10-26T00:00:00.000Z' },
}

const product = { name: '省心杯', facts: ['可拆洗杯盖', '食品接触用不锈钢内胆'], tone: '直接、口语化' }
const script = { slots: [{ id: 'hook', text: '{hook}选省心杯{/hook}真的省心！' }, { id: 'proof', text: '{proof}杯盖能拆洗，日常清洁方便。' }] }

function ctxOf(dataDir: string, llm?: PluginContext['llm']): PluginContext {
  return { dataDir, settings: { ffmpegPath: FFMPEG, ffprobePath: FFPROBE }, log() {}, progress() {}, cloud: async () => { throw new Error('测试不应走云端') }, ...(llm ? { llm } : {}) }
}

test('clone.script：逐槽校验、资料外数字重试、标记与报价', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'clone-script-'))
  const calls: LlmCallRequest[] = []
  const llm: PluginContext['llm'] = async (_feature, req) => {
    calls.push(req)
    const slot2 = JSON.stringify(req.messages).includes('槽位 proof')
    const retry = req.messages.length > 2
    const text = slot2 ? script.slots[1].text : retry ? script.slots[0].text : '{hook}选省心杯{/hook}销量99！'
    return { content: JSON.stringify({ text }), provider: 'fake', model: 'offline' }
  }
  const result = await writeScript({ project: 'p1', template, product }, ctxOf(dir, llm))
  assert.equal(calls.length, 3)
  assert.equal(result.slots.length, 2)
  assert.equal(JSON.parse(await readFile(result.path, 'utf8')).slots[0].text, script.slots[0].text)
  assert.deepEqual(unsupportedNumbers('销量99，3种人都爱', product), ['99', '3'])
  assert.ok(checkSlotScript(template.slots[0], template, script.slots[0].text, product).errors.length === 0)
  assert.match(checkSlotScript(template.slots[0], template, '{hook}选省心杯{/hook}销量99！', product).errors.join('；'), /资料里没有的数据/)
  assert.equal(scriptEstimate({ template }, 'cloud').cloudCalls, 2)
  assert.equal(scriptEstimate({ template }, 'own').ownCalls, 2)
})

test('报价与审批：生成工具需批准、按槽位计价、本机合成本身免费', () => {
  const byName = (name: string) => clonePlugin.tools.find((t) => t.name === name)!
  for (const name of ['clone.script', 'clone.voice', 'clone.assets']) assert.equal(needsApproval(byName(name), {}), true, name)
  assert.equal(needsApproval(byName('clone.build'), {}), false)
  assert.equal(byName('clone.voice').estimate!({ script }, 'cloud').cloudCalls, 2)
  assert.equal(byName('clone.assets').estimate!({ main: { prompt: 'x' }, broll: [{ id: 'b', kind: 'video', prompt: 'y' }] }, 'cloud').cloudCalls, 2)
  assert.equal(byName('clone.build').estimate!({}, 'local').totalCredits, 0)
  assert.equal(routeFromSettings({ 'editor.speech': { mode: 'own' } }, 'clone.voice'), 'own')
  assert.equal(routeFromSettings({ 'image.grsai': { mode: 'own' } }, 'clone.assets'), 'own')
  assert.equal(toolLabel('clone.build'), '复刻出片')
})

function fakeTts(root: string, realAudio: boolean) {
  let sequence = 0
  return async (text: string) => {
    const id = sequence++
    let audio = Buffer.from(`fake-mp3-${id}`)
    if (realAudio) {
      const file = join(root, `tts-${id}.mp3`)
      execFileSync(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:a', 'libmp3lame', '-b:a', '32k', file])
      audio = await readFile(file)
    }
    const units = lexicalUnits(text)
    const step = 1000 / Math.max(1, units.length)
    const words = units.map((u, index) => ({ text: u.core, start: index * step / 1000, end: (index + 1) * step / 1000 }))
    const result: TtsResult = { audio, format: 'mp3', duration: 1, sentences: [{ text, start: 0, end: 1, words }], words, wordLevel: 'exact' }
    return { result }
  }
}

test('clone.voice：TTS 词级时间映射回模板标记并生成整数帧时间线', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'clone-voice-'))
  const result = await synthesizeVoice({ project: 'p2', template, script }, ctxOf(dir), { synthesize: fakeTts(dir, false) })
  assert.equal(result.durationMs, 2000)
  assert.equal(result.timeline.totalFrames, 60)
  assert.equal(result.timeline.marks.hook.found, true)
  assert.equal(result.timeline.marks.proof.found, true)
  assert.equal(result.timeline.events[0].startFrame >= 30, true)
  assert.ok(existsSync(result.audio) && existsSync(result.timelinePath))
  assert.equal(result.outputs[0], result.audio)
  const variant = await synthesizeVoice({ project: 'p2', template, script, voiceId: 'product-en' }, ctxOf(dir), { synthesize: fakeTts(dir, false) })
  assert.notEqual(variant.path, result.path)
  assert.match(variant.path, /voice[\\/]product-en[\\/]voice\.json$/)
})

test('clone.assets：主图 → B-roll 两层、哈希缓存与上游变化失效', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'clone-assets-'))
  let imageCalls = 0
  let videoCalls = 0
  const generated = async (name: string) => {
    const path = join(dir, `${name}.bin`)
    await writeFile(path, name)
    return path
  }
  const deps = {
    image: async () => { imageCalls++; return generated(`image-${imageCalls}`) },
    video: async () => { videoCalls++; return generated(`video-${videoCalls}`) },
  }
  const input = { project: 'p3', main: { prompt: '产品主图', params: { ratio: '9:16' } }, broll: [{ id: 'b1', kind: 'video' as const, prompt: '手持使用', params: { seconds: 4 } }] }
  const first = await generateAssets(input, ctxOf(dir), deps)
  assert.equal(first.generated, 2)
  assert.equal(first.graph.nodes[0].depth, 1)
  assert.equal(first.graph.nodes[1].depth, 2)
  assert.equal(first.graph.nodes[1].upstreamHash, first.graph.nodes[0].hash)
  const second = await generateAssets(input, ctxOf(dir), deps)
  assert.equal(second.generated, 0)
  assert.equal(second.reused, 2)
  assert.equal(imageCalls, 1)
  assert.equal(videoCalls, 1)
  await generateAssets({ ...input, main: { prompt: '换一张产品主图', params: { ratio: '9:16' } } }, ctxOf(dir), deps)
  assert.equal(imageCalls, 2)
  assert.equal(videoCalls, 2)
})

test('clone.script → clone.voice → clone.build：真实 FFmpeg 出主轨与成片，构建记录可重开', { skip: !hasFfmpeg && '没有 ffmpeg' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'clone-e2e-build-'))
  const dataDir = join(root, 'data')
  await mkdir(dataDir, { recursive: true })
  const base = makeSample(root, FFMPEG)
  const voice = await synthesizeVoice({ project: 'demo', template, script }, ctxOf(dataDir), { synthesize: fakeTts(root, true) })
  const result = await buildClone({ project: 'demo', template, script, voice: voice.path, base, buildId: 'build-1' }, ctxOf(dataDir), {
    render: async (_timeline, _ctx, o) => {
      const layer = join(o.dir, 'layer.mov')
      const composite = join(o.dir, 'rendered.mp4')
      await writeFile(layer, 'offline-render-placeholder')
      await copyFile(o.base, composite)
      return { layer, composite }
    },
  })
  assert.ok(existsSync(result.base) && existsSync(result.composite) && existsSync(result.layer!))
  const media = await probeMedia(result.composite, FFPROBE)
  assert.ok(Math.abs(media.duration - 2) < 0.15, `duration=${media.duration}`)
  const record: BuildRecord = await readBuildRecord(result.recordPath)
  assert.equal(record.outcome, 'complete')
  assert.equal(record.artifacts.composite, result.composite)
  assert.ok(record.steps.every((s) => s.status === 'done'))
  for (const path of Object.values(record.snapshots)) assert.ok(existsSync(path), path)
  assert.ok(existsSync(record.artifacts.log))

  const same = await buildClone({ project: 'demo', from: result.recordPath, buildId: 'build-same' }, ctxOf(dataDir), {
    render: async () => { throw new Error('完全相同的派生构建不应重渲') },
  })
  const sameRecord = await readBuildRecord(same.recordPath)
  assert.deepEqual(sameRecord.reuse?.steps.sort(), ['base', 'composite', 'layer', 'timeline'])
  await assert.rejects(buildClone({ project: 'demo', from: result.recordPath, script: { slots: [{ id: 'hook', text: '{hook}换文案{/hook}啦！' }, script.slots[1]] } }, ctxOf(dataDir)), /先用 clone.voice/)

  const modified = structuredClone(template)
  modified.events[0].text = '可拆洗杯盖'
  let renderedFrames = 0
  const patched = await buildClone({ project: 'demo', from: result.recordPath, template: modified, buildId: 'build-patched' }, ctxOf(dataDir), {
    render: async (local, _ctx, o) => {
      renderedFrames += local.totalFrames
      const layer = join(o.dir, 'layer.mov')
      const composite = join(o.dir, 'rendered.mp4')
      await writeFile(layer, 'offline-render-placeholder')
      await copyFile(o.base, composite)
      return { layer, composite }
    },
  })
  const patchedRecord = await readBuildRecord(patched.recordPath)
  assert.deepEqual(patchedRecord.reuse?.affectedRanges, [[30, 60]])
  assert.ok(patchedRecord.reuse?.steps.includes('base'))
  assert.equal(renderedFrames, 30)
  assert.equal(patchedRecord.derivedFrom?.id, 'build-1')
  assert.equal((await readBuildRecord(result.recordPath)).artifacts.composite, result.composite)
  assert.ok(Math.abs((await probeMedia(patched.composite, FFPROBE)).duration - 2) < 0.2)

  let scriptCalls = 0
  let voiceCalls = 0
  let buildCalls = 0
  const matrix = await runMatrix({
    from: result.recordPath, matrixId: 'matrix-test',
    subjects: [{ id: 'original' }, { id: 'other', base }],
    products: [{ id: 'p1', product }, { id: 'p2', product: { ...product, name: '另一个产品' } }],
    ratios: [{ id: 'vertical', width: 1080, height: 1920 }, { id: 'wide', width: 1920, height: 1080 }],
  }, ctxOf(dataDir), {
    script: async () => { scriptCalls++; return { script, path: 'script.json', slots: [], calls: 1, warnings: [] } },
    voice: async () => { voiceCalls++; return { path: voice.path } as any },
    build: async (input: any) => { buildCalls++; return { id: input.buildId, outputs: [`${input.buildId}.mp4`], composite: `${input.buildId}.mp4` } as any },
  })
  assert.equal(matrix.variants.length, 8)
  assert.equal(scriptCalls, 2)
  assert.equal(voiceCalls, 2)
  assert.equal(buildCalls, 8)
  assert.equal(matrixEstimate({ from: result.recordPath, products: [{ id: 'p1', product }], ratios: [{ id: 'a', width: 100, height: 100 }, { id: 'b', width: 200, height: 200 }] }, record, script, 'cloud').cloudCalls, 4)
  const ratioOnly = await runMatrix({ from: result.recordPath, ratios: [{ id: 'wide', width: 1920, height: 1080 }] }, ctxOf(dataDir), {
    script: async () => { throw new Error('比例变化不应改写') }, voice: async () => { throw new Error('比例变化不应配音') },
    build: async () => ({ outputs: [], composite: 'wide.mp4' }) as any,
  })
  assert.equal(ratioOnly.variants.length, 1)

  const comment = await addReviewComment({ build: result.recordPath, atMs: 1500, text: '这里换成可拆洗杯盖', eventId: 'e1' })
  const revised = await applyReviewRevision({ build: result.recordPath, commentId: comment.id }, ctxOf(dataDir), {
    render: async (local, _ctx, o) => {
      const layer = join(o.dir, 'layer.mov')
      const composite = join(o.dir, 'rendered.mp4')
      await writeFile(layer, 'offline-render-placeholder')
      await copyFile(o.base, composite)
      return { layer, composite }
    },
  })
  const review = await readReview(result.recordPath)
  assert.equal(review.comments[0].status, 'applied')
  assert.equal(review.revisions[0].buildId, revised.id)
  assert.deepEqual((await readBuildRecord(revised.recordPath)).reuse?.affectedRanges, [[30, 60]])
  assert.equal((await readBuildRecord(revised.recordPath)).revisionOf?.commentId, comment.id)
  await assert.rejects(buildClone({ project: 'demo', template, script, voice: voice.path, base, buildId: 'build-1' }, ctxOf(dataDir)), /已存在/)
})
