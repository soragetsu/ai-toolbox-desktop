import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { LlmCallRequest, LlmContentPart, PluginContext } from '@toolbox/plugin-sdk'
import { EVENT_KINDS, FRAMINGS, normalize, r2Schema, readClone, validate } from '../src/index'

/** 不依赖 ffmpeg 的读片诊断测试：手工拼一份 structure.json + 8 张拼图页，只跑 quick（粗读 → 核对 → 迁移） */

const JPG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64')
const PAGES = 8

function makeTask(root: string) {
  const dataDir = join(root, 'data')
  const dir = join(dataDir, 'assets', 'diag1')
  mkdirSync(join(dir, 'evidence'), { recursive: true })
  const pages = Array.from({ length: PAGES }, (_, k) => {
    const id = `p-overview-0${k + 1}`
    writeFileSync(join(dir, 'evidence', `${id}.jpg`), JPG)
    return { id, path: `evidence/${id}.jpg`, startMs: k * 1000, endMs: (k + 1) * 1000, samples: [{ atMs: k * 1000, wordIds: [] }, { atMs: k * 1000 + 500, wordIds: [] }] }
  })
  const s = {
    schemaVersion: 2, tool: 'analyze.video', createdAt: new Date().toISOString(),
    source: { path: 'x.mp4', durationMs: PAGES * 1000, width: 1080, height: 1920, aspect: '9:16', fps: 30, hasAudio: false, sizeBytes: 1 },
    shots: [{ id: 's1', startMs: 0, endMs: PAGES * 1000 }],
    speech: { status: 'skipped', segments: [], words: [], wordLevel: 'none' },
    subtitles: [], transcript: '', timeline: [],
    metrics: { shotCount: 1, avgShotMs: PAGES * 1000, cutsInHook: 0, charsPerSecond: null, speechChars: 0, hookSpeech: '' },
    evidence: { frames: [], grids: [], pages }, warnings: [],
  }
  writeFileSync(join(dir, 'structure.json'), JSON.stringify(s, null, 2))
  return { dataDir, dir }
}

const textOf = (req: LlmCallRequest) => {
  const first = req.messages.filter((m) => m.role === 'user')[0].content
  return typeof first === 'string' ? first : first.filter((p): p is Extract<LlmContentPart, { type: 'text' }> => p.type === 'text').map((p) => p.text).join('\n')
}
const imagesOf = (req: LlmCallRequest) => req.messages.flatMap((m) => (typeof m.content === 'string' ? [] : m.content)).filter((p) => p.type === 'image').length

/** 每个系统引用一张不同的拼图页（共 PAGES 张）；核对轮由 r4 回调决定 */
function fake(r4: (ids: string[]) => string | any[]) {
  const calls: { round: string; images: number }[] = []
  const llm = async (_f: string, req: LlmCallRequest) => {
    const t = textOf(req)
    let round: string
    let body: any
    if (/概览拼图/.test(t)) {
      round = 'r1'
      body = {
        format: { id: 'listicle', confidence: 0.8, why: '换色' }, thesis: '换色', hook: { mechanism: ['断言'], words: [], visual: '红', evidence: ['p-overview-01#1'] },
        arc: [{ phase: '全片', start: 0, end: PAGES, detail: false, why: 'x' }],
        systems: Array.from({ length: PAGES }, (_, k) => ({ id: `sys-${k + 1}`, kind: 'broll', role: '换色', behavior: `第 ${k + 1} 秒换色`, evidence: [`p-overview-0${k + 1}#1`] })),
        textMoments: [], pacingNote: '', openQuestions: [],
      }
    } else if (/之前得出的结论/.test(t)) {
      round = 'r4'
      const ids = [...t.matchAll(/^\[(c\d+)\]/gm)].map((m) => m[1])
      const v = r4(ids)
      if (typeof v === 'string') { calls.push({ round, images: imagesOf(req) }); return { content: v, provider: '假', model: 'fake' } }
      body = { verdicts: v }
    } else {
      round = 'r5'
      body = { transferable: ['换色节奏'], notTransferable: [], payoff: null, cta: null }
    }
    calls.push({ round, images: imagesOf(req) })
    return { content: '```json\n' + JSON.stringify(body) + '\n```', provider: '假', model: 'fake' }
  }
  return { llm, calls }
}

const ctxOf = (dataDir: string, llm: any): PluginContext => ({ dataDir, settings: {}, log() {}, progress() {}, cloud: async () => { throw new Error('不该走云端') }, llm })
const keepAll = (ids: string[]) => ids.map((id) => ({ id, verdict: 'keep', reason: '对得上' }))
const analysisOf = (r: { outputs: string[] }) => JSON.parse(readFileSync(r.outputs[0], 'utf8'))

test('核对分批：引用 8 张不同拼图页的结论全部被核对，不再因超出 6 张图而「未核对」', async () => {
  const root = mkdtempSync(join(tmpdir(), 'clone-diag-batch-'))
  const { dataDir, dir } = makeTask(root)
  const f = fake(keepAll)
  const r = await readClone({ taskId: 'diag1', depth: 'quick' }, ctxOf(dataDir, f.llm))
  const a = analysisOf(r)
  const r4 = f.calls.filter((c) => c.round === 'r4')
  assert.equal(r4.length, 2, '9 条结论引用 8 张页：第一批 6 张图、第二批 2 张图')
  assert.ok(r4.every((c) => c.images <= 6))
  assert.equal(a.checks.passed, 9)
  assert.equal(a.checks.unverified, 0)
  assert.equal(a.checks.reasons, undefined)
  for (const f1 of ['R1-overview', 'R4-verify-1', 'R4-verify-2', 'R4-claims', 'R5-transfer']) assert.ok(existsSync(join(dir, 'read-rounds', `${f1}.json`)), `${f1}.json 应落盘`)
  const claims = JSON.parse(readFileSync(join(dir, 'read-rounds', 'R4-claims.json'), 'utf8'))
  assert.equal(claims.length, 9)
  assert.ok(claims.every((c: any) => c.batch >= 1 && c.outcome === 'checked'))
  const rounds = JSON.parse(readFileSync(join(dir, 'read-rounds', 'R4-verify-1.json'), 'utf8'))
  assert.equal(rounds.ok, true)
  assert.equal(rounds.images, 6)
  assert.ok(rounds.pages.includes('p-overview-01'))
  assert.match(rounds.attempts[0].raw, /verdicts/)
})

test('核对没给某条结论 → unverifiable；对同一条自相矛盾 → conflict；都留在分析里并写进报告', async () => {
  const root = mkdtempSync(join(tmpdir(), 'clone-diag-reasons-'))
  const { dataDir } = makeTask(root)
  const f = fake((ids) => [
    ...ids.filter((id) => id !== 'c3').map((id) => ({ id, verdict: 'keep', reason: '对' })),
    { id: 'c2', verdict: 'drop', reason: '又说不对' },
  ])
  const r = await readClone({ taskId: 'diag1', depth: 'quick' }, ctxOf(dataDir, f.llm))
  const a = analysisOf(r)
  const byId = Object.fromEntries(a.systems.map((x: any) => [x.id, x]))
  // c1 是钩子，c2 = sys-1（keep + drop 自相矛盾），c3 = sys-2（回应里没有）
  assert.equal(byId['sys-1'].downgrade.code, 'conflict')
  assert.equal(byId['sys-2'].downgrade.code, 'unverifiable')
  assert.ok(['sys-1', 'sys-2'].every((id) => byId[id].confidence === 'unverified'))
  assert.equal(a.systems.length, PAGES, 'unverified 的结论不删')
  assert.equal(a.checks.reasons.conflict, 1)
  assert.equal(a.checks.reasons.unverifiable, 1)
  assert.equal(a.checks.unverified, 2)
  const md = readFileSync(r.path, 'utf8')
  assert.match(md, /降级原因：/)
  assert.match(md, /核对自相矛盾（conflict）/)
  assert.match(md, /核对没给结论（unverifiable）/)
})

test('核对整轮失败 → round-failed 计一次，条目带原因码，原始输出落盘', async () => {
  const root = mkdtempSync(join(tmpdir(), 'clone-diag-r4fail-'))
  const { dataDir, dir } = makeTask(root)
  const f = fake(() => '这不是 JSON，抱歉')
  const r = await readClone({ taskId: 'diag1', depth: 'quick' }, ctxOf(dataDir, f.llm))
  const a = analysisOf(r)
  assert.equal(a.checks.passed, 0)
  assert.equal(a.checks.reasons['round-failed'], 2, '两批核对各失败一次')
  assert.equal(a.checks.downgraded, 2)
  assert.ok(a.systems.every((x: any) => x.confidence === 'unverified' && x.downgrade.code === 'round-failed'))
  const d = JSON.parse(readFileSync(join(dir, 'read-rounds', 'R4-verify-1.json'), 'utf8'))
  assert.equal(d.ok, false)
  assert.equal(d.attempts.length, 2, '格式不对重试一次')
  assert.equal(d.attempts[0].raw, '这不是 JSON，抱歉')
  assert.ok(d.attempts[0].errors.length > 0)
})

const r2With = (event: Record<string, unknown>, openQuestions?: unknown) => ({
  events: [{ system: 'sys-1', kind: EVENT_KINDS[0], at: 1, serves: '提问钩子', evidence: ['p-overview-01#1'], ...event }],
  shots: [],
  ...(openQuestions === undefined ? {} : { openQuestions }),
})

test('细读归一化：events[].detail.text = null 视为缺省，事件与其它 detail 键保留', () => {
  const schema = r2Schema(EVENT_KINDS, FRAMINGS)
  const value = normalize(r2With({ detail: { text: null, color: '红色' }, word: null }), schema) as any
  assert.deepEqual(validate(value, schema), [])
  assert.equal(value.events.length, 1)
  assert.equal('text' in value.events[0].detail, false)
  assert.equal(value.events[0].detail.color, '红色')
  assert.equal('word' in value.events[0], false, '其它可选字段的 null 同样视为缺省')
})

test('细读归一化：openQuestions 字符串数组归一为 { q } 并通过校验', () => {
  const schema = r2Schema(EVENT_KINDS, FRAMINGS)
  const value = normalize(r2With({}, ['为什么先展示失败结果？']), schema) as any
  assert.deepEqual(value.openQuestions, [{ q: '为什么先展示失败结果？' }])
  assert.deepEqual(validate(value, schema), [])
})

test('细读重试：Expected \',\' or \']\' 截断错误触发更大 maxTokens', async () => {
  const root = mkdtempSync(join(tmpdir(), 'clone-diag-truncated-'))
  const { dataDir, dir } = makeTask(root)
  const f = fake(keepAll)
  const requests: LlmCallRequest[] = []
  let truncated = false
  const llm: PluginContext['llm'] = async (feature, req) => {
    requests.push(req)
    if (!truncated && /概览拼图/.test(textOf(req))) {
      truncated = true
      return { content: `{"events":[1${',2'.repeat(1200)}}`, provider: '假', model: 'fake' }
    }
    return f.llm(feature, req)
  }
  const r = await readClone({ taskId: 'diag1', depth: 'quick' }, ctxOf(dataDir, llm))
  const r1 = requests.filter((req) => /概览拼图/.test(textOf(req)))
  assert.equal(r1.length, 2)
  assert.ok(r1[1].maxTokens! > r1[0].maxTokens!, `${r1[0].maxTokens} → ${r1[1].maxTokens}`)
  assert.match(JSON.stringify(r1[1].messages), /JSON 被截断/)
  assert.ok(r.warnings.some((w) => /粗读轮撞长度上限.*放大输出预算/.test(w)))
  const d = JSON.parse(readFileSync(join(dir, 'read-rounds', 'R1-overview.json'), 'utf8'))
  assert.match(d.attempts[0].errors[0], /Expected ',' or ']'/)
})

test('细读归一化：events[] 缺 at 仍然失败', () => {
  const schema = r2Schema(EVENT_KINDS, FRAMINGS)
  const input = r2With({}) as any
  delete input.events[0].at
  const value = normalize(input, schema)
  assert.ok(validate(value, schema).some((e) => e === '$.events[0].at 缺失'))
})

async function truncationBudget(raw: string) {
  const root = mkdtempSync(join(tmpdir(), 'clone-diag-truncation-'))
  const { dataDir, dir } = makeTask(root)
  const f = fake(keepAll)
  const requests: LlmCallRequest[] = []
  let truncated = false
  const llm: PluginContext['llm'] = async (feature, req) => {
    requests.push(req)
    if (!truncated && /概览拼图/.test(textOf(req))) {
      truncated = true
      return { content: raw, provider: '假', model: 'fake' }
    }
    return f.llm(feature, req)
  }
  await readClone({ taskId: 'diag1', depth: 'quick' }, ctxOf(dataDir, llm))
  const r1 = requests.filter((req) => /概览拼图/.test(textOf(req)))
  const d = JSON.parse(readFileSync(join(dir, 'read-rounds', 'R1-overview.json'), 'utf8'))
  return { r1, d }
}

test("细读重试：Expected ',' or '}' after property value 触发放大预算", async () => {
  const { r1, d } = await truncationBudget('{"events":{"a":1 "b":2}}')
  assert.equal(r1.length, 2)
  assert.ok(r1[1].maxTokens! > r1[0].maxTokens!)
  assert.match(d.attempts[0].errors[0], /Expected ',' or '}' after property value/)
})

test('细读重试：Unexpected end of JSON input 触发放大预算', async () => {
  const { r1, d } = await truncationBudget('{"events":')
  assert.equal(r1.length, 2)
  assert.ok(r1[1].maxTokens! > r1[0].maxTokens!)
  assert.match(d.attempts[0].errors[0], /Unexpected end of JSON input/)
})

test('细读归一化：openQuestions 缺 q 时依次使用 question / text / title', () => {
  const schema = r2Schema(EVENT_KINDS, FRAMINGS)
  const value = normalize(r2With({}, [{ question: '问题 A' }, { text: '问题 B' }, { title: '问题 C' }]), schema) as any
  assert.deepEqual(value.openQuestions.map((q: any) => q.q), ['问题 A', '问题 B', '问题 C'])
  assert.deepEqual(validate(value, schema), [])
})
