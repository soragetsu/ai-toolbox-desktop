import { useEffect, useState } from 'react'
import { SHELL_RISK_TEXT } from '@toolbox/office'
import { Button, Notice, Switch } from '../ui'
import { SettingRow, SettingsGroup, SettingsSection } from './layout'

/**
 * 设置 · 命令行能力（creative.shell，默认关闭）。
 * 打开要在确认框里再确认一次风险；关闭一键生效。只经 window.toolbox.creative（主进程专用 IPC），不走 settings.set。
 */
export function ShellSettingsSection() {
  const [enabled, setEnabled] = useState<boolean | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  useEffect(() => {
    const api = window.toolbox.creative
    api.getShell().then((s) => setEnabled(s.enabled)).catch(() => setEnabled(false))
    return api.onShellChange((s) => setEnabled(s.enabled))
  }, [])

  const apply = async (on: boolean) => {
    setBusy(true); setErr('')
    try { setEnabled((await window.toolbox.creative.setShell(on)).enabled) } catch (e: any) { setErr(String(e?.message ?? e)) } finally { setBusy(false); setConfirming(false) }
  }

  return (
    <SettingsSection title="命令行能力" desc="让创作类员工在任务工作区里执行命令（Windows 为 pwsh）。默认关闭。" testId="settings-shell">
      <SettingsGroup>
        <SettingRow title="允许员工执行命令"
          desc="关闭时员工照样能在本任务工作区里读写文件、生成和渲染素材；需要命令时会先在任务里弹卡问你，也可以只对那一个任务开启。切换后在员工空闲时生效。"
          control={<Switch checked={enabled === true} disabled={enabled === null || busy} label="允许员工执行命令"
            onChange={(v) => (v ? setConfirming(true) : void apply(false))} />}>
          <ul className="list-disc space-y-1 pl-5 text-[13px] leading-[1.6] text-[var(--ink-2)]" data-testid="settings-shell-risk">
            <li>批准后，一条命令可以读取你电脑上你能读取的任何文件，并且可以访问网络。</li>
            <li>AI 读到的视频、网页、上传文件里如果藏有恶意内容，可能会试图诱导它提出危险命令。</li>
            <li>开启后每条命令仍要你逐条批准，审批卡会显示完整命令。</li>
            <li>没有需要时建议保持关闭。</li>
          </ul>
          {err && <p role="alert" className="mt-2 text-[12.5px] text-danger">{err}</p>}
        </SettingRow>
      </SettingsGroup>
      {confirming && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/30 p-4" onClick={() => !busy && setConfirming(false)}>
          <div role="dialog" aria-modal="true" aria-labelledby="shell-confirm-title" data-testid="settings-shell-confirm" onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[440px] rounded-[var(--r-xl)] bg-[var(--bg-card)] p-5 shadow-[var(--shadow-raise)]">
            <h3 id="shell-confirm-title" className="text-[15px] font-semibold text-ink">确认开启命令行能力？</h3>
            <Notice tone="warn" className="mt-3">{SHELL_RISK_TEXT}</Notice>
            <p className="mt-3 text-[12.5px] leading-[1.6] text-[var(--ink-3)]">开启后对所有任务、所有勾了「执行命令」的员工生效，可以随时在这里关闭。</p>
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="ghost" disabled={busy} onClick={() => setConfirming(false)}>取消</Button>
              <Button disabled={busy} onClick={() => void apply(true)} data-testid="settings-shell-confirm-on">我了解风险，开启</Button>
            </div>
          </div>
        </div>
      )}
    </SettingsSection>
  )
}
