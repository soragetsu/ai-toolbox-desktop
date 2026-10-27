import { ARTIFACT_READ_DIRS, artifactReadRoots, outsideWorkspace, resolveInWorkspace } from '@toolbox/plugin-sdk'
import type { BuiltinGate, BuiltinPrecheck, BuiltinVerdict } from './builtin-policy'

/**
 * 工具产物只读通道（P2-10，docs/adr/ADR-002-artifact-read-fence.md）：套在 BuiltinPolicy 外面。
 *
 * - 只读类内置工具（read / read_image）的路径落在本任务工作区之外、但落在 data/ 下的产物目录（assets / clone / render）里 → 放行；
 *   放行前仍让 BuiltinPolicy 用工作区内的占位路径过一遍会话授权 / 提权 / 工作区篡改等前置检查（读类工具在那里没有副作用）。
 * - 其余一切（写 / 编辑 / 命令、工作区内的读、两边都不在的读）原样交给 BuiltinPolicy，写永远只准工作区。
 */
export const DSH_READ_ONLY_TOOLS: readonly string[] = ['read', 'read_image']

export interface ArtifactReadOptions {
  /** 会话 → 当前任务工作区（与 BuiltinPolicy 用同一个） */
  workspaceOf: (sessionId: string) => string | undefined
  /** 应用数据目录（PluginContext.dataDir，绝对路径）；只读根取它下面的产物子目录 */
  dataDir: string | (() => string | undefined)
}

const READ_HINT = `工具产物（数据目录下 ${ARTIFACT_READ_DIRS.join(' / ')}）可以用 read / read_image 按工具回传的绝对路径只读查看，不能写`

export class ArtifactReadGate implements BuiltinGate {
  constructor(private inner: BuiltinGate, private opts: ArtifactReadOptions) {}

  async check(req: BuiltinPrecheck, opts: { signal?: AbortSignal } = {}): Promise<BuiltinVerdict> {
    if (!DSH_READ_ONLY_TOOLS.includes(req.name)) return this.inner.check(req, opts)
    const args = req.args && typeof req.args === 'object' ? req.args : {}
    const sid = req.sessionId
    let ws: string | undefined
    try { ws = sid ? this.opts.workspaceOf(sid) : undefined } catch { ws = undefined }
    const p = args.file_path ?? args.path
    if (!sid || !ws || typeof p !== 'string' || !p.trim() || !outsideWorkspace(p, ws)) return this.inner.check(req, opts)
    // file_path 与 path 同时给且不一致：不知道 dsh 实际读哪一个，拒绝
    if (typeof args.file_path === 'string' && typeof args.path === 'string' && args.file_path.trim() !== args.path.trim()) {
      return { ok: false, error: `${req.name} 同时给了不一致的 file_path 和 path，已拒绝` }
    }
    let dataDir: string | undefined
    try { dataDir = typeof this.opts.dataDir === 'function' ? this.opts.dataDir() : this.opts.dataDir } catch { dataDir = undefined }
    const r = resolveInWorkspace(p, { workspace: ws, mode: 'read', readRoots: artifactReadRoots(dataDir) })
    if (!r.ok || r.root !== 'read') {
      const v = await this.inner.check(req, opts)
      const extra = !r.ok && !r.error.startsWith('路径不在工作区里') ? `${r.error}；` : ''
      return v.ok ? v : { ...v, error: `${v.error}。${extra}${READ_HINT}` }
    }
    const probe: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(args)) if (k !== 'file_path' && k !== 'path') probe[k] = v
    probe.file_path = '.'
    const pre = await this.inner.check({ ...req, args: probe }, opts)
    return pre.ok ? { ok: true } : pre
  }
}
