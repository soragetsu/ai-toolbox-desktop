import type { PromptTemplate } from './types'

/** 商品 / 静物图卡：同一商品换角度 / 光线 / 氛围，只换对应一段 */
export const PRODUCT_SHOT: PromptTemplate = {
  id: 'product-shot',
  defaults: { angle: 'flat-lay', lighting: 'soft', mood: 'clean' },
  blocks: [
    { id: 'base', order: 10, fixed: 'A realistic vertical 9:16 product photo of the item described below, sharp focus on the product, true-to-life color and material, no added text, watermark or logo that is not on the product itself.' },
    { id: 'angle', order: 20, axis: 'angle' },
    { id: 'lighting', order: 30, axis: 'lighting' },
    { id: 'mood', order: 40, axis: 'mood' },
    { id: 'subject', order: 50, slot: 'subject' },
  ],
  choices: {
    angle: {
      'flat-lay': 'ANGLE: shot straight down from above, product laid flat and centered with even margins.',
      '45-degree': 'ANGLE: shot from about 45 degrees above, showing the front and the top of the product with natural depth.',
    },
    lighting: {
      soft: 'LIGHTING: soft diffused daylight, gentle shadows, no harsh highlights.',
      hard: 'LIGHTING: a single strong directional light with crisp shadows and defined highlights.',
    },
    mood: {
      clean: 'MOOD: clean and minimal, plain light background, nothing but the product.',
      warm: 'MOOD: warm and lived-in, warm tones and one or two simple props that fit the product.',
    },
  },
}
