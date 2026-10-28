/**
 * clone.buildViaHypit 工具入口：把 template.json（+ 可选 script / target-timeline.json）整理成 HypitProjectInput 再交给 run.ts。
 * 失败或未安装不抛错，返回里写明「用了哪条路」与回退建议（clone.build / render-kit）。
 */
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import type { PluginContext } from '@toolbox/plugin-sdk'
import { estimateMs, loadTemplate, TEMPLATE_FILE, type Template } from '../template'
import { normalizeScript, type ResolvedTimeline, type TargetScript } from '../resolve'
import { buildViaHypit } from './run'
import type { ClipEvent, HypitProjectInput, Slot } from './svml'

export interface HypitToolInput {
  taskId?: string
  dir?: string
  template?: unknown
  /** clone.voice 产出的 target-timeline.json（有就用真实帧，没有就按槽位估时） */
  timeline?: unknown
  script?: unknown
  width?: number
  height?: number
  /** 写 hypit 项目的工作区；默认任务工作区 / 任务目录 */
  workDir?: string
}

export type HypitToolResult =
  | { ok: true; route: 'hypit'; mp4: string; buildId: string; dir: string; warnings: string[] }
  | { ok: false; route: 'none'; error: string; fallback: string; log?: string; warnings?: string[] }

const safeId = (v: unknown) => (typeof v === 'string' && /^[\w-]{1,64}$/.test(v) ? v : '')

async function json(value: unknown): Promise<unknown> {
  if (typeof value !== 'string') return value
  const t = value.trim()
  if (t.startsWith('{') || t.startsWith('[')) return JSON.parse(t)
  return JSON.parse(await readFile(t, 'utf8'))
}

/** 模板（+ 可选脚本 / 目标时间线）→ HypitProjectInput；没有目标时间线时槽位按 sourceMs / estimateMs 首尾相接估帧 */
export function hypitInputFrom(template: Template, o: { timeline?: ResolvedTimeline; script?: TargetScript; width?: number; height?: number } = {}): HypitProjectInput {
  const canvas = { width: o.width && o.width > 0 ? o.width : 1080, height: o.height && o.height > 0 ? o.height : 1920 }
  const motionOf = new Map(template.events.map((e) => [e.id, (e as unknown as { motion?: ClipEvent['motion'] }).motion]))
  if (o.timeline) {
    const t = o.timeline
    return {
      canvas, fps: t.fps, durationFrames: t.totalFrames,
      slots: t.slots.map((s) => ({ id: s.id, startFrame: s.startFrame, endFrame: s.endFrame })),
      text: t.slots.map((s) => ({ slotId: s.id, text: s.text })),
      events: t.events.map((e) => ({ ...e, at: { cue: e.word?.slot }, ...(motionOf.get(e.id) ? { motion: motionOf.get(e.id) } : {}) }) as ClipEvent),
    }
  }
  const fps = template.fps
  const slots: Slot[] = []
  let at = 0
  for (const s of template.slots) {
    const ms = s.sourceMs && s.sourceMs > 0 ? s.sourceMs : s.estimateMs && s.estimateMs > 0 ? s.estimateMs : estimateMs(s.chars)
    const n = Math.max(1, Math.ceil((ms * fps) / 1000))
    slots.push({ id: s.id, startFrame: at, endFrame: at + n })
    at += n
  }
  const scripted = o.script ? new Map(normalizeScript(o.script).map((s) => [s.id, s.text.replace(/\{\/?[^{}]*\}/g, '')])) : new Map<string, string>()
  return {
    canvas, fps, durationFrames: at, slots,
    text: template.slots.map((s) => ({ slotId: s.id, text: scripted.get(s.id) ?? s.sourceText ?? '' })),
    events: template.events as unknown as ClipEvent[],
  }
}

export async function runBuildViaHypit(i: HypitToolInput, ctx: PluginContext): Promise<HypitToolResult> {
  const fallback = '改用 clone.build（render-kit）出片'
  try {
    const id = safeId(i?.taskId)
    const taskDir = id ? join(ctx.dataDir, 'assets', id) : typeof i?.dir === 'string' && i.dir.trim() ? resolve(i.dir.trim()) : ''
    const tplRaw = i?.template ?? (taskDir ? join(taskDir, TEMPLATE_FILE) : undefined)
    if (!tplRaw) return { ok: false, route: 'none', error: '请给 template（template.json 路径或对象）或 taskId', fallback }
    const template = loadTemplate(await json(tplRaw))
    const timeline = i?.timeline ? (await json(i.timeline)) as ResolvedTimeline : undefined
    const script = i?.script ? (await json(i.script)) as TargetScript : undefined
    const input = hypitInputFrom(template, { timeline, script, width: i?.width, height: i?.height })
    const workDir = typeof i?.workDir === 'string' && i.workDir.trim() ? resolve(i.workDir.trim()) : ctx.workspace || taskDir || join(ctx.dataDir, 'clone', 'hypit', template.format.id)
    const r = await buildViaHypit({ workDir, input, settings: ctx.settings, onLog: (l) => ctx.log('[hypit]', l.slice(0, 400)) })
    if (r.ok) return { ok: true, route: 'hypit', mp4: r.mp4, buildId: r.buildId, dir: r.dir, warnings: r.warnings }
    return { ok: false, route: 'none', error: r.error, fallback, log: join(workDir, 'hypit', 'build.log'), ...(r.warnings ? { warnings: r.warnings } : {}) }
  } catch (e: any) {
    return { ok: false, route: 'none', error: String(e?.message ?? e), fallback }
  }
}
