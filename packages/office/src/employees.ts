/**
 * 员工注册表：员工 id → { sessionId, tools[], persona, decor }。
 * id、配色、配饰按 OFFICE-DEMO-BRIEF §5.3；能对上专家团（packages/agent experts.ts）的员工复用专家的偏好提示词，
 * 由宿主把 BUILTIN_EXPERTS / mergeExperts() 的结果传进 buildEmployees()（本包不依赖 @toolbox/agent）。
 */
import type { Employee } from './types'

export const MANAGER_ID = 'butler'
export const SESSION_PREFIX = 'office-'
export const sessionIdOf = (employeeId: string) => SESSION_PREFIX + employeeId

/** 专家团专家的最小形状（Expert 的子集） */
export interface ExpertLike {
  id: string
  name?: string
  prompt: string
}

type Def = Omit<Employee, 'sessionId' | 'persona'> & { duty: string }

/**
 * tools 用插件里的真实工具名；web.search / web.fetch / analyze.video / douyin.draftUpload 是规划中的工具，
 * 宿主 restrict 前会过滤成已注册的工具，没注册就自然不可用。
 */
const DEFS: Def[] = [
  {
    id: 'butler', name: '管家', role: '经理 · 拆解派活', expertId: 'guan', color: '#6f7fd8', decor: { hat: 'tophat', neck: 'bowtie' }, icon: 'list', desk: 0, pro: false,
    tools: [],
    duty: '你是办公室经理。老板下达任务后，你把它拆成步骤、派给合适的同事，最后汇总简报。你自己不调用业务工具。',
  },
  {
    id: 'director', name: '爆款导演', role: '拆片 · 结构卡', color: '#e0708f', decor: { hat: 'beret', prop: 'megaphone' }, icon: 'film', desk: 1, pro: false,
    tools: ['web.search', 'web.fetch', 'analyze.video'],
    duty: '你负责找参考爆款、拆片，产出结构卡（钩子、节奏、段落、引导）。引用的数据要写出处。',
  },
  {
    id: 'writer', name: '文案', role: '口播 · 标题', color: '#4fb894', decor: { face: 'glasses', prop: 'pencil' }, icon: 'pencil', desk: 2, pro: false,
    tools: ['editor.copywrite'],
    duty: '你负责口播文案和标题：句子短、开头有钩子，按要求给出几版。',
  },
  {
    id: 'painter', name: '画师', role: '封面 · 海报', expertId: 'ya', color: '#e3bd52', decor: { neck: 'scarf', prop: 'brush' }, icon: 'brush', desk: 3, pro: false,
    tools: ['image.generate', 'image.models', 'video.generate', 'video.models'],
    duty: '你负责封面、海报和生视频。',
  },
  {
    id: 'editor', name: '剪辑师', role: '配音 · 字幕 · 出片', expertId: 'jian', color: '#9a80e8', decor: { hat: 'headphones', prop: 'clapper' }, icon: 'clapper', desk: 4, pro: false,
    tools: ['editor.voices', 'editor.tts', 'editor.asr', 'editor.styles', 'editor.scanFolder', 'editor.probe', 'editor.thumbs', 'editor.cover', 'editor.readSrt', 'editor.saveSrt', 'editor.batchMix', 'douyin.draftUpload'],
    duty: '你负责配音、字幕、混剪出片，以及把成片上传到抖音草稿箱。',
  },
  {
    id: 'leads', name: '获客专员', role: '评论获客', expertId: 'tuo', color: '#4f9fd8', decor: { hat: 'cap', prop: 'phone' }, icon: 'phone', desk: 5, pro: true,
    tools: ['leads.keywords', 'leads.keywordScan', 'leads.list', 'leads.draftReply', 'leads.sendReply'],
    duty: '你负责关键词获客：找高意向评论、起草回复、引导私信。',
  },
  {
    id: 'service', name: '客服', role: '私信 · 售后', expertId: 'nuan', color: '#d083b0', decor: { hat: 'headset' }, icon: 'chat', desk: 6, pro: true,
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
  return DEFS.map(({ duty, ...d }) => ({
    ...d,
    tools: [...d.tools],
    decor: { ...d.decor },
    sessionId: sessionIdOf(d.id),
    persona: persona({ duty, ...d }, d.expertId ? byId.get(d.expertId) : undefined),
  }))
}

export const EMPLOYEES: Employee[] = buildEmployees()

/** 少儿模式只隐藏 pro 员工，不改计费和审批 */
export const visibleEmployees = (list: Employee[], kidMode: boolean) => (kidMode ? list.filter((e) => !e.pro) : list)

export const employeeBySession = (list: Employee[], sessionId: string | undefined) =>
  sessionId ? list.find((e) => e.sessionId === sessionId) : undefined

/** restrict({ allow }) 前过滤成已注册的工具（未知名字会让 dsh 的 restrict 抛错）；dsh 侧名字里的 . 换成 __ 由宿主处理 */
export const allowedTools = (e: Employee, registered: Iterable<string>) => {
  const set = new Set(registered)
  return e.tools.filter((t) => set.has(t))
}
