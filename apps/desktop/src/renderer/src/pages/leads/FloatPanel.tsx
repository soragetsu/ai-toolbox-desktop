import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { Bot, FileSearch, Inbox, MapPin, Minus, PanelRightClose, Send, Sparkles } from 'lucide-react'
import clsx from 'clsx'
import { Button, Chip, IconButton, Notice, Segmented, inputCls } from '../../components/ui'
import { errMsg } from '../../lib/account'
import { invoke, sum, useWorkbench, type Comment, type DraftKind, type InboxItem, type Profile, type Snapshot, type Stats } from './workbench'

const KIND_OPTIONS: { value: DraftKind; label: string }[] = [
  { value: 'comment', label: '评论' },
  { value: 'reply', label: '回复' },
  { value: 'dm', label: '私信' },
]

/** 按住拖动面板（拖动即脱离贴靠）；没拖动就松开算点击 */
function useDrag(onClick?: () => void) {
  const start = useRef<{ x: number; y: number; moved: boolean } | null>(null)
  const view = window.toolbox.douyinView
  return {
    onPointerDown(e: PointerEvent<HTMLElement>) {
      if (e.button !== 0 || (!onClick && (e.target as HTMLElement).closest('button'))) return
      e.currentTarget.setPointerCapture(e.pointerId)
      start.current = { x: e.screenX, y: e.screenY, moved: false }
    },
    onPointerMove(e: PointerEvent<HTMLElement>) {
      const s = start.current
      if (!s) return
      const dx = e.screenX - s.x
      const dy = e.screenY - s.y
      if (!s.moved) {
        if (Math.hypot(dx, dy) < 4) return
        s.moved = true
        view.dragStart()
      }
      view.drag(dx, dy)
    },
    onPointerUp() {
      const s = start.current
      start.current = null
      if (s && !s.moved) onClick?.()
    },
    onPointerCancel() { start.current = null },
  }
}

/** 抖音工作台旁的悬浮助手面板（#/float/assist）：只起草和填入，发送由用户在抖音里点 */
export function FloatPanel() {
  const workbench = useWorkbench()
  const view = window.toolbox.douyinView
  const expandDrag = useDrag(() => void view.collapse(false))
  const headerDrag = useDrag()
  if (workbench.collapsed) {
    return (
      <div className="grid h-full w-full place-items-center">
        <button {...expandDrag} title="展开获客助手（可拖动）"
          className="grid h-12 w-12 cursor-grab place-items-center rounded-full bg-primary text-on-primary shadow-lg active:cursor-grabbing">
          <Bot size={22} />
        </button>
      </div>
    )
  }
  return (
    <div className="flex h-full flex-col overflow-hidden rounded-[16px] glass-pop">
      <div {...headerDrag} className="flex cursor-grab items-center gap-2 border-b border-line px-3 py-2.5 active:cursor-grabbing">
        <Bot size={15} className="text-accent" />
        <span className="text-[13px] font-semibold text-ink">获客助手</span>
        <div className="ml-auto flex items-center gap-0.5">
          {!workbench.docked && <IconButton size={26} title="贴回抖音窗口" onClick={() => void view.dock()}><PanelRightClose size={14} /></IconButton>}
          <IconButton size={26} title="收起成小圆点" onClick={() => void view.collapse(true)}><Minus size={14} /></IconButton>
        </div>
      </div>
      <AssistBody />
    </div>
  )
}

function AssistBody() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [profile, setProfile] = useState<Profile>({ industry: '', keywords: [] })
  const [stats, setStats] = useState<Stats | null>(null)
  const [score, setScore] = useState<{ score: number; sameCity: boolean; reason: string } | null>(null)
  const [selected, setSelected] = useState<Comment | InboxItem | null>(null)
  const [kind, setKind] = useState<DraftKind>('comment')
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState<{ tone: 'ok' | 'error' | 'warn'; text: string } | null>(null)
  const [diagnoseFile, setDiagnoseFile] = useState('')
  const scoredFor = useRef('')

  // 商户画像在获客页里修改：面板获得焦点时重新读取
  useEffect(() => {
    const load = () => invoke('leads.browser.stats').then((r) => { setStats(r.stats); setProfile(r.profile) }).catch(() => {})
    void load()
    window.addEventListener('focus', load)
    return () => window.removeEventListener('focus', load)
  }, [])
  useEffect(() => { scoredFor.current = '' }, [profile])
  useEffect(() => {
    void refresh()
    const timer = setInterval(() => void refresh(), 1800)
    return () => clearInterval(timer)
  }, [profile])

  async function refresh() {
    try {
      const next = (await invoke('leads.browser.extract')).snapshot as Snapshot
      setSnapshot(next)
      if (!next.video) { setScore(null); scoredFor.current = ''; return }
      // 同一个视频只打分一次（打分可能调用模型）
      if (scoredFor.current === next.video.awemeId) return
      scoredFor.current = next.video.awemeId
      setScore((await invoke('leads.browser.score', { video: next.video, profile })).result)
    } catch {}
  }
  const targetOf = () => {
    const comment = kind === 'reply' ? selected as Comment : undefined
    const inbox = kind === 'dm' ? selected as InboxItem : undefined
    return { comment, inbox, target: { kind, awemeId: snapshot?.video?.awemeId ?? inbox?.awemeId, cid: comment?.cid, userId: comment?.userId ?? inbox?.userId, hint: comment && { user: comment.user, text: comment.text } } }
  }
  async function makeDraft() {
    if (!snapshot) return
    setBusy('draft'); setMessage(null)
    try {
      const { comment, inbox, target } = targetOf()
      const r = await invoke('leads.browser.draft', { target, profile, video: snapshot.video, comment, inbox })
      setDraft(r.draft)
    } catch (e) { setMessage({ tone: 'error', text: errMsg(e) }) } finally { setBusy('') }
  }
  async function fill() {
    if (!draft.trim()) return
    setBusy('fill'); setMessage(null)
    try {
      const r = await invoke('leads.browser.fill', { target: targetOf().target, text: draft.trim() })
      if (!r.result.ok) throw new Error(r.result.detail || `填入失败：${r.result.reason}`)
      setStats(r.stats)
      setMessage({ tone: 'ok', text: '已填入抖音输入框，请确认后在抖音里手动发送' })
    } catch (e) { setMessage({ tone: 'error', text: errMsg(e) }) } finally { setBusy('') }
  }
  async function importInbox() {
    setBusy('inbox')
    try {
      const r = await invoke('leads.browser.inbox')
      setMessage({ tone: 'ok', text: r.added ? `新增 ${r.added} 条浏览器互动线索` : '没有新的互动线索' })
    } catch (e) { setMessage({ tone: 'error', text: errMsg(e) }) } finally { setBusy('') }
  }
  async function diagnose() {
    setBusy('diagnose'); setMessage(null)
    try { setDiagnoseFile((await invoke('leads.browser.diagnose')).file) } catch (e) { setMessage({ tone: 'error', text: errMsg(e) }) } finally { setBusy('') }
  }

  const candidates: (Comment | InboxItem)[] = kind === 'reply' ? snapshot?.comments ?? [] : kind === 'dm' ? snapshot?.inbox ?? [] : []
  const canDraft = kind === 'comment' ? Boolean(snapshot?.video) : Boolean(selected)
  const showInbox = snapshot && (snapshot.kind === 'notice' || snapshot.kind === 'message' || snapshot.inbox.length > 0)

  return (
    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
      <div className="flex flex-wrap items-center gap-1.5">
        {snapshot
          ? <Chip tone={snapshot.loggedIn ? 'ok' : 'warn'} round>{snapshot.loggedIn ? '已识别登录' : '请扫码登录'}</Chip>
          : <Chip round>识别中…</Chip>}
        {snapshot?.captcha && <Chip tone="bad" round>出现验证码</Chip>}
        {stats && <span className="ml-auto text-[11px] text-sub">今日填入 {sum(stats.filled)} · 发送 {sum(stats.sent)}</span>}
      </div>

      <div className="rounded-xl bg-fill p-3">
        {snapshot?.video ? (
          <>
            <div className="line-clamp-2 text-xs text-ink-2">{snapshot.video.title}</div>
            <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-sub">
              <span>{snapshot.video.author}</span>
              {snapshot.video.ipLocation && <span className="flex items-center gap-1"><MapPin size={10} />{snapshot.video.ipLocation}</span>}
              {score && <b className={clsx('ml-auto', score.score >= 70 ? 'text-success' : score.score >= 40 ? 'text-warning' : 'text-sub')}>相关度 {score.score}</b>}
              {score?.sameCity && <Chip tone="ok">同城</Chip>}
            </div>
            {score?.reason && <div className="mt-1 text-[11px] leading-4 text-sub">{score.reason}</div>}
          </>
        ) : <div className="text-[11px] leading-5 text-sub">在抖音里打开一个视频，这里会显示相关度和同城判断。</div>}
      </div>

      <Segmented size="sm" value={kind} onChange={(v) => { setKind(v); setSelected(null); setDraft('') }} options={KIND_OPTIONS} />
      {kind !== 'comment' && (
        <div className="max-h-48 space-y-1.5 overflow-y-auto">
          {candidates.map((item, index) => (
            <button key={'cid' in item ? item.cid : `${item.userId}-${index}`} onClick={() => setSelected(item)}
              className={clsx('w-full rounded-xl border px-2.5 py-2 text-left text-xs', selected === item ? 'border-accent bg-accent/5' : 'border-line bg-fill')}>
              <b>{item.user}</b><span className="ml-2 text-sub">{item.text || ('type' in item ? item.type : '')}</span>
              {'ipLocation' in item && item.ipLocation && <span className="float-right text-sub">{item.ipLocation}</span>}
            </button>
          ))}
          {!candidates.length && <div className="text-[11px] text-sub">当前页面没有识别到可选的{kind === 'reply' ? '评论' : '互动用户'}。</div>}
        </div>
      )}

      <textarea rows={4} value={draft} onChange={(e) => setDraft(e.target.value)} className={clsx(inputCls, 'min-h-[96px] w-full resize-none')}
        placeholder={kind === 'comment' ? '点 AI 起草生成观点评论，也可直接输入' : '先选择目标再点 AI 起草，也可直接输入'} />
      <div className="grid grid-cols-2 gap-2">
        <Button size="sm" variant="ghost" onClick={makeDraft} disabled={!canDraft || !!busy}><Sparkles size={13} />{busy === 'draft' ? '起草中…' : 'AI 起草'}</Button>
        <Button size="sm" onClick={fill} disabled={!draft.trim() || !!busy}><Send size={13} />{busy === 'fill' ? '填入中…' : '填入'}</Button>
      </div>
      <div className="text-center text-[11px] text-sub">填入后需你在抖音里点击发送；评论里别留联系方式</div>
      {message && <Notice tone={message.tone}>{message.text}</Notice>}

      {showInbox && <Button size="sm" variant="ghost" className="w-full" onClick={importInbox} disabled={!!busy}><Inbox size={13} />同步互动到线索看板</Button>}
      <div className="border-t border-line pt-3">
        <Button size="sm" variant="quiet" className="w-full" onClick={diagnose} disabled={!!busy}><FileSearch size={13} />{busy === 'diagnose' ? '导出中…' : '导出页面结构'}</Button>
        {diagnoseFile && <div className="mt-1.5 break-all text-[11px] leading-4 text-sub select-text">已导出：{diagnoseFile}</div>}
      </div>
    </div>
  )
}
