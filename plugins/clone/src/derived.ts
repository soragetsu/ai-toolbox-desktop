import { createHash } from 'node:crypto'
import { copyFile, readFile } from 'node:fs/promises'
import { runFfmpeg } from '@toolbox/plugin-editor'
import type { ResolvedTimeline } from './resolve'
import type { BuildInput, BuildRecord } from './build'

const stable = (v: any): any => Array.isArray(v) ? v.map(stable) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, stable(v[k])])) : v
export const buildHash = (value: unknown) => createHash('sha256').update(JSON.stringify(stable(value))).digest('hex')

async function semantic(value: unknown) {
  if (typeof value !== 'string' || value.trim().startsWith('{') || value.trim().startsWith('[')) return value
  return JSON.parse(await readFile(value, 'utf8'))
}

export async function effectiveDerivedInput(i: BuildInput, parent: BuildRecord): Promise<{ input: BuildInput; scriptChanged: boolean }> {
  const scriptChanged = i.script !== undefined && buildHash(await semantic(i.script)) !== buildHash(await semantic(parent.snapshots.script))
  const input: BuildInput = {
    ...i,
    project: parent.project,
    template: i.template ?? parent.snapshots.template,
    script: i.script ?? parent.snapshots.script,
    voice: i.voice ?? parent.snapshots.voice,
    assets: i.assets ?? (parent.assets.length && parent.snapshots.assets ? parent.snapshots.assets : undefined),
    base: i.base ?? parent.inputs.base,
    clips: i.clips ?? parent.inputs.clips,
    bgm: i.bgm ?? parent.params.bgm,
    width: i.width ?? parent.params.width,
    height: i.height ?? parent.params.height,
    fit: i.fit ?? parent.params.fit,
    codec: i.codec ?? parent.params.codec,
    concurrency: i.concurrency ?? parent.params.concurrency,
    keepFrames: i.keepFrames ?? parent.params.keepFrames,
  }
  if (scriptChanged && i.voice === undefined) input.voice = undefined
  return { input, scriptChanged: scriptChanged && i.voice === undefined }
}

export function recordHashes(record: BuildRecord, template: unknown, script: unknown, voice: unknown, timeline: ResolvedTimeline) {
  return {
    template: buildHash(template),
    script: buildHash(script),
    voice: buildHash(voice),
    timeline: buildHash(timeline),
    base: buildHash({ voice, assets: record.assets, base: record.inputs.base, clips: record.inputs.clips, width: record.params.width, height: record.params.height, fps: record.params.fps, fit: record.params.fit, bgm: record.params.bgm }),
    layer: buildHash({ timeline, width: record.params.width, height: record.params.height, codec: record.params.codec }),
  }
}

export type FrameRange = [number, number]

/** 只有槽位边界完全不变时，旧成片才能按段复用；返回动画内容发生变化的槽位帧段 */
export function affectedTimelineRanges(before: ResolvedTimeline, after: ResolvedTimeline): { compatible: boolean; ranges: FrameRange[] } {
  if (before.fps !== after.fps || before.totalFrames !== after.totalFrames || before.slots.length !== after.slots.length) return { compatible: false, ranges: [] }
  const ranges: FrameRange[] = []
  for (const [index, slot] of after.slots.entries()) {
    const old = before.slots[index]
    if (!old || old.id !== slot.id || old.startFrame !== slot.startFrame || old.endFrame !== slot.endFrame) return { compatible: false, ranges: [] }
    const select = (t: ResolvedTimeline) => ({
      slot,
      units: t.units.filter((u) => u.slot === slot.id),
      marks: Object.values(t.marks).filter((m) => m.slot === slot.id),
      events: t.events.filter((e) => e.word?.slot === slot.id || (!e.word && e.startFrame >= slot.startFrame && e.startFrame < slot.endFrame)),
    })
    if (buildHash(select(before)) !== buildHash(select(after))) ranges.push([slot.startFrame, slot.endFrame])
  }
  return { compatible: true, ranges }
}

export function sliceTimeline(t: ResolvedTimeline, range: FrameRange): ResolvedTimeline {
  const [start, end] = range
  const local = (frame: number) => Math.max(0, Math.min(end - start, frame - start))
  const slots = t.slots.filter((s) => s.endFrame > start && s.startFrame < end).map((s) => ({ ...s, startFrame: local(Math.max(start, s.startFrame)), endFrame: local(Math.min(end, s.endFrame)) }))
  const units = t.units.filter((u) => u.endFrame > start && u.startFrame < end).map((u) => ({ ...u, startFrame: local(Math.max(start, u.startFrame)), endFrame: local(Math.min(end, u.endFrame)) }))
  const events = t.events.filter((e) => e.endFrame > start && e.startFrame < end).map((e) => ({
    ...e,
    startFrame: local(Math.max(start, e.startFrame)), endFrame: local(Math.min(end, e.endFrame)),
    startMs: Math.round(local(Math.max(start, e.startFrame)) * 1000 / t.fps), endMs: Math.round(local(Math.min(end, e.endFrame)) * 1000 / t.fps),
  }))
  const marks = Object.fromEntries(Object.entries(t.marks).filter(([, m]) => m.endFrame > start && m.startFrame < end).map(([name, m]) => [name, { ...m, startFrame: local(Math.max(start, m.startFrame)), endFrame: local(Math.min(end, m.endFrame)) }]))
  return { ...t, totalFrames: end - start, durationMs: Math.round((end - start) * 1000 / t.fps), slots, units, events, marks }
}

export type CompositeSegment = { path: string; range: FrameRange }

export function compositeSegments(total: number, affected: FrameRange[], oldComposite: string, rendered: Map<string, string>): CompositeSegment[] {
  const out: CompositeSegment[] = []
  let cursor = 0
  for (const [start, end] of affected) {
    if (start > cursor) out.push({ path: oldComposite, range: [cursor, start] })
    out.push({ path: rendered.get(`${start}:${end}`)!, range: [0, end - start] })
    cursor = end
  }
  if (cursor < total) out.push({ path: oldComposite, range: [cursor, total] })
  return out.filter((s) => s.range[1] > s.range[0])
}

export async function concatComposite(segments: CompositeSegment[], fps: number, out: string, ffmpeg: string): Promise<void> {
  if (!segments.length) throw new Error('没有可拼接的成片段')
  if (segments.length === 1 && segments[0].range[0] === 0) return copyFile(segments[0].path, out)
  const args = ['-y', '-hide_banner', '-loglevel', 'error']
  for (const s of segments) args.push('-ss', String(s.range[0] / fps), '-t', String((s.range[1] - s.range[0]) / fps), '-i', s.path)
  const filters = segments.flatMap((_, index) => [
    `[${index}:v]fps=${fps},setpts=PTS-STARTPTS[v${index}]`,
    `[${index}:a]aresample=48000,asetpts=PTS-STARTPTS[a${index}]`,
  ])
  filters.push(`${segments.map((_, index) => `[v${index}][a${index}]`).join('')}concat=n=${segments.length}:v=1:a=1[v][a]`)
  args.push('-filter_complex', filters.join(';'), '-map', '[v]', '-map', '[a]', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', out)
  await runFfmpeg(args, { ffmpegPath: ffmpeg })
}

export async function loadDerivedParent(from: string) {
  const parent = JSON.parse(await readFile(from, 'utf8')) as BuildRecord
  if (parent.kind !== 'clone.build' || !parent.id) throw new Error('from 不是有效的 clone.build 构建记录')
  if (!parent.artifacts.timeline || !parent.artifacts.base) throw new Error('父构建缺目标时间线或主轨，不能派生；请从完整输入新建构建')
  return parent
}
