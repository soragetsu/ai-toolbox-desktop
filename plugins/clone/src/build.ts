import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { appendFile, copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { resolveFont } from '@toolbox/plugin-analyze'
import { buildMixCommand, ffprobeFrom, probeMedia, resolveClip, runFfmpeg, type ClipInput, type FitMode } from '@toolbox/plugin-editor'
import { quoteCalls, type PluginContext } from '@toolbox/plugin-sdk'
import type { AssetGraph } from './assets'
import { loadScriptInput, loadTemplateInput, PreflightError, templateFromScriptEvents, type EventsOrigin, type ScriptOrigin, type TemplateOrigin } from './guard'
import { resolveTemplate, type ResolvedTimeline, type TargetScript } from './resolve'
import type { VoiceDocument } from './voice'
import type { LoadedCustom } from '@toolbox/plugin-render-kit'

/** 动画层选项（原样传给 render-kit 的 planLayer；宽高由 clone.build 的 width / height 决定）。clone 不能静态依赖 render-kit，所以这里放一份宽松类型 */
export interface BuildLayerOptions {
  /** 字幕：false 关闭；对象 = 覆盖字幕参数 */
  captions?: boolean | Record<string, unknown>
  /** 按模板事件 id 覆盖 / 提供组件参数（整场组件 steps / breakdown / balance / points / chat / stat / quote / compare 的文字从这里取） */
  params?: Record<string, Record<string, unknown>>
  /** 按组件 id 覆盖默认参数 */
  defaults?: Record<string, Record<string, unknown>>
  /** 全片看完进度条 */
  progressBar?: boolean
  /** 额外组件实例（帧号为整数帧） */
  extra?: { id?: string; component: string; startFrame: number; endFrame: number; params?: Record<string, unknown> }[]
  /** 自定义层（本任务工作区里的目录，render-kit 契约）：[{ dir, at: 事件 id | startFrame, endFrame?, z?, params? }] */
  custom?: { id?: string; dir: string; at?: string; startFrame?: number; endFrame?: number; z?: number; params?: Record<string, unknown> }[]
}

/** 模板事件里属于自定义层的 component（与 render-kit 的 CUSTOM_COMPONENTS 一致） */
const CUSTOM_COMPONENTS = ['custom', 'motion', 'overlay-ui']

export interface BuildInput {
  project: string
  /** template.json 路径（推荐）或对象；不给时用 taskId 目录里的 template.json */
  template?: unknown
  /** clone.template 用的 taskId（找模板与参考片原文） */
  taskId?: string
  /** 直接排动效：template 优先并追加 events；其次用 taskId 模板；两者都没有时从 script 推导槽位骨架 */
  events?: unknown[]
  /** clone.script 的 script.json 路径（推荐）或对象 */
  script: unknown
  /** 老板明确给了自己的口播原文：不要求来自 clone.script */
  userScript?: boolean
  voice: unknown
  assets?: unknown
  /** 直接给主视觉素材；仍按目标时间线裁切、配音并叠加动画层 */
  base?: string
  clips?: (string | ClipInput)[]
  /** 纯色底（如 #ffffff / white / 0xFFFFFF）：没有 assets / base / clips 时用它当主视觉。白底复刻就靠这个 */
  background?: string
  /** 同 background 的对象写法 { color } */
  bg?: string | { color?: string }
  bgm?: string
  buildId?: string
  width?: number
  height?: number
  fit?: FitMode
  codec?: 'qtrle' | 'vp9'
  concurrency?: number
  keepFrames?: boolean
  render?: boolean
  /** 动画层选项（captions / params / defaults / progressBar / extra），原样传给 render-kit 的 planLayer */
  layer?: BuildLayerOptions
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
  inputs: { template: string; script: string; voice: string; assets?: string; base?: string; clips?: (string | ClipInput)[]; background?: string; templateOrigin?: TemplateOrigin; eventsOrigin: EventsOrigin; scriptOrigin?: ScriptOrigin }
  /** audio = 配音音频的副本（之后重跑 clone.voice 也不会改到这次构建用的声音） */
  snapshots: { template: string; script: string; voice: string; assets?: string; audio?: string; custom?: Record<string, { dir: string; path: string; hash: string }> }
  assets: { id: string; hash: string; path: string; cached: boolean }[]
  /** 主轨来源（纯色底也记成一种来源，父构建复用 / 增量重渲按 hash 判定） */
  base?: BaseRecord
  params: { width: number; height: number; fps: number; fit: FitMode; codec: 'qtrle' | 'vp9'; concurrency?: number; keepFrames: boolean; bgm?: string; background?: string; layer?: BuildLayerOptions }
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

export interface BuildRenderOptions {
  dir: string
  base: string
  width: number
  height: number
  codec: 'qtrle' | 'vp9'
  concurrency?: number
  keepFrames: boolean
  layer?: BuildLayerOptions
  /** 自定义层（已从工作区加载并快照到 input/custom/，按计划实例 id） */
  customs?: Map<string, LoadedCustom>
}

export interface BuildDeps {
  render?(timeline: ResolvedTimeline, ctx: PluginContext, o: BuildRenderOptions): Promise<BuildRenderResult>
}

/** 主轨来源：素材依赖图 / 直接给的片段 / 单个 base / 纯色底（background） */
export type BaseSource = 'assets' | 'clips' | 'base' | 'background'

export interface BaseRecord {
  source: BaseSource
  /** 纯色底的颜色（0xRRGGBB 或颜色名） */
  color?: string
  /** 主轨来源的指纹：同一份来源（含纯色底的颜色 / 画布 / 帧率 / 时长）重跑得到同一个哈希 */
  hash: string
  entries?: { path: string; hash?: string; fingerprint?: string; duration?: number }[]
}

const COLOR_RE = /^(?:#([0-9a-f]{3}|[0-9a-f]{6})|0x([0-9a-f]{6})|([a-z]{3,20})|rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\))$/i

/**
 * 纯色底参数归一成 FFmpeg 认的颜色：`#ffffff` / `#fff` / `0xFFFFFF` / `white` / `rgb(255,255,255)`。
 * 只接受这几种写法，避免把任意字符串拼进 FFmpeg 滤镜。
 */
export function normalizeBackground(v: unknown): string | undefined {
  if (v == null) return undefined
  const raw = typeof v === 'object' ? (v as { color?: unknown }).color : v
  if (raw == null) return undefined
  if (typeof raw !== 'string') throw new Error('background 颜色必须是字符串，例如 #ffffff')
  const text = raw.trim()
  if (!text) return undefined
  const m = COLOR_RE.exec(text)
  if (!m) throw new Error(`background 颜色无效：${text}（用 #ffffff / 0xFFFFFF 这样的十六进制，或 white、black 等颜色名）`)
  const hex = m[1] ?? m[2]
  if (hex) return `0x${(hex.length === 3 ? hex.replace(/./g, (c) => c + c) : hex).toUpperCase()}`
  if (m[3]) return m[3].toLowerCase()
  return `0x${[m[4], m[5], m[6]].map((n) => Math.min(255, Number(n)).toString(16).padStart(2, '0')).join('').toUpperCase()}`
}

const n3 = (x: number) => Number(x.toFixed(3))
const even = (x: number) => Math.max(2, Math.round(x / 2) * 2)

export interface ColorBaseSpec {
  color: string
  width: number
  height: number
  fps: number
  duration: number
  voiceover?: string
  bgm?: string
  out: string
}

/**
 * 纯色底主轨：FFmpeg color 源按画布 / 帧率 / 目标时长生成画面，混入配音与 BGM。
 * 没有素材时 clone.build 走这条路，之后的动画层 overlay 与常规主轨完全一致。
 */
export function buildColorBaseCommand(s: ColorBaseSpec): string[] {
  const W = even(s.width)
  const H = even(s.height)
  const d = n3(s.duration)
  const afmt = 'aformat=sample_rates=48000:channel_layouts=stereo'
  const args = ['-y', '-hide_banner', '-f', 'lavfi', '-i', `color=c=${s.color}:s=${W}x${H}:r=${s.fps}:d=${d}`]
  const bgmIdx = 1
  if (s.bgm) args.push('-stream_loop', '-1', '-i', s.bgm)
  const voIdx = bgmIdx + (s.bgm ? 1 : 0)
  if (s.voiceover) args.push('-i', s.voiceover)
  const f = [`[0:v]setsar=1,format=yuv420p[v]`]
  if (s.voiceover) f.push(`[${voIdx}:a]${afmt},apad,atrim=0:${d},asetpts=PTS-STARTPTS[vo]`)
  else f.push(`anullsrc=r=48000:cl=stereo,atrim=0:${d},${afmt},asetpts=PTS-STARTPTS[a0]`)
  let audio = s.voiceover ? '[vo]' : '[a0]'
  if (s.bgm) {
    const vol = s.voiceover ? 0.2 : 0.6
    const fade = Math.min(1.5, s.duration / 3)
    f.push(`[${bgmIdx}:a]${afmt},volume=${vol},atrim=0:${d},afade=t=out:st=${n3(s.duration - fade)}:d=${n3(fade)},asetpts=PTS-STARTPTS[bg]`)
    if (s.voiceover) { f.push(`[vo][bg]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[a]`); audio = '[a]' }
    else audio = '[bg]'
  }
  args.push('-filter_complex', f.join(';'), '-map', '[v]', '-map', audio)
  args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-r', String(s.fps))
  args.push('-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-t', String(d), '-movflags', '+faststart', s.out)
  return args
}

async function fileFingerprint(path: string) {
  const st = await stat(path).catch(() => null)
  return st ? `${path}:${st.size}:${Math.round(st.mtimeMs)}` : `${path}:missing`
}

const hashOfBase = (v: unknown) => createHash('sha256').update(JSON.stringify(v)).digest('hex')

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

async function defaultRender(timeline: ResolvedTimeline, ctx: PluginContext, o: BuildRenderOptions): Promise<BuildRenderResult> {
  const kit = await import('@toolbox/plugin-render-kit')
  const host = kit.renderHost()
  if (!host) throw new Error('动画层渲染需要桌面端离屏窗口，请在桌面应用里运行 clone.build')
  const fontPath = resolveFont(ctx.settings)
  if (!fontPath) throw new Error('找不到内置字体得意黑（resources/fonts/SmileySans-Oblique.ttf）')
  const plan = kit.planLayer(timeline, { ...((o.layer ?? {}) as object), width: o.width, height: o.height })
  const customWarnings = plan.customs.length ? kit.attachCustoms(plan, o.customs ?? new Map()) : []
  const result = await kit.renderLayer(plan, {
    ...(o.customs ? { customs: o.customs } : {}),
    outDir: join(o.dir, 'render'), host, base: o.base, fontPath,
    ffmpeg: ctx.settings.ffmpegPath || 'ffmpeg', ffprobe: ctx.settings.ffprobePath || ffprobeFrom(ctx.settings.ffmpegPath || 'ffmpeg'),
    codec: o.codec, ...(o.concurrency ? { concurrency: o.concurrency } : {}), keepFrames: o.keepFrames,
    onProgress: (done, total, note) => ctx.progress(`clone-build-render-${safeId(o.dir.split(/[\\/]/).pop())}`, done / total, note),
  })
  return { layer: result.layer, composite: result.composite, sfxTrack: result.sfxTrack, warnings: [...plan.warnings, ...customWarnings, ...plan.skipped.map((x) => `${x.event}：${x.reason}`)] }
}

export async function buildClone(i: BuildInput, ctx: PluginContext, deps: BuildDeps = {}): Promise<BuildResult> {
  const project = safeId(i.project)
  if (!project) throw new PreflightError('project 只能用字母、数字、- 和 _（最多 64 字）')
  const background = normalizeBackground(i.background) ?? normalizeBackground(i.bg)
  if (i.layer !== undefined && (!i.layer || typeof i.layer !== 'object' || Array.isArray(i.layer))) throw new PreflightError('layer 要是对象（captions / params / defaults / progressBar / extra / custom）')
  if (i.layer?.custom !== undefined && !Array.isArray(i.layer.custom)) throw new PreflightError('layer.custom 要是数组：[{ dir: "motion/xxx", at: "e5" }]')
  const layerOpt = i.layer ? (JSON.parse(JSON.stringify(i.layer)) as BuildLayerOptions) : undefined
  // 输入关口放在建构建目录之前：模板 / 文案 / 直接事件不合格不占用 buildId
  const { loaded, scriptIn } = await (async () => {
    const noTemplate = (i.template === undefined || i.template === null || i.template === '') && !safeId(i.taskId)
    if (noTemplate) {
      if (i.events !== undefined && !Array.isArray(i.events)) throw new PreflightError('events 要是数组，每项是与模板事件同形的动效事件')
      if (!i.events?.length) throw new PreflightError('这个任务没有可用模板，也没有给 events：复刻片至少要有动效事件才能出片。两条路：① 用 clone.read（depth: "full"、force: true）重新读片后跑 clone.template；② 直接按结构卡把动效写成 events 传进来（每项需要 at 锚点，例如 {"cue":"s1","word":null,"edge":"start","offsetMs":0}）')
      const scriptIn = await loadScriptInput(i, undefined, ctx)
      return { loaded: templateFromScriptEvents(scriptIn.script, i.events), scriptIn }
    }
    const loaded = await loadTemplateInput(i, ctx)
    return { loaded, scriptIn: await loadScriptInput(i, loaded.template, ctx) }
  })()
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
  if (!existsSync(voiceDoc.audio)) throw new Error(`配音音频不存在：${voiceDoc.audio}；请重跑 clone.voice（已合成的槽位会走缓存，不重复扣费）`)
  const timelineVoice = Object.fromEntries(Object.entries(voiceDoc.slots).map(([key, value]) => [key, { durationMs: value.durationMs, words: value.words }]))
  const graph = i.assets ? await inputJson(i.assets, '素材依赖图') as AssetGraph : undefined
  const record: BuildRecord = {
    schemaVersion: 1, kind: 'clone.build', id, project, outcome: 'running', createdAt: now(), updatedAt: now(),
    inputs: {
      template: loaded.path ?? '(inline)', script: scriptIn.path ?? '(inline)', voice: voicePath,
      templateOrigin: loaded.origin, eventsOrigin: loaded.eventsOrigin, scriptOrigin: scriptIn.origin,
      ...(i.assets ? { assets: inputPath(i.assets) } : {}), ...(i.base ? { base: i.base } : {}), ...(i.clips ? { clips: i.clips } : {}),
      ...(background ? { background } : {}), ...(layerOpt ? { layer: layerOpt } : {}),
    },
    snapshots: {
      template: join(inputDir, 'template.json'), script: join(inputDir, 'script.json'), voice: join(inputDir, 'voice.json'),
      ...(i.assets ? { assets: join(inputDir, 'assets.json') } : {}), audio: join(inputDir, `voice${extname(voiceDoc.audio) || '.mp3'}`),
    },
    assets: (graph?.nodes ?? []).map((n) => ({ id: n.id, hash: n.hash, path: n.path, cached: n.cached })),
    params: {
      width: i.width ?? 1080, height: i.height ?? 1920, fps: 30, fit: i.fit ?? 'blur', codec: i.codec ?? 'qtrle',
      ...(i.concurrency ? { concurrency: i.concurrency } : {}), keepFrames: i.keepFrames ?? false, ...(i.bgm ? { bgm: i.bgm } : {}),
      ...(background ? { background } : {}),
    },
    artifacts: { voice: voiceDoc.audio, log: logPath }, steps, warnings: [...loaded.warnings, ...scriptIn.warnings],
    ...(loaded.template.events.length ? {} : { effects: 'subtitles-only' as const }),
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
  let customs: Map<string, LoadedCustom> | undefined
  let base = ''
  let composite = ''
  try {
    await step('inputs', async () => {
      const template = loaded.raw
      const script: TargetScript = scriptIn.script
      await copyFile(voiceDoc.audio, record.snapshots.audio!)
      // 构建用的声音以快照为准
      record.artifacts.voice = record.snapshots.audio!
      await Promise.all([
        writeFile(record.snapshots.template, JSON.stringify(template, null, 2), 'utf8'),
        writeFile(record.snapshots.script, JSON.stringify(script, null, 2), 'utf8'),
        writeFile(record.snapshots.voice, JSON.stringify(voiceDoc, null, 2), 'utf8'),
        ...(record.snapshots.assets ? [writeFile(record.snapshots.assets, JSON.stringify(graph, null, 2), 'utf8')] : []),
      ])
      const resolved = resolveTemplate(template, script, timelineVoice)
      const rawEvents = (template as { events?: unknown[] })?.events
      const motionById = new Map<string, Record<string, unknown>>()
      if (Array.isArray(rawEvents)) for (const event of rawEvents) {
        const raw = event as { id?: unknown; motion?: unknown }
        if (typeof raw?.id === 'string' && raw.motion && typeof raw.motion === 'object' && !Array.isArray(raw.motion)) motionById.set(raw.id, raw.motion as Record<string, unknown>)
      }
      for (const event of resolved.events) {
        const motion = motionById.get(event.id)
        if (motion) (event as unknown as Record<string, unknown>).motion = motion
      }
      timeline = resolved
      record.params.fps = resolved.fps
      record.warnings.push(...resolved.warnings)
    })
    await step('timeline', async () => {
      if (!(timeline.totalFrames > 0)) throw new Error('目标时间线为空，不能出片')
      // 自定义动效层总闸关闭：custom / motion / overlay-ui 事件和 layer.custom 跳过并告警（不算构建失败），其余照常出片
      const hasCustom = layerOpt?.custom?.length || timeline.events.some((e) => CUSTOM_COMPONENTS.includes(e.component))
      if (hasCustom && !(await import('@toolbox/plugin-render-kit')).customLayerEnabled()) {
        const skipped = timeline.events.filter((e) => CUSTOM_COMPONENTS.includes(e.component))
        timeline.events = timeline.events.filter((e) => !CUSTOM_COMPONENTS.includes(e.component))
        if (layerOpt?.custom?.length) delete layerOpt.custom
        record.warnings.push(`自定义动效层未开启（设置 → 自定义动效层），已跳过 ${skipped.length} 个自定义事件${layerOpt && i.layer?.custom?.length ? ` 和 layer.custom 的 ${i.layer.custom.length} 个自定义层` : ''}：${skipped.map((e) => e.id).join('、') || '无'}；其余内容照常出片。不要尝试绕过，需要时请用户在设置里开启`)
      }
      record.artifacts.timeline = join(dir, 'target-timeline.json')
      await writeFile(record.artifacts.timeline, JSON.stringify(timeline, null, 2), 'utf8')
      // 自定义层：在拼主轨之前就从本任务工作区加载 + 校验（路径围栏 / 上限 / lint），快照到 input/custom/<id>/，渲染只用快照
      const wantsCustom = layerOpt?.custom?.length || timeline.events.some((e) => CUSTOM_COMPONENTS.includes(e.component))
      if (i.render !== false && wantsCustom) {
        const kit = await import('@toolbox/plugin-render-kit')
        const plan = kit.planLayer(timeline, { ...((layerOpt ?? {}) as object), width: record.params.width, height: record.params.height })
        if (plan.customs.length) {
          customs = new Map()
          record.snapshots.custom = {}
          try {
            for (const c of plan.customs) {
              const loaded = kit.loadCustomLayer(c.dir, ctx.workspace)
              // id 校验 + 越界断言在 kit.writeCustomSnapshot 里（rm / 写入之前）
              const path = await kit.writeCustomSnapshot(loaded, join(inputDir, 'custom'), c.id)
              customs.set(c.id, loaded)
              record.snapshots.custom[c.id] = { dir: c.dir, path, hash: loaded.hash }
            }
            record.warnings.push(...kit.attachCustoms(plan, customs))
          } catch (e) {
            // 给智能体看的报错里不带本机绝对路径
            throw kit.scrubError(e, [[ctx.workspace, '<workspace>'], [ctx.dataDir, '<data>']])
          }
        }
      }
    })
    await step('base', async () => {
      const requested: (string | ClipInput)[] = i.clips?.length ? i.clips : i.base ? [i.base] : (() => {
        if (!graph) return []
        const derived = graph.nodes.filter((n) => n.role === 'aroll' || n.role === 'broll').map((n) => n.path)
        const main = graph.nodes.find((n) => n.role === 'main')?.path
        return [...derived, ...(main ? [main] : [])]
      })()
      const source: BaseSource = i.clips?.length ? 'clips' : i.base ? 'base' : requested.length ? 'assets' : 'background'
      const duration = timeline.totalFrames / timeline.fps
      base = join(dir, 'base.mp4')
      if (!requested.length) {
        if (!background) throw new Error('没有主视觉素材：请给 assets、base、clips 或 background（纯色底，如 #ffffff）')
        await runFfmpeg(buildColorBaseCommand({
          color: background, width: record.params.width, height: record.params.height, fps: timeline.fps,
          duration, voiceover: record.artifacts.voice, bgm: i.bgm, out: base,
        }), {
          ffmpegPath: ctx.settings.ffmpegPath || 'ffmpeg', duration,
          onProgress: (p) => ctx.progress(`clone-build-${id}`, p * 0.45, 'FFmpeg 生成纯色底主轨并混配音'),
        })
        record.base = { source, color: background, hash: hashOfBase({ source, color: background, width: record.params.width, height: record.params.height, fps: timeline.fps, frames: timeline.totalFrames }) }
        record.warnings.push(`主轨用纯色底 ${background}（没有给 assets / base / clips）`)
        record.artifacts.base = base
        return
      }
      const ffprobe = ctx.settings.ffprobePath || ffprobeFrom(ctx.settings.ffmpegPath || 'ffmpeg')
      const clips = []
      const entries: NonNullable<BaseRecord['entries']> = []
      for (const [index, slot] of timeline.slots.entries()) {
        const item = requested[index % requested.length]
        const path = typeof item === 'string' ? item : item.path
        const resolved = resolveClip(item, await probeMedia(path, ffprobe))
        resolved.duration = (slot.endFrame - slot.startFrame) / timeline.fps
        clips.push(resolved)
        const node = graph?.nodes.find((n) => n.path === path)
        entries.push({ path, ...(node ? { hash: node.hash } : { fingerprint: await fileFingerprint(path) }), duration: resolved.duration })
      }
      await runFfmpeg(buildMixCommand({
        clips, voiceover: record.artifacts.voice, voiceoverMode: 'replace', keepOriginalAudio: false,
        bgm: i.bgm, width: record.params.width, height: record.params.height, fps: timeline.fps, fit: record.params.fit, output: base,
      }), {
        ffmpegPath: ctx.settings.ffmpegPath || 'ffmpeg', duration,
        onProgress: (p) => ctx.progress(`clone-build-${id}`, p * 0.45, 'FFmpeg 拼接主轨与配音'),
      })
      // 同一份来源（素材哈希 / 文件指纹 + 画布 + 帧率 + 时长）重跑得到同一个 base 哈希
      record.base = {
        source,
        hash: hashOfBase({ source, width: record.params.width, height: record.params.height, fps: timeline.fps, frames: timeline.totalFrames, entries }),
        entries,
      }
      record.artifacts.base = base
    })
    const render = deps.render ?? defaultRender
    await step('layer', async () => {
      if (i.render === false) {
        steps.find((x) => x.id === 'layer')!.status = 'blocked'
        record.warnings.push('本次 render=false，只生成主轨，未渲染动画层')
        return
      }
      const r = await render(timeline, ctx, { dir, base, width: record.params.width, height: record.params.height, codec: record.params.codec, concurrency: i.concurrency, keepFrames: record.params.keepFrames, ...(layerOpt ? { layer: layerOpt } : {}), ...(customs ? { customs } : {}) })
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
