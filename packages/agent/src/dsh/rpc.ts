import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'

/**
 * dsh SDK 协议（`dsh --profile sdk*`）的最小客户端：stdio 上的换行分隔 JSON-RPC 2.0。
 * 协议定义见 @deepseek-ai/dsh-sdk-protocol（packages/sdk/protocol）。
 * 官方 TS 客户端 @deepseek-ai/dsh-sdk-client 在 npm 上的版本（0.0.1-rc.1）与 dsh 0.2.1-rc.2
 * 不同步，且会强制“同版本 dsh”校验，所以这里自己实现，只依赖线协议。
 */
export class JsonRpcError extends Error {
  constructor(message: string, readonly code: number, readonly data?: unknown) {
    super(message)
  }
}

export interface RpcProcessOptions {
  command: string
  args: string[]
  cwd?: string
  env: NodeJS.ProcessEnv
}

type Pending = { resolve(v: any): void; reject(e: Error): void; timer?: ReturnType<typeof setTimeout> }
type NotificationListener = (method: string, params: any) => void

export class DshRpcProcess {
  private child?: ChildProcessWithoutNullStreams
  private nextId = 1
  private pending = new Map<number, Pending>()
  private listeners = new Set<NotificationListener>()
  private exitListeners = new Set<(reason: string) => void>()
  private stderrTail: string[] = []
  private exited = false

  constructor(private opts: RpcProcessOptions) {}

  get alive() {
    return !!this.child && !this.exited
  }

  /** 最近的 stderr 输出，用于诊断启动失败 */
  get stderr() {
    return this.stderrTail.join('\n')
  }

  start() {
    const child = spawn(this.opts.command, this.opts.args, {
      cwd: this.opts.cwd,
      env: this.opts.env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    })
    this.child = child
    child.stdin.on('error', () => {})
    let buf = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      buf += chunk
      let nl: number
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim()
        buf = buf.slice(nl + 1)
        if (line) this.onLine(line)
      }
    })
    child.stderr.setEncoding('utf8')
    child.stderr.on('data', (chunk: string) => {
      this.stderrTail.push(...chunk.split('\n').filter(Boolean))
      if (this.stderrTail.length > 80) this.stderrTail.splice(0, this.stderrTail.length - 80)
    })
    const fail = (reason: string) => {
      if (this.exited) return
      this.exited = true
      const err = new Error(`${reason}${this.stderr ? `\n${this.stderr.slice(-2000)}` : ''}`)
      for (const p of this.pending.values()) {
        if (p.timer) clearTimeout(p.timer)
        p.reject(err)
      }
      this.pending.clear()
      for (const l of this.exitListeners) l(err.message)
    }
    child.once('error', (e) => fail(`dsh 进程无法启动：${e.message}`))
    child.once('exit', (code, signal) => fail(`dsh 进程已退出（code=${code}, signal=${signal}）`))
  }

  private onLine(line: string) {
    let msg: any
    try {
      msg = JSON.parse(line)
    } catch {
      return // 协议规定：忽略无法解析的行
    }
    if (msg.id !== undefined && msg.method === undefined) {
      const p = this.pending.get(msg.id)
      if (!p) return
      this.pending.delete(msg.id)
      if (p.timer) clearTimeout(p.timer)
      if (msg.error) p.reject(new JsonRpcError(msg.error.message ?? 'JSON-RPC 错误', msg.error.code, msg.error.data))
      else p.resolve(msg.result)
    } else if (msg.method !== undefined && msg.id === undefined) {
      for (const l of this.listeners) l(msg.method, msg.params)
    } else if (msg.method !== undefined) {
      // 服务端→客户端请求：当前协议中是“死能力”，按规范回 -32601
      this.write({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found' } })
    }
  }

  private write(obj: unknown) {
    this.child?.stdin.write(JSON.stringify(obj) + '\n')
  }

  request<T = any>(method: string, params?: unknown, timeoutMs?: number): Promise<T> {
    if (!this.alive) return Promise.reject(new Error('dsh 进程未运行'))
    const id = this.nextId++
    return new Promise<T>((resolve, reject) => {
      const p: Pending = { resolve, reject }
      if (timeoutMs) {
        p.timer = setTimeout(() => {
          this.pending.delete(id)
          reject(new Error(`dsh 请求 ${method} 超时（${timeoutMs}ms）${this.stderr ? `\n${this.stderr.slice(-2000)}` : ''}`))
        }, timeoutMs)
      }
      this.pending.set(id, p)
      this.write({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) })
    })
  }

  onNotification(l: NotificationListener) {
    this.listeners.add(l)
    return () => this.listeners.delete(l)
  }

  onExit(l: (reason: string) => void) {
    this.exitListeners.add(l)
    return () => this.exitListeners.delete(l)
  }

  /** shutdown → stdin EOF → SIGTERM → SIGKILL，直到进程真正退出 */
  async close() {
    const child = this.child
    if (!child || this.exited) return
    const exited = new Promise<void>((r) => child.once('exit', () => r()))
    const wait = (ms: number) => Promise.race([exited.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), ms))])
    await this.request('shutdown', undefined, 1000).catch(() => {})
    child.stdin.end()
    if (await wait(1500)) return
    child.kill('SIGTERM')
    if (await wait(2000)) return
    child.kill('SIGKILL')
    await wait(2000)
  }
}
