/**
 * 任务工作区的路径围栏（dsh 内置工具的 BuiltinPolicy、render-kit 自定义层、clone.build 共用同一套判断）。
 * 从 packages/agent/src/dsh/builtin-policy.ts 挪过来，那边原样 re-export。
 */
import { lstatSync, realpathSync } from 'node:fs'
import { dirname, isAbsolute, resolve, sep, win32 } from 'node:path'

const WIN = process.platform === 'win32'
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)(\.|$)/i

/** 返回越界原因；在工作区里返回 undefined。相对路径按工作区解析 */
export function outsideWorkspace(p: string, workspace: string, isWin = WIN): string | undefined {
  const raw = p.trim()
  const bad = lexicalProblem(raw, isWin)
  if (bad) return bad
  const abs = absOf(workspace, raw, isWin)
  const root = canonical(absOf(workspace, '.', isWin))
  const target = canonical(abs)
  return isUnder(target, root, isWin) ? undefined : `路径不在工作区里：${raw}`
}

/** 不看文件系统就能判定的坏路径：控制字符、UNC / 设备路径、备用数据流、设备名 */
function lexicalProblem(raw: string, isWin: boolean): string | undefined {
  if (/[\0\r\n]/.test(raw)) return '路径里有非法字符'
  if (isWin) {
    if (/^[\\/]{2}/.test(raw)) return '不允许 UNC / 设备路径'
    // 盘符之外的冒号 = NTFS 备用数据流
    if (raw.replace(/^[a-zA-Z]:/, '').includes(':')) return '不允许备用数据流路径'
    if (raw.split(/[\\/]/).some((seg) => RESERVED.test(seg.replace(/[ .]+$/, '')))) return '不允许设备名路径'
  }
  return undefined
}

const absOf = (base: string, p: string, isWin: boolean) => (isWin ? win32.resolve(base, p) : resolve(base, p))

export type FenceMode = 'read' | 'write'
export interface ResolveInWorkspaceOptions {
  /** 本任务工作区（绝对路径）；相对路径按它解析 */
  workspace: string
  /** 默认 'write'：只认工作区（与 outsideWorkspace 完全一致）。'read'：工作区之外再认 readRoots */
  mode?: FenceMode
  /** 只读根（绝对路径，通常来自 artifactReadRoots）；只在 mode:'read' 时生效，写永远不认 */
  readRoots?: readonly string[]
  isWin?: boolean
}
export type ResolvedPath = { ok: true; path: string; root: 'workspace' | 'read' } | { ok: false; error: string }

/**
 * 路径围栏（带读 / 写模式）：
 * - 写（默认）：只认任务工作区，行为与 outsideWorkspace 相同；
 * - 读：工作区，或落在某个只读根里（只读根同样 realpath 规范化后按「前缀 + 分隔符」比较，解开软链接 / junction / 8.3 短名，
 *   Windows 下不分大小写）。走只读根时额外拒绝 `..` 段：词法回退与 POSIX 内核「先解链接再回退」的语义可能不一致，
 *   工具回传的本来就是绝对路径，用不到 `..`。
 */
export function resolveInWorkspace(p: string, o: ResolveInWorkspaceOptions): ResolvedPath {
  const isWin = o.isWin ?? WIN
  const raw = typeof p === 'string' ? p.trim() : ''
  if (!raw) return { ok: false, error: '路径为空' }
  const bad = lexicalProblem(raw, isWin)
  if (bad) return { ok: false, error: bad }
  const abs = absOf(o.workspace, raw, isWin)
  const target = canonical(abs)
  if (isUnder(target, canonical(absOf(o.workspace, '.', isWin)), isWin)) return { ok: true, path: abs, root: 'workspace' }
  const denied = { ok: false as const, error: `路径不在工作区里：${raw}` }
  if (o.mode !== 'read' || !o.readRoots?.length) return denied
  if (raw.split(/[\\/]/).some((seg) => /^[ .]*\.\.[ .]*$/.test(seg))) return { ok: false, error: `读取工具产物请直接用工具回传的绝对路径（不要带 ..）：${raw}` }
  for (const r of o.readRoots) {
    if (typeof r !== 'string' || !(isWin ? win32.isAbsolute(r) : isAbsolute(r))) continue
    if (isUnder(target, canonical(absOf(r, '.', isWin)), isWin)) return { ok: true, path: abs, root: 'read' }
  }
  return denied
}

/** 工具产物目录（data/ 下）：analyze.* → assets，clone.* → clone，render.* → render。只读，写永远只准工作区 */
export const ARTIFACT_READ_DIRS = ['assets', 'clone', 'render'] as const

/**
 * data/ 下的产物只读根：先把 data 目录 realpath 规范化，再取其下的产物子目录；
 * 子目录规范化后必须仍以「data 真实路径 + 分隔符」开头（子目录被换成指向别处的 junction / 软链接 → 丢弃这个根）。
 * 不开放整个 data/：那里还有客服渠道配置（含渠道密钥）、会话记录、获客数据等，与产物无关。
 */
export function artifactReadRoots(dataDir: string | undefined, isWin = WIN): string[] {
  if (typeof dataDir !== 'string' || !dataDir.trim() || !(isWin ? win32.isAbsolute(dataDir) : isAbsolute(dataDir))) return []
  const data = canonical(absOf(dataDir, '.', isWin))
  return ARTIFACT_READ_DIRS.map((d) => canonical(absOf(data, d, isWin))).filter((r) => isUnder(r, data, isWin) && !isUnder(data, r, isWin))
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

/** 任务工作区目录 = <工作区根>/<taskId>（taskId 只留安全字符，防止拼出上级目录） */
export function taskWorkspaceDir(root: string, taskId: string) {
  if (!isAbsolute(root)) throw new Error('工作区根目录必须是绝对路径')
  const safe = taskId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) || 'task'
  return resolve(root, safe)
}
