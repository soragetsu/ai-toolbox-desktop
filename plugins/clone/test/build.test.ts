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
  buildClone, checkSlotScript, generateAssets, normalizeBackground, readBuildRecord, SCRIPT_MAX_TOKENS, SCRIPT_MIN_TOKENS, scriptBudget, scriptEstimate,
  synthesizeVoice, unsupportedNumbers, writeScript,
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
// clone.script 产出的形状（kind 标明来源）：clone.voice / clone.build 只收 clone.script 的文案，或显式 userScript
const script = { kind: 'clone.script', slots: [{ id: 'hook', text: '{hook}选省心杯{/hook}真的省心！' }, { id: 'proof', text: '{proof}杯盖能拆洗，日常清洁方便。' }] }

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
  await assert.rejects(buildClone({ project: 'demo', template, script, voice: voice.path, base, buildId: 'build-1' }, ctxOf(dataDir)), /已存在/)
})

test('clone.script：输出预算随槽位字数与重试放大，撞长度上限后换预算并给出下一步', async () => {
  const short = { chars: [6, 12] as [number, number] }
  const long = { chars: [30, 60] as [number, number] }
  assert.ok(scriptBudget(short) >= SCRIPT_MIN_TOKENS)
  assert.ok(scriptBudget(long) > scriptBudget(short), '字多的槽位预算更大')
  assert.ok(scriptBudget(short, { attempt: 1 }) > scriptBudget(short), '重试预算放大')
  assert.equal(scriptBudget({ chars: [1, 9999] }, { attempt: 3 }), SCRIPT_MAX_TOKENS, '有上限')

  const dir = await mkdtemp(join(tmpdir(), 'clone-script-budget-'))
  const oneSlot: Template = { ...template, slots: [template.slots[0]], marks: template.marks.filter((m) => m.cue === 'hook'), events: [] }
  const calls: LlmCallRequest[] = []
  const llm: PluginContext['llm'] = async (_feature, req) => {
    calls.push(req)
    if (calls.length === 1) throw new Error('「DeepSeek」还没输出正文就到了长度上限，多半是推理模型的思考占满了输出长度')
    return { content: JSON.stringify({ text: script.slots[0].text }), provider: 'fake', model: 'offline' }
  }
  const result = await writeScript({ project: 'budget', template: oneSlot, product }, ctxOf(dir, llm))
  assert.equal(result.calls, 2, '第一次撞长度上限后自动换预算重试')
  assert.ok(calls[1].maxTokens! > calls[0].maxTokens!, `${calls[0].maxTokens} → ${calls[1].maxTokens}`)
  assert.match(JSON.stringify(calls[1].messages), /不要写任何思考过程/)
  assert.match(JSON.stringify(calls[1].messages), /maxTokens=\d+/)

  const alwaysLength: PluginContext['llm'] = async () => { throw new Error('「DeepSeek」还没输出正文就到了长度上限') }
  await assert.rejects(
    writeScript({ project: 'budget2', template: oneSlot, product }, ctxOf(dir, alwaysLength)),
    (e: Error) => /都在输出正文前撞到长度上限/.test(e.message) && /设置 → 模型/.test(e.message) && /字数压到 6–12/.test(e.message),
  )
})

test('纯色底参数：十六进制 / 颜色名 / rgb 归一，非法值不拼进 FFmpeg', () => {
  assert.equal(normalizeBackground('#fff'), '0xFFFFFF')
  assert.equal(normalizeBackground('#FFFFFF'), '0xFFFFFF')
  assert.equal(normalizeBackground('0xffffff'), '0xFFFFFF')
  assert.equal(normalizeBackground({ color: 'white' }), 'white')
  assert.equal(normalizeBackground('rgb(255, 255, 255)'), '0xFFFFFF')
  assert.equal(normalizeBackground(''), undefined)
  assert.equal(normalizeBackground(undefined), undefined)
  assert.throws(() => normalizeBackground('red; -vf x'), /background 颜色无效/)
  assert.throws(() => normalizeBackground(1), /background 颜色必须是字符串/)
})

test('clone.build：没有素材时 background 纯色底出片（真实 FFmpeg），构建记录记来源与哈希', { skip: !hasFfmpeg && '没有 ffmpeg' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'clone-bg-build-'))
  const dataDir = join(root, 'data')
  await mkdir(dataDir, { recursive: true })
  const voice = await synthesizeVoice({ project: 'white', template, script }, ctxOf(dataDir), { synthesize: fakeTts(root, true) })
  const render = async (_timeline: unknown, _ctx: PluginContext, o: { dir: string; base: string }) => {
    const layer = join(o.dir, 'layer.mov')
    const composite = join(o.dir, 'rendered.mp4')
    await writeFile(layer, 'offline-render-placeholder')
    await copyFile(o.base, composite)
    return { layer, composite }
  }
  const first = await buildClone({ project: 'white', template, script, voice: voice.path, background: '#ffffff', width: 720, height: 1280, buildId: 'bg-1' }, ctxOf(dataDir), { render })
  assert.ok(existsSync(first.base) && existsSync(first.composite))
  const media = await probeMedia(first.composite, FFPROBE)
  assert.equal(media.width, 720)
  assert.equal(media.height, 1280)
  assert.ok(Math.abs(media.duration - 2) < 0.2, `duration=${media.duration}`)
  // 抽一帧看左上角是不是白的（FFmpeg color 源真的生效）
  const pixel = execFileSync(FFMPEG, ['-v', 'error', '-ss', '0.5', '-i', first.base, '-frames:v', '1', '-vf', 'crop=8:8:0:0,scale=1:1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1024 })
  assert.ok([...pixel.subarray(0, 3)].every((v) => v >= 250), `pixel=${[...pixel.subarray(0, 3)]}`)
  const record = await readBuildRecord(first.recordPath)
  assert.equal(record.outcome, 'complete')
  assert.equal(record.base?.source, 'background')
  assert.equal(record.base?.color, '0xFFFFFF')
  assert.match(record.base!.hash, /^[0-9a-f]{64}$/)
  assert.equal(record.params.background, '0xFFFFFF')
  assert.equal(record.inputs.background, '0xFFFFFF')
  assert.ok(record.warnings.some((w) => /纯色底/.test(w)))
  assert.ok(record.steps.every((s) => s.status === 'done'))

  // 同一份纯色底来源 → 同一个 base 哈希（父构建复用按它判定）
  const second = await buildClone({ project: 'white', template, script, voice: voice.path, bg: { color: 'white' }, width: 720, height: 1280, buildId: 'bg-2' }, ctxOf(dataDir), { render })
  const secondRecord = await readBuildRecord(second.recordPath)
  assert.equal(secondRecord.base?.color, 'white')
  assert.notEqual(secondRecord.base!.hash, record.base!.hash, '颜色写法不同、来源不同，哈希不同')
  const again = await buildClone({ project: 'white', template, script, voice: voice.path, background: '#ffffff', width: 720, height: 1280, buildId: 'bg-3' }, ctxOf(dataDir), { render })
  assert.equal((await readBuildRecord(again.recordPath)).base!.hash, record.base!.hash, '同来源重跑哈希一致')
})

test('clone.build：没给素材也没给 background 时仍然明确报错，非法颜色不落构建目录', { skip: !hasFfmpeg && '没有 ffmpeg' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'clone-bg-missing-'))
  const dataDir = join(root, 'data')
  await mkdir(dataDir, { recursive: true })
  const voice = await synthesizeVoice({ project: 'plain', template, script }, ctxOf(dataDir), { synthesize: fakeTts(root, true) })
  await assert.rejects(
    buildClone({ project: 'plain', template, script, voice: voice.path, buildId: 'none' }, ctxOf(dataDir)),
    /没有主视觉素材.*background/,
  )
  await assert.rejects(
    buildClone({ project: 'plain', template, script, voice: voice.path, background: 'red; -vf x', buildId: 'bad' }, ctxOf(dataDir)),
    /background 颜色无效/,
  )
  assert.equal(existsSync(join(dataDir, 'clone', 'plain', 'builds', 'bad')), false)
})
