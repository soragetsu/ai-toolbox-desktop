/**
 * 爆款格式库与读片词表（C1-C2-BRIEF §4.3，我们自己写的，不参考任何第三方 playbook）。
 * 每类：一句定义 + 典型槽位 + 读片时重点看什么。L1 读片让模型从这里选格式；L2 模板（C3）用 defaults 的默认槽位 / 标记 / 事件。
 */
import type { TemplateAnchor } from './template'
export interface FormatDef {
  id: string
  name: string
  /** 一句话定义 */
  def: string
  /** 典型槽位（按出现顺序） */
  slots: string[]
  /** 读片时重点看什么 */
  watch: string[]
  /** L2 模板的默认槽位 / 标记 / 事件（C3；没有读片结果时 clone.template 直接用它起一份模板） */
  defaults: FormatDefaults
}

type A = Pick<TemplateAnchor, 'cue' | 'word' | 'edge'> & { offsetMs?: number }
export interface FormatDefaults {
  /** 槽位：id 就是新脚本里的槽位名；chars = 改写字数范围 */
  slots: { id: string; name: string; purpose: string; chars: [number, number] }[]
  /** 默认标记（文案改写时用 {name} 放到对应意思的词上） */
  marks: { name: string; cue: string; meaning: string; ratio: number; ratioEnd?: number; required?: boolean }[]
  /** 默认事件：锚在标记上 */
  events: { system: string; kind: string; component: string; at: A; until?: A; serves: string; text?: string }[]
}

const at = (cue: string, word: string | null, edge: 'start' | 'end' = 'start', offsetMs = 0): A => ({ cue, word, edge, offsetMs })

export const FORMATS: FormatDef[] = [
  {
    id: 'talking-head', name: '口播',
    def: '一个人正对镜头讲观点或经验，画面变化主要靠字幕、大字和少量插图撑节奏。',
    slots: ['反常识 / 痛点开场', '亮观点', '理由或案例 ×2–3', '金句收束', '号召（关注 / 评论）'],
    watch: ['第一句是否否定或反问', '关键词何时变色放大', '跳剪频率与停顿', '有没有插入 B-roll 或图表打断单调', '结尾号召的说法'],
    defaults: {
      slots: [
        { id: 'hook', name: '开场', purpose: '一句话让人停下：否定常识、点出痛点或反问', chars: [10, 18] },
        { id: 'point', name: '观点', purpose: '直接亮出你的结论，别铺垫', chars: [12, 24] },
        { id: 'reasons', name: '理由', purpose: '两三个理由或亲身案例，每个一句话说清', chars: [40, 90] },
        { id: 'punch', name: '金句', purpose: '把观点压成一句好记的话', chars: [8, 16] },
        { id: 'cta', name: '号召', purpose: '请观众关注 / 评论 / 收藏，给一个理由', chars: [6, 14] },
      ],
      marks: [
        { name: 'hook', cue: 'hook', meaning: '开场那句话（整句）', ratio: 0, ratioEnd: 1 },
        { name: 'keyword', cue: 'point', meaning: '观点里最关键的那个词', ratio: 0.3 },
        { name: 'punch', cue: 'punch', meaning: '金句（整句）', ratio: 0, ratioEnd: 1 },
        { name: 'cta', cue: 'cta', meaning: '号召的动作词（关注 / 评论…）', ratio: 0.2 },
      ],
      events: [
        { system: 'headline', kind: 'enter', component: 'headline', at: at('hook', 'hook'), until: at('hook', 'hook', 'end'), serves: '开场大字压住第一句' },
        { system: 'caption', kind: 'enter', component: 'caption', at: at('hook', null), until: at('cta', null, 'end'), serves: '逐字字幕贯穿全片' },
        { system: 'headline', kind: 'change', component: 'headline', at: at('point', 'keyword', 'start', -100), serves: '关键词放大变色' },
        { system: 'headline', kind: 'enter', component: 'headline', at: at('punch', 'punch'), until: at('punch', 'punch', 'end'), serves: '金句整句上大字' },
        { system: 'sticker', kind: 'enter', component: 'sticker', at: at('cta', 'cta'), until: at('cta', null, 'end'), serves: '关注 / 评论提示贴纸' },
      ],
    },
  },
  {
    id: 'listicle', name: '榜单 / 盘点',
    def: '用「N 个 / 第几名」组织内容，逐条推进，常在最后放最重要或反转的一条。',
    slots: ['数字钩子（N 个…）', '第 1 条', '第 2 … N-1 条', '压轴一条 / 反转', '号召'],
    watch: ['编号怎么出现（大字 / 卡片 / 计数器）', '每条停留时长是否递减', '条与条之间的转场', '压轴条前有没有停顿或音效'],
    defaults: {
      slots: [
        { id: 'hook', name: '数字钩子', purpose: '说清「几个 / 第几」和看完能得到什么', chars: [8, 16] },
        { id: 'item1', name: '第一条', purpose: '最容易懂的一条，带一个具体例子', chars: [20, 40] },
        { id: 'items', name: '中间几条', purpose: '其余条目，一条比一条短', chars: [40, 90] },
        { id: 'final', name: '压轴', purpose: '最重要或反转的一条，先吊一下再揭晓', chars: [20, 40] },
        { id: 'cta', name: '号召', purpose: '让观众评论自己排第几 / 关注看下一期', chars: [6, 14] },
      ],
      marks: [
        { name: 'count', cue: 'hook', meaning: '钩子里的数字（几个）', ratio: 0.1 },
        { name: 'item1', cue: 'item1', meaning: '第一条的名字', ratio: 0.1 },
        { name: 'items', cue: 'items', meaning: '中间第一条的名字', ratio: 0.05 },
        { name: 'reveal', cue: 'final', meaning: '压轴揭晓的那个名字 / 答案', ratio: 0.5 },
        { name: 'cta', cue: 'cta', meaning: '号召的动作词', ratio: 0.2 },
      ],
      events: [
        { system: 'headline', kind: 'enter', component: 'headline', at: at('hook', 'count'), until: at('hook', null, 'end'), serves: '数字大字' },
        // 榜单常驻：until 写到片尾，由「同轨下一个开始即截断」接力
        { system: 'board', kind: 'enter', component: 'ranking', at: at('item1', 'item1'), until: at('cta', null, 'end'), serves: '榜单出现第一条' },
        { system: 'board', kind: 'change', component: 'ranking', at: at('items', 'items'), until: at('cta', null, 'end'), serves: '榜单逐条累积' },
        { system: 'board', kind: 'change', component: 'ranking', at: at('final', 'reveal'), until: at('cta', null, 'end'), serves: '压轴揭晓上榜' },
        { system: 'sfx', kind: 'enter', component: 'sfx', at: at('final', 'reveal', 'start', -120), serves: '揭晓音效（略早于名字）' },
      ],
    },
  },
  {
    id: 'story', name: '剧情 / 反转',
    def: '用一段有人物、有冲突的小故事带出观点或产品，靠悬念和反转留人。',
    slots: ['冲突开场', '铺垫', '升级', '反转 / 揭晓', '点题或产品露出'],
    watch: ['开场冲突在几秒内交代清楚', '镜头景别如何随情绪变化', '反转点前的信息遮蔽', '音乐与音效在揭晓时的变化'],
    defaults: {
      slots: [
        { id: 'conflict', name: '冲突开场', purpose: '第一句就抛出矛盾：谁和谁、为什么闹', chars: [10, 20] },
        { id: 'setup', name: '铺垫', purpose: '交代背景，只留观众需要的信息', chars: [20, 50] },
        { id: 'rise', name: '升级', purpose: '矛盾加码，让人想知道结局', chars: [20, 50] },
        { id: 'twist', name: '反转', purpose: '揭晓出人意料的真相', chars: [10, 24] },
        { id: 'tie', name: '点题', purpose: '把故事落到观点或产品上', chars: [10, 24] },
      ],
      marks: [
        { name: 'conflict', cue: 'conflict', meaning: '冲突的那句话（整句）', ratio: 0, ratioEnd: 1 },
        { name: 'twist', cue: 'twist', meaning: '反转揭晓的那个词', ratio: 0.3 },
        { name: 'product', cue: 'tie', meaning: '产品 / 观点第一次被点名', ratio: 0.3 },
      ],
      events: [
        { system: 'headline', kind: 'enter', component: 'headline', at: at('conflict', 'conflict'), until: at('conflict', 'conflict', 'end'), serves: '冲突句上大字' },
        { system: 'sfx', kind: 'enter', component: 'sfx', at: at('twist', 'twist', 'start', -150), serves: '反转前的重音' },
        { system: 'headline', kind: 'enter', component: 'headline', at: at('twist', 'twist'), until: at('twist', null, 'end'), serves: '反转词放大' },
        { system: 'sticker', kind: 'enter', component: 'sticker', at: at('tie', 'product'), until: at('tie', null, 'end'), serves: '产品露出' },
      ],
    },
  },
  {
    id: 'review', name: '测评 / 对比',
    def: '对一个或几个产品做实测或横向对比，用证据（画面、数据）给结论。',
    slots: ['问题或选购痛点', '测试对象介绍', '测试过程 ×N', '结论（推荐 / 不推荐）', '号召'],
    watch: ['对比画面怎么排（左右分屏 / 前后切换）', '数据或分数如何上屏', '结论出现的位置', '有没有免责声明'],
    defaults: {
      slots: [
        { id: 'pain', name: '选购痛点', purpose: '说出观众纠结的问题', chars: [10, 20] },
        { id: 'subject', name: '测试对象', purpose: '这次测什么、怎么测', chars: [10, 24] },
        { id: 'tests', name: '测试过程', purpose: '逐项测，每项给看得见的结果', chars: [40, 100] },
        { id: 'verdict', name: '结论', purpose: '推荐还是不推荐，适合谁', chars: [12, 28] },
        { id: 'cta', name: '号召', purpose: '评论区问 / 关注看下一期', chars: [6, 14] },
      ],
      marks: [
        { name: 'pain', cue: 'pain', meaning: '痛点那句话（整句）', ratio: 0, ratioEnd: 1 },
        { name: 'score', cue: 'tests', meaning: '第一个测试结果 / 数据', ratio: 0.4 },
        { name: 'verdict', cue: 'verdict', meaning: '结论词（推荐 / 不推荐）', ratio: 0.1 },
        { name: 'cta', cue: 'cta', meaning: '号召的动作词', ratio: 0.2 },
      ],
      events: [
        { system: 'headline', kind: 'enter', component: 'headline', at: at('pain', 'pain'), until: at('pain', 'pain', 'end'), serves: '痛点大字' },
        { system: 'graphic', kind: 'enter', component: 'graphic', at: at('tests', 'score'), until: at('tests', null, 'end'), serves: '数据 / 分数上屏' },
        { system: 'headline', kind: 'enter', component: 'headline', at: at('verdict', 'verdict'), until: at('verdict', null, 'end'), serves: '结论大字' },
        { system: 'sticker', kind: 'enter', component: 'sticker', at: at('cta', 'cta'), until: at('cta', null, 'end'), serves: '号召贴纸' },
      ],
    },
  },
  {
    id: 'street', name: '街访',
    def: '在街头或现场随机采访路人，靠真实反应和问答节奏推动。',
    slots: ['抛问题', '路人回答 ×N', '意外 / 金句回答', '主持人总结'],
    watch: ['问题字幕的样式', '每个回答的时长与剪辑点', '反应镜头（笑 / 惊讶）的使用', '人物身份标签'],
    defaults: {
      slots: [
        { id: 'question', name: '抛问题', purpose: '一个人人都能答、答案又会分歧的问题', chars: [8, 18] },
        { id: 'answers', name: '路人回答', purpose: '几位路人的回答，越往后越出乎意料', chars: [40, 100] },
        { id: 'gem', name: '意外回答', purpose: '最出彩的那句回答', chars: [10, 24] },
        { id: 'wrap', name: '总结', purpose: '主持人收一句，留个话题给评论区', chars: [10, 24] },
      ],
      marks: [
        { name: 'question', cue: 'question', meaning: '问题（整句）', ratio: 0, ratioEnd: 1 },
        { name: 'gem', cue: 'gem', meaning: '金句回答里最出彩的词', ratio: 0.4 },
        { name: 'wrap', cue: 'wrap', meaning: '总结的第一句', ratio: 0 },
      ],
      events: [
        { system: 'headline', kind: 'enter', component: 'headline', at: at('question', 'question'), until: at('answers', null, 'end'), serves: '问题常驻顶部' },
        { system: 'sfx', kind: 'enter', component: 'sfx', at: at('gem', 'gem', 'start', -100), serves: '金句前的音效' },
        { system: 'sticker', kind: 'enter', component: 'sticker', at: at('gem', 'gem'), until: at('gem', null, 'end'), serves: '反应贴纸 / 表情' },
        { system: 'headline', kind: 'enter', component: 'headline', at: at('wrap', 'wrap'), until: at('wrap', null, 'end'), serves: '总结大字' },
      ],
    },
  },
  {
    id: 'montage', name: '混剪 / 卡点',
    def: '多段画面按音乐节拍快速剪接，几乎不靠口播，靠画面冲击和节奏。',
    slots: ['强画面开场', '节拍段 A', '高潮段', '收尾画面 / 文字'],
    watch: ['切点是否落在节拍上', '镜头时长分布', '转场方式', '画面文字出现的节奏'],
    defaults: {
      slots: [
        { id: 'open', name: '强画面开场', purpose: '一句短标题配最抓眼的画面（可以不说话）', chars: [0, 8] },
        { id: 'beat', name: '节拍段', purpose: '跟着音乐快切，字很少', chars: [0, 20] },
        { id: 'climax', name: '高潮', purpose: '音乐最强的一段，放最好的画面', chars: [0, 20] },
        { id: 'close', name: '收尾', purpose: '一句收尾文字或口号', chars: [4, 12] },
      ],
      marks: [
        { name: 'title', cue: 'open', meaning: '开场标题', ratio: 0, required: false },
        { name: 'drop', cue: 'climax', meaning: '音乐爆点', ratio: 0, required: false },
        { name: 'slogan', cue: 'close', meaning: '收尾口号（整句）', ratio: 0, ratioEnd: 1 },
      ],
      events: [
        { system: 'headline', kind: 'enter', component: 'headline', at: at('open', 'title'), until: at('open', null, 'end'), serves: '开场标题' },
        { system: 'transition', kind: 'enter', component: 'transition', at: at('climax', 'drop'), serves: '爆点转场' },
        { system: 'headline', kind: 'enter', component: 'headline', at: at('close', 'slogan'), until: at('close', null, 'end'), serves: '收尾口号' },
      ],
    },
  },
  {
    id: 'commerce', name: '带货',
    def: '以成交为目的展示产品卖点、价格和购买方式，常配限时 / 赠品话术。',
    slots: ['痛点或场景钩子', '产品亮相', '卖点演示 ×N', '价格锚点 / 优惠', '下单号召'],
    watch: ['产品第一次出现的时间', '卖点用什么画面证明', '价格如何上屏（划线价 / 大字）', '号召话术与小黄车 / 链接提示'],
    defaults: {
      slots: [
        { id: 'hook', name: '痛点钩子', purpose: '一个使用场景或痛点，让目标人群对号入座', chars: [10, 20] },
        { id: 'product', name: '产品亮相', purpose: '产品名 + 一句话说它解决什么', chars: [8, 20] },
        { id: 'demo', name: '卖点演示', purpose: '两三个卖点，每个都配能看见的证明', chars: [40, 90] },
        { id: 'price', name: '价格 / 优惠', purpose: '原价、到手价、赠品或限时（只写真实的）', chars: [10, 24] },
        { id: 'cta', name: '下单号召', purpose: '告诉观众去哪下单', chars: [8, 18] },
      ],
      marks: [
        { name: 'hook', cue: 'hook', meaning: '痛点那句话（整句）', ratio: 0, ratioEnd: 1 },
        { name: 'product', cue: 'product', meaning: '产品名第一次出现', ratio: 0 },
        { name: 'price', cue: 'price', meaning: '到手价的数字', ratio: 0.4 },
        { name: 'cta', cue: 'cta', meaning: '下单的动作词（点 / 拍 / 下单）', ratio: 0.1 },
      ],
      events: [
        { system: 'headline', kind: 'enter', component: 'headline', at: at('hook', 'hook'), until: at('hook', 'hook', 'end'), serves: '痛点大字' },
        { system: 'sticker', kind: 'enter', component: 'sticker', at: at('product', 'product'), until: at('product', null, 'end'), serves: '产品名标签' },
        { system: 'headline', kind: 'enter', component: 'headline', at: at('price', 'price', 'start', -80), until: at('price', null, 'end'), serves: '价格大字（划线价 + 到手价）' },
        { system: 'sticker', kind: 'enter', component: 'sticker', at: at('cta', 'cta'), until: at('cta', null, 'end'), serves: '小黄车 / 链接提示' },
      ],
    },
  },
]

export const FORMAT_IDS = FORMATS.map((f) => f.id)
/** 读片格式：库里 7 类 + custom（custom 必须带 def 一句定义） */
export const FORMAT_CUSTOM = 'custom'
export const FORMAT_VOCAB: readonly string[] = [...FORMAT_IDS, FORMAT_CUSTOM]

/** 开场手法词表（hook.mechanism 从这里选，可补自由文本） */
export const HOOK_MECHANISMS = [
  '否定式断言', '反问', '具体数字', '痛点直击', '反常识', '结果先行', '悬念 / 留白', '身份筛选（某类人看过来）',
  '强对比画面', '冲突 / 争吵', '利益承诺', '热点 / 名人', '奇怪画面', '倒计时 / 紧迫感',
]

/** 持续系统的种类（analysis.systems[].kind） */
export const SYSTEM_KINDS = ['person', 'caption', 'headline', 'sticker', 'broll', 'graphic', 'ranking', 'transition', 'chart', 'motion', 'overlay-ui', 'sfx', 'music', 'other'] as const
export const SYSTEM_KIND_LABELS: Record<string, string> = {
  person: '人物', caption: '字幕', headline: '大字', sticker: '贴纸', broll: 'B-roll', graphic: '图形 / 图表', ranking: '榜单', transition: '转场', chart: '数据图表', motion: '小动效 / 装饰动画', 'overlay-ui': '片内界面', sfx: '音效', music: '音乐', other: '其他',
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
