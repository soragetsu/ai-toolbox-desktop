/**
 * 模型统一 + 按板块细分：旧设置迁移与板块解析（纯函数，离线可跑）。
 *   pnpm --filter @toolbox/agent test
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CLOUD_PROVIDER_ID, LLM_FEATURES, dropProviderFromSelections, followsDefault, migrateLlmSettings, normalizeFeatureSelections, resolveLlmSelection,
  type LlmFeature, type LlmProviderConfig, type LlmSelection,
} from '../src/index'

const providers: LlmProviderConfig[] = [
  { id: 'p_ds', name: 'DeepSeek', protocol: 'openai', baseUrl: 'https://api.deepseek.com/v1', models: ['deepseek-chat', 'deepseek-reasoner'], defaultModel: 'deepseek-chat' },
  { id: 'p_qw', name: '通义千问', protocol: 'openai', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', models: ['qwen-plus'] },
]
const cloud: LlmSelection = { providerId: CLOUD_PROVIDER_ID }
/** 跟随统一模型的板块（「拆片 · 读图」clone.vision 不跟随，见 llm-vision.test.ts） */
const ALL = LLM_FEATURES.map((f) => f.id).filter(followsDefault)

/** 升级前各板块实际用的模型：assistant 用 llmAssistant，其余（客服 / 获客 / 剪辑文案）都映射到 llmService */
function legacyResolve(saved: Record<string, any>, feature: LlmFeature): LlmSelection {
  const sel = feature === 'assistant' ? saved.llmAssistant : saved.llmService
  if (!sel || sel.providerId === CLOUD_PROVIDER_ID || !providers.some((p) => p.id === sel.providerId)) return cloud
  return sel.model ? { providerId: sel.providerId, model: sel.model } : { providerId: sel.providerId }
}
function assertUnchanged(saved: Record<string, any>) {
  const m = migrateLlmSettings(saved, providers)
  assert.equal(m.migrated, true)
  for (const f of ALL) assert.deepEqual(resolveLlmSelection(m, f, providers).selection, legacyResolve(saved, f), `板块 ${f}`)
  return m
}

test('LLM_FEATURES 包含四个板块且有中文名', () => {
  assert.deepEqual(ALL, ['assistant', 'service', 'leads', 'editor'])
  for (const f of LLM_FEATURES) assert.ok(f.name && f.desc)
})

test('迁移：两者相同 → 不细分，全部跟随统一', () => {
  const m = assertUnchanged({ llmAssistant: { providerId: 'p_ds', model: 'deepseek-reasoner' }, llmService: { providerId: 'p_ds', model: 'deepseek-reasoner' } })
  assert.deepEqual(m.llmDefault, { providerId: 'p_ds', model: 'deepseek-reasoner' })
  assert.deepEqual(m.llmFeatures, {})
})

test('迁移：两者都是官方云端（默认老用户）→ 统一为云端，无细分', () => {
  const m = assertUnchanged({ llmAssistant: cloud, llmService: cloud })
  assert.deepEqual(m, { llmDefault: cloud, llmFeatures: {}, migrated: true })
})

test('迁移：旧设置没有这两个字段 → 云端，无细分', () => {
  const m = assertUnchanged({ imageMode: 'grsai' })
  assert.deepEqual(m.llmDefault, cloud)
  assert.deepEqual(m.llmFeatures, {})
})

test('迁移：两者不同 → service / leads / editor 细分为 llmService', () => {
  const svc = { providerId: 'p_qw', model: 'qwen-plus' }
  const m = assertUnchanged({ llmAssistant: { providerId: 'p_ds' }, llmService: svc })
  assert.deepEqual(m.llmDefault, { providerId: 'p_ds' })
  assert.equal(m.llmFeatures.assistant, undefined)
  assert.deepEqual(m.llmFeatures, { service: svc, leads: svc, editor: svc })
})

test('迁移：助手自定义、客服云端 → 三个板块显式细分为云端', () => {
  const m = assertUnchanged({ llmAssistant: { providerId: 'p_ds', model: 'deepseek-chat' }, llmService: cloud })
  assert.deepEqual(m.llmFeatures, { service: cloud, leads: cloud, editor: cloud })
})

test('迁移：同一提供方不同模型视为不同', () => {
  const m = assertUnchanged({ llmAssistant: { providerId: 'p_ds', model: 'deepseek-chat' }, llmService: { providerId: 'p_ds', model: 'deepseek-reasoner' } })
  assert.equal(Object.keys(m.llmFeatures).length, 3)
})

test('迁移：引用已删除的提供方时按旧行为回到云端', () => {
  const m = assertUnchanged({ llmAssistant: { providerId: 'p_gone' }, llmService: { providerId: 'p_qw' } })
  assert.deepEqual(m.llmDefault, cloud)
  assert.deepEqual(m.llmFeatures.service, { providerId: 'p_qw' })
  // 两边都失效 → 都是云端 → 不细分
  assert.deepEqual(assertUnchanged({ llmAssistant: { providerId: 'x' }, llmService: { providerId: 'y' } }).llmFeatures, {})
})

test('已有 llmDefault 时不再迁移，旧字段被忽略', () => {
  const m = migrateLlmSettings({ llmDefault: { providerId: 'p_qw' }, llmFeatures: { editor: { providerId: 'p_ds' } }, llmAssistant: cloud, llmService: { providerId: 'p_ds' } }, providers)
  assert.equal(m.migrated, false)
  assert.deepEqual(m.llmDefault, { providerId: 'p_qw' })
  assert.deepEqual(m.llmFeatures, { editor: { providerId: 'p_ds' } })
})

test('迁移结果可重复：二次加载（写回后）结果相同', () => {
  const saved = { llmAssistant: { providerId: 'p_ds' }, llmService: { providerId: 'p_qw', model: 'qwen-plus' } }
  const first = migrateLlmSettings(saved, providers)
  const second = migrateLlmSettings({ ...saved, llmDefault: first.llmDefault, llmFeatures: first.llmFeatures }, providers)
  assert.deepEqual({ ...second, migrated: true }, first)
})

test('解析：细分 → 统一 → 官方云端', () => {
  const s = { llmDefault: { providerId: 'p_ds' }, llmFeatures: { editor: { providerId: 'p_qw', model: 'qwen-plus' } } }
  assert.deepEqual(resolveLlmSelection(s, 'editor', providers), { selection: { providerId: 'p_qw', model: 'qwen-plus' }, source: 'feature' })
  for (const f of ['assistant', 'service', 'leads']) assert.deepEqual(resolveLlmSelection(s, f, providers), { selection: { providerId: 'p_ds' }, source: 'default' })
  assert.deepEqual(resolveLlmSelection({}, 'service', providers), { selection: cloud, source: 'cloud' })
})

test('解析：未知板块用统一模型', () => {
  const s = { llmDefault: { providerId: 'p_ds' }, llmFeatures: { service: { providerId: 'p_qw' } } }
  assert.deepEqual(resolveLlmSelection(s, 'whatever', providers).selection, { providerId: 'p_ds' })
  assert.deepEqual(resolveLlmSelection(s, '', providers).source, 'default')
})

test('解析：细分引用的提供方不存在 → 统一；统一也不存在 → 云端', () => {
  assert.deepEqual(resolveLlmSelection({ llmDefault: { providerId: 'p_ds' }, llmFeatures: { leads: { providerId: 'gone' } } }, 'leads', providers).selection, { providerId: 'p_ds' })
  assert.deepEqual(resolveLlmSelection({ llmDefault: { providerId: 'gone' }, llmFeatures: { leads: { providerId: 'gone' } } }, 'leads', providers), { selection: cloud, source: 'cloud' })
})

test('只改统一模型：没细分的板块全部生效', () => {
  const s = { llmDefault: cloud, llmFeatures: {} }
  s.llmDefault = { providerId: 'p_qw' }
  for (const f of ALL) assert.deepEqual(resolveLlmSelection(s, f, providers).selection, { providerId: 'p_qw' })
})

test('normalizeFeatureSelections：丢弃未知板块、非法值与已删除提供方', () => {
  const out = normalizeFeatureSelections({ editor: { providerId: 'p_ds', model: ' deepseek-chat ' }, leads: { providerId: 'gone' }, foo: { providerId: 'p_ds' }, service: 'x', assistant: { providerId: CLOUD_PROVIDER_ID, model: 'm' } }, providers)
  assert.deepEqual(out, { editor: { providerId: 'p_ds', model: 'deepseek-chat' }, assistant: cloud })
  assert.deepEqual(normalizeFeatureSelections(null, providers), {})
  assert.deepEqual(normalizeFeatureSelections([1], providers), {})
})

test('删除提供方：统一回到云端，引用它的板块回到跟随', () => {
  const r = dropProviderFromSelections({ llmDefault: { providerId: 'p_ds' }, llmFeatures: { service: { providerId: 'p_ds' }, editor: { providerId: 'p_qw' } } }, 'p_ds')
  assert.deepEqual(r, { llmDefault: cloud, llmFeatures: { editor: { providerId: 'p_qw' } } })
  const r2 = dropProviderFromSelections({ llmDefault: { providerId: 'p_qw' }, llmFeatures: { leads: { providerId: 'p_ds' } } }, 'p_ds')
  assert.deepEqual(r2, { llmDefault: { providerId: 'p_qw' }, llmFeatures: {} })
})
