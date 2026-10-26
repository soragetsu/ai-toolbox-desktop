import type { Employee, TaskFile } from '@toolbox/office'

export interface ChatDraft {
  text: string
  files: TaskFile[]
  workDir?: string
}

export function resolveAssignTo(text: string, employees: Employee[]): string | undefined {
  const sorted = [...employees].sort((a, b) => b.name.length - a.name.length)
  for (const employee of sorted) {
    const name = employee.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    if (new RegExp(`@${name}(?=\\s|$|[，。！？、,.!?])`, 'i').test(text)) return employee.id
  }
  return undefined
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
