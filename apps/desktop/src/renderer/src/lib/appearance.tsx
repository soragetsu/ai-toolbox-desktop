import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react'
import type { Settings, WindowMaterialInfo } from '../../../preload'

export type ThemeSetting = Settings['theme']
export type ThemeId = Exclude<ThemeSetting, 'system'>

export const THEMES: { id: ThemeId; name: string; desc: string; dark: boolean; wall: string; card: string; side: string; ink: string }[] = [
  { id: 'light', name: '浅色', desc: '冷灰侧栏与白色主区', dark: false, wall: '#FFFFFF', card: '#FFFFFF', side: '#F3F4F6', ink: '#0B0B0C' },
  { id: 'dark', name: '深色', desc: '中性深灰，柔和分层', dark: true, wall: '#1C1C1C', card: '#242424', side: '#141414', ink: '#F2F2F2' },
]
export const themeSwatch = (t: (typeof THEMES)[number]) => t.wall

export interface Appearance { theme: ThemeSetting; reduceTransparency: boolean; nativeGlass: boolean }
const DEFAULTS: Appearance = { theme: 'system', reduceTransparency: false, nativeGlass: false }
const CACHE = 'toolbox:appearance'
const NATIVE_CACHE = 'toolbox:nativeGlassActive'

type Ctx = Appearance & {
  resolved: ThemeId
  material: WindowMaterialInfo | null
  update: (patch: Partial<Appearance>) => Promise<void>
}
const AppearanceCtx = createContext<Ctx>({ ...DEFAULTS, resolved: 'light', material: null, update: async () => {} })

export function normalizeTheme(theme: unknown): ThemeSetting {
  if (theme === 'light' || theme === 'mist' || theme === 'dawn' || theme === 'mint' || theme === 'paper') return 'light'
  if (theme === 'dark' || theme === 'night' || theme === 'graphite' || theme === 'ink') return 'dark'
  return 'system'
}
const readCache = (): Appearance => {
  try {
    const cached = JSON.parse(localStorage.getItem(CACHE) ?? '{}')
    return { theme: normalizeTheme(cached.theme), reduceTransparency: Boolean(cached.reduceTransparency), nativeGlass: Boolean(cached.nativeGlass) }
  } catch { return DEFAULTS }
}
const darkQuery = () => window.matchMedia?.('(prefers-color-scheme: dark)')

export function AppearanceProvider({ children }: { children: ReactNode }) {
  const urlTheme = useMemo(() => {
    const value = new URLSearchParams(location.search).get('theme')
    return value ? normalizeTheme(value) : null
  }, [])
  const [a, setA] = useState<Appearance>(readCache)
  const [systemDark, setSystemDark] = useState(() => Boolean(darkQuery()?.matches))
  const [material, setMaterial] = useState<WindowMaterialInfo | null>(null)

  useEffect(() => {
    window.toolbox.settings.get().then((s) => {
      setA({ theme: normalizeTheme(s.theme), reduceTransparency: Boolean(s.reduceTransparency), nativeGlass: Boolean(s.nativeGlass) })
    }).catch(() => {})
    const mq = darkQuery()
    const on = (e: MediaQueryListEvent) => setSystemDark(e.matches)
    mq?.addEventListener('change', on)
    return () => mq?.removeEventListener('change', on)
  }, [])

  const theme = urlTheme ?? a.theme
  const resolved: ThemeId = theme === 'system' ? (systemDark ? 'dark' : 'light') : theme
  const reduce = a.reduceTransparency || new URLSearchParams(location.search).has('solid')

  useLayoutEffect(() => {
    const d = document.documentElement
    d.setAttribute('data-theme', resolved)
    d.toggleAttribute('data-reduce-transparency', reduce)
    const native = material ? material.active : d.hasAttribute('data-native-glass')
    d.toggleAttribute('data-native-glass', native)
    try {
      localStorage.setItem(CACHE, JSON.stringify(a))
      if (material) localStorage.setItem(NATIVE_CACHE, material.active ? '1' : '0')
    } catch {}
  }, [resolved, reduce, material, a])

  useEffect(() => {
    const fn = (window.toolbox.win as any).material as (() => Promise<WindowMaterialInfo>) | undefined
    fn?.().then(setMaterial).catch(() => setMaterial(null))
  }, [a.nativeGlass, a.reduceTransparency, resolved])

  const update = useCallback(async (patch: Partial<Appearance>) => {
    const d = document.documentElement
    d.classList.add('theme-anim')
    window.setTimeout(() => d.classList.remove('theme-anim'), 200)
    setA((x) => ({ ...x, ...patch }))
    await window.toolbox.settings.set(patch)
  }, [])

  return <AppearanceCtx.Provider value={{ ...a, theme, reduceTransparency: reduce, resolved, material, update }}>{children}</AppearanceCtx.Provider>
}

export const useAppearance = () => useContext(AppearanceCtx)
