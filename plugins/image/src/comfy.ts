import { writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

/** ComfyUI HTTP API 客户端：/prompt 提交，/history 轮询，/view 下载 */
export class ComfyClient {
  private clientId = randomUUID()
  constructor(public baseUrl: string) {}

  async health() {
    const r = await fetch(`${this.baseUrl}/system_stats`)
    return r.ok
  }

  async queue(workflow: Record<string, unknown>): Promise<string> {
    const r = await fetch(`${this.baseUrl}/prompt`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: workflow, client_id: this.clientId }),
    })
    if (!r.ok) throw new Error(`ComfyUI 提交失败：${r.status} ${await r.text()}`)
    return (await r.json()).prompt_id
  }

  async wait(promptId: string, onProgress?: (p: number) => void, timeoutMs = 15 * 60_000) {
    const t0 = Date.now()
    while (Date.now() - t0 < timeoutMs) {
      const h = await (await fetch(`${this.baseUrl}/history/${promptId}`)).json()
      if (h[promptId]?.outputs) return h[promptId].outputs as Record<string, any>
      onProgress?.(Math.min(0.95, (Date.now() - t0) / 60_000))
      await new Promise((r) => setTimeout(r, 1000))
    }
    throw new Error('ComfyUI 任务超时')
  }

  async runAndDownload(workflow: Record<string, unknown>, dataDir: string, onProgress?: (p: number) => void) {
    const id = await this.queue(workflow)
    const outputs = await this.wait(id, onProgress)
    const dir = join(dataDir, 'assets', id)
    await mkdir(dir, { recursive: true })
    const files: string[] = []
    for (const node of Object.values(outputs)) {
      for (const f of [...(node.images ?? []), ...(node.gifs ?? []), ...(node.videos ?? [])]) {
        const q = new URLSearchParams({ filename: f.filename, subfolder: f.subfolder ?? '', type: f.type ?? 'output' })
        const buf = Buffer.from(await (await fetch(`${this.baseUrl}/view?${q}`)).arrayBuffer())
        const p = join(dir, f.filename)
        await writeFile(p, buf)
        files.push(p)
      }
    }
    onProgress?.(1)
    return files
  }
}
