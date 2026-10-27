import { useEffect, useState } from 'react'
import { Button, Notice, Switch } from '../ui'
import { SettingRow, SettingsGroup, SettingsSection } from './layout'

export const CUSTOM_LAYER_RISK_TEXT = '运行 AI 编写的动画代码，在隔离的渲染窗口中执行；隔离仅部分验证（未在真机 Electron 上完整验证）；面向客户的版本请保持关闭，直到验证完成。'

/**
 * 设置 · 自定义动效层（creative.customLayer；开发版默认开，打包版默认关）。
 * 打开要在确认框里再确认一次风险；关闭一键生效。只经 window.toolbox.creative（主进程专用 IPC），不走 settings.set。
 */
export function CustomLayerSettingsSection() {
  const [state, setState] = useState<{ enabled: boolean; isDefault: boolean; packaged: boolean } | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState('')

  useEffect(() => {
    const api = window.toolbox.creative
    api.getCustomLayer().then(setState).catch(() => setState({ enabled: false, isDefault: true, packaged: true }))
    return api.onCustomLayerChange(setState)
  }, [])

  const apply = async (on: boolean) => {
    setBusy(true); setErr('')
    try { setState(await window.toolbox.creative.setCustomLayer(on)) } catch (e: any) { setErr(String(e?.message ?? e)) } finally { setBusy(false); setConfirming(false) }
  }

  return (
    <SettingsSection title="自定义动效层" desc="让员工用自己写的 HTML/JS 动画做数据图表、小动效和片内界面，渲成透明层叠进成片。" testId="settings-custom-layer">
      <SettingsGroup>
        <SettingRow title="允许自定义动效层"
          desc={state?.isDefault ? `当前为默认值（${state.packaged ? '打包版默认关闭' : '开发版默认开启'}）。关闭时 render.preview、自定义层出片和示例安装都不可用，复刻出片会跳过自定义事件并给出告警。` : '关闭时 render.preview、自定义层出片和示例安装都不可用，复刻出片会跳过自定义事件并给出告警。'}
          control={<Switch checked={state?.enabled === true} disabled={state === null || busy} label="允许自定义动效层"
            onChange={(v) => (v ? setConfirming(true) : void apply(false))} />}>
          <ul className="list-disc space-y-1 pl-5 text-[13px] leading-[1.6] text-[var(--ink-2)]" data-testid="settings-custom-layer-risk">
            <li>运行 AI 编写的动画代码，在隔离的渲染窗口中执行。</li>
            <li>隔离仅部分验证（未在真机 Electron 上完整验证）。</li>
            <li>面向客户的版本请保持关闭，直到验证完成。</li>
          </ul>
          {err && <p role="alert" className="mt-2 text-[12.5px] text-danger">{err}</p>}
        </SettingRow>
      </SettingsGroup>
      {confirming && (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/30 p-4" onClick={() => !busy && setConfirming(false)}>
          <div role="dialog" aria-modal="true" aria-labelledby="cl-confirm-title" data-testid="settings-custom-layer-confirm" onClick={(e) => e.stopPropagation()}
            className="w-full max-w-[440px] rounded-[var(--r-xl)] bg-[var(--bg-card)] p-5 shadow-[var(--shadow-raise)]">
            <h3 id="cl-confirm-title" className="text-[15px] font-semibold text-ink">确认开启自定义动效层？</h3>
            <Notice tone="warn" className="mt-3">{CUSTOM_LAYER_RISK_TEXT}</Notice>
            <p className="mt-3 text-[12.5px] leading-[1.6] text-[var(--ink-3)]">可以随时在这里关闭，关闭立即生效。</p>
            <div className="mt-4 flex justify-end gap-2">
              <Button variant="ghost" disabled={busy} onClick={() => setConfirming(false)}>取消</Button>
              <Button disabled={busy} onClick={() => void apply(true)} data-testid="settings-custom-layer-confirm-on">我了解风险，开启</Button>
            </div>
          </div>
        </div>
      )}
    </SettingsSection>
  )
}
