/**
 * 命令审批前的「失败即拒绝」规则（docs/DSH.md「D0 实测结论」）：审批卡只能展示命令原文和本任务 write / edit 写过的脚本，
 * 凡是会执行卡上看不到的内容的写法一律直接拒绝（不送审），并给模型一句能照着改的中文原因。
 *
 * 拒绝：-EncodedCommand / base64 解码、Invoke-Expression / iex / 动态脚本块、Start-Process / Start-Job / 后台 `&` 等另起进程、
 * `& <路径>` / 点源 / 解释器执行本任务没写过（或不在本任务工作区）的脚本、执行目标是变量 / 括号表达式 / 通配符、
 * 管道 / 重定向喂给解释器、执行脚本的命令里夹带其它语句（防止先换掉脚本再执行）。
 *
 * 这是保守的词法检查（不是完整的 PowerShell / bash 解析器）：宁可误拒，拒绝原因里告诉模型「先用 write 写成脚本再执行」。
 */

export type ShellDialect = 'pwsh' | 'bash'

export interface KnownArtifact {
  path: string
  size: number
}

export interface ShellRuleOptions {
  dialect: ShellDialect
  /** 'command' = 送审的命令；'script' = 命令要执行的脚本内容（不许再执行别的脚本） */
  mode: 'command' | 'script'
  /** 路径 → 本任务 write / edit 写过、在本任务工作区里、现在存在的文件绝对路径；否则 undefined */
  written: (path: string) => string | undefined
  /** 路径 → 本任务工作区 / 已登记产物 / data 下现存的只读文件；执行脚本时绝不使用这条通道 */
  knownArtifact?: (path: string) => KnownArtifact | undefined
  /** 脚本模式下用于提示的脚本名 */
  label?: string
}

export type ShellRuleVerdict = { ok: true; exec: string[] } | { ok: false; error: string }

type Tok = { t: 'w'; v: string; dyn: boolean; quoted: boolean } | { t: 's'; v: string }

export const RULE_MSG = {
  encoded: '不允许 -EncodedCommand / base64 解码后执行：审批卡看不到真正要执行的内容，已拒绝。请把命令明文写出来，或先用 write 写成脚本再执行',
  eval: '不允许 Invoke-Expression / iex / Invoke-Command / 动态脚本块等「把字符串当代码执行」的写法：审批卡看不到最终执行的内容，已拒绝。请先用 write 写成脚本（.ps1）再用 & .\\脚本名.ps1 执行',
  background: '不允许 Start-Process / Start-Job / 后台 & / 计划任务 / COM 等另起进程的写法：它会脱离这次审批继续运行，已拒绝。请直接在前台执行命令，或先用 write 写成脚本再执行',
  dynTarget: '& / . / 解释器后面的执行目标必须是写死的路径：变量、括号表达式、通配符审批卡没法展示，已拒绝。请先用 write 写成脚本，再用 & .\\脚本名.ps1 执行',
  pipeInterp: '不允许把内容通过管道 / 重定向交给解释器（pwsh / python / node / bash 等）执行：审批卡看不到，已拒绝。请先用 write 写成脚本再执行',
  inlineDyn: '解释器的内联代码（-c / -Command / -e 等）必须是写死的字符串，不能含变量、子表达式或转义：审批卡看不到展开后的内容，已拒绝。请先用 write 写成脚本再执行',
}

const unwritten = (v: string) => `脚本 / 可执行文件 ${v} 不是本任务用 write / edit 写的（或不是本任务已知产物、或不存在），已拒绝。执行脚本前请先用 write 把它写进本任务工作区；只读检查产物请用 ffprobe 或 Get-Content -TotalCount`
const extRunner = (name: string) => `不允许调用 ${name}：它会执行审批卡看不到的内容或另起进程，已拒绝。请用 pwsh 语法直接写命令，或先用 write 写成 .ps1 脚本再执行`

export const SHELL_CORRECT_EXAMPLE = `✅ 正确写法（只读检查产物）：\n  & ffprobe -v error -show_entries format=duration -of csv=p=0 'C:\\…\\composite.mp4'\n✅ 正确写法（脚本要单独一条）：\n  & .\\check.ps1 -Path 'C:\\…\\composite.mp4'`
export const withShellExample = (error: string) => `${error}\n${SHELL_CORRECT_EXAMPLE}`

/** 会被当成脚本 / 程序执行的扩展名（.ts 不算：剪辑里常见的 MPEG-TS 视频；ts 脚本由解释器规则拦） */
const RUNNABLE_EXT = /\.(ps1|psm1|psd1|ps1xml|bat|cmd|sh|bash|zsh|fish|js|mjs|cjs|py|pyw|rb|pl|php|lua|vbs|vbe|jse?|wsf|wsh|hta|sct|reg|inf|scr|msc|lnk|url|exe|com|msi|msp|dll|cpl|jar|pif|appx|msix)$/i

const ENCODED_RE = /(?<![\w-])[-/](ec|en|enc|enco|encod|encode|encoded\w*)(?![\w-])|frombase64|\bbase64\s+-{1,2}d|\bcertutil\b/
const EVAL_RE = /(?<![\w-])(invoke-expression|iex|invoke-command|icm|eval|set-alias|new-alias|sal|nal)(?![\w-])|scriptblock\]?\s*::\s*create|invokecommand|invokescript|newscriptblock|\.invoke(returnasis|withcontext)?\s*\(|\$executioncontext|assembly\]\s*::\s*load|add-type[^;\n|]*-(literal)?path/
const BACKGROUND_RE = /(?<![\w-])(start-process|saps|start-job|sajb|start-threadjob|receive-job|register-scheduledjob|register-scheduledtask|new-scheduledtask\w*|schtasks|invoke-wmimethod|invoke-cimmethod|new-ciminstance|new-service|start-service|set-service|invoke-item|ii|nohup|setsid|disown|crontab|wmic|register-objectevent|register-engineevent|register-wmievent|new-pssession|enter-pssession)(?![\w-])|-asjob(?![\w-])|-comobject|diagnostics\.process|processstartinfo|\[process\]|wscript\.shell|shell\.application/
/** 作为命令名时直接拒绝：外部执行器 / 另起进程 */
const REJECT_CMDS = new Set(['cmd', 'mshta', 'wscript', 'cscript', 'rundll32', 'regsvr32', 'msiexec', 'bitsadmin', 'explorer', 'forfiles', 'conhost', 'runas', 'at', 'pcalua', 'scriptrunner', 'wt', 'screen', 'tmux', 'xargs', 'exec', 'env', 'nice', 'timeout', 'time', 'watch', 'sudo'])

interface Interp { inline: RegExp; file?: RegExp; reject?: RegExp; value?: RegExp; sub?: RegExp; inlinePositional?: boolean }
const PWSH: Interp = {
  inline: /^[-/](c|co|com|comm|comma|comman|command|cwa|commandwithargs)$/i,
  file: /^[-/](f|fi|fil|file)$/i,
  reject: /^[-/](e|ec|en\w*)$/i,
  value: /^[-/](ex|ep|exe\w*|w|wi|win\w*|o|of|outputformat|if|inputformat|wd|workingdirectory|configurationname|settingsfile|version|v|psconsolefile|custompipename)$/i,
  inlinePositional: true,
}
const POSIX_SH: Interp = { inline: /^-[a-z]*c[a-z]*$/, reject: /^--(rcfile|init-file)$/, value: /^-o$/ }
const NODE: Interp = { inline: /^(-e|--eval|-p|--print)$/, reject: /^(-r|--require|--import|--loader|--experimental-loader)$/ }
const INTERPRETERS: Record<string, Interp> = {
  pwsh: PWSH, powershell: PWSH, powershell_ise: PWSH,
  bash: POSIX_SH, sh: POSIX_SH, zsh: POSIX_SH, dash: POSIX_SH, ksh: POSIX_SH, fish: POSIX_SH,
  python: { inline: /^-(c|m)$/ }, python3: { inline: /^-(c|m)$/ }, py: { inline: /^-(c|m)$/ }, pythonw: { inline: /^-(c|m)$/ },
  node: NODE, tsx: NODE, 'ts-node': NODE,
  deno: { ...NODE, sub: /^(run|x)$/ }, bun: { ...NODE, sub: /^(run|x)$/ },
  ruby: { inline: /^-e$/ }, perl: { inline: /^-e$/ }, php: { inline: /^-r$/ }, lua: { inline: /^-e$/ },
}

const SMART = (s: string) => s.replace(/[\u2018\u2019\u201a\u201b]/g, "'").replace(/[\u201c\u201d\u201e\u201f]/g, '"').replace(/[\u2013\u2014\u2015]/g, '-')

/** 词法切分：词（带是否含变量 / 转义）与分隔符（; | & && || 换行 ( ) { }） */
function lex(src: string, dialect: ShellDialect): Tok[] {
  const out: Tok[] = []
  const esc = dialect === 'pwsh' ? '`' : '\\'
  let cur = ''
  let dyn = false
  let quoted = false
  let has = false
  const flush = () => {
    if (has) out.push({ t: 'w', v: cur, dyn, quoted })
    cur = ''
    dyn = false
    quoted = false
    has = false
  }
  for (let i = 0; i < src.length; i++) {
    const c = src[i]
    if (c === ' ' || c === '\t' || c === '\r') { flush(); continue }
    if (c === '\n') { flush(); out.push({ t: 's', v: '\n' }); continue }
    if (c === '#' && !has) {
      // 注释：审批卡上照样看得到，跳过
      while (i + 1 < src.length && src[i + 1] !== '\n') i++
      continue
    }
    if (dialect === 'pwsh' && c === '<' && src[i + 1] === '#' && !has) {
      const end = src.indexOf('#>', i + 2)
      i = end < 0 ? src.length : end + 1
      continue
    }
    if (c === esc) {
      // 转义：pwsh 行尾续行（` + 换行）照常；其余一律当动态内容
      if (dialect === 'pwsh' && (src[i + 1] === '\n' || (src[i + 1] === '\r' && src[i + 2] === '\n'))) { i += src[i + 1] === '\r' ? 2 : 1; continue }
      dyn = true
      has = true
      if (i + 1 < src.length) cur += src[++i]
      continue
    }
    if (c === "'") {
      has = true
      quoted = true
      for (i++; i < src.length; i++) {
        if (src[i] === "'") {
          if (dialect === 'pwsh' && src[i + 1] === "'") { cur += "'"; i++; continue }
          break
        }
        cur += src[i]
      }
      continue
    }
    if (c === '"') {
      has = true
      quoted = true
      for (i++; i < src.length; i++) {
        const d = src[i]
        if (d === esc) { dyn = true; cur += src[++i] ?? ''; continue }
        if (d === '"') {
          if (dialect === 'pwsh' && src[i + 1] === '"') { cur += '"'; i++; continue }
          break
        }
        if (d === '$') dyn = true
        cur += d
      }
      continue
    }
    if (c === '$') {
      dyn = true
      has = true
      cur += c
      if (src[i + 1] === '{') {
        const end = src.indexOf('}', i + 2)
        cur += src.slice(i + 1, end < 0 ? src.length : end + 1)
        i = end < 0 ? src.length : end
      }
      continue
    }
    if (c === '&') {
      // 2>&1、>&2、&> 这类重定向属于词本身
      if (cur.endsWith('>') || src[i + 1] === '>') { cur += c; has = true; continue }
      flush()
      if (src[i + 1] === '&') { out.push({ t: 's', v: '&&' }); i++ } else out.push({ t: 's', v: '&' })
      continue
    }
    if (c === '|') {
      flush()
      if (src[i + 1] === '|') { out.push({ t: 's', v: '||' }); i++ } else out.push({ t: 's', v: '|' })
      continue
    }
    if (c === ';' || c === '(' || c === ')' || c === '{' || c === '}') {
      if (c === '(' && (cur.endsWith('$') || cur.endsWith('@'))) dyn = true
      flush()
      out.push({ t: 's', v: c })
      continue
    }
    if (c === '@' && !has && (src[i + 1] === '(' || src[i + 1] === '{')) { dyn = true }
    cur += c
    has = true
  }
  flush()
  return out
}

const pathLike = (v: string) => /[\\/]/.test(v) || /^[a-z]:/i.test(v) || v.startsWith('~') || v === '.' || v === '..'
const wildcard = (v: string) => /[*?[\]]/.test(v)
const cmdName = (v: string) => (v.split(/[\\/]/).pop() ?? v).toLowerCase().replace(/\.exe$/, '')

type Word = Extract<Tok, { t: 'w' }>
type ReadOnlySegment = { targets: Word[]; artifacts: KnownArtifact[] } | { error: string }

export const READ_ONLY_CONTENT_MAX = 20_000
const MEDIA_VALUE_FLAGS = new Set(['-v', '-loglevel', '-show_entries', '-of', '-output_format', '-select_streams', '-read_intervals'])
const CMDLET_VALUE_FLAGS = new Set(['-filter', '-include', '-exclude', '-encoding', '-readcount', '-tail', '-delimiter', '-credential', '-attributes', '-depth', '-property', '-name'])

function artifactTargets(targets: Word[], o: ShellRuleOptions): ReadOnlySegment {
  const artifacts: KnownArtifact[] = []
  for (const w of targets) {
    if (w.dyn || wildcard(w.v) || !w.v.trim() || /:\/\//.test(w.v)) return { error: unwritten(w.v) }
    const known = o.knownArtifact?.(w.v)
    const written = known ? undefined : o.written(w.v)
    const artifact = known ?? (written ? { path: written, size: 0 } : undefined)
    if (!artifact) return { error: unwritten(w.v) }
    artifacts.push(artifact)
  }
  return { targets, artifacts }
}

/** 只读命令单独解析：目标必须全是本任务已知产物；ffmpeg 有输出参数时不属于这条通道 */
function readOnlySegment(name: string, ws: Word[], o: ShellRuleOptions): ReadOnlySegment | undefined {
  const words = ws.slice(1)
  if (name === 'ffmpeg') {
    if (!words.some((w) => w.v.toLowerCase() === '-i')) return undefined
    const targets: Word[] = []
    for (let i = 0; i < words.length; i++) {
      const v = words[i].v.toLowerCase()
      if (v === '-i') {
        const target = words[++i]
        if (!target) return { error: unwritten('-i') }
        targets.push(target)
      } else if (MEDIA_VALUE_FLAGS.has(v)) i++
      else if (v.startsWith('-')) continue
      else return undefined
    }
    return artifactTargets(targets, o)
  }
  if (name === 'ffprobe') {
    const targets: Word[] = []
    for (let i = 0; i < words.length; i++) {
      const v = words[i].v.toLowerCase()
      if (v === '-i') {
        const target = words[++i]
        if (!target) return { error: unwritten('-i') }
        targets.push(target)
      } else if (MEDIA_VALUE_FLAGS.has(v)) i++
      else if (!v.startsWith('-')) targets.push(words[i])
    }
    return artifactTargets(targets, o)
  }
  if (!['get-item', 'get-childitem', 'test-path', 'get-content'].includes(name)) return undefined
  const targets: Word[] = []
  let totalCount: number | undefined
  for (let i = 0; i < words.length; i++) {
    const v = words[i].v.toLowerCase()
    if (v === '-path' || v === '-literalpath') {
      const target = words[++i]
      if (!target) return { error: unwritten(v) }
      targets.push(target)
      continue
    }
    if (name === 'get-content' && v === '-totalcount') {
      totalCount = Number(words[++i]?.v)
      if (!Number.isInteger(totalCount) || totalCount! <= 0) return { error: 'Get-Content 的 -TotalCount 要是大于 0 的整数，已拒绝' }
      continue
    }
    if (CMDLET_VALUE_FLAGS.has(v)) { i++; continue }
    if (!v.startsWith('-')) targets.push(words[i])
  }
  if (name !== 'get-childitem' && !targets.length) return { error: unwritten(name) }
  const checked = artifactTargets(targets, o)
  if ('error' in checked) return checked
  if (name === 'get-content' && totalCount === undefined) {
    const large = checked.artifacts.find((a) => a.size > READ_ONLY_CONTENT_MAX)
    if (large) return { error: `文件 ${large.path} 有 ${large.size} 字节，Get-Content 不带 -TotalCount 会一次读出过多内容，已拒绝。请加 -TotalCount <行数>` }
  }
  return checked
}

/** 对整条命令（或脚本内容）做规则检查；ok 时 exec = 将被执行的本任务脚本（绝对路径） */
export function checkShellRules(command: string, o: ShellRuleOptions): ShellRuleVerdict {
  const src = o.dialect === 'pwsh' ? SMART(command.replace(/\r\n/g, '\n')) : command.replace(/\r\n/g, '\n')
  // 关键字检查：去掉转义符和引号再查（防 i`ex、i''ex、e'v'al 之类拆写）
  const flat = (o.dialect === 'pwsh' ? src.replace(/[`'"]/g, '') : src.replace(/[\\'"]/g, '')).toLowerCase()
  if (ENCODED_RE.test(flat)) return no(RULE_MSG.encoded)
  if (EVAL_RE.test(flat)) return no(RULE_MSG.eval)
  if (BACKGROUND_RE.test(flat)) return no(RULE_MSG.background)

  const toks = lex(src.trim(), o.dialect)
  const exec: string[] = []
  const readOnlyTargets = new Set<Word>()
  const inScript = o.mode === 'script'
  const nested = (what: string) => no(`脚本 ${o.label ?? ''} 里又执行了别的脚本 / 外部执行目标（${what}），审批卡没法一并展示，已拒绝。请把要做的事合并进同一个脚本`)
  /** 执行目标：必须是写死的路径、指向本任务写过的文件 */
  const target = (w: Tok | undefined): { ok: true; abs: string } | { ok: false; error: string } => {
    if (!w || w.t !== 'w' || w.dyn || wildcard(w.v) || !w.v.trim()) return no(RULE_MSG.dynTarget)
    const abs = o.written(w.v)
    if (!abs) return no(unwritten(w.v))
    return { ok: true, abs }
  }
  const runTarget = (w: Tok | undefined): ShellRuleVerdict | undefined => {
    if (inScript) return nested(w && w.t === 'w' ? w.v : '动态目标')
    const r = target(w)
    if (!r.ok) return r
    exec.push(r.abs)
    return undefined
  }

  // 按分隔符切成语句
  type Seg = { words: Tok[]; call: boolean; afterPipe: boolean; next?: Tok }
  const segs: Seg[] = []
  let words: Tok[] = []
  let call = false
  let afterPipe = false
  for (let i = 0; i <= toks.length; i++) {
    const tk = toks[i]
    if (tk && tk.t === 'w') { words.push(tk); continue }
    // 语句后面的单个 & = 后台执行；赋值号后面的 & 是调用运算符（$r = & ./a.ps1）
    if (tk?.v === '&' && words.length && !/=$/.test((words[words.length - 1] as any).v)) return no(RULE_MSG.background)
    if (words.length || call) segs.push({ words, call, afterPipe, next: tk })
    if (tk?.v === '&') {
      call = true
      words = []
      continue
    }
    words = []
    call = false
    afterPipe = tk?.v === '|'
  }

  for (const seg of segs) {
    let ws = seg.words
    if (seg.call && !ws.length) {
      // & { ... } 脚本块内容在卡上可见；& ( ... ) / & $x 不行
      if (seg.next?.v === '{') continue
      return no(RULE_MSG.dynTarget)
    }
    // 跳过赋值 / 类型转换 / return 前缀：$x = .\a.ps1 也是执行
    let k = 0
    for (;;) {
      const w = ws[k]
      if (!w || w.t !== 'w') break
      if (/^\$[\w:]+$/.test(w.v) && ws[k + 1]?.t === 'w' && /^[-+*/%]?=$/.test((ws[k + 1] as any).v)) { k += 2; continue }
      const m = /^\$[\w:]+[-+*/%]?=(.+)$/.exec(w.v)
      if (m) {
        ws = [{ t: 'w', v: m[1], dyn: m[1].includes('$'), quoted: w.quoted }, ...ws.slice(k + 1)]
        k = 0
        break
      }
      if (/^\[[\w.[\]]+\]$/.test(w.v) || /^(return|throw|-not|!)$/i.test(w.v)) { k++; continue }
      break
    }
    ws = ws.slice(k)
    const head = ws[0] as Extract<Tok, { t: 'w' }> | undefined
    if (!head) continue
    if (seg.call) {
      if (head.dyn) return no(RULE_MSG.dynTarget)
      if (pathLike(head.v) || RUNNABLE_EXT.test(head.v) || /\.\w+$/.test(head.v)) {
        const r = runTarget(head)
        if (r) return r
        continue
      }
    }
    // 点源：. <路径> / source <路径>
    if (head.v === '.' && !head.quoted || (o.dialect === 'bash' && head.v === 'source')) {
      if (ws.length < 2) {
        if (seg.next?.v === '{') continue
        return no(RULE_MSG.dynTarget)
      }
      const r = runTarget(ws[1])
      if (r) return r
      continue
    }
    if (head.dyn) continue // $x 单独出现只是取值；$x.Invoke() 之类已被关键字规则拦
    const name = cmdName(head.v)
    if (pathLike(head.v) || (RUNNABLE_EXT.test(head.v) && !/\.exe$/i.test(head.v))) {
      const r = runTarget(head)
      if (r) return r
      continue
    }
    const readOnly = !inScript && readOnlySegment(name, ws as Word[], o)
    if (readOnly) {
      if ('error' in readOnly) {
        const pipeToInterpreter = segs.some((other) => {
          const next = other.words[0]
          return other.afterPipe && next?.t === 'w' && Boolean(INTERPRETERS[cmdName(next.v)])
        })
        if (!pipeToInterpreter) return no(readOnly.error)
      } else {
        for (const target of readOnly.targets) readOnlyTargets.add(target)
        continue
      }
    }
    if (REJECT_CMDS.has(name)) return no(extRunner(name))
    if (o.dialect === 'pwsh' && (name === 'start' || name === 'iex')) return no(name === 'iex' ? RULE_MSG.eval : RULE_MSG.background)
    const interp = INTERPRETERS[name]
    if (interp) {
      if (inScript) return nested(name) // 脚本里再起解释器：内容不在卡上
      if (seg.afterPipe) return no(RULE_MSG.pipeInterp)
      if (ws.some((w) => w.t === 'w' && /^<(?!<)/.test(w.v))) return no(RULE_MSG.pipeInterp)
      let subSkipped = false
      for (let i = 1; i < ws.length; i++) {
        const w = ws[i] as Extract<Tok, { t: 'w' }>
        const v = w.v
        if (interp.reject?.test(v)) return no(PWSH.reject!.test(v) && interp === PWSH ? RULE_MSG.encoded : `不允许 ${name} ${v}：它会加载审批卡看不到的文件，已拒绝。请先用 write 写成脚本再执行`)
        if (interp.inline.test(v)) {
          // 内联代码必须是写死的字符串（pwsh -c { ... } 脚本块也在卡上可见）；括号 / 变量展开后的内容卡上看不到
          const code = ws[i + 1] as Extract<Tok, { t: 'w' }> | undefined
          if (code ? code.dyn : !(interp === PWSH && seg.next?.v === '{')) return no(RULE_MSG.inlineDyn)
          break
        }
        if (interp.file?.test(v)) {
          const r = runTarget(ws[i + 1])
          if (r) return r
          break
        }
        if (interp.value?.test(v)) { i++; continue }
        if (v.startsWith('-')) continue
        if (interp.sub && !subSkipped && interp.sub.test(v)) { subSkipped = true; continue }
        // 第一个位置参数：脚本文件（pwsh 5.1 的位置参数是命令文本：不像路径时当内联代码）
        if (interp.inlinePositional && !pathLike(v) && !/\.\w+$/.test(v)) {
          if (w.dyn) return no(RULE_MSG.inlineDyn)
          break
        }
        const r = runTarget(w)
        if (r) return r
        break
      }
      continue
    }
    if (name === 'import-module' || name === 'ipmo') {
      for (const w of ws.slice(1)) {
        if (w.t !== 'w' || w.v.startsWith('-')) continue
        if (w.dyn || pathLike(w.v) || /\.\w+$/.test(w.v)) {
          const r = runTarget(w)
          if (r) return r
        }
      }
    }
  }

  if (!inScript) {
    // 命令里出现的脚本 / 可执行文件名都必须是本任务写过的（下载来的、别的任务的、工作区外的一律不行）
    for (const tk of toks) {
      if (tk.t !== 'w' || /:\/\//.test(tk.v) || wildcard(tk.v) || readOnlyTargets.has(tk)) continue
      const v = tk.v.replace(/^[<>]+|[,;]+$/g, '')
      if (!RUNNABLE_EXT.test(v)) continue
      if (/\.exe$/i.test(v) && !pathLike(v)) continue // ffmpeg.exe 之类：PATH 里的程序
      if (tk.dyn) return no(RULE_MSG.dynTarget)
      if (!o.written(v)) return no(unwritten(v))
    }
    // 执行脚本的命令只能单独一条：防止同一条命令里先下载 / 改写脚本再执行，老板看到的不是实际执行的内容
    if (exec.length && (toks.some((tk) => tk.t === 's' && tk.v !== '&') || toks.filter((tk) => tk.t === 's').length > 1 || exec.length > 1)) {
      return no(`执行脚本的命令只能单独一条（例如 & .\\run.ps1 参数），不能和下载 / 改写文件等其它语句写在一起，否则老板看到的脚本在执行前就可能被换掉，已拒绝。请拆成多条命令分别提交`)
    }
  }
  return { ok: true, exec: [...new Set(exec)] }
}

const no = (error: string) => ({ ok: false as const, error: withShellExample(error) })
