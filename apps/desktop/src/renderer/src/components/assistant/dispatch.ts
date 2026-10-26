import type { Employee, TaskFile } from '@toolbox/office'

export interface ChatDraft {
  text: string
  files: TaskFile[]
  workDir?: string
}

const escapeRe = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** @ 后面紧跟名字 / id，且到词边界为止 */
const atPattern = (names: string[]) => new RegExp(`@(?:${names.map(escapeRe).join('|')})(?=\\s|$|[，。！？、,.!?])`, 'i')

export function resolveAssignTo(text: string, employees: Employee[]): string | undefined {
  const sorted = [...employees].sort((a, b) => b.name.length - a.name.length)
  for (const employee of sorted) if (atPattern([employee.name]).test(text)) return employee.id
  return undefined
}

/** 提交时 @ 到的办公室员工（名字或 id）：命中即直达派活 */
export function resolveEmployee(text: string, employees: Employee[]): Employee | undefined {
  const sorted = [...employees].sort((a, b) => b.name.length - a.name.length)
  for (const employee of sorted) if (atPattern([employee.name, employee.id]).test(text)) return employee
  return undefined
}

/** @ 到的专家 id，按出现顺序；用户手打 @名字 也走专家发言 */
export function resolveExpertMentions(text: string, experts: { id: string; name: string }[]): string[] {
  const hits: [number, string][] = []
  for (const expert of experts) {
    const found = atPattern([expert.name]).exec(text)
    if (found) hits.push([found.index, expert.id])
  }
  return hits.sort((a, b) => a[0] - b[0]).map((hit) => hit[1])
}

/** 去掉 @名字 / @id，作为派活目标：「@爆款导演 你呢」→「你呢」 */
export function stripMentions(text: string, names: string[]): string {
  const known = names.filter(Boolean)
  if (!known.length) return text.trim()
  let out = text
  for (const name of [...known].sort((a, b) => b.length - a.length)) out = out.replace(atPattern([name]), ' ')
  return out.replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').replace(/^[，。！？、,.!?\s]+/, '').trim()
}

export function mergeTaskFiles(current: TaskFile[], added: TaskFile[]): TaskFile[] {
  const byPath = new Map(current.map((file) => [file.path, file]))
  for (const file of added) byPath.set(file.path, file)
  return [...byPath.values()].slice(0, 20)
}

export function taskFileFromPath(path: string, name = path.split(/[\\/]/).pop() || path): TaskFile {
  const ext = /\.([^.]+)$/.exec(path)?.[1]?.toLowerCase() ?? ''
  const kind = /^(mp4|mov|m4v|webm|mkv|avi|flv|ts)$/.test(ext) ? 'video' : /^(png|jpe?g|webp|gif|bmp)$/.test(ext) ? 'image' : 'file'
  return { path, name, kind }
}

export const workDirName = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path
