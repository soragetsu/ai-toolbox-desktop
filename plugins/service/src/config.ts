import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

export interface ServiceConfig {
  /** 客服人设（系统提示词开头） */
  persona: string
  /** 新会话欢迎语 */
  welcome: string
  /** 命中即转人工的关键词 */
  handoffKeywords: string[]
  /** 转人工时回复给客户的话 */
  handoffReply: string
  /** 知识库没有相关资料时的回复 */
  fallbackReply: string
  /** 渠道消息是否自动回复 */
  autoReply: boolean
  /** 回答字数上限 */
  maxChars: number
}

export const DEFAULT_CONFIG: ServiceConfig = {
  persona: '你是热情专业的客服小助手，说话亲切简洁，称呼客户为「您」',
  welcome: '您好～我是智能客服，有什么可以帮您？',
  handoffKeywords: ['人工', '投诉', '退款', '律师', '12315', '举报'],
  handoffReply: '已为您转接人工客服，请稍候～',
  fallbackReply: '这个问题我先帮您记下，稍后让同事确认后回复您～',
  autoReply: true,
  maxChars: 80,
}

/** 规范化：去空白、去重关键词、限制范围，保证落盘的配置总是合法 */
export function normalizeConfig(c: Partial<ServiceConfig> | null | undefined): ServiceConfig {
  const s = (v: unknown, d: string) => (typeof v === 'string' && v.trim() ? v.trim() : d)
  const kw = Array.isArray(c?.handoffKeywords)
    ? c!.handoffKeywords
    : typeof (c as any)?.handoffKeywords === 'string'
      ? String((c as any).handoffKeywords).split(/[,，、\s]+/)
      : DEFAULT_CONFIG.handoffKeywords
  return {
    persona: s(c?.persona, DEFAULT_CONFIG.persona),
    welcome: typeof c?.welcome === 'string' ? c.welcome.trim() : DEFAULT_CONFIG.welcome,
    handoffKeywords: [...new Set(kw.map((k) => String(k).trim()).filter(Boolean))].slice(0, 100),
    handoffReply: s(c?.handoffReply, DEFAULT_CONFIG.handoffReply),
    fallbackReply: s(c?.fallbackReply, DEFAULT_CONFIG.fallbackReply),
    autoReply: typeof c?.autoReply === 'boolean' ? c.autoReply : DEFAULT_CONFIG.autoReply,
    maxChars: Math.min(500, Math.max(20, Math.round(Number(c?.maxChars) || DEFAULT_CONFIG.maxChars))),
  }
}

export class ConfigStore {
  config: ServiceConfig = { ...DEFAULT_CONFIG }
  constructor(private file: string) {}
  async load() {
    try { this.config = normalizeConfig(JSON.parse(await readFile(this.file, 'utf8'))) } catch { this.config = { ...DEFAULT_CONFIG } }
    return this.config
  }
  async save(patch: Partial<ServiceConfig>) {
    this.config = normalizeConfig({ ...this.config, ...patch })
    await mkdir(dirname(this.file), { recursive: true })
    await writeFile(`${this.file}.tmp`, JSON.stringify(this.config, null, 2))
    await rename(`${this.file}.tmp`, this.file)
    return this.config
  }
}

/** 返回命中的转人工关键词（不区分大小写），未命中返回 null */
export function matchHandoff(text: string, keywords: string[]): string | null {
  const t = text.toLowerCase()
  return keywords.find((k) => k && t.includes(k.toLowerCase())) ?? null
}
