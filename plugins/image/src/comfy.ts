import { writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

export type ComfyFetch = (path: string, init?: RequestInit) => Promise<Response>

export interface ComfyStats {
  ok: boolean
  /** 显卡名称（如 NVIDIA GeForce RTX 4090） */
  device?: string
  vramTotal?: number
  version?: string
  error?: string
}

/** ComfyUI HTTP API 客户端：/prompt 提交，/history 轮询，/view 下载 */
export class ComfyClient {
  private clientId = randomUUID()
  private fetcher: ComfyFetch
  /**
   * @param baseUrl 本地 ComfyUI 地址；云端模式下仅用于展示
   * @param fetcher 自定义请求函数（云端模式经 server 中转并带鉴权）
   */
  constructor(public baseUrl: string, fetcher?: ComfyFetch) {
    const base = baseUrl.replace(/\/+$/, '')
    this.fetcher = fetcher ?? ((p, init) => fetch(`${base}${p}`, init))
  }

  async stats(timeoutMs = 5000): Promise<ComfyStats> {
    try {
      const r = await this.fetcher('/system_stats', { signal: AbortSignal.timeout(timeoutMs) })
      if (!r.ok) return { ok: false, error: `HTTP ${r.status}` }
      const j: any = await r.json().catch(() => ({}))
      const dev = j.devices?.[0]
      return { ok: true, device: dev?.name, vramTotal: dev?.vram_total, version: j.system?.comfyui_version }
    } catch (e: any) {
      return { ok: false, error: e?.name === 'TimeoutError' ? '连接超时' : String(e?.cause?.code ?? e?.message ?? e) }
    }
  }

  async health() {
    return (await this.stats()).ok
  }

  async queue(workflow: Record<string, unknown>): Promise<string> {
    const r = await this.fetcher('/prompt', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: workflow, client_id: this.clientId }),
    })
    if (!r.ok) throw new Error(`ComfyUI 提交失败：${r.status} ${await r.text()}`)
    return ((await r.json()) as any).prompt_id
  }

  async wait(promptId: string, onProgress?: (p: number, note?: string) => void, timeoutMs = 15 * 60_000) {
    const t0 = Date.now()
    let startedAt = 0
    while (Date.now() - t0 < timeoutMs) {
      const h: any = await (await this.fetcher(`/history/${promptId}`)).json()
      const item = h[promptId]
      if (item?.status?.status_str === 'error') {
        const msg = item.status.messages?.find((m: any) => m[0] === 'execution_error')?.[1]?.exception_message
        throw new Error(`ComfyUI 执行失败：${msg ?? '未知错误'}`)
      }
      if (item?.outputs && Object.keys(item.outputs).length) return item.outputs as Record<string, any>
      // 判断排队还是执行中，执行阶段按经验时长估算进度（ComfyUI HTTP 接口不提供步数进度）
      let running = true
      try {
        const q: any = await (await this.fetcher('/queue')).json()
        running = (q.queue_running ?? []).some((x: any[]) => x[1] === promptId)
      } catch {}
      if (running && !startedAt) startedAt = Date.now()
      if (running) onProgress?.(Math.min(0.95, 0.05 + (Date.now() - startedAt) / 40_000), '生成中')
      else onProgress?.(0.02, '排队中')
      await new Promise((r) => setTimeout(r, 1000))
    }
    throw new Error('ComfyUI 任务超时')
  }

  async runAndDownload(
    workflow: Record<string, unknown>,
    dataDir: string,
    onProgress?: (p: number, note?: string) => void,
    meta?: Record<string, unknown>,
  ) {
    onProgress?.(0, '提交任务')
    const id = await this.queue(workflow)
    const outputs = await this.wait(id, onProgress)
    onProgress?.(0.97, '下载结果')
    const dir = join(dataDir, 'assets', id)
    await mkdir(dir, { recursive: true })
    const files: string[] = []
    for (const node of Object.values(outputs)) {
      for (const f of [...(node.images ?? []), ...(node.gifs ?? []), ...(node.videos ?? [])]) {
        if (f.type === 'temp') continue
        const q = new URLSearchParams({ filename: f.filename, subfolder: f.subfolder ?? '', type: f.type ?? 'output' })
        const buf = Buffer.from(await (await this.fetcher(`/view?${q}`)).arrayBuffer())
        const p = join(dir, f.filename)
        await writeFile(p, buf)
        files.push(p)
      }
    }
    if (meta) await writeFile(join(dir, 'meta.json'), JSON.stringify({ ...meta, promptId: id, createdAt: Date.now() }, null, 2))
    onProgress?.(1, '完成')
    return files
  }
}
