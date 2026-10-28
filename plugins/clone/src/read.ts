import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'
import type { LlmCallRequest, LlmContentPart, PluginContext } from '@toolbox/plugin-sdk'
import { makeTiles, type Structure } from '@toolbox/plugin-analyze'
import { EvidenceIndex } from './evidence'
import { EVENT_KINDS, FORMAT_CUSTOM, FORMAT_IDS, FRAMINGS, SYSTEM_KINDS, TEXT_ROLES } from './formats'
import {
  PROMPT_VERSION, R1_SHAPE, R2_SHAPE, R3_PROMPT, R3_SHAPE, R4_PROMPT, R4_SHAPE, R5_PROMPT, R5_SHAPE, SYSTEM_PROMPT,
  r1Prompt, r2Prompt, retryPrompt, shapeHint, vocabForPrompt,
} from './prompts'
import { REPORT_FILE, renderReport } from './report'
import { R4_SCHEMA, R5_SCHEMA, extractJson, isJsonTruncationError, normalize, r1Schema, r2Schema, r3Schema, validate, type Schema } from './schema'
import { isLengthLimitError } from './script'
import type { Analysis, Confidence, Downgrade, DowngradeCode, OnScreenText, OpenQuestion, Timeline, TimelineEvent, TimelineSection } from './types'

export const VISION_FEATURE = 'clone.vision'
export const CACHE_FILE = 'clone-read.json'
/** 每一轮的原始输出 / 校验错误落盘目录（任务目录下），出问题时直接看 */
export const ROUNDS_DIR = 'read-rounds'
/** 核对轮最多分几批（每批 ≤ MAX_IMAGES_PER_CALL 张图、≤ VERIFY_CLAIMS_PER_BATCH 条结论）：40 条通常 4 批，图分散时最多 8 批 */
export const MAX_VERIFY_BATCHES = 8
/** 核对轮每批最多几条结论：40 条 + 6 张图塞一批时实测正文前就撞长度上限、整批 round-failed（TASK-VERIFY-BATCHING） */
export const VERIFY_CLAIMS_PER_BATCH = 10
/**
 * 一次读片最多核对多少条结论 = 批数上限 × 每批条数（TASK-VERIFY-EVIDENCE-POOL）：
 * 旧值 40 时 84 条的片子有 44 条直接因「超出上限」记 no-evidence；放到 8 批 × 10 条 = 80，超出的仍如实记 no-evidence
 */
export const CLAIM_LIMIT = MAX_VERIFY_BATCHES * VERIFY_CLAIMS_PER_BATCH
/** 每次请求最多几张图（C1-C2-BRIEF §4.2：R4 ≤ 6，单段细读 2–3） */
export const MAX_IMAGES_PER_CALL = 6
export const MAX_SECTIONS = 6
export const MAX_WORDS_IN_PROMPT = 1500
export const READ_MIN_TOKENS = 4096
export const READ_MAX_TOKENS = 16384

/** 读图一轮的输出预算：每 2 个输入字符经验性预留 1 token；长度重试时基础与文本余量一起翻倍，每图另留 120 token，封顶 16k */
export function readBudget(o: { images?: number; attempt?: number; textChars?: number } = {}): number {
  const images = Math.max(0, Math.floor(Number(o.images) || 0))
  const attempt = Math.max(0, Math.floor(Number(o.attempt) || 0))
  const textChars = Math.max(0, Math.floor(Number(o.textChars) || 0))
  const headroom = (READ_MIN_TOKENS + Math.ceil(textChars / 2)) * 2 ** attempt
  return Math.min(READ_MAX_TOKENS, headroom + images * 120)
}

export interface ReadInput {
  /** analyze.video 返回的 taskId（推荐：细读 / 读字时能现场出新拼图） */
  taskId?: string
  /** 或 structure.json 路径（不在 dataDir/assets 下时只能用已有拼图） */
  structurePath?: string
  /** quick = 粗读 + 核对 + 迁移；full（默认）= 粗读 → 细读 → 读字 → 核对 → 迁移 */
  depth?: 'quick' | 'full'
  /** 不用缓存，重新读 */
  force?: boolean
}

export interface ReadResult {
  /** 拆片报告.md（办公室挂成步骤产出） */
  path: string
  outputs: string[]
  dir: string
  taskId?: string
  cached: boolean
  calls: number
  images: number
  provider?: string
  model?: string
  summary: { format: string; thesis: string; hook: string[]; sections: number; events: number; texts: number; checks: Analysis['checks']; openQuestions: number }
  warnings: string[]
}

const safeId = (s: unknown) => (typeof s === 'string' && /^[\w-]{1,64}$/.test(s) ? s : '')
const msOf = (sec: unknown, max: number) => {
  const n = Number(sec)
  return Number.isFinite(n) ? Math.max(0, Math.min(max, Math.round(n * 1000))) : undefined
}
/** 模型给的秒数明显落在片外（留 0.5 秒容差） */
const outOfRange = (sec: unknown, durationMs: number) => {
  const n = Number(sec)
  return sec !== undefined && sec !== null && Number.isFinite(n) && (n < 0 || n * 1000 > durationMs + 500)
}
const clockS = (ms: number) => `${(ms / 1000).toFixed(2)}s`
const str = (v: unknown, max = 400) => (typeof v === 'string' ? v.trim().slice(0, max) : '')

/** 「拆片 · 读图」当前选择的指纹（进缓存键）：与主进程 resolveLlmSelection 同规则，不跟随统一模型 */
export function visionSelectionKey(settings: Record<string, any>) {
  const sel = settings?.llmFeatures?.[VISION_FEATURE]
  const providers: any[] = Array.isArray(settings?.llmProviders) ? settings.llmProviders : []
  const p = sel?.providerId && sel.providerId !== 'cloud' ? providers.find((x) => x.id === sel.providerId) : undefined
  return p ? `own:${p.id}:${sel.model || p.defaultModel || p.models?.[0] || ''}` : 'cloud'
}
export const visionRoute = (settings: Record<string, any>) => (visionSelectionKey(settings) === 'cloud' ? 'cloud' : 'own')

/** 按结论数与引用页数估计 R4 批数（每批 ≤ 10 条结论、≤ 6 张图；一条结论至少占一页，页数按 min(结论, 页) 计）；0 结论或 0 可用页时不核对 */
export function verifyBatches(claims: number, pages: number): number {
  const nClaims = Math.max(0, Math.floor(Number(claims) || 0))
  const nPages = Math.max(0, Math.floor(Number(pages) || 0))
  if (!nClaims || !nPages) return 0
  return Math.min(MAX_VERIFY_BATCHES, Math.max(1, Math.ceil(nClaims / VERIFY_CLAIMS_PER_BATCH), Math.ceil(Math.min(nClaims, nPages) / MAX_IMAGES_PER_CALL)))
}

/** 正常流程的调用区间：R1 / R5 各 1 次，R2 最多 6 段，R3 最多 1 次，R4 按结论数分 0–8 批（每批 ≤ 10 条）；失败重试另计 */
export const expectedCalls = (depth: 'quick' | 'full'): { min: number; max: number } => {
  const base = 2
  const verifyMax = verifyBatches(CLAIM_LIMIT, MAX_IMAGES_PER_CALL) // 按上限报价：80 条结论 / 每批 10 条 → 8 批
  return depth === 'quick'
    ? { min: base, max: base + verifyMax }
    : { min: base, max: base + MAX_SECTIONS + 1 + verifyMax }
}
export const expectedImages = (depth: 'quick' | 'full') => (depth === 'quick' ? 8 : 26)

interface Locate { dir: string; taskId?: string; structurePath: string }

function locate(i: ReadInput, dataDir: string): Locate {
  const id = safeId(i?.taskId)
  if (id) return { dir: join(dataDir, 'assets', id), taskId: id, structurePath: join(dataDir, 'assets', id, 'structure.json') }
  const p = typeof i?.structurePath === 'string' ? i.structurePath.trim() : ''
  if (!p) throw new Error('请提供 analyze.video 返回的 taskId（或 structure.json 路径）')
  const dir = dirname(resolve(p))
  const inAssets = resolve(dirname(dir)) === resolve(dataDir, 'assets')
  return { dir, taskId: inAssets ? safeId(basename(dir)) || undefined : undefined, structurePath: resolve(p) }
}

type Ask<T> = { ok: true; value: T } | { ok: false; error: string }

class Reader {
  calls = 0
  images = 0
  provider?: string
  model?: string
  warnings: string[] = []
  checks: Analysis['checks'] = { passed: 0, dropped: 0, downgraded: 0, unverified: 0 }
  reasons: Partial<Record<DowngradeCode, number>> = {}
  openQuestions: OpenQuestion[] = []
  ev: EvidenceIndex
  durationMs: number
  lastLengthRetryBudget = 0

  constructor(readonly ctx: PluginContext, readonly loc: Locate, readonly s: Structure, readonly progressId: string) {
    this.ev = new EvidenceIndex(loc.dir, s)
    this.durationMs = s.source.durationMs
  }

  /** 阶段计数：note 里一并带上「细读 3/5 段 · 核对 4/8 批」 */
  stage: { r2?: [number, number]; r4?: [number, number] } = {}

  /** 上报阶段 note（不报百分比：步数不可知）；失败只 warn，不影响读片 */
  progress(v: number, note: string) {
    try {
      const parts = [note]
      const { r2, r4 } = this.stage
      if (r2 && !/^细读/.test(note)) parts.push(`细读 ${r2[0]}/${r2[1]} 段`)
      if (r4 && !/^核对/.test(note)) parts.push(`核对 ${r4[0]}/${r4[1]} 批`)
      this.ctx.progress(this.progressId, Math.min(0.99, v), parts.join(' · '))
    } catch (e) {
      console.warn('[clone.read] 阶段上报失败（已忽略）：', e)
    }
  }

  async image(rel: string): Promise<LlmContentPart> {
    const data = (await readFile(join(this.loc.dir, rel))).toString('base64')
    return { type: 'image', mime: /\.png$/i.test(rel) ? 'image/png' : 'image/jpeg', data }
  }

  /** 一页一个说明 + 图（标出页 id，模型据此写证据 id） */
  async pageParts(pageIds: string[]): Promise<LlmContentPart[]> {
    const out: LlmContentPart[] = []
    for (const id of pageIds.slice(0, MAX_IMAGES_PER_CALL)) {
      const p = this.ev.pages.get(id)
      const path = p?.path ?? id
      if (!existsSync(join(this.loc.dir, path))) continue
      out.push({ type: 'text', text: p ? `拼图页 ${p.id}（${clockS(p.startMs)}–${clockS(p.endMs)}，格号 1–${p.cells.length}）：` : `证据 ${id}：` })
      out.push(await this.image(path))
    }
    return out
  }

  private async llm(req: LlmCallRequest) {
    if (this.ctx.llm) return this.ctx.llm(VISION_FEATURE, req)
    // 旧宿主没有 ctx.llm：走云端中转（OpenAI 兼容数组 content）
    const messages = req.messages.map((m) => ({ role: m.role, content: typeof m.content === 'string' ? m.content : m.content.map((p) => (p.type === 'text' ? { type: 'text', text: p.text } : { type: 'image_url', image_url: { url: `data:${p.mime};base64,${p.data}` } })) }))
    const r = await this.ctx.cloud('/v1/llm/chat', { model: 'deepseek-flash', messages, temperature: req.temperature, max_tokens: req.maxTokens })
    return { content: String(r?.choices?.[0]?.message?.content ?? ''), provider: '官方云端', model: 'deepseek-flash' }
  }

  /** 一轮结构化问答：普通格式失败重试一次；R2 长度失败最多放大两轮；配额用尽向上抛 */
  async ask<T>(round: string, user: LlmContentPart[], schema: Schema, tag: string, check?: (v: any) => string[], budgetChars?: number): Promise<Ask<T>> {
    const nImg = user.filter((p) => p.type === 'image').length
    const isR2 = tag.startsWith('R2-')
    const maxAttempts = isR2 ? 3 : 2
    const textChars = budgetChars ?? (isR2 ? user.reduce((n, p) => n + (p.type === 'text' ? p.text.length : 0), 0) : 0)
    const pagesUsed = user.flatMap((p) => (p.type === 'text' ? [...p.text.matchAll(/^拼图页 ([\w.-]+)/gm)].map((m) => m[1]) : []))
    const trace: { attempt: number; maxTokens: number; raw?: string; errors?: string[]; callError?: string }[] = []
    const fin = async (res: Ask<T>): Promise<Ask<T>> => {
      await this.dump(tag, { round, images: nImg, pages: pagesUsed, ok: res.ok, ...(res.ok ? { value: res.value } : { error: res.error }), attempts: trace })
      return res
    }
    const messages: LlmCallRequest['messages'] = [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: user }]
    let budget = readBudget({ images: nImg, textChars })
    let lastErr = ''
    this.lastLengthRetryBudget = 0
    const growBudget = (attempt: number, raw?: string) => {
      budget = readBudget({ images: nImg, attempt, textChars })
      this.lastLengthRetryBudget = budget
      if (raw !== undefined) messages.push({ role: 'assistant', content: raw })
      messages.push({ role: 'user', content: raw === undefined ? '上一次在正文前就撞到输出长度上限。这次不要写任何思考过程，直接输出完整的 JSON 本体。' : '上一次输出的 JSON 被截断。这次不要写任何思考过程，直接输出完整的 JSON 本体。' })
      this.warnings.push(`${round}轮撞长度上限，已放大输出预算到 ${budget}（maxTokens=${budget}）重试一次`)
    }
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      this.calls++
      this.images += nImg
      let text: string
      try {
        trace.push({ attempt, maxTokens: budget })
        const r = await this.llm({ messages, temperature: 0.2, maxTokens: budget })
        this.provider = r.provider
        this.model = r.model
        text = r.content
        trace[trace.length - 1].raw = String(text).slice(0, 20000)
      } catch (e: any) {
        const msg = String(e?.message ?? e)
        trace[trace.length - 1].callError = msg.slice(0, 500)
        if (isLengthLimitError(msg)) {
          if (attempt < maxAttempts - 1) {
            growBudget(attempt + 1)
            continue
          }
          return fin({ ok: false, error: `${round}调用失败${isR2 ? `（最近一次 maxTokens=${budget}）` : ''}：${msg.slice(0, 200)}` })
        }
        if (/\b429\b|rate.?limit|配额|额度/.test(msg)) { await fin({ ok: false, error: msg.slice(0, 200) }); throw new Error(msg) } // 服务端节流：不重试，直接上抛
        return fin({ ok: false, error: `${round}调用失败：${msg.slice(0, 200)}` })
      }
      let errors: string[]
      let value: any
      try {
        value = normalize(extractJson(text), schema, () => { this.checks.dropped++ })
        errors = validate(value, schema)
        if (!errors.length && check) errors = check(value)
      } catch (e: any) {
        const msg = String(e?.message ?? e)
        errors = [msg]
        if (attempt < maxAttempts - 1 && isJsonTruncationError(msg)) {
          trace[trace.length - 1].errors = errors
          growBudget(attempt + 1, String(text).slice(0, 8000))
          continue
        }
      }
      trace[trace.length - 1].errors = errors.slice(0, 10)
      if (!errors.length) return fin({ ok: true, value })
      lastErr = errors.slice(0, 3).join('；')
      if (attempt >= 1) break
      messages.push({ role: 'assistant', content: String(text).slice(0, 8000) }, { role: 'user', content: retryPrompt(errors) })
    }
    return fin({ ok: false, error: `${round}输出${trace.length === 2 ? '两' : trace.length}次都不符合格式：${lastErr}` })
  }

  /** 最佳努力落盘到 <任务目录>/read-rounds/<name>.json；写失败不影响读片 */
  async dump(name: string, data: unknown) {
    try {
      const dir = join(this.loc.dir, ROUNDS_DIR)
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, `${name}.json`), JSON.stringify(data, null, 2), 'utf8')
    } catch { /* 诊断文件，写不了就算了 */ }
  }

  /** 单条结论的降级：记一次原因码，返回要写到条目上的 downgrade 字段 */
  reason(code: DowngradeCode, note: string): Downgrade {
    this.reasons[code] = (this.reasons[code] ?? 0) + 1
    return { code, note }
  }

  /** 整轮没出结果：计一次降级（原因码 round-failed），问题进报告的待确认项 */
  downgrade(note: string, atMs?: number) {
    this.checks.downgraded++
    this.reason('round-failed', note)
    this.warnings.push(note)
    this.openQuestions.push({ q: note, ...(atMs !== undefined ? { atMs } : {}) })
  }

  // ---------- 文本素材 ----------

  transcript(fromMs = 0, toMs = Infinity) {
    const ws = this.s.speech.words.filter((w) => w.startMs >= fromMs - 1 && w.startMs < toMs)
    if (!ws.length) return this.s.speech.status === 'ok' ? '（这段没有口播）' : `（没有逐字转写：${this.s.speech.note ?? this.s.speech.status}）`
    const cut = ws.slice(0, MAX_WORDS_IN_PROMPT)
    const lines: string[] = []
    let seg = ''
    let line: string[] = []
    for (const w of cut) {
      if (w.seg !== seg) {
        if (line.length) lines.push(line.join(' '))
        seg = w.seg
        const g = this.s.speech.segments.find((x) => x.id === w.seg)
        line = [`${w.seg}[${g ? `${clockS(g.startMs)}–${clockS(g.endMs)}` : ''}]`]
      }
      line.push(`${w.id}${w.text}@${(w.startMs / 1000).toFixed(2)}${w.approx ? '≈' : ''}`)
    }
    if (line.length) lines.push(line.join(' '))
    if (ws.length > cut.length) lines.push(`（后面还有 ${ws.length - cut.length} 个字未列出）`)
    return lines.join('\n')
  }

  shotList(fromMs = 0, toMs = Infinity) {
    return this.s.shots.filter((x) => x.endMs > fromMs && x.startMs < toMs).map((x) => `${x.id} ${clockS(x.startMs)}–${clockS(x.endMs)}`).join('；')
  }

  /** 检查 words 区间：返回有效的 [起, 止] 词 id */
  wordSpan(ids: unknown): string[] {
    if (!Array.isArray(ids)) return []
    const ok = ids.filter((x) => this.ev.hasWord(x)) as string[]
    if (!ok.length) return []
    return ok.length === 1 ? [ok[0]] : [ok[0], ok[ok.length - 1]]
  }

  wordsIn(fromMs: number, toMs: number) {
    const ws = this.s.speech.words.filter((w) => w.startMs >= fromMs && w.startMs < toMs)
    return ws.length ? (ws.length === 1 ? [ws[0].id] : [ws[0].id, ws[ws.length - 1].id]) : []
  }

  /** 渲染一组新拼图（需要 taskId）；失败记警告返回空 */
  async tiles(input: Record<string, unknown>): Promise<string[]> {
    if (!this.loc.taskId) return []
    try {
      const r = await makeTiles({ taskId: this.loc.taskId, ...input } as any, this.ctx)
      for (const p of r.pages) {
        const rel = relative(this.loc.dir, p.path).split('\\').join('/')
        this.ev.addPage({ id: p.id, path: rel, startMs: p.startMs, endMs: p.endMs, cells: p.samples.map((c) => ({ n: c.n, atMs: c.atMs, wordIds: c.words.map((w) => w.id) })) })
      }
      this.warnings.push(...r.warnings)
      return r.pages.map((p) => p.id)
    } catch (e: any) {
      this.warnings.push(`出拼图失败：${String(e?.message ?? e).split('\n')[0]}`)
      return []
    }
  }
}

// ---------- 主流程 ----------

interface R1Out {
  format: { id: string; confidence: number; why: string; def?: string }
  thesis: string
  hook: { mechanism: string[]; words: string[]; visual: string; evidence: string[] }
  systems: { id: string; kind: string; role: string; behavior: string; evidence: string[] }[]
  arc: { phase: string; start: number; end: number; words?: string[]; detail?: boolean; why?: string }[]
  textMoments?: number[]
  pacingNote?: string
  openQuestions?: { q: string; at?: number | null; evidence?: string[] }[]
}

interface Section { id: string; phase: string; startMs: number; endMs: number; words: string[]; detail: boolean; pages: string[] }

export async function readClone(i: ReadInput, ctx: PluginContext): Promise<ReadResult> {
  const depth: 'quick' | 'full' = i?.depth === 'quick' ? 'quick' : 'full'
  const loc = locate(i, ctx.dataDir)
  let raw: string
  try {
    raw = await readFile(loc.structurePath, 'utf8')
  } catch {
    throw new Error(`找不到 structure.json：${loc.structurePath}。请先用 analyze.video 拆片`)
  }
  const s: Structure = JSON.parse(raw)
  if (!Array.isArray(s.speech?.words)) s.speech = { ...s.speech, words: [], segments: s.speech?.segments ?? [], wordLevel: 'none' } as any
  const key = createHash('sha256').update(raw).update(`\n${PROMPT_VERSION}\n${depth}\n${visionSelectionKey(ctx.settings)}`).digest('hex')
  const out = { analysis: join(loc.dir, 'analysis.json'), timeline: join(loc.dir, 'timeline.json'), report: join(loc.dir, REPORT_FILE), cache: join(loc.dir, CACHE_FILE) }

  // 缓存：同一 structure.json + 同模型 + 同提示词版本 + 同深度 → 直接返回上次结果
  if (!i?.force && existsSync(out.cache) && existsSync(out.analysis) && existsSync(out.timeline) && existsSync(out.report)) {
    try {
      const c = JSON.parse(await readFile(out.cache, 'utf8'))
      if (c?.key === key) {
        const a: Analysis = JSON.parse(await readFile(out.analysis, 'utf8'))
        const t: Timeline = JSON.parse(await readFile(out.timeline, 'utf8'))
        return result(loc, out, a, t, true, ['沿用上次的读片结果（同一视频、同一模型、同一版提示词）；要重读请传 force: true'])
      }
    } catch { /* 缓存坏了就重读 */ }
  }

  const progressId = `clone-read-${loc.taskId ?? basename(loc.dir)}`
  const r = new Reader(ctx, loc, s, progressId)
  const D = r.durationMs

  // R1 粗读
  r.progress(0.05, '粗读：全片概览拼图 + 逐字转写')
  let overview = [...r.ev.pages.values()].filter((p) => /^p-overview-/.test(p.id)).map((p) => p.id)
  if (!overview.length) overview = await r.tiles({})
  if (!overview.length) overview = [...r.ev.pages.keys()].slice(0, 4)
  if (!overview.length) throw new Error('没有可读的拼图页：请用 analyze.video 重新拆片（tiles 不要设为 false）')
  const metrics = { durationSec: +(D / 1000).toFixed(2), aspect: s.source.aspect, ...s.metrics, wordLevel: s.speech.wordLevel }
  const r1User: LlmContentPart[] = [
    { type: 'text', text: [r1Prompt(Math.min(overview.length, 4)), '', vocabForPrompt(), '', `指标：${JSON.stringify(metrics)}`, `镜头：${r.shotList()}`, '逐字转写（字 id + 字 + @起始秒）：', r.transcript(), '', shapeHint(R1_SHAPE)].join('\n') },
    ...(await r.pageParts(overview.slice(0, 4))),
  ]
  const r1 = await r.ask<R1Out>('粗读', r1User, r1Schema(FORMAT_IDS, SYSTEM_KINDS), 'R1-overview')
  if (!r1.ok && r.calls <= 2 && /调用失败/.test(r1.error)) {
    if (r.lastLengthRetryBudget) {
      throw new Error(`${r1.error}。已自动放大输出预算重试过一次（最近一次 maxTokens=${r.lastLengthRetryBudget}）。下一步：在 设置 → 模型 →「拆片 · 读图」换一个非推理模型（或用自选提供方里支持图片的模型），或调大该提供方的「最大输出长度」；提供方已填写最大输出长度时会覆盖工具预算，需在提供方设置里调整`)
    }
    throw new Error(`${r1.error}。请确认 设置 → 模型 →「拆片 · 读图」选的模型支持图片输入（如 deepseek-flash、qwen-vl 系列、GPT-4o 系列）`)
  }
  const R1: R1Out = r1.ok ? r1.value : fallbackR1(s)
  if (!r1.ok) r.downgrade(`粗读未得出结构化结果，已按镜头 / 口播机械分段：${r1.error}`)
  r.progress(0.12, '粗读完成')

  const rawFmtId = typeof R1.format?.id === 'string' ? R1.format.id.trim() : ''
  const fmtId = rawFmtId.slice(0, 40).replace(/[^A-Za-z0-9一-鿿_-]/g, '')
  const fmtDef = str(R1.format?.def, 300)
  const fmtWhy = str(R1.format?.why, 300)
  for (const [name, raw, kept] of [['id', rawFmtId, fmtId], ['def', typeof R1.format?.def === 'string' ? R1.format.def.trim() : '', fmtDef], ['why', typeof R1.format?.why === 'string' ? R1.format.why.trim() : '', fmtWhy]] as const) {
    if (raw !== kept) {
      const note = `读片格式的 ${name} 超长或含特殊字符，已截断 / 清理；原值：${raw.slice(0, 200)}`
      r.warnings.push(note); r.openQuestions.push({ q: note })
    }
  }
  if (r1.ok && fmtId && !(FORMAT_IDS as readonly string[]).includes(fmtId)) {
    // 格式库外的值：保留原值，提示（custom 是合法的「自定义」，缺 def 也提示）
    const note = fmtId === FORMAT_CUSTOM
      ? (fmtDef ? '' : '读片判为自定义格式（custom）但没给一句话定义（def），请补充')
      : `读片格式「${fmtId}」不在格式库（${FORMAT_IDS.join(' / ')} / ${FORMAT_CUSTOM}）里，已保留原值，生成模板时按自定义处理，请确认`
    if (note) { r.warnings.push(note); r.openQuestions.push({ q: note }) }
  }

  // 机械校验：证据 id 必须存在
  const hookEv = r.ev.filter(R1.hook.evidence)
  const hook: Analysis['hook'] = { mechanism: (R1.hook.mechanism ?? []).map((x) => str(x, 40)).filter(Boolean), words: r.wordSpan(R1.hook.words), visual: str(R1.hook.visual), evidence: hookEv }
  const systems: Analysis['systems'] = []
  for (const x of R1.systems ?? []) {
    const e = r.ev.filter(x.evidence)
    if (!e.length) { r.checks.dropped++; continue }
    const kind = str(x.kind, 40) || 'other'
    if (!(SYSTEM_KINDS as readonly string[]).includes(kind)) {
      // 词表外的种类：保留原值（不静默改写），只给提示，由老板 / 智能体确认
      const note = `系统 ${str(x.id, 40) || systems.length + 1} 的种类「${kind}」不在词表里（${SYSTEM_KINDS.join(' / ')}），已保留原值；做模板时会按「other」处理，请确认`
      r.warnings.push(note)
      r.openQuestions.push({ q: note, evidence: e })
    }
    systems.push({ id: str(x.id, 40) || `sys-${systems.length + 1}`, kind, role: str(x.role), behavior: str(x.behavior), evidence: e })
  }
  for (const q of R1.openQuestions ?? []) r.openQuestions.push(oq(r, q))
  const sections: Section[] = toSections(r, R1)

  // R2 细读 + R3 读字（full）
  const events: (TimelineEvent & { section: string })[] = []
  const texts: OnScreenText[] = []
  const shotLabels = new Map<string, { id: string; framing: string; face: boolean; subjectPos?: string }>()
  if (depth === 'full') {
    const targets = sections.filter((x) => x.detail).slice(0, MAX_SECTIONS)
    let done = 0
    r.stage.r2 = [0, targets.length]
    // 先串行出拼图（ffmpeg），再并发问模型（上限 3）
    for (const sec of targets) {
      const span = sec.endMs - sec.startMs
      const every = Math.max(0.5, Math.ceil(span / 18 / 100) / 10)
      sec.pages = await r.tiles({ start: sec.startMs / 1000, end: sec.endMs / 1000, every })
      r.progress(0.15 + 0.15 * (++done / targets.length), `细读拼图 ${done}/${targets.length} 段`)
    }
    if (!r.loc.taskId) r.warnings.push('structure.json 不在任务目录里，细读 / 读字没法现场出拼图，只用了粗读页')
    done = 0
    const known = systems.map((x) => `${x.id}（${x.kind}：${x.role}）`).join('；') || '（粗读没列出系统）'
    await pool(targets.filter((x) => x.pages.length), 3, async (sec) => {
      const user: LlmContentPart[] = [
        { type: 'text', text: [r2Prompt(sec.phase, clockS(sec.startMs), clockS(sec.endMs)), `已知系统：${known}`, `这段的镜头：${r.shotList(sec.startMs, sec.endMs) || '—'}`, '这段的逐字转写：', r.transcript(sec.startMs, sec.endMs), '', shapeHint(R2_SHAPE)].join('\n') },
        ...(await r.pageParts(sec.pages.slice(0, 3))),
      ]
      const a = await r.ask<any>(`细读「${sec.phase}」`, user, r2Schema(EVENT_KINDS, FRAMINGS), `R2-${sec.id}`)
      r.stage.r2 = [++done, targets.length]
      r.progress(0.3 + 0.3 * (done / targets.length), `细读 ${done}/${targets.length} 段`)
      if (!a.ok) return r.downgrade(`细读「${sec.phase}」失败，这段只保留粗读结论：${a.error}`, sec.startMs)
      for (const e of a.value.events ?? []) {
        const evd = r.ev.filter(e.evidence)
        const atMs = msOf(e.at, D)
        if (!evd.length || atMs === undefined) { r.checks.dropped++; continue }
        const untilMs = msOf(e.until, D)
        let anchor: TimelineEvent['anchor'] = { atMs }
        let downgrade: Downgrade | undefined
        if (r.ev.hasWord(e.word)) anchor = { word: e.word, edge: e.edge === 'end' ? 'end' : 'start' }
        else if (e.word) { // 引用了不存在的字：退到按时间锚定
          r.checks.downgraded++
          downgrade = r.reason('word-missing', `引用的字 ${str(e.word, 20)} 不存在，已改按时间锚定`)
        }
        if (!downgrade && outOfRange(e.at, D)) { // 时间落在片外：msOf 已夹回片内，留个记号
          r.checks.downgraded++
          downgrade = r.reason('out-of-range', `模型给的时间 ${Number(e.at)}s 超出片长，已夹回 ${clockS(atMs)}`)
        }
        events.push({ id: '', section: sec.id, system: str(e.system, 40) || 'sys-other', kind: e.kind, atMs, ...(untilMs !== undefined && untilMs > atMs ? { untilMs } : {}), anchor, serves: str(e.serves), detail: cleanDetail(e.detail), evidence: evd, confidence: 'unverified', ...(downgrade ? { downgrade } : {}) })
      }
      for (const x of a.value.shots ?? []) if (r.ev.hasShot(x.id)) shotLabels.set(x.id, { id: x.id, framing: x.framing, face: !!x.face, ...(str(x.subjectPos, 20) ? { subjectPos: str(x.subjectPos, 20) } : {}) })
      for (const q of a.value.openQuestions ?? []) r.openQuestions.push(oq(r, q))
    })

    // R3 读字：粗读标的花字时刻 + 细读里带文字的事件
    const moments = dedupe([...(R1.textMoments ?? []).map((t) => msOf(t, D)).filter((x): x is number => x !== undefined), ...events.filter((e) => e.detail.text).map((e) => e.atMs)], 1500).slice(0, MAX_IMAGES_PER_CALL)
    if (moments.length && r.loc.taskId) {
      r.progress(0.62, `读字：${moments.length} 个时刻`)
      const pages: string[] = []
      for (const t of moments) pages.push(...(await r.tiles({ start: Math.max(0, t - 600) / 1000, end: Math.min(D, t + 600) / 1000, frames: 4, columns: 2, rows: 2, cell: 540 })).slice(0, 1))
      if (pages.length) {
        const a = await r.ask<any>('读字', [{ type: 'text', text: [R3_PROMPT, '', shapeHint(R3_SHAPE)].join('\n') }, ...(await r.pageParts(pages))], r3Schema(TEXT_ROLES), 'R3-text')
        if (!a.ok) r.downgrade(`读字失败：${a.error}`)
        else {
          for (const x of a.value.texts ?? []) {
            const evd = r.ev.filter(x.evidence)
            const startMs = msOf(x.at, D)
            if (!evd.length || startMs === undefined || !str(x.text)) { r.checks.dropped++; continue }
            const endMs = msOf(x.until, D)
            const box = Array.isArray(x.box) && x.box.length === 4 ? (x.box.map((v: number) => +Number(v).toFixed(3)) as OnScreenText['box']) : undefined
            texts.push({ id: `ot${texts.length + 1}`, text: str(x.text, 200), role: x.role, startMs, ...(endMs !== undefined && endMs > startMs ? { endMs } : {}), ...(box ? { box } : {}), style: { ...(str(x.style?.sizeTier, 4) ? { sizeTier: str(x.style.sizeTier, 4) } : {}), ...(str(x.style?.color, 20) ? { color: str(x.style.color, 20) } : {}), ...(typeof x.style?.stroke === 'boolean' ? { stroke: x.style.stroke } : {}) }, evidence: evd, confidence: 'unverified', ...(outOfRange(x.at, D) ? { downgrade: (r.checks.downgraded++, r.reason('out-of-range', `模型给的时间 ${Number(x.at)}s 超出片长，已夹回 ${clockS(startMs)}`)) } : {}) })
          }
          for (const q of a.value.openQuestions ?? []) r.openQuestions.push(oq(r, q))
        }
      }
    }
  }
  events.sort((a, b) => a.atMs - b.atMs).forEach((e, k) => (e.id = `e${k + 1}`))

  // R4 核对
  r.progress(0.7, '核对：逐条回到证据里查')
  const claims = buildClaims(r, hook, systems, events, texts)
  type Verdict = { id: string; verdict: string; reason: string; fix?: any }
  const verdicts = new Map<string, Verdict>()
  const covered = new Map<string, number>() // 结论 id → 第几批核对覆盖了它
  const roundFailed = new Set<string>()
  const conflicts = new Set<string>()
  const outcomes = new Map<string, string>()
  // 先按证据页成组排批（一批只放「证据页 ⊆ 本批图」的结论），没有可核对证据 / 超上限的直接记原因，不占批次
  const plan = planVerifyBatches(claims)
  plan.batches.forEach((b, k) => { for (const id of b.ids) covered.set(id, k + 1) })
  const byId = new Map(claims.map((c) => [c.id, c]))
  r.stage.r4 = [0, plan.batches.length]
  for (const [k, b] of plan.batches.entries()) {
    const batch = k + 1
    const list = b.ids.map((id) => byId.get(id)!)
    const claimLines = list.map((c) => `[${c.id}] ${c.text}；证据：${c.evidence.join('、')}`)
    const parts: LlmContentPart[] = [{ type: 'text', text: [R4_PROMPT, '', '结论：', ...claimLines, '', '相关转写：', r.transcript(), '', shapeHint(R4_SHAPE)].join('\n') }]
    for (const im of b.images) {
      const page = [...r.ev.pages.values()].find((p) => p.path === im)
      parts.push({ type: 'text', text: page ? `拼图页 ${page.id}：` : `帧 ${im}：` }, await r.image(im))
    }
    // 批内预算 = readBudget(图数, 本批结论字符数)：判定逐条回写，输出量随结论条数 / 长度涨；转写每批相同，不计入
    const claimChars = claimLines.reduce((n, l) => n + l.length, 0)
    const a = await r.ask<{ verdicts: Verdict[] }>('核对', parts, R4_SCHEMA, `R4-verify-${batch}`, undefined, claimChars)
    if (a.ok) {
      for (const v of a.value.verdicts) {
        const prev = verdicts.get(v.id)
        if (prev && prev.verdict !== v.verdict) conflicts.add(v.id)
        verdicts.set(v.id, v)
      }
    } else {
      r.downgrade(`核对第 ${batch} 批失败，这批 ${list.length} 条结论标为未核对（其它批照常）：${a.error}`)
      for (const c of list) roundFailed.add(c.id)
    }
    r.stage.r4 = [batch, plan.batches.length]
    r.progress(0.7 + 0.15 * (batch / plan.batches.length), `核对 ${batch}/${plan.batches.length} 批`)
  }
  /** 没能核对的结论：记原因码（round-failed 已在整轮失败时计过一次，这里不重复计） */
  const unchecked = (item: { confidence?: Confidence; downgrade?: Downgrade }, id: string | undefined): true => {
    item.confidence = 'unverified'
    r.checks.unverified++
    const code: DowngradeCode = id === undefined || !covered.has(id) ? 'no-evidence' : conflicts.has(id) ? 'conflict' : roundFailed.has(id) ? 'round-failed' : 'unverifiable'
    const skip = id === undefined ? undefined : plan.skipped.get(id)
    const note = { 'no-evidence': skip?.note ?? (id === undefined ? '没有生成核对结论' : `证据不在前 ${MAX_VERIFY_BATCHES} 批核对用的图里`), conflict: '核对轮对这一条前后给出互相矛盾的判定', 'round-failed': '所在核对批次整轮失败', unverifiable: '核对轮回应里没有这一条' }[code as 'no-evidence' | 'conflict' | 'round-failed' | 'unverifiable']
    if (id !== undefined) outcomes.set(id, code)
    if (!item.downgrade) item.downgrade = code === 'round-failed' ? { code, note } : r.reason(code, note)
    return true
  }
  const apply = <T extends { confidence?: Confidence; downgrade?: Downgrade }>(id: string, item: T, onFix: (fix: any) => void, describe: string, atMs?: number, evidence?: string[]): boolean => {
    const v = verdicts.get(id)
    if (!v || conflicts.has(id)) return unchecked(item, id)
    if (v.verdict === 'drop') {
      r.checks.dropped++
      outcomes.set(id, 'dropped')
      r.openQuestions.push({ q: `核对未通过、已删除：${describe}——${str(v.reason, 200)}`, ...(atMs !== undefined ? { atMs } : {}), ...(evidence?.length ? { evidence } : {}) })
      return false
    }
    if (v.verdict === 'fix' && v.fix) onFix(v.fix)
    item.confidence = 'checked'
    outcomes.set(id, v.verdict === 'fix' ? 'checked-fix' : 'checked')
    r.checks.passed++
    return true
  }
  const hookClaim = claims.find((c) => c.kind === 'hook')
  if (hookClaim) apply(hookClaim.id, hook, (f) => { if (str(f.text)) hook.visual = str(f.text) }, `钩子：${hook.visual}`, 0, hook.evidence)
  const keptSystems = systems.filter((x) => { const c = claims.find((y) => y.ref === x); return c ? apply(c.id, x, (f) => { if (str(f.behavior)) x.behavior = str(f.behavior) }, `系统 ${x.id}：${x.behavior}`, undefined, x.evidence) : unchecked(x, undefined) })
  const keptEvents = events.filter((e) => {
    const c = claims.find((y) => y.ref === e)
    if (!c) return unchecked(e, undefined)
    return apply(c.id, e, (f) => {
      if (str(f.serves)) e.serves = str(f.serves)
      if (str(f.text)) e.detail.text = str(f.text, 200)
      const at = msOf(f.at, D)
      if (at !== undefined) { e.atMs = at; if ('atMs' in e.anchor) e.anchor = { atMs: at } }
      const until = msOf(f.until, D)
      if (until !== undefined && until > e.atMs) e.untilMs = until
    }, `${e.system} ${e.kind}（${clockS(e.atMs)}）：${e.serves}`, e.atMs, e.evidence)
  })
  const keptTexts = texts.filter((o) => {
    const c = claims.find((y) => y.ref === o)
    if (!c) return unchecked(o, undefined)
    return apply(c.id, o, (f) => {
      if (str(f.text)) o.text = str(f.text, 200)
      const at = msOf(f.at, D)
      if (at !== undefined) o.startMs = at
      const until = msOf(f.until, D)
      if (until !== undefined && until > o.startMs) o.endMs = until
    }, `画面文字「${o.text}」（${clockS(o.startMs)}）`, o.startMs, o.evidence)
  })

  // 只增字段：pages = 证据引用的图；skip = 没进任何批的原因（no-evidence 本来无证据 / pages-over-call 一条就超 6 张 / over-limit 超出批数，unsentPages = 哪些页没发过）
  await r.dump('R4-claims', claims.map((c) => ({ id: c.id, kind: c.kind, text: c.text, evidence: c.evidence, batch: covered.get(c.id) ?? null, verdict: verdicts.get(c.id) ?? null, outcome: outcomes.get(c.id) ?? null, pages: c.pages, ...(plan.skipped.has(c.id) ? { skip: plan.skipped.get(c.id) } : {}) })))

  // 组装 timeline
  const timeline: Timeline = {
    schemaVersion: 1,
    sections: sections.map((sec): TimelineSection => ({
      id: sec.id, startMs: sec.startMs, endMs: sec.endMs, phase: sec.phase, words: sec.words,
      events: keptEvents.filter((e) => e.section === sec.id).map(({ section: _s, ...e }) => e),
      onScreenText: keptTexts.filter((o) => o.startMs >= sec.startMs && (o.startMs < sec.endMs || (sec === sections[sections.length - 1] && o.startMs <= sec.endMs))),
      shots: s.shots.filter((x) => x.endMs > sec.startMs && x.startMs < sec.endMs && shotLabels.has(x.id)).map((x) => shotLabels.get(x.id)!),
      pages: sec.pages.length ? sec.pages : overview.filter((id) => { const p = r.ev.pages.get(id); return p && p.endMs > sec.startMs && p.startMs < sec.endMs }).slice(0, 1),
      openQuestions: [],
    })),
  }

  // R5 迁移（不带图）
  r.progress(0.85, '整理可迁移 / 必须重做的部分')
  const draft = { format: { id: fmtId, def: fmtDef, why: fmtWhy, confidence: R1.format?.confidence }, thesis: R1.thesis, hook, systems: keptSystems.map(({ evidence: _e, ...x }) => x), arc: sections.map((x) => ({ phase: x.phase, words: x.words, start: x.startMs / 1000, end: x.endMs / 1000 })), events: keptEvents.slice(0, 60).map((e) => ({ system: e.system, kind: e.kind, at: e.atMs / 1000, word: 'word' in e.anchor ? e.anchor.word : null, serves: e.serves, text: e.detail.text })), texts: keptTexts.slice(0, 30).map((o) => ({ text: o.text, role: o.role, at: o.startMs / 1000 })) }
  const r5 = await r.ask<any>('迁移', [{ type: 'text', text: [R5_PROMPT, '', '前面的分析：', JSON.stringify(draft), '', '逐字转写：', r.transcript(), '', shapeHint(R5_SHAPE)].join('\n') }], R5_SCHEMA, 'R5-transfer')
  if (!r5.ok) r.downgrade(`迁移建议没生成：${r5.error}`)
  const R5 = r5.ok ? r5.value : { transferable: [], notTransferable: [], payoff: null, cta: null }

  const analysis: Analysis = {
    schemaVersion: 1,
    structure: relative(loc.dir, loc.structurePath).split('\\').join('/') || 'structure.json',
    format: { id: fmtId, confidence: Math.max(0, Math.min(1, Number(R1.format?.confidence) || 0)), why: fmtWhy, ...(fmtDef ? { def: fmtDef } : {}) },
    thesis: str(R1.thesis),
    hook,
    systems: keptSystems,
    arc: sections.map((x) => ({ phase: x.phase, words: x.words, startMs: x.startMs, endMs: x.endMs })),
    payoff: R5.payoff && str(R5.payoff.mechanism) ? { mechanism: str(R5.payoff.mechanism, 80), words: r.wordSpan(R5.payoff.words) } : null,
    cta: R5.cta && str(R5.cta.text) ? { text: str(R5.cta.text, 200), words: r.wordSpan(R5.cta.words) } : null,
    pacing: { avgShotMs: s.metrics.avgShotMs, cutsInHook: s.metrics.cutsInHook, charsPerSecond: s.metrics.charsPerSecond, note: str(R1.pacingNote) },
    transferable: (R5.transferable ?? []).map((x: unknown) => str(x, 200)).filter(Boolean),
    notTransferable: (R5.notTransferable ?? []).map((x: unknown) => str(x, 200)).filter(Boolean),
    openQuestions: r.openQuestions,
    checks: { ...r.checks, ...(Object.keys(r.reasons).length ? { reasons: { ...r.reasons } } : {}) },
    meta: { depth, promptVersion: PROMPT_VERSION, ...(r.provider ? { provider: r.provider } : {}), ...(r.model ? { model: r.model } : {}), createdAt: new Date().toISOString(), calls: r.calls, images: r.images, wordLevel: s.speech.wordLevel },
  }

  r.progress(0.95, '写拆片报告')
  await writeFile(out.analysis, JSON.stringify(analysis, null, 2), 'utf8')
  await writeFile(out.timeline, JSON.stringify(timeline, null, 2), 'utf8')
  await writeFile(out.report, renderReport(analysis, timeline, s), 'utf8')
  await writeFile(out.cache, JSON.stringify({ key, promptVersion: PROMPT_VERSION, depth, createdAt: analysis.meta.createdAt }, null, 2), 'utf8')
  try { ctx.progress(progressId, 1, `拆片报告完成：${timeline.sections.length} 段 · ${keptEvents.length} 个事件 · 核对通过 ${r.checks.passed} 条`) } catch (e) { console.warn('[clone.read] 阶段上报失败（已忽略）：', e) }
  return result(loc, out, analysis, timeline, false, r.warnings)
}

function result(loc: Locate, out: { analysis: string; timeline: string; report: string }, a: Analysis, t: Timeline, cached: boolean, warnings: string[]): ReadResult {
  return {
    path: out.report,
    outputs: [out.analysis, out.timeline],
    dir: loc.dir,
    ...(loc.taskId ? { taskId: loc.taskId } : {}),
    cached,
    calls: cached ? 0 : a.meta.calls,
    images: cached ? 0 : a.meta.images,
    provider: a.meta.provider,
    model: a.meta.model,
    summary: {
      format: a.format.id, thesis: a.thesis, hook: a.hook.mechanism, sections: t.sections.length,
      events: t.sections.reduce((n, x) => n + x.events.length, 0), texts: t.sections.reduce((n, x) => n + x.onScreenText.length, 0),
      checks: a.checks, openQuestions: a.openQuestions.length,
    },
    warnings: [...new Set(warnings)],
  }
}

/** 粗读失败时的机械分段：按口播段（≤ 4 段）或均分 */
function fallbackR1(s: Structure): R1Out {
  const D = s.source.durationMs
  const n = Math.max(1, Math.min(4, Math.round(D / 8000)))
  const arc = Array.from({ length: n }, (_, k) => ({ phase: `第 ${k + 1} 段`, start: (D * k) / n / 1000, end: (D * (k + 1)) / n / 1000, detail: true }))
  return { format: { id: 'talking-head', confidence: 0, why: '粗读失败，未判断格式' }, thesis: '', hook: { mechanism: [], words: [], visual: '', evidence: [] }, systems: [], arc }
}

function toSections(r: Reader, R1: R1Out): Section[] {
  const D = r.durationMs
  const list = (R1.arc ?? []).map((p) => {
    let startMs = msOf(p.start, D)
    let endMs = msOf(p.end, D)
    const ws = r.wordSpan(p.words)
    if ((startMs === undefined || endMs === undefined || endMs <= startMs) && ws.length) {
      startMs = r.ev.word(ws[0])!.startMs
      endMs = r.ev.word(ws[ws.length - 1])!.endMs
    }
    return { phase: str(p.phase, 40) || '未命名段', startMs: startMs ?? 0, endMs: endMs ?? 0, detail: p.detail !== false, words: ws }
  }).filter((x) => x.endMs - x.startMs >= 300).sort((a, b) => a.startMs - b.startMs)
  const secs = list.length ? list : fallbackR1(r.s).arc.map((p) => ({ phase: p.phase, startMs: p.start * 1000, endMs: p.end * 1000, detail: true, words: [] as string[] }))
  return secs.map((x, k) => ({ id: `t${k + 1}`, ...x, startMs: Math.round(x.startMs), endMs: Math.round(x.endMs), words: x.words.length ? x.words : r.wordsIn(x.startMs, x.endMs), pages: [] }))
}

function oq(r: Reader, q: { q: string; at?: number | null; evidence?: string[] }): OpenQuestion {
  const atMs = msOf(q.at, r.durationMs)
  const e = r.ev.filter(q.evidence)
  return { q: str(q.q, 300) || '（未写问题）', ...(atMs !== undefined ? { atMs } : {}), ...(e.length ? { evidence: e } : {}) }
}

const cleanDetail = (d: any): TimelineEvent['detail'] => {
  const out: TimelineEvent['detail'] = {}
  for (const k of ['position', 'sizeTier', 'color', 'motion', 'text'] as const) if (str(d?.[k], 200)) out[k] = str(d[k], 200)
  return out
}

function dedupe(times: number[], gapMs: number) {
  const out: number[] = []
  for (const t of [...times].sort((a, b) => a - b)) if (!out.length || t - out[out.length - 1] >= gapMs) out.push(t)
  return out
}

interface Claim { id: string; kind: 'hook' | 'system' | 'event' | 'text'; text: string; evidence: string[]; ref: object; pages: string[]; checkable: boolean }

/** 所有条目都生成结论（不再在这里截断 / 丢弃无证据的）：pages = 证据引用的图（去重、按出现顺序），checkable = 有图或有字可查 */
function buildClaims(r: Reader, hook: Analysis['hook'], systems: Analysis['systems'], events: TimelineEvent[], texts: OnScreenText[]): Claim[] {
  const out: Claim[] = []
  const push = (kind: Claim['kind'], text: string, evidence: string[], ref: object) => {
    const pages = [...new Set(evidence.map((x) => r.ev.imageOf(x)).filter((x): x is string => !!x))]
    out.push({ id: `c${out.length + 1}`, kind, text, evidence, ref, pages, checkable: pages.length > 0 || evidence.some((x) => r.ev.hasWord(x)) })
  }
  // 钩子没有证据时沿用旧行为：不生成结论、不计入核对统计
  if (hook.evidence.length) push('hook', `钩子：${hook.mechanism.join('、')}；画面：${hook.visual}${hook.words.length ? `；口播 ${hook.words.join('–')}` : ''}`, hook.evidence, hook)
  for (const x of systems) push('system', `系统 ${x.id}（${x.kind}）：${x.role}，${x.behavior}`, x.evidence, x)
  for (const e of events) push('event', `${e.system} 在 ${clockS(e.atMs)}${e.untilMs !== undefined ? `–${clockS(e.untilMs)}` : ''} ${e.kind}${'word' in e.anchor ? `，落在 ${e.anchor.word}「${r.ev.word(e.anchor.word)?.text ?? ''}」` : ''}${e.detail.text ? `，文字「${e.detail.text}」` : ''}${e.detail.position ? `，位置 ${e.detail.position}` : ''}；服务：${e.serves}`, e.evidence, e)
  for (const o of texts) push('text', `画面文字「${o.text}」（${o.role}）在 ${clockS(o.startMs)} 出现${o.style.color ? `，颜色 ${o.style.color}` : ''}`, o.evidence, o)
  return out
}

export type VerifySkip =
  | { why: 'no-evidence'; note: string }
  | { why: 'pages-over-call'; note: string }
  | { why: 'over-limit'; note: string; unsentPages: string[] }

export interface VerifyPlan {
  /** 每批：结论 id（≤ VERIFY_CLAIMS_PER_BATCH）+ 要带的图（= 这批结论证据页的并集，≤ MAX_IMAGES_PER_CALL） */
  batches: { ids: string[]; images: string[] }[]
  /** 没进任何批的结论及原因 */
  skipped: Map<string, VerifySkip>
}

/** 核对轮用的图：就是这批结论证据页的并集（按出现顺序），不为凑页数多塞 */
function pickImages(list: { pages: string[] }[]): string[] {
  return [...new Set(list.flatMap((c) => c.pages))]
}

/**
 * R4 排批（纯函数，按结论原顺序确定性贪心）：
 * - 没有可核对证据的直接跳过（no-evidence），不发请求、不占批次；
 * - 一条结论的证据就跨 > MAX_IMAGES_PER_CALL 页的放不进任何一批（pages-over-call）；
 * - 每批以剩下的第一条结论起头，再反复挑「加进来新增页最少」的结论（同分按原顺序），直到 10 条或再加就超 6 张图；
 *   这样同页的结论自然聚在一批，每条结论的证据页都 ⊆ 本批的图；
 * - 排满 MAX_VERIFY_BATCHES 批后剩下的记 over-limit（并列出哪些页没发过），不静默丢。
 */
export function planVerifyBatches(claims: { id: string; pages: string[]; checkable: boolean }[]): VerifyPlan {
  const skipped = new Map<string, VerifySkip>()
  const queue: typeof claims = []
  for (const c of claims) {
    if (!c.checkable) skipped.set(c.id, { why: 'no-evidence', note: '本来就没有可核对的证据（既没引用拼图页 / 帧，也没引用字）' })
    else if (c.pages.length > MAX_IMAGES_PER_CALL) skipped.set(c.id, { why: 'pages-over-call', note: `证据跨 ${c.pages.length} 张图，超过单批 ${MAX_IMAGES_PER_CALL} 张的上限` })
    else queue.push(c)
  }
  const batches: VerifyPlan['batches'] = []
  while (queue.length && batches.length < MAX_VERIFY_BATCHES) {
    const list = [queue.shift()!]
    const pages = new Set(list[0].pages)
    while (list.length < VERIFY_CLAIMS_PER_BATCH) {
      let best = -1
      let bestGrow = Infinity
      for (let k = 0; k < queue.length && bestGrow > 0; k++) {
        const grow = queue[k].pages.filter((p) => !pages.has(p)).length
        if (grow < bestGrow && pages.size + grow <= MAX_IMAGES_PER_CALL) { best = k; bestGrow = grow }
      }
      if (best < 0) break
      const [c] = queue.splice(best, 1)
      list.push(c)
      for (const p of c.pages) pages.add(p)
    }
    batches.push({ ids: list.map((c) => c.id), images: pickImages(list) })
  }
  const sent = new Set(batches.flatMap((b) => b.images))
  for (const c of queue) {
    skipped.set(c.id, { why: 'over-limit', note: `超出核对上限（${MAX_VERIFY_BATCHES} 批 × 每批 ${VERIFY_CLAIMS_PER_BATCH} 条），未核对`, unsentPages: c.pages.filter((p) => !sent.has(p)) })
  }
  return { batches, skipped }
}

async function pool<T>(items: T[], n: number, fn: (x: T) => Promise<unknown>) {
  let k = 0
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (k < items.length) await fn(items[k++]) }))
}
