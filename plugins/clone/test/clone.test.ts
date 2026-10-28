import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { LlmCallRequest, LlmContentPart, PluginContext } from '@toolbox/plugin-sdk'
import { needsApproval } from '@toolbox/plugin-sdk'
import { analyzeVideo, type Structure } from '@toolbox/plugin-analyze'
import clonePlugin, { expectedCalls, extractJson, MAX_VERIFY_BATCHES, READ_MAX_TOKENS, READ_MIN_TOKENS, readBudget, readClone, validate, verifyBatches, visionRoute, visionSelectionKey, R4_SCHEMA } from '../src/index'
import { makeSample } from '../../analyze/test/sample'

const FFMPEG = process.env.FFMPEG_PATH ?? 'ffmpeg'
const FFPROBE = process.env.FFPROBE_PATH ?? FFMPEG.replace(/ffmpeg(\.exe)?$/, 'ffprobe$1')
let hasFfmpeg = true
try { execFileSync(FFMPEG, ['-version'], { stdio: 'ignore' }) } catch { hasFfmpeg = false }

const textOf = (req: LlmCallRequest) => {
  const u = req.messages.filter((m) => m.role === 'user')
  const first = u[0].content
  return typeof first === 'string' ? first : first.filter((p): p is Extract<LlmContentPart, { type: 'text' }> => p.type === 'text').map((p) => p.text).join('\n')
}
const pagesOf = (req: LlmCallRequest) => [...textOf(req).matchAll(/拼图页 (p-[\w.-]+?)[（：]/g)].map((m) => m[1])
const roundOf = (t: string) => (/概览拼图/.test(t) ? 'r1' : /这一段/.test(t) ? 'r2' : /逐格读出/.test(t) ? 'r3' : /之前得出的结论/.test(t) ? 'r4' : /老板要用自己/.test(t) ? 'r5' : '?')

interface FakeOpts { format?: any; badR2?: 'always' | 'once'; r4?: (ids: string[], text: string) => any[] }

/** 假模型：按轮返回固定 JSON；记录每次调用 */
function fakeLlm(o: FakeOpts = {}) {
  const calls: { round: string; images: number; retry: boolean }[] = []
  let r2Bad = 0
  const pages: string[][] = []
  const llm = async (feature: string, req: LlmCallRequest) => {
    assert.equal(feature, 'clone.vision')
    const t = textOf(req)
    const round = roundOf(t)
    const images = req.messages.flatMap((m) => (typeof m.content === 'string' ? [] : m.content)).filter((p) => p.type === 'image').length
    calls.push({ round, images, retry: req.messages.length > 2 })
    const pg = pagesOf(req)
    pages.push(pg)
    let body: any
    if (round === 'r1') {
      body = {
        format: o.format ?? { id: 'listicle', confidence: 0.8, why: '三段换色' }, thesis: '颜色切换制造节奏',
        hook: { mechanism: ['否定式断言'], words: ['w1', 'w4'], visual: '红色满屏', evidence: [`${pg[0]}#1`] },
        arc: [{ phase: '开场', start: 0, end: 2, words: ['w1', 'w4'], detail: true, why: '钩子' }, { phase: '主体', start: 2, end: 6, detail: true, why: '换色' }],
        systems: [
          { id: 'sys-color', kind: 'broll', role: '换色', behavior: '红→蓝→测试图', evidence: [`${pg[0]}#2`] },
          { id: 'sys-ghost', kind: 'caption', role: '不存在', behavior: '引用了不存在的页', evidence: ['p-nope-01#1'] },
        ],
        textMoments: [], pacingNote: '2 秒一切', openQuestions: [],
      }
    } else if (round === 'r2') {
      if (o.badR2 === 'always' || (o.badR2 === 'once' && r2Bad++ === 0)) return { content: '不是 JSON 抱歉', provider: '假', model: 'fake-vl' }
      const start = Number(/（([\d.]+)s–/.exec(t)?.[1] ?? 0)
      body = {
        events: [
          { system: 'sys-color', kind: 'enter', at: start + 0.1, until: start + 1, word: start < 1 ? 'w2' : 'w999', edge: 'start', serves: '换色', detail: { position: '满屏', text: start < 1 ? '红' : '' }, evidence: [`${pg[0]}#1`] },
          { system: 'sys-ghost', kind: 'enter', at: start + 0.2, serves: '编的', evidence: ['evidence/t999.000.jpg'] },
        ],
        shots: [{ id: 's1', framing: 'wide', face: false }], openQuestions: [],
      }
    } else if (round === 'r3') {
      body = { texts: [{ text: '红', role: 'headline', at: 0.1, until: 1, box: [0.1, 0.1, 0.5, 0.1], style: { sizeTier: 'L', color: '#FF0000', stroke: true }, evidence: [`${pg[0]}#1`] }], openQuestions: [] }
    } else if (round === 'r4') {
      const ids = [...t.matchAll(/^\[(c\d+)\]/gm)].map((m) => m[1])
      body = { verdicts: o.r4 ? o.r4(ids, t) : ids.map((id) => ({ id, verdict: 'keep', reason: '对得上' })) }
    } else if (round === 'r5') {
      body = { transferable: ['每 2 秒换一次底色'], notTransferable: ['纯色画面要换成产品'], payoff: null, cta: { text: '关注我', words: ['w3', 'w4'] } }
    } else throw new Error(`未知轮次：${t.slice(0, 60)}`)
    return { content: '```json\n' + JSON.stringify(body) + '\n```', provider: '假', model: 'fake-vl' }
  }
  return { llm, calls, pages }
}

function ctxOf(dataDir: string, llm: any, settings: Record<string, any> = {}): PluginContext {
  return { dataDir, settings: { ffmpegPath: FFMPEG, ffprobePath: FFPROBE, ...settings }, log() {}, progress() {}, cloud: async () => { throw new Error('不该走云端') }, llm }
}

/** 真拆一条样片，并补上 4 个字的逐字转写（w1–w4，0.2–1.0 秒） */
async function makeTask(root: string, taskId = 'clone1') {
  const dataDir = join(root, 'data')
  const ctx = ctxOf(dataDir, undefined)
  const r = await analyzeVideo({ source: makeSample(root, FFMPEG), taskId, asr: false }, ctx)
  const s: Structure = JSON.parse(readFileSync(r.path, 'utf8'))
  s.speech = { ...s.speech, status: 'ok', segments: [{ id: 'u1', startMs: 200, endMs: 1000, text: '关注我呀' }], words: [...'关注我呀'].map((c, k) => ({ id: `w${k + 1}`, seg: 'u1', text: c, startMs: 200 + k * 200, endMs: 400 + k * 200 })), wordLevel: 'exact' } as any
  writeFileSync(r.path, JSON.stringify(s, null, 2))
  return { dataDir, taskId, structurePath: r.path }
}

test('schema 校验与 JSON 提取', () => {
  assert.deepEqual(extractJson('前言 ```json\n{"a":1}\n``` 后记'), { a: 1 })
  assert.equal(validate({ verdicts: [{ id: 'c1', verdict: 'keep', reason: 'x' }] }, R4_SCHEMA).length, 0)
  assert.ok(validate({ verdicts: [{ id: 'c1', verdict: 'maybe' }] }, R4_SCHEMA).length >= 1)
})

test('读图选择：不跟随统一模型；云端才审批；报价', () => {
  const own = { llmProviders: [{ id: 'p1', defaultModel: 'qwen-vl-max', models: [] }], llmFeatures: { 'clone.vision': { providerId: 'p1' } }, llmUnified: { providerId: 'p1' } }
  assert.equal(visionSelectionKey(own), 'own:p1:qwen-vl-max')
  assert.equal(visionRoute({ ...own, llmFeatures: {} }), 'cloud')
  const tool = clonePlugin.tools.find((t) => t.name === 'clone.read')!
  clonePlugin.setup?.({ settings: {} } as any)
  assert.equal(needsApproval(tool, {}), true)
  clonePlugin.setup?.({ settings: own } as any)
  assert.equal(needsApproval(tool, {}), false)
  const q = tool.estimate!({ depth: 'quick' }, 'own')
  assert.equal(q.ownCalls, expectedCalls('quick').max)
  assert.doesNotMatch(q.items[0].note!, /不扣积分/)
  assert.match(tool.estimate!({}, 'cloud').items[0].note!, /1024 token/)
})

test('expectedCalls：quick / full 返回真实流程区间（核对按 80 条 / 每批 10 条 = 8 批），full 覆盖实测 12 次', () => {
  const quick = expectedCalls('quick')
  const full = expectedCalls('full')
  assert.deepEqual(quick, { min: 2, max: 10 })
  assert.deepEqual(full, { min: 2, max: 17 })
  assert.ok(quick.min < quick.max)
  assert.ok(full.min <= 12 && 12 <= full.max)
})

test('verifyBatches：无结论不核对，结论很多但页少也封顶', () => {
  assert.equal(verifyBatches(0, 18), 0)
  assert.equal(verifyBatches(5, 0), 0)
  assert.equal(verifyBatches(1, 1), 1)
  assert.equal(verifyBatches(100, 1), MAX_VERIFY_BATCHES)
  assert.equal(verifyBatches(1000, 1000), MAX_VERIFY_BATCHES)
  assert.equal(verifyBatches(1, 100), 1, '一条结论不需要多批')
  assert.equal(verifyBatches(10, 6), 1)
  assert.equal(verifyBatches(40, 6), 4, '40 条结论即使都在 6 张图里也按每批 10 条拆')
  assert.equal(verifyBatches(40, 40), 7, '每条引用不同页时按每批 6 张图估')
})

test('clone.read estimate：按上限报价，文本展示区间与分批增量', () => {
  const tool = clonePlugin.tools.find((t) => t.name === 'clone.read')!
  for (const depth of ['quick', 'full'] as const) {
    const range = expectedCalls(depth)
    for (const route of ['own', 'cloud'] as const) {
      const q = tool.estimate!({ depth }, route)
      assert.equal(route === 'own' ? q.ownCalls : q.cloudCalls, range.max)
      const note = q.items[0].note!
      assert.match(note, new RegExp(`${range.min}–${range.max} 次模型调用`))
      assert.match(note, new RegExp(`最多 ${range.max} 次`))
      assert.match(note, /证据不足.*多 1–2 次/)
      assert.doesNotMatch(note, /不扣积分/)
    }
  }
})

test('读图不再有每日上限：旧计数文件不再拦截（2026-10-28 移除额度）', { skip: !hasFfmpeg && '没有 ffmpeg' }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'clone-noquota-'))
  const task = await makeTask(root)
  mkdirSync(join(task.dataDir, 'clone'), { recursive: true })
  const d = new Date()
  const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  // 旧版本会在这里抛「今日读图已用 N 次」，现在必须照常读
  writeFileSync(join(task.dataDir, 'clone', 'vision-usage.json'), JSON.stringify({ day, count: 999 }))
  const f = fakeLlm()
  await readClone({ taskId: task.taskId, depth: 'quick' }, ctxOf(task.dataDir, f.llm))
  assert.ok(f.calls.length > 0, '计数文件满了也要真的调用模型')
})

test('clone.read 端到端（full）：证据校验、核对删 / 改、缓存、报告', { skip: !hasFfmpeg && '没有 ffmpeg' }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'clone-e2e-'))
  const task = await makeTask(root)
  const f = fakeLlm({
    r4: (ids, t) => ids.map((id) => {
      const line = new RegExp(`^\\[${id}\\] (.*)$`, 'm').exec(t)![1]
      if (/sys-color 在 2\.\d+s/.test(line)) return { id, verdict: 'drop', reason: '这格里没有变化' }
      if (/^钩子/.test(line)) return { id, verdict: 'fix', reason: '更准确', fix: { text: '红色满屏 + 大字' } }
      return { id, verdict: 'keep', reason: '对得上' }
    }),
  })
  const ctx = ctxOf(task.dataDir, f.llm)
  const r = await readClone({ taskId: task.taskId }, ctx)
  const rounds = f.calls.map((c) => c.round)
  assert.deepEqual([...new Set(rounds)], ['r1', 'r2', 'r3', 'r4', 'r5'])
  assert.equal(f.calls.find((c) => c.round === 'r5')!.images, 0)
  assert.ok(f.calls.every((c) => c.images <= 6))
  assert.equal(r.cached, false)
  const a = JSON.parse(readFileSync(r.outputs[0], 'utf8'))
  const tl = JSON.parse(readFileSync(r.outputs[1], 'utf8'))
  // 引用不存在证据的系统 / 事件被删并计入 dropped
  assert.deepEqual(a.systems.map((x: any) => x.id), ['sys-color'])
  const evs = tl.sections.flatMap((s: any) => s.events)
  assert.ok(!evs.some((e: any) => e.system === 'sys-ghost'))
  // 核对删了第二段的事件；钩子被改
  assert.ok(!evs.some((e: any) => e.atMs >= 2000), JSON.stringify(evs))
  assert.equal(a.hook.visual, '红色满屏 + 大字')
  assert.equal(a.hook.confidence, 'checked')
  assert.ok(a.checks.dropped >= 3, JSON.stringify(a.checks)) // sys-ghost + 2×ghost 事件 + 核对删 1
  assert.ok(a.checks.passed >= 2)
  // 引用不存在的字 w999：退到时间锚，计 downgraded
  assert.ok(a.checks.downgraded >= 1)
  const first = evs.find((e: any) => e.atMs < 1000)
  assert.deepEqual(first.anchor, { word: 'w2', edge: 'start' })
  assert.equal(first.atMs, 100)
  assert.ok(a.openQuestions.some((q: any) => /核对未通过、已删除/.test(q.q)))
  assert.deepEqual(a.cta, { text: '关注我', words: ['w3', 'w4'] })
  assert.equal(tl.sections[0].onScreenText[0].text, '红')
  // 报告关键行
  const md = readFileSync(r.path, 'utf8')
  assert.match(md, /^# 拆片报告：/)
  assert.match(md, /### t1 开场/)
  assert.match(md, /每 2 秒换一次底色/)
  assert.match(md, /#t=\d/)
  assert.equal(r.summary.format, 'listicle')
  // 读图不再落盘计数（每日上限已移除），调用次数以工具自己的计数为准
  assert.equal(r.calls, f.calls.length)
  assert.ok(r.images > 0, '确实读了图')
  // 缓存命中：第二次不调用模型
  const n = f.calls.length
  const r2 = await readClone({ taskId: task.taskId }, ctx)
  assert.equal(r2.cached, true)
  assert.equal(f.calls.length, n)
  // force 重读
  await readClone({ taskId: task.taskId, depth: 'quick', force: true }, ctx)
  assert.ok(f.calls.length > n)
})

test('clone.read：细读 schema 不合法 → 重试一次后降级；重试成功则正常', { skip: !hasFfmpeg && '没有 ffmpeg' }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'clone-bad-'))
  const task = await makeTask(root)
  const f = fakeLlm({ badR2: 'always' })
  const r = await readClone({ taskId: task.taskId }, ctxOf(task.dataDir, f.llm))
  const r2calls = f.calls.filter((c) => c.round === 'r2')
  assert.equal(r2calls.length, 4) // 2 段 × (首次 + 重试)
  assert.equal(r2calls.filter((c) => c.retry).length, 2)
  const a = JSON.parse(readFileSync(r.outputs[0], 'utf8'))
  assert.equal(a.checks.downgraded, 2)
  assert.ok(r.warnings.some((w) => /细读「开场」失败/.test(w)))
  assert.ok(a.thesis) // 粗读结论保留

  const g = fakeLlm({ badR2: 'once' })
  const r3 = await readClone({ taskId: task.taskId, force: true }, ctxOf(task.dataDir, g.llm))
  const b = JSON.parse(readFileSync(r3.outputs[0], 'utf8'))
  assert.equal(g.calls.filter((c) => c.round === 'r2').length, 3)
  assert.equal(b.checks.downgraded, 1) // 只剩 w999 的锚词降级
})

test('clone.read：缺 taskId 且没有 structurePath 时给明确错误', { skip: !hasFfmpeg && '没有 ffmpeg' }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'clone-limit-'))
  const task = await makeTask(root)
  const f = fakeLlm()
  await assert.rejects(readClone({}, ctxOf(task.dataDir, f.llm)), /taskId/)
  assert.equal(f.calls.length, 0)
})

test('clone.read：格式 id / def / why 超长或含特殊字符 → 清理截断，原值进 warnings', { skip: !hasFfmpeg && '没有 ffmpeg' }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'clone-fmt-'))
  const task = await makeTask(root)
  const f = fakeLlm({ format: { id: '列表体<script>' + 'x'.repeat(80), confidence: 0.7, def: 'd'.repeat(900), why: 'w'.repeat(900) } })
  const r = await readClone({ taskId: task.taskId }, ctxOf(task.dataDir, f.llm))
  const a = JSON.parse(readFileSync(r.outputs[0], 'utf8'))
  assert.match(a.format.id, /^[A-Za-z0-9一-鿿_-]{1,40}$/)
  assert.ok(a.format.def.length <= 300 && a.format.why.length <= 300)
  assert.ok(r.warnings.some((w) => /格式的 id.*原值/.test(w)))
  assert.ok(r.warnings.some((w) => /格式的 def/.test(w)))
})

test('clone.read：第一次撞长度上限，第二次放大预算成功并按实际发送计数', { skip: !hasFfmpeg && '没有 ffmpeg' }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'clone-read-length-'))
  const task = await makeTask(root)
  const f = fakeLlm()
  const requests: LlmCallRequest[] = []
  let failed = false
  const llm: PluginContext['llm'] = async (feature, req) => {
    requests.push(req)
    if (roundOf(textOf(req)) === 'r1' && !failed) {
      failed = true
      throw new Error('正文 0 字，finish_reason=length')
    }
    return f.llm(feature, req)
  }
  const r = await readClone({ taskId: task.taskId, depth: 'quick' }, ctxOf(task.dataDir, llm))
  const r1 = requests.filter((req) => roundOf(textOf(req)) === 'r1')
  assert.equal(r1.length, 2)
  assert.ok(r1[1].maxTokens! > r1[0].maxTokens!)
  assert.match(JSON.stringify(r1[1].messages), /不要写任何思考过程，直接输出完整的 JSON 本体/)
  assert.ok(r.warnings.some((w) => /粗读轮撞长度上限.*放大输出预算.*重试一次/.test(w)))
  assert.equal(r.calls, requests.length)
  assert.equal(r.images, requests.reduce((n, req) => n + req.messages.flatMap((m) => typeof m.content === 'string' ? [] : m.content).filter((p) => p.type === 'image').length, 0))
  assert.equal(r.calls, requests.length, '按实际发送次数计数（含重试）')
})

test('clone.read：两次都撞长度上限才失败，文案含最近预算、重试记录和下一步', { skip: !hasFfmpeg && '没有 ffmpeg' }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'clone-read-length-twice-'))
  const task = await makeTask(root)
  const requests: LlmCallRequest[] = []
  const llm: PluginContext['llm'] = async (_feature, req) => {
    requests.push(req)
    throw new Error('正文 0 字，finish_reason=length')
  }
  await assert.rejects(readClone({ taskId: task.taskId, depth: 'quick' }, ctxOf(task.dataDir, llm)), (e: Error) => {
    assert.match(e.message, /已自动放大输出预算重试过一次/)
    assert.match(e.message, new RegExp(`最近一次 maxTokens=${requests[1].maxTokens}`))
    assert.match(e.message, /设置 → 模型/)
    assert.match(e.message, /提供方已填写最大输出长度时会覆盖工具预算/)
    return true
  })
  assert.equal(requests.length, 2)
  assert.ok(requests[1].maxTokens! > requests[0].maxTokens!)
})

test('clone.read：429 / 节流类错误直接上抛，不做长度重试', { skip: !hasFfmpeg && '没有 ffmpeg' }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'clone-read-429-'))
  const task = await makeTask(root)
  let calls = 0
  const llm: PluginContext['llm'] = async () => { calls++; throw new Error('429 rate limit: 今日读图次数已达上限') }
  await assert.rejects(readClone({ taskId: task.taskId, depth: 'quick' }, ctxOf(task.dataDir, llm)), /429/)
  assert.equal(calls, 1)
})

test('clone.read：非长度 500 不重试，保留原始错误且不谎称重试', { skip: !hasFfmpeg && '没有 ffmpeg' }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'clone-read-500-'))
  const task = await makeTask(root)
  let calls = 0
  const llm: PluginContext['llm'] = async () => { calls++; throw new Error('upstream 500: vision backend unavailable') }
  await assert.rejects(readClone({ taskId: task.taskId, depth: 'quick' }, ctxOf(task.dataDir, llm)), (e: Error) => {
    assert.match(e.message, /upstream 500: vision backend unavailable/)
    assert.doesNotMatch(e.message, /已自动放大输出预算|maxTokens=/)
    return true
  })
  assert.equal(calls, 1)
})

test('readBudget：预算随图量与重试增长并封顶', () => {
  assert.equal(readBudget(), READ_MIN_TOKENS)
  assert.equal(readBudget({ images: 2 }), READ_MIN_TOKENS + 240)
  assert.ok(readBudget({ images: 4 }) > readBudget({ images: 1 }))
  assert.ok(readBudget({ images: 2, attempt: 1 }) > readBudget({ images: 2 }))
  assert.equal(readBudget({ images: 999, attempt: 3 }), READ_MAX_TOKENS)
})

test('readBudget：800 字转写明显增加预算，超长输入仍不超过 16384', () => {
  const base = readBudget()
  assert.ok(readBudget({ textChars: 800 }) >= base + 400)
  assert.ok(readBudget({ textChars: 800 }) <= READ_MAX_TOKENS)
  assert.equal(readBudget({ textChars: 100000 }), READ_MAX_TOKENS)
})

test('clone.read：R2 连续撞长度上限可放大两轮，三次预算都落盘', { skip: !hasFfmpeg && '没有 ffmpeg' }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'clone-r2-length-retry-'))
  const task = await makeTask(root)
  const f = fakeLlm()
  const requests: LlmCallRequest[] = []
  let failures = 0
  const llm: PluginContext['llm'] = async (feature, req) => {
    requests.push(req)
    if (roundOf(textOf(req)) === 'r2' && failures < 2) {
      failures++
      throw new Error('正文 0 字，finish_reason=length')
    }
    return f.llm(feature, req)
  }
  await readClone({ taskId: task.taskId }, ctxOf(task.dataDir, llm))
  const r2 = requests.filter((req) => roundOf(textOf(req)) === 'r2')
  const first = r2.slice(0, 3)
  assert.equal(first.length, 3)
  assert.ok(first[1].maxTokens! > first[0].maxTokens!, `${first[0].maxTokens} → ${first[1].maxTokens}`)
  assert.ok(first[2].maxTokens! > first[1].maxTokens!, `${first[1].maxTokens} → ${first[2].maxTokens}`)
  const d = JSON.parse(readFileSync(join(task.dataDir, 'assets', task.taskId, 'read-rounds', 'R2-t1.json'), 'utf8'))
  assert.equal(d.ok, true)
  assert.deepEqual(d.attempts.map((a: any) => a.maxTokens), first.map((req) => req.maxTokens))
})

test('clone.read：R2 第三次仍撞长度上限，失败文案带最近 maxTokens', { skip: !hasFfmpeg && '没有 ffmpeg' }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'clone-r2-length-fail-'))
  const task = await makeTask(root)
  const requests: LlmCallRequest[] = []
  const llm: PluginContext['llm'] = async (feature, req) => {
    requests.push(req)
    if (roundOf(textOf(req)) === 'r2') throw new Error('正文 0 字，finish_reason=length')
    return fakeLlm().llm(feature, req)
  }
  await readClone({ taskId: task.taskId }, ctxOf(task.dataDir, llm))
  const d = JSON.parse(readFileSync(join(task.dataDir, 'assets', task.taskId, 'read-rounds', 'R2-t1.json'), 'utf8'))
  assert.equal(d.ok, false)
  assert.equal(d.attempts.length, 3)
  assert.match(d.error, new RegExp(`最近一次 maxTokens=${d.attempts[2].maxTokens}`))
  assert.equal(d.attempts[2].maxTokens, requests.filter((req) => roundOf(textOf(req)) === 'r2')[2].maxTokens)
})

test('readBudget：短转写只增加少量余量，贴近基础预算', () => {
  const base = readBudget()
  const short = readBudget({ textChars: 20 })
  assert.ok(short >= base)
  assert.ok(short - base <= 50, `${base} → ${short}`)
})

test('clone.read：openQuestions 空对象丢弃并计 dropped，不让 R2 整段失败', { skip: !hasFfmpeg && '没有 ffmpeg' }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'clone-empty-question-'))
  const task = await makeTask(root)
  const f = fakeLlm()
  const llm: PluginContext['llm'] = async (feature, req) => {
    const res = await f.llm(feature, req)
    if (roundOf(textOf(req)) === 'r2') return { ...res, content: JSON.stringify({ events: [], shots: [], openQuestions: [{}] }) }
    return res
  }
  const r = await readClone({ taskId: task.taskId }, ctxOf(task.dataDir, llm))
  const a = JSON.parse(readFileSync(r.outputs[0], 'utf8'))
  assert.equal(a.checks.dropped, 3, '两段各丢弃 1 个空问题，另有 1 个无效证据系统')
  assert.equal(a.checks.reasons?.['round-failed'], undefined)
  assert.equal(f.calls.filter((c) => c.round === 'r2').length, 2)
  const d = JSON.parse(readFileSync(join(task.dataDir, 'assets', task.taskId, 'read-rounds', 'R2-t1.json'), 'utf8'))
  assert.equal(d.ok, true)
  assert.deepEqual(d.value.openQuestions, [])
})

test('clone.read：R2-t1 长转写按自适应预算一次通过', { skip: !hasFfmpeg && '没有 ffmpeg' }, async () => {
  const root = mkdtempSync(join(tmpdir(), 'clone-long-transcript-'))
  const task = await makeTask(root)
  const s: Structure = JSON.parse(readFileSync(task.structurePath, 'utf8'))
  s.speech.words = Array.from({ length: 800 }, (_, k) => ({ id: k < 4 ? `w${k + 1}` : `w-long-${k}`, seg: 'u1', text: '长', startMs: 200 + (k % 10) * 10, endMs: 300 + (k % 10) * 10 })) as any
  writeFileSync(task.structurePath, JSON.stringify(s, null, 2))
  const f = fakeLlm()
  await readClone({ taskId: task.taskId }, ctxOf(task.dataDir, f.llm))
  const d = JSON.parse(readFileSync(join(task.dataDir, 'assets', task.taskId, 'read-rounds', 'R2-t1.json'), 'utf8'))
  assert.equal(d.ok, true)
  assert.equal(d.attempts.length, 1)
  assert.ok(d.attempts[0].maxTokens > readBudget({ images: d.images }))
  assert.ok(d.attempts[0].maxTokens <= READ_MAX_TOKENS)
})
