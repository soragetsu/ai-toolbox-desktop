import { nativeTheme, type BrowserWindow } from 'electron'
import { release } from 'node:os'
import type { UserSettings } from './settings'

/** 各主题的窗口底色：创建窗口时使用，避免首屏白闪 / 黑闪（与 renderer/styles/themes.css 的 --wall 一致） */
const WALL: Record<string, string> = { mist: '#DCE3F2', dawn: '#F6E3DA', mint: '#DDF0EA', night: '#0A0A12', graphite: '#16161A' }

export const resolveTheme = (theme: UserSettings['theme']) =>
  theme === 'system' || !WALL[theme] ? (nativeTheme.shouldUseDarkColors ? 'night' : 'mist') : theme

export const wallColor = (s: UserSettings) => WALL[resolveTheme(s.theme)]

/**
 * 原生毛玻璃支持情况：
 * - Windows 11 22H2（build 22621）起支持 backgroundMaterial: 'acrylic'；Windows 10 不支持
 * - macOS 使用 vibrancy
 */
export function materialSupport(): { supported: boolean; kind: 'acrylic' | 'vibrancy' | 'none'; reason?: string } {
  if (process.platform === 'darwin') return { supported: true, kind: 'vibrancy' }
  if (process.platform === 'win32') {
    const build = Number(release().split('.')[2] ?? 0)
    return build >= 22621 ? { supported: true, kind: 'acrylic' } : { supported: false, kind: 'none', reason: '需要 Windows 11 22H2 及以上' }
  }
  return { supported: false, kind: 'none', reason: '当前系统不支持' }
}

/**
 * 按设置应用原生材质。石墨主题、减少透明度、不支持的系统一律回退为不透明底色（CSS 绘制背景色块）。
 * 注意：沙箱无法运行 Electron，acrylic 效果需在 Windows 11 实机确认。
 */
export function applyWindowMaterial(win: BrowserWindow | undefined, s: UserSettings) {
  const sup = materialSupport()
  const want = Boolean(s.nativeGlass) && !s.reduceTransparency && resolveTheme(s.theme) !== 'graphite'
  const active = want && sup.supported
  if (!win || win.isDestroyed()) return { ...sup, active }
  try {
    if (sup.kind === 'acrylic') win.setBackgroundMaterial(active ? 'acrylic' : 'none')
    if (sup.kind === 'vibrancy') win.setVibrancy(active ? 'under-window' : null)
    win.setBackgroundColor(active ? '#00000000' : wallColor(s))
  } catch (e) {
    console.warn('[appearance] 应用原生材质失败', e)
    return { ...sup, active: false, reason: String((e as Error)?.message ?? e) }
  }
  return { ...sup, active }
}
