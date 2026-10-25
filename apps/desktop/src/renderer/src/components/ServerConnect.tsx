import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import clsx from 'clsx'
import { errMsg } from '../lib/account'

type Check = { state: 'busy' | 'ok' | 'error'; error?: string }

/**
 * 登录页底部的云端服务状态行（UI-REVAMP-PLAN §4.6）：6px 状态点 + 灰字 + 「修改地址」，
 * 地址可直接修改并测试连接；连不上时提示可先离线体验（入口在登录卡片里）。
 * recheck 变化时（例如登录失败）重新检测一次连接；onState 把检测结果交给登录页。
 */
export function ServerConnect({ recheck, onState }: { recheck?: unknown; onState?: (state: Check['state']) => void }) {
  const [url, setUrl] = useState('')
  const [editing, setEditing] = useState(false)
  const [check, setCheckRaw] = useState<Check>({ state: 'busy' })
  const setCheck = (c: Check) => { setCheckRaw(c); onState?.(c.state) }

  async function test(target = url) {
    setCheck({ state: 'busy' })
    try {
      const r = await window.toolbox.settings.testCloud(target || undefined)
      setCheck(r.ok ? { state: 'ok' } : { state: 'error', error: r.error })
    } catch (e) {
      setCheck({ state: 'error', error: errMsg(e) })
    }
  }

  useEffect(() => {
    window.toolbox.settings.get().then((s) => { setUrl(s.cloudUrl); void test(s.cloudUrl) }).catch(() => setCheck({ state: 'error', error: '读取设置失败' }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recheck])

  /** 保存地址（主进程会规整：去掉末尾斜杠、空值恢复默认）后测试 */
  async function saveAndTest() {
    const s = await window.toolbox.settings.set({ cloudUrl: url })
    setUrl(s.cloudUrl)
    setEditing(false)
    await test(s.cloudUrl)
  }

  const dot = check.state === 'ok' ? 'var(--dot-ok)' : check.state === 'error' ? 'rgb(var(--c-danger))' : 'var(--dot-idle)'
  return (
    <div className="w-full max-w-[400px] text-[13px] text-[var(--ink-3)]" data-testid="server-connect">
      <div className="flex items-center justify-center gap-2">
        <span className={clsx('h-1.5 w-1.5 shrink-0 rounded-full', check.state === 'busy' && 'animate-pulse')} style={{ background: dot }} />
        <span className="min-w-0 truncate">
          云端服务 {url || '未配置'} {check.state === 'busy' ? '检测中…' : check.state === 'ok' ? '已连接' : '无法连接'}
        </span>
        <span aria-hidden>·</span>
        <button type="button" className="shrink-0 font-medium text-[var(--ink-2)] underline-offset-4 transition hover:text-ink hover:underline" onClick={() => setEditing((v) => !v)}>{editing ? '取消' : '修改地址'}</button>
      </div>

      {editing && (
        <div className="mt-3 flex gap-2">
          <input className="field h-9 !py-0" value={url} spellCheck={false} placeholder="http://127.0.0.1:8787" aria-label="云端服务地址" autoFocus onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void saveAndTest() } }} />
          <button type="button" className="flex h-9 shrink-0 items-center gap-1.5 rounded-[10px] bg-[var(--bg-sunken)] px-3 text-[13px] font-medium text-[var(--ink-2)] transition hover:bg-[var(--bg-hover)] disabled:opacity-50" disabled={check.state === 'busy'} onClick={saveAndTest}>
            {check.state === 'busy' && <Loader2 size={13} className="animate-spin" />}测试连接
          </button>
        </div>
      )}

      {check.state === 'error' && (
        <p className="mt-2 text-center text-[12px] leading-[1.6] text-[var(--ink-4)]" data-testid="server-error">
          {check.error ? `${check.error}。` : ''}暂时无法登录；没有部署服务器时，可以先「离线体验」本地功能。
        </p>
      )}
    </div>
  )
}
