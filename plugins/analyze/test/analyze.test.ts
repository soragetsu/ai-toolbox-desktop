/**
 * analyze.video：纯函数单测 + 用 ffmpeg 现场生成三镜头样片跑通取证（需 ffmpeg / ffprobe，或 FFMPEG_PATH）。
 * 口播识别走 mock cloudFetch（/v1/asr/transcribe），全部离线。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PluginContext } from '@toolbox/plugin-sdk'
import { ffprobeFrom } from '@toolbox/plugin-editor'
import { makeSample } from './sample'
import plugin, { analyzeVideo, aspectOf, assembleStructure, buildShots, computeMetrics, frameAt, parseSceneOutput, pickFrameShots, shouldAsr, speechOfShot, summarize, type Structure } from '../src/index'

const FFMPEG = process.env.FFMPEG_PATH ?? 'ffmpeg'
const FFPROBE = ffprobeFrom(FFMPEG)
const hasFfmpeg = (() => { try { execFileSync(FFMPEG, ['-version']); return true } catch { return false } })()

test('parseSceneOutput：解析 metadata=print 输出', () => {
  const out = 'frame:0    pts:30720   pts_time:2\nlavfi.scene_score=0.400000\nframe:1    pts:53760   pts_time:3.5\r\nlavfi.scene_score=0.908927\n'
  assert.deepEqual(parseSceneOutput(out), [{ atMs: 2000, score: 0.4 }, { atMs: 3500, score: 0.909 }])
  assert.deepEqual(parseSceneOutput(''), [])
})

test('buildShots：去掉贴边 / 过近的候选点，保留分数高的，超上限按分数取', () => {
  const cuts = [{ atMs: 100, score: 0.9 }, { atMs: 2000, score: 0.4 }, { atMs: 2200, score: 0.8 }, { atMs: 3500, score: 0.5 }, { atMs: 5900, score: 0.9 }]
  const shots = buildShots(cuts, 6000)
  assert.deepEqual(shots.map((s) => [s.startMs, s.endMs, s.changeScore]), [[0, 2200, 0], [2200, 3500, 0.8], [3500, 6000, 0.5]])
  assert.deepEqual(shots.map((s) => s.id), ['s1', 's2', 's3'])
  assert.deepEqual(buildShots([], 3000).map((s) => [s.startMs, s.endMs]), [[0, 3000]])
  assert.deepEqual(buildShots(cuts, 6000, { maxShots: 2 }).map((s) => s.startMs), [0, 2200])
})

test('frameAt / pickFrameShots / aspectOf', () => {
  assert.equal(frameAt({ startMs: 1000, endMs: 2000 }), 1300)
  assert.equal(frameAt({ startMs: 0, endMs: 10_000 }), 600)
  assert.deepEqual(pickFrameShots([1, 2, 3], 10), [0, 1, 2])
  assert.deepEqual(pickFrameShots(Array(10).fill(0), 4), [0, 3, 6, 9])
  assert.equal(aspectOf(1080, 1920), '9:16')
  assert.equal(aspectOf(1920, 1080), '16:9')
  assert.equal(aspectOf(1000, 1000), '1:1')
  assert.equal(aspectOf(0, 0), 'unknown')
})

test('口播归到镜头 + 读片指标', () => {
  const shots = buildShots([{ atMs: 1200, score: 0.6 }, { atMs: 4000, score: 0.5 }], 8000)
  const segs = [{ startMs: 0, endMs: 1100, text: '扫地机还在绕圈？' }, { startMs: 1300, endMs: 3900, text: '这台三十秒扫完客厅。' }, { startMs: 4100, endMs: 7000, text: '今晚下单送滤网！' }]
  assert.equal(speechOfShot(shots[0], segs), '扫地机还在绕圈？')
  const m = computeMetrics(shots, segs, 8000)
  assert.equal(m.shotCount, 3)
  assert.equal(m.firstCutMs, 1200)
  assert.equal(m.cutsInHook, 1)
  assert.equal(m.hookSpeech, '扫地机还在绕圈？ 这台三十秒扫完客厅。')
  assert.equal(m.speechChars, 7 + 9 + 7)
  assert.equal(m.charsPerSecond, Math.round((23 / 6.6) * 10) / 10)
  assert.equal(m.speechCoverage, 0.83)
  const s = assembleStructure({ source: { path: 'x.mp4', durationMs: 8000, width: 1080, height: 1920, fps: 30, hasAudio: true, aspect: '9:16' }, shots, speech: { status: 'ok', segments: segs, words: [], wordLevel: false }, subtitles: [], evidence: { frames: [], grids: [] }, createdAt: 't' })
  assert.equal(s.transcript, '扫地机还在绕圈？这台三十秒扫完客厅。今晚下单送滤网！')
  assert.deepEqual(s.timeline.map((t) => t.speech), ['扫地机还在绕圈？', '这台三十秒扫完客厅。', '今晚下单送滤网！'])
  const sum = summarize(s, { limit: 2, maxChars: 5 })
  assert.equal(sum.timeline.length, 3)
  assert.match(sum.timeline[0], /^0:00\.0–0:01\.2 s1：扫地机/)
  assert.match(sum.timeline[2], /另有 1 个镜头/)
  assert.equal(sum.transcript, '扫地机还在…')
  const empty = computeMetrics(buildShots([], 2000), [], 2000)
  assert.equal(empty.firstCutMs, null)
  assert.equal(empty.charsPerSecond, null)
})

test('shouldAsr / 审批：不传 asr 只在自用语音 Key 时识别；asr: true 才审批', () => {
  assert.equal(shouldAsr({}, {}), false)
  assert.equal(shouldAsr({}, { 'editor.speech': { mode: 'own' } }), true)
  assert.equal(shouldAsr({ asr: true }, {}), true)
  assert.equal(shouldAsr({ asr: false }, { 'editor.speech': { mode: 'own' } }), false)
  const tool = plugin.tools[0]
  assert.equal(tool.name, 'analyze.video')
  const ra = tool.requiresApproval as (i: any) => boolean
  assert.equal(ra({ source: 'a.mp4' }), false)
  assert.equal(ra({ source: 'a.mp4', asr: true }), true)
  assert.deepEqual(tool.estimate!({ source: 'a.mp4' }, 'local'), { items: [{ tool: 'analyze.video', route: 'local', credits: 0, calls: 0, note: '本机 · 不扣积分' }], totalCredits: 0, ownCalls: 0, cloudCalls: 0 })
})

test('输入校验：网络地址 / 不存在的文件', async () => {
  const ctx = { dataDir: mkdtempSync(join(tmpdir(), 'analyze-')), settings: {}, log() {}, progress() {}, cloud: async () => ({}) } as PluginContext
  await assert.rejects(analyzeVideo({ source: 'https://www.douyin.com/video/1' }, ctx), /只拆本机视频/)
  await assert.rejects(analyzeVideo({ source: '/no/such/file.mp4' }, ctx), /找不到视频文件/)
  await assert.rejects(analyzeVideo({ source: '' }, ctx), /请提供/)
})

test('analyze.video 端到端（ffmpeg 样片 + mock 云端 ASR）', { skip: !hasFfmpeg && '没有 ffmpeg' }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'analyze-e2e-'))
  const sample = makeSample(root)
  const notes: string[] = []
  const asrCalls: any[] = []
  const ctx: PluginContext = {
    dataDir: join(root, 'data'),
    settings: { ffmpegPath: FFMPEG, ffprobePath: FFPROBE },
    log() {},
    progress: (_id, _v, note) => note && notes.push(note),
    cloud: async () => { throw new Error('应走 cloudFetch') },
    cloudFetch: async (path, init) => {
      asrCalls.push({ path, body: JSON.parse(String(init?.body)) })
      return new Response(JSON.stringify({ segments: [{ start: 0.2, end: 1.8, text: '扫地机还在绕圈？' }, { start: 2.1, end: 3.4, text: '这台三十秒扫完客厅。' }, { start: 3.6, end: 5.8, text: '今晚下单送滤网！' }], duration: 6 }), { status: 200 })
    },
  }
  const r = await analyzeVideo({ source: sample, taskId: 'task_1', asr: true }, ctx)
  assert.equal(r.dir, join(ctx.dataDir, 'assets', 'task_1'))
  assert.equal(r.path, join(r.dir, 'structure.json'))
  const s: Structure = JSON.parse(readFileSync(r.path, 'utf8'))
  assert.equal(s.schemaVersion, 2) // C1 起为 v2（v1 字段全部保留，下面的断言照旧）
  assert.equal(s.source.width, 360)
  assert.equal(s.source.height, 640)
  assert.equal(s.source.aspect, '9:16')
  assert.equal(s.source.fps, 30)
  assert.ok(Math.abs(s.source.durationMs - 6000) < 150, String(s.source.durationMs))
  assert.equal(s.shots.length, 3, JSON.stringify(s.shots))
  assert.ok(Math.abs(s.shots[1].startMs - 2000) < 100 && Math.abs(s.shots[2].startMs - 3500) < 100)
  for (const f of s.evidence.frames) assert.ok(existsSync(join(r.dir, f)), f)
  assert.equal(s.evidence.frames.length, 3)
  assert.equal(s.evidence.grids.length, 1)
  assert.ok(existsSync(join(r.dir, s.evidence.grids[0])))
  assert.equal(s.speech.status, 'ok')
  assert.equal(s.transcript, '扫地机还在绕圈？这台三十秒扫完客厅。今晚下单送滤网！')
  assert.equal(s.shots[0].speech, '扫地机还在绕圈？')
  assert.ok(s.subtitles.length >= 3)
  assert.ok(existsSync(join(r.dir, 'subtitles.srt')))
  assert.ok(existsSync(join(r.dir, 'meta.json')))
  assert.equal(asrCalls[0].path, '/v1/asr/transcribe')
  assert.equal(asrCalls[0].body.format, 'mp3')
  assert.equal(s.metrics.firstCutMs, s.shots[1].startMs)
  assert.equal(r.summary.timeline.length, 3)
  // 进度 note 写具体数字
  assert.ok(notes.some((n) => /^镜头切分 [\d.]+\/6\.0 秒$/.test(n)), notes.join(' | '))
  assert.ok(notes.includes('抽帧 1/3') && notes.includes('抽帧 3/3'))
  assert.ok(notes.some((n) => /识别口播完成：3 段/.test(n)))
  assert.ok(notes.some((n) => /^完成：3 个镜头 · 3 张关键帧 · 口播 \d+ 字$/.test(n)))
})

test('analyze.video：不传 asr 且云端语音 → 不识别、不调云端，口播标 skipped', { skip: !hasFfmpeg && '没有 ffmpeg' }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'analyze-skip-'))
  const sample = makeSample(root)
  const ctx: PluginContext = { dataDir: join(root, 'data'), settings: { ffmpegPath: FFMPEG, ffprobePath: FFPROBE }, log() {}, progress() {}, cloud: async () => { throw new Error('不应调用云端') } }
  const r = await analyzeVideo({ source: sample }, ctx)
  assert.match(r.taskId, /^analyze-\d{14}-[0-9a-f]{6}$/)
  const s: Structure = JSON.parse(readFileSync(r.path, 'utf8'))
  assert.equal(s.speech.status, 'skipped')
  assert.match(s.speech.note!, /asr: true/)
  assert.equal(s.transcript, '')
  assert.equal(s.shots.length, 3)
})
