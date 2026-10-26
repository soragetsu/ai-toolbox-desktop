/**
 * 岗位卡（TALENT-MARKET-PLAN §3）：内置 7 张卡、目录卡校验（sanitizeCard，客户端是最终关口）、市场视图（viewOf）。
 * 纯函数，无 Node / DOM 依赖。审批、积分、路由都不在卡里：审批看工具定义，路由看 CostRouter（S7）。
 */
import { toolLabel } from './cost-router'
import { BUILTIN_EMPLOYEE_IDS, CUSTOM_EMPLOYEE_PREFIX, EMPLOYEE_PROPS, buildEmployees, builtinDuty, builtinRequiredTools, isRestrictedTool } from './employees'
import type { EmployeeProp, JobCard, JobCardCategory, JobCardStatus, JobCardView, Route } from './types'

/** 长度上限（S3）：超长直接拒卡，不截断（免得截出半句话改了意思） */
export const CARD_LIMITS = {
  name: 8, role: 12, summary: 60, abilities: 5, ability: 24, duty: 600, sop: 12, sopStep: 120,
  examples: 4, example: 40, changelog: 120, tools: 16, bytes: 4 * 1024, catalogCards: 100, catalogBytes: 256 * 1024,
} as const
export const CARD_CATEGORIES: readonly JobCardCategory[] = ['manage', 'content', 'video', 'growth', 'service']
export const CARD_ICONS: readonly string[] = ['list', 'film', 'pencil', 'brush', 'clapper', 'phone', 'chat']
/** 内置卡版本：改内置员工的人设 / 工具时 +1（Q5：内置卡自动更新，不需要老板点） */
export const BUILTIN_CARD_VERSION = '1.0.0'

const CARD_ID = /^[a-z0-9-]{2,24}$/
const SEMVER = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/
const TOOL_NAME = /^[a-z][a-zA-Z0-9]*(\.[a-zA-Z0-9]+){1,3}$/
/** 控制字符一律拒（界面按纯文本渲染，但不让卡里藏不可见内容） */
const CONTROL = new RegExp(`[${([[0, 8], [11, 31], [127, 127], [0x2028, 0x2029], [0x202a, 0x202e], [0x2066, 0x2069]] as const).map(([a, b]) => `${String.fromCharCode(a)}-${String.fromCharCode(b)}`).join('')}]`)

/** 内置卡的市场展示信息（人设 / 工具原样取自 employees.ts 的 DEFS） */
const BUILTIN_META: Record<string, { summary: string; abilities: string[]; category: JobCardCategory }> = {
  butler: { summary: '把老板的任务拆成步骤、派给合适的同事，最后汇总简报。', abilities: ['拆解任务、排依赖', '按工具派给同事', '汇总简报'], category: 'manage' },
  director: { summary: '找同类爆款、拆出钩子和节奏，产出结构卡交给文案和剪辑。', abilities: ['按关键词找同类爆款', '拆钩子 / 节奏 / 段落 / 引导', '出结构卡（带出处）'], category: 'video' },
  writer: { summary: '写口播文案和标题，复刻时按模板逐槽改写。', abilities: ['口播文案、标题多版', '按模板逐槽改写'], category: 'content' },
  painter: { summary: '出封面、海报和生视频素材。', abilities: ['封面 / 海报生图', '生视频', '复刻素材主图与派生'], category: 'content' },
  editor: { summary: '配音、字幕、混剪出片，复刻时按时间线合成。', abilities: ['TTS 配音与字幕', '批量混剪出片', '复刻合成与动画层'], category: 'video' },
  leads: { summary: '按关键词找高意向评论，起草回复、引导私信。', abilities: ['关键词扫评论', '起草回复', '对外回复（需审批）'], category: 'growth' },
  service: { summary: '按知识库回复私信和售后问题。', abilities: ['检索知识库', '私信 / 售后回复'], category: 'service' },
}

/** 内置 7 张卡（kind: builtin）：id 不变，字段与 DEFS 一一对应；不进 settings 快照，按 id 取 */
export const BUILTIN_CARDS: readonly JobCard[] = buildEmployees().map((e) => {
  const meta = BUILTIN_META[e.id]
  const required = new Set(builtinRequiredTools(e.id))
  return {
    schema: 1 as const, id: e.id, version: BUILTIN_CARD_VERSION, kind: 'builtin' as const,
    name: e.name, role: e.role, summary: meta?.summary ?? e.role, abilities: meta?.abilities ?? [e.role],
    duty: builtinDuty(e.id), tools: e.tools.map((name) => (required.has(name) ? { name } : { name, optional: true })),
    category: meta?.category ?? 'content', prop: e.prop, icon: e.icon, ...(e.expertId ? { expertId: e.expertId } : {}), pro: e.pro,
  }
})
export const builtinCard = (id: string) => BUILTIN_CARDS.find((c) => c.id === id)

/** skill 卡可以声明的工具：只能是内置员工用到的业务工具，去掉设置 / 账号类（S6） */
export const SKILL_TOOLS: readonly string[] = [...new Set(BUILTIN_CARDS.flatMap((c) => c.tools.map((t) => t.name)))].filter((t) => !isRestrictedTool(t))

export const requiredToolsOf = (card: Pick<JobCard, 'tools'>) => card.tools.filter((t) => !t.optional).map((t) => t.name)

/** semver 比较：a < b 返回负数；格式不对的当 0.0.0 */
export function compareVersion(a: string | undefined, b: string | undefined) {
  const parts = (v?: string) => (v && SEMVER.test(v) ? v.split('.').map(Number) : [0, 0, 0])
  const x = parts(a), y = parts(b)
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i]
  return 0
}

const byteLength = (s: string) => new TextEncoder().encode(s).length
const chars = (s: string) => [...s].length

function text(v: unknown, field: string, max: number, required = true): string | undefined {
  if (v === undefined || v === null) {
    if (required) throw new Error(`缺少 ${field}`)
    return undefined
  }
  if (typeof v !== 'string') throw new Error(`${field} 不是文本`)
  const s = v.trim()
  if (!s) { if (required) throw new Error(`${field} 为空`); return undefined }
  if (chars(s) > max) throw new Error(`${field} 超过 ${max} 字`)
  if (CONTROL.test(s)) throw new Error(`${field} 含控制字符`)
  return s
}

function list(v: unknown, field: string, maxItems: number, maxChars: number, min = 0): string[] | undefined {
  if (v === undefined || v === null) {
    if (min) throw new Error(`缺少 ${field}`)
    return undefined
  }
  if (!Array.isArray(v)) throw new Error(`${field} 不是列表`)
  if (v.length < min) throw new Error(`${field} 至少 ${min} 条`)
  if (v.length > maxItems) throw new Error(`${field} 超过 ${maxItems} 条`)
  return v.map((x, i) => text(x, `${field}[${i}]`, maxChars)!)
}

/**
 * 目录卡校验（S2–S6）：结构、长度、枚举、id 不冒用内置 / 自建、kind 只能是 skill / plugin、工具白名单。
 * 不合格抛错（原因写在 message 里）；未知字段丢掉；不截断。
 */
export function sanitizeCard(input: unknown): JobCard {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('岗位卡不是对象')
  let raw: string
  try { raw = JSON.stringify(input) } catch { throw new Error('岗位卡无法序列化') }
  if (byteLength(raw) > CARD_LIMITS.bytes) throw new Error(`岗位卡超过 ${CARD_LIMITS.bytes / 1024} KB`)
  const p = input as Record<string, unknown>
  if (p.schema !== 1) throw new Error('不支持的岗位卡版本')
  const id = typeof p.id === 'string' ? p.id : ''
  if (!CARD_ID.test(id)) throw new Error('岗位卡 id 不合法')
  if (BUILTIN_EMPLOYEE_IDS.includes(id)) throw new Error(`岗位卡 id「${id}」与内置员工冲突`)
  if (id.startsWith(CUSTOM_EMPLOYEE_PREFIX)) throw new Error(`岗位卡 id「${id}」与自建员工冲突`)
  if (p.kind !== 'skill' && p.kind !== 'plugin') throw new Error('目录卡的 kind 只能是 skill / plugin')
  const kind = p.kind
  const version = typeof p.version === 'string' && SEMVER.test(p.version) ? p.version : ''
  if (!version) throw new Error('岗位卡版本号不是 x.y.z')
  if (!Array.isArray(p.tools)) throw new Error('缺少 tools')
  if (p.tools.length > CARD_LIMITS.tools) throw new Error(`tools 超过 ${CARD_LIMITS.tools} 个`)
  const seen = new Set<string>()
  const tools = p.tools.map((t, i) => {
    const o = (t && typeof t === 'object' ? t : {}) as Record<string, unknown>
    const name = typeof o.name === 'string' ? o.name.trim() : ''
    if (!TOOL_NAME.test(name)) throw new Error(`tools[${i}] 名字不合法`)
    if (isRestrictedTool(name)) throw new Error(`工具 ${name} 不能写进岗位卡`)
    if (kind === 'skill' && !SKILL_TOOLS.includes(name)) throw new Error(`skill 卡不能用工具 ${name}`)
    if (seen.has(name)) throw new Error(`工具 ${name} 重复`)
    seen.add(name)
    if (o.optional !== undefined && typeof o.optional !== 'boolean') throw new Error(`tools[${i}].optional 不是布尔值`)
    return o.optional === true ? { name, optional: true } : { name }
  })
  let requires: JobCard['requires']
  if (p.requires !== undefined) {
    const r = p.requires as Record<string, unknown> | null
    if (!r || typeof r !== 'object') throw new Error('requires 不是对象')
    if (r.app !== undefined) {
      if (typeof r.app !== 'string' || !SEMVER.test(r.app)) throw new Error('requires.app 不是 x.y.z')
      requires = { app: r.app }
    }
  }
  if (!CARD_CATEGORIES.includes(p.category as JobCardCategory)) throw new Error('category 不在已知分类里')
  if (!EMPLOYEE_PROPS.includes(p.prop as EmployeeProp)) throw new Error('prop 只能从已画好的道具里选')
  if (!CARD_ICONS.includes(p.icon as string)) throw new Error('icon 不在已知图标里')
  if (p.pro !== undefined && typeof p.pro !== 'boolean') throw new Error('pro 不是布尔值')
  if (p.revoked !== undefined && typeof p.revoked !== 'boolean') throw new Error('revoked 不是布尔值')
  const card: JobCard = {
    schema: 1, id, version, kind,
    name: text(p.name, 'name', CARD_LIMITS.name)!,
    role: text(p.role, 'role', CARD_LIMITS.role)!,
    summary: text(p.summary, 'summary', CARD_LIMITS.summary)!,
    abilities: list(p.abilities, 'abilities', CARD_LIMITS.abilities, CARD_LIMITS.ability, 1)!,
    duty: text(p.duty, 'duty', CARD_LIMITS.duty)!,
    tools,
    category: p.category as JobCardCategory,
    prop: p.prop as EmployeeProp,
    icon: p.icon as string,
    pro: p.pro === true,
  }
  if (/[@\s]/.test(card.name)) throw new Error('name 里不能有空格或 @')
  const sop = list(p.sop, 'sop', CARD_LIMITS.sop, CARD_LIMITS.sopStep)
  const examples = list(p.examples, 'examples', CARD_LIMITS.examples, CARD_LIMITS.example)
  const changelog = text(p.changelog, 'changelog', CARD_LIMITS.changelog, false)
  if (sop?.length) card.sop = sop
  if (examples?.length) card.examples = examples
  if (requires) card.requires = requires
  if (p.revoked === true) card.revoked = true
  if (changelog) card.changelog = changelog
  return card
}

/** 整个目录：≤ 256 KB、≤ 100 张；坏卡丢掉、不影响别的卡；同 id 只留第一张 */
export function sanitizeCatalog(input: unknown): { cards: JobCard[]; rejected: { id?: string; error: string }[] } {
  const data = (input && typeof input === 'object' ? (input as { cards?: unknown }).cards ?? input : input)
  if (!Array.isArray(data)) throw new Error('岗位卡目录不是列表')
  let raw = ''
  try { raw = JSON.stringify(data) } catch { throw new Error('岗位卡目录无法序列化') }
  if (byteLength(raw) > CARD_LIMITS.catalogBytes) throw new Error(`岗位卡目录超过 ${CARD_LIMITS.catalogBytes / 1024} KB`)
  const cards: JobCard[] = []
  const rejected: { id?: string; error: string }[] = []
  for (const item of data.slice(0, CARD_LIMITS.catalogCards)) {
    const id = typeof (item as { id?: unknown })?.id === 'string' ? (item as { id: string }).id : undefined
    try {
      const card = sanitizeCard(item)
      if (cards.some((c) => c.id === card.id)) throw new Error('id 重复')
      cards.push(card)
    } catch (e) {
      rejected.push({ id, error: e instanceof Error ? e.message : String(e) })
    }
  }
  if (data.length > CARD_LIMITS.catalogCards) rejected.push({ error: `目录超过 ${CARD_LIMITS.catalogCards} 张，多出的已忽略` })
  return { cards, rejected }
}

/** 内置卡在前（不能被目录覆盖），目录卡按原顺序跟在后面 */
export const mergeCatalog = (remote: readonly JobCard[] = []): JobCard[] =>
  [...BUILTIN_CARDS, ...remote.filter((c) => !BUILTIN_EMPLOYEE_IDS.includes(c.id))]

export interface ViewContext {
  /** 当前已注册的工具名 */
  registered: Iterable<string>
  /** 当前桌面端版本；不传 = 不判断 requires.app */
  appVersion?: string
  /** 已招的人：id → 状态与已招版本（名单里的） */
  hired: ReadonlyMap<string, { state: 'active' | 'paused'; version?: string }>
  /** 还剩几个空座位 */
  seatsFree: number
  route?: (tool: string) => Route
  /** 工具定义里标了 requiresApproval（函数形式按「可能需要」算） */
  approval?: (tool: string) => boolean
}

/** 市场页的一张卡（§3.4 的每种状态）：纯函数，不回存 */
export function viewOf(card: JobCard, ctx: ViewContext): JobCardView {
  const reg = new Set(ctx.registered)
  const missing = requiredToolsOf(card).filter((t) => !reg.has(t))
  const hired = ctx.hired.get(card.id)
  let status: JobCardStatus
  if (card.revoked) status = 'revoked'
  else if (hired) status = hired.state === 'paused' ? 'paused' : 'hired'
  else if (card.requires?.app && ctx.appVersion && compareVersion(ctx.appVersion, card.requires.app) < 0) status = 'needs_upgrade'
  else if (missing.length) status = 'missing_tools'
  else if (ctx.seatsFree <= 0) status = 'seats_full'
  else status = 'hireable'
  return {
    ...card,
    tools: card.tools.map((t) => ({ ...t })),
    status,
    ...(hired ? { hiredVersion: hired.version ?? card.version } : {}),
    ...(missing.length ? { missing } : {}),
    toolsView: card.tools.map((t) => ({
      name: t.name, label: toolLabel(t.name), registered: reg.has(t.name), optional: !!t.optional,
      route: ctx.route?.(t.name) ?? 'local', approval: ctx.approval?.(t.name) ?? false,
    })),
    creditsHint: 0,
  }
}

/** 已招版本比目录旧 = 「有更新」（主版本号变了 = 换了个人，同样要老板点更新） */
export const hasUpdate = (v: Pick<JobCardView, 'version' | 'hiredVersion'>) => !!v.hiredVersion && compareVersion(v.hiredVersion, v.version) < 0
