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
    suggestions: ['帮我生成 3 张咖啡店海报再剪成 15 秒视频', '你们都能帮我做什么？'],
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
    keywords: ['海报', '图', '设计', '配色', '封面'],
    builtin: true,
  },
  {
    id: 'jian', name: '阿剪', role: '剪辑师', color: '#e58a00', color2: '#fcd34d',
    glyph: '<g fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round"><circle cx="7.5" cy="16.5" r="2.6"/><circle cx="16.5" cy="16.5" r="2.6"/><path d="M9.4 14.6L17 5M14.6 14.6L7 5"/></g>',
    prompt: '节奏优先，前 3 秒抓住注意力，默认加字幕；批量剪辑前先说明会出几条、每条多长。',
    tools: ['editor'],
    greeting: '我是阿剪，负责剪辑、字幕和配音。把素材给我，说说想要多长、什么风格。',
    suggestions: ['把这几段素材剪成 15 秒竖屏视频', '给视频加字幕和配音'],
    keywords: ['剪', '视频', '字幕', '配音', '成片'],
    builtin: true,
  },
  {
    id: 'nuan', name: '暖暖', role: '客服主管', color: '#0f9f8f', color2: '#5eead4',
    glyph: '<path d="M5 8.5A2.5 2.5 0 017.5 6h9A2.5 2.5 0 0119 8.5v5a2.5 2.5 0 01-2.5 2.5H11l-3.5 3v-3A2.5 2.5 0 015 13.5z" fill="#fff"/><path d="M12 13.2l-2.2-2a1.3 1.3 0 012.2-1 1.3 1.3 0 012.2 1z" fill="#14b8a6"/>',
    prompt: '先共情再解决；话术真诚，不承诺做不到的事；涉及退款、赔偿等需要商家拍板的，起草后提醒用户确认。',
    tools: ['service'],
    greeting: '我是暖暖，负责客服回复和话术。把客户的话贴给我，我来起草回复。',
    suggestions: ['有个差评客户怎么回复', '帮我整理一份售后话术'],
    keywords: ['客户', '回复', '差评', '投诉', '售后'],
    builtin: true,
  },
  {
    id: 'tuo', name: '阿拓', role: '获客顾问', color: '#0a84ff', color2: '#64d2ff',
    glyph: '<g fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="13" r="6"/><path d="M11 13l7-7M15 6h3v3"/></g><circle cx="11" cy="13" r="2" fill="#fff"/>',
    prompt: '看数据说话：先找高意向评论，再引导私信，不骚扰；发送类操作一律先给用户确认。',
    tools: ['leads'],
    greeting: '我是阿拓，负责关键词获客和评论意向。告诉我你的行业和关键词。',
    suggestions: ['评论区好多人问价格，怎么获客？', '帮我看看这周的高意向评论'],
    keywords: ['获客', '评论', '私信', '引流', '转化'],
    builtin: true,
  },
]

export type ExpertMode = 'group' | 'mention' | 'private'

export interface ExpertPromptContext {
  team: Expert[]
  mode: ExpertMode
  /** 群聊里是否可以交接（注入了 handoff_to 工具） */
  canHandoff: boolean
  /** 本轮里同事已经做完的部分（交接或依次点名时带给下一位） */
  notes?: string[]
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
