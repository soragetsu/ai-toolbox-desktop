/**
 * 产出浮层的锚点解析（纯函数，单测见同目录 output-anchor.test.ts）。
 *
 * 成因（docs/TASK-OUTPUT-ANCHOR.md §1）：浮层原来一律挂「成果墙第 N 个画框」，而墙上只有 8 个画框
 * （studio/layout.ts 的 FRAMES），产出第 9 条以后解析不出坐标，Anchored 拿不到位置就静默不渲染。
 * 所以：从右侧列表点开不依赖画框；墙上画框按「当前任务第 n 条」取数；解析失败兜底到老板桌，并把
 * 该 warn 的信号交给调用方（不许静默）。
 */
import type { OutputRef } from '@toolbox/office'

/** 兜底锚点：老板桌在任何镜头里都能解析出坐标（studio/render.ts 的 anchor） */
export const ANCHOR_FALLBACK = 'bossDesk'

/** 成果墙上墙的产出：当前任务的；没有当前任务（重启后任务还没同步进来）时退回全局 */
export function wallOutputs(outputs: OutputRef[], taskId: string | null): OutputRef[] {
  return taskId ? outputs.filter((o) => o.taskId === taskId) : outputs
}

/** 墙上第 n 个画框（1 起）对应当前任务的第 n 条产出，不是全局产出数组的第 n 条 */
export function wallOutput(outputs: OutputRef[], taskId: string | null, n: number): OutputRef | null {
  if (!Number.isFinite(n)) return null
  const i = Math.trunc(n) - 1
  return i < 0 ? null : wallOutputs(outputs, taskId)[i] ?? null
}

export interface AnchorResult<P> {
  /** 最终用的坐标；null = 场景还没就绪（下一帧会再试） */
  pos: P | null
  /** 实际用的锚点名 */
  used: string | null
  /** true = 目标锚点解析不出来，走了兜底（调用方据此 console.warn 一次） */
  fellBack: boolean
}

/** 目标锚点解析不出来时退到老板桌；老板桌也解析不出来（场景未挂载）就交回 null */
export function resolveAnchor<P>(target: string, probe: (t: string) => P | null): AnchorResult<P> {
  const pos = probe(target)
  if (pos) return { pos, used: target, fellBack: false }
  if (target === ANCHOR_FALLBACK) return { pos: null, used: null, fellBack: false }
  const alt = probe(ANCHOR_FALLBACK)
  return alt ? { pos: alt, used: ANCHOR_FALLBACK, fellBack: true } : { pos: null, used: null, fellBack: true }
}
