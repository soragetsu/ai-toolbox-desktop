import { lstatSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, isAbsolute, relative, resolve, sep, win32 } from 'node:path'
import type { ToolDefinition } from '@toolbox/plugin-sdk'
import { SHELL_DISABLED_CODE, SHELL_DISABLED_MESSAGE } from '@toolbox/office'
import type { ToolGate } from '../core'
import { checkShellRules, type ShellDialect } from './shell-rules'

/**
 * dsh 内置工具（tool-fs / persistent-pwsh|bash）的宿主侧管控（docs/DSH.md「D0 实测结论」）。
 *
 * dsh 进程里的 toolbox-bridge 插件在 `tools/pre-execute` 钩子里把每次内置工具调用发到本地桥
 * `POST /tools/precheck`，由这里决定放行与否（出错一律拒绝）：
 * - 会话没被授予这个内置工具 → 拒绝（非办公室会话、没勾能力的员工都走这里）；
 * - 带 sandbox_permissions（申请提升沙箱权限）→ 拒绝；
 * - 读 / 写 / 编辑：路径必须落在本任务工作区里（dsh 自己的 workspace-write 只管写、而且根是所有任务的上级目录）；
 * - shell：先看命令行能力开没开（shellSwitch：总开关默认关，或本任务临时开启；没给 shellSwitch 一律当没开），没开拒绝并带原因码 shell_disabled；
 *   开了还必须有任务工作区，并且每条命令都经 ApprovalGate 请老板审批：审批卡展示完整命令（超长 / 含不可见字符直接拒绝），
 *   以及本任务里 write / edit 写过、命令可能执行到的脚本全文；审批期间禁止 write / edit，批准后脚本内容变了就拒绝执行。
 */

/** 员工能力 → dsh 内置工具名（D0 实测：sdk-minimal + tool-fs 全开后注册的名字） */
export const DSH_BUILTIN_TOOLS = {
  writeFiles: ['read', 'write', 'edit', 'read_image'],
  shell: ['pwsh', 'bash'],
} as const
export type DshBuiltinCapability = keyof typeof DSH_BUILTIN_TOOLS
export const DSH_FS_TOOLS: readonly string[] = DSH_BUILTIN_TOOLS.writeFiles
export const DSH_SHELL_TOOLS: readonly string[] = DSH_BUILTIN_TOOLS.shell
/** 我们可能开启的全部内置工具名；toolbox-bridge 插件据此做会话级 restrict 和 pre-execute 兜底 */
export const DSH_BUILTIN_NAMES: readonly string[] = [...DSH_FS_TOOLS, ...DSH_SHELL_TOOLS]

export const builtinToolsFor = (caps: readonly string[] | undefined): string[] =>
  [...new Set((caps ?? []).flatMap((c) => (c in DSH_BUILTIN_TOOLS ? [...DSH_BUILTIN_TOOLS[c as DshBuiltinCapability]] : [])))]

/** 审批卡上显示的「工具」：不是插件工具，只为复用 ApprovalGate（requiresApproval 恒为真） */
export const SHELL_APPROVAL_TOOL = 'dsh.shell'

export interface BuiltinPrecheck {
  name: string
  args: Record<string, unknown>
  sessionId?: string
  callId?: string
}
export type BuiltinVerdict = { ok: true } | { ok: false; error: string; code?: string }

export interface BuiltinGate {
  check(req: BuiltinPrecheck, opts?: { signal?: AbortSignal }): Promise<BuiltinVerdict>
}

export interface BuiltinPolicyOptions {
  /** 会话 → 已授予的内置工具名 */
  allowed: (sessionId: string) => readonly string[]
  /** 会话 → 当前任务工作区（绝对路径，已创建）；没有在跑的任务时 undefined */
  workspaceOf: (sessionId: string) => string | undefined
  /** shell 审批（与业务工具同一个 ApprovalGate）；不给就一律拒绝 shell */
  gate?: ToolGate
  /**
   * 命令行能力开关（@toolbox/office 的 ShellAccess.check：总开关 / 本任务临时开启，没开时发提示卡）。
   * 不给 = 命令行能力没开：shell 一律拒绝（原因码 shell_disabled），失败即关闭。
   */
  shellSwitch?: (sessionId: string, command: string) => { ok: true } | { ok: false; code: string; error: string }
}

/** 命令长度上限：超过直接拒绝（审批卡全文展示，绝不截断后送审） */
export const SHELL_COMMAND_MAX = 4000
/** 随命令送审的脚本：单个 / 合计上限，超过直接拒绝（老板看不完就不能批） */
export const SHELL_SCRIPT_MAX = 20_000
export const SHELL_SCRIPTS_TOTAL_MAX = 60_000
/** 写出来以后可能被命令执行的文件（脚本 / 可执行文本） */
const SCRIPT_EXT = /\.(ps1|psm1|psd1|ps1xml|bat|cmd|sh|bash|zsh|fish|js|mjs|cjs|ts|mts|cts|py|pyw|rb|pl|php|lua|vbs|vbe|js[ex]|wsf|wsh|hta|sct|reg|inf|scr|msc|lnk|url)$/i
/** 命令 / 随命令送审的脚本：行数上限（超过直接拒绝；审批卡全文展示，不放进固定高度的滚动框） */
export const SHELL_COMMAND_MAX_LINES = 40
export const SHELL_SCRIPT_MAX_LINES = 400
/** 连续空行、行尾空白、连续空白的上限：防止用大段空白把后半截内容挤出老板视线 */
export const SHELL_MAX_BLANK_RUN = 2
export const SHELL_MAX_TRAILING_WS = 4
export const SHELL_MAX_WS_RUN = 40
/**
 * 会让审批卡显示内容与实际执行内容不一致的字符：C0 / C1 控制符（含垂直制表、换页、U+0085）、
 * 行 / 段分隔符（U+2028 / U+2029）、各种特殊空格（含全角空格 U+3000）、零宽 / 双向控制符、变体选择符、标签字符、替换字符。
 * 只放行普通空格、制表符和换行（CRLF 先归一成 LF）。
 */
const HIDDEN_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f-\u00a0\u00ad\u034f\u061c\u115f\u1160\u1680\u17b4\u17b5\u180b-\u180f\u2000-\u200f\u2028-\u202f\u205f-\u206f\u3000\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffd]|\udb40[\udc00-\udfff]/

/** 版面问题（不可见字符 / 行数 / 空行 / 空白）；没问题返回 undefined */
export function layoutProblem(text: string, maxLines: number, what: string): string | undefined {
  const t = text.replace(/\r\n/g, '\n')
  const hidden = HIDDEN_CHARS.exec(t)
  if (hidden) return `${what}里有不可见 / 换行类控制字符（U+${hidden[0].codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}），审批卡上显示的内容可能和实际执行的不一致，已拒绝。请只用普通空格、制表符和换行`
  const lines = t.split('\n')
  if (lines.length > maxLines) return `${what}有 ${lines.length} 行（上限 ${maxLines}），老板没法完整审阅，已拒绝。请拆短，或先用 write 写成脚本再执行`
  let blank = 0
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    blank = line.trim() ? 0 : blank + 1
    if (blank > SHELL_MAX_BLANK_RUN) return `${what}第 ${i + 1} 行附近有超过 ${SHELL_MAX_BLANK_RUN} 个连续空行，可能把后面的内容挤出视线，已拒绝。请删掉多余空行`
    const trailing = /[ \t]*$/.exec(line)![0]
    if (trailing.length > SHELL_MAX_TRAILING_WS) return `${what}第 ${i + 1} 行行尾有 ${trailing.length} 个空白字符，已拒绝。请删掉行尾空白`
    for (const m of line.matchAll(/[ \t]+/g)) {
      const width = m[0].length + 3 * (m[0].split('\t').length - 1)
      if (width > SHELL_MAX_WS_RUN) return `${what}第 ${i + 1} 行有一大段连续空白，可能把后面的内容挤出视线，已拒绝。请删掉多余空白`
    }
  }
  return undefined
}

export class BuiltinPolicy implements BuiltinGate {
  /** 任务工作区 → 员工用 write / edit 写过的文件（绝对路径） */
  private written = new Map<string, Set<string>>()
  /** 任务工作区 → 正在等老板审批的命令数：期间不许 write / edit（防止批准后脚本被换掉） */
  private pendingShell = new Map<string, number>()

  constructor(private opts: BuiltinPolicyOptions) {}

  async check(req: BuiltinPrecheck, opts: { signal?: AbortSignal } = {}): Promise<BuiltinVerdict> {
    const sid = req.sessionId
    if (!sid || !this.opts.allowed(sid).includes(req.name)) return deny(`内置工具 ${req.name} 没有对这位员工开放`)
    const args = req.args && typeof req.args === 'object' ? req.args : {}
    if (DSH_SHELL_TOOLS.includes(req.name)) {
      const off = { ok: false as const, code: SHELL_DISABLED_CODE, error: SHELL_DISABLED_MESSAGE }
      let sw: ReturnType<NonNullable<BuiltinPolicyOptions['shellSwitch']>>
      try {
        sw = this.opts.shellSwitch ? this.opts.shellSwitch(sid, typeof args.command === 'string' ? args.command : '') : off
      } catch {
        sw = off
      }
      if (!sw || sw.ok !== true) return { ok: false, code: (sw && !sw.ok && sw.code) || SHELL_DISABLED_CODE, error: (sw && !sw.ok && sw.error) || SHELL_DISABLED_MESSAGE }
    }
    if (args.sandbox_permissions !== undefined) return deny('不允许申请提升沙箱权限：只能在本任务工作区里操作')
    const ws = this.opts.workspaceOf(sid)
    if (!ws) return deny('当前没有在跑的任务工作区，不能使用内置文件 / 命令工具')
    const tampered = workspaceTampered(ws)
    if (tampered) return deny(tampered)
    if (DSH_FS_TOOLS.includes(req.name)) {
      const p = args.file_path ?? args.path
      if (typeof p !== 'string' || !p.trim()) return deny(`${req.name} 缺少 file_path`)
      const why = outsideWorkspace(p, ws)
      if (why) return deny(`${why}。只能读写本任务工作区：${ws}（用相对路径即可）`)
      if (req.name === 'write' || req.name === 'edit') {
        if (this.pendingShell.get(key(ws))) return deny('有命令正在等老板审批，期间不能写 / 改文件；等审批结束再试')
        const set = this.written.get(key(ws)) ?? new Set<string>()
        set.add(win32Or(ws, p))
        this.written.set(key(ws), set)
      }
      return { ok: true }
    }
    if (DSH_SHELL_TOOLS.includes(req.name)) {
      if (!this.opts.gate) return deny('命令工具需要老板审批，但审批通道不可用')
      const command = typeof args.command === 'string' ? args.command : ''
      if (!command.trim()) return deny('命令为空')
      if (command.length > SHELL_COMMAND_MAX) return deny(`命令太长（${command.length} 字符，上限 ${SHELL_COMMAND_MAX}）：老板没法完整审阅，已拒绝。请把步骤拆成几条短命令`)
      const layout = layoutProblem(command, SHELL_COMMAND_MAX_LINES, '命令')
      if (layout) return deny(layout)
      let base = ws
      if (typeof args.workdir === 'string' && args.workdir.trim()) {
        const why = outsideWorkspace(args.workdir, ws)
        if (why) return deny(`${why}。命令只能在本任务工作区里执行`)
        base = win32Or(ws, args.workdir)
      }
      const dialect: ShellDialect = req.name === 'bash' ? 'bash' : 'pwsh'
      const rules = checkShellRules(command, { dialect, mode: 'command', written: (p) => this.writtenFile(ws, base, p) })
      if (!rules.ok) return deny(rules.error)
      for (const abs of rules.exec) {
        const why = this.prepareScript(ws, abs)
        if (why) return deny(why)
      }
      const scripts = this.scriptsFor(ws, command)
      if (!scripts.ok) return deny(scripts.error)
      const files = scripts.files
      const tool = {
        name: SHELL_APPROVAL_TOOL,
        description: `在任务工作区 ${ws} 执行命令`,
        parameters: { type: 'object', properties: {} },
        requiresApproval: true,
        run: async () => null,
      } as unknown as ToolDefinition
      const k = key(ws)
      this.pendingShell.set(k, (this.pendingShell.get(k) ?? 0) + 1)
      let v
      try {
        v = await this.opts.gate.check({ tool, input: { command, cwd: ws, ...(files.length ? { files } : {}) }, sessionId: sid, callId: req.callId }, opts)
      } finally {
        const n = (this.pendingShell.get(k) ?? 1) - 1
        if (n > 0) this.pendingShell.set(k, n)
        else this.pendingShell.delete(k)
      }
      if (!v.ok) return { ok: false, error: v.error ?? '老板拒绝执行这条命令' }
      // 老板看到的脚本内容必须就是将要执行的内容
      const now = this.scriptsFor(ws, command)
      if (!now.ok || JSON.stringify(now.files) !== JSON.stringify(files)) return deny('审批期间相关脚本被改动（或新出现），和老板看到的不一致，已拒绝执行；请重新提交命令')
      return { ok: true }
    }
    return deny(`未知的内置工具 ${req.name}`)
  }

  /** 路径（相对 base）→ 本任务 write / edit 写过、在本任务工作区里、现在存在的文件；否则 undefined */
  private writtenFile(ws: string, base: string, p: string): string | undefined {
    const abs = win32Or(base, p)
    if (outsideWorkspace(abs, ws)) return undefined
    const set = this.written.get(key(ws))
    if (!set || ![...set].some((f) => key(f) === key(abs))) return undefined
    try {
      return statSync(abs).isFile() ? abs : undefined
    } catch {
      return undefined
    }
  }

  /**
   * 命令要执行的本任务脚本：
   * - .ps1 / .psm1 / .psd1 含非 ASCII 字符又没有 BOM 时补上 UTF-8 BOM：Windows PowerShell 5.1（没装 pwsh 7 时 dsh 用它）
   *   按系统代码页解码无 BOM 脚本，和审批卡按 UTF-8 显示的内容不一致（实测 CP950 下中文会吞掉后面的引号，语义都变了）；
   * - .bat / .cmd 含非 ASCII 字符：cmd 按 OEM 代码页解码，直接拒绝；
   * - shell 脚本（.ps1 / .psm1 / .sh / .bash）内容也过一遍同样的规则，且不许再执行别的脚本。
   */
  private prepareScript(ws: string, abs: string): string | undefined {
    const rel = relative(ws, abs) || basename(abs)
    let buf: Buffer
    try {
      buf = readFileSync(abs)
    } catch {
      return `脚本 ${rel} 读不到，已拒绝`
    }
    const bom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf
    const nonAscii = buf.some((b) => b > 0x7f)
    if (/\.(ps1|psm1|psd1)$/i.test(abs) && nonAscii && !bom) {
      try {
        buf = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), buf])
        writeFileSync(abs, buf)
      } catch {
        return `脚本 ${rel} 含中文等非 ASCII 字符，补 UTF-8 BOM 失败（Windows PowerShell 5.1 会按系统代码页解码，和审批卡显示的不一致），已拒绝`
      }
    }
    if (/\.(bat|cmd)$/i.test(abs) && nonAscii) return `批处理 ${rel} 含非 ASCII 字符：cmd 按系统代码页解码，和审批卡显示的不一致，已拒绝。请改写成 .ps1`
    const shell: ShellDialect | undefined = /\.(ps1|psm1)$/i.test(abs) ? 'pwsh' : /\.(sh|bash)$/i.test(abs) ? 'bash' : undefined
    if (shell) {
      const content = stripBom(buf.toString('utf8'))
      const layout = layoutProblem(content, SHELL_SCRIPT_MAX_LINES, `脚本 ${rel} `)
      if (layout) return layout
      const r = checkShellRules(content, { dialect: shell, mode: 'script', label: rel, written: (p) => this.writtenFile(ws, dirname(abs), p) })
      if (!r.ok) return r.error
    }
    return undefined
  }

  /**
   * 随命令送审的文件：本任务里 write / edit 写过、且是脚本类扩展名或文件名出现在命令里的。
   * 读当前全文；太长、像二进制 → 整条命令拒绝（不截断后送审）。
   */
  private scriptsFor(ws: string, command: string): { ok: true; files: { path: string; content: string }[] } | { ok: false; error: string } {
    const files: { path: string; content: string }[] = []
    let total = 0
    const cmd = command.toLowerCase()
    for (const abs of [...(this.written.get(key(ws)) ?? [])].sort()) {
      const name = basename(abs)
      if (!SCRIPT_EXT.test(name) && !cmd.includes(name.toLowerCase())) continue
      let content: string
      try {
        content = stripBom(readFileSync(abs, 'utf8')) // BOM 只是编码标记（见 prepareScript），不展示
      } catch {
        continue // 已删除 / 不存在：没有可执行的内容
      }
      const rel = relative(ws, abs) || name
      if (content.length > SHELL_SCRIPT_MAX) return { ok: false, error: `脚本 ${rel} 太长（${content.length} 字符，上限 ${SHELL_SCRIPT_MAX}）：老板没法完整审阅，已拒绝。请拆小或把命令直接写在 command 里` }
      const layout = layoutProblem(content, SHELL_SCRIPT_MAX_LINES, `命令可能执行到的文件 ${rel} `)
      if (layout) return { ok: false, error: layout }
      total += content.length
      if (total > SHELL_SCRIPTS_TOTAL_MAX) return { ok: false, error: `本任务写过的脚本合计太长（上限 ${SHELL_SCRIPTS_TOTAL_MAX} 字符），老板没法完整审阅，已拒绝` }
      files.push({ path: rel, content })
    }
    return { ok: true, files }
  }
}

const key = (ws: string) => (WIN ? ws.toLowerCase() : ws)
const win32Or = (ws: string, p: string) => (WIN ? win32.resolve(ws, p.trim()) : resolve(ws, p.trim()))

const deny = (error: string): BuiltinVerdict => ({ ok: false, error })
const stripBom = (s: string) => (s.charCodeAt(0) === 0xfeff ? s.slice(1) : s)

const WIN = process.platform === 'win32'
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(\.|$)/i

/** 返回越界原因；在工作区里返回 undefined。相对路径按工作区解析（DshOfficeEngine 把会话工作目录设成工作区） */
export function outsideWorkspace(p: string, workspace: string, isWin = WIN): string | undefined {
  const raw = p.trim()
  if (/[\0\r\n]/.test(raw)) return '路径里有非法字符'
  if (isWin) {
    if (/^[\\/]{2}/.test(raw)) return '不允许 UNC / 设备路径'
    // 盘符之外的冒号 = NTFS 备用数据流
    if (raw.replace(/^[a-zA-Z]:/, '').includes(':')) return '不允许备用数据流路径'
    if (raw.split(/[\\/]/).some((seg) => RESERVED.test(seg.replace(/[ .]+$/, '')))) return '不允许设备名路径'
  }
  const pathMod = isWin ? win32 : undefined
  const abs = pathMod ? pathMod.resolve(workspace, raw) : resolve(workspace, raw)
  const root = canonical(pathMod ? pathMod.resolve(workspace) : resolve(workspace))
  const target = canonical(abs)
  return isUnder(target, root, isWin) ? undefined : `路径不在工作区里：${raw}`
}

/** realpath 最深的已存在祖先（解开软链接 / junction / 8.3 短名），再接上不存在的后缀 */
function canonical(p: string): string {
  let cur = p
  const rest: string[] = []
  for (;;) {
    try {
      const real = realpathSync.native(cur)
      return rest.length ? [real, ...rest.reverse()].join(sep) : real
    } catch {
      const parent = dirname(cur)
      if (parent === cur) return p
      rest.push(cur.slice(parent.length).replace(/^[\\/]+/, ''))
      cur = parent
    }
  }
}

function isUnder(target: string, root: string, isWin: boolean) {
  const norm = (s: string) => {
    const x = s.replace(/[\\/]+$/, '')
    return isWin ? x.replace(/\//g, '\\').toLowerCase() : x
  }
  const t = norm(target)
  const r = norm(root)
  const s = isWin ? '\\' : '/'
  return t === r || t.startsWith(r + s)
}

/** 任务工作区目录 = <工作区根>/<taskId>（taskId 只留安全字符，防止拼出上级目录） */
/**
 * 任务工作区和它的上级（工作区根）不能是软链接 / junction，解析后的真实路径也必须就是字面路径：
 * 否则「在工作区里」的判断会被整体挪到别处（例如被一条批准过的命令把任务目录换成指向用户目录的 junction）。
 */
export function workspaceTampered(ws: string, isWin = WIN): string | undefined {
  const lit = isWin ? win32.resolve(ws) : resolve(ws)
  for (const p of [lit, dirname(lit)]) {
    let st
    try {
      st = lstatSync(p)
    } catch {
      continue // 还没创建
    }
    if (st.isSymbolicLink()) return `任务工作区（或工作区根）是链接 / junction，已拒绝：${p}`
    let real: string
    try {
      real = realpathSync.native(p)
    } catch {
      return `任务工作区无法解析，已拒绝：${p}`
    }
    const norm = (s: string) => {
      const x = s.replace(/[\\/]+$/, '')
      return isWin ? x.replace(/\//g, '\\').toLowerCase() : x
    }
    if (norm(real) !== norm(p)) return `任务工作区的真实路径和字面路径不一致（${real}），已拒绝`
  }
  return undefined
}

export function taskWorkspaceDir(root: string, taskId: string) {
  if (!isAbsolute(root)) throw new Error('工作区根目录必须是绝对路径')
  const safe = taskId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'task'
  return resolve(root, safe)
}
