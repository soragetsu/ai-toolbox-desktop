import type { Component, ComponentId } from '../types'
import { balance } from './balance'
import { breakdown } from './breakdown'
import { captions } from './captions'
import { chat } from './chat'
import { headline } from './headline'
import { points } from './points'
import { progressBar } from './progress'
import { ranking } from './ranking'
import { steps } from './steps'
import { sticker } from './sticker'
import { transition } from './transition'

export * from './balance'
export * from './breakdown'
export * from './captions'
export * from './chat'
export * from './headline'
export * from './points'
export * from './progress'
export * from './ranking'
export * from './steps'
export * from './sticker'
export * from './transition'

/** 第一批 6 个组件（CLONE-PLAN §4.5）+ 5 个整场图解（steps 流程步骤 / breakdown 拆解收拢 / balance 天平对比 / points 要点清单 / chat 对话演示，只由 extra 手加，模板事件不会自动映射到它们） */
export const COMPONENTS: Record<ComponentId, Component<any>> = { captions, headline, ranking, sticker, progress: progressBar, transition, steps, breakdown, balance, points, chat }
export const COMPONENT_IDS = Object.keys(COMPONENTS) as ComponentId[]
