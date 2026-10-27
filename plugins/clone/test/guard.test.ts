/**
 * 复刻防跑偏 + 防重复扣费（feat/clone-guard）：
 * 强制完整读片、0 事件报错、内联模板 / 校验提示透出、at.text 文字锚、同帧 / 1 帧告警、文案照抄拒绝、
 * 配音按槽缓存与按内容隔离、构建快照音频、素材回执续取 / 崩溃不重提。全部离线；FFmpeg 那条在没有 ffmpeg 时跳过。
 * 回归夹具 test/fixtures/review-pack/ 取自一次真实失败的复刻（quick 读片、timeline 0 事件、模型内联模板 at:{slot,text}、文案与原片一致），只留最小 JSON。
 */
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { lexicalUnits } from '@toolbox/plugin-analyze'
import type { TtsResult } from '@toolbox/plugin-editor'
import type { PluginContext } from '@toolbox/plugin-sdk'
import {
  buildClone, findTextUnits, generateAssets, PREFLIGHT_NOTE, QuickReadError, readBuildRecord, resolveTemplate, runTemplate, SCRIPT_SIMILARITY_LIMIT,
  synthesizeVoice, templateFromAnalysis, textSimilarity, validateTemplate, ZeroEventsError,
  type Template,
} from '../src/index'

const FIX = join(import.meta.dirname, 'fixtures', 'review-pack')
const fixture = async (name: string) => JSON.parse(await readFile(join(FIX, name), 'utf8'))

const FFMPEG = process.env.FFMPEG_PATH ?? 'ffmpeg'
const FFPROBE = process.env.FFPROBE_PATH ?? FFMPEG.replace(/ffmpeg(\.exe)?$/, 'ffprobe$1')
let hasFfmpeg = true
try { execFileSync(FFMPEG, ['-version'], { stdio: 'ignore' }) } catch { hasFfmpeg = false }

function ctxOf(dataDir: string, cloud?: PluginContext['cloud']): PluginContext {
  return {
    dataDir, settings: { ffmpegPath: FFMPEG, ffprobePath: FFPROBE }, log() {}, progress() {},
    cloud: cloud ?? (async () => { throw new Error('测试不应走云端') }),
  }
}

/** 假 TTS：每个字均分 1 秒；calls 记调用次数，failAt = 第几次调用抛错 */
function fakeTts(o: { failAt?: number; root?: string; real?: boolean } = {}) {
  const state = { calls: 0 }
  const synthesize = async (text: string) => {
    state.calls++
    if (o.failAt && state.calls === o.failAt) throw new Error('TTS 服务超时')
    let audio = Buffer.from(`fake-mp3-${text}`)
    if (o.real && o.root) {
      const file = join(o.root, `tts-${state.calls}.mp3`)
      execFileSync(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-c:a', 'libmp3lame', '-b:a', '32k', file])
      audio = await readFile(file)
    }
    const units = lexicalUnits(text)
    const step = 1 / Math.max(1, units.length)
    const words = units.map((u, k) => ({ text: u.core, start: k * step, end: (k + 1) * step }))
    const result: TtsResult = { audio, format: 'mp3', duration: 1, sentences: [{ text, start: 0, end: 1, words }], words, wordLevel: 'exact' }
    return { result }
  }
  return { state, synthesize }
}

/** 取证 + 读片目录：assets/<taskId>/structure.json / analysis.json / timeline.json */
async function makeTaskDir(dataDir: string, taskId: string, analysisPatch?: (a: any) => void) {
  const dir = join(dataDir, 'assets', taskId)
  await mkdir(dir, { recursive: true })
  const analysis = await fixture('analysis.json')
  analysisPatch?.(analysis)
  await writeFile(join(dir, 'analysis.json'), JSON.stringify(analysis), 'utf8')
  await copyFile(join(FIX, 'structure.json'), join(dir, 'structure.json'))
  await copyFile(join(FIX, 'timeline.json'), join(dir, 'timeline.json'))
  return dir
}

const twoSlot = (events: Template['events']): Template => ({
  schemaVersion: 1, kind: 'clone.template', format: { id: 'talking-head', name: '口播', def: '' }, fps: 30,
  slots: [{ id: 'a', name: 'A', purpose: '', chars: [4, 12] }, { id: 'b', name: 'B', purpose: '', chars: [4, 12] }],
  marks: [], events, transferable: [], notTransferable: [], meta: { from: 'analysis', generator: 'test', createdAt: '2026-10-27T00:00:00.000Z' },
})
const ev = (id: string, at: any, extra: Partial<Template['events'][number]> = {}) => ({ id, system: 'sticker', track: 'sticker', kind: 'enter', component: 'sticker', at, serves: '', ...extra })
const voiceOf = (texts: Record<string, string>) => Object.fromEntries(Object.entries(texts).map(([id, text]) => {
  const units = lexicalUnits(text)
  return [id, { durationMs: 1000, words: units.map((u, k) => ({ text: u.core, startMs: Math.round(k * 1000 / units.length), endMs: Math.round((k + 1) * 1000 / units.length) })) }]
}))

// ---------- 1. 完整读片 ----------

test('评审包回归：quick 读片 → clone.template 拒绝并给出 depth: full 重读的下一步（生成与沿用两条路都拦）', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'clone-guard-quick-'))
  const dir = await makeTaskDir(dataDir, 'ref1')
  assert.equal((await fixture('clone-read.json')).depth, 'quick', '夹具就是那次 quick 读片')
  await assert.rejects(runTemplate({ taskId: 'ref1' }, ctxOf(dataDir)), (e: Error) =>
    e instanceof QuickReadError && /快速粗读（depth: quick）/.test(e.message) && /taskId: "ref1"、depth: "full"、force: true/.test(e.message))
  assert.equal(existsSync(join(dir, 'template.json')), false, '不落空模板')
  // 已有 template.json 时也不沿用 quick 读片的结果
  await writeFile(join(dir, 'template.json'), JSON.stringify(twoSlot([ev('e1', { cue: 'a', word: null, edge: 'start' })])), 'utf8')
  await assert.rejects(runTemplate({ taskId: 'ref1' }, ctxOf(dataDir)), QuickReadError)
})

// ---------- 2. 0 事件 ----------

test('评审包回归：读片 timeline 0 事件 → 生成模板直接报错（不再只是警告），不写出空模板', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'clone-guard-zero-'))
  const dir = await makeTaskDir(dataDir, 'ref2', (a) => { a.meta.depth = 'full' })
  const [structure, analysis, timeline] = await Promise.all([fixture('structure.json'), fixture('analysis.json'), fixture('timeline.json')])
  assert.equal(timeline.sections.flatMap((s: any) => s.events).length, 0)
  assert.throws(() => templateFromAnalysis({ structure, analysis, timeline }), (e: Error) =>
    e instanceof ZeroEventsError && /0 个事件/.test(e.message) && /快速粗读/.test(e.message) && /depth: "full"、force: true/.test(e.message))
  await assert.rejects(runTemplate({ taskId: 'ref2' }, ctxOf(dataDir)), /没有任何可迁移的事件.*clone\.read/)
  assert.equal(existsSync(join(dir, 'template.json')), false)
  // 已有的 0 事件模板也不沿用
  await writeFile(join(dir, 'template.json'), JSON.stringify(twoSlot([])), 'utf8')
  await assert.rejects(runTemplate({ taskId: 'ref2' }, ctxOf(dataDir)), /没有任何事件（0 个）.*force: true/)
})

test('0 事件模板到了 clone.voice / clone.build 也被拒绝（未调用付费接口）', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'clone-guard-zero-voice-'))
  const tts = fakeTts()
  const script = { a: '第一段文字', b: '第二段文字' }
  await assert.rejects(synthesizeVoice({ project: 'z', template: twoSlot([]), script, userScript: true }, ctxOf(dataDir), tts),
    (e: Error) => /模板没有任何事件（0 个）/.test(e.message) && e.message.includes(PREFLIGHT_NOTE))
  assert.equal(tts.state.calls, 0)
  await assert.rejects(buildClone({ project: 'z', template: twoSlot([]), script, userScript: true, voice: { audio: 'x', slots: {} }, buildId: 'b0' }, ctxOf(dataDir)), /0 个/)
  assert.equal(existsSync(join(dataDir, 'clone', 'z', 'builds', 'b0')), false, '输入不合格不占 buildId')
})

// ---------- 3. 内联模板、校验提示、at.text、同帧 / 1 帧 ----------

test('评审包回归：模型内联模板 at:{slot,text} → text 按新文案第一次出现处落锚；内联与别名提示进警告；不再同帧顺延', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'clone-guard-inline-'))
  const template = await fixture('inline-template.json')
  const script = await fixture('script.json')
  const tts = fakeTts()
  const r = await synthesizeVoice({ project: 'pack', template, script, userScript: true }, ctxOf(dataDir), tts)
  assert.ok(r.warnings.some((w) => /模板是内联传入的/.test(w)), r.warnings.join('\n'))
  assert.ok(r.warnings.some((w) => /模板校验提示：事件 k1\.at 的槽位写在 slot，已按 cue 处理/.test(w)))
  assert.ok(r.warnings.some((w) => /userScript: true/.test(w)))
  assert.ok(!r.warnings.some((w) => /同一帧|只有 1 帧|找不到/.test(w)), r.warnings.join('\n'))
  const doc = JSON.parse(await readFile(r.path, 'utf8'))
  assert.equal(doc.inputs.templateOrigin, 'inline')
  assert.equal(doc.inputs.scriptOrigin, 'user')
  const anchors: Record<string, [string, string]> = { k1: ['s2', '花青素'], k2: ['s2', '类胡萝卜素'], k3: ['s3', '绣球花'], k4: ['s3', '空中电台'] }
  const byId = Object.fromEntries(r.timeline.events.map((e) => [e.id, e]))
  for (const [id, [slot, text]] of Object.entries(anchors)) {
    const e = byId[id]
    assert.ok(e, id)
    assert.equal(e.word?.slot, slot, id)
    assert.equal(e.word?.show[0], text[0], `${id} 落在「${text}」上，实际 ${e.word?.show}`)
    const sl = r.timeline.slots.find((s) => s.id === slot)!
    assert.ok(e.startFrame > sl.startFrame, `${id} 不再挤在槽位起点`)
    assert.ok(e.endFrame - e.startFrame > 1, `${id} 不是 1 帧事件`)
  }
  assert.ok(byId.k1.startFrame < byId.k2.startFrame && byId.k3.startFrame < byId.k4.startFrame)
})

test('相对 template/script 按本任务工作区解析并防逃逸；绝对路径保持可用', async () => {
  const root = await mkdtemp(join(tmpdir(), 'clone-guard-workspace-'))
  const dataDir = join(root, 'data')
  const workspace = join(root, 'workspace')
  await mkdir(workspace, { recursive: true })
  const template = twoSlot([ev('e1', { cue: 'a', word: null, edge: 'start' })])
  const script = { a: '第一段文字', b: '第二段文字' }
  await writeFile(join(workspace, 'template.json'), JSON.stringify(template), 'utf8')
  await writeFile(join(workspace, 'script.json'), JSON.stringify(script), 'utf8')
  const ctx = { ...ctxOf(dataDir), workspace }

  const relative = await synthesizeVoice({ project: 'relative', template: 'template.json', script: 'script.json', userScript: true }, ctx, fakeTts())
  const relativeRecord = JSON.parse(await readFile(relative.path, 'utf8'))
  assert.equal(relativeRecord.inputs.templateOrigin, 'file')
  assert.equal(relativeRecord.inputs.scriptOrigin, 'user')

  const absolute = await synthesizeVoice({ project: 'absolute', template: join(workspace, 'template.json'), script: join(workspace, 'script.json'), userScript: true }, ctx, fakeTts())
  assert.equal(JSON.parse(await readFile(absolute.path, 'utf8')).inputs.templateOrigin, 'file')
  await assert.rejects(synthesizeVoice({ project: 'escape', template: '../template.json', script, userScript: true }, ctx, fakeTts()), /复刻模板路径越界.*路径不在工作区里/)
})

test('锚点字段：未知字段报错、word 与 text 二选一；文字锚找不到时警告并按槽位起点兜底；findTextUnits 忽略标点', () => {
  const bad = validateTemplate(twoSlot([ev('e1', { cue: 'a', word: null, edge: 'start', note: 'x' })]))
  assert.match(bad.errors.join('；'), /事件 e1\.at 有不认识的字段 note.*text/)
  const both = validateTemplate({ ...twoSlot([]), marks: [{ name: 'm', cue: 'a', meaning: '', ratio: 0 }], events: [ev('e1', { cue: 'a', word: 'm', text: '你好', edge: 'start' })] })
  assert.match(both.errors.join('；'), /word 和 text 只能二选一/)
  const empty = validateTemplate(twoSlot([ev('e1', { cue: 'a', text: '  ', edge: 'start' })]))
  assert.match(empty.errors.join('；'), /text 要是非空字符串/)

  const t = twoSlot([ev('e1', { cue: 'b', text: '不存在的词', edge: 'start' }, { track: 't1' }), ev('e2', { cue: 'b', text: '省心，杯', edge: 'end' }, { track: 't2' })])
  const script = { a: '今天说个好东西', b: '这个省心杯真好用' }
  const tl = resolveTemplate(t, script, voiceOf(script))
  assert.ok(tl.warnings.some((w) => /文字锚「不存在的词」在新文案槽位 b 里找不到/.test(w)), tl.warnings.join('\n'))
  const e1 = tl.events.find((e) => e.id === 'e1')!
  assert.equal(e1.startFrame, tl.slots[1].startFrame)
  assert.equal(e1.approx, true)
  assert.deepEqual(findTextUnits([{ show: '这个', say: '这个' }, { show: '省心', say: '省心' }, { show: '杯！', say: '杯' }], '省心杯'), [1, 2])
  assert.equal(findTextUnits([{ show: '这个', say: '这个' }], '杯'), null)
})

test('同轨两个事件锚在同一处 → 警告「同一帧顺延」与「只有 1 帧」；音效 1 帧不提示', () => {
  const t = twoSlot([
    ev('e1', { cue: 'a', word: null, edge: 'start' }),
    ev('e2', { cue: 'a', word: null, edge: 'start' }),
    ev('s1', { cue: 'b', word: null, edge: 'start' }, { system: 'sfx', track: 'sfx', component: 'sfx', until: { cue: 'b', word: 0, edge: 'start', offsetMs: 30 } }),
  ])
  const script = { a: '今天说个好东西', b: '这个省心杯真好用' }
  const tl = resolveTemplate(t, script, voiceOf(script))
  assert.ok(tl.warnings.some((w) => /事件 e2 与 e1 起点撞在同一帧，已顺延 1 帧/.test(w)), tl.warnings.join('\n'))
  assert.ok(tl.warnings.some((w) => /事件 e1（sticker）只有 1 帧/.test(w)))
  assert.ok(!tl.warnings.some((w) => /事件 s1/.test(w)))
})

// ---------- 4. 文案必须改写 ----------

test('评审包回归：文案与参考片原文几乎一样 → 拒绝并指向 clone.script；手写内联文案要 userScript；阈值有测试', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'clone-guard-script-'))
  await makeTaskDir(dataDir, 'ref3', (a) => { a.meta.depth = 'full' })
  const template = await fixture('inline-template.json')
  const pack = await fixture('script.json')
  const tts = fakeTts()
  // 冒充 clone.script 产物，但内容就是原片口播：按 taskId 的逐字转写比对
  const copied = { kind: 'clone.script', slots: Object.entries(pack).map(([id, text]) => ({ id, text })) }
  await assert.rejects(synthesizeVoice({ project: 'p', taskId: 'ref3', template, script: copied }, ctxOf(dataDir), tts), (e: Error) =>
    /文案和参考片原文几乎一样（相似度 (9\d|100)%，上限 80%）/.test(e.message) && /clone\.script/.test(e.message) && e.message.includes(PREFLIGHT_NOTE))
  // 不是 clone.script 产物、也没说是老板给的
  await assert.rejects(synthesizeVoice({ project: 'p', template, script: pack }, ctxOf(dataDir), tts), /不是 clone\.script 生成的.*userScript: true/)
  await assert.rejects(buildClone({ project: 'p', taskId: 'ref3', template, script: copied, voice: { audio: 'x', slots: {} }, buildId: 'copy' }, ctxOf(dataDir)), /几乎一样/)
  assert.equal(existsSync(join(dataDir, 'clone', 'p', 'builds', 'copy')), false)
  assert.equal(tts.state.calls, 0, '拒绝发生在付费 TTS 之前')

  // 阈值：照抄只改标点 ≈ 1；同题改写远低于 0.8
  const transcript = (await fixture('structure.json')).speech.words.map((w: any) => w.text).join('')
  const joined = Object.values(pack).join('')
  assert.equal(SCRIPT_SIMILARITY_LIMIT, 0.8)
  assert.ok(textSimilarity(joined, transcript) >= 0.95, `${textSimilarity(joined, transcript)}`)
  const rewrite = '冬天手干裂怎么办？先看成分表里有没有尿素和神经酰胺，再挑不黏手的质地，最后闻闻香味淡不淡，别光被包装吸引。'
  assert.ok(textSimilarity(rewrite, transcript) < 0.5, `${textSimilarity(rewrite, transcript)}`)
  assert.equal(textSimilarity('', transcript), 0)
  assert.ok(textSimilarity('Hello, World!', 'hello world') > 0.99, '忽略大小写与标点')
})

// ---------- 7. 配音按槽缓存 + 按内容隔离 ----------

test('配音按槽缓存：第 5 槽失败后重跑只补第 5 槽（前 4 槽不重复付费）；换文案输出换目录、不覆盖旧音频', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'clone-guard-voice-cache-'))
  const template = await fixture('inline-template.json')
  const script = await fixture('script.json')
  const first = fakeTts({ failAt: 5 })
  await assert.rejects(synthesizeVoice({ project: 'vc', template, script, userScript: true }, ctxOf(dataDir), first),
    /槽位 s5（s5）配音失败：TTS 服务超时。前面 4 个槽位的配音已缓存/)
  assert.equal(first.state.calls, 5)

  const second = fakeTts()
  const r2 = await synthesizeVoice({ project: 'vc', template, script, userScript: true }, ctxOf(dataDir), second)
  assert.equal(second.state.calls, 1, '只补第 5 槽')
  assert.equal(r2.reused, 4)
  assert.equal(r2.synthesized, 1)
  const audio1 = await readFile(r2.audio)

  const third = fakeTts()
  const r3 = await synthesizeVoice({ project: 'vc', template, script, userScript: true }, ctxOf(dataDir), third)
  assert.equal(third.state.calls, 0, '全部命中缓存')
  assert.equal(r3.path, r2.path, '同样的输入落同一个内容目录')
  // 语速变了 = 新的缓存键
  const faster = fakeTts()
  await synthesizeVoice({ project: 'vc', template, script, userScript: true, speed: 1.2 }, ctxOf(dataDir), faster)
  assert.equal(faster.state.calls, 5)

  const changed = { ...script, s5: '下次去花园，记得多看两眼，你看到的是一场精心安排的合作。' }
  const fourth = fakeTts()
  const r4 = await synthesizeVoice({ project: 'vc', template, script: changed, userScript: true }, ctxOf(dataDir), fourth)
  assert.equal(fourth.state.calls, 1, '只为改了的槽位付费')
  assert.notEqual(r4.path, r2.path, '内容变了换目录')
  assert.notEqual(r4.audio, r2.audio)
  assert.deepEqual(await readFile(r2.audio), audio1, '旧音频没被覆盖')
})

test('clone.build 把配音音频快照进构建目录，之后重跑 clone.voice 不影响旧构建；内联模板与校验提示进构建记录', { skip: !hasFfmpeg && '没有 ffmpeg' }, async () => {
  const root = await mkdtemp(join(tmpdir(), 'clone-guard-build-'))
  const dataDir = join(root, 'data')
  await mkdir(dataDir, { recursive: true })
  const template = twoSlot([ev('e1', { slot: 'b', text: '省心杯', edge: 'start' })])
  const script = { kind: 'clone.script', slots: [{ id: 'a', text: '今天说个好东西' }, { id: 'b', text: '这个省心杯真好用' }] }
  const voice = await synthesizeVoice({ project: 'snap', template, script }, ctxOf(dataDir), fakeTts({ root, real: true }))
  const render = async (_t: unknown, _c: PluginContext, o: { dir: string; base: string }) => {
    const layer = join(o.dir, 'layer.mov')
    await writeFile(layer, 'offline')
    return { layer, composite: o.base }
  }
  const built = await buildClone({ project: 'snap', template, script, voice: voice.path, background: '#ffffff', width: 360, height: 640, buildId: 'b1' }, ctxOf(dataDir), { render })
  const record = await readBuildRecord(built.recordPath)
  assert.equal(record.outcome, 'complete')
  assert.ok(record.snapshots.audio && existsSync(record.snapshots.audio))
  assert.equal(record.artifacts.voice, record.snapshots.audio, '构建用的是快照里的声音')
  assert.deepEqual(await readFile(record.snapshots.audio!), await readFile(voice.audio))
  assert.equal(record.inputs.templateOrigin, 'inline')
  assert.equal(record.inputs.scriptOrigin, 'clone.script')
  assert.ok(record.warnings.some((w) => /模板是内联传入的/.test(w)))
  assert.ok(record.warnings.some((w) => /模板校验提示：事件 e1\.at 的槽位写在 slot/.test(w)))
  const snapshot = await readFile(record.snapshots.audio!)

  const again = await synthesizeVoice({ project: 'snap', template, script: { ...script, slots: [script.slots[0], { id: 'b', text: '这个省心杯清洗方便' }] } }, ctxOf(dataDir), fakeTts({ root, real: true }))
  assert.notEqual(again.audio, voice.audio)
  assert.deepEqual(await readFile(record.snapshots.audio!), snapshot, '旧构建的声音不变')
})

// ---------- 5. 素材回执 ----------

const MP4 = `data:video/mp4;base64,${Buffer.from('fake-mp4').toString('base64')}`

function fakeVideoCloud(o: { submit?: () => any; status?: () => any }) {
  const calls = { submit: 0, status: 0 }
  const cloud: PluginContext['cloud'] = async (path) => {
    if (path === '/v1/video/submit') { calls.submit++; return o.submit ? o.submit() : { taskId: `v-${calls.submit}`, model: 'agnes-video-2.5', seconds: 5 } }
    if (path === '/v1/video/status') { calls.status++; return o.status ? o.status() : { status: 'succeeded', videoUrl: MP4 } }
    throw new Error(`没 mock：${path}`)
  }
  return { calls, cloud }
}

async function assetsSetup(prefix: string) {
  const dataDir = await mkdtemp(join(tmpdir(), prefix))
  const main = join(dataDir, 'main.png')
  await writeFile(main, 'main-image')
  const input = { project: 'rc', main: { path: main }, broll: [{ id: 'b1', kind: 'video' as const, prompt: '手持使用' }] }
  const cacheDir = join(dataDir, 'clone', 'rc', 'assets', 'cache')
  const pending = async () => (await readdir(cacheDir)).filter((f) => f.endsWith('.pending.json'))
  return { dataDir, input, cacheDir, pending }
}

test('素材回执：提交成功后崩溃（轮询失败）→ 回执留在磁盘；重跑按回执续取，不再提交', async () => {
  const { dataDir, input, cacheDir, pending } = await assetsSetup('clone-guard-receipt-')
  let crash = true
  const v = fakeVideoCloud({ status: () => { if (crash) throw Object.assign(new Error('进程被杀'), { fatal: true }); return { status: 'succeeded', videoUrl: MP4 } } })
  await assert.rejects(generateAssets(input, ctxOf(dataDir, v.cloud)), /任务已提交，回执在 .*pending\.json，重跑会按回执续取/)
  assert.equal(v.calls.submit, 1)
  const [file] = await pending()
  const receipt = JSON.parse(await readFile(join(cacheDir, file), 'utf8'))
  assert.equal(receipt.state, 'submitted')
  assert.equal(receipt.taskId, 'v-1')

  crash = false
  const r = await generateAssets(input, ctxOf(dataDir, v.cloud))
  assert.equal(v.calls.submit, 1, '有回执就不重新提交（不重复扣费）')
  assert.equal(r.generated, 1)
  assert.ok(existsSync(r.graph.nodes[1].path))
  assert.match(r.graph.nodes[1].path, /v-1/)
  assert.deepEqual(await pending(), [], '结果进缓存后回执结清')
  const again = await generateAssets(input, ctxOf(dataDir, v.cloud))
  assert.equal(again.reused, 2)
  assert.equal(v.calls.submit, 1)
})

test('素材回执：提交途中失败、没拿到任务 id → 标为不确定，提示可能已扣费、请核对；重跑不自动重提', async () => {
  const { dataDir, input, cacheDir, pending } = await assetsSetup('clone-guard-noreceipt-')
  const v = fakeVideoCloud({ submit: () => { throw new Error('fetch failed: socket hang up') } })
  const charged = (e: Error) => /可能已经扣费，请到素材库 \/ 服务商后台核对/.test(e.message) && /不会自动重新提交/.test(e.message) && /broll\/b1/.test(e.message)
  await assert.rejects(generateAssets(input, ctxOf(dataDir, v.cloud)), charged)
  const [file] = await pending()
  assert.equal(JSON.parse(await readFile(join(cacheDir, file), 'utf8')).state, 'unconfirmed')
  await assert.rejects(generateAssets(input, ctxOf(dataDir, v.cloud)), charged)
  assert.equal(v.calls.submit, 1, '没有回执绝不自动重提')
})

test('素材回执：提交前就崩溃（回执停在 submitting）→ 不提交、直接提示核对；服务端明确拒绝（4xx）则清掉回执、可以再试', async () => {
  const { dataDir, input, cacheDir, pending } = await assetsSetup('clone-guard-crash-')
  // 第一次：服务端 402 明确拒绝 → 没受理、不扣费，回执清掉
  let reject = true
  const v = fakeVideoCloud({ submit: () => { if (reject) throw new Error('云端错误 402: 积分不足'); return { taskId: 'v-ok' } } })
  await assert.rejects(generateAssets(input, ctxOf(dataDir, v.cloud)), /402/)
  assert.deepEqual(await pending(), [])
  reject = false
  const first = await generateAssets(input, ctxOf(dataDir, v.cloud))
  assert.equal(v.calls.submit, 2, '明确拒绝后允许再次提交')
  // 模拟进程在提交过程中被杀：缓存没写成，只留下 submitting 回执
  const hash = first.graph.nodes[1].hash
  await rm(join(cacheDir, `${hash}.json`))
  await writeFile(join(cacheDir, `${hash}.pending.json`), JSON.stringify({ schemaVersion: 1, kind: 'grsai.receipt', media: 'video', state: 'submitting', channel: 'cloud', startedAt: '2026-10-27T00:00:00Z' }), 'utf8')
  await assert.rejects(generateAssets(input, ctxOf(dataDir, v.cloud)), /上次提交没有拿到任务回执.*可能已经扣费/)
  assert.equal(v.calls.submit, 2, '崩溃在提交途中：不自动重提')
})
