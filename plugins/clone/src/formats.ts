/**
 * 爆款格式库与读片词表（C1-C2-BRIEF §4.3，我们自己写的，不参考任何第三方 playbook）。
 * 每类：一句定义 + 典型槽位 + 读片时重点看什么。L1 读片让模型从这里选格式；L2 模板（C3）再细化槽位。
 */
export interface FormatDef {
  id: string
  name: string
  /** 一句话定义 */
  def: string
  /** 典型槽位（按出现顺序） */
  slots: string[]
  /** 读片时重点看什么 */
  watch: string[]
}

export const FORMATS: FormatDef[] = [
  {
    id: 'talking-head', name: '口播',
    def: '一个人正对镜头讲观点或经验，画面变化主要靠字幕、大字和少量插图撑节奏。',
    slots: ['反常识 / 痛点开场', '亮观点', '理由或案例 ×2–3', '金句收束', '号召（关注 / 评论）'],
    watch: ['第一句是否否定或反问', '关键词何时变色放大', '跳剪频率与停顿', '有没有插入 B-roll 或图表打断单调', '结尾号召的说法'],
  },
  {
    id: 'listicle', name: '榜单 / 盘点',
    def: '用「N 个 / 第几名」组织内容，逐条推进，常在最后放最重要或反转的一条。',
    slots: ['数字钩子（N 个…）', '第 1 条', '第 2 … N-1 条', '压轴一条 / 反转', '号召'],
    watch: ['编号怎么出现（大字 / 卡片 / 计数器）', '每条停留时长是否递减', '条与条之间的转场', '压轴条前有没有停顿或音效'],
  },
  {
    id: 'story', name: '剧情 / 反转',
    def: '用一段有人物、有冲突的小故事带出观点或产品，靠悬念和反转留人。',
    slots: ['冲突开场', '铺垫', '升级', '反转 / 揭晓', '点题或产品露出'],
    watch: ['开场冲突在几秒内交代清楚', '镜头景别如何随情绪变化', '反转点前的信息遮蔽', '音乐与音效在揭晓时的变化'],
  },
  {
    id: 'review', name: '测评 / 对比',
    def: '对一个或几个产品做实测或横向对比，用证据（画面、数据）给结论。',
    slots: ['问题或选购痛点', '测试对象介绍', '测试过程 ×N', '结论（推荐 / 不推荐）', '号召'],
    watch: ['对比画面怎么排（左右分屏 / 前后切换）', '数据或分数如何上屏', '结论出现的位置', '有没有免责声明'],
  },
  {
    id: 'street', name: '街访',
    def: '在街头或现场随机采访路人，靠真实反应和问答节奏推动。',
    slots: ['抛问题', '路人回答 ×N', '意外 / 金句回答', '主持人总结'],
    watch: ['问题字幕的样式', '每个回答的时长与剪辑点', '反应镜头（笑 / 惊讶）的使用', '人物身份标签'],
  },
  {
    id: 'montage', name: '混剪 / 卡点',
    def: '多段画面按音乐节拍快速剪接，几乎不靠口播，靠画面冲击和节奏。',
    slots: ['强画面开场', '节拍段 A', '高潮段', '收尾画面 / 文字'],
    watch: ['切点是否落在节拍上', '镜头时长分布', '转场方式', '画面文字出现的节奏'],
  },
  {
    id: 'commerce', name: '带货',
    def: '以成交为目的展示产品卖点、价格和购买方式，常配限时 / 赠品话术。',
    slots: ['痛点或场景钩子', '产品亮相', '卖点演示 ×N', '价格锚点 / 优惠', '下单号召'],
    watch: ['产品第一次出现的时间', '卖点用什么画面证明', '价格如何上屏（划线价 / 大字）', '号召话术与小黄车 / 链接提示'],
  },
]

export const FORMAT_IDS = FORMATS.map((f) => f.id)

/** 开场手法词表（hook.mechanism 从这里选，可补自由文本） */
export const HOOK_MECHANISMS = [
  '否定式断言', '反问', '具体数字', '痛点直击', '反常识', '结果先行', '悬念 / 留白', '身份筛选（某类人看过来）',
  '强对比画面', '冲突 / 争吵', '利益承诺', '热点 / 名人', '奇怪画面', '倒计时 / 紧迫感',
]

/** 持续系统的种类（analysis.systems[].kind） */
export const SYSTEM_KINDS = ['person', 'caption', 'headline', 'sticker', 'broll', 'graphic', 'sfx', 'music', 'other'] as const
export const SYSTEM_KIND_LABELS: Record<string, string> = {
  person: '人物', caption: '字幕', headline: '大字', sticker: '贴纸', broll: 'B-roll', graphic: '图形 / 图表', sfx: '音效', music: '音乐', other: '其他',
}

export const EVENT_KINDS = ['enter', 'change', 'hold', 'exit'] as const
export const EVENT_KIND_LABELS: Record<string, string> = { enter: '进入', change: '变化', hold: '停留', exit: '退出' }
export const FRAMINGS = ['close-up', 'medium-close', 'medium', 'wide', 'other'] as const
export const FRAMING_LABELS: Record<string, string> = { 'close-up': '特写', 'medium-close': '近景', medium: '中景', wide: '全景', other: '其他' }
export const TEXT_ROLES = ['caption', 'headline', 'sticker', 'ui'] as const
export const TEXT_ROLE_LABELS: Record<string, string> = { caption: '念白字幕', headline: '大字', sticker: '贴纸', ui: '界面' }

export const formatOf = (id: string) => FORMATS.find((f) => f.id === id)

/** 给模型看的格式列表 */
export const formatsForPrompt = () => FORMATS.map((f) => `- ${f.id}（${f.name}）：${f.def} 读片重点：${f.watch.join('、')}`).join('\n')
