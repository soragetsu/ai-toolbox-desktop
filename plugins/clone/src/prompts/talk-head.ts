import type { PromptTemplate } from './types'

/** 人像口播镜头：同一表演换构图 / 机位 / 表演风格，只换对应一段 */
export const TALK_HEAD: PromptTemplate = {
  id: 'talk-head',
  defaults: { composition: 'soft-locked', camera: 'none', performance: 'natural-explainer' },
  blocks: [
    { id: 'base', order: 10, fixed: 'A realistic vertical 9:16 talking-head clip of one person speaking straight to the viewer, shot like a phone video: natural skin, ordinary indoor light, no filters, no on-screen text or logos.' },
    { id: 'composition', order: 20, axis: 'composition' },
    { id: 'camera', order: 30, axis: 'camera' },
    { id: 'performance', order: 40, axis: 'performance' },
    { id: 'contract', order: 50, fixed: 'Speak the supplied lines word for word, in order, with no additions, omissions or paraphrasing. Mouth movement must match the speech. Do not invent extra people, products or claims.' },
    { id: 'dialogue', order: 60, slot: 'dialogue' },
  ],
  choices: {
    composition: {
      'soft-locked': 'COMPOSITION: keep the reference person, outfit and room unchanged; chest-up framing with the face centered, and only slight natural drift of the frame.',
      'flexible-ugc': 'COMPOSITION: ordinary creator-style framing variation is welcome; the frame may shift between close and medium distance as long as the person stays recognizable.',
    },
    camera: {
      none: 'CAMERA: the camera stays still, as if on a tripod.',
      handheld: 'CAMERA: gentle handheld sway with small natural re-framing; never shaky enough to blur the face.',
    },
    performance: {
      'natural-explainer': 'PERFORMANCE: calm, conversational delivery like explaining to a friend; relaxed eyes, small nods, modest hand gestures.',
      energetic: 'PERFORMANCE: upbeat and punchy delivery with quick emphasis, bigger facial expression and clear hand gestures.',
    },
  },
}
