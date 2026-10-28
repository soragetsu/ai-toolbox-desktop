/**
 * 计费路由：按能力读各自现有的设置，决定走官方云端（cloud）、自用 API（own）还是本机（local），并记录调用次数。
 * 积分先不算（用户 2026-10-24 定）：Quote / Spend 的 credits 一律 0，不在这里定价。
 */
import type { Capability, Quote, QuoteItem, Route, Spend, Step } from './types'

/** 工具 → 能力；llm 类带上 ctx.llm 用的板块（按 settings.llmFeatures 细分） */
export function capabilityOf(tool: string): { capability: Capability; feature?: string } {
  if (tool === 'llm.chat') return { capability: 'llm', feature: 'assistant' }
  if (tool === 'editor.copywrite') return { capability: 'llm', feature: 'editor' }
  if (tool === 'service.reply') return { capability: 'llm', feature: 'service' }
  if (tool === 'leads.draftReply') return { capability: 'llm', feature: 'leads' }
  if (tool === 'clone.read') return { capability: 'llm', feature: 'clone.vision' }
  if (tool === 'clone.script') return { capability: 'llm', feature: 'editor' }
  if (tool === 'image.generate' || tool === 'video.generate' || tool === 'clone.assets') return { capability: 'image' }
  if (tool === 'editor.tts' || tool === 'editor.asr' || tool === 'clone.voice') return { capability: 'speech' }
  if (tool === 'web.search' || tool === 'web.fetch') return { capability: 'search' }
  return { capability: 'local' }
}

/** 审批卡 / 气泡上的工具中文名 */
export const TOOL_LABELS: Record<string, string> = {
  'llm.chat': '对话',
  'web.search': '联网搜索',
  'web.fetch': '读取网页',
  'analyze.video': '拆片',
  'analyze.tiles': '拆片拼图',
  'analyze.frames': '取单帧',
  'analyze.cut': '截片段',
  'analyze.fetchRef': '抖音取片',
  'clone.read': '读片 · 拆片报告',
  'clone.template': '复刻模板',
  'clone.script': '复刻改写',
  'clone.voice': '复刻配音',
  'clone.assets': '复刻素材',
  'clone.build': '复刻出片',
  'clone.buildViaHypit': '复刻出片（hypit）',
  'clone.selfCheck': '出片自检',
  'render.layer': '动画层渲染',
  'render.preview': '动画预览',
  'render.templates': '动画模板清单',
  'editor.copywrite': '写文案',
  'image.generate': '生图',
  'video.generate': '生视频',
  'editor.tts': '配音',
  'editor.asr': 'AI 字幕',
  'editor.batchMix': '混剪出片',
  'douyin.draftUpload': '上传到抖音草稿箱',
  'leads.sendReply': '发送获客回复',
  'service.reply': '客服回复',
  'handoff_to': '交给同事',
  'dsh.shell': '执行命令',
}
export const toolLabel = (tool: string) => TOOL_LABELS[tool] ?? tool

export const ROUTE_LABELS: Record<Route, string> = { cloud: '云端 · 扣积分', own: '自用 API · 不扣积分', local: '本机 · 不扣积分' }
/** 云端暂不计费的工具（server 计价表单价为 0，见 server/src/routes/search.ts）；计费开始后从这里去掉 */
export const FREE_CLOUD_TOOLS = new Set(['web.search', 'web.fetch'])
export const routeNote = (tool: string, route: Route) => (route === 'cloud' && FREE_CLOUD_TOOLS.has(tool) ? '云端 · 暂不计费' : ROUTE_LABELS[route])

type Settings = Record<string, any>

/** 大模型：与主进程 resolveLlmSelection 同规则——板块细分 → 统一模型 → 官方云端；提供方不存在时回到云端 */
function llmRoute(s: Settings, feature: string): Route {
  const providers: { id: string }[] = Array.isArray(s.llmProviders) ? s.llmProviders : []
  const exists = (id?: string) => !!id && id !== 'cloud' && providers.some((p) => p.id === id)
  const own = s.llmFeatures?.[feature]?.providerId
  if (own && (own === 'cloud' || exists(own))) return own === 'cloud' ? 'cloud' : 'own'
  // 拆片读图不跟随统一模型（统一模型可能不支持图片），没单独指定 = 官方云端读图模型
  if (feature === 'clone.vision') return 'cloud'
  return exists(s.llmDefault?.providerId) ? 'own' : 'cloud'
}

/**
 * 默认的设置 → 路由规则：
 * - 大模型：llmFeatures / llmDefault（自定义提供方 = own）
 * - 生图 / 生视频：image.grsai.mode
 * - 语音：editor.speech.mode
 * - 联网搜索：office.search.mode，默认 cloud（server /v1/tools/search 中转）；own = 自用 DeepSeek Key 直连（plugins/web）
 */
export function routeFromSettings(s: Settings, tool: string): Route {
  const { capability, feature } = capabilityOf(tool)
  switch (capability) {
    case 'llm': return llmRoute(s, feature ?? 'assistant')
    case 'image': return s['image.grsai']?.mode === 'own' ? 'own' : 'cloud'
    case 'speech': return s['editor.speech']?.mode === 'own' ? 'own' : 'cloud'
    case 'search': return s['office.search']?.mode === 'own' ? 'own' : 'cloud'
    default: return 'local'
  }
}

export interface CostRecord {
  tool: string
  route: Route
  calls: number
  credits: number
}

export interface CostRouterOptions {
  settings?: () => Settings
  /** 宿主覆盖：返回 undefined 时按 routeFromSettings */
  resolve?: (tool: string) => Route | undefined
}

export const emptySpend = (): Spend => ({ credits: 0, ownCalls: 0, cloudCalls: 0 })

/** 续拆追加步骤的报价并入原报价（任务卡上的合计不丢） */
export function mergeQuote(base: Quote | undefined, extra: Quote): Quote {
  if (!base) return extra
  return {
    items: [...base.items, ...extra.items],
    totalCredits: base.totalCredits + extra.totalCredits,
    ownCalls: base.ownCalls + extra.ownCalls,
    cloudCalls: base.cloudCalls + extra.cloudCalls,
  }
}

export function addSpend(a: Spend, route: Route, calls: number, credits = 0): Spend {
  return {
    credits: a.credits + credits,
    ownCalls: a.ownCalls + (route === 'own' ? calls : 0),
    cloudCalls: a.cloudCalls + (route === 'cloud' ? calls : 0),
  }
}

export class CostRouter {
  private counts = new Map<string, CostRecord>()
  constructor(private opts: CostRouterOptions = {}) {}

  route(tool: string): Route {
    return this.opts.resolve?.(tool) ?? routeFromSettings(this.opts.settings?.() ?? {}, tool)
  }

  /** 一步的主路由：步骤里任一工具走 cloud 则为 cloud，否则 own，否则 local */
  stepRoute(tools: string[]): Route {
    const rs = tools.map((t) => this.route(t))
    return rs.includes('cloud') ? 'cloud' : rs.includes('own') ? 'own' : 'local'
  }

  /** 报价（积分 0，只列路由和预计调用次数） */
  quote(steps: (Pick<Step, 'id' | 'tools'> & { calls?: number })[]): Quote {
    const items: QuoteItem[] = []
    for (const s of steps) {
      const tools = s.tools.length ? s.tools : ['llm.chat']
      for (const tool of tools) {
        const route = this.route(tool)
        items.push({ stepId: s.id, tool, route, credits: 0, calls: route === 'local' ? 0 : Math.max(1, s.calls ?? 1), note: routeNote(tool, route) })
      }
    }
    return {
      items,
      totalCredits: 0,
      ownCalls: items.reduce((n, i) => n + (i.route === 'own' ? i.calls : 0), 0),
      cloudCalls: items.reduce((n, i) => n + (i.route === 'cloud' ? i.calls : 0), 0),
    }
  }

  /** 记一次调用；返回本次的路由和花费（credits 恒为 0） */
  record(tool: string, calls = 1, route = this.route(tool)): CostRecord {
    const key = route + ':' + tool
    const prev = this.counts.get(key) ?? { tool, route, calls: 0, credits: 0 }
    this.counts.set(key, { ...prev, calls: prev.calls + calls })
    return { tool, route, calls, credits: 0 }
  }

  /** 累计调用次数（按 路由 + 工具） */
  totals(): CostRecord[] {
    return [...this.counts.values()]
  }
}
