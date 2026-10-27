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
