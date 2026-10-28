import type { VNode } from './html'

/** 画布：组件的像素参数都按 1080 宽写，乘 u = width / 1080 适配其他尺寸 */
export interface Stage {
  width: number
  height: number
  fps: number
  totalFrames: number
  u: number
}

export const makeStage = (width: number, height: number, fps: number, totalFrames: number): Stage => ({ width, height, fps, totalFrames, u: width / 1080 })

/** 帧号 → 毫秒（只用于给组件看，组件内部按帧算） */
export const frameMs = (frame: number, fps: number) => (frame * 1000) / fps

export interface FrameCtx {
  frame: number
  stage: Stage
  /** 实例窗口 [startFrame, endFrame) */
  startFrame: number
  endFrame: number
}

export type ComponentId = 'captions' | 'headline' | 'ranking' | 'sticker' | 'progress' | 'transition' | 'steps' | 'breakdown' | 'balance' | 'points' | 'chat' | 'stat' | 'quote' | 'compare'

/** 参数表（给导演 / 审阅页 / 工具说明看）：每项一句说明 + 默认值 */
export type ParamDoc = Record<string, { desc: string; enum?: readonly string[] }>

/**
 * 组件 = 参数表 + 纯函数 renderFrame(tMs)。
 * renderFrame 只能读参数与帧号：禁时钟、随机数与网络（静态扫描 + layer.ts 运行时拦截）。
 */
export interface Component<P> {
  id: ComponentId
  label: string
  doc: ParamDoc
  defaults: P
  /** 校验 / 归一化（中文报错进 errors，能修正的进 warnings） */
  normalize(input: unknown, stage: Stage, window: [number, number]): { params: P; errors: string[]; warnings: string[] }
  renderFrame(params: P, tMs: number, ctx: FrameCtx): VNode | null
}

export interface EventMotion {
  kind: 'stagger' | 'reveal' | 'emphasis' | 'transition' | 'count' | 'follow'
  staggerMs?: number
  from?: 'bottom' | 'top' | 'left' | 'right' | 'center' | 'scale'
  durationMs?: number
  easing?: string
  target?: 'block' | 'items' | 'words'
}

export interface Instance<P = any> {
  id: string
  component: ComponentId
  startFrame: number
  /** 不含 */
  endFrame: number
  /** 叠放次序：大的在上 */
  z: number
  params: P
  /** 来自哪个时间线事件（便于审阅页回查） */
  events?: string[]
  motion?: EventMotion
}

export type Box = [number, number, number, number]
