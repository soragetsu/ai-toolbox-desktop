import { tx, type DB } from './db'

/**
 * 计价表（单位：积分）
 * - per1kTokens：按 token 计价（LLM），向上取整，最低 min
 * - perCall：按次计价（生图 / 生视频）
 * 可用环境变量 PRICING_JSON 覆盖，例如 {"image.generate":{"perCall":8}}
 */
export type PriceRule = { per1kTokens: number; min?: number; maxOutputTokens?: number } | { perCall: number }
export type Pricing = Record<string, PriceRule>

export const DEFAULT_PRICING: Pricing = {
  'llm.chat': { per1kTokens: 1, min: 1, maxOutputTokens: 1024 },
  'image.generate': { perCall: 10 },
  'video.generate': { perCall: 50 },
  /** 云端 ComfyUI 中转：图片按张、视频按次 */
  'comfy.image': { perCall: 2 },
  'comfy.video': { perCall: 20 },
  /** grsai（默认生图 / 生视频通道）：图片按张、视频按条；可按模型覆盖，如 "grsai.image:nano-banana-pro" */
  'grsai.image': { perCall: 4 },
  'grsai.video': { perCall: 60 },
  /** 剪辑语音：ASR 按每分钟、TTS 按每千字（单价 × 用量，向上取整，最低 1） */
  'asr.minute': { perCall: 2 },
  'tts.1kchars': { perCall: 5 },
  /** 联网搜索 / 读网页（DeepSeek Search / Fetch，按次）：单价待定，先为 0（不扣积分，路由照常预扣 / 退款结构） */
  'web.search': { perCall: 0 },
  'web.fetch': { perCall: 0 },
}

export class BillingError extends Error {
  constructor(message: string, public statusCode = 402) { super(message) }
}

/** 粗略估算 token：中日韩字符约 1 token/字，其余约 4 字符/token */
export function estimateTokens(text: string): number {
  let cjk = 0
  for (const ch of text) if (/[\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/.test(ch)) cjk++
  return Math.ceil(cjk + (text.length - cjk) / 4)
}

/**
 * 每张图片按固定 token 估算（DeepSeek 官方文档 guides/vision：图片先缩放到约 1300×1300 像素当量，每图上限 1024 token），
 * 不按 base64 长度估，否则一张拼图会被估成几十万 token。结算仍以上游 usage 为准。
 */
export const IMAGE_TOKENS = 1024

const isImagePart = (p: any) => p && typeof p === 'object' && (p.type === 'image_url' || p.type === 'image' || p.type === 'input_image')

/** 请求里的图片张数（OpenAI 兼容数组 content 的 image_url 块） */
export function countImages(body: any): number {
  const msgs: any[] = Array.isArray(body?.messages) ? body.messages : []
  return msgs.reduce((n, m) => n + (Array.isArray(m?.content) ? m.content.filter(isImagePart).length : 0), 0)
}

/** 数组 content：文本块取 text，图片块不计入文本（单独按 IMAGE_TOKENS 估） */
const contentText = (c: any): string => {
  if (typeof c === 'string') return c
  if (Array.isArray(c)) return c.map((p) => (isImagePart(p) ? '' : typeof p?.text === 'string' ? p.text : typeof p === 'string' ? p : JSON.stringify(p ?? ''))).join('\n')
  return JSON.stringify(c ?? '')
}

export function estimateChatTokens(body: any, rule: { maxOutputTokens?: number }): { input: number; output: number } {
  const msgs: any[] = Array.isArray(body?.messages) ? body.messages : []
  const text = msgs.map((m) => contentText(m?.content)).join('\n')
  const input = estimateTokens(text) + msgs.length * 4 + countImages(body) * IMAGE_TOKENS
  const output = Math.min(Number(body?.max_tokens) || rule.maxOutputTokens || 1024, 8192)
  return { input, output }
}

export function priceOf(pricing: Pricing, sku: string, tokens?: number): number {
  const rule = pricing[sku]
  if (!rule) throw new BillingError(`未配置计价：${sku}`, 500)
  if ('perCall' in rule) return rule.perCall
  return Math.max(rule.min ?? 1, Math.ceil(((tokens ?? 0) / 1000) * rule.per1kTokens))
}

export interface LedgerRow { id: number; delta: number; balance: number; kind: string; sku: string | null; note: string | null; ref_id: number | null; created_at: number }

export class Billing {
  constructor(private db: DB, public pricing: Pricing) {}

  balance(userId: number): number {
    const r = this.db.prepare('SELECT credits FROM users WHERE id = ?').get(userId) as { credits: number } | undefined
    return r?.credits ?? 0
  }

  /** 记账（原子）：delta 可正可负；allowNegative=false 时余额不足抛 402 */
  private post(userId: number, delta: number, kind: string, opts: { sku?: string; note?: string; refId?: number; allowNegative?: boolean } = {}): LedgerRow {
    return tx(this.db, () => {
      const cur = this.balance(userId)
      const next = cur + delta
      if (delta < 0 && next < 0 && !opts.allowNegative) throw new BillingError(`积分不足（需要 ${-delta}，剩余 ${cur}）`)
      this.db.prepare('UPDATE users SET credits = ? WHERE id = ?').run(next, userId)
      const now = Date.now()
      const r = this.db.prepare('INSERT INTO credit_ledger (user_id, delta, balance, kind, sku, note, ref_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(userId, delta, next, kind, opts.sku ?? null, opts.note ?? null, opts.refId ?? null, now)
      return { id: Number(r.lastInsertRowid), delta, balance: next, kind, sku: opts.sku ?? null, note: opts.note ?? null, ref_id: opts.refId ?? null, created_at: now }
    })
  }

  credit(userId: number, amount: number, kind: string, note?: string) {
    return this.post(userId, amount, kind, { note, allowNegative: true })
  }

  /** 先扣：返回扣费记录，失败时调用 refund 退还 */
  hold(userId: number, sku: string, amount: number, note?: string) {
    if (amount <= 0) throw new BillingError('扣费金额必须为正', 500)
    return this.post(userId, -amount, 'charge', { sku, note })
  }

  /** 退还某条扣费记录（可部分退还），同一条扣费累计退还不超过原金额 */
  refund(userId: number, charge: LedgerRow, amount = -charge.delta, note = '调用失败自动退还') {
    const refunded = (this.db.prepare("SELECT COALESCE(SUM(delta), 0) AS s FROM credit_ledger WHERE ref_id = ? AND kind = 'refund'").get(charge.id) as { s: number }).s
    const left = -charge.delta - refunded
    const n = Math.min(amount, left)
    if (n <= 0) return null
    return this.post(userId, n, 'refund', { sku: charge.sku ?? undefined, refId: charge.id, note })
  }

  /** 实际用量超出预扣时补扣（余额不足则扣到 0 为止，不阻断已完成的调用） */
  topUp(userId: number, charge: LedgerRow, amount: number) {
    if (amount <= 0) return null
    const n = Math.min(amount, this.balance(userId))
    if (n <= 0) return null
    return this.post(userId, -n, 'charge', { sku: charge.sku ?? undefined, refId: charge.id, note: '按实际用量补扣' })
  }

  /** 按次计费：先扣后执行，抛错则全额退还 */
  async metered<T>(userId: number, sku: string, fn: () => Promise<T>, note?: string): Promise<T> {
    const charge = this.hold(userId, sku, priceOf(this.pricing, sku), note)
    try {
      return await fn()
    } catch (e) {
      this.refund(userId, charge)
      throw e
    }
  }

  ledger(userId: number, limit = 50, beforeId?: number): LedgerRow[] {
    return this.db.prepare(`SELECT id, delta, balance, kind, sku, note, ref_id, created_at FROM credit_ledger
      WHERE user_id = ? ${beforeId ? 'AND id < ?' : ''} ORDER BY id DESC LIMIT ?`)
      .all(...(beforeId ? [userId, beforeId, limit] : [userId, limit])) as unknown as LedgerRow[]
  }
}
