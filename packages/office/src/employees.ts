/**
 * 员工注册表：员工 id → { sessionId, tools[], persona, prop }。
 * id、配色、配饰按 OFFICE-DEMO-BRIEF §5.3；能对上专家团（packages/agent experts.ts）的员工复用专家的偏好提示词，
 * 由宿主把 BUILTIN_EXPERTS / mergeExperts() 的结果传进 buildEmployees()（本包不依赖 @toolbox/agent）。
 */
import type { Employee, EmployeeProp } from './types'

export const MANAGER_ID = 'butler'
export const SESSION_PREFIX = 'office-'
export const sessionIdOf = (employeeId: string) => SESSION_PREFIX + employeeId

/** 专家团专家的最小形状（Expert 的子集） */
export interface ExpertLike {
  id: string
  name?: string
  prompt: string
}

/** required：岗位卡里缺一个就「待上岗」的工具（TALENT-MARKET-PLAN §3.4），其余声明的工具都算 optional */
type Def = Omit<Employee, 'sessionId' | 'persona'> & { duty: string; required?: string[] }

/**
 * tools 用插件里的真实工具名；douyin.draftUpload 是规划中的工具，
 * 宿主 restrict 前会过滤成已注册的工具，没注册就自然不可用。
 */
const DEFS: Def[] = [
  {
    id: 'butler', name: '管家', role: '经理 · 拆解派活', expertId: 'guan', color: '#6f7fd8', prop: 'bowtie', icon: 'list', desk: 0, pro: false,
    tools: [], required: [],
    duty: '你是办公室经理。老板下达任务后，你把它拆成步骤、派给合适的同事，最后汇总简报。你自己不调用业务工具。',
  },
  {
    id: 'director', name: '爆款导演', role: '拆片 · 结构卡', color: '#e0708f', prop: 'megaphone', icon: 'film', desk: 1, pro: false,
    required: ['web.search', 'analyze.video'],
    tools: ['web.search', 'web.fetch', 'analyze.video', 'analyze.fetchRef', 'analyze.tiles', 'analyze.frames', 'analyze.cut', 'clone.read', 'clone.template'],
    duty: [
      '你负责找参考爆款、拆片，产出结构卡（钩子、节奏、段落、引导）。引用的数据要写出处。',
      '做法：1. 用 web.search 找 3–5 条同类高赞视频，一次一个关键词，记下标题和链接；',
      '2. 老板给了本机参考片时用 analyze.video 取证（镜头、帧差分候选、逐字口播、响度 / 停顿、粗读拼图），要口播词就传 asr: true（会先请老板审批）；老板给的是抖音链接时先用 analyze.fetchRef 取到本机（会先请老板审批，用老板自己的抖音登录态，只做本机分析），再把返回的 path 交给 analyze.video；其他网站的链接请老板先保存到本机；没有参考片就只用搜索结果，并写明「未拆片」；',
      '3. 要细看某一段：analyze.tiles 按时间段（start / end / every，单位秒）或按口播短语（around，多处出现时用 occurrence）出拼图，每格下方印着格号、源时间和此刻说的字；核对某一时刻用 analyze.frames，看动作连续用 analyze.cut。引用证据写拼图页 id + 格号（如 p-overview-01#3）、帧文件名或词 id（w12）；',
      '4. 老板要拆片报告、或要照着参考片复刻时：analyze.video 完成后用 clone.read（传它返回的 taskId）多轮读片，产出拆片报告（格式、钩子、各系统、分段时间线、画面大字、可迁移 / 不可迁移、待确认问题）和 analysis.json / timeline.json，报告会挂成本步产出；depth 默认 full，老板只要快速看个大概时传 quick；读片用「拆片 · 读图」模型，报告里的结论以它为准，不要自己改写成没有证据的说法；',
      '5. 按结构卡输出：钩子（开场 3 秒做了什么）、节奏（镜头数、平均镜头时长、第一次切镜）、段落（每段注明原片时间）、引导（结尾怎么促单），每条后面注明出处链接或原片时间 / 证据 id。不编造播放量、点赞数。',
      '6. 老板要照着参考片复刻时：clone.read 完成后用 clone.template（同一个 taskId）出复刻模板 template.json——槽位（每段改写字数）、语义标记（文案改写时用 {标记名} 放到同一个意思的词上，如 {reveal} 放在揭晓的答案上）、挂在标记上的大字 / 贴纸 / 榜单 / 音效；把模板摘要里的槽位和必放标记交给文案。已有 template.json（老板可能手改过）会沿用，只有老板要求重做时才传 force: true；还没读片只想按某种格式起稿时只传 format。',
      '7. 只要是复刻（老板要照着参考片做一条），clone.read 一律用完整读片（depth: "full"，这是默认值，不要传 quick）；quick 只用于老板明确只要「快速看个大概 / 概览」。clone.template 遇到快速粗读或读不出任何事件会报错：按提示用同一个 taskId、depth: "full"、force: true 重新 clone.read，再跑 clone.template；不要自己手写模板绕过。',
    ].join('\n'),
  },
  {
    id: 'writer', name: '文案', role: '口播 · 标题', color: '#4fb894', prop: 'glasses', icon: 'pencil', desk: 2, pro: false,
    tools: ['editor.copywrite', 'clone.script'], required: ['editor.copywrite'],
    duty: '你负责口播文案和标题：句子短、开头有钩子，按要求给出几版。复刻时用 clone.script 按模板逐槽改写，保留钩子与语义标记，只写老板提供的产品事实。',
  },
  {
    id: 'painter', name: '画师', role: '封面 · 海报', expertId: 'ya', color: '#e3bd52', prop: 'beret', icon: 'brush', desk: 3, pro: false,
    tools: ['image.generate', 'image.models', 'video.generate', 'video.models', 'clone.assets'], required: ['image.generate'],
    duty: '你负责封面、海报和生视频。复刻素材用 clone.assets：先定主图，再派生 A-roll / B-roll；不要手写生成链或重复生成同哈希素材。',
  },
  {
    id: 'editor', name: '剪辑师', role: '配音 · 字幕 · 出片', expertId: 'jian', color: '#9a80e8', prop: 'clapper', icon: 'clapper', desk: 4, pro: false,
    tools: ['editor.voices', 'editor.tts', 'editor.asr', 'editor.styles', 'editor.scanFolder', 'editor.probe', 'editor.thumbs', 'editor.cover', 'editor.readSrt', 'editor.saveSrt', 'editor.batchMix', 'douyin.draftUpload', 'render.layer', 'clone.voice', 'clone.build'],
    required: ['editor.batchMix'],
    duty: '你负责配音、字幕、混剪出片，以及把成片上传到抖音草稿箱。复刻爆款出片时，先用 clone.voice 按槽配音并生成目标时间线，再用 clone.build 拼接主轨、渲动画层并 overlay；不要绕过它另拼一条不一致的时间线。没有主视觉素材（老板只要动效、不要画面）时，给 clone.build 传 background（如 #ffffff）用纯色底出片。clone.voice / clone.build 的 template 传 clone.template 返回的 path（或只传 taskId），script 传 clone.script 返回的 path，不要内联手写模板或文案；只有老板自己给了口播原文时才传 userScript: true。',
  },
  {
    id: 'leads', name: '获客专员', role: '评论获客', expertId: 'tuo', color: '#4f9fd8', prop: 'magnifier', icon: 'phone', desk: 5, pro: true,
    tools: ['leads.keywords', 'leads.keywordScan', 'leads.list', 'leads.draftReply', 'leads.sendReply'], required: ['leads.keywordScan'],
    duty: '你负责关键词获客：找高意向评论、起草回复、引导私信。',
  },
  {
    id: 'service', name: '客服', role: '私信 · 售后', expertId: 'nuan', color: '#d083b0', prop: 'headset', icon: 'chat', desk: 6, pro: true,
    tools: ['service.search', 'service.listKnowledge', 'service.reply'], required: ['service.reply'],
    duty: '你负责私信和售后回复，按知识库作答。',
  },
]

const RULES = '你在「AI 办公室」里工作，老板是用户。只做派给你的那一步；会扣费或对外发送的操作会先停下来等老板审批，被拒绝时换不花钱 / 不外发的做法或说明原因。完成后用几句话交代产出。'

/**
 * 人设拼法：固定开头 + 职责 + SOP + 专家偏好 + RULES。RULES 永远在最后，岗位卡改不了（TALENT-MARKET-PLAN S8）。
 * 岗位卡（market.ts）入职时也走这里。
 */
export function composePersona(p: { name: string; role: string; duty: string; sop?: string[] }, expert?: ExpertLike) {
  const sop = p.sop?.length ? `做法：${p.sop.map((s, i) => `${i + 1}. ${s}`).join('；')}` : ''
  return [`你是「${p.name}」（${p.role}）。`, p.duty, sop, expert?.prompt ? `偏好：${expert.prompt}` : '', RULES].filter(Boolean).join('\n')
}

const persona = (d: Def, expert?: ExpertLike) => composePersona(d, expert)

/** 生成员工注册表；experts 传专家团的专家列表时复用其偏好提示词 */
export function buildEmployees(experts: ExpertLike[] = []): Employee[] {
  const byId = new Map(experts.map((e) => [e.id, e]))
  return DEFS.map(({ duty, required: _required, ...d }, desk) => ({
    ...d,
    desk,
    tools: [...d.tools],
    sessionId: sessionIdOf(d.id),
    persona: persona({ duty, ...d }, d.expertId ? byId.get(d.expertId) : undefined),
  }))
}

export const EMPLOYEES: Employee[] = buildEmployees()

/** 内置员工的 id（岗位卡目录里的卡不能冒用） */
export const BUILTIN_EMPLOYEE_IDS: readonly string[] = DEFS.map((d) => d.id)
export const isBuiltinEmployeeId = (id: string) => BUILTIN_EMPLOYEE_IDS.includes(id)
/** 内置员工必须有的工具（缺一个就「待上岗」）；其余声明的工具缺了也能上岗 */
export const builtinRequiredTools = (id: string): string[] => [...(DEFS.find((d) => d.id === id)?.required ?? [])]
/** 内置员工的职责原文（岗位卡展示用；人设另见 composePersona） */
export const builtinDuty = (id: string) => DEFS.find((d) => d.id === id)?.duty ?? ''

/**
 * 设置 / 账号 / 授权类工具：不给自建员工、不进岗位卡（TALENT-MARKET-PLAN S6、§8），只能由老板在界面上操作。
 * handoff_to 是宿主工具，按会话统一放开，也不能写进卡里。
 */
export const RESTRICTED_TOOLS: readonly string[] = ['leads.authorize', 'leads.unbindAccount', 'leads.auto.consent', 'leads.auto.limits', 'service.saveConfig', 'handoff_to']
export const isRestrictedTool = (name: string) => RESTRICTED_TOOLS.includes(name)

/** 少儿模式只隐藏 pro 员工，不改计费和审批 */
export const visibleEmployees = (list: Employee[], kidMode: boolean) => (kidMode ? list.filter((e) => !e.pro) : list)

export const employeeBySession = (list: Employee[], sessionId: string | undefined) =>
  sessionId ? list.find((e) => e.sessionId === sessionId) : undefined

/** restrict({ allow }) 前过滤成已注册的工具（未知名字会让 dsh 的 restrict 抛错）；dsh 侧名字里的 . 换成 __ 由宿主处理 */
export const allowedTools = (e: Employee, registered: Iterable<string>) => {
  const set = new Set(registered)
  return e.tools.filter((t) => set.has(t))
}

export const CUSTOM_EMPLOYEE_PREFIX = 'cust-'
export const EMPLOYEE_LIMITS = { count: 20, name: 12, role: 24, duty: 2000 }
export const EMPLOYEE_COLORS = DEFS.map((d) => d.color)
export const EMPLOYEE_PROPS: EmployeeProp[] = ['bowtie', 'megaphone', 'glasses', 'beret', 'clapper', 'magnifier', 'headset']
export const isCustomEmployee = (e: Employee) => e.id.startsWith(CUSTOM_EMPLOYEE_PREFIX)

const CUSTOM_ID = /^cust-[a-z0-9]{4,16}$/
const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const builtinToolNames = () => [...new Set(DEFS.flatMap((d) => d.tools))]
export const newCustomEmployeeId = () => CUSTOM_EMPLOYEE_PREFIX + Math.random().toString(36).slice(2, 10)

/** 主进程保存前校验；工具白名单由宿主按当前已注册业务工具提供 */
export function sanitizeEmployee(input: unknown, others: Employee[], registeredTools: Iterable<string> = builtinToolNames()): Employee {
  const p = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const id = typeof p.id === 'string' && CUSTOM_ID.test(p.id) ? p.id : newCustomEmployeeId()
  const name = clean(p.name, EMPLOYEE_LIMITS.name)
  if (!name) throw new Error('请填写员工名字')
  if (/[@\s]/.test(name)) throw new Error('员工名字里不能有空格或 @')
  if (others.some((e) => e.id !== id && e.name === name)) throw new Error(`已经有一位叫「${name}」的员工了`)
  const role = clean(p.role, EMPLOYEE_LIMITS.role)
  if (!role) throw new Error('请填写员工头衔')
  const duty = clean(p.duty ?? p.persona, EMPLOYEE_LIMITS.duty)
  if (!duty) throw new Error('请填写员工职责')
  const allowed = new Set(registeredTools)
  const requested = new Set(Array.isArray(p.tools) ? p.tools.filter((t): t is string => typeof t === 'string') : [])
  const def: Def = {
    id, name, role, duty,
    color: typeof p.color === 'string' && EMPLOYEE_COLORS.includes(p.color) ? p.color : EMPLOYEE_COLORS[0],
    prop: typeof p.prop === 'string' && EMPLOYEE_PROPS.includes(p.prop as EmployeeProp) ? p.prop as EmployeeProp : 'bowtie',
    icon: 'list', desk: 0, pro: p.pro === true,
    tools: [...allowed].filter((t) => requested.has(t) && !isRestrictedTool(t)),
  }
  return { ...def, tools: [...def.tools], sessionId: sessionIdOf(id), persona: persona(def) }
}

/** 内置员工 + 设置里的自建员工；坏数据、id 冲突和超限条目跳过，不影响其他员工 */
export function mergeEmployees(custom: unknown, experts: ExpertLike[] = [], registeredTools?: Iterable<string>): Employee[] {
  const out = buildEmployees(experts)
  const tools = registeredTools ?? builtinToolNames()
  for (const c of (Array.isArray(custom) ? custom : []).slice(0, EMPLOYEE_LIMITS.count)) {
    if (!c || typeof c !== 'object' || typeof (c as Employee).id !== 'string' || !CUSTOM_ID.test((c as Employee).id) || out.some((e) => e.id === (c as Employee).id)) continue
    try { out.push(sanitizeEmployee(c, out, tools)) } catch { /* 跳过坏数据 */ }
  }
  return out.map((e, desk) => ({ ...e, desk }))
}
