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
import { affectedTimelineRanges, compositeSegments, concatComposite, effectiveDerivedInput, loadDerivedParent, recordHashes, sliceTimeline } from './derived'

export interface BuildInput {
  project: string
  template?: unknown
  script?: unknown
  voice?: unknown
  /** 既有 build.json：显式派生新构建，旧构建保持原样 */
  from?: string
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
  artifacts: { timeline?: string; voice: string; base?: string; layer?: string; sfxTrack?: string; composite?: string; log: string; segments?: { startFrame: number; endFrame: number; path: string; reused: boolean }[] }
  steps: BuildStep[]
  warnings: string[]
  derivedFrom?: { record: string; id: string }
  reuse?: { steps: string[]; affectedRanges: [number, number][] }
  revisionOf?: { buildId: string; commentId: string }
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
  const parent = i.from ? await loadDerivedParent(i.from) : undefined
  if (parent) {
    const derived = await effectiveDerivedInput(i, parent)
    i = derived.input
    if (derived.scriptChanged) throw new Error('文案已变化：请先用 clone.voice 为新脚本生成配音，再把新 voice.json 显式传给派生构建')
  }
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
  const reusedSteps: string[] = []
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
    ...(parent && i.from ? { derivedFrom: { record: i.from, id: parent.id } } : {}),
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
  let hashes: ReturnType<typeof recordHashes> | undefined
  let parentHashes: ReturnType<typeof recordHashes> | undefined
  const parentTimeline = parent?.artifacts.timeline ? await inputJson(parent.artifacts.timeline, '父构建目标时间线') as ResolvedTimeline : undefined
  const canReuse = (stepId: BuildStep['id']) => parent?.steps.find((s) => s.id === stepId)?.status === 'done'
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
      hashes = recordHashes(record, template, script, voiceDoc, timeline)
      if (parent && parentTimeline) {
        const [oldTemplate, oldScript, oldVoice] = await Promise.all([
          inputJson(parent.snapshots.template, '父构建模板'), inputJson(parent.snapshots.script, '父构建脚本'), inputJson(parent.snapshots.voice, '父构建配音'),
        ])
        parentHashes = recordHashes(parent, oldTemplate, oldScript, oldVoice, parentTimeline)
      }
    })
    await step('timeline', async () => {
      if (!(timeline.totalFrames > 0)) throw new Error('目标时间线为空，不能出片')
      record.artifacts.timeline = join(dir, 'target-timeline.json')
      if (canReuse('timeline') && hashes?.timeline === parentHashes?.timeline && parent?.artifacts.timeline && existsSync(parent.artifacts.timeline)) {
        await copyFile(parent.artifacts.timeline, record.artifacts.timeline)
        reusedSteps.push('timeline')
      } else await writeFile(record.artifacts.timeline, JSON.stringify(timeline, null, 2), 'utf8')
    })
    await step('base', async () => {
      base = join(dir, 'base.mp4')
      if (canReuse('base') && hashes?.base === parentHashes?.base && parent?.artifacts.base && existsSync(parent.artifacts.base)) {
        await copyFile(parent.artifacts.base, base)
        record.artifacts.base = base
        reusedSteps.push('base')
        return
      }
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
    let reuseComposite = false
    let incremental = false
    let affectedRanges: [number, number][] = []
    const rendered = new Map<string, string>()
    await step('layer', async () => {
      if (i.render === false) {
        steps.find((x) => x.id === 'layer')!.status = 'blocked'
        record.warnings.push('本次 render=false，只生成主轨，未渲染动画层')
        return
      }
      const parentComposite = parent?.artifacts.composite
      if (canReuse('layer') && canReuse('composite') && hashes?.layer === parentHashes?.layer && hashes?.base === parentHashes?.base && parentComposite && existsSync(parentComposite)) {
        if (parent.artifacts.layer && existsSync(parent.artifacts.layer)) {
          record.artifacts.layer = join(dir, parent.artifacts.layer.endsWith('.webm') ? 'layer.webm' : 'layer.mov')
          await copyFile(parent.artifacts.layer, record.artifacts.layer)
        }
        reuseComposite = true
        reusedSteps.push('layer')
        return
      }
      const diff = parentTimeline && parentComposite && existsSync(parentComposite) && reusedSteps.includes('base') ? affectedTimelineRanges(parentTimeline, timeline) : { compatible: false, ranges: [] }
      incremental = diff.compatible
      affectedRanges = diff.ranges
      if (incremental && !affectedRanges.length && parentComposite) {
        reuseComposite = true
        reusedSteps.push('layer')
        return
      }
      if (incremental && parentComposite) {
        const segmentDir = join(dir, 'segments')
        await mkdir(segmentDir, { recursive: true })
        for (const range of affectedRanges) {
          const [start, end] = range
          const key = `${start}:${end}`
          const localBase = join(segmentDir, `base-${start}-${end}.mp4`)
          await runFfmpeg(['-y', '-hide_banner', '-loglevel', 'error', '-ss', String(start / timeline.fps), '-t', String((end - start) / timeline.fps), '-i', base, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-c:a', 'aac', localBase], { ffmpegPath: ctx.settings.ffmpegPath || 'ffmpeg' })
          const renderDir = join(segmentDir, key.replace(':', '-'))
          await mkdir(renderDir, { recursive: true })
          const r = await render(sliceTimeline(timeline, range), ctx, { dir: renderDir, base: localBase, width: record.params.width, height: record.params.height, codec: record.params.codec, concurrency: i.concurrency, keepFrames: record.params.keepFrames })
          if (!r.composite) throw new Error(`时间段 ${key} 渲染没有返回 composite`)
          rendered.set(key, r.composite)
          record.artifacts.layer ??= r.layer
          if (r.sfxTrack) record.artifacts.sfxTrack = r.sfxTrack
          if (r.warnings) record.warnings.push(...r.warnings)
        }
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
      const final = join(dir, 'composite.mp4')
      if (reuseComposite && parent?.artifacts.composite) {
        await copyFile(parent.artifacts.composite, final)
        reusedSteps.push('composite')
      } else if (incremental && parent?.artifacts.composite) {
        const segments = compositeSegments(timeline.totalFrames, affectedRanges, parent.artifacts.composite, rendered)
        await concatComposite(segments, timeline.fps, final, ctx.settings.ffmpegPath || 'ffmpeg')
        record.artifacts.segments = [
          ...affectedRanges.map(([startFrame, endFrame]) => ({ startFrame, endFrame, path: rendered.get(`${startFrame}:${endFrame}`)!, reused: false })),
          ...segments.filter((s) => s.path === parent.artifacts.composite).map((s) => ({ startFrame: s.range[0], endFrame: s.range[1], path: s.path, reused: true })),
        ].sort((a, b) => a.startFrame - b.startFrame)
      } else {
        if (!composite) throw new Error('动画层渲染没有返回 composite')
        if (composite !== final) await copyFile(composite, final)
      }
      composite = final
      record.artifacts.composite = final
    })
    record.outcome = 'complete'
    if (parent) record.reuse = { steps: [...new Set(reusedSteps)], affectedRanges }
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
