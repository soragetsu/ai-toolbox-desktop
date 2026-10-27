import { realpathSync } from 'node:fs'
import { dirname, isAbsolute, resolve, sep, win32 } from 'node:path'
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
 * - shell：必须有任务工作区，并且每条命令都经 ApprovalGate 请老板审批。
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

export class BuiltinPolicy implements BuiltinGate {
  constructor(private opts: BuiltinPolicyOptions) {}

  async check(req: BuiltinPrecheck, opts: { signal?: AbortSignal } = {}): Promise<BuiltinVerdict> {
    const sid = req.sessionId
    if (!sid || !this.opts.allowed(sid).includes(req.name)) return deny(`内置工具 ${req.name} 没有对这位员工开放`)
    const args = req.args && typeof req.args === 'object' ? req.args : {}
    if (args.sandbox_permissions !== undefined) return deny('不允许申请提升沙箱权限：只能在本任务工作区里操作')
    const ws = this.opts.workspaceOf(sid)
    if (!ws) return deny('当前没有在跑的任务工作区，不能使用内置文件 / 命令工具')
    if (DSH_FS_TOOLS.includes(req.name)) {
      const p = args.file_path ?? args.path
      if (typeof p !== 'string' || !p.trim()) return deny(`${req.name} 缺少 file_path`)
      const why = outsideWorkspace(p, ws)
      return why ? deny(`${why}。只能读写本任务工作区：${ws}（用相对路径即可）`) : { ok: true }
    }
    if (DSH_SHELL_TOOLS.includes(req.name)) {
      if (!this.opts.gate) return deny('命令工具需要老板审批，但审批通道不可用')
      const command = typeof args.command === 'string' ? args.command : ''
      const tool = {
        name: SHELL_APPROVAL_TOOL,
        description: `在任务工作区 ${ws} 执行命令：\n${command.slice(0, 2000)}`,
        parameters: { type: 'object', properties: {} },
        requiresApproval: true,
        run: async () => null,
      } as unknown as ToolDefinition
      const v = await this.opts.gate.check({ tool, input: { command }, sessionId: sid, callId: req.callId }, opts)
      return v.ok ? { ok: true } : { ok: false, error: v.error ?? '老板拒绝执行这条命令' }
    }
    return deny(`未知的内置工具 ${req.name}`)
  }
}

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
export function taskWorkspaceDir(root: string, taskId: string) {
  if (!isAbsolute(root)) throw new Error('工作区根目录必须是绝对路径')
  const safe = taskId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'task'
  return resolve(root, safe)
}
