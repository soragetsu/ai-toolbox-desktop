import { PRODUCT_SHOT } from './product-shot'
import { TALK_HEAD } from './talk-head'
import type { PromptTemplate } from './types'

export * from './types'
export { renderPrompt, axesOf, slotsOf, type RenderOptions } from './render'
export { PRODUCT_SHOT, TALK_HEAD }

export const PROMPT_TEMPLATES: Record<string, PromptTemplate> = {
  [TALK_HEAD.id]: TALK_HEAD,
  [PRODUCT_SHOT.id]: PRODUCT_SHOT,
}

export function promptTemplate(id: string): PromptTemplate {
  if (!Object.prototype.hasOwnProperty.call(PROMPT_TEMPLATES, id)) {
    throw new Error(`没有提示词模板「${id}」。可用模板：${Object.keys(PROMPT_TEMPLATES).join('、')}`)
  }
  return PROMPT_TEMPLATES[id]
}
