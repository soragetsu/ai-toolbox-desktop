import { spawn, type ChildProcess } from 'node:child_process'
import type { ToolDefinition } from '@toolbox/plugin-sdk'
import type { AgentAdapter, AgentEvent, ChatMessage } from './core'

/**
 * DeepSeek Harness 适配器。
 * dsh 以子进程方式运行（`dsh web --no-open`），桌面端通过本地 HTTP 与之通信。
 * 我们的插件以 dsh 插件形式注册（见 docs/ARCHITECTURE.md 的“dsh 插件桥”）。
 *
 * 注意：dsh 仍在 developer preview，下方 endpoint 需按锁定版本的文档核对；
 * 版本号固定在 DSH_VERSION，升级前先跑回归。
 */
export const DSH_VERSION = '0.0.0-pin-me'

export interface DshOptions {
  port?: number
  /** dsh 可执行文件（打包时随应用内置），默认走 npx */
  command?: string
  args?: string[]
  env?: Record<string, string>
}

export class DshAdapter implements AgentAdapter {
  readonly id = 'dsh'
  private proc?: ChildProcess
  private port: number
  constructor(private opts: DshOptions = {}) {
    this.port = opts.port ?? 3080
  }

  get baseUrl() {
    return `http://127.0.0.1:${this.port}`
  }

  async start() {
    const cmd = this.opts.command ?? 'npx'
    const args = this.opts.args ?? ['-y', `@deepseek-ai/dsh`, 'web', '--no-open']
    this.proc = spawn(cmd, args, {
      env: { ...process.env, PORT: String(this.port), ...this.opts.env },
      stdio: 'pipe',
      shell: process.platform === 'win32',
    })
    await this.waitReady()
  }

  private async waitReady(timeoutMs = 30_000) {
    const t0 = Date.now()
    while (Date.now() - t0 < timeoutMs) {
      try {
        const r = await fetch(this.baseUrl)
        if (r.ok) return
      } catch {}
      await new Promise((r) => setTimeout(r, 500))
    }
    throw new Error('DeepSeek Harness 启动超时')
  }

  async stop() {
    this.proc?.kill()
  }

  async chat(messages: ChatMessage[], _tools: ToolDefinition[], onEvent: (e: AgentEvent) => void) {
    // TODO(dsh): 按锁定版本的会话 API 实现流式对话；工具由 dsh 插件桥注册，无需在此传入。
    onEvent({ type: 'error', message: 'DshAdapter.chat 尚未接入，请在设置中切换为直连模式' })
    onEvent({ type: 'done' })
    void messages
  }
}
