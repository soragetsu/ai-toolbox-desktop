import { useEffect, useState } from 'react'
import { Button, Notice, Switch } from '../ui'
import { SettingRow, SettingsGroup, SettingsSection } from './layout'

/**
 * 设置 · 完全权限（settings['creative.fullAccess']，默认关闭）。
 * 打开后办公室的全部审批都跳过：扣积分类、对外发送类（抖音 / 客服回复 / 取片）、命令行类。
 * 打开要在确认框里再确认一次；关闭一键生效。只经 window.toolbox.creative（主进程专用 IPC），不走 settings.set。
 */
export function FullAccessSettingsSection() {
  const [enabled, setEnabled] = useState<boolean | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  useEffect(() => {
    const api = window.toolbox.creative
    api.getFullAccess().then((s) => setEnabled(s.enabled)).catch(() => setEnabled(false))
    return api.onFullAccessChange((s) => setEnabled(s.enabled))
  }, [])

  const apply = async (on: boolean) => {
    setBusy(true); setErr('')
    try { setEnabled((await window.toolbox.creative.setFullAccess(on)).enabled) } catch (e: any) { setErr(String(e?.message ?? e)) } finally { setBusy(false); setConfirming(false) }
  }

  return (
    <SettingsSection title="完全权限" desc="跳过办公室的全部审批，让员工直接干活。默认关闭。" testId="settings-full-access">
      <SettingsGroup>
        <SettingRow title="完全权限模式"
          desc="开启后，员工执行命令、对外发送（抖音 / 客服回复 / 取片）、扣积分类操作都不再弹审批卡，直接执行。自己调试时省事；面向客户的版本请保持关闭。切换立即生效，不用重启。"
          control={<Switch checked={enabled === true} disabled={enabled === null || busy} label="完全权限模式"
            onChange={(v) => (v ? setConfirming(true) : void apply(false))} />}>
          <ul className="list-disc space-y-1 pl-5 text-[13px] leading-[1.6] text-[var(--ink-2)]" data-testid="settings-full-access-risk">
            <li>AI 写的命令会在你的电脑上直接执行，不再逐条确认。</li>
            <li>对外发送会立刻发出去（抖音评论 / 私信 / 客服回复），发出去就收不回来。</li>
            <li>扣积分类审批一并跳过（免费模式下本来就不扣积分）。</li>
            <li>没有需要时请关闭；它不改「命令行能力」和「自定义动效层」两个开关，只跳过确认。</li>
          </ul>
          {err && <p role="alert" className="mt-2 text-[12.5px] text-danger">{err}</p>}
        </SettingRow>
      </SettingsGroup>
      {confirming && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/30 p-4" onClick={() => !busy && setConfirming(false)}>
          <div role="dialog" aria-modal="true" aria-labelledby="full-access-confirm-title" data-testid="settings-full-access-confirm" onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[440px] rounded-[var(--r-xl)] bg-[var(--bg-card)] p-5 shadow-[var(--shadow-raise)]">
            <h3 id="full-access-confirm-title" className="text-[15px] font-semibold text-ink">确认开启完全权限模式？</h3>
            <Notice tone="warn" className="mt-3">
              开启后所有办公室任务都不再询问你：命令直接执行、对外内容直接发送、付费操作直接进行。这是给本机调试用的开关，别在面向用户的版本里打开。
            </Notice>
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="ghost" disabled={busy} onClick={() => setConfirming(false)}>取消</Button>
              <Button disabled={busy} onClick={() => void apply(true)} data-testid="settings-full-access-confirm-on">我了解风险，开启</Button>
            </div>
          </div>
        </div>
      )}
    </SettingsSection>
  )
}
