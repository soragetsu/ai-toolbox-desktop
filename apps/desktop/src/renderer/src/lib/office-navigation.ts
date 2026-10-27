export const officeTaskQuery = (taskId: string) => `task=${encodeURIComponent(taskId)}`

export function legacyOfficeTaskId(open: string | null, tasks: Record<string, unknown>): string | null {
  return open && Object.prototype.hasOwnProperty.call(tasks, open) ? open : null
}
