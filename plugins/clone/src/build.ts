import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { appendFile, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { resolveFont } from '@toolbox/plugin-analyze'
import { buildMixCommand, ffprobeFrom, probeMedia, resolveClip, runFfmpeg, type ClipInput, type FitMode } from '@toolbox/plugin-editor'
import { quoteCalls, type PluginContext } from '@toolbox/plugin-sdk'
import type { AssetGraph } from './assets'
import { loadTemplate } from './template'
import { resolveTemplate, type ResolvedTimeline, type TargetScript } from './resolve'
import type { VoiceDocument } from './voice'

export interface BuildInput {
  project: string
  template: unknown
  script: unknown
  voice: unknown
  assets?: unknown
  /** 直接给主视觉素材；仍按目标时间线裁切、配音并叠加动画层 */
  base?: string
  clips?: (string | ClipInput)[]
  bgm?: string
  buildId?: string
  width?: number
  height?: number
  fit?: FitMode
  codec?: 'qtrle' | 'vp9'
  concurrency?: number
  keepFrames?: boolean
  render?: boolean
}

export interface BuildStep {
  id: 'inputs' | 'timeline' | 'base' | 'layer' | 'composite'
  status: 'queued' | 'running' | 'done' | 'failed' | 'blocked'
  startedAt?: string
  endedAt?: string
  error?: string
}

export interface BuildRecord {
  schemaVersion: 1
  kind: 'clone.build'
  id: string
  project: string
  outcome: 'running' | 'complete' | 'failed' | 'cancelled'
  createdAt: string
  updatedAt: string
  inputs: { template: string; script: string; voice: string; assets?: string; base?: string; clips?: (string | ClipInput)[] }
  snapshots: { template: string; script: string; voice: string; assets?: string }
  assets: { id: string; hash: string; path: string; cached: boolean }[]
  params: { width: number; height: number; fps: number; fit: FitMode; codec: 'qtrle' | 'vp9'; concurrency?: number; keepFrames: boolean; bgm?: string }
  artifacts: { timeline?: string; voice: string; base?: string; layer?: string; sfxTrack?: string; composite?: string; log: string }
  steps: BuildStep[]
  warnings: string[]
}

export interface BuildResult {
  id: string
  dir: string
  recordPath: string
  base: string
  timeline: string
  composite: string
  layer?: string
  warnings: string[]
  outputs: string[]
}

export interface BuildRenderResult {
  layer: string
  composite?: string
  sfxTrack?: string
  warnings?: string[]
}

export interface BuildDeps {
  render?(timeline: ResolvedTimeline, ctx: PluginContext, o: { dir: string; base: string; width: number; height: number; codec: 'qtrle' | 'vp9'; concurrency?: number; keepFrames: boolean }): Promise<BuildRenderResult>
}

const safeId = (v: unknown) => (typeof v === 'string' && /^[\w-]{1,64}$/.test(v) ? v : '')

async function inputJson(value: unknown, what: string) {
  if (typeof value !== 'string') return value
  const text = value.trim()
  if (text.startsWith('{') || text.startsWith('[')) return JSON.parse(text)
  try { return JSON.parse(await readFile(text, 'utf8')) } catch (e: any) {
    throw new Error(`读不了${what}（${text}）：${String(e?.message ?? e).slice(0, 160)}`)
  }
}

const inputPath = (value: unknown) => typeof value === 'string' && !value.trim().startsWith('{') && !value.trim().startsWith('[') ? value : '(inline)'

async function defaultRender(timeline: ResolvedTimeline, ctx: PluginContext, o: { dir: string; base: string; width: number; height: number; codec: 'qtrle' | 'vp9'; concurrency?: number; keepFrames: boolean }): Promise<BuildRenderResult> {
  const kit = await import('@toolbox/plugin-render-kit')
  const host = kit.renderHost()
  if (!host) throw new Error('动画层渲染需要桌面端离屏窗口，请在桌面应用里运行 clone.build')
  const fontPath = resolveFont(ctx.settings)
  if (!fontPath) throw new Error('找不到内置字体得意黑（resources/fonts/SmileySans-Oblique.ttf）')
  const plan = kit.planLayer(timeline, { width: o.width, height: o.height })
  const result = await kit.renderLayer(plan, {
    outDir: join(o.dir, 'render'), host, base: o.base, fontPath,
    ffmpeg: ctx.settings.ffmpegPath || 'ffmpeg', ffprobe: ctx.settings.ffprobePath || ffprobeFrom(ctx.settings.ffmpegPath || 'ffmpeg'),
    codec: o.codec, ...(o.concurrency ? { concurrency: o.concurrency } : {}), keepFrames: o.keepFrames,
    onProgress: (done, total, note) => ctx.progress(`clone-build-render-${safeId(o.dir.split(/[\\/]/).pop())}`, done / total, note),
  })
  return { layer: result.layer, composite: result.composite, sfxTrack: result.sfxTrack, warnings: [...plan.warnings, ...plan.skipped.map((x) => `${x.event}：${x.reason}`)] }
}

export async function buildClone(i: BuildInput, ctx: PluginContext, deps: BuildDeps = {}): Promise<BuildResult> {
  const project = safeId(i.project)
  if (!project) throw new Error('project 只能用字母、数字、- 和 _（最多 64 字）')
  const id = i.buildId ? safeId(i.buildId) : `${new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-')}-${randomUUID().slice(0, 8)}`
  if (!id) throw new Error('buildId 含非法字符')
  const dir = join(ctx.dataDir, 'clone', project, 'builds', id)
  if (existsSync(dir)) throw new Error(`构建 ${id} 已存在；请换 buildId 重跑，旧构建不会被覆盖`)
  const inputDir = join(dir, 'input')
  await mkdir(inputDir, { recursive: true })
  const logPath = join(dir, 'build.log')
  const recordPath = join(dir, 'build.json')
  const now = () => new Date().toISOString()
  const log = async (text: string) => appendFile(logPath, `${now()} ${text}\n`, 'utf8')
  const steps: BuildStep[] = ['inputs', 'timeline', 'base', 'layer', 'composite'].map((id) => ({ id: id as BuildStep['id'], status: 'queued' }))
  const voicePath = inputPath(i.voice)
  const voiceDoc = await inputJson(i.voice, '配音产物') as VoiceDocument
  if (!voiceDoc?.audio || !voiceDoc.slots) throw new Error('voice 必须是 clone.voice 的 voice.json 或其对象')
  const timelineVoice = Object.fromEntries(Object.entries(voiceDoc.slots).map(([key, value]) => [key, { durationMs: value.durationMs, words: value.words }]))
  const graph = i.assets ? await inputJson(i.assets, '素材依赖图') as AssetGraph : undefined
  const record: BuildRecord = {
    schemaVersion: 1, kind: 'clone.build', id, project, outcome: 'running', createdAt: now(), updatedAt: now(),
    inputs: {
      template: inputPath(i.template), script: inputPath(i.script), voice: voicePath,
      ...(i.assets ? { assets: inputPath(i.assets) } : {}), ...(i.base ? { base: i.base } : {}), ...(i.clips ? { clips: i.clips } : {}),
    },
    snapshots: { template: join(inputDir, 'template.json'), script: join(inputDir, 'script.json'), voice: join(inputDir, 'voice.json'), ...(i.assets ? { assets: join(inputDir, 'assets.json') } : {}) },
    assets: (graph?.nodes ?? []).map((n) => ({ id: n.id, hash: n.hash, path: n.path, cached: n.cached })),
    params: {
      width: i.width ?? 1080, height: i.height ?? 1920, fps: 30, fit: i.fit ?? 'blur', codec: i.codec ?? 'qtrle',
      ...(i.concurrency ? { concurrency: i.concurrency } : {}), keepFrames: i.keepFrames ?? false, ...(i.bgm ? { bgm: i.bgm } : {}),
    },
    artifacts: { voice: voiceDoc.audio, log: logPath }, steps, warnings: [],
  }
  const save = async () => { record.updatedAt = now(); await writeFile(recordPath, JSON.stringify(record, null, 2), 'utf8') }
  const step = async (name: BuildStep['id'], fn: () => Promise<void>) => {
    const s = steps.find((x) => x.id === name)!
    s.status = 'running'; s.startedAt = now(); await save(); await log(`${name} 开始`)
    try {
      await fn()
      const blocked = (s.status as BuildStep['status']) === 'blocked'
      if (!blocked) s.status = 'done'
      s.endedAt = now()
      await log(`${name} ${blocked ? '跳过' : '完成'}`)
    }
    catch (e: any) { s.status = 'failed'; s.error = String(e?.message ?? e); s.endedAt = now(); await log(`${name} 失败：${s.error}`); throw e }
    finally { await save() }
  }

  let timeline!: ResolvedTimeline
  let base = ''
  let composite = ''
  try {
    await step('inputs', async () => {
      const template = await inputJson(i.template, '复刻模板')
      const script = await inputJson(i.script, '改写文案') as TargetScript
      loadTemplate(template)
      await Promise.all([
        writeFile(record.snapshots.template, JSON.stringify(template, null, 2), 'utf8'),
        writeFile(record.snapshots.script, JSON.stringify(script, null, 2), 'utf8'),
        writeFile(record.snapshots.voice, JSON.stringify(voiceDoc, null, 2), 'utf8'),
        ...(record.snapshots.assets ? [writeFile(record.snapshots.assets, JSON.stringify(graph, null, 2), 'utf8')] : []),
      ])
      const resolved = resolveTemplate(template, script, timelineVoice)
      timeline = resolved
      record.params.fps = resolved.fps
      record.warnings.push(...resolved.warnings)
    })
    await step('timeline', async () => {
      if (!(timeline.totalFrames > 0)) throw new Error('目标时间线为空，不能出片')
      record.artifacts.timeline = join(dir, 'target-timeline.json')
      await writeFile(record.artifacts.timeline, JSON.stringify(timeline, null, 2), 'utf8')
    })
    await step('base', async () => {
      const requested: (string | ClipInput)[] = i.clips?.length ? i.clips : i.base ? [i.base] : (() => {
        if (!graph) return []
        const derived = graph.nodes.filter((n) => n.role === 'aroll' || n.role === 'broll').map((n) => n.path)
        const main = graph.nodes.find((n) => n.role === 'main')?.path
        return [...derived, ...(main ? [main] : [])]
      })()
      if (!requested.length) throw new Error('没有主视觉素材：请给 assets、base 或 clips')
      const ffprobe = ctx.settings.ffprobePath || ffprobeFrom(ctx.settings.ffmpegPath || 'ffmpeg')
      const clips = []
      for (const [index, slot] of timeline.slots.entries()) {
        const source = requested[index % requested.length]
        const path = typeof source === 'string' ? source : source.path
        const resolved = resolveClip(source, await probeMedia(path, ffprobe))
        resolved.duration = (slot.endFrame - slot.startFrame) / timeline.fps
        clips.push(resolved)
      }
      base = join(dir, 'base.mp4')
      const duration = timeline.totalFrames / timeline.fps
      await runFfmpeg(buildMixCommand({
        clips, voiceover: voiceDoc.audio, voiceoverMode: 'replace', keepOriginalAudio: false,
        bgm: i.bgm, width: record.params.width, height: record.params.height, fps: timeline.fps, fit: record.params.fit, output: base,
      }), {
        ffmpegPath: ctx.settings.ffmpegPath || 'ffmpeg', duration,
        onProgress: (p) => ctx.progress(`clone-build-${id}`, p * 0.45, 'FFmpeg 拼接主轨与配音'),
      })
      record.artifacts.base = base
    })
    const render = deps.render ?? defaultRender
    await step('layer', async () => {
      if (i.render === false) {
        steps.find((x) => x.id === 'layer')!.status = 'blocked'
        record.warnings.push('本次 render=false，只生成主轨，未渲染动画层')
        return
      }
      const r = await render(timeline, ctx, { dir, base, width: record.params.width, height: record.params.height, codec: record.params.codec, concurrency: i.concurrency, keepFrames: record.params.keepFrames })
      record.artifacts.layer = r.layer
      if (r.sfxTrack) record.artifacts.sfxTrack = r.sfxTrack
      if (r.composite) composite = r.composite
      if (r.warnings) record.warnings.push(...r.warnings)
    })
    await step('composite', async () => {
      if (i.render === false) {
        composite = base
        record.artifacts.composite = base
        steps.find((x) => x.id === 'composite')!.status = 'blocked'
        return
      }
      if (!composite) throw new Error('动画层渲染没有返回 composite')
      const final = join(dir, 'composite.mp4')
      if (composite !== final) await copyFile(composite, final)
      composite = final
      record.artifacts.composite = final
    })
    record.outcome = 'complete'
    record.warnings = [...new Set(record.warnings)]
    await save()
    await log('构建完成')
    ctx.progress(`clone-build-${id}`, 1, `成片完成：${composite}`)
    return { id, dir, recordPath, base, timeline: record.artifacts.timeline!, composite, ...(record.artifacts.layer ? { layer: record.artifacts.layer } : {}), warnings: record.warnings, outputs: [composite] }
  } catch (e) {
    record.outcome = 'failed'
    record.warnings = [...new Set(record.warnings)]
    await save()
    await log(`构建失败：${String((e as any)?.message ?? e)}`)
    throw e
  }
}

export async function readBuildRecord(path: string): Promise<BuildRecord> {
  const record = JSON.parse(await readFile(path, 'utf8')) as BuildRecord
  if (record.kind !== 'clone.build' || !record.id || !Array.isArray(record.steps)) throw new Error('不是有效的 clone.build 构建记录')
  return record
}

export const buildEstimate = () => quoteCalls('clone.build', 'local', 1, 'FFmpeg + 本机动画层渲染，不扣积分；文案、配音与素材生成已在各自步骤报价')
