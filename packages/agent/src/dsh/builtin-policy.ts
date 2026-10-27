import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, relative, resolve, sep, win32 } from 'node:path'
import type { ToolDefinition } from '@toolbox/plugin-sdk'
import type { ToolGate } from '../core'

/**
 * dsh 内置工具（tool-fs / persistent-pwsh|bash）的宿主侧管控（docs/DSH.md「D0 实测结论」）。
 *
 * dsh 进程里的 toolbox-bridge 插件在 `tools/pre-execute` 钩子里把每次内置工具调用发到本地桥
 * `POST /tools/precheck`，由这里决定放行与否（出错一律拒绝）：
 * - 会话没被授予这个内置工具 → 拒绝（非办公室会话、没勾能力的员工都走这里）；
 * - 带 sandbox_permissions（申请提升沙箱权限）→ 拒绝；
 * - 读 / 写 / 编辑：路径必须落在本任务工作区里（dsh 自己的 workspace-write 只管写、而且根是所有任务的上级目录）；
 * - shell：必须有任务工作区，并且每条命令都经 ApprovalGate 请老板审批：审批卡展示完整命令（超长 / 含不可见字符直接拒绝），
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
export type BuiltinVerdict = { ok: true } | { ok: false; error: string }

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
}

/** 命令长度上限：超过直接拒绝（审批卡全文展示，绝不截断后送审） */
export const SHELL_COMMAND_MAX = 4000
/** 随命令送审的脚本：单个 / 合计上限，超过直接拒绝（老板看不完就不能批） */
export const SHELL_SCRIPT_MAX = 20_000
export const SHELL_SCRIPTS_TOTAL_MAX = 60_000
/** 写出来以后可能被命令执行的文件（脚本 / 可执行文本） */
const SCRIPT_EXT = /\.(ps1|psm1|psd1|ps1xml|bat|cmd|sh|bash|zsh|fish|js|mjs|cjs|ts|mts|cts|py|pyw|rb|pl|php|lua|vbs|vbe|js[ex]|wsf|wsh|hta|sct|reg|inf|scr|msc|lnk|url)$/i
/** 会让审批卡显示内容与实际执行内容不一致的字符：双向控制符、零宽字符、NUL / 回车等 */
const HIDDEN_CHARS = /[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/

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
      if (HIDDEN_CHARS.test(command.replace(/\r\n/g, '\n'))) return deny('命令里有不可见 / 双向控制字符，审批卡上显示的内容可能和实际执行的不一致，已拒绝')
      if (typeof args.workdir === 'string' && args.workdir.trim()) {
        const why = outsideWorkspace(args.workdir, ws)
        if (why) return deny(`${why}。命令只能在本任务工作区里执行`)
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
        content = readFileSync(abs, 'utf8')
      } catch {
        continue // 已删除 / 不存在：没有可执行的内容
      }
      const rel = relative(ws, abs) || name
      if (HIDDEN_CHARS.test(content.replace(/\r\n/g, '\n'))) return { ok: false, error: `命令可能执行到的文件 ${rel} 不是纯文本或含不可见 / 双向控制字符，老板没法如实审阅，已拒绝` }
      if (content.length > SHELL_SCRIPT_MAX) return { ok: false, error: `脚本 ${rel} 太长（${content.length} 字符，上限 ${SHELL_SCRIPT_MAX}）：老板没法完整审阅，已拒绝。请拆小或把命令直接写在 command 里` }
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
