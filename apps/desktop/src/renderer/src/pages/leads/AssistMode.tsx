import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Bot, Inbox, MapPin, MessageCircle, RefreshCw, Save, Send, Sparkles } from 'lucide-react'
import clsx from 'clsx'
import { Button, Card, Chip, EmptyState, Notice, inputCls } from '../../components/ui'
import { errMsg } from '../../lib/account'

type DraftKind = 'comment' | 'reply' | 'dm'
type Profile = { industry: string; keywords: string[]; city?: string }
type Comment = { cid: string; user: string; userId?: string; text: string; ipLocation?: string }
type InboxItem = { type: string; user: string; userId?: string; text?: string; awemeId?: string }
type Snapshot = {
  kind: string; url: string; loggedIn: boolean; captcha: boolean; rulesVersion: string
  video?: { awemeId: string; title: string; author: string; ipLocation?: string; hashtags: string[]; url: string }
  comments: Comment[]; inbox: InboxItem[]
}
type Stats = { filled: Record<DraftKind, number>; sent: Record<DraftKind, number>; failures: number }

const invoke = (name: string, input: unknown = {}) => window.toolbox.tools.invoke(name, input) as Promise<any>

export function AssistMode() {
  const browserSlot = useRef<HTMLDivElement>(null)
  const [opened, setOpened] = useState(false)
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [profile, setProfile] = useState<Profile>({ industry: '', keywords: [] })
  const [keywordText, setKeywordText] = useState('')
  const [stats, setStats] = useState<Stats | null>(null)
  const [score, setScore] = useState<{ score: number; sameCity: boolean; reason: string } | null>(null)
  const [selected, setSelected] = useState<Comment | InboxItem | null>(null)
  const [kind, setKind] = useState<DraftKind>('comment')
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState<{ tone: 'ok' | 'error' | 'warn'; text: string } | null>(null)

  const setBounds = useCallback(() => {
    const element = browserSlot.current
    if (!element || !opened) return
    const rect = element.getBoundingClientRect()
    const visible = rect.bottom > 0 && rect.top < innerHeight && rect.right > 0 && rect.left < innerWidth
    void window.toolbox.douyinView.setBounds(visible
      ? { x: rect.left, y: rect.top, width: rect.width, height: rect.height }
      : { x: 0, y: 0, width: 0, height: 0 })
  }, [opened])

  useEffect(() => {
    invoke('leads.browser.stats').then((r) => {
      setStats(r.stats)
      setProfile(r.profile)
      setKeywordText((r.profile.keywords ?? []).join('、'))
    }).catch((e) => setMessage({ tone: 'error', text: errMsg(e) }))
  }, [])
  useEffect(() => {
    if (!opened) return
    setBounds()
    const observer = new ResizeObserver(setBounds)
    if (browserSlot.current) observer.observe(browserSlot.current)
    window.addEventListener('resize', setBounds)
    window.addEventListener('scroll', setBounds, true)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', setBounds)
      window.removeEventListener('scroll', setBounds, true)
    }
  }, [opened, setBounds])
  useEffect(() => () => {
    void window.toolbox.douyinView.setBounds({ x: 0, y: 0, width: 0, height: 0 })
    void invoke('leads.browser.close').catch(() => {})
  }, [])
  useEffect(() => {
    if (!opened) return
    const timer = setInterval(() => void refresh(true), 1800)
    return () => clearInterval(timer)
  }, [opened, profile])

  async function open() {
    setBusy('open'); setMessage(null)
    try {
      await invoke('leads.browser.open')
      setOpened(true)
      requestAnimationFrame(setBounds)
    } catch (e) { setMessage({ tone: 'error', text: errMsg(e) }) } finally { setBusy('') }
  }
  async function close() {
    await invoke('leads.browser.close').catch(() => {})
    setOpened(false); setSnapshot(null)
  }
  async function refresh(silent = false) {
    if (!silent) setBusy('refresh')
    try {
      const next = (await invoke('leads.browser.extract')).snapshot as Snapshot
      setSnapshot(next)
      if (next.video) {
        const r = await invoke('leads.browser.score', { video: next.video, profile })
        setScore(r.result)
      } else setScore(null)
    } catch (e) {
      if (!silent) setMessage({ tone: 'error', text: errMsg(e) })
    } finally { if (!silent) setBusy('') }
  }
  async function saveProfile() {
    setBusy('profile')
    try {
      const next = { ...profile, keywords: keywordText.split(/[、,，\s]+/).map((x) => x.trim()).filter(Boolean) }
      const r = await invoke('leads.browser.profile', { profile: next })
      setProfile(r.profile)
      setMessage({ tone: 'ok', text: '商户画像已保存' })
      if (snapshot?.video) setScore((await invoke('leads.browser.score', { video: snapshot.video, profile: r.profile })).result)
    } catch (e) { setMessage({ tone: 'error', text: errMsg(e) }) } finally { setBusy('') }
  }
  async function makeDraft() {
    if (!snapshot) return
    setBusy('draft'); setMessage(null)
    try {
      const comment = kind === 'reply' ? selected as Comment : undefined
      const inbox = kind === 'dm' ? selected as InboxItem : undefined
      const target = {
        kind,
        awemeId: snapshot.video?.awemeId ?? inbox?.awemeId,
        cid: comment?.cid,
        userId: comment?.userId ?? inbox?.userId,
      }
      const r = await invoke('leads.browser.draft', { target, profile, video: snapshot.video, comment, inbox })
      setDraft(r.draft)
    } catch (e) { setMessage({ tone: 'error', text: errMsg(e) }) } finally { setBusy('') }
  }
  async function fill() {
    if (!draft.trim()) return
    const comment = kind === 'reply' ? selected as Comment : undefined
    const inbox = kind === 'dm' ? selected as InboxItem : undefined
    setBusy('fill')
    try {
      const r = await invoke('leads.browser.fill', {
        target: { kind, awemeId: snapshot?.video?.awemeId ?? inbox?.awemeId, cid: comment?.cid, userId: comment?.userId ?? inbox?.userId },
        text: draft.trim(),
      })
      if (!r.result.ok) throw new Error(r.result.detail || `填入失败：${r.result.reason}`)
      setStats(r.stats)
      setMessage({ tone: 'ok', text: '已填入抖音输入框，请在浏览器中确认后手动发送' })
    } catch (e) { setMessage({ tone: 'error', text: errMsg(e) }) } finally { setBusy('') }
  }
  async function importInbox() {
    setBusy('inbox')
    try {
      const r = await invoke('leads.browser.inbox')
      setMessage({ tone: 'ok', text: r.added ? `新增 ${r.added} 条浏览器互动线索` : '没有新的互动线索' })
    } catch (e) { setMessage({ tone: 'error', text: errMsg(e) }) } finally { setBusy('') }
  }

  const candidates = kind === 'reply' ? snapshot?.comments ?? [] : kind === 'dm' ? snapshot?.inbox ?? [] : []
  const canDraft = Boolean(snapshot?.video || selected)
  const tasks = useMemo(() => stats ? stats.filled.comment + stats.filled.reply + stats.filled.dm : 0, [stats])

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-[minmax(0,1fr)_320px] gap-4">
        <Card hover={false} className="p-4">
          <div className="mb-3 flex items-center gap-2">
            <span className="text-sm font-semibold text-ink">内置抖音浏览器</span>
            {snapshot && <Chip tone={snapshot.loggedIn ? 'ok' : 'warn'} round>{snapshot.loggedIn ? '已识别登录' : '请扫码登录'}</Chip>}
            {snapshot?.captcha && <Chip tone="bad" round>出现验证码</Chip>}
            <div className="ml-auto flex gap-2">
              {opened && <Button size="sm" variant="ghost" onClick={() => refresh()} disabled={!!busy}><RefreshCw size={13} className={busy === 'refresh' ? 'animate-spin' : ''} />识别当前页</Button>}
              <Button size="sm" onClick={opened ? close : open} disabled={busy === 'open'}>{opened ? '关闭浏览器' : '打开抖音'}</Button>
            </div>
          </div>
          <div ref={browserSlot} className="h-[470px] overflow-hidden rounded-[16px] border border-line bg-[#111]">
            {!opened && <EmptyState className="h-full rounded-none bg-transparent" icon={<MessageCircle size={20} />} title="抖音浏览器尚未打开" desc="登录状态只保存在本机独立分区，不会上传到服务器。" action={<Button onClick={open}>打开并扫码登录</Button>} />}
          </div>
          <div className="mt-2 text-center text-[11px] text-sub">内容由你确认发送；评论里别留联系方式</div>
        </Card>

        <div className="space-y-4">
          <Card hover={false} className="p-4">
            <div className="mb-3 flex items-center gap-2 text-sm font-semibold"><Bot size={15} />商户画像</div>
            <input className={inputCls} value={profile.industry} onChange={(e) => setProfile({ ...profile, industry: e.target.value })} placeholder="行业，如：防盗窗" />
            <input className={clsx(inputCls, 'mt-2')} value={keywordText} onChange={(e) => setKeywordText(e.target.value)} placeholder="关键词，用逗号分隔" />
            <input className={clsx(inputCls, 'mt-2')} value={profile.city ?? ''} onChange={(e) => setProfile({ ...profile, city: e.target.value })} placeholder="城市，如：杭州" />
            <Button size="sm" variant="ghost" className="mt-3 w-full" onClick={saveProfile} disabled={busy === 'profile'}><Save size={13} />保存画像</Button>
          </Card>

          <Card hover={false} className="p-4">
            <div className="flex items-center justify-between text-sm font-semibold"><span>当前视频</span><span className="text-xs font-normal text-sub">今日填入 {tasks} 次</span></div>
            {snapshot?.video ? (
              <>
                <div className="mt-3 line-clamp-3 text-sm text-ink-2">{snapshot.video.title}</div>
                <div className="mt-2 flex flex-wrap gap-2 text-xs text-sub">
                  <span>{snapshot.video.author}</span>
                  {snapshot.video.ipLocation && <span className="flex items-center gap-1"><MapPin size={11} />{snapshot.video.ipLocation}</span>}
                </div>
                {score && <div className="mt-3 rounded-xl bg-fill p-3"><div className="flex items-center justify-between"><b className={score.score >= 70 ? 'text-success' : score.score >= 40 ? 'text-warning' : 'text-sub'}>{score.score} 分</b>{score.sameCity && <Chip tone="ok">同城</Chip>}</div><div className="mt-1 text-xs text-sub">{score.reason}</div></div>}
              </>
            ) : <div className="mt-3 text-xs leading-5 text-sub">打开一个视频后会显示相关度、同城判断和评论意向。</div>}
          </Card>
          {snapshot && (snapshot.kind === 'notice' || snapshot.kind === 'message' || snapshot.inbox.length > 0) && (
            <Button variant="ghost" className="w-full" onClick={importInbox} disabled={busy === 'inbox'}><Inbox size={14} />同步互动到线索看板</Button>
          )}
        </div>
      </div>

      <Card hover={false} className="p-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="mr-2 text-sm font-semibold">AI 起草</span>
          {(['comment', 'reply', 'dm'] as const).map((value) => (
            <button key={value} onClick={() => { setKind(value); setSelected(null); setDraft('') }}
              className={clsx('rounded-full px-3 py-1.5 text-xs', kind === value ? 'bg-primary text-on-primary' : 'bg-fill text-sub')}>
              {value === 'comment' ? '观点评论' : value === 'reply' ? '意向回复' : '互动私信'}
            </button>
          ))}
        </div>
        {kind !== 'comment' && (
          <div className="mt-3 max-h-40 space-y-2 overflow-y-auto">
            {candidates.map((item: any, index) => (
              <button key={item.cid ?? `${item.userId}-${index}`} onClick={() => setSelected(item)}
                className={clsx('w-full rounded-xl border p-3 text-left text-xs', selected === item ? 'border-accent bg-accent/5' : 'border-line bg-fill')}>
                <b>{item.user}</b><span className="ml-2 text-sub">{item.text || item.type}</span>{item.ipLocation && <span className="float-right text-sub">{item.ipLocation}</span>}
              </button>
            ))}
            {!candidates.length && <div className="text-xs text-sub">当前页面没有识别到可选的{kind === 'reply' ? '评论' : '互动用户'}。</div>}
          </div>
        )}
        <div className="mt-3 flex gap-3">
          <textarea rows={3} value={draft} onChange={(e) => setDraft(e.target.value)} className={clsx(inputCls, 'min-h-[84px] flex-1 resize-none')} placeholder="先选择目标并点击 AI 起草，也可直接输入；填入后仍需你在抖音里点击发送。" />
          <div className="flex w-32 flex-col gap-2">
            <Button variant="ghost" onClick={makeDraft} disabled={!canDraft || !!busy}><Sparkles size={14} />{busy === 'draft' ? '起草中…' : 'AI 起草'}</Button>
            <Button onClick={fill} disabled={!draft.trim() || !!busy}><Send size={14} />{busy === 'fill' ? '填入中…' : '填入'}</Button>
          </div>
        </div>
        {message && <Notice tone={message.tone} className="mt-3">{message.text}</Notice>}
      </Card>
    </div>
  )
}