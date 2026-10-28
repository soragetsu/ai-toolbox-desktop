import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { LlmCallRequest, LlmContentPart, PluginContext } from '@toolbox/plugin-sdk'
import { readBudget, readClone, VERIFY_CLAIMS_PER_BATCH } from '../src/index'

/** 核对轮（R4）按结论数分批 + 批内预算（TASK-VERIFY-BATCHING）：quick 深度，不依赖 ffmpeg */

const JPG = Buffer.from('/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=', 'base64')
const PAGES = 6

function makeTask() {
  const root = mkdtempSync(join(tmpdir(), 'clone-verify-batch-'))
  const dataDir = join(root, 'data')
  const dir = join(dataDir, 'assets', 'vb1')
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

interface R4Call { ids: string[]; images: number; maxTokens: number }

/**
 * 粗读给出 1 条钩子 + nSystems 个系统（全部落在同 6 张拼图页里，即旧逻辑会一次塞进同一批）；
 * 核对轮由 r4 决定：返回字符串 = 原样作为模型输出（用来造格式失败）
 */
function fake(nSystems: number, behavior: (k: number) => string, r4: (ids: string[]) => string | any[]) {
  const r4Calls: R4Call[] = []
  const llm = async (_f: string, req: LlmCallRequest) => {
    const t = textOf(req)
    let body: any
    if (/概览拼图/.test(t)) {
      body = {
        format: { id: 'listicle', confidence: 0.8, why: '换色' }, thesis: '换色', hook: { mechanism: ['断言'], words: [], visual: '红', evidence: ['p-overview-01#1'] },
        arc: [{ phase: '全片', start: 0, end: PAGES, detail: false, why: 'x' }],
        systems: Array.from({ length: nSystems }, (_, k) => ({ id: `sys-${k + 1}`, kind: 'broll', role: '换色', behavior: behavior(k), evidence: [`p-overview-0${(k % PAGES) + 1}#1`] })),
        textMoments: [], pacingNote: '', openQuestions: [],
      }
    } else if (/之前得出的结论/.test(t)) {
      const ids = [...t.matchAll(/^\[(c\d+)\]/gm)].map((m) => m[1])
      r4Calls.push({ ids, images: imagesOf(req), maxTokens: req.maxTokens! })
      const v = r4(ids)
      if (typeof v === 'string') return { content: v, provider: '假', model: 'fake' }
      body = { verdicts: v }
    } else {
      body = { transferable: ['换色节奏'], notTransferable: [], payoff: null, cta: null }
    }
    return { content: '```json\n' + JSON.stringify(body) + '\n```', provider: '假', model: 'fake' }
  }
  return { llm, r4Calls }
}

const ctxOf = (dataDir: string, llm: any): PluginContext => ({ dataDir, settings: {}, log() {}, progress() {}, cloud: async () => { throw new Error('不该走云端') }, llm })
const keepAll = (ids: string[]) => ids.map((id) => ({ id, verdict: 'keep', reason: '对得上' }))
const analysisOf = (r: { outputs: string[] }) => JSON.parse(readFileSync(r.outputs[0], 'utf8'))
const claimsOf = (dir: string) => JSON.parse(readFileSync(join(dir, 'read-rounds', 'R4-claims.json'), 'utf8')) as { id: string; batch: number | null; outcome: string | null }[]
const short = (k: number) => `第 ${k + 1} 秒换色`

test('核对分批：40 条结论都落在 6 张图里也拆成 ≥4 批、每批 ≤10 条，R4-claims.json 记批号', async () => {
  const { dataDir, dir } = makeTask()
  const f = fake(39, short, keepAll) // 1 钩子 + 39 系统 = 40 条（CLAIM_LIMIT）
  const a = analysisOf(await readClone({ taskId: 'vb1', depth: 'quick' }, ctxOf(dataDir, f.llm)))
  assert.ok(f.r4Calls.length >= 4, `应至少 4 批，实际 ${f.r4Calls.length}`)
  assert.ok(f.r4Calls.every((c) => c.ids.length <= VERIFY_CLAIMS_PER_BATCH && c.ids.length > 0))
  assert.ok(f.r4Calls.every((c) => c.images <= 6))
  assert.equal(new Set(f.r4Calls.flatMap((c) => c.ids)).size, 40, '每条结论恰好核对一次')
  assert.equal(a.checks.passed, 40)
  assert.equal(a.checks.unverified, 0)
  const claims = claimsOf(dir)
  assert.equal(claims.length, 40)
  f.r4Calls.forEach((c, k) => {
    for (const id of c.ids) assert.equal(claims.find((x) => x.id === id)!.batch, k + 1, `${id} 应记在第 ${k + 1} 批`)
  })
})

test('核对批内预算：单批结论字符多 → maxTokens 明显大于只按图数算的基础值', async () => {
  const runWith = async (behavior: (k: number) => string) => {
    const { dataDir } = makeTask()
    const f = fake(9, behavior, keepAll) // 10 条，1 批
    await readClone({ taskId: 'vb1', depth: 'quick' }, ctxOf(dataDir, f.llm))
    assert.equal(f.r4Calls.length, 1)
    return f.r4Calls[0]
  }
  const small = await runWith(short)
  const big = await runWith((k) => `第 ${k + 1} 秒换色：${'画面从冷色调切到暖色调，主体位置不变，'.repeat(20)}`.slice(0, 390))
  const base = readBudget({ images: big.images })
  assert.ok(big.maxTokens >= base + 1500, `字符多的批应明显大于基础值：${big.maxTokens} vs ${base}`)
  assert.ok(big.maxTokens > small.maxTokens + 1000, `${small.maxTokens} → ${big.maxTokens}`)
  assert.ok(small.maxTokens >= base && small.maxTokens < base + 1000, '短结论的批只比基础值略大')
})

test('核对一批失败：只影响本批（round-failed），其它批照常核对通过', async () => {
  const { dataDir, dir } = makeTask()
  // 第 2 批（含 c11）两次都回非 JSON，其它批全 keep
  const f = fake(39, short, (ids) => (ids.includes('c11') ? '这不是 JSON，抱歉' : keepAll(ids)))
  const r = await readClone({ taskId: 'vb1', depth: 'quick' }, ctxOf(dataDir, f.llm))
  const a = analysisOf(r)
  const failed = f.r4Calls.filter((c) => c.ids.includes('c11'))
  assert.equal(failed.length, 2, '失败批按原机制重试一次')
  const failedIds = new Set(failed[0].ids)
  assert.ok(f.r4Calls.filter((c) => !c.ids.includes('c11')).length >= 3, '失败批之后的批仍继续发')
  assert.equal(a.checks.passed, 40 - failedIds.size)
  assert.equal(a.checks.unverified, failedIds.size)
  assert.equal(a.checks.reasons['round-failed'], 1, '整轮失败只计一次，且只计失败的那一批')
  assert.equal(a.checks.downgraded, 1)
  for (const c of claimsOf(dir)) assert.equal(c.outcome, failedIds.has(c.id) ? 'round-failed' : 'checked', c.id)
  assert.ok(r.warnings.some((w) => /核对第 2 批失败.*其它批照常/.test(w)))
})

test('核对不无谓拆：结论 ≤10 条仍只发 1 批，全部记第 1 批', async () => {
  const { dataDir, dir } = makeTask()
  const f = fake(9, short, keepAll) // 10 条
  const a = analysisOf(await readClone({ taskId: 'vb1', depth: 'quick' }, ctxOf(dataDir, f.llm)))
  assert.equal(f.r4Calls.length, 1)
  assert.equal(f.r4Calls[0].ids.length, 10)
  assert.equal(a.checks.passed, 10)
  const claims = claimsOf(dir)
  assert.equal(claims.length, 10)
  assert.ok(claims.every((c) => c.batch === 1))
})
