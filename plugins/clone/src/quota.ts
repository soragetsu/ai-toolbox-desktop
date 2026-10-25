import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

/**
 * 读图每日上限（本机计数，CLONE-PLAN R4）：dataDir/clone/vision-usage.json，按本机日期清零。
 * 上限读 settings['clone.vision'].dailyLimit，默认 50 次 / 天，0 = 不限。云端模式 server 另有按账号的上限。
 */
export const DEFAULT_DAILY_LIMIT = 50

export class VisionQuotaError extends Error {}

export const dailyLimitOf = (settings: Record<string, any>) => {
  const v = Number(settings?.['clone.vision']?.dailyLimit)
  return Number.isFinite(v) && v >= 0 ? Math.floor(v) : DEFAULT_DAILY_LIMIT
}

const today = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

export class VisionQuota {
  private file: string
  private state: { day: string; count: number }

  constructor(dataDir: string, readonly limit: number, private now = () => new Date()) {
    this.file = join(dataDir, 'clone', 'vision-usage.json')
    this.state = { day: today(this.now()), count: 0 }
    try {
      if (existsSync(this.file)) {
        const j = JSON.parse(readFileSync(this.file, 'utf8'))
        if (j?.day === this.state.day && Number.isFinite(j.count)) this.state.count = j.count
      }
    } catch { /* 坏文件当 0 */ }
  }

  get used() {
    this.roll()
    return this.state.count
  }

  get remaining() {
    return this.limit > 0 ? Math.max(0, this.limit - this.used) : Infinity
  }

  private roll() {
    const d = today(this.now())
    if (d !== this.state.day) this.state = { day: d, count: 0 }
  }

  private message() {
    return `今日读图已用 ${this.state.count} 次，达到上限（${this.limit} 次 / 天）。请明天再试，或在 设置 → 模型 →「拆片 · 读图」调高每日上限`
  }

  /** 确认还够 n 次（开读前检查） */
  ensure(n: number) {
    if (this.limit > 0 && this.remaining < n) throw new VisionQuotaError(this.remaining <= 0 ? this.message() : `今日读图只剩 ${this.remaining} 次（上限 ${this.limit} 次 / 天），这次读片预计要 ${n} 次：可改用 depth: "quick"，或在 设置 → 模型 →「拆片 · 读图」调高每日上限`)
  }

  /** 记一次读图调用；超过上限抛错 */
  take() {
    this.roll()
    if (this.limit > 0 && this.state.count >= this.limit) throw new VisionQuotaError(this.message())
    this.state.count++
    mkdirSync(dirname(this.file), { recursive: true })
    writeFileSync(this.file, JSON.stringify(this.state), 'utf8')
  }
}
