import { nativeTheme, type BrowserWindow } from 'electron'
import { execFileSync } from 'node:child_process'
import { release } from 'node:os'
import type { UserSettings } from './settings'

/** 各主题的窗口底色：创建窗口时使用，避免首屏白闪 / 黑闪（与 renderer/styles/themes.css 的 --wall 一致） */
const WALL: Record<string, string> = { mist: '#DCE3F2', dawn: '#F6E3DA', mint: '#DDF0EA', night: '#0A0A12', graphite: '#16161A', paper: '#EFE8DC', ink: '#121213' }
const DARK = new Set(['night', 'graphite', 'ink'])
/** 原生材质下窗口底色必须全透明，否则会盖住 acrylic */
export const CLEAR = '#00000000'

export const resolveTheme = (theme: UserSettings['theme']) =>
  theme === 'system' || !WALL[theme] ? (nativeTheme.shouldUseDarkColors ? 'night' : 'mist') : theme

export const wallColor = (s: UserSettings) => WALL[resolveTheme(s.theme)]

export interface MaterialSupport { supported: boolean; kind: 'acrylic' | 'vibrancy' | 'none'; reason?: string }

/** Windows「设置 → 个性化 → 颜色 → 透明效果」是否开启（关闭时 acrylic 只显示纯色） */
function windowsTransparencyEnabled(): boolean {
  try {
    const out = execFileSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize', '/v', 'EnableTransparency'], { encoding: 'utf8', windowsHide: true, timeout: 2000 })
    return !/EnableTransparency\s+REG_DWORD\s+0x0\b/i.test(out)
  } catch {
    return true // 查询失败时不阻止用户尝试
  }
}

let cached: MaterialSupport | undefined
/**
 * 原生毛玻璃支持情况（启动时检测一次）：
 * - Windows 11 22H2（build 22621）起支持 backgroundMaterial: 'acrylic'；Windows 10 / Win11 21H2 不支持，回退 CSS 色块
 * - macOS 使用 vibrancy
 */
export function materialSupport(): MaterialSupport {
  if (cached) return cached
  if (process.platform === 'darwin') return (cached = { supported: true, kind: 'vibrancy' })
  if (process.platform === 'win32') {
    const [major, , b] = release().split('.').map(Number)
    const build = b || 0
    if (major < 10 || build < 22000) return (cached = { supported: false, kind: 'none', reason: `当前为 Windows 10（build ${build}），系统不提供窗口毛玻璃，需 Windows 11 22H2 及以上` })
    if (build < 22621) return (cached = { supported: false, kind: 'none', reason: `当前 Windows 11 版本过旧（build ${build}），需 22H2（build 22621）及以上` })
    if (!windowsTransparencyEnabled()) return (cached = { supported: false, kind: 'none', reason: '系统已关闭「透明效果」，请在 Windows 设置 → 个性化 → 颜色 中开启后重启应用' })
    return (cached = { supported: true, kind: 'acrylic' })
  }
  return (cached = { supported: false, kind: 'none', reason: '当前系统不支持窗口毛玻璃' })
}

/** 设置是否要求原生材质（石墨主题 / 减少透明度时一律不用） */
export const wantsMaterial = (s: UserSettings) => Boolean(s.nativeGlass) && !s.reduceTransparency && resolveTheme(s.theme) !== 'graphite'

/** 创建窗口时的材质相关选项：开启时直接以 acrylic + 全透明底色创建，避免首帧不透明 */
export function initialWindowOptions(s: UserSettings) {
  const sup = materialSupport()
  const active = wantsMaterial(s) && sup.supported
  if (active) syncNativeTheme(s)
  return {
    backgroundColor: active ? CLEAR : wallColor(s),
    ...(active && sup.kind === 'acrylic' ? { backgroundMaterial: 'acrylic' as const } : {}),
    ...(active && sup.kind === 'vibrancy' ? { vibrancy: 'under-window' as const, visualEffectState: 'followWindow' as const } : {}),
  }
}

/** acrylic 的底色跟随系统明暗：按主题强制系统明暗，深色主题下玻璃不会发白 */
function syncNativeTheme(s: UserSettings) {
  nativeTheme.themeSource = s.theme === 'system' ? 'system' : DARK.has(resolveTheme(s.theme)) ? 'dark' : 'light'
}

/**
 * 按设置即时应用原生材质（setBackgroundMaterial / setVibrancy）。不支持的系统回退为不透明底色（CSS 绘制背景色块）。
 * Electron 37.3+ 修复了动态切换材质无效、最大化变黑等问题（electron#47386），因此本项目要求 Electron ≥ 43。
 */
let lastActive: boolean | undefined
export function applyWindowMaterial(win: BrowserWindow | undefined, s: UserSettings, opts: { repaint?: boolean } = {}) {
  const sup = materialSupport()
  const active = wantsMaterial(s) && sup.supported
  const reason = sup.supported ? undefined : sup.reason
  if (!win || win.isDestroyed()) return { ...sup, reason, active }
  try {
    syncNativeTheme(s)
    if (active) win.setBackgroundColor(CLEAR)
    if (sup.kind === 'acrylic') win.setBackgroundMaterial(active ? 'acrylic' : 'none')
    if (sup.kind === 'vibrancy') win.setVibrancy(active ? 'under-window' : null)
    if (!active) win.setBackgroundColor(wallColor(s))
    // 保险：触发一次 DWM 重绘（个别驱动下材质要等窗口尺寸变化才刷新）；最大化 / 全屏时不动尺寸
    const changed = lastActive !== undefined && lastActive !== active
    lastActive = active
    if (opts.repaint && changed && sup.kind === 'acrylic' && !win.isMaximized() && !win.isFullScreen()) {
      const b = win.getBounds()
      win.setBounds({ ...b, width: b.width + 1 })
      win.setBounds(b)
    }
  } catch (e) {
    console.warn('[appearance] 应用原生材质失败', e)
    return { ...sup, active: false, reason: `应用失败：${String((e as Error)?.message ?? e)}` }
  }
  return { ...sup, reason, active }
}
