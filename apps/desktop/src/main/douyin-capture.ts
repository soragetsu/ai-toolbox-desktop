import type { WebContents } from 'electron'
import type { CapturedData, PageSnapshot } from '@toolbox/plugin-leads'

/**
 * 读取抖音页面自身的网络响应（作品详情、评论列表、通知、会话、登录态），分工见 docs/LEADS-BROWSER-V2-SPLIT.md。
 * 基线为空实现：snapshot() 返回空数据，mergeSnapshot 原样返回 DOM 快照。
 */
export interface DouyinCapture {
  snapshot(): CapturedData
  /** 诊断用：本次见到的接口及字段，不含字段值 */
  summary(): CaptureSummary
  dispose(): void
}

export interface CaptureSummary {
  endpoints: { path: string; count: number; fields: string[] }[]
}

export function attachCapture(_contents: WebContents): DouyinCapture {
  return { snapshot: () => ({ comments: [], inbox: [], at: Date.now() }), summary: () => ({ endpoints: [] }), dispose() {} }
}

/** 网络数据优先，DOM 快照补缺 */
export function mergeSnapshot(dom: PageSnapshot, captured: CapturedData): PageSnapshot {
  return {
    ...dom,
    loggedIn: captured.loggedIn ?? dom.loggedIn,
    video: captured.video ?? dom.video,
    comments: captured.comments.length ? captured.comments : dom.comments,
    inbox: captured.inbox.length ? captured.inbox : dom.inbox,
  }
}
