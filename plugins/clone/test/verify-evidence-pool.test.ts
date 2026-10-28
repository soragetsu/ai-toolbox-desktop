import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { LlmCallRequest, LlmContentPart, PluginContext } from '@toolbox/plugin-sdk'
import { MAX_IMAGES_PER_CALL, MAX_VERIFY_BATCHES, planVerifyBatches, readClone, VERIFY_CLAIMS_PER_BATCH } from '../src/index'

/** 核对轮按证据页成组（TASK-VERIFY-EVIDENCE-POOL）：一批只放证据页 ⊆ 本批图的结论；无证据 / 超上限的如实记 no-evidence。quick 深度，不依赖 ffmpeg */

const JPG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64')
const PAGES = 6
const pid = (n: number) => `p-overview-0${n}`

function makeTask() {
  const root = mkdtempSync(join(tmpdir(), 'clone-verify-pool-'))
  const dataDir = join(root, 'data')
  const dir = join(dataDir, 'assets', 'vp1')
  mkdirSync(join(dir, 'evidence'), { recursive: true })
  const pages = Array.from({ length: PAGES }, (_, k) => {
    const id = pid(k + 1)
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

/** 一次核对请求：结论 id、每条结论引用的页、实际随请求发出的页 */
interface R4Call { ids: string[]; claimPages: Map<string, string[]>; sentPages: string[]; images: number }

/** 粗读：钩子证据 hookEv（空数组 = 无钩子结论）+ 每个系统的证据 sysEv[k]；核对全 keep */
function fake(hookEv: string[], sysEv: string[][]) {
  const r4Calls: R4Call[] = []
  const llm = async (_f: string, req: LlmCallRequest) => {
    const t = textOf(req)
    let body: any
    if (/概览拼图/.test(t)) {
      body = {
        format: { id: 'listicle', confidence: 0.8, why: '换色' }, thesis: '换色', hook: { mechanism: ['断言'], words: [], visual: '红', evidence: hookEv },
        arc: [{ phase: '全片', start: 0, end: PAGES, detail: false, why: 'x' }],
        systems: sysEv.map((evidence, k) => ({ id: `sys-${k + 1}`, kind: 'broll', role: '换色', behavior: `第 ${k + 1} 处换色`, evidence })),
        textMoments: [], pacingNote: '', openQuestions: [],
      }
    } else if (/之前得出的结论/.test(t)) {
      const claimPages = new Map<string, string[]>()
      for (const m of t.matchAll(/^\[(c\d+)\].*；证据：(.*)$/gm)) claimPages.set(m[1], [...new Set(m[2].split('、').map((x) => x.replace(/#\d+$/, '')).filter((x) => x.startsWith('p-')))])
      const sentPages = [...t.matchAll(/^拼图页 ([\w.-]+)：/gm)].map((m) => m[1])
      const ids = [...claimPages.keys()]
      r4Calls.push({ ids, claimPages, sentPages, images: imagesOf(req) })
      body = { verdicts: ids.map((id) => ({ id, verdict: 'keep', reason: '对得上' })) }
    } else {
      body = { transferable: ['换色节奏'], notTransferable: [], payoff: null, cta: null }
    }
    return { content: '```json\n' + JSON.stringify(body) + '\n```', provider: '假', model: 'fake' }
  }
  return { llm, r4Calls }
}

const ctxOf = (dataDir: string, llm: any): PluginContext => ({ dataDir, settings: {}, log() {}, progress() {}, cloud: async () => { throw new Error('不该走云端') }, llm })
const analysisOf = (r: { outputs: string[] }) => JSON.parse(readFileSync(r.outputs[0], 'utf8'))
const claimsOf = (dir: string) => JSON.parse(readFileSync(join(dir, 'read-rounds', 'R4-claims.json'), 'utf8')) as { id: string; batch: number | null; outcome: string | null; pages: string[]; skip?: { why: string; note: string; unsentPages?: string[] } }[]

/** 每次核对请求里，每条结论的证据页都在本批发出的图里 */
const assertSubset = (calls: R4Call[]) => {
  for (const [k, c] of calls.entries()) {
    for (const [id, pages] of c.claimPages) for (const p of pages) assert.ok(c.sentPages.includes(p), `第 ${k + 1} 批 ${id} 的证据页 ${p} 不在本批图里（本批：${c.sentPages.join('、')}）`)
    assert.equal(c.images, c.sentPages.length)
    assert.ok(c.images <= MAX_IMAGES_PER_CALL)
  }
}

test('证据分散在 3 页：分成 ≥2 批，每批结论的证据页都在本批图里，跨页结论两页都带上', async () => {
  const { dataDir, dir } = makeTask()
  // 1 钩子 + 19 系统 = 20 条（每批 ≤10 条 → 必然 ≥2 批），证据轮流落在第 1 / 3 / 5 页；每第 4 个系统同时引用两页
  const spread = [1, 3, 5]
  const sysEv = Array.from({ length: 19 }, (_, k) => (k % 4 === 3 ? [`${pid(spread[k % 3])}#1`, `${pid(spread[(k + 1) % 3])}#2`] : [`${pid(spread[k % 3])}#${(k % 2) + 1}`]))
  const f = fake([`${pid(1)}#1`], sysEv)
  const a = analysisOf(await readClone({ taskId: 'vp1', depth: 'quick' }, ctxOf(dataDir, f.llm)))
  assert.ok(f.r4Calls.length >= 2, `应 ≥2 批，实际 ${f.r4Calls.length}`)
  assert.ok(f.r4Calls.every((c) => c.ids.length <= VERIFY_CLAIMS_PER_BATCH))
  assertSubset(f.r4Calls)
  assert.ok(f.r4Calls.every((c) => c.images <= 3), '只带这批结论引用的页，不凑满 6 张')
  assert.equal(new Set(f.r4Calls.flatMap((c) => c.ids)).size, 20, '每条结论恰好核对一次')
  assert.equal(a.checks.passed, 20)
  assert.equal(a.checks.unverified, 0)
  assert.equal(a.checks.reasons?.['no-evidence'], undefined)
  for (const c of claimsOf(dir)) assert.ok(c.batch !== null && c.pages.length >= 1 && !c.skip, c.id)
})

test('3 条结论无可核对证据：不发核对请求，直接记 no-evidence: 3，R4-claims 写明原因', async () => {
  const { dataDir, dir } = makeTask()
  // 只引用镜头 id（合法证据，但不是图也不是字 → 核对轮没东西可看）；钩子无证据 → 不生成钩子结论（旧行为）
  const f = fake([], [['s1'], ['s1'], ['s1']])
  const a = analysisOf(await readClone({ taskId: 'vp1', depth: 'quick' }, ctxOf(dataDir, f.llm)))
  assert.equal(f.r4Calls.length, 0, '不应发核对请求')
  assert.equal(a.checks.reasons['no-evidence'], 3)
  assert.equal(a.checks.unverified, 3)
  assert.equal(a.checks.passed, 0)
  const claims = claimsOf(dir)
  assert.equal(claims.length, 3)
  for (const c of claims) {
    assert.equal(c.batch, null)
    assert.equal(c.outcome, 'no-evidence')
    assert.equal(c.skip?.why, 'no-evidence')
    assert.match(c.skip!.note, /没有可核对的证据/)
  }
  assert.ok(a.systems.every((x: any) => x.downgrade?.code === 'no-evidence' && /没有可核对的证据/.test(x.downgrade.note)))
})

test('同一批结论证据页一致：只带 1 页，不为凑页数多塞图', async () => {
  const { dataDir } = makeTask()
  const f = fake([`${pid(3)}#1`], Array.from({ length: 9 }, (_, k) => [`${pid(3)}#${(k % 2) + 1}`]))
  const a = analysisOf(await readClone({ taskId: 'vp1', depth: 'quick' }, ctxOf(dataDir, f.llm)))
  assert.equal(f.r4Calls.length, 1)
  assert.equal(f.r4Calls[0].ids.length, 10)
  assert.equal(f.r4Calls[0].images, 1)
  assert.deepEqual(f.r4Calls[0].sentPages, [pid(3)])
  assert.equal(a.checks.passed, 10)
})

test('结论数 > 批数 × 每批上限：排满后超出的如实记 no-evidence（over-limit），不静默丢', async () => {
  const { dataDir, dir } = makeTask()
  const total = MAX_VERIFY_BATCHES * VERIFY_CLAIMS_PER_BATCH + 10 // 90 条
  const f = fake([`${pid(1)}#1`], Array.from({ length: total - 1 }, (_, k) => [`${pid((k % PAGES) + 1)}#1`]))
  const a = analysisOf(await readClone({ taskId: 'vp1', depth: 'quick' }, ctxOf(dataDir, f.llm)))
  assert.equal(f.r4Calls.length, MAX_VERIFY_BATCHES)
  assertSubset(f.r4Calls)
  const cap = MAX_VERIFY_BATCHES * VERIFY_CLAIMS_PER_BATCH
  assert.equal(new Set(f.r4Calls.flatMap((c) => c.ids)).size, cap)
  assert.equal(a.checks.passed, cap)
  assert.equal(a.checks.unverified, 10)
  assert.equal(a.checks.reasons['no-evidence'], 10)
  const claims = claimsOf(dir)
  assert.equal(claims.length, total, '每条都在 R4-claims 里，没有被截掉')
  const over = claims.filter((c) => c.batch === null)
  assert.equal(over.length, 10)
  for (const c of over) {
    assert.equal(c.outcome, 'no-evidence')
    assert.equal(c.skip?.why, 'over-limit')
    assert.match(c.skip!.note, /超出核对上限/)
    assert.ok(Array.isArray(c.skip!.unsentPages))
  }
})

test('planVerifyBatches：同页聚批、证据跨页超 6 张单独记原因、顺序确定', () => {
  const claims = [
    { id: 'c1', pages: ['a'], checkable: true },
    { id: 'c2', pages: ['b'], checkable: true },
    { id: 'c3', pages: ['a'], checkable: true },
    { id: 'c4', pages: ['a', 'b', 'c', 'd', 'e', 'f', 'g'], checkable: true },
    { id: 'c5', pages: [], checkable: true }, // 只引用字：不需要图，随便哪批都行
    { id: 'c6', pages: [], checkable: false },
  ]
  const p = planVerifyBatches(claims)
  assert.deepEqual(p.batches, [{ ids: ['c1', 'c3', 'c5', 'c2'], images: ['a', 'b'] }])
  assert.equal(p.skipped.get('c4')?.why, 'pages-over-call')
  assert.equal(p.skipped.get('c6')?.why, 'no-evidence')
  assert.deepEqual(planVerifyBatches(claims), p, '同输入同结果')
})
