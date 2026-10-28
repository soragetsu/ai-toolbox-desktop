/**
 * 自定义层脚本的出片前静态预检（docs/TASK-CUSTOM-PRELINT.md）：
 * 逐帧比对要把层渲两遍才发现「脚本有跨帧状态」，而这类问题静态就能查。这里只报高置信的模式：
 *   - 模块级可变状态被 __frame（及它调用的辅助函数）改写：let / var 计数器、累加器、上一帧缓存、不断增长的数组等；
 *   - 读时钟 / 不可复现的随机数 / 自己驱动的定时器。
 *
 * 不是正则一把梭：先把注释、字符串、模板字面量、正则字面量抹成空白（行号不变），再配对括号，
 * 定位 __frame 的函数体和它调用到的顶层辅助函数，只在这些范围里找「对外层变量的写」。
 * 宁可漏报（运行时还有逐帧比对兜底）也不误报：只在 __frame 里读、在 __setup 里写的变量（元素引用 / 画布 / 预计算数据）、
 * 每帧开头先重置的临时变量、f 无关的惰性初始化、局部同名变量都放行。
 */

export type PrelintCode = 'cross-frame-state' | 'clock' | 'random' | 'timer'

export interface PrelintIssue {
  /** main.js 里的行号（1 起） */
  line: number
  code: PrelintCode
  /** 中文说明（含命中的那行代码） */
  message: string
  /** 修正建议 */
  hint: string
}

export interface PrelintOptions {
  /** false = 预检关闭，直接放行（逐帧比对仍会兜底） */
  enabled?: boolean
}

// ---------- 抹掉注释 / 字符串 / 模板文本 / 正则字面量（保留长度与换行） ----------

const REGEX_PREV = new Set('(,=:[!&|?{};+-*%<>~^'.split(''))
const REGEX_WORDS = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'void', 'delete', 'throw', 'new', 'yield', 'await'])

export function blankSource(src: string): string {
  const out = src.split('')
  const n = src.length
  const mask = (a: number, b: number) => { for (let i = a; i < b; i++) if (out[i] !== '\n' && out[i] !== '\r') out[i] = ' ' }
  const tpl: number[] = []
  /** 模板文本：从 start 起到 ` 结束，或到 ${ 切回代码模式 */
  const scanTpl = (start: number): number => {
    let j = start
    while (j < n) {
      const c = src[j]
      if (c === '\\') { j += 2; continue }
      if (c === '`') { mask(start, j); return j + 1 }
      if (c === '$' && src[j + 1] === '{') { mask(start, j); tpl.push(0); return j + 2 }
      j++
    }
    mask(start, n)
    return n
  }
  let prev = ''
  let prevWord = ''
  let i = 0
  while (i < n) {
    const ch = src[i]
    const nx = src[i + 1]
    if (ch === '/' && nx === '/') { const j = src.indexOf('\n', i); const e = j < 0 ? n : j; mask(i, e); i = e; continue }
    if (ch === '/' && nx === '*') { const j = src.indexOf('*/', i + 2); const e = j < 0 ? n : j + 2; mask(i, e); i = e; continue }
    if (ch === '"' || ch === "'") {
      let j = i + 1
      while (j < n && src[j] !== ch && src[j] !== '\n') j += src[j] === '\\' ? 2 : 1
      mask(i + 1, Math.min(j, n))
      i = j + 1; prev = ch; prevWord = ''
      continue
    }
    if (ch === '`') { i = scanTpl(i + 1); prev = '`'; prevWord = ''; continue }
    if (tpl.length && ch === '{') tpl[tpl.length - 1]++
    if (tpl.length && ch === '}') {
      if (tpl[tpl.length - 1] === 0) { tpl.pop(); i = scanTpl(i + 1); prev = '`'; prevWord = ''; continue }
      tpl[tpl.length - 1]--
    }
    if (ch === '/' && (prev === '' || REGEX_PREV.has(prev) || REGEX_WORDS.has(prevWord))) {
      let j = i + 1
      let cls = false
      let ok = false
      while (j < n && src[j] !== '\n') {
        const c = src[j]
        if (c === '\\') { j += 2; continue }
        if (c === '[') cls = true
        else if (c === ']') cls = false
        else if (c === '/' && !cls) { ok = true; break }
        j++
      }
      if (ok) {
        mask(i + 1, j)
        i = j + 1
        while (i < n && /[a-z]/i.test(src[i])) i++
        prev = ')'; prevWord = ''
        continue
      }
    }
    const w = /^[\w$]+/.exec(src.slice(i, i + 80))
    if (w) { prevWord = w[0]; prev = 'a'; i += w[0].length; continue }
    if (!/\s/.test(ch)) { prev = ch; prevWord = '' }
    i++
  }
  return out.join('')
}

// ---------- 结构：括号配对、函数、声明 ----------

const WORD = /[A-Za-z_$][\w$]*/g
const words = (s: string) => [...s.matchAll(WORD)].map((m) => m[0])
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function pairBrackets(c: string): Int32Array {
  const close = new Int32Array(c.length).fill(-1)
  const st: number[] = []
  const want: Record<string, string> = { '(': ')', '[': ']', '{': '}' }
  for (let i = 0; i < c.length; i++) {
    const ch = c[i]
    if (ch === '(' || ch === '[' || ch === '{') st.push(i)
    else if (ch === ')' || ch === ']' || ch === '}') {
      const o = st.pop()
      if (o !== undefined && want[c[o]] === ch) close[o] = i
    }
  }
  return close
}

const skipWs = (c: string, k: number) => { while (k < c.length && /\s/.test(c[k])) k++; return k }

/** 表达式结束位置：depth 0 的 , ; ) ] } 或「语句已写完」的换行 */
function exprEnd(c: string, close: Int32Array, from: number, limit = c.length): number {
  let k = from
  while (k < limit) {
    const ch = c[k]
    if (ch === '(' || ch === '[' || ch === '{') { if (close[k] < 0) return limit; k = close[k] + 1; continue }
    if (ch === ',' || ch === ';' || ch === ')' || ch === ']' || ch === '}') return k
    if (ch === '\n') {
      let a = k - 1
      while (a >= from && /\s/.test(c[a])) a--
      const b = skipWs(c, k + 1)
      if (a < from || '=+-*/%&|?:,(<>!^~'.includes(c[a]) || (b < limit && '.?:+-*/%&|,=<>^'.includes(c[b]))) { k++; continue }
      return k
    }
    k++
  }
  return limit
}

interface Fn { params: string[]; start: number; end: number }

function parseFn(c: string, close: Int32Array, from: number): Fn | { ref: string } | undefined {
  let k = skipWs(c, from)
  const as = /^async\b\s*/.exec(c.slice(k, k + 12))
  if (as && !/^async\s*=>/.test(c.slice(k, k + 12))) k = skipWs(c, k + as[0].length)
  if (c.startsWith('function', k) && !/[\w$]/.test(c[k + 8] ?? '')) {
    k = skipWs(c, k + 8)
    if (c[k] === '*') k = skipWs(c, k + 1)
    const nm = /^[A-Za-z_$][\w$]*/.exec(c.slice(k, k + 80))
    if (nm) k = skipWs(c, k + nm[0].length)
    if (c[k] !== '(' || close[k] < 0) return undefined
    const p = k
    k = skipWs(c, close[p] + 1)
    if (c[k] !== '{' || close[k] < 0) return undefined
    return { params: words(c.slice(p + 1, close[p])), start: k, end: close[k] + 1 }
  }
  let params: string[]
  if (c[k] === '(') {
    if (close[k] < 0) return undefined
    params = words(c.slice(k + 1, close[k]))
    k = skipWs(c, close[k] + 1)
  } else {
    const id = /^[A-Za-z_$][\w$]*/.exec(c.slice(k, k + 80))
    if (!id) return undefined
    const after = skipWs(c, k + id[0].length)
    if (c.startsWith('=>', after)) { params = [id[0]]; k = after }
    else return /^[ \t]*($|[;\n\r}])/.test(c.slice(k + id[0].length, k + id[0].length + 40)) ? { ref: id[0] } : undefined
  }
  if (!c.startsWith('=>', k)) return undefined
  k = skipWs(c, k + 2)
  if (c[k] === '{') return close[k] < 0 ? undefined : { params, start: k, end: close[k] + 1 }
  return { params, start: k, end: exprEnd(c, close, k) }
}

interface Decl { name: string; kind: string; pos: number; init: string; initStart: number; pattern: boolean; inFor: boolean }

function scanDecls(c: string, close: Int32Array, from: number, to: number): Decl[] {
  const out: Decl[] = []
  const re = /(?<![\w$.])(let|const|var)\s+/g
  re.lastIndex = from
  let m: RegExpExecArray | null
  while ((m = re.exec(c)) && m.index < to) {
    const inFor = /\bfor\s*(?:await\s*)?\(\s*$/.test(c.slice(Math.max(0, m.index - 20), m.index))
    let k = m.index + m[0].length
    for (;;) {
      k = skipWs(c, k)
      let name = ''
      let pattern = false
      if (c[k] === '{' || c[k] === '[') {
        const e = close[k]
        if (e < 0) break
        for (const w of c.slice(k, e).matchAll(WORD)) out.push({ name: w[0], kind: m[1], pos: m.index, init: '', initStart: k, pattern: true, inFor })
        k = e + 1
        pattern = true
      } else {
        const mm = /^[A-Za-z_$][\w$]*/.exec(c.slice(k, k + 80))
        if (!mm) break
        name = mm[0]
        k += name.length
      }
      while (k < to && /[ \t]/.test(c[k])) k++
      let init = ''
      let initStart = k
      if (c[k] === '=' && c[k + 1] !== '=') {
        initStart = k + 1
        const e = exprEnd(c, close, k + 1, to)
        init = c.slice(k + 1, e)
        k = e
      }
      if (!pattern) out.push({ name, kind: m[1], pos: m.index, init, initStart, pattern, inFor })
      if (inFor) break
      if (c[k] === ',') { k++; continue }
      break
    }
  }
  return out
}

const CONTAINER_INIT = /^\s*(\[|\{|new\s+(Map|Set|Array|WeakMap|WeakSet|Object)\b|Array\s*\(|Object\.create\s*\()/

// ---------- 全局 API：时钟 / 随机数 / 定时器 ----------

const PREFIX = '(?:(?:window|globalThis|self)\\s*\\.\\s*)?'
const API_RULES: { re: RegExp; code: PrelintCode; what: string; hint: string }[] = [
  { re: new RegExp(`(?<![\\w$.])${PREFIX}Date\\s*\\.\\s*now\\b`, 'g'), code: 'clock', what: '读了当前时间 Date.now()', hint: '画面只能由帧号决定：用 f 或 ctx.t（秒）代替，例如 const t = ctx.t' },
  { re: /(?<![\w$.])new\s+Date\s*(?:\(\s*\)|(?=[;,)\]}\n]|$))|(?<![\w$.])Date\s*\(\s*\)/g, code: 'clock', what: '读了当前时间 new Date()', hint: '画面只能由帧号决定：用 f 或 ctx.t（秒）代替；要固定日期就传参数 new Date(2024, 0, 1)' },
  { re: new RegExp(`(?<![\\w$.])${PREFIX}performance\\s*\\.\\s*now\\b`, 'g'), code: 'clock', what: '读了 performance.now()', hint: '画面只能由帧号决定：用 f 或 ctx.t（秒）代替' },
  { re: /(?<![\w$.])Math\s*\.\s*random\b/g, code: 'random', what: '用了 Math.random()', hint: '随机数用 __rk.random(固定种子) 得到确定的伪随机函数，并在 __frame 里每帧重建：const rnd = __rk.random(42); rnd()' },
  { re: /(?<![\w$.])(?:(?:window|globalThis|self)\s*\.\s*)?crypto\s*\.\s*(?:randomUUID|getRandomValues)\b/g, code: 'random', what: '用了 crypto 随机数', hint: '随机数用 __rk.random(固定种子)，在 __frame 里每帧重建' },
  { re: new RegExp(`(?<![\\w$.])${PREFIX}(requestAnimationFrame|setTimeout|setInterval|requestIdleCallback)\\b`, 'g'), code: 'timer', what: '用了定时器 / requestAnimationFrame', hint: '不要自己驱动动画：渲染器会按帧号调用 __frame(f, ctx)，在里面把这一帧的画面直接算出来（用 f / ctx.t 做时间）' },
]

// ---------- 入口 ----------

export function lintCustomScript(source: string, opts: PrelintOptions = {}): PrelintIssue[] {
  if (opts.enabled === false) return []
  const c = blankSource(source)
  const close = pairBrackets(c)
  const lineStarts = [0]
  for (let i = 0; i < source.length; i++) if (source[i] === '\n') lineStarts.push(i + 1)
  const lineAt = (pos: number) => { let lo = 0, hi = lineStarts.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (lineStarts[mid] <= pos) lo = mid; else hi = mid - 1 } return lo + 1 }
  const snippet = (pos: number) => {
    const l = lineAt(pos) - 1
    return source.slice(lineStarts[l], lineStarts[l + 1] ?? source.length).trim().replace(/\s+/g, ' ').slice(0, 70)
  }
  const issues: PrelintIssue[] = []
  const seen = new Set<string>()
  const add = (pos: number, code: PrelintCode, what: string, hint: string) => {
    const line = lineAt(pos)
    const key = `${line}:${code}`
    if (seen.has(key) || issues.length >= 30) return
    seen.add(key)
    issues.push({ line, code, message: `${what}：${snippet(pos)}`, hint })
  }

  for (const r of API_RULES) for (const m of c.matchAll(r.re)) add(m.index!, r.code, r.what, r.hint)
  lintCrossFrameState(c, close, add)
  return issues.sort((a, b) => a.line - b.line)
}

function lintCrossFrameState(c: string, close: Int32Array, add: (pos: number, code: PrelintCode, what: string, hint: string) => void) {
  const decls = scanDecls(c, close, 0, c.length)
  const blocks: { o: number; e: number }[] = []
  for (let i = 0; i < c.length; i++) if (c[i] === '{' && close[i] > 0) blocks.push({ o: i, e: close[i] })
  /** 最里层包住 pos 的花括号块（没有 = 文件顶层） */
  const enclosing = (pos: number) => { let best: { o: number; e: number } | undefined; for (const b of blocks) if (b.o < pos && pos < b.e && (!best || b.o > best.o)) best = b; return best }

  // 具名函数表（顶层辅助函数；__frame 可能指向其中一个）
  const fns = new Map<string, Fn>()
  for (const m of c.matchAll(/(?<![\w$.])function\s*\*?\s*([A-Za-z_$][\w$]*)\s*\(/g)) {
    const f = parseFn(c, close, m.index!)
    if (f && 'start' in f && !fns.has(m[1])) fns.set(m[1], f)
  }
  for (const d of decls) {
    if (d.pattern || d.inFor || fns.has(d.name) || !d.init) continue
    const f = parseFn(c, close, d.initStart)
    if (f && 'start' in f) fns.set(d.name, f)
  }

  // 定位 __frame
  let root: Fn | undefined
  let rootAt = -1
  for (const m of c.matchAll(/(?<![\w$])(?:(?:window|globalThis|self)\s*\.\s*)?__frame\s*=(?![=>])/g)) {
    const f = parseFn(c, close, m.index! + m[0].length)
    if (f && m.index! > rootAt) { rootAt = m.index!; root = 'ref' in f ? fns.get(f.ref) : f }
  }
  for (const m of c.matchAll(/(?<![\w$.])function\s*__frame\s*\(/g)) {
    const f = parseFn(c, close, m.index!)
    if (f && 'start' in f && m.index! > rootAt) { rootAt = m.index!; root = f }
  }
  if (!root) return
  const frame = root

  // __frame 本体 + 它（传递地）调用到的辅助函数
  const regions: Fn[] = [frame]
  for (let i = 0; i < regions.length; i++) {
    const text = c.slice(regions[i].start, regions[i].end)
    for (const m of text.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/g)) {
      const f = fns.get(m[1])
      if (f && !regions.some((r) => f.start >= r.start && f.end <= r.end)) regions.push(f)
    }
  }

  // 候选状态：声明在 __frame 外层作用域里的 let / var（const 只认空容器，用来抓 push 之类）
  const outer = (d: Decl) => {
    if (d.pattern || d.inFor || (d.pos >= frame.start && d.pos < frame.end)) return false
    const b = enclosing(d.pos)
    return !b || (b.o < frame.start && frame.end <= b.e + 1)
  }
  const states = new Map<string, { container: boolean }>()
  for (const d of decls) {
    if (states.has(d.name) || !outer(d)) continue
    const container = CONTAINER_INIT.test(d.init)
    if (d.kind === 'const' && !container) continue
    states.set(d.name, { container })
  }
  if (!states.size) return

  const frameWords = new Set(frame.params)
  const COMPOUND = '(?:\\*\\*|<<|>>>?|&&|[-+*/%^&|])='
  const reported = new Set<string>()

  for (const region of regions) {
    const body = c.slice(region.start, region.end)
    const base = region.start
    const locals = new Set<string>([...region.params, ...scanDecls(c, close, region.start, region.end).map((d) => d.name)])
    for (const m of body.matchAll(/(?<![\w$.])function\s*\*?\s*([A-Za-z_$][\w$]*)/g)) locals.add(m[1])
    const top = (pos: number) => { const b = enclosing(pos); return !b || b.o < region.start || b.o === region.start }

    for (const [name, { container }] of states) {
      if (locals.has(name) || reported.has(name)) continue
      const n = esc(name)
      const W = `(?<![\\w$.])${n}(?![\\w$])`
      const occ: number[] = []
      for (const m of body.matchAll(new RegExp(W, 'g'))) {
        // 对象字面量的键（{ name: 1 }）不是引用
        const before = body.slice(0, m.index).trimEnd().slice(-1)
        const after = body.slice(m.index! + name.length).trimStart()[0]
        if ((before === '{' || before === ',') && after === ':' && body[body.slice(m.index! + name.length).search(/\S/) + m.index! + name.length + 1] !== ':') continue
        occ.push(m.index!)
      }
      if (!occ.length) continue

      const rhsOf = (eq: number) => c.slice(base + eq, exprEnd(c, close, base + eq, region.end))
      const mentions = (s: string) => new RegExp(W).test(s)
      const hit = (pos: number, how: string) => {
        reported.add(name)
        add(base + pos, 'cross-frame-state', `模块级变量「${name}」在 __frame 里被${how}，下一帧依赖上一帧留下的值（逐帧比对会判成不确定）`,
          `每帧从 f 重新算，别累加 / 缓存：例如 ${name} 改成 __frame 里的局部量（const ${name} = f * 步长 或闭式公式）；一次性准备的元素 / 数据放在 __setup 里；粒子 / 轨迹用 __rk.random(固定种子) 按 f 重算`)
      }

      // 每帧开头先重置（顶层语句、新值不依赖旧值）= 帧内临时变量，放行
      const p0 = occ[0]
      const head = body.slice(p0)
      const plain0 = new RegExp(`^${n}\\s*=(?![=>])`).exec(head)
      if (top(base + p0) && (
        (plain0 && !mentions(rhsOf(p0 + plain0[0].length))) ||
        new RegExp(`^${n}\\s*\\.\\s*(?:length\\s*=\\s*0\\b|clear\\s*\\(|splice\\s*\\(\\s*0\\b)`).test(head)
      )) continue

      const guarded = new RegExp(`(?<![\\w$.])!\\s*${n}(?![\\w$])|${W}\\s*[!=]==?\\s*(?:null|undefined)\\b|typeof\\s+${n}\\b`).test(body)

      // 自增 / 复合赋值：一定读了旧值
      const inc = new RegExp(`${W}\\s*(?:\\+\\+|--)|(?:\\+\\+|--)\\s*${n}(?![\\w$])|${W}\\s*${COMPOUND}(?!=)`).exec(body)
      if (inc) { hit(inc.index, `改写（${snippetOf(body, inc.index)}）`); continue }

      // 普通赋值：新值引用了自己 / 先读后写；带「为空才赋值」守卫的惰性初始化只在新值依赖 f 时才算
      const plain = new RegExp(`${W}\\s*=(?![=>])`, 'g')
      let flagged = false
      for (const m of body.matchAll(plain)) {
        const rhs = rhsOf(m.index! + m[0].length)
        const dependsOnOld = mentions(rhs) || occ.some((p) => p < m.index!)
        const dependsOnFrame = words(rhs).some((w) => frameWords.has(w))
        if (guarded ? dependsOnFrame : dependsOnOld) { hit(m.index!, `改写（${snippetOf(body, m.index!)}）`); flagged = true; break }
      }
      if (flagged || !container) continue

      // 容器：push / pop / splice 等原地改，或 x.a += 1 / x[k] = x[k] + 1
      const mut = new RegExp(`${W}\\s*\\.\\s*(?:push|unshift|pop|shift|splice|reverse)\\s*\\(`).exec(body)
      if (mut) { hit(mut.index, `原地修改（${snippetOf(body, mut.index)}）`); continue }
      const member = new RegExp(`${W}(?:\\s*\\.\\s*[\\w$]+|\\s*\\[[^\\]\\n]*\\])+\\s*(?:(${COMPOUND}|\\+\\+|--)|=(?![=>]))`, 'g')
      for (const m of body.matchAll(member)) {
        if (m[1] || mentions(rhsOf(m.index! + m[0].length))) { hit(m.index!, `原地修改（${snippetOf(body, m.index!)}）`); break }
      }
    }
  }
}

const snippetOf = (body: string, pos: number) => body.slice(pos).split('\n')[0].trim().slice(0, 40)

/** 预检结果 → 加载失败报告用的 message / hint / where（where 是 main.js:首个命中的行号） */
export function prelintReport(issues: PrelintIssue[], file = 'main.js'): { message: string; hint: string; where: string } {
  const shown = issues.slice(0, 5).map((i) => `${file}:${i.line} ${i.message}`)
  const more = issues.length > 5 ? `；另有 ${issues.length - 5} 处` : ''
  const hints = [...new Set(issues.slice(0, 3).map((i) => i.hint))].join('；')
  return {
    message: `预检发现 ${issues.length} 处会让同一帧画出不同结果的写法（出片前拦下，省掉逐帧比对）：${shown.join('；')}${more}`,
    hint: `${hints}。确认是误报时可在 layer.json 写 "prelint": false 关掉预检（逐帧比对仍会检查）`,
    where: `${file}:${issues[0].line}`,
  }
}
