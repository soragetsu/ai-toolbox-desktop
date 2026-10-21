import { useEffect, useState } from 'react'
import { AppWindow } from 'lucide-react'
import { Button } from '../../components/ui'
import type { DouyinPanelState } from '../../../../preload'

/** 浏览器助手（获客页 / 悬浮面板）共用的类型与「抖音工作台」状态 */
export type DraftKind = 'comment' | 'reply' | 'dm'
export type Profile = { industry: string; keywords: string[]; city?: string }
export type Comment = { cid: string; user: string; userId?: string; text: string; ipLocation?: string }
export type InboxItem = { type: string; user: string; userId?: string; text?: string; awemeId?: string }
export type Snapshot = {
  kind: string; url: string; loggedIn: boolean; captcha: boolean; rulesVersion: string
  video?: { awemeId: string; title: string; author: string; ipLocation?: string; hashtags: string[]; url: string }
  comments: Comment[]; inbox: InboxItem[]
}
export type Stats = { filled: Record<DraftKind, number>; sent: Record<DraftKind, number>; failures: number }

export const invoke = (name: string, input: unknown = {}) => window.toolbox.tools.invoke(name, input) as Promise<any>
export const sum = (r: Record<DraftKind, number>) => r.comment + r.reply + r.dm

const CLOSED: DouyinPanelState = { open: false, docked: true, collapsed: false }

/** 抖音工作台窗口与助手面板的状态（主进程推送 + 兜底轮询） */
export function useWorkbench(pollMs = 2000) {
  const [state, setState] = useState<DouyinPanelState>(CLOSED)
  useEffect(() => {
    const view = window.toolbox.douyinView
    const load = () => view.state().then(setState).catch(() => {})
    void load()
    const off = view.onState(setState)
    const timer = setInterval(load, pollMs)
    return () => { off(); clearInterval(timer) }
  }, [pollMs])
  return state
}

/** 打开抖音工作台；已打开时切到前台 */
export function OpenWorkbenchButton({ open, onOpened, onError, size }: { open: boolean; onOpened?: () => unknown; onError: (e: unknown) => void; size?: 'sm' | 'md' }) {
  const [busy, setBusy] = useState(false)
  async function run() {
    setBusy(true)
    try { await invoke('leads.browser.open'); await onOpened?.() } catch (e) { onError(e) } finally { setBusy(false) }
  }
  return <Button size={size} onClick={run} disabled={busy}><AppWindow size={14} />{busy ? '打开中…' : open ? '切到抖音工作台' : '打开抖音工作台'}</Button>
}
