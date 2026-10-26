import type { Employee, TaskFile } from '@toolbox/office'

export interface ChatDraft {
  text: string
  files: TaskFile[]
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
