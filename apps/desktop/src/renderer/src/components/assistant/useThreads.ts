import { useCallback, useRef, useState } from 'react'
import type { ToolPart } from '../ToolCard'
import { agentApi } from './experts'
import type { ExpertEvent, Item, Part, ThreadId } from './types'

const uid = () => Math.random().toString(36).slice(2)

/** 把文本 / 工具 / 错误事件合并进一条专家消息的 parts */
function applyPart(parts: Part[], ev: ExpertEvent): Part[] {
  const next = [...parts]
  const last = next[next.length - 1]
  switch (ev.type) {
    case 'text':
      if (last?.kind === 'text') next[next.length - 1] = { ...last, text: last.text + ev.delta }
      else next.push({ kind: 'text', text: ev.delta })
      return next
    case 'tool_call':
      next.push({ kind: 'tool', id: ev.id ?? uid(), name: ev.name, input: ev.input, status: 'running' })
      return next
    case 'tool_result': {
      let idx = next.findIndex((p) => p.kind === 'tool' && ev.id && p.id === ev.id)
      if (idx < 0) idx = next.findIndex((p) => p.kind === 'tool' && p.name === ev.name && p.status === 'running')
      const failed = ev.error || Boolean((ev.output as any)?.error)
      if (idx >= 0) next[idx] = { ...(next[idx] as ToolPart), output: ev.output, status: failed ? 'error' : 'done' }
      return next
    }
    case 'fallback':
      if (!next.some((p) => p.kind === 'notice')) next.push({ kind: 'notice', text: ev.message || '已切换到兼容模式' })
      return next
    case 'error':
      next.push({ kind: 'error', text: ev.message })
      return next
    default:
      return parts
  }
}

/** 发给 Agent 的历史：用户消息 + 专家的文本（name = 专家 id） */
function toHistory(items: Item[]) {
  const out: { role: 'user' | 'assistant'; content: string; name?: string }[] = []
  for (const it of items) {
    if (it.kind === 'user') out.push({ role: 'user', content: it.text })
    else if (it.kind === 'expert') {
      const content = it.parts.map((p) => (p.kind === 'text' ? p.text : '')).join('')
      if (content.trim()) out.push({ role: 'assistant', content, name: it.expert })
    }
  }
  return out
}

/**
 * 群聊与各私聊的会话状态。事件归属：speaker 事件开启一条新的专家消息；
 * 旧内核不发 speaker 时，私聊归给该专家，群聊归给 fallback（管家）。
 */
export function useThreads(host: string) {
  const [threads, setThreads] = useState<Record<string, Item[]>>({ group: [] })
  const [busy, setBusy] = useState<Record<string, boolean>>({})
  const busyRef = useRef(busy)
  busyRef.current = busy
  const threadsRef = useRef(threads)
  threadsRef.current = threads

  const patch = useCallback((tid: ThreadId, fn: (items: Item[]) => Item[]) => setThreads((t) => ({ ...t, [tid]: fn(t[tid] ?? []) })), [])

  const send = useCallback(async (tid: ThreadId, text: string, mentions: string[] = []) => {
    if (busyRef.current[tid]) return
    busyRef.current = { ...busyRef.current, [tid]: true }
    const dm = tid.startsWith('dm:') ? tid.slice(3) : undefined
    const user: Item = { kind: 'user', id: uid(), text, mentions }
    const history = toHistory([...(threadsRef.current[tid] ?? []), user])
    patch(tid, (items) => [...items, user])
    setBusy((b) => ({ ...b, [tid]: true }))
    let current: string | null = null
    const open = (expert: string) => {
      const id = uid()
      current = id
      patch(tid, (items) => {
        const joined = dm || items.some((x) => x.kind === 'expert' && x.expert === expert)
        const add: Item[] = joined ? [] : [{ kind: 'join', id: uid(), expert }]
        return [...items, ...add, { kind: 'expert', id, expert, parts: [] }]
      })
    }
    const onEvent = (ev: ExpertEvent) => {
      if (ev.type === 'done') return
      if (ev.type === 'speaker') return open(ev.expert)
      if (ev.type === 'handoff') {
        current = null
        return patch(tid, (items) => [...items, { kind: 'relay', id: uid(), from: ev.from, to: ev.to, reason: ev.reason }])
      }
      if (!current) open(dm ?? (mentions.length === 1 ? mentions[0] : host))
      const id = current
      patch(tid, (items) => items.map((x) => (x.kind === 'expert' && x.id === id ? { ...x, parts: applyPart(x.parts, ev) } : x)))
    }
    try {
      await agentApi().chat(history, onEvent, dm ? { expert: dm } : mentions.length ? { mentions } : undefined)
    } catch (e: any) {
      onEvent({ type: 'error', message: String(e?.message ?? e) })
    } finally {
      patch(tid, (items) => items.map((x) => (x.kind === 'expert' && !x.done ? { ...x, done: true } : x)))
      setBusy((b) => ({ ...b, [tid]: false }))
    }
  }, [host, patch])

  /** 私聊结果发到群里 */
  const forward = useCallback((expert: string, item: Item) => {
    if (item.kind !== 'expert') return
    patch('group', (items) => [...items, { kind: 'forward', id: uid(), expert }, { ...item, id: uid(), parts: item.parts.filter((p) => p.kind !== 'error') }])
  }, [patch])

  const reset = useCallback(() => { setThreads({ group: [] }); setBusy({}) }, [])

  return { threads, busy, send, forward, reset }
}

/** 某位专家是否在工作（有运行中的工具） */
export function workingExperts(threads: Record<string, Item[]>) {
  const s = new Set<string>()
  for (const items of Object.values(threads))
    for (const it of items) if (it.kind === 'expert' && it.parts.some((p) => p.kind === 'tool' && p.status === 'running')) s.add(it.expert)
  return s
}
