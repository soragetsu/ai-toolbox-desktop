import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'

/**
 * 用户亲自选择过的本机路径（系统文件选择框 files:open / pickFile / pickDir 的结果、拖进窗口的文件 / 文件夹）。
 * 只读入口（toolbox-media、files:isDir / openPath / showInFolder）除 data/、workspaces/ 外只额外放行这些，
 * 渲染层自己拼的绝对路径不会进这里。持久化到 userData，重启后已导入的素材 / 项目文件夹产出仍可预览。
 * 纯函数 + node:fs，不依赖 electron，便于单测。
 */
export class ReadGrants {
  private items: string[] | undefined

  constructor(private readonly file?: string, private readonly max = 500) {}

  list(): string[] {
    if (!this.items) {
      this.items = []
      if (this.file) {
        try {
          const saved = JSON.parse(readFileSync(this.file, 'utf8'))
          if (Array.isArray(saved)) this.items = saved.filter(grantable).slice(-this.max)
        } catch {}
      }
    }
    return this.items
  }

  /** 记下用户选择的路径；非绝对路径、文件系统根（C:\ 、/ 、\\server\share\）不收 */
  add(paths: unknown[]) {
    const fresh = paths.filter(grantable).map((p) => resolve(p))
    if (!fresh.length) return
    const key = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p)
    const keys = new Set(fresh.map(key))
    this.items = [...this.list().filter((p) => !keys.has(key(p))), ...fresh].slice(-this.max)
    if (this.file) {
      try { writeFileSync(this.file, JSON.stringify(this.items)) } catch {}
    }
  }
}

function grantable(p: unknown): p is string {
  if (typeof p !== 'string' || !p || p.includes('\0') || !isAbsolute(p)) return false
  const r = resolve(p)
  return dirname(r) !== r
}
