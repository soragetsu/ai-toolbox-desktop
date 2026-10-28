import { useCallback, useEffect, useState } from 'react'
import { Check, Copy, ExternalLink, Loader2, Package, RefreshCw } from 'lucide-react'
import { Button, Chip, Notice } from './ui'
import type { ComponentStatus } from '../../../preload'

/**
 * 第三方渲染组件引导卡（ADR-003 §4.2.1）。Hypit 是第三方开源项目，不是我们的引擎：文案始终写「第三方渲染组件」+ 原名。
 * 红线：只复制 / 展示官方原话命令与官方页面；「让 Hela 安装」先弹确认框把命令全文与目标目录给用户看，点确认才执行；
 * 没有任何下载 / 静默安装路径（主进程 main/components.ts 也不提供）。
 *
 * variant='banner'：剪辑 / 复刻页顶部，已安装时不渲染；variant='settings'：设置页「组件」分区，常驻并显示版本与来源。
 */
export function ComponentGate({ id = 'hypit', variant = 'banner' }: { id?: ComponentStatus['id']; variant?: 'banner' | 'settings' }) {
  const [s, setS] = useState<ComponentStatus | null>(null)
  const [checking, setChecking] = useState(false)
  const [note, setNote] = useState('')
  const [err, setErr] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [installing, setInstalling] = useState(false)
  const [log, setLog] = useState('')
  const [logPath, setLogPath] = useState('')
  const [copied, setCopied] = useState(false)

  const api = window.toolbox.components
  const refresh = useCallback(async () => {
    setChecking(true); setErr('')
    try { setS((await api.status()).find((x) => x.id === id) ?? null) } catch (e: any) { setErr(String(e?.message ?? e)) } finally { setChecking(false) }
  }, [api, id])

  useEffect(() => {
    void refresh()
    return api.onChange((list) => { const x = list.find((c) => c.id === id); if (x) setS(x) })
  }, [api, id, refresh])

  const copy = async () => {
    setErr('')
    try { setNote((await api.copyCommand(id)).message) } catch (e: any) { setErr(String(e?.message ?? e)) }
  }
  const install = async () => {
    if (!s?.confirmToken) return
    setInstalling(true); setErr(''); setLog(''); setCopied(false)
    try {
      const r = await api.installOfficial(id, s.confirmToken)
      setLog(r.error ?? '')
      setLogPath(r.logPath ?? '')
      if (r.status) setS(r.status)
      else await refresh()
      if (!r.ok) setErr(r.rejected ? '确认已失效，请重新点「让 Hela 安装」' : r.timedOut ? '安装超时，已停止；日志已保留，可复制命令自己安装' : '安装没有成功，日志已保留；可复制命令自己安装或交给你的 agent')
      else if (r.status?.partial) setNote('命令行已装好；可选的 Agent 技能没装全（部分 agent 不支持全局安装属正常），不影响使用')
    } catch (e: any) {
      setErr(String(e?.message ?? e))
    } finally {
      setInstalling(false); setConfirming(false)
    }
  }

  if (!s) return variant === 'settings' && err ? <Notice tone="error">{err}</Notice> : null
  if (variant === 'banner' && s.installed) return null

  const title = `第三方渲染组件 ${s.name}`
  const stepMark = (id: string, required: boolean) => {
    const r = s.steps?.find((x) => x.id === id)
    if (!r) return <span className="text-[var(--ink-3)]">待执行</span>
    if (r.skipped) return <span className="text-[var(--ink-3)]">已跳过</span>
    if (r.ok) return <span className="text-success">✅ 完成</span>
    return required ? <span className="text-danger">❌ 失败（exitCode {r.exitCode ?? '—'}）</span> : <span className="text-[var(--ink-2)]">⚠️ 部分 agent 不支持全局安装，不影响使用</span>
  }
  const copyLogPath = async () => {
    try { await navigator.clipboard.writeText(logPath); setCopied(true) } catch { setErr('复制失败，请手动选中路径：' + logPath) }
  }
  return (
    <div data-testid={`component-gate-${id}`} className="mb-6 rounded-[var(--r-xl)] border border-line bg-[var(--bg-card)] p-4">
      <div className="flex items-start gap-3">
        <Package size={18} className="mt-0.5 shrink-0 text-[var(--ink-3)]" />
        <div className="min-w-0 flex-1">
          {s.installed ? (
            <div className="flex flex-wrap items-center gap-2 text-[14px] font-medium text-ink">
              {title} {s.version} <Chip tone="ok">已安装</Chip>
            </div>
          ) : (
            <div className="text-[14px] font-medium text-ink">需要{title} {s.recommended}（{s.sizeHint ?? '体积以官方为准'}，官方源）</div>
          )}
          <p className="mt-1 text-[12.5px] leading-[1.6] text-[var(--ink-3)]">
            {s.name} 是第三方开源项目，不随本应用分发，由你从官方安装。{s.installed
              ? `路径 ${s.path ?? '—'} · 安装方式 ${s.installedBy === 'hela-confirmed' ? '你确认后由 Hela 执行官方命令' : '自行安装（或交给你的 agent）'}`
              : '没装也能用：复刻会继续走内置管线。'}
          </p>
          {!s.installed && (
            <code className="mt-2 block select-all whitespace-pre-wrap break-all rounded-[10px] bg-[var(--bg-sunken)] px-3 py-2 text-[12.5px] text-ink" data-testid="component-gate-command">{s.installCommand}</code>
          )}
          {s.installSteps && s.installSteps.length > 1 && (!s.installed || s.partial) && (
            <ul className="mt-2 space-y-1 text-[12.5px]" data-testid="component-gate-steps">
              {s.installSteps.map((st) => (
                <li key={st.id} className="flex flex-wrap gap-x-2"><span className="text-ink">{st.label}</span>{stepMark(st.id, st.required)}</li>
              ))}
            </ul>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            {!s.installed && <Button size="sm" onClick={() => void copy()} data-testid="component-gate-copy"><Copy size={14} /> 复制安装命令</Button>}
            <Button size="sm" variant="ghost" onClick={() => void api.openOfficial(id)}><ExternalLink size={14} /> 打开官方页面</Button>
            {!s.installed && <Button size="sm" variant="ghost" disabled={installing || !s.confirmToken} onClick={() => setConfirming(true)} data-testid="component-gate-install">让 Hela 安装</Button>}
            <Button size="sm" variant="ghost" disabled={checking} onClick={() => void refresh()} data-testid="component-gate-recheck">
              {checking ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />} {s.installed ? '重新检测' : '已装好，重新检测'}
            </Button>
          </div>
          {note && !s.installed && <p className="mt-2 flex items-center gap-1 text-[12.5px] text-[var(--ink-2)]" role="status"><Check size={13} /> {note}</p>}
          {err && <p role="alert" className="mt-2 text-[12.5px] text-danger">{err}</p>}
          {log && <pre data-testid="component-gate-tail" className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap rounded-[10px] bg-[var(--bg-sunken)] p-2 text-[11.5px] text-[var(--ink-2)]">{log}</pre>}
          {logPath && (log || err) && (
            <Button size="sm" variant="ghost" className="mt-2" onClick={() => void copyLogPath()} data-testid="component-gate-copy-log">
              <Copy size={14} /> {copied ? '已复制日志路径' : '复制日志路径'}
            </Button>
          )}
        </div>
      </div>
      {confirming && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/30 p-4" onClick={() => !installing && setConfirming(false)}>
          <div role="dialog" aria-modal="true" aria-labelledby="component-confirm-title" data-testid="component-gate-confirm" onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[480px] rounded-[var(--r-xl)] bg-[var(--bg-card)] p-5 shadow-[var(--shadow-raise)]">
            <h3 id="component-confirm-title" className="text-[15px] font-semibold text-ink">确认执行官方安装命令？</h3>
            <p className="mt-2 text-[12.5px] leading-[1.6] text-[var(--ink-3)]">Hela 会在本机按顺序原样执行下面的命令（来自 {s.officialUrl}），不会改动或替换；安装文件由官方安装器从官方源获取。</p>
            <div className="mt-3 text-[12px] text-[var(--ink-3)]">命令</div>
            <code className="mt-1 block select-all whitespace-pre-wrap break-all rounded-[10px] bg-[var(--bg-sunken)] px-3 py-2 text-[12.5px] text-ink">{s.installCommand}</code>
            <div className="mt-3 text-[12px] text-[var(--ink-3)]">工作目录</div>
            <code className="mt-1 block break-all rounded-[10px] bg-[var(--bg-sunken)] px-3 py-2 text-[12.5px] text-ink">{s.targetDir}</code>
            <p className="mt-3 text-[12px] leading-[1.6] text-[var(--ink-3)]">-g 为全局安装，最终位置由官方安装器决定。输出会完整记录到 {s.targetDir} 下的 install-{s.id}.log。最长等待 10 分钟。</p>
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="ghost" disabled={installing} onClick={() => setConfirming(false)}>取消</Button>
              <Button disabled={installing} onClick={() => void install()} data-testid="component-gate-confirm-run">
                {installing ? <><Loader2 size={14} className="animate-spin" /> 安装中…</> : '确认执行'}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
