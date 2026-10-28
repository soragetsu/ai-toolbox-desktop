import { ComponentGate } from '../ComponentGate'
import { SettingsSection } from './layout'

/** 设置 · 组件：第三方组件常驻可见（安装状态、版本、来源），引导卡同剪辑页 */
export function ComponentsSettingsSection() {
  return (
    <SettingsSection title="组件" desc="可选的第三方组件。本应用不自带、不代下载，只提供官方安装命令与官方页面。" testId="settings-components">
      <ComponentGate id="hypit" variant="settings" />
    </SettingsSection>
  )
}
