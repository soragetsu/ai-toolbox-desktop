import { useLayoutEffect, useRef } from 'react'
import { AlertTriangle, ArrowRight, Info, Share } from 'lucide-react'
import { motion } from 'framer-motion'
import { EASE } from '../../lib/motion'
import { Markdown } from '../Markdown'
import { ToolCard } from '../ToolCard'
import { Avatar, flyAvatar } from './Avatar'
import type { Expert, Item } from './types'
import { TaskAttachmentChips, TaskWorkDirChip } from './TaskAttachments'

type Props = {
  items: Item[]
  experts: Expert[]
  working: Set<string>
  onOpenImage(paths: string[], index: number): void
  /** 私聊：结果可“发到群里” */
  onForward?(item: Item): void
  /** 交给办公室后的任务卡（内容实时读 office 状态） */
  renderTask?(taskId: string): React.ReactNode
}

const enter = { initial: { opacity: 0, y: 4 }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.18, ease: EASE } }

/** 一段会话的消息流：用户胶囊、专家正文（无气泡）、加入提示、交接卡片 */
export function Thread({ items, experts, working, onOpenImage, onForward, renderTask }: Props) {
  const byId = (id: string) => experts.find((e) => e.id === id)
  // 首次渲染时已存在的消息不播入场 / 飞入动画（重新打开大厅、切回群聊时）
  const initial = useRef<Set<string> | null>(null)
  if (!initial.current) initial.current = new Set(items.map((x) => x.id))
  const isNew = (id: string) => !initial.current!.has(id)

  return (
    <div className="mx-auto flex max-w-[760px] flex-col gap-[18px] px-[22px] pb-6 pt-2">
      {items.map((it, i) => {
        const anim = isNew(it.id) ? enter : { initial: false as const }
        switch (it.kind) {
          case 'user':
            return (
              <motion.div key={it.id} {...anim} className="flex max-w-[80%] select-text flex-wrap items-center gap-x-1.5 gap-y-1 self-end rounded-[22px] rounded-br-md bg-fg/[0.09] px-4 py-2.5 leading-relaxed text-ink">
                {it.mentions.map((id) => (
                  <span key={id} className="inline-flex h-[26px] items-center gap-1 rounded-[13px] bg-[var(--bg-hover)] pl-[3px] pr-2.5 text-[12.5px] font-semibold">
                    <Avatar expert={byId(id)} size={20} />{byId(id)?.name ?? id}
                  </span>
                ))}
                {it.text && <span className="whitespace-pre-wrap"><MentionText text={it.text} /></span>}
                {it.files?.length ? <div className="w-full pt-1"><TaskAttachmentChips files={it.files} /></div> : null}
                <TaskWorkDirChip path={it.workDir} />
              </motion.div>
            )
          case 'join':
          case 'forward':
            return (
              <motion.div key={it.id} {...anim} className="inline-flex items-center gap-1.5 self-center rounded-[14px] bg-fg/[0.06] py-1 pl-1 pr-3 text-[12px] text-sub">
                <Avatar expert={byId(it.expert)} size={20} />
                <span><b className="font-semibold text-ink">{byId(it.expert)?.name ?? it.expert}</b>{it.kind === 'join' ? ' 加入了对话' : ' 从私聊带回了一条结果'}</span>
              </motion.div>
            )
          case 'relay':
            return (
              <motion.div key={it.id} {...anim} className="glass-card flex max-w-full items-center gap-2.5 self-center rounded-[18px] px-4 py-2.5 text-[12.5px]">
                <Avatar expert={byId(it.from)} size={26} /><ArrowRight size={14} className="text-faint" /><Avatar expert={byId(it.to)} size={26} />
                <span className="min-w-0 text-sub"><b className="text-ink">{byId(it.from)?.name}</b> 交给 <b className="text-ink">{byId(it.to)?.name}</b>{it.reason ? `：${it.reason}` : ''}</span>
              </motion.div>
            )
          case 'office':
            return renderTask ? <motion.div key={it.id} {...anim} className="flex flex-col gap-[18px]" data-testid="thread-task">{renderTask(it.taskId)}</motion.div> : null
          case 'expert': {
            // 加入提示之后的第一条发言：头像从左栏飞入
            const prev = items.slice(0, i).find((x) => x.kind === 'join' && x.expert === it.expert)
            const first = items.findIndex((x) => x.kind === 'expert' && x.expert === it.expert) === i
            return (
              <ExpertMsg key={it.id} item={it} expert={byId(it.expert)} isNew={isNew(it.id)} fly={Boolean(first && prev && isNew(prev.id))}
                working={working.has(it.expert) && !it.done} onOpenImage={onOpenImage} onForward={onForward} />
            )
          }
        }
      })}
    </div>
  )
}

function ExpertMsg({ item, expert, isNew, fly, working, onOpenImage, onForward }: {
  item: Extract<Item, { kind: 'expert' }>; expert?: Expert; isNew: boolean; fly: boolean; working: boolean
  onOpenImage(paths: string[], index: number): void; onForward?(item: Item): void
}) {
  const av = useRef<HTMLSpanElement>(null)
  // 第一次发言：头像从左栏飞入（每帧跟踪落点，滚动时不偏）
  useLayoutEffect(() => {
    if (!fly || !expert) return
    void flyAvatar(document.querySelector(`[data-rail-av="${expert.id}"]`), av.current)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const hasResult = item.parts.some((p) => p.kind === 'tool' && p.status === 'done')
  return (
    <motion.div {...(isNew ? enter : { initial: false as const })} className="grid gap-2">
      <div className="flex items-center gap-2">
        <Avatar ref={av} expert={expert} size={28} working={working} />
        <b className="text-[13px] text-ink">{expert?.name ?? item.expert}</b>
        <span className="text-[11.5px] text-faint">{expert?.role}</span>
      </div>
      {item.parts.length === 0 && !item.done && <Typing />}
      <div className="grid gap-2.5 pl-9">
        {item.parts.map((p, i) =>
          p.kind === 'text' ? <div key={i} className="select-text leading-[1.75] text-ink"><Markdown text={p.text} /></div>
            : p.kind === 'tool' ? <ToolCard key={p.id} part={p} onOpenImage={onOpenImage} />
              : p.kind === 'notice' ? <div key={i} className="chip chip-warn !items-start !whitespace-normal !rounded-2xl !px-3 !py-2 !text-[11.5px] !leading-relaxed"><Info size={12} className="mt-0.5 shrink-0" />{p.text}</div>
                : <div key={i} className="chip chip-bad !items-start !whitespace-normal !rounded-2xl !px-3 !py-2 !text-xs"><AlertTriangle size={14} className="mt-0.5 shrink-0" />{p.text}</div>,
        )}
        {onForward && item.done && hasResult && (
          <button onClick={() => onForward(item)} className="pill pill-quiet !h-8 w-fit !px-3 !text-xs"><Share size={13} />发到群里</button>
        )}
      </div>
    </motion.div>
  )
}

function MentionText({ text }: { text: string }) {
  return <>{text.split(/(@[^\s@，。！？、,.!?]+)/g).map((part, index) => part.startsWith('@')
    ? <span key={index} className="rounded-[5px] bg-[var(--bg-hover)] px-1 py-0.5 font-semibold text-ink">{part}</span>
    : part)}</>
}

function Typing() {
  return (
    <div className="ml-9 inline-flex w-fit gap-1 rounded-full bg-fg/[0.06] px-3.5 py-3">
      {[0, 1, 2].map((i) => <span key={i} className="h-1.5 w-1.5 rounded-full bg-sub-2" />)}
    </div>
  )
}
