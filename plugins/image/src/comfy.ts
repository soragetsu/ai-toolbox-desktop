import { writeFile, mkdir, readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'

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

  /** 上传本地图片（如图生视频的首帧），返回可填入 LoadImage.image 的名称 */
  async uploadImage(path: string, subfolder = 'toolbox') {
    const buf = await readFile(path)
    // 用内容哈希做 ASCII 文件名：避开中文/空格路径的编码问题，相同图片不重复上传
    const name = `first_${createHash('sha1').update(buf).digest('hex').slice(0, 16)}${extname(path).toLowerCase() || '.png'}`
    const form = new FormData()
    form.append('image', new Blob([buf]), name)
    form.append('subfolder', subfolder)
    form.append('overwrite', 'true')
    const r = await fetch(`${this.baseUrl}/upload/image`, { method: 'POST', body: form })
    if (!r.ok) throw new Error(`ComfyUI 上传图片失败：${r.status} ${await r.text()}`)
    const j = (await r.json()) as { name: string; subfolder?: string }
    return j.subfolder ? `${j.subfolder}/${j.name}` : j.name
  }

  /** expectedMs：预计耗时，用于估算进度（视频任务比图片慢得多） */
  async wait(promptId: string, onProgress?: (p: number) => void, timeoutMs = 15 * 60_000, expectedMs = 60_000) {
    const t0 = Date.now()
    while (Date.now() - t0 < timeoutMs) {
      const h = await (await fetch(`${this.baseUrl}/history/${promptId}`)).json()
      const st = h[promptId]?.status
      if (st?.status_str === 'error') {
        const msg = st.messages?.find((m: any) => m[0] === 'execution_error')?.[1]
        throw new Error(`ComfyUI 执行失败：${msg ? `${msg.node_type}: ${msg.exception_message}` : '未知错误'}`)
      }
      if (h[promptId]?.outputs && (st?.completed ?? true)) return h[promptId].outputs as Record<string, any>
      onProgress?.(0.95 * (1 - Math.exp(-(Date.now() - t0) / expectedMs)))
      await new Promise((r) => setTimeout(r, 1000))
    }
    throw new Error('ComfyUI 任务超时')
  }

  async runAndDownload(workflow: Record<string, unknown>, dataDir: string, onProgress?: (p: number) => void, opts: { timeoutMs?: number; expectedMs?: number } = {}) {
    const id = await this.queue(workflow)
    const outputs = await this.wait(id, onProgress, opts.timeoutMs, opts.expectedMs)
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
