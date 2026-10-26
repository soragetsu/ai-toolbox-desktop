import { useCallback, useRef, useState } from 'react'
import type { ToolPart } from '../ToolCard'
import type { Employee, TaskFile } from '@toolbox/office'
import type { Expert, ExpertEvent, Item, Part, ThreadId } from './types'
import { resolveEmployee, resolveExpertMentions, stripMentions } from './dispatch'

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

const FILE_KIND: Record<string, string> = { video: '视频', image: '图片', file: '文件' }

/** 本机附件 / 项目文件夹写进发给模型的内容：模型才知道有这些文件，能直接调工具读 */
export function withFileContext(text: string, files: TaskFile[] = [], workDir?: string) {
  if (!files.length && !workDir) return text
  const lines = files.map((file) => `【附件】${FILE_KIND[file.kind] ?? '文件'}：${file.name}（路径 ${file.path}）`)
  if (workDir) lines.push(`【项目文件夹】${workDir}`)
  lines.push('以上是本机文件，可直接用 analyze.video / editor.scanFolder 等工具读取；需要审批的工具会先询问用户。')
  return [text, ...lines].filter(Boolean).join('\n')
}

/** 发给 Agent 的历史：用户消息（含附件 / 项目文件夹）+ 专家的文本（name = 专家 id） */
function toHistory(items: Item[]) {
  const out: { role: 'user' | 'assistant'; content: string; name?: string }[] = []
  for (const it of items) {
    if (it.kind === 'user') out.push({ role: 'user', content: withFileContext(it.text, it.files, it.workDir) })
    else if (it.kind === 'expert') {
      const content = it.parts.map((p) => (p.kind === 'text' ? p.text : '')).join('')
      if (content.trim()) out.push({ role: 'assistant', content, name: it.expert })
    }
  }
  return out
}

/** 一段对话：群聊 + 各私聊；taskId 是明确「交给办公室」后关联的办公室任务（threadId ↔ officeTaskId）。 */
export interface Conversation {
  id: string
  threads: Record<string, Item[]>
  taskId?: string
  createdAt: number
}

const newConversation = (): Conversation => ({ id: `c-${uid()}`, threads: { group: [] }, createdAt: Date.now() })
const isBlank = (c: Conversation) => !c.taskId && Object.values(c.threads).every((items) => items.length === 0)

/** 对话标题：第一条用户消息 */
export function conversationTitle(c: Conversation) {
  const first = (c.threads.group ?? []).find((x) => x.kind === 'user')
  return first?.kind === 'user' && first.text.trim() ? first.text.trim() : '新对话'
}

/**
 * 多段对话，每段含群聊与各私聊。事件归属：speaker 事件开启一条新的专家消息；
 * 内核在 speaker 之前就出错（如 IPC 调用失败）时，私聊归给该专家，群聊归给管家。
 * 发送时锁定当时的对话：回复流式返回期间切换对话，消息仍写回原对话。
 */
export function useThreads(host: string, people: { employees?: Employee[]; experts?: Expert[] } = {}) {
  const [convs, setConvs] = useState<Conversation[]>(() => [newConversation()])
  const [active, setActive] = useState(() => convs[0].id)
  const [busyAll, setBusyAll] = useState<Record<string, Record<string, boolean>>>({})
  const busyRef = useRef(busyAll)
  busyRef.current = busyAll
  const convsRef = useRef(convs)
  convsRef.current = convs
  const activeRef = useRef(active)
  activeRef.current = active
  /** @ 解析用的名单（办公室员工 / 专家），放 ref 里让 send 保持稳定 */
  const peopleRef = useRef(people)
  peopleRef.current = people

  const current = convs.find((c) => c.id === active) ?? convs[0]
  const threads = current.threads
  const busy = busyAll[current.id] ?? {}

  /** 所有列表改动都走函数式更新并同步 ref，避免和流式消息的并发更新互相覆盖 */
  const commit = useCallback((fn: (list: Conversation[]) => Conversation[]) => setConvs((list) => (convsRef.current = fn(list))), [])
  const patchConv = useCallback((cid: string, fn: (c: Conversation) => Conversation) => commit((list) => list.map((c) => (c.id === cid ? fn(c) : c))), [commit])
  const patch = useCallback((cid: string, tid: ThreadId, fn: (items: Item[]) => Item[]) =>
    patchConv(cid, (c) => ({ ...c, threads: { ...c.threads, [tid]: fn(c.threads[tid] ?? []) } })), [patchConv])
  const setBusy = useCallback((cid: string, tid: ThreadId, v: boolean) => {
    busyRef.current = { ...busyRef.current, [cid]: { ...busyRef.current[cid], [tid]: v } }
    setBusyAll(busyRef.current)
  }, [])

  /** 关联办公室任务：一个任务只挂在一段对话上（宿主复用任务 id 时，旧对话解除关联） */
  const linkTask = useCallback((cid: string, taskId: string) => {
    commit((list) => list.map((c) => (c.id === cid ? { ...c, taskId } : c.taskId === taskId ? { ...c, taskId: undefined } : c)))
  }, [commit])

  /**
   * 发送：@ 办公室员工 = 直达派活（不走群聊，挂办公室任务卡）；@ 专家 = 群聊点名；
   * 都没命中就沿用原来的群聊（交给管家 / 上一位专家）。
   */
  const send = useCallback(async (tid: ThreadId, text: string, mentions: string[] = [], files: TaskFile[] = [], workDir?: string) => {
    const cid = activeRef.current
    if (busyRef.current[cid]?.[tid]) return
    setBusy(cid, tid, true)
    const dm = tid.startsWith('dm:') ? tid.slice(3) : undefined
    const { employees = [], experts = [] } = peopleRef.current
    const employee = dm ? undefined : resolveEmployee(text, employees)
    // 发言人只认专家：员工 id 不能当成专家 id 去开消息
    const speakers = dm ? [] : [...new Set([...mentions, ...resolveExpertMentions(text, experts)])]
      .filter((id) => !employees.some((item) => item.id === id))
    const user: Item = { kind: 'user', id: uid(), text, mentions, files, workDir }
    const conv = convsRef.current.find((c) => c.id === cid)
    patch(cid, tid, (items) => [...items, user])

    if (employee) {
      try {
        const goal = stripMentions(text, [employee.name, employee.id]) || '请处理刚发来的内容'
        const task = await window.toolbox.office.createTask({ goal, assignTo: employee.id, files: files.length ? files : undefined, workDir })
        linkTask(cid, task.id)
        patch(cid, tid, (items) => [...items, { kind: 'office', id: uid(), taskId: task.id }])
      } catch (e: any) {
        patch(cid, tid, (items) => [...items, { kind: 'expert', id: uid(), expert: host, parts: [{ kind: 'error', text: `派活失败：${String(e?.message ?? e)}` }], done: true }])
      } finally {
        setBusy(cid, tid, false)
      }
      return
    }

    const history = toHistory([...(conv?.threads[tid] ?? []), user])
    let currentMsg: string | null = null
    const open = (expert: string) => {
      const id = uid()
      currentMsg = id
      patch(cid, tid, (items) => {
        const joined = dm || items.some((x) => x.kind === 'expert' && x.expert === expert)
        const add: Item[] = joined ? [] : [{ kind: 'join', id: uid(), expert }]
        return [...items, ...add, { kind: 'expert', id, expert, parts: [] }]
      })
    }
    const onEvent = (ev: ExpertEvent) => {
      if (ev.type === 'done') return
      if (ev.type === 'speaker') return open(ev.expert)
      if (ev.type === 'handoff') {
        currentMsg = null
        return patch(cid, tid, (items) => [...items, { kind: 'relay', id: uid(), from: ev.from, to: ev.to, reason: ev.reason }])
      }
      if (!currentMsg) open(dm ?? (speakers.length === 1 ? speakers[0] : host))
      const id = currentMsg
      patch(cid, tid, (items) => items.map((x) => (x.kind === 'expert' && x.id === id ? { ...x, parts: applyPart(x.parts, ev) } : x)))
    }
    try {
      await window.toolbox.agent.chat(history, onEvent, dm ? { expert: dm } : speakers.length ? { mentions: speakers } : undefined)
    } catch (e: any) {
      onEvent({ type: 'error', message: String(e?.message ?? e) })
    } finally {
      patch(cid, tid, (items) => items.map((x) => (x.kind === 'expert' && !x.done ? { ...x, done: true } : x)))
      setBusy(cid, tid, false)
    }
  }, [host, patch, setBusy, linkTask])

  /** 私聊结果发到群里 */
  const forward = useCallback((expert: string, item: Item) => {
    if (item.kind !== 'expert') return
    patch(activeRef.current, 'group', (items) => [...items, { kind: 'forward', id: uid(), expert }, { ...item, id: uid(), parts: item.parts.filter((p) => p.kind !== 'error') }])
  }, [patch])

  /** 新对话：当前对话还是空的就直接复用，否则新开一段（旧的留在「最近」里） */
  const reset = useCallback(() => {
    const cur = convsRef.current.find((c) => c.id === activeRef.current)
    if (cur && isBlank(cur)) return cur.id
    const next = newConversation()
    commit((list) => [next, ...list])
    activeRef.current = next.id
    setActive(next.id)
    return next.id
  }, [commit])

  const switchTo = useCallback((cid: string) => {
    if (!convsRef.current.some((c) => c.id === cid)) return
    activeRef.current = cid
    setActive(cid)
  }, [])

  /** 往当前对话群聊追加一条（交给办公室的任务卡、?play 演示的需求） */
  const append = useCallback((item: Item, cid = activeRef.current) => patch(cid, 'group', (items) => [...items, item]), [patch])

  /** 从办公室带任务过来（#/chat?task=）：已关联就切过去，否则新开一段只含任务卡的对话 */
  const adoptTask = useCallback((taskId: string) => {
    const linked = convsRef.current.find((c) => c.taskId === taskId)
    if (linked) return switchTo(linked.id)
    const cur = convsRef.current.find((c) => c.id === activeRef.current)
    const base = cur && isBlank(cur) ? cur : newConversation()
    const conv: Conversation = { ...base, taskId, threads: { ...base.threads, group: [{ kind: 'office', id: uid(), taskId }] } }
    commit((list) => [conv, ...list.filter((c) => c.id !== base.id)])
    activeRef.current = conv.id
    setActive(conv.id)
  }, [switchTo, commit])

  return { threads, busy, send, forward, reset, conversations: convs, active: current, busyAll, switchTo, append, linkTask, adoptTask }
}

/** 某位专家是否在工作（有运行中的工具） */
export function workingExperts(threads: Record<string, Item[]>) {
  const s = new Set<string>()
  for (const items of Object.values(threads))
    for (const it of items) if (it.kind === 'expert' && it.parts.some((p) => p.kind === 'tool' && p.status === 'running')) s.add(it.expert)
  return s
}

export const newItemId = uid
