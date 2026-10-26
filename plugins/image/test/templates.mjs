import assert from 'node:assert/strict'
import plugin, { IMAGE_TEMPLATES, TEMPLATE_CATEGORIES, applyTemplate, renderPrompt, findTemplate, GRSAI_IMAGE_MODELS, GRSAI_RATIOS } from '../src/index.ts'

// 模板库自身一致：id 唯一、模型 / 比例存在、骨架变量都已声明
assert.equal(new Set(IMAGE_TEMPLATES.map((t) => t.id)).size, IMAGE_TEMPLATES.length)
for (const t of IMAGE_TEMPLATES) {
  assert.ok(TEMPLATE_CATEGORIES.includes(t.category), t.id)
  for (const m of [t.model, ...(t.compareModels ?? [])]) assert.ok(GRSAI_IMAGE_MODELS.some((x) => x.id === m), `${t.id} 模型 ${m}`)
  assert.ok(GRSAI_RATIOS.some((r) => r.l === t.ratio), `${t.id} 比例`)
  const used = [...t.prompt.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1])
  for (const k of used) assert.ok(t.vars.some((v) => v.key === k), `${t.id} 未声明变量 ${k}`)
}

// 填充 + 默认值 + 可选补充项
const a = applyTemplate('ecom-white', { product: '银色保温杯' })
assert.equal(a.runs.length, 1)
assert.equal(a.runs[0].prompt, '电商产品主图，银色保温杯，纯白背景，柔和棚拍光，产品居中，细节清晰，商业摄影')
assert.equal(a.runs[0].size, '2K')
assert.ok(applyTemplate('ecom-white', { product: 'x', extra: '带倒影' }).runs[0].prompt.endsWith('商业摄影，带倒影'))

// 必填缺失给出可行动报错；未知模板列出可用 id
assert.throws(() => applyTemplate('poster-minimal', {}), /缺少必填变量：theme（主题）/)
assert.throws(() => applyTemplate('nope'), /可用：ecom-white/)

// 模型不支持的分辨率被丢弃；张数夹到 1-8
assert.equal(findTemplate('poster-text').size, undefined)
assert.equal(applyTemplate('ecom-white', { product: 'x' }, { count: 99 }).runs[0].count, 8)
assert.equal(applyTemplate('ecom-white', { product: 'x' }, { count: 0 }).runs[0].count, 1)

// 多模型对比展开为每模型一份，needsRef 透传
const m = applyTemplate('multi-compare', { prompt: '咖啡店海报' })
assert.deepEqual(m.runs.map((r) => r.model), ['nano-banana-2', 'nano-banana-pro', 'gpt-image-2'])
assert.equal(m.runs[2].size, undefined)
assert.equal(applyTemplate('i2i-restyle', { style: '水彩' }).needsRef, true)
assert.equal(renderPrompt(findTemplate('i2i-bg'), { background: '夜景' }), '保持参考图中的主体不变，把背景换成夜景，光影与新背景自然融合')

// 工具已注册；applyTemplate 不需审批（不产生费用）
const tools = Object.fromEntries(plugin.tools.map((x) => [x.name, x]))
assert.ok(tools['image.templates'] && tools['image.applyTemplate'])
assert.ok(!tools['image.applyTemplate'].requiresApproval)
const out = await tools['image.applyTemplate'].run({ template: 'illus-3d', vars: { subject: '小熊' } }, {})
assert.equal(out.runs[0].model, 'nano-banana-2')
const list = await tools['image.templates'].run({ category: '图生图' }, {})
assert.equal(list.templates.length, 2)
console.log('  ✓ 生图模板库：填充 / 默认值 / 必填报错 / 多模型展开 / 工具注册')
