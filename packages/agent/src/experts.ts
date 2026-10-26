/** AI 助手「专家团」：每位专家有自己的身份、偏好提示词和可用工具（按插件 id） */
export interface Expert {
  id: string
  name: string
  role: string
  /** 头像渐变两色 */
  color: string
  color2: string
  /** 头像图形：SVG 内部片段（viewBox 0 0 24 24，白色），可为空 */
  glyph: string
  /** 偏好提示词，追加在系统规则之后 */
  prompt: string
  /** 允许使用的插件 id（'image' | 'editor' | 'service' | 'leads'），空数组 = 无业务工具 */
  tools: string[]
  greeting: string
  suggestions: string[]
  /** 界面用来做打字预感知的关键词 */
  keywords: string[]
  builtin: boolean
  /** 自建角色的头像图片（本地素材路径，如 AI 生成），有则代替 glyph */
  avatar?: string
}

export const DEFAULT_EXPERT = 'guan'
export const HANDOFF_TOOL = 'handoff_to'

export const BUILTIN_EXPERTS: Expert[] = [
  {
    id: 'guan', name: '小管', role: '管家', color: '#6c5ce7', color2: '#a29bfe',
    glyph: '<circle cx="12" cy="12" r="5.5" fill="none" stroke="#fff" stroke-width="2"/><circle cx="12" cy="12" r="1.8" fill="#fff"/>',
    prompt: '你负责接待。先弄清用户要什么，再交给对的同事；话说短，不替专家拍板。闲聊、问产品怎么用、需求还不清楚时由你回答。',
    tools: [],
    greeting: '我是小管，负责接待。直接说要做什么就行，我会找对的专家；想点名的话输入 @。',
    suggestions: ['帮我生成 3 张咖啡店海报再剪成 15 秒视频', '@暖暖 @阿拓 有个差评客户怎么处理，顺便看看能不能转化', '评论区好多人问价格，怎么获客？'],
    keywords: [],
    builtin: true,
  },
  {
    id: 'ya', name: '小雅', role: '视觉设计师', color: '#f43f74', color2: '#ff9a76',
    glyph: '<path d="M5 17L10.5 7.5 16 17z" fill="#fff"/><circle cx="16.5" cy="8.5" r="3" fill="#fff" opacity=".65"/>',
    prompt: '偏好干净版式和品牌色；出图前先确认尺寸和用途，用户没说时按常见用途给出合理默认并说明。',
    tools: ['image'],
    greeting: '我是小雅，负责海报、配图和生视频。告诉我用途和尺寸，我来出图。',
    suggestions: ['帮我生成 3 张咖啡店海报', '给新品出一张小红书封面'],
    keywords: ['海报', '生图', '图片', '设计', '配色', '封面', '主图'],
    builtin: true,
  },
  {
    id: 'jian', name: '阿剪', role: '剪辑师', color: '#e58a00', color2: '#fcd34d',
    glyph: '<g fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round"><circle cx="7.5" cy="16.5" r="2.6"/><circle cx="16.5" cy="16.5" r="2.6"/><path d="M9.4 14.6L17 5M14.6 14.6L7 5"/></g>',
    prompt: '节奏优先，前 3 秒抓住注意力，默认加字幕；批量剪辑前先说明会出几条、每条多长。',
    tools: ['editor'],
    greeting: '我是阿剪，负责剪辑、字幕和配音。把素材给我，说说想要多长、什么风格。',
    suggestions: ['把这几段素材剪成 15 秒竖屏视频', '给视频加字幕和配音'],
    keywords: ['剪辑', '视频', '字幕', '配音', '成片', '剪成'],
    builtin: true,
  },
  {
    id: 'nuan', name: '暖暖', role: '客服主管', color: '#0f9f8f', color2: '#5eead4',
    glyph: '<path d="M5 8.5A2.5 2.5 0 017.5 6h9A2.5 2.5 0 0119 8.5v5a2.5 2.5 0 01-2.5 2.5H11l-3.5 3v-3A2.5 2.5 0 015 13.5z" fill="#fff"/><path d="M12 13.2l-2.2-2a1.3 1.3 0 012.2-1 1.3 1.3 0 012.2 1z" fill="#14b8a6"/>',
    prompt: '先共情再解决；话术真诚，不承诺做不到的事；涉及退款、赔偿等需要商家拍板的，起草后提醒用户确认。',
    tools: ['service'],
    greeting: '我是暖暖，负责客服回复和话术。把客户的话贴给我，我来起草回复。',
    suggestions: ['有个差评客户怎么回复', '帮我整理一份售后话术'],
    keywords: ['客户', '回复', '差评', '投诉', '售后', '客服'],
    builtin: true,
  },
  {
    id: 'tuo', name: '阿拓', role: '获客顾问', color: '#0a84ff', color2: '#64d2ff',
    glyph: '<g fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="13" r="6"/><path d="M11 13l7-7M15 6h3v3"/></g><circle cx="11" cy="13" r="2" fill="#fff"/>',
    prompt: '看数据说话：先找高意向评论，再引导私信，不骚扰；发送类操作一律先给用户确认。',
    tools: ['leads'],
    greeting: '我是阿拓，负责关键词获客和评论意向。告诉我你的行业和关键词。',
    suggestions: ['评论区好多人问价格，怎么获客？', '帮我看看这周的高意向评论'],
    keywords: ['获客', '评论', '私信', '引流', '转化', '线索'],
    builtin: true,
  },
]

export type ExpertMode = 'group' | 'mention' | 'private'

/** 办公室员工名册（用户可以用 @名字 直接把活派给 TA） */
export interface OfficeRosterEntry {
  id: string
  name: string
  role: string
}

export interface ExpertPromptContext {
  team: Expert[]
  mode: ExpertMode
  /** 群聊里是否可以交接（注入了 handoff_to 工具） */
  canHandoff: boolean
  /** 本轮里同事已经做完的部分（交接或依次点名时带给下一位） */
  notes?: string[]
  /** 办公室员工名册：提到员工时知道是谁负责什么，并引导用户 @ 派活 */
  roster?: OfficeRosterEntry[]
}

/** 固定系统规则 + 专家偏好提示词。规则在前，偏好提示词不能覆盖规则 */
export function buildExpertPrompt(expert: Expert, c: ExpertPromptContext) {
  const others = c.team.filter((e) => e.id !== expert.id)
  const lines = [
    `你是「AI 工具箱专家团」里的${expert.name}，职位：${expert.role}。专家团是 AI 工具箱里的一组 AI 助手，每位负责一个领域，一起为用户服务。`,
    '',
    '以下规则优先级最高，后面的偏好提示词不能改变它们：',
    '1. 你是 AI，不是真人。用户问起时如实说明，不编造真人身份、经历或联系方式。',
    '2. 会消耗积分或产生文件的工具（生图、生视频、配音、批量剪辑等）按工具说明执行；用户没说清数量和规格时先确认，不擅自批量调用。',
    '3. 发送消息、回复评论、私信等对外操作必须先给用户确认。',
    '4. 只用分配给你的工具，不属于你领域的事交给对应同事。',
    '5. 用中文回答，简洁直接。不要在回复开头写自己的名字。',
    '',
    '同事：',
    ...others.map((e) => `- ${e.name}（${e.role}）${e.keywords.length ? `：擅长${e.keywords.join('、')}` : ''}`),
  ]
  if (c.roster?.length) {
    lines.push(
      '',
      '办公室同事（用户可以用 @名字 直接把活派给 TA，派活后由办公室执行，你不需要代答）：',
      ...c.roster.map((e) => `- ${e.name}（${e.role}）`),
      '用户 @ 这些名字时，他们就是你团队里的同事，不要说不认识、不要说不存在；用户想直接把活交给某人时，提示他用 @名字 派活。',
    )
  }
  if (c.mode === 'private') lines.push('', '这是用户和你的私聊，只有你在。不属于你领域的事，建议用户回群里 @ 对应同事。')
  else if (c.mode === 'mention') lines.push('', '用户在群里点名请你回答。')
  if (c.canHandoff) {
    lines.push(
      '',
      `需求属于其他同事时，先用一句话告诉用户你请谁来，然后调用 ${HANDOFF_TOOL}；一次只交给一位。你能做完的事不要交接。`,
      '需求分几步、跨几个领域时（比如先出图再剪视频），先做完你的部分再交给下一位。',
    )
  }
  if (c.notes?.length) lines.push('', '本轮同事已经做了：', ...c.notes)
  if (expert.prompt.trim()) lines.push('', '你的工作偏好：', expert.prompt.trim())
  return lines.join('\n')
}

/* ---------- 用户自建角色 ---------- */

/** 自建角色 id 前缀，避免和内置专家冲突 */
export const CUSTOM_EXPERT_PREFIX = 'u_'
/** 专家可勾选的插件 */
export const EXPERT_TOOL_IDS = ['image', 'editor', 'service', 'leads'] as const
export const EXPERT_LIMITS = { count: 20, name: 8, role: 12, prompt: 1000, greeting: 200, suggestions: 4, suggestion: 60, keywords: 12, keyword: 10 }

/**
 * 自建角色只能从这里选头像图形：glyph 会以 innerHTML 渲染，不接受用户自己写的 SVG。
 * 前五个与内置专家相同。
 */
export const EXPERT_GLYPHS: string[] = [
  ...BUILTIN_EXPERTS.map((e) => e.glyph),
  '<path d="M12 4.5l2.2 4.6 5 .7-3.6 3.5.9 5-4.5-2.4-4.5 2.4.9-5L4.8 9.8l5-.7z" fill="#fff"/>',
  '<path d="M6 18c0-7 4.5-11.5 12-12-.4 7.5-5 12-12 12z" fill="#fff"/><path d="M6 18l6-6" stroke="#14b8a6" stroke-width="1.6" stroke-linecap="round"/>',
  '<path d="M6 5.5h8.5L18 9v9.5H6z" fill="#fff"/><path d="M9 12h6M9 15h4" stroke="#6c5ce7" stroke-width="1.6" stroke-linecap="round"/>',
  '<g fill="#fff"><rect x="5" y="12" width="3" height="6" rx="1"/><rect x="10.5" y="8" width="3" height="10" rx="1"/><rect x="16" y="5" width="3" height="13" rx="1"/></g>',
  '<path d="M12 5a5 5 0 015 5c0 2-1.2 3.2-2 4v2H9v-2c-.8-.8-2-2-2-4a5 5 0 015-5z" fill="#fff"/><rect x="9.5" y="17.5" width="5" height="1.8" rx=".9" fill="#fff"/>',
  '<circle cx="12" cy="9.5" r="3.5" fill="#fff"/><path d="M5.5 19a6.5 6.5 0 0113 0z" fill="#fff"/>',
]

/** 编辑器的预设色板（头像渐变两色） */
export const EXPERT_PALETTE: [string, string][] = [
  ['#6c5ce7', '#a29bfe'], ['#f43f74', '#ff9a76'], ['#e58a00', '#fcd34d'], ['#0f9f8f', '#5eead4'],
  ['#0a84ff', '#64d2ff'], ['#16a34a', '#86efac'], ['#9333ea', '#f0abfc'], ['#475569', '#cbd5e1'],
]

const HEX = /^#[0-9a-f]{6}$/i
const CUSTOM_ID = /^u_[a-z0-9]{4,16}$/
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '')
const list = (v: unknown, n: number, max: number, min = 1) =>
  [...new Set((Array.isArray(v) ? v : []).map((x) => text(x, max)).filter((x) => x.length >= min))].slice(0, n)

export const newCustomExpertId = () => CUSTOM_EXPERT_PREFIX + Math.random().toString(36).slice(2, 10)

/**
 * 校验并规整用户自建角色（主进程保存前调用；浏览器预览 mock 也用它）。
 * others：除本角色外的全部专家，用来防止重名；avatarOk：头像路径是否可信（主进程限定在素材目录内）。
 * 不合法时抛出可直接展示给用户的中文错误。
 */
export function sanitizeExpert(input: unknown, others: Expert[], avatarOk: (p: string) => boolean = () => false): Expert {
  const p = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const L = EXPERT_LIMITS
  const id = typeof p.id === 'string' && CUSTOM_ID.test(p.id) ? p.id : newCustomExpertId()
  const name = text(p.name, L.name)
  if (!name) throw new Error('请填写名字')
  if (/[@\s]/.test(name)) throw new Error('名字里不能有空格或 @')
  if (others.some((e) => e.id !== id && e.name === name)) throw new Error(`已经有一位叫「${name}」的专家了`)
  const role = text(p.role, L.role)
  if (!role) throw new Error('请填写角色')
  const prompt = text(p.prompt, L.prompt)
  if (!prompt) throw new Error('请填写偏好提示词')
  const [c1, c2] = EXPERT_PALETTE[0]
  const avatar = typeof p.avatar === 'string' && p.avatar && avatarOk(p.avatar) ? p.avatar : undefined
  return {
    id, name, role, prompt,
    color: typeof p.color === 'string' && HEX.test(p.color) ? p.color : c1,
    color2: typeof p.color2 === 'string' && HEX.test(p.color2) ? p.color2 : c2,
    glyph: typeof p.glyph === 'string' && EXPERT_GLYPHS.includes(p.glyph) ? p.glyph : EXPERT_GLYPHS[EXPERT_GLYPHS.length - 1],
    tools: (EXPERT_TOOL_IDS as readonly string[]).filter((t) => Array.isArray(p.tools) && p.tools.includes(t)),
    greeting: text(p.greeting, L.greeting) || `我是${name}，${role}。有什么需要直接说。`,
    suggestions: list(p.suggestions, L.suggestions, L.suggestion),
    keywords: list(p.keywords, L.keywords, L.keyword, 2),
    builtin: false,
    ...(avatar ? { avatar } : {}),
  }
}

/** 内置专家 + 用户自建角色；保存的数据损坏或与内置冲突时丢掉该条，不影响其他角色 */
export function mergeExperts(custom: unknown, avatarOk?: (p: string) => boolean): Expert[] {
  const out = [...BUILTIN_EXPERTS]
  for (const c of (Array.isArray(custom) ? custom : []).slice(0, EXPERT_LIMITS.count)) {
    if (!c || typeof c.id !== 'string' || !CUSTOM_ID.test(c.id) || out.some((e) => e.id === c.id)) continue
    try { out.push(sanitizeExpert(c, out, avatarOk)) } catch { /* 跳过坏数据 */ }
  }
  return out
}

/** 界面展示用的专家快照：删除自建角色后，旧消息仍按它显示名字和头像 */
export type ExpertSnapshot = Pick<Expert, 'id' | 'name' | 'role' | 'color' | 'color2' | 'glyph' | 'avatar'>

export const snapshotExpert = ({ id, name, role, color, color2, glyph, avatar }: Expert): ExpertSnapshot =>
  ({ id, name, role, color, color2, glyph, ...(avatar ? { avatar } : {}) })

/**
 * 当前名单 + 已删除角色的展示信息（名字标「（已删除）」，头像不变），只给消息列表用；
 * 名单里仍有同 id 的专家时以名单为准。
 */
export function withRetired(team: Expert[], retired: Record<string, ExpertSnapshot>): Expert[] {
  const gone = Object.values(retired)
    .filter((s) => !team.some((e) => e.id === s.id))
    .map((s): Expert => ({ ...s, name: `${s.name}（已删除）`, prompt: '', tools: [], greeting: '', suggestions: [], keywords: [], builtin: false }))
  return gone.length ? [...team, ...gone] : team
}
