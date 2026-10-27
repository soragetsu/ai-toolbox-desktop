/**
 * L4 合成要用的 FFmpeg 命令（只拼参数的部分是纯函数，可离线单测）：
 * 透明层编码（qtrle / VP9 alpha）、透明层 overlay 到主轨、按排期合成音效轨、逐帧 md5。
 */
import { spawn } from 'node:child_process'
import type { SfxEvent } from './components/ranking'
import { RECIPES, isRecipe, type RecipeName } from './synth/recipes'

export type LayerCodec = 'qtrle' | 'vp9'
export const LAYER_EXT: Record<LayerCodec, string> = { qtrle: '.mov', vp9: '.webm' }

const fpsArg = (fps: number) => (Number.isInteger(fps) ? String(fps) : fps.toFixed(6).replace(/0+$/, ''))

/** PNG 序列 → 透明层视频 */
export function alphaEncodeArgs(o: { pattern: string; fps: number; codec: LayerCodec; out: string; threads?: number }): string[] {
  const head = ['-y', '-hide_banner', '-loglevel', 'error', '-framerate', fpsArg(o.fps), '-i', o.pattern]
  const t = o.threads ? ['-threads', String(o.threads)] : []
  if (o.codec === 'qtrle') return [...head, ...t, '-c:v', 'qtrle', '-pix_fmt', 'argb', '-an', o.out]
  return [...head, ...t, '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-b:v', '0', '-crf', '30', '-deadline', 'good', '-cpu-used', '4', '-row-mt', '1', '-auto-alt-ref', '0', '-an', o.out]
}

/** 读 VP9 alpha 必须强制用 libvpx 解码器（自带的 vp9 解码器会丢 alpha） */
export const layerInputArgs = (layer: string) => (layer.toLowerCase().endsWith('.webm') ? ['-c:v', 'libvpx-vp9', '-i', layer] : ['-i', layer])

/**
 * 主轨 + 透明层 → 成片。主轨先缩放裁切到画布、对齐帧率；透明层结束后主轨照常（eof_action=pass）；
 * 有音效轨时与主轨原声平等混音（normalize=0，不自动压低）。
 */
export function overlayArgs(o: {
  base: string
  layer: string
  out: string
  width: number
  height: number
  fps: number
  sfx?: string
  baseHasAudio: boolean
  crf?: number
  preset?: string
}): string[] {
  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-i', o.base, ...layerInputArgs(o.layer)]
  if (o.sfx) args.push('-i', o.sfx)
  const fc = [
    `[0:v]scale=${o.width}:${o.height}:force_original_aspect_ratio=increase,crop=${o.width}:${o.height},setsar=1,fps=${fpsArg(o.fps)}[base]`,
    `[1:v]format=rgba[layer]`,
    `[base][layer]overlay=0:0:eof_action=pass:format=auto,format=yuv420p[v]`,
  ]
  let audio: string[] = []
  if (o.sfx && o.baseHasAudio) {
    fc.push(`[0:a][2:a]amix=inputs=2:normalize=0:duration=first:dropout_transition=0[a]`)
    audio = ['-map', '[a]']
  } else if (o.sfx) audio = ['-map', '2:a']
  else if (o.baseHasAudio) audio = ['-map', '0:a']
  args.push('-filter_complex', fc.join(';'), '-map', '[v]', ...audio)
  args.push('-c:v', 'libx264', '-preset', o.preset ?? 'veryfast', '-crf', String(o.crf ?? 18), '-pix_fmt', 'yuv420p',
    '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709')
  if (audio.length) args.push('-c:a', 'aac', '-b:a', '192k')
  if (o.sfx && !o.baseHasAudio) args.push('-shortest')
  args.push('-movflags', '+faststart', o.out)
  return args
}

/** 内置音效（自己合成，不带音频文件）：出现「咚」、落位「啪」、模板音效点「嘭」 */
export type LegacySfxKind = 'appear' | 'move' | 'hit'
export const SFX_SOUNDS: Record<LegacySfxKind, { expr: string; seconds: number; gain: number }> = {
  appear: { expr: '0.9*sin(2*PI*(70+120*exp(-25*t))*t)*exp(-14*t)', seconds: 0.35, gain: 0.5 },
  move: { expr: '0.6*sin(2*PI*1900*t)*exp(-45*t)+0.4*sin(2*PI*3100*t)*exp(-60*t)', seconds: 0.15, gain: 0.45 },
  hit: { expr: '0.8*sin(2*PI*(110+300*exp(-40*t))*t)*exp(-9*t)', seconds: 0.5, gain: 0.5 },
}

/** 旧事件名 → 合成配方（榜单出现 / 落位、模板音效点） */
export const SFX_RECIPE_OF: Record<LegacySfxKind, RecipeName> = { appear: 'pop', move: 'click', hit: 'hit' }

/** 事件 → 配方名；没有对应配方返回 undefined */
export function recipeOf(kind: SfxEvent['kind']): RecipeName | undefined {
  const r = kind in SFX_RECIPE_OF ? SFX_RECIPE_OF[kind as LegacySfxKind] : kind
  return isRecipe(r) ? r : undefined
}

/** 合成配方缺失 / 生成失败时的回退：新事件名借用旧的 aevalsrc 表达式 */
const SFX_FALLBACK: Record<string, LegacySfxKind> = { pop: 'appear', click: 'move', tick: 'move', typing: 'move', ding: 'move', sparkle: 'move', whoosh: 'move', stamp: 'hit', riser: 'move' }
export const fallbackKind = (k: SfxEvent['kind']): LegacySfxKind => (k in SFX_SOUNDS ? (k as LegacySfxKind) : (SFX_FALLBACK[k] ?? 'hit'))

/** 事件在 wavs 映射里的键（与 synth/files 的写出一致） */
export const sfxEventKey = (e: SfxEvent) => `${e.kind}|${e.source}|${e.frame}`

export const SFX_RATE = 48000

/** 帧 → 48 kHz 采样点（整数运算：fps 为整数时精确） */
export const frameToSample = (frame: number, fps: number) => Math.round((frame * SFX_RATE) / fps)

/**
 * 音效轨：每类音效合成一次 → asplit 成每个事件一份 → 按事件帧 adelay（采样点）→ 平等混音 → 补齐 / 截断到全片长度。
 * 排期与画面同源（rankingSfxEvents），这里不再做任何对齐。
 */
export function sfxTrackArgs(o: {
  events: SfxEvent[]; fps: number; totalFrames: number; out: string
  gains?: Partial<Record<SfxEvent['kind'], number>>
  /** 事件键（sfxEventKey）→ synth 生成的 WAV 路径；没有的事件回退到 aevalsrc */
  wavs?: Record<string, string>
}): string[] | null {
  const events = o.events.filter((e) => e.frame >= 0 && e.frame < o.totalFrames)
  if (!events.length) return null
  const wavs = o.wavs ?? {}
  const withWav = events.filter((e) => wavs[sfxEventKey(e)])
  const rest = events.filter((e) => !wavs[sfxEventKey(e)]).map((e) => ({ ...e, kind: fallbackKind(e.kind) }))
  const kinds = (Object.keys(SFX_SOUNDS) as LegacySfxKind[]).filter((k) => rest.some((e) => e.kind === k))
  const args = ['-y', '-hide_banner', '-loglevel', 'error']
  for (const k of kinds) args.push('-f', 'lavfi', '-i', `aevalsrc=exprs=${SFX_SOUNDS[k].expr}:s=${SFX_RATE}:d=${SFX_SOUNDS[k].seconds}`)
  for (const e of withWav) args.push('-i', wavs[sfxEventKey(e)])
  const fc: string[] = []
  const labels: string[] = []
  kinds.forEach((k, ki) => {
    const list = rest.filter((e) => e.kind === k)
    const gain = o.gains?.[k] ?? SFX_SOUNDS[k].gain
    const outs = list.map((_, j) => `[${k}${j}]`)
    fc.push(`[${ki}:a]volume=${gain},asplit=${list.length}${outs.join('')}`)
    list.forEach((e, j) => {
      fc.push(`[${k}${j}]adelay=delays=${frameToSample(e.frame, o.fps)}S:all=1[${k}d${j}]`)
      labels.push(`[${k}d${j}]`)
    })
  })
  // synth 生成的 WAV：每个事件一份自己的波形（按事件 id 取种子），直接按帧 adelay
  withWav.forEach((e, j) => {
    const r = recipeOf(e.kind)
    const gain = o.gains?.[e.kind] ?? (r ? RECIPES[r].gain : 0.5)
    fc.push(`[${kinds.length + j}:a]volume=${gain},adelay=delays=${frameToSample(e.frame, o.fps)}S:all=1[w${j}]`)
    labels.push(`[w${j}]`)
  })
  const total = frameToSample(o.totalFrames, o.fps)
  fc.push(`${labels.join('')}amix=inputs=${labels.length}:normalize=0:dropout_transition=0,apad=whole_len=${total},atrim=end_sample=${total},aformat=sample_fmts=s16:channel_layouts=stereo[out]`)
  args.push('-filter_complex', fc.join(';'), '-map', '[out]', '-c:a', 'pcm_s16le', '-ar', String(SFX_RATE), o.out)
  return args
}

/** 逐帧解码后的 md5（判断两次渲染是否帧级一致） */
export const framemd5Args = (input: string, stream: 'v' | 'a' = 'v') => ['-hide_banner', '-loglevel', 'error', ...layerInputArgs(input), '-map', `0:${stream}`, '-f', 'framemd5', '-']

export function runFfmpeg(bin: string, args: string[], o: { timeoutMs?: number } = {}): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { windowsHide: true })
    let stdout = ''
    let stderr = ''
    p.stdout.on('data', (d) => { stdout += d })
    p.stderr.on('data', (d) => { stderr = (stderr + d).slice(-8000) })
    const timer = o.timeoutMs ? setTimeout(() => p.kill('SIGKILL'), o.timeoutMs) : undefined
    p.on('error', (e: any) => { if (timer) clearTimeout(timer); reject(e?.code === 'ENOENT' ? new Error(`找不到 FFmpeg（${bin}）`) : e) })
    p.on('close', (code) => {
      if (timer) clearTimeout(timer)
      if (code === 0) resolve({ stdout, stderr })
      else reject(new Error(`FFmpeg 失败（退出码 ${code}）：${stderr.trim().split('\n').slice(-4).join(' | ')}`))
    })
  })
}

/** 主轨有没有音轨 */
export async function hasAudio(ffprobe: string, file: string): Promise<boolean> {
  const r = await runFfmpeg(ffprobe, ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=index', '-of', 'csv=p=0', file])
  return r.stdout.trim().length > 0
}
