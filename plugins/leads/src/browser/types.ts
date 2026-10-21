import type { PluginContext } from '@toolbox/plugin-sdk'

/**
 * 浏览器模式（B 助手 / C 托管）共享契约，分工见 docs/LEADS-BROWSER-SPLIT.md。
 * B 实现 BrowserHost、打分、起草、计数；C 只依赖这里的类型。改字段前先通知另一方。
 */

/** 获客页顶部切换：A 官方企业号 / B 浏览器助手 / C 浏览器托管 */
export type LeadsMode = 'official' | 'assist' | 'auto'

export type PageKind = 'video' | 'feed' | 'search' | 'notice' | 'message' | 'other'

export interface PageVideo {
  awemeId: string
  title: string
  author: string
  authorId?: string
  /** IP 属地，如“浙江” */
  ipLocation?: string
  hashtags: string[]
  url: string
}

export interface PageComment {
  cid: string
  user: string
  userId?: string
  text: string
  ipLocation?: string
  time?: number
  /** 自己账号发的评论 */
  isMine?: boolean
}

/** 消息 / 通知页里和自己有过互动的人 */
export interface InboxItem {
  type: 'like' | 'reply' | 'message' | 'follow'
  user: string
  userId?: string
  text?: string
  awemeId?: string
  time?: number
}

/** 主进程从页面自身网络响应里读到的数据（douyin-capture.ts），与 DOM 快照合并；读不到的字段留空 */
export interface CapturedData {
  loggedIn?: boolean
  video?: PageVideo
  comments: PageComment[]
  inbox: InboxItem[]
  at: number
}

/** 当前抖音窗口里已渲染内容的只读快照 */
export interface PageSnapshot {
  kind: PageKind
  url: string
  video?: PageVideo
  comments: PageComment[]
  inbox: InboxItem[]
  loggedIn: boolean
  /** 出现验证码 / 滑块：C 档据此自动暂停 */
  captcha: boolean
  rulesVersion: string
  at: number
}

export type DraftKind = 'comment' | 'reply' | 'dm'

/** 起草 / 填入 / 发送的目标：comment 对视频，reply 对某条评论，dm 对互动过的人 */
export interface DraftTarget {
  kind: DraftKind
  awemeId?: string
  cid?: string
  userId?: string
  /** reply 定位兜底：网络读到的 cid 页面元素上不一定有，页面端按昵称 + 正文匹配评论 */
  hint?: { user?: string; text?: string }
}

export type ActionFailure = 'not-found' | 'not-logged-in' | 'captcha' | 'blocked' | 'error'
export type ActionResult = { ok: true } | { ok: false; reason: ActionFailure; detail?: string }

export type NavigateTo =
  | { kind: 'feed' }
  | { kind: 'search'; keyword: string }
  | { kind: 'video'; awemeId: string }
  | { kind: 'notice' }
  | { kind: 'message' }

/**
 * 主进程 douyin-browser.ts 实现，启动时经 setBrowserHost() 注入插件。
 * 所有动作都在用户可见的窗口里执行；没有打开窗口时返回 { ok: false, reason: 'error' }。
 */
export interface BrowserHost {
  /** 显示内置抖音窗口（独立分区 persist:douyin） */
  open(url?: string): Promise<void>
  close(): Promise<void>
  isOpen(): boolean
  extract(): Promise<PageSnapshot>
  /** 把文字填进对应输入框，不发送（B 档到此为止，由用户点发送） */
  fill(target: DraftTarget, text: string): Promise<ActionResult>
  /** 点击发送。只允许 C 档在用户确认队列后调用 */
  submit(target: DraftTarget): Promise<ActionResult>
  navigate(to: NavigateTo): Promise<ActionResult>
  /** 推荐流 / 搜索结果切到下一个视频 */
  next(): Promise<ActionResult>
  /** 导出当前页结构骨架（校准选择器用，不含 cookie），返回本机文件路径 */
  diagnose(): Promise<{ file: string }>
}

/** 商户画像：相关度打分和起草都用它（来自设置 industry 与获客页填写的关键词、城市） */
export interface MerchantProfile {
  industry: string
  keywords: string[]
  /** 同城筛选用的省 / 市，与 IP 属地比较 */
  city?: string
}

export interface VideoScore {
  /** 0-100 */
  score: number
  sameCity: boolean
  reason: string
}

/** B 实现于 browser/relevance.ts */
export type ScoreVideo = (video: PageVideo, profile: MerchantProfile, ctx?: PluginContext) => Promise<VideoScore>

export interface DraftInput {
  target: DraftTarget
  profile: MerchantProfile
  video?: PageVideo
  comment?: PageComment
  inbox?: InboxItem
}

/** B 实现于 browser/draft.ts；返回正文，不含联系方式 */
export type DraftText = (input: DraftInput, ctx: PluginContext) => Promise<string>

/** 本地日期 YYYY-MM-DD 一天一条；filled 是填入次数（B），sent 是确认后实际发送次数（C） */
export interface DailyStats {
  date: string
  filled: Record<DraftKind, number>
  sent: Record<DraftKind, number>
  failures: number
}
