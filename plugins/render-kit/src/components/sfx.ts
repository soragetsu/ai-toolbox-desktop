/**
 * 各整场图解组件的音效排期：与画面同源——直接重算组件自己的排期函数（xxxSchedule），
 * 不另存一份时间表。未列出的组件（headline / sticker 等）不出声，保持既有行为。
 * 事件落点（帧）都取画面上「出现 / 落地 / 完成」的那一帧；音色由 synth 配方决定。
 */
import { balanceSchedule } from './balance'
import { chatRoles, chatSchedule } from './chat'
import { deckSchedule } from './deck'
import { pointsSchedule } from './points'
import type { SfxEvent } from './ranking'
import { statSchedule } from './stat'
import { stepsSchedule } from './steps'
import { quoteLayout, quoteSchedule } from './quote'
import type { ComponentId, Stage } from '../types'

/** 落字压扁回弹从落下进度 0.35 起（见 points.stampMotion），约在落下后 6 帧触地 */
export const POINTS_LAND = 6
/** 打字音：每 2 个字一声，最多 14 声，避免过密 */
export const TYPING_EVERY_CHARS = 2
export const TYPING_MAX = 14

/** 窗口内的音效事件；参数 / 窗口不合法时返回空（组件 normalize 已经报过错） */
export function componentSfxEvents(component: ComponentId, params: any, window: [number, number], source: string, stage: Stage): SfxEvent[] {
  try {
    const ev = build(component, params, window, source, stage)
    return ev.sort((a, b) => a.frame - b.frame || a.source.localeCompare(b.source))
  } catch {
    return []
  }
}

function build(component: ComponentId, p: any, window: [number, number], source: string, stage: Stage): SfxEvent[] {
  const ev: SfxEvent[] = []
  const add = (frame: number, kind: SfxEvent['kind'], tag: string) => ev.push({ frame, kind, source: `${source}:${tag}` })
  if (component === 'steps') {
    const sch = stepsSchedule(p.steps.length, window, { stepFrames: p.stepFrames, popFrames: p.popFrames, doneFrames: p.doneFrames, hasDone: !!p.done })
    sch.nodes.forEach((r, i) => add(r[0], 'pop', `node${i}`))
    sch.checks.forEach((r, i) => add(r[0], 'click', `check${i}`))
    if (sch.done) add(sch.done[0], 'ding', 'done')
  } else if (component === 'balance') {
    const sch = balanceSchedule(window, p.tiltAt, p.verdictAt, !!String(p.verdict).trim())
    sch.drop.forEach((r, i) => add(r[1], 'hit', `drop${i}`))
    add(sch.tilt[0], 'whoosh', 'tilt')
    add(sch.tilt[1], 'stamp', 'settle')
    if (sch.panel) add(sch.panel[0], 'pop', 'verdict')
  } else if (component === 'points') {
    const sch = pointsSchedule(p.items.length, window)
    sch.stamps.forEach((f, i) => add(f + POINTS_LAND, 'stamp', `stamp${i}`))
  } else if (component === 'chat') {
    const lens = p.messages.map((m: string) => [...m].length)
    const roles = chatRoles(lens.length, p.first)
    const sch = chatSchedule(lens, roles, window)
    sch.slots.forEach((sl, i) => {
      add(sl.start, 'pop', `msg${i}`)
      if (roles[i] !== 'ai') return
      const step = Math.max(1, Math.round(sch.perChar * TYPING_EVERY_CHARS))
      for (let k = 0, f = sl.typeStart; f < sl.end && k < TYPING_MAX; k++, f += step) add(f, 'typing', `msg${i}.k${k}`)
    })
  } else if (component === 'stat') {
    const sch = statSchedule(p.items.length, window)
    sch.slots.forEach((sl, i) => {
      add(sl.start, 'pop', `card${i}`)
      add(sl.countEnd, 'stamp', `count${i}`)
    })
  } else if (component === 'quote') {
    const sch = quoteSchedule(quoteLayout(stage, p.text, p.author, p.fontSize).lines.length, !!p.author, window)
    sch.lines.forEach((r, i) => add(r[0], 'whoosh', `line${i}`))
    add(sch.mark[0], 'sparkle', 'mark')
  } else if (component === 'deck') {
    const sch = deckSchedule(p.items.length, window)
    sch.flips.forEach((r, i) => {
      add(r[0], 'whoosh', `flip${i}`)
      add(r[1], 'click', `land${i}`)
    })
  }
  return ev
}
