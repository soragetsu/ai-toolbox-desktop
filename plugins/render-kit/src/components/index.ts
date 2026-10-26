import type { Component, ComponentId } from '../types'
import { captions } from './captions'
import { headline } from './headline'
import { progressBar } from './progress'
import { ranking } from './ranking'
import { sticker } from './sticker'
import { transition } from './transition'

export * from './captions'
export * from './headline'
export * from './progress'
export * from './ranking'
export * from './sticker'
export * from './transition'

/** 第一批 6 个组件（CLONE-PLAN §4.5） */
export const COMPONENTS: Record<ComponentId, Component<any>> = { captions, headline, ranking, sticker, progress: progressBar, transition }
export const COMPONENT_IDS = Object.keys(COMPONENTS) as ComponentId[]
