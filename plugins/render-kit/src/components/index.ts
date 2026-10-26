import type { Component, ComponentId } from '../types'
import { breakdown } from './breakdown'
import { captions } from './captions'
import { headline } from './headline'
import { progressBar } from './progress'
import { ranking } from './ranking'
import { steps } from './steps'
import { sticker } from './sticker'
import { transition } from './transition'

export * from './breakdown'
export * from './captions'
export * from './headline'
export * from './progress'
export * from './ranking'
export * from './steps'
export * from './sticker'
export * from './transition'

/** 第一批 6 个组件（CLONE-PLAN §4.5）+ 2 个整场图解（steps 流程步骤 / breakdown 拆解收拢，只由 extra 手加，模板事件不会自动映射到它们） */
export const COMPONENTS: Record<ComponentId, Component<any>> = { captions, headline, ranking, sticker, progress: progressBar, transition, steps, breakdown }
export const COMPONENT_IDS = Object.keys(COMPONENTS) as ComponentId[]
