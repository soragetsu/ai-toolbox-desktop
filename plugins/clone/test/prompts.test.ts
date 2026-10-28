/** 提示词分块模板 + 轴：同输入逐字节稳定；换一个轴值只差一段；缺 choice / slot 报可执行错误 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { PRODUCT_SHOT, PROMPT_TEMPLATES, renderPrompt, TALK_HEAD } from '../src/prompts/index'

const dialogue = '今天教你三步选对防晒霜。'
const subject = '一支白色管身的防晒霜，标签朝前。'

test('默认值快照：两个模板的输出稳定，且按 order 拼段、段间空行', () => {
  assert.equal(renderPrompt(TALK_HEAD, { dialogue }), [
    'A realistic vertical 9:16 talking-head clip of one person speaking straight to the viewer, shot like a phone video: natural skin, ordinary indoor light, no filters, no on-screen text or logos.',
    'COMPOSITION: keep the reference person, outfit and room unchanged; chest-up framing with the face centered, and only slight natural drift of the frame.',
    'CAMERA: the camera stays still, as if on a tripod.',
    'PERFORMANCE: calm, conversational delivery like explaining to a friend; relaxed eyes, small nods, modest hand gestures.',
    'Speak the supplied lines word for word, in order, with no additions, omissions or paraphrasing. Mouth movement must match the speech. Do not invent extra people, products or claims.',
    dialogue,
  ].join('\n\n'))
  assert.equal(renderPrompt(PRODUCT_SHOT, { subject }), [
    'A realistic vertical 9:16 product photo of the item described below, sharp focus on the product, true-to-life color and material, no added text, watermark or logo that is not on the product itself.',
    'ANGLE: shot straight down from above, product laid flat and centered with even margins.',
    'LIGHTING: soft diffused daylight, gentle shadows, no harsh highlights.',
    'MOOD: clean and minimal, plain light background, nothing but the product.',
    subject,
  ].join('\n\n'))
})

test('换 camera=handheld：只有 1 段不同，其余逐字节一致', () => {
  const base = renderPrompt(TALK_HEAD, { dialogue }).split('\n\n')
  const alt = renderPrompt(TALK_HEAD, { dialogue, camera: 'handheld' }).split('\n\n')
  assert.equal(alt.length, base.length)
  const diff = base.flatMap((p, i) => (p === alt[i] ? [] : [i]))
  assert.deepEqual(diff, [2])
  assert.match(alt[2], /handheld/)
})

test('缺 choice：报错并列出可用取值', () => {
  assert.throws(() => renderPrompt(TALK_HEAD, { dialogue, camera: 'drone' }), (e: Error) =>
    /camera/.test(e.message) && /drone/.test(e.message) && /none/.test(e.message) && /handheld/.test(e.message))
  assert.throws(() => renderPrompt(PRODUCT_SHOT, { subject, lighting: 'neon' }), /soft、hard/)
  // 轴名拼错也要报，并列出可用的轴
  assert.throws(() => renderPrompt(TALK_HEAD, { dialogue, cmera: 'handheld' }), /cmera.*composition、camera、performance/)
})

test('缺 slot：报错说明哪个 slot', () => {
  assert.throws(() => renderPrompt(TALK_HEAD, {}), /slot「dialogue」/)
  assert.throws(() => renderPrompt(PRODUCT_SHOT, { subject: '  ' }), /slot「subject」/)
})

test('同输入连跑 5 次逐字节一致，且不改动模板本身', () => {
  const before = JSON.stringify(PROMPT_TEMPLATES)
  for (const [t, v] of [[TALK_HEAD, { dialogue, camera: 'handheld', performance: 'energetic' }], [PRODUCT_SHOT, { subject, angle: '45-degree', mood: 'warm' }]] as const) {
    const runs = Array.from({ length: 5 }, () => renderPrompt(t, { ...v }))
    assert.equal(new Set(runs).size, 1)
    assert.ok(Buffer.from(runs[0]).equals(Buffer.from(runs[4])))
  }
  assert.equal(JSON.stringify(PROMPT_TEMPLATES), before)
})
