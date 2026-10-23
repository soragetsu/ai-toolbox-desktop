/** Node 侧实现（主进程用，渲染进程不要引入）：任务文件持久化 */
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Task, TaskStore } from './types'

/** <userData>/office/tasks/<id>.json；先写临时文件再 rename（原子写入） */
export class FileTaskStore implements TaskStore {
  readonly dir: string
  constructor(userData: string) {
    this.dir = join(userData, 'office', 'tasks')
  }

  private file(id: string) {
    if (!/^[\w-]+$/.test(id)) throw new Error('非法任务 id')
    return join(this.dir, id + '.json')
  }

  async list(): Promise<Task[]> {
    let names: string[] = []
    try { names = await readdir(this.dir) } catch { return [] }
    const out: Task[] = []
    for (const n of names) {
      if (!n.endsWith('.json')) continue
      try {
        const t = JSON.parse(await readFile(join(this.dir, n), 'utf8')) as Task
        if (t && typeof t.id === 'string' && Array.isArray(t.steps)) out.push(t)
      } catch { /* 损坏的文件跳过 */ }
    }
    return out
  }

  async save(task: Task) {
    await mkdir(this.dir, { recursive: true })
    const f = this.file(task.id)
    const tmp = `${f}.${process.pid}.${Date.now()}.tmp`
    await writeFile(tmp, JSON.stringify(task, null, 1), 'utf8')
    await rename(tmp, f)
  }

  async remove(id: string) {
    await rm(this.file(id), { force: true })
  }
}
