import { appendFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'

/** 直连模式的事件流水文件名（任务工作区内，一行一个 JSON；粒度与 dsh 的 session.v4.jsonl 相当） */
export const EVENT_LOG_FILE = 'agent-events.jsonl'

const SECRET_KEY = /key|token|secret|passw|authorization|cookie|credential/i
const COMMAND_KEY = /^(command|cmd|script)$/i
const MAX_STR = 200
const MAX_ERR = 500

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…(+${s.length - n})` : s)

/** 错误原文里可能回显的 Key / Bearer 令牌换成掩码，再截断 */
export function scrubText(text: string, max = MAX_ERR): string {
  const s = text
    .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{6,}/gi, '$1***')
    .replace(/\b(sk|pk|rk|AIza|ghp|gho|xox[a-z])[-_A-Za-z0-9]{12,}/g, '$1-***')
    .replace(/((?:api[_-]?key|token|secret|password)["']?\s*[:=]\s*["']?)[^\s"',}]{4,}/gi, '$1***')
  return cut(s, max)
}

/** 工具入参的脱敏摘要：Key 类字段掩码，command 只记长度，长字符串截断 */
export function summarizeInput(v: unknown, depth = 0): unknown {
  if (typeof v === 'string') return cut(scrubText(v, MAX_STR * 5), MAX_STR)
  if (v == null || typeof v !== 'object') return v
  if (depth >= 3) return '[…]'
  if (Array.isArray(v)) return v.slice(0, 10).map((x) => summarizeInput(x, depth + 1))
  const out: Record<string, unknown> = {}
  for (const [k, val] of Object.entries(v as Record<string, unknown>).slice(0, 30)) {
    if (SECRET_KEY.test(k)) out[k] = '[redacted]'
    else if (COMMAND_KEY.test(k)) out[k] = `[command ${typeof val === 'string' ? val.length : 0} chars]`
    else out[k] = summarizeInput(val, depth + 1)
  }
  return out
}

/** 写事件流水；写失败一律吞掉（可观测性不能影响任务本身），按调用顺序串行落盘 */
export class EventLog {
  private chain: Promise<void> = Promise.resolve()
  private ready = false
  constructor(private dir: string) {}
  write(type: string, fields: Record<string, unknown> = {}) {
    const line = JSON.stringify({ ts: new Date().toISOString(), type, ...fields }) + '\n'
    this.chain = this.chain.then(async () => {
      try {
        if (!this.ready) { await mkdir(this.dir, { recursive: true }); this.ready = true }
        await appendFile(join(this.dir, EVENT_LOG_FILE), line, 'utf8')
      } catch { /* ignore */ }
    })
  }
  flush() { return this.chain }
}
