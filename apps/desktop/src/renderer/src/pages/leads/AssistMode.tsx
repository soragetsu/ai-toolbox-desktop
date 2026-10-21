import { useEffect, useState } from 'react'
import { Bot, PanelRight, Save } from 'lucide-react'
import clsx from 'clsx'
import { Button, Card, Chip, Notice, inputCls } from '../../components/ui'
import { errMsg } from '../../lib/account'
import { OpenWorkbenchButton, invoke, sum, useWorkbench, type DraftKind, type Profile, type Snapshot, type Stats } from './workbench'

const KIND_LABEL: Record<DraftKind, string> = { comment: '观点评论', reply: '意向回复', dm: '互动私信' }

/** 获客 B 档控制页：抖音在独立的「抖音工作台」窗口里，起草 / 填入在窗口旁的悬浮助手面板 */
export function AssistMode() {
  const workbench = useWorkbench()
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [profile, setProfile] = useState<Profile>({ industry: '', keywords: [] })
  const [keywordText, setKeywordText] = useState('')
  const [stats, setStats] = useState<Stats | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ tone: 'ok' | 'error' | 'warn'; text: string } | null>(null)
  const fail = (e: unknown) => setMessage({ tone: 'error', text: errMsg(e) })

  useEffect(() => {
    invoke('leads.browser.stats').then((r) => {
      setStats(r.stats)
      setProfile(r.profile)
      setKeywordText((r.profile.keywords ?? []).join('、'))
    }).catch(fail)
  }, [])
  // 登录 / 验证码状态与今日计数（填入在悬浮面板里发生）
  useEffect(() => {
    if (!workbench.open) { setSnapshot(null); return }
    const poll = async () => {
      invoke('leads.browser.stats').then((r) => setStats(r.stats)).catch(() => {})
      try { setSnapshot((await invoke('leads.browser.extract')).snapshot) } catch {}
    }
    void poll()
    const timer = setInterval(() => void poll(), 3000)
    return () => clearInterval(timer)
  }, [workbench.open])

  async function saveProfile() {
    setBusy(true)
    try {
      const next = { ...profile, keywords: keywordText.split(/[、,，\s]+/).map((x) => x.trim()).filter(Boolean) }
      const r = await invoke('leads.browser.profile', { profile: next })
      setProfile(r.profile)
      setMessage({ tone: 'ok', text: '商户画像已保存' })
    } catch (e) { fail(e) } finally { setBusy(false) }
  }

  return (
    <div className="space-y-4">
      <Card hover={false} className="p-5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold text-ink">抖音工作台</span>
          <Chip tone={workbench.open ? 'ok' : 'mid'} round>{workbench.open ? '已打开' : '未打开'}</Chip>
          {snapshot && <Chip tone={snapshot.loggedIn ? 'ok' : 'warn'} round>{snapshot.loggedIn ? '已识别登录' : '请扫码登录'}</Chip>}
          {snapshot?.captcha && <Chip tone="bad" round>出现验证码</Chip>}
          <div className="ml-auto flex gap-2">
            {workbench.open && <Button variant="ghost" onClick={() => invoke('leads.browser.close').catch(fail)}>关闭工作台</Button>}
            <OpenWorkbenchButton open={workbench.open} onError={fail} />
          </div>
        </div>
        <div className="mt-3 flex items-start gap-2 rounded-xl bg-fill p-3 text-xs leading-5 text-sub">
          <PanelRight size={14} className="mt-[3px] shrink-0" />
          <span>
            抖音在独立窗口里打开，获客助手面板悬浮在窗口右侧：识别当前视频与评论、AI 起草、填入输入框。
            拖动面板标题可脱离，一键贴回；也可收起成小圆点。登录状态只保存在本机独立分区，不会上传到服务器。
            内容由你在抖音里确认发送；评论里别留联系方式。
          </span>
        </div>
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        <Card hover={false} className="p-4">
          <div className="mb-3 flex items-center gap-2 text-sm font-semibold"><Bot size={15} />商户画像</div>
          <input className={inputCls} value={profile.industry} onChange={(e) => setProfile({ ...profile, industry: e.target.value })} placeholder="行业，如：防盗窗" />
          <input className={clsx(inputCls, 'mt-2')} value={keywordText} onChange={(e) => setKeywordText(e.target.value)} placeholder="关键词，用逗号分隔" />
          <input className={clsx(inputCls, 'mt-2')} value={profile.city ?? ''} onChange={(e) => setProfile({ ...profile, city: e.target.value })} placeholder="城市，如：杭州" />
          <Button size="sm" variant="ghost" className="mt-3 w-full" onClick={saveProfile} disabled={busy}><Save size={13} />保存画像</Button>
          <div className="mt-2 text-[11px] text-sub">相关度打分和 AI 起草都按这里的行业、关键词和城市</div>
        </Card>

        <Card hover={false} className="p-4">
          <div className="flex items-center justify-between text-sm font-semibold"><span>今日统计</span>{stats && <span className="text-xs font-normal text-sub">填入 {sum(stats.filled)} 次</span>}</div>
          {stats ? (
            <div className="mt-3 space-y-2 text-xs">
              {(['comment', 'reply', 'dm'] as const).map((k) => (
                <div key={k} className="flex items-center justify-between rounded-xl bg-fill px-3 py-2">
                  <span className="text-sub">{KIND_LABEL[k]}</span>
                  <span className="tabular-nums text-ink-2">填入 {stats.filled[k]} · 发送 {stats.sent[k]}</span>
                </div>
              ))}
              {stats.failures > 0 && <div className="text-sub">今日失败 {stats.failures} 次</div>}
            </div>
          ) : <div className="mt-3 text-xs text-sub">加载中…</div>}
        </Card>
      </div>
      {message && <Notice tone={message.tone}>{message.text}</Notice>}
    </div>
  )
}
