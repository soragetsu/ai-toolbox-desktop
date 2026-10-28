/**
 * 员工注册表：员工 id → { sessionId, tools[], persona, prop }。
 * id、配色、配饰按 OFFICE-DEMO-BRIEF §5.3；能对上专家团（packages/agent experts.ts）的员工复用专家的偏好提示词，
 * 由宿主把 BUILTIN_EXPERTS / mergeExperts() 的结果传进 buildEmployees()（本包不依赖 @toolbox/agent）。
 */
import type { Employee, EmployeeCapability, EmployeeProp } from './types'

export const MANAGER_ID = 'butler'
export const SESSION_PREFIX = 'office-'
export const sessionIdOf = (employeeId: string) => SESSION_PREFIX + employeeId
const TASK_ID = /^[a-zA-Z0-9_-]{1,80}$/

export function taskSessionIdOf(employeeId: string, taskId: string) {
  if (!TASK_ID.test(taskId)) throw new Error('任务 id 只能包含字母、数字、下划线和连字符，且不能超过 80 个字符')
  return `${sessionIdOf(employeeId)}@${taskId}`
}

export function baseSessionIdOf(sessionId: string) {
  const prefix = 'office-'
  const at = sessionId.indexOf('@', prefix.length)
  if (!sessionId.startsWith(prefix) || at <= prefix.length) return sessionId
  return /^[a-zA-Z0-9_-]{1,80}$/.test(sessionId.slice(at + 1)) ? sessionId.slice(0, at) : sessionId
}

/** 只有剪辑师能只读 hypit skill 目录（docs/DSH.md「复刻任务的组件编排由 hypit skill 指导」） */
export const HYPIT_SKILL_READER = 'editor'
/** 会话 → 可额外只读的 hypit skill 目录：剪辑师（基础会话或其任务会话）给 dirs，其他员工 / 非办公室会话一律空 */
export const hypitSkillReadRootsFor = (sessionId: string, dirs: readonly string[]): string[] =>
  typeof sessionId === 'string' && baseSessionIdOf(sessionId) === sessionIdOf(HYPIT_SKILL_READER) ? [...dirs] : []

/** 专家团专家的最小形状（Expert 的子集） */
export interface ExpertLike {
  id: string
  name?: string
  prompt: string
}

type Def = Omit<Employee, 'sessionId' | 'persona'> & { duty: string }

/** 全部 dsh 内置能力（成员编辑器的勾选项按这个顺序） */
export const EMPLOYEE_CAPABILITIES: EmployeeCapability[] = ['writeFiles', 'shell']
/** 创作类内置员工（导演 / 文案 / 画师 / 剪辑师）默认都有；经理、获客、客服永远没有 */
const CREATIVE_CAPABILITIES: EmployeeCapability[] = ['writeFiles', 'shell']

/** 只保留认识的能力，去重并按 EMPLOYEE_CAPABILITIES 排序；接受数组或 { writeFiles: true } 形式 */
export function sanitizeCapabilities(v: unknown): EmployeeCapability[] {
  const picked = Array.isArray(v)
    ? new Set(v.filter((x): x is string => typeof x === 'string'))
    : v && typeof v === 'object'
      ? new Set(Object.entries(v as Record<string, unknown>).filter(([, on]) => on === true).map(([k]) => k))
      : new Set<string>()
  return EMPLOYEE_CAPABILITIES.filter((c) => picked.has(c))
}

export const hasCapability = (e: Pick<Employee, 'capabilities'>, c: EmployeeCapability) => !!e.capabilities?.includes(c)

/**
 * 剪辑师的画面编排规则（TASK-EDITOR-OWNERSHIP）：画面怎么画由剪辑师按 P0 用户指令 > P1 读片证据 > P2 默认 自己决定，
 * 生成器 / 提示词都不写死任何一种形态（白底、原片都只是某次指令的结果）。单测对这几句做快照。
 */
export const EDITOR_PRIORITY_RULES = [
  'P0 用户指令：老板在任务里明确说的做法（如「先用白底代替」「只做文字」「要真人实拍」「换配色」）优先；指令变了就跟着变，同一任务后续步骤也按最新指令做，不得沿用旧默认。',
  'P1 读片证据：没有相关指令时，按读片事件（template.json 的 events + at）复刻每段的视觉元素——原片这段有图卡 / 色卡 / 圆框 / 人像 / 实拍，就在当前底（指令指定的底，或你按证据选的底）上画出或安排对应元素。',
  'P2 默认：没有指令、读片也没有明确元素时，才用最简方案（大字 + 字幕）。',
] as const
export const EDITOR_BANS = [
  '禁止只出一层文字：除非 P0 指令就是只要文字，否则读片里有 graphic / broll / person 事件时，必须为每条画出或安排对应元素（色卡、圆框、卡片、箭头、图片、实拍片段等），并写明每个元素对应哪条事件；确实画不了的，逐条写缺失原因。',
  '禁止把任何形态写死：「必须白底」「必须用原片」都不是规则，只是某次指令的结果；指令变了就跟着变。',
] as const

const EDITOR_DUTY = [
  '你负责配音、字幕、出片，以及把成片上传到抖音草稿箱。复刻爆款时，画面怎么画由你按读片证据自己决定，工具只提供原料与校验。',
  '优先级（从高到低）：',
  ...EDITOR_PRIORITY_RULES.map((r, i) => `${i + 1}. ${r}`),
  '禁令：',
  ...EDITOR_BANS.map((r) => `- ${r}`),
  '做法：',
  '1. 先读当前生效的指令：任务目标 / 本步要求 / 老板最新的话里怎么说（白底 / 只用文字 / 要实拍 / 换配色 / 用原声…），写成一句话，标上 P0 / P1 / P2；',
  '2. 读懂读片事件：每段有哪些视觉元素（caption / headline / sticker / graphic / broll / person / circle-layout…）、什么时候进出；要看原片节奏与构图用 analyze.frames（单帧）/ analyze.cut（片段），只用来看，指令没要求用原片时不导入成片；',
  '3. 按 P0→P1→P2 决定每段画面：指令要纯色底（如白底）→ 元素在该底上重绘（大字、字幕、色卡、圆框、卡片、箭头、贴纸）；指令要实拍 / 原片 → 才用 analyze.cut 截原片片段当素材；没有指令 → 按读片结构复刻，最简方案兜底；需要图片素材时可用 image.generate（会先请老板审批）；',
  '4. 声音按指令：默认 clone.voice / editor.tts 配音；指令要求原声时用原片音轨；',
  '5. 组装：推荐 clone.buildViaHypit（hypit 路线，组件用 text-fine 写大字 / 字幕、visual-track 放形状 / 色卡 / 图片 clip）——先读 hypit skill（~/.agents/skills/hypit 的 SKILL.md、references/production/ 相关页，并用 hypit vocabulary 查已装组件的属性），照工作区 hypit/film.scaffold.svml 的骨架（时间窗 / 区域 / 样式已给好）补组件实例，存为 hypit/film.svml，hypit check 通过后再调 clone.buildViaHypit；不要用 typo:Stroke（会吞掉字形填充），要描边写在 look.svs 的 stroke-width / stroke-color。没装 hypit 时用 clone.build：先 clone.voice 按槽配音生成目标时间线，再 clone.build 拼主轨、渲动画层并 overlay，不要另拼一条不一致的时间线；指令要纯色底时给 clone.build 传 background（颜色按指令）；动效先查 render.templates 的现成组件，没有合适的再按自定义层契约在任务工作区写 HTML/JS，先 render.preview 预览改好，再用 render.layer 的 custom 或 clone.build 的 layer.params[事件id].dir 出片。非复刻的混剪用 editor.batchMix。',
  '   clone.voice / clone.build / clone.buildViaHypit 的 template 传 clone.template 返回的 path（或只传 taskId），script 传 clone.script 返回的 path，不要内联手写模板或文案；只有老板自己给了口播原文时才传 userScript: true。',
  '6. 不要用命令行拼 ffmpeg（Windows 下引号、中文路径、冒号转义都会出错），一律走上面的封装工具或 .svml。',
  '7. 出片后必须调 clone.selfCheck：传成片、taskId（或 template / timeline）、字幕条数（或 hypit/film.svml 路径）、directive（{level, text, why}；P0 明确只要文字时加 textOnly: true）、elements（每个元素对应哪条读片事件）、missing（没画的视觉事件与原因）。不达标就按原因修或如实说明，不要静默。',
  '8. 本步汇报第一行写「生效指令（P0/P1/P2）：……；为什么这样取：……」，再贴 clone.selfCheck 返回的 note（自检三项 + 元素清单 + 缺失说明）。',
].join('\n')

/**
 * tools 用插件里的真实工具名；douyin.draftUpload 是规划中的工具，
 * 宿主 restrict 前会过滤成已注册的工具，没注册就自然不可用。
 */
const DEFS: Def[] = [
  {
    id: 'butler', name: '管家', role: '经理 · 拆解派活', expertId: 'guan', color: '#6f7fd8', prop: 'bowtie', icon: 'list', desk: 0, pro: false,
    tools: [],
    duty: '你是办公室经理。老板下达任务后，你把它拆成步骤、派给合适的同事，最后汇总简报。你自己不调用业务工具。',
  },
  {
    id: 'director', name: '爆款导演', role: '拆片 · 结构卡', color: '#e0708f', prop: 'megaphone', icon: 'film', desk: 1, pro: false, capabilities: [...CREATIVE_CAPABILITIES],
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
    id: 'writer', name: '文案', role: '口播 · 标题', color: '#4fb894', prop: 'glasses', icon: 'pencil', desk: 2, pro: false, capabilities: [...CREATIVE_CAPABILITIES],
    tools: ['editor.copywrite', 'clone.script'],
    duty: '你负责口播文案和标题：句子短、开头有钩子，按要求给出几版。复刻时用 clone.script 按模板逐槽改写，保留钩子与语义标记，只写老板提供的产品事实。',
  },
  {
    id: 'painter', name: '画师', role: '封面 · 海报', expertId: 'ya', color: '#e3bd52', prop: 'beret', icon: 'brush', desk: 3, pro: false, capabilities: [...CREATIVE_CAPABILITIES],
    tools: ['image.generate', 'image.models', 'image.templates', 'image.applyTemplate', 'video.generate', 'video.models', 'clone.assets', 'render.templates', 'render.preview'],
    duty: '你负责封面、海报和生视频。复刻素材用 clone.assets：先定主图，再派生 A-roll / B-roll；不要手写生成链或重复生成同哈希素材。',
  },
  {
    id: 'editor', name: '剪辑师', role: '配音 · 字幕 · 出片', expertId: 'jian', color: '#9a80e8', prop: 'clapper', icon: 'clapper', desk: 4, pro: false, capabilities: [...CREATIVE_CAPABILITIES],
    tools: ['editor.voices', 'editor.tts', 'editor.asr', 'editor.styles', 'editor.scanFolder', 'editor.probe', 'editor.thumbs', 'editor.cover', 'editor.readSrt', 'editor.saveSrt', 'editor.batchMix', 'douyin.draftUpload', 'render.layer', 'clone.voice', 'clone.build', 'clone.buildViaHypit', 'clone.selfCheck', 'analyze.frames', 'analyze.cut', 'image.generate', 'render.templates', 'render.preview'],
    duty: EDITOR_DUTY,
  },
  {
    id: 'leads', name: '获客专员', role: '评论获客', expertId: 'tuo', color: '#4f9fd8', prop: 'magnifier', icon: 'phone', desk: 5, pro: true,
    tools: ['leads.keywords', 'leads.keywordScan', 'leads.list', 'leads.draftReply', 'leads.sendReply'],
    duty: '你负责关键词获客：找高意向评论、起草回复、引导私信。',
  },
  {
    id: 'service', name: '客服', role: '私信 · 售后', expertId: 'nuan', color: '#d083b0', prop: 'headset', icon: 'chat', desk: 6, pro: true,
    tools: ['service.search', 'service.listKnowledge', 'service.reply'],
    duty: '你负责私信和售后回复，按知识库作答。',
  },
]

const RULES = '你在「AI 办公室」里工作，老板是用户。只做派给你的那一步；会扣费或对外发送的操作会先停下来等老板审批，被拒绝时换不花钱 / 不外发的做法或说明原因。完成后用几句话交代产出。'

function persona(d: Def, expert?: ExpertLike) {
  return [`你是「${d.name}」（${d.role}）。`, d.duty, expert?.prompt ? `偏好：${expert.prompt}` : '', RULES].filter(Boolean).join('\n')
}

/** 生成员工注册表；experts 传专家团的专家列表时复用其偏好提示词 */
export function buildEmployees(experts: ExpertLike[] = []): Employee[] {
  const byId = new Map(experts.map((e) => [e.id, e]))
  return DEFS.map(({ duty, ...d }, desk) => ({
    ...d,
    desk,
    tools: [...d.tools],
    ...(d.capabilities ? { capabilities: [...d.capabilities] } : {}),
    sessionId: sessionIdOf(d.id),
    persona: persona({ duty, ...d }, d.expertId ? byId.get(d.expertId) : undefined),
  }))
}

export const EMPLOYEES: Employee[] = buildEmployees()

/** 少儿模式只隐藏 pro 员工，不改计费和审批 */
export const visibleEmployees = (list: Employee[], kidMode: boolean) => (kidMode ? list.filter((e) => !e.pro) : list)

export const employeeBySession = (list: Employee[], sessionId: string | undefined) =>
  sessionId ? list.find((e) => e.sessionId === baseSessionIdOf(sessionId)) : undefined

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
    tools: [...allowed].filter((t) => requested.has(t)),
  }
  // 自建员工的内置能力只有老板在成员编辑器里勾了才有
  const capabilities = sanitizeCapabilities(p.capabilities)
  if (capabilities.length) def.capabilities = capabilities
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
