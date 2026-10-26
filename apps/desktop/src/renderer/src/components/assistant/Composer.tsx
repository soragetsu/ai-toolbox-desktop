import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react'
import { ArrowUp } from 'lucide-react'
import { AnimatePresence, motion } from 'framer-motion'
import { EASE } from '../../lib/motion'
import { Avatar } from './Avatar'
import { detectExperts } from './experts'
import type { Employee, TaskFile } from '@toolbox/office'
import type { Expert } from './types'
import { TaskAttachmentButton, TaskAttachmentChips, TaskDropHint, TaskWorkDirButton, TaskWorkDirChip, useTaskFileDrop } from './TaskAttachments'
import { mergeTaskFiles } from './dispatch'

export interface ComposerHandle {
  addChip(id: string): void
  focus(): void
  /** 演示用：逐字输入，遇到 @名字 自动选中 */
  typeIn(text: string, perChar?: number): Promise<void>
  submit(): void
  root(): HTMLDivElement | null
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Grok 式大输入框：@ 点名（方向键 / 回车 / Tab 选择，退格删除标签），打字时按关键词预感知专家 */
export const Composer = forwardRef<ComposerHandle, {
  experts: Expert[]
  busy?: boolean
  mention?: boolean
  placeholder?: string
  initialText?: string
  initialFiles?: TaskFile[]
  initialWorkDir?: string
  employees?: Employee[]
  onSend(text: string, mentions: string[], files: TaskFile[], workDir?: string): void
  onSense?(ids: string[]): void
}>(function Composer({ experts, busy, mention = true, placeholder, initialText = '', initialFiles = [], initialWorkDir, employees, onSend, onSense }, ref) {
  const [text, setText] = useState(initialText)
  const [chips, setChips] = useState<string[]>([])
  const [files, setFiles] = useState<TaskFile[]>(initialFiles)
  const [workDir, setWorkDir] = useState(initialWorkDir)
  const [pk, setPk] = useState<{ q: string; act: number } | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const root = useRef<HTMLDivElement>(null)
  const state = useRef({ text, chips, files, workDir })
  state.current = { text, chips, files, workDir }
  const byId = (id: string) => experts.find((e) => e.id === id)

  const sensed = chips.length ? chips : mention ? detectExperts(text, experts) : []
  useEffect(() => { onSense?.(sensed) }, [sensed.join(',')]) // eslint-disable-line react-hooks/exhaustive-deps

  const members: { id: string; name: string; role: string }[] = employees ?? experts
  const options = pk ? members.filter((e) => (employees || !chips.includes(e.id)) && (e.name.includes(pk.q) || e.role.includes(pk.q))) : []
  const act = pk ? Math.min(pk.act, Math.max(0, options.length - 1)) : 0

  const addChip = (id: string) => setChips((c) => (c.includes(id) ? c : [...c, id]))
  const pick = (id: string) => {
    const member = members.find((e) => e.id === id)
    if (employees && member) setText((t) => t.replace(/@[^\s@]*$/, `@${member.name} `))
    else {
      setText((t) => t.replace(/@[^\s@]*$/, '').trimStart())
      addChip(id)
    }
    setPk(null)
    input.current?.focus()
  }
  const addFiles = (added: TaskFile[]) => setFiles((current) => mergeTaskFiles(current, added))
  const { dragging, dropProps } = useTaskFileDrop(addFiles)
  const canSend = !busy && Boolean(text.trim() || chips.length)
  const submit = () => {
    const { text: t, chips: c, files: f, workDir: dir } = state.current
    if (busy || !(t.trim() || c.length)) return
    onSend(t.trim(), c, f, dir)
    setText(''); setChips([]); setFiles([]); setWorkDir(undefined); setPk(null)
  }
  const change = (v: string, caret = v.length) => {
    setText(v)
    const m = mention && v.slice(0, caret).match(/@([^\s@]*)$/)
    setPk(m ? { q: m[1], act: pk?.act ?? 0 } : null)
  }

  useImperativeHandle(ref, () => ({
    addChip,
    focus: () => input.current?.focus({ preventScroll: true }),
    submit,
    root: () => root.current,
    async typeIn(str, perChar = 45) {
      input.current?.focus({ preventScroll: true })
      let v = state.current.text
      for (const part of str.match(/@\S+\s?|[^@]+/g) ?? []) {
        if (part.startsWith('@')) {
          const name = part.slice(1).trim(), e = experts.find((x) => x.name === name)
          v += '@'; change(v); await sleep(240)
          for (const ch of name) { v += ch; change(v); await sleep(perChar * 2) }
          await sleep(200)
          if (e) { v = v.replace(/@[^\s@]*$/, '').trimStart(); setText(v); setPk(null); addChip(e.id) }
          await sleep(160)
        } else for (const ch of part) { v += ch; change(v); await sleep(perChar) }
      }
    },
  }))

  return (
    <div ref={root} className="relative" {...(employees ? dropProps : {})}>
      <AnimatePresence>
        {pk && options.length > 0 && (
          <motion.div initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 4 }} transition={{ duration: 0.16, ease: EASE }}
            className="glass-pop absolute bottom-[calc(100%+8px)] left-3 z-10 w-60 rounded-2xl p-1.5" data-testid="mention-picker">
            <div className="px-2 pb-1.5 pt-1 text-[11px] text-faint">{employees ? '直接指派给办公室成员' : '点名专家'}</div>
            {options.map((e, i) => (
              <button key={e.id} onMouseDown={(ev) => { ev.preventDefault(); pick(e.id) }} data-employee={employees ? e.id : undefined}
                className={'flex w-full items-center gap-2.5 rounded-[11px] px-2 py-1.5 text-left ' + (i === act ? 'bg-fg/[0.1]' : 'hover:bg-fg/[0.06]')}>
                {employees ? <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-[var(--bg-sunken)] text-[13px] font-semibold text-ink">@</span> : <Avatar expert={e as Expert} size={28} />}
                <b className="text-[13px] text-ink">{e.name}</b><span className="ml-auto truncate pl-2 text-[11.5px] text-sub">{e.role}</span>
              </button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
      {employees && <div className="mb-2 flex flex-wrap gap-1.5 px-1 empty:hidden"><TaskAttachmentChips files={files} onRemove={(path) => setFiles((current) => current.filter((file) => file.path !== path))} /><TaskWorkDirChip path={workDir} onRemove={() => setWorkDir(undefined)} /></div>}
      <div className="xp-composer flex min-h-[58px] items-center gap-1.5 rounded-[29px] py-2 pl-[18px] pr-2">
        {employees && <TaskAttachmentButton onAdd={addFiles} disabled={busy} />}
        {employees && <TaskWorkDirButton value={workDir} onChange={setWorkDir} disabled={busy} />}
        {chips.map((id) => {
          const e = byId(id)
          return (
            <motion.span key={id} initial={{ y: 2, opacity: 0 }} animate={{ y: 0, opacity: 1 }} transition={{ duration: 0.15, ease: EASE }}
              className="inline-flex h-[26px] shrink-0 items-center gap-1 whitespace-nowrap rounded-[13px] bg-[var(--bg-sunken)] pl-[3px] pr-2.5 text-[12.5px] font-semibold text-ink">
              <Avatar expert={e} size={20} />{e?.name ?? id}
            </motion.span>
          )
        })}
        <input ref={input} value={text} autoComplete="off" data-testid="experts-input"
          placeholder={placeholder ?? '说说你要做什么，输入 @ 点名专家'}
          onChange={(e) => change(e.target.value, e.target.selectionStart ?? undefined)}
          onKeyDown={(e) => {
            if (pk) {
              if (options.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
                e.preventDefault()
                const d = e.key === 'ArrowDown' ? 1 : -1
                return setPk({ ...pk, act: (act + d + options.length) % options.length })
              }
              if (options.length && (e.key === 'Enter' || e.key === 'Tab')) { e.preventDefault(); return pick(options[act].id) }
              if (e.key === 'Escape') { e.stopPropagation(); return setPk(null) }
            }
            if (e.key === 'Backspace' && !text && chips.length) setChips((c) => c.slice(0, -1))
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); submit() }
          }}
          className="h-10 min-w-0 flex-1 bg-transparent focus-visible:outline-none text-[15px] text-ink outline-none placeholder:text-faint" />
        <motion.button whileTap={{ scale: 0.96 }} transition={{ duration: 0.12 }} onClick={submit} disabled={!canSend} title="发送" aria-label="发送"
          className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-primary text-on-primary transition disabled:opacity-25">
          <ArrowUp size={16} strokeWidth={2.4} />
        </motion.button>
      </div>
      <div className="flex h-[22px] items-center gap-1.5 px-[18px] pt-1.5 text-[12px] text-sub">
        {sensed.length > 0 && <>
          {sensed.map((id) => <Avatar key={id} expert={byId(id)} size={16} />)}
          <span>{(() => {
            const n = sensed.map((id) => byId(id)?.name ?? id).join('、')
            if (chips.length > 1) return `${n} 将依次回答`
            if (chips.length) return `将由 ${n} 回答`
            return sensed.length > 1 ? `${n} 可能会接力` : `可能由 ${n} 接手`
          })()}</span>
        </>}
      </div>
      <TaskDropHint active={Boolean(employees && dragging)} />
    </div>
  )
})
