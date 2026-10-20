import { useEffect, useState } from 'react'
import { Loader2, PlugZap, WifiOff } from 'lucide-react'
import { Button, StatusDot, inputCls } from './ui'
import { errMsg, useAccount } from '../lib/account'

type Check = { state: 'busy' | 'ok' | 'error'; error?: string }

/**
 * 登录页底部：云端服务地址（可直接修改并测试连接）+「离线体验」入口。
 * 连不上服务器时给出明确提示，引导进入离线体验模式测试本地功能。
 * 只负责功能与结构，样式沿用 ui.tsx 的通用组件，方便后续统一重做。
 * recheck 变化时（例如登录失败）重新检测一次连接。
 */
export function ServerConnect({ recheck }: { recheck?: unknown }) {
  const { enterOffline } = useAccount()
  const [url, setUrl] = useState('')
  const [editing, setEditing] = useState(false)
  const [check, setCheck] = useState<Check>({ state: 'busy' })
  const [entering, setEntering] = useState(false)
  const [offlineErr, setOfflineErr] = useState('')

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

  async function goOffline() {
    setEntering(true); setOfflineErr('')
    try { await enterOffline() } catch (e) { setOfflineErr(errMsg(e)) } finally { setEntering(false) }
  }

  return (
    <div className="mt-4 space-y-2 text-xs text-zinc-400" data-testid="server-connect">
      <div className="flex items-center gap-2">
        <StatusDot tone={check.state === 'ok' ? 'ok' : check.state === 'error' ? 'error' : 'busy'} />
        <span className="min-w-0 flex-1 truncate">
          云端服务 {url || '未配置'}：{check.state === 'busy' ? '检测中…' : check.state === 'ok' ? '已连接' : '无法连接'}
        </span>
        <button type="button" className="shrink-0 text-zinc-300 hover:text-white" onClick={() => setEditing((v) => !v)}>{editing ? '取消' : '修改地址'}</button>
      </div>

      {editing && (
        <div className="flex gap-2">
          <input className={inputCls} value={url} spellCheck={false} placeholder="http://127.0.0.1:8787" onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void saveAndTest() } }} />
          <Button type="button" variant="ghost" className="shrink-0" disabled={check.state === 'busy'} onClick={saveAndTest}>
            {check.state === 'busy' ? <Loader2 size={14} className="animate-spin" /> : <PlugZap size={14} />}测试连接
          </Button>
        </div>
      )}

      {check.state === 'error' && (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-amber-200">
          无法连接云端服务{check.error ? `（${check.error}）` : ''}，暂时无法登录。没有部署服务器时，可以先「离线体验」本地功能（本地 ComfyUI 生图、FFmpeg 剪辑、客服知识库）。
        </div>
      )}

      <Button type="button" variant="ghost" className="w-full" disabled={entering} onClick={goOffline} data-testid="enter-offline">
        {entering ? <Loader2 size={14} className="animate-spin" /> : <WifiOff size={14} />}离线体验（跳过登录）
      </Button>
      {offlineErr && <div className="text-red-400">{offlineErr}</div>}
    </div>
  )
}
