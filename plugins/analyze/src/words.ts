/**
 * 词级时间（C1-C2-BRIEF §1.1）：分词（显示单元）、段内按字数插值、脚本单元 ↔ ASR / TTS 词的通用对齐器、按短语定位。
 * 行为来自 docs/clone/SPEC-HYPIT-BEHAVIOR.md Q2（分词）/ Q3（对齐）/ 附 A（按短语定位），实现与代价常数是我们自己的（ALIGN_COST）。
 * 时间一律毫秒整数；C5 配音（TTS 字级时间映射回脚本）直接复用 alignUnits。
 */

export interface LexUnit {
  /** 显示词面，附着的标点一并带上：「真的」吗？ → 「真 / 的」 / 吗？ */
  text: string
  /** 去掉附着标点后的词面 */
  core: string
  /** 规范化（NFKC、小写、只留字母数字），对齐与短语匹配用 */
  norm: string
  /** 前面有空白（拉丁词之间），拼回字幕时补空格 */
  space?: boolean
  /** 字数权重（插值用）：汉字 1、数字按位数、拉丁词约 3 个字母 1 个音节 */
  weight: number
}

export interface TimedWord {
  text: string
  startMs: number
  endMs: number
  confidence?: number
}

export type AlignRelation = 'exact' | 'merge' | 'split' | 'sub' | 'missing'

export interface AlignedUnit extends LexUnit {
  startMs: number
  endMs: number
  /** 时间不是来自 ASR 词边界（漏读补洞、或在一个词内部按字切分） */
  approx: boolean
  relation: AlignRelation
  /** 对上的 ASR 词下标 [from, to)；漏读时为空 */
  words: [number, number] | null
}

export interface AlignGroup {
  relation: AlignRelation | 'extra'
  units: [number, number]
  words: [number, number]
}

export interface AlignOptions {
  /** 段界：补洞没有邻居时用、结果不越界 */
  startMs?: number
  endMs?: number
  /** 给了就落到帧：起点向下取整、止点向上取整、每个单元至少 1 帧 */
  frameMs?: number
  /** 不落帧时每个单元的最短时长，默认 20ms */
  minMs?: number
  /** 一组最多几个单元 / 几个词（文字相同只是切分不同的长串不受限），默认 4 */
  maxGroup?: number
}

export interface AlignResult {
  units: AlignedUnit[]
  groups: AlignGroup[]
  /** 走了快速路径（两边规范化后逐个相等） */
  fast: boolean
}

/** 对齐代价：我们自己定的数（SPEC Q3 只给了思路，不照抄任何外部常数），单测里固定 */
export const ALIGN_COST = {
  /** 脚本单元没读到（漏读）：比多读罚得重 */
  missing: 1.0,
  /** 识别多出的词（多读 / 口头禅） */
  extra: 0.7,
  /** 组合每多一个元素 */
  combo: 0.1,
  /** 文字没完全对上时的边界罚分 */
  boundary: 0.1,
  /** 文字相同只是切分不同 */
  resplit: 0.02,
} as const

// ---------- 分词 ----------

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u
const WORD = /[\p{L}\p{N}]/u
const DIGIT = /\p{Nd}/u
const SPACE = /\s/u
/** 开引号 / 开括号 / 前置货币符号：附着到后一个词 */
const OPENING = /[「『“‘（(\[{《〈【〔〖<¥$￥€£#@]/u
const CONNECT = /['’\-._,]/u

const isWordChar = (c: string | undefined) => c !== undefined && WORD.test(c) && !CJK.test(c)

export const normalizeText = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')

function weightOf(core: string): number {
  if (CJK.test(core)) return 1
  const digits = [...core].filter((c) => DIGIT.test(c)).length
  if (digits && digits === [...core].filter((c) => WORD.test(c)).length) return digits
  return Math.max(1, Math.round([...core].length / 3))
}

/**
 * 分词（SPEC Q2）：汉字 / 假名逐字；数字串（含千分位、小数点、区间）整体；连续拉丁字母数字整体（中英之间即使没空格也断开）；
 * 标点不成词：开引号 / 开括号 / 前置货币附着后一个词，其余附着前一个词（开头的附着第一个词）。
 */
export function lexicalUnits(text: string): LexUnit[] {
  const cs = [...String(text ?? '')]
  const out: { core: string; lead: string; trail: string; space: boolean }[] = []
  let lead = ''
  let sawSpace = false
  const quotes: Record<string, number> = {}
  for (let i = 0; i < cs.length; i++) {
    const c = cs[i]
    if (SPACE.test(c)) { sawSpace = out.length > 0 || sawSpace; continue }
    if (CJK.test(c) || isWordChar(c)) {
      let j = i + 1
      if (!CJK.test(c)) {
        while (j < cs.length) {
          if (isWordChar(cs[j])) { j++; continue }
          const next = cs[j + 1]
          if (CONNECT.test(cs[j]) && isWordChar(next) && (cs[j] !== ',' || (DIGIT.test(cs[j - 1]) && DIGIT.test(next!)))) { j += 2; continue }
          break
        }
      }
      out.push({ core: cs.slice(i, j).join(''), lead, trail: '', space: sawSpace && out.length > 0 })
      lead = ''
      sawSpace = false
      i = j - 1
      continue
    }
    // 直引号不分开闭：按出现次数奇偶判断（第 1、3… 个是开引号）
    const straight = c === '"' || c === "'"
    if (straight) quotes[c] = (quotes[c] ?? 0) + 1
    const opening = OPENING.test(c) || (straight && quotes[c] % 2 === 1)
    if (opening || lead || !out.length) lead += c
    else out[out.length - 1].trail += c
  }
  if (lead && out.length) out[out.length - 1].trail += lead
  return out.map((u) => ({
    text: u.lead + u.core + u.trail,
    core: u.core,
    norm: normalizeText(u.core),
    ...(u.space ? { space: true } : {}),
    weight: weightOf(u.core),
  }))
}

/** 显示单元拼回字幕文字（拉丁词之间补空格） */
export const joinUnits = (units: Pick<LexUnit, 'text' | 'space'>[]) => units.map((u, i) => (i && u.space ? ' ' : '') + u.text).join('')

// ---------- 数字读法（对齐时把「3」和「三」、「1999」和「一千九百九十九」视为相近） ----------

const CN_DIGITS = '零一二三四五六七八九'

function cnInteger(n: number): string {
  if (n === 0) return '零'
  if (n >= 1e12) return ''
  const units = ['', '十', '百', '千']
  const big = ['', '万', '亿']
  let out = ''
  let group = 0
  let needZero = false
  while (n > 0) {
    const part = n % 10000
    if (part) {
      let s = ''
      let zero = false
      for (let k = 3; k >= 0; k--) {
        const d = Math.floor(part / 10 ** k) % 10
        if (d) { s += (zero ? '零' : '') + CN_DIGITS[d] + units[k]; zero = false } else if (s) zero = true
      }
      out = s + big[group] + (needZero ? '零' : '') + out
      needZero = part < 1000
    } else if (out) needZero = true
    n = Math.floor(n / 10000)
    group++
  }
  return out.replace(/^一十/, '十')
}

/** 一串数字的几种读法：原样、按位读、按数值读（含「两」）；不是数字返回空 */
export function numberReadings(s: string): string[] {
  const t = s.normalize('NFKC').replace(/,/g, '')
  if (!/^\d+(\.\d+)?$/.test(t)) return []
  const [int, frac] = t.split('.')
  const byDigit = (x: string) => [...x].map((d) => CN_DIGITS[Number(d)]).join('')
  const out = new Set<string>([byDigit(int) + (frac ? '点' + byDigit(frac) : '')])
  const n = Number(int)
  if (int.length <= 12) {
    const v = cnInteger(n) + (frac ? '点' + byDigit(frac) : '')
    out.add(v)
    if (/^二[千百万亿]/.test(v)) out.add('两' + v.slice(1))
  }
  return [...out]
}

/** 一个词的若干规范化写法（原词 + 数字读法） */
function alts(norm: string): string[] {
  const r = numberReadings(norm)
  return r.length ? [norm, ...r] : [norm]
}

// ---------- 编辑距离 ----------

function editDistance(a: string[], b: string[]): number {
  if (!a.length) return b.length
  if (!b.length) return a.length
  let prev = Array.from({ length: b.length + 1 }, (_, k) => k)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    prev = cur
  }
  return prev[b.length]
}

/** 字符级对齐：a 的每个字对到 b 的哪个字（-1 = 没对上） */
function charMap(a: string[], b: string[]): number[] {
  const n = a.length
  const m = b.length
  const d: number[][] = Array.from({ length: n + 1 }, (_, i) => Array.from({ length: m + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)))
  for (let i = 1; i <= n; i++) for (let j = 1; j <= m; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
  const map = new Array<number>(n).fill(-1)
  let i = n
  let j = m
  while (i > 0 && j > 0) {
    if (d[i][j] === d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)) { map[i - 1] = j - 1; i--; j-- } else if (d[i][j] === d[i - 1][j] + 1) i--
    else j--
  }
  return map
}

// ---------- 对齐器 ----------

const EPS = 1e-9
type Cell = { cost: number; exact: number; miss: number; extra: number; complexity: number; a: number; b: number; rel: AlignRelation | 'extra' | '' }
const better = (x: Omit<Cell, 'a' | 'b' | 'rel'>, y: Cell | undefined) => {
  if (!y) return true
  if (Math.abs(x.cost - y.cost) > EPS) return x.cost < y.cost
  if (x.exact !== y.exact) return x.exact > y.exact
  if (x.miss !== y.miss) return x.miss < y.miss
  if (x.extra !== y.extra) return x.extra < y.extra
  return x.complexity < y.complexity
}

/**
 * 脚本单元 ↔ 识别词对齐（SPEC Q3）：规范化 → 快速路径（逐个相等）→ 有界动态规划（组合 ≤ maxGroup，文字相同只是切分不同的长串不受限）
 * → 组内字符级二次对齐分时间 → 对不上的按字数权重补洞。输出时间单调不减、不越段界、每个单元至少 1 帧（或 minMs）。
 * 代价相同时依次偏好：精确匹配多 → 漏读少 → 多读少 → 组合简单。
 */
export function alignUnits(input: (LexUnit | string)[], words: TimedWord[], o: AlignOptions = {}): AlignResult {
  const units: LexUnit[] = input.map((u) => (typeof u === 'string' ? lexicalUnits(u)[0] ?? { text: u, core: u, norm: normalizeText(u), weight: 1 } : u))
  const W = words.filter((w) => Number.isFinite(w.startMs) && Number.isFinite(w.endMs)).map((w) => ({ ...w, endMs: Math.max(w.endMs, w.startMs) }))
  const N = units.length
  const M = W.length
  const K = Math.max(1, o.maxGroup ?? 4)
  const un = units.map((u) => u.norm)
  const wn = W.map((w) => normalizeText(w.text))
  const timed: (Omit<AlignedUnit, keyof LexUnit> | null)[] = new Array(N).fill(null)
  const groups: AlignGroup[] = []
  const fast = N > 0 && N === M && un.every((s, i) => s && s === wn[i])

  const assign = (i0: number, i1: number, j0: number, j1: number, rel: AlignRelation) => {
    const gs = W[j0].startMs
    const ge = W[j1 - 1].endMs
    if (i1 - i0 === 1) {
      timed[i0] = { startMs: gs, endMs: ge, approx: false, relation: rel, words: [j0, j1] }
      return
    }
    // 组内字符级：每个识别词的时长按字数均分给它的字，脚本单元取对上的字的外包时间
    const wc: { s: number; e: number }[] = []
    const wa: string[] = []
    for (let j = j0; j < j1; j++) {
      const cs = [...wn[j]]
      const n = Math.max(1, cs.length)
      const d = (W[j].endMs - W[j].startMs) / n
      for (let k = 0; k < n; k++) { wc.push({ s: W[j].startMs + d * k, e: W[j].startMs + d * (k + 1) }); wa.push(cs[k] ?? '') }
    }
    const ua: string[] = []
    const owner: number[] = []
    for (let i = i0; i < i1; i++) for (const c of un[i]) { ua.push(c); owner.push(i) }
    const span: Record<number, { s: number; e: number }> = {}
    charMap(ua, wa).forEach((m, k) => {
      if (m < 0) return
      const cur = span[owner[k]]
      span[owner[k]] = cur ? { s: Math.min(cur.s, wc[m].s), e: Math.max(cur.e, wc[m].e) } : { ...wc[m] }
    })
    const edges = W.slice(j0, j1)
    for (let i = i0; i < i1; i++) {
      const sp = span[i]
      if (!sp) continue
      const onEdge = edges.some((w) => Math.abs(w.startMs - sp.s) < 0.5) && edges.some((w) => Math.abs(w.endMs - sp.e) < 0.5)
      timed[i] = { startMs: sp.s, endMs: sp.e, approx: !onEdge, relation: rel, words: [j0, j1] }
    }
    // 组的首单元起点、末单元止点用整组外包时间
    if (timed[i0]) timed[i0]!.startMs = gs
    if (timed[i1 - 1]) timed[i1 - 1]!.endMs = ge
    for (let i = i0; i < i1; i++) if (!timed[i]) timed[i] = { startMs: NaN, endMs: NaN, approx: true, relation: rel, words: [j0, j1] }
    // 组内没分到字的单元（数字读法等）：在组内按权重切
    fillGaps(i0, i1, gs, ge)
  }

  const fillGaps = (from: number, to: number, lo: number, hi: number) => {
    let p = from
    while (p < to) {
      const t = timed[p]
      if (t && Number.isFinite(t.startMs)) { p++; continue }
      let q = p
      while (q < to && !(timed[q] && Number.isFinite(timed[q]!.startMs))) q++
      const left = p > from ? timed[p - 1]!.endMs : lo
      const right = q < to ? timed[q]!.startMs : hi
      const gap = Math.max(0, right - left)
      const total = units.slice(p, q).reduce((s, u) => s + u.weight, 0) || 1
      let acc = 0
      for (let k = p; k < q; k++) {
        const s = left + (gap * acc) / total
        acc += units[k].weight
        const prev = timed[k]
        timed[k] = { startMs: s, endMs: left + (gap * acc) / total, approx: true, relation: prev?.relation ?? 'missing', words: prev?.words ?? null }
      }
      p = q
    }
  }

  if (fast) {
    for (let i = 0; i < N; i++) {
      timed[i] = { startMs: W[i].startMs, endMs: W[i].endMs, approx: false, relation: 'exact', words: [i, i + 1] }
      groups.push({ relation: 'exact', units: [i, i + 1], words: [i, i + 1] })
    }
  } else if (N && M) {
    // 带状存储：大脚本（C5 全文对齐）时只算对角线附近
    const band = N * M <= 4_000_000 ? M : Math.max(200, Math.abs(N - M) + 100)
    const lo = (i: number) => Math.max(0, Math.floor((i * M) / N) - band)
    const hi = (i: number) => Math.min(M, Math.ceil((i * M) / N) + band)
    const rows: (Cell | undefined)[][] = Array.from({ length: N + 1 }, (_, i) => new Array(hi(i) - lo(i) + 1))
    const get = (i: number, j: number) => (j < lo(i) || j > hi(i) ? undefined : rows[i][j - lo(i)])
    const put = (i: number, j: number, c: Cell) => {
      if (j < lo(i) || j > hi(i)) return
      if (better(c, rows[i][j - lo(i)])) rows[i][j - lo(i)] = c
    }
    rows[0][0 - lo(0)] = { cost: 0, exact: 0, miss: 0, extra: 0, complexity: 0, a: 0, b: 0, rel: '' }
    const confW = (j0: number, j1: number) => {
      const cs = W.slice(j0, j1).map((w) => w.confidence).filter((c): c is number => typeof c === 'number' && c >= 0 && c <= 1)
      return cs.length ? 0.5 + 0.5 * (cs.reduce((s, c) => s + c, 0) / cs.length) : 1
    }
    for (let i = 0; i <= N; i++) {
      for (let j = lo(i); j <= hi(i); j++) {
        const cur = get(i, j)
        if (!cur) continue
        const step = (a: number, b: number, add: number, rel: Cell['rel'], dx: { exact?: number; miss?: number; extra?: number; complexity?: number }) =>
          put(i + a, j + b, { cost: cur.cost + add, exact: cur.exact + (dx.exact ?? 0), miss: cur.miss + (dx.miss ?? 0), extra: cur.extra + (dx.extra ?? 0), complexity: cur.complexity + (dx.complexity ?? 0), a, b, rel })
        if (i < N) step(1, 0, ALIGN_COST.missing, 'missing', { miss: 1 })
        if (j < M) step(0, 1, ALIGN_COST.extra, 'extra', { extra: 1 })
        if (i >= N || j >= M) continue
        const seen = new Set<string>()
        // 有界组合
        for (let a = 1; a <= Math.min(K, N - i); a++) {
          let ualts = ['']
          for (let k = i; k < i + a; k++) ualts = ualts.flatMap((p) => alts(un[k]).map((x) => p + x)).slice(0, 8)
          const longest = Math.max(...ualts.map((x) => [...x].length))
          const bMax = Math.min(M - j, Math.max(K, longest + 1))
          let wstr = ''
          for (let b = 1; b <= bMax; b++) {
            wstr += wn[j + b - 1]
            const walts = alts(wstr)
            let ed = Infinity
            let len = 1
            for (const u of ualts) for (const w of walts) {
              const d = editDistance([...u], [...w])
              const l = Math.max([...u].length, [...w].length, 1)
              if (d / l < ed / len) { ed = d; len = l }
            }
            seen.add(`${a},${b}`)
            if (ed === 0) {
              const rel: AlignRelation = a === b ? 'exact' : a > b ? 'merge' : 'split'
              step(a, b, a === 1 && b === 1 ? 0 : ALIGN_COST.resplit, rel, { exact: a, complexity: a + b - 2 })
            } else {
              // 归一化编辑距离 × 组的元素数：组里多塞一个对不上的字不会比单独记漏读 / 多读便宜
              step(a, b, (ed / len) * Math.max(a, b) * confW(j, j + b) + ALIGN_COST.combo * (a + b - 2) + ALIGN_COST.boundary, 'sub', { complexity: a + b - 2 })
            }
          }
        }
        // 文字相同只是切分不同的长串（不受 maxGroup 限制）
        let us = ''
        let ws = ''
        let a = 0
        let b = 0
        while (a < N - i || b < M - j) {
          if (([...us].length <= [...ws].length && a < N - i) || b >= M - j) us += un[i + a++]
          else ws += wn[j + b++]
          if (!(us.startsWith(ws) || ws.startsWith(us)) || a + b > 64) break
          if (us && us === ws && !seen.has(`${a},${b}`)) step(a, b, ALIGN_COST.resplit, a === b ? 'exact' : a > b ? 'merge' : 'split', { exact: a, complexity: a + b - 2 })
        }
      }
    }
    // 回溯
    let i = N
    let j = M
    const back: AlignGroup[] = []
    if (!get(N, M)) throw new Error('对齐失败：带宽不足')
    while (i > 0 || j > 0) {
      const c = get(i, j)!
      back.push({ relation: c.rel as AlignGroup['relation'], units: [i - c.a, i], words: [j - c.b, j] })
      i -= c.a
      j -= c.b
    }
    groups.push(...back.reverse())
    for (const g of groups) if (g.relation !== 'missing' && g.relation !== 'extra') assign(g.units[0], g.units[1], g.words[0], g.words[1], g.relation)
  } else if (N) {
    groups.push({ relation: 'missing', units: [0, N], words: [0, 0] })
  }

  // 补洞：段界 → 语音首尾
  const bStart = o.startMs ?? (M ? W[0].startMs : 0)
  const bEnd = Math.max(bStart, o.endMs ?? (M ? W[M - 1].endMs : bStart))
  fillGaps(0, N, bStart, bEnd)
  return { units: finalize(units, timed as Omit<AlignedUnit, keyof LexUnit>[], bStart, bEnd, o), groups, fast }
}

/** 落到整数毫秒（或帧）：起点向下、止点向上取整；单调、不重叠、不越段界、至少 1 帧 / minMs */
function finalize(units: LexUnit[], t: Omit<AlignedUnit, keyof LexUnit>[], bStart: number, bEnd: number, o: AlignOptions): AlignedUnit[] {
  const tick = o.frameMs && o.frameMs > 0 ? o.frameMs : 1
  const min = o.frameMs && o.frameMs > 0 ? 1 : Math.max(1, Math.round(o.minMs ?? 20))
  const lo = Math.ceil(bStart / tick - EPS)
  const hi = Math.max(lo, Math.floor(bEnd / tick + EPS))
  const n = units.length
  const s = t.map((x) => Math.min(hi, Math.max(lo, Math.floor(x.startMs / tick + EPS))))
  const e = t.map((x) => Math.min(hi, Math.max(lo, Math.ceil(x.endMs / tick - EPS))))
  for (let i = 0; i < n; i++) {
    if (i) s[i] = Math.max(s[i], e[i - 1])
    e[i] = Math.max(e[i], s[i] + min)
  }
  for (let i = n - 1; i >= 0; i--) {
    e[i] = Math.min(e[i], i === n - 1 ? hi : s[i + 1])
    s[i] = Math.max(lo, Math.min(s[i], e[i] - min))
  }
  // 段太短放不下时，从前往后再压一遍保证单调（个别单元可能 < min，属于段界本身不够）
  for (let i = 1; i < n; i++) if (s[i] < e[i - 1]) { s[i] = e[i - 1]; e[i] = Math.max(e[i], s[i]) }
  const ms = (v: number) => Math.round(v * tick)
  return units.map((u, i) => ({ ...u, startMs: ms(s[i]), endMs: ms(e[i]), approx: t[i].approx, relation: t[i].relation, words: t[i].words }))
}

/** 段无词级时间：按字数权重把段时长切给每个显示单元，全部标 approx */
export function interpolateWords(seg: { startMs: number; endMs: number; text: string }, o: Omit<AlignOptions, 'startMs' | 'endMs'> = {}): AlignedUnit[] {
  return alignUnits(lexicalUnits(seg.text), [], { ...o, startMs: seg.startMs, endMs: seg.endMs }).units
}

// ---------- 按短语定位（analyze.tiles 的 around） ----------

export interface PhraseHit {
  /** 命中的词下标 [from, to) */
  from: number
  to: number
  startMs: number
  endMs: number
}

/**
 * 去标点 / 空白 / 大小写后，在词序列里找连续几个词拼起来恰好等于短语的所有位置（起止都在词边界上）。
 */
export function findPhrase(words: { text: string; startMs: number; endMs: number }[], phrase: string): PhraseHit[] {
  const target = normalizeText(phrase)
  if (!target) return []
  const norms = words.map((w) => normalizeText(w.text))
  const hits: PhraseHit[] = []
  for (let i = 0; i < words.length; i++) {
    if (!norms[i] || !target.startsWith(norms[i])) continue
    let acc = ''
    for (let j = i; j < words.length; j++) {
      acc += norms[j]
      if (acc === target) { hits.push({ from: i, to: j + 1, startMs: words[i].startMs, endMs: words[j].endMs }); break }
      if (!target.startsWith(acc)) break
    }
  }
  return hits
}
