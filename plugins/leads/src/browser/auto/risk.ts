import type { DailyStats } from '../types'
import { DEFAULT_LIMITS, usedOf } from './limits'

const CN_DIGIT: Record<string, string> = {
  零: '0', 〇: '0', 一: '1', 幺: '1', 二: '2', 两: '2', 三: '3', 四: '4', 五: '5', 六: '6', 七: '7', 八: '8', 九: '9',
  壹: '1', 贰: '2', 叁: '3', 肆: '4', 伍: '5', 陆: '6', 柒: '7', 捌: '8', 玖: '9',
}
const CONTACT_WORDS = /微信|威信|薇信|徽信|维信|v信|vx|wx|weixin|wechat|加v|\+v|➕v|qq|扣扣|企鹅号|手机号|电话/

/** 联系方式检测（微信 / vx / wx 变体、手机号、长串数字含中文数字写法）；命中返回原因 */
export function findContact(text: string): string | undefined {
  const s = text.normalize('NFKC').toLowerCase()
  if (CONTACT_WORDS.test(s.replace(/\s+/g, ''))) return '含微信 / 电话等联系方式'
  const digits = s.replace(/[零〇一幺二两三四五六七八九壹贰叁肆伍陆柒捌玖]/g, (c) => CN_DIGIT[c]).replace(/[\s\-_.·,，、/]+/g, '')
  if (/1[3-9]\d{9}/.test(digits)) return '含手机号'
  if (/\d{7,}/.test(digits)) return '含疑似号码'
  return undefined
}

const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '')
function bigrams(s: string): Set<string> {
  const t = normalize(s)
  if (t.length < 2) return new Set(t ? [t] : [])
  const out = new Set<string>()
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2))
  return out
}

/** 字符 bigram Jaccard，0-1 */
export function similarity(a: string, b: string): number {
  const x = bigrams(a), y = bigrams(b)
  if (!x.size || !y.size) return 0
  let inter = 0
  for (const g of x) if (y.has(g)) inter++
  return inter / (x.size + y.size - inter)
}

/** 达到即标红 */
export const SIMILAR_THRESHOLD = 0.6

export function maxSimilarity(text: string, others: string[]): number {
  let m = 0
  for (const o of others) m = Math.max(m, similarity(text, o))
  return m
}

/** 每条文本与其余文本的最大相似度的平均值 */
export function averageSimilarity(texts: string[]): number {
  if (texts.length < 2) return 0
  return texts.reduce((sum, t, i) => sum + maxSimilarity(t, texts.filter((_, j) => j !== i)), 0) / texts.length
}

export type RiskLevel = 'green' | 'yellow' | 'red'
export interface RiskIndex { score: number; level: RiskLevel; tip: string }

/**
 * 今日风险指数 0-100：评论量 35、私信量 25（相对建议上限，超出继续加分）、内容相似度 25、失败数 15。
 * 只是估算，用来提醒，不代表平台的真实判定。
 */
export function riskIndex(stats: DailyStats, avgSimilarity: number): RiskIndex {
  const used = usedOf(stats)
  const c = Math.min(1.4, used.comment / DEFAULT_LIMITS.comment)
  const d = Math.min(1.4, used.dm / DEFAULT_LIMITS.dm)
  const s = Math.min(1, avgSimilarity / SIMILAR_THRESHOLD)
  const f = Math.min(1, (stats.failures ?? 0) / 5)
  const parts = { comment: 35 * c, dm: 25 * d, similar: 25 * s, failure: 15 * f }
  const score = Math.min(100, Math.round(parts.comment + parts.dm + parts.similar + parts.failure))
  const level: RiskLevel = score >= 70 ? 'red' : score >= 40 ? 'yellow' : 'green'
  if (level === 'green') return { score, level, tip: '今日风险较低，继续保持内容差异化、别留联系方式' }
  const top = (Object.keys(parts) as (keyof typeof parts)[]).sort((a, b) => parts[b] - parts[a])[0]
  const why = {
    comment: `今日评论 ${used.comment} 条，接近或超过建议的 ${DEFAULT_LIMITS.comment} 条`,
    dm: `今日私信 ${used.dm} 条，接近或超过建议的 ${DEFAULT_LIMITS.dm} 条`,
    similar: '内容相似度偏高，建议改写标红的内容',
    failure: `今日发送失败 ${stats.failures} 次，可能已被限制`,
  }[top]
  return { score, level, tip: level === 'red' ? `${why}；风险较高，建议暂停托管、明天再继续` : `${why}，请留意` }
}
