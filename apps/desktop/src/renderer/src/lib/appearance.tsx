import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useState, type ReactNode } from 'react'
import type { Settings, WindowMaterialInfo } from '../../../preload'

export type ThemeSetting = Settings['theme']
export type ThemeId = Exclude<ThemeSetting, 'system'>

/** 五套主题 + 宣 / 墨；swatch 用于主题切换器与设置页缩略预览 */
export const THEMES: { id: ThemeId; name: string; desc: string; dark: boolean; wall: string; blobs: [string, string, string, string]; card: string; side: string; ink: string }[] = [
  { id: 'mist', name: '晨雾', desc: '冷蓝 + 粉紫，默认', dark: false, wall: '#DCE3F2', blobs: ['#9EC5FF', '#FFC2D6', '#C9B8FF', '#FFE3A3'], card: 'rgba(255,255,255,.7)', side: 'rgba(255,255,255,.45)', ink: '#1D1D1F' },
  { id: 'dawn', name: '暮光', desc: '蜜桃 + 玫瑰', dark: false, wall: '#F6E3DA', blobs: ['#FFC2A1', '#FF9FB6', '#FFD98E', '#F5B5E3'], card: 'rgba(255,255,255,.7)', side: 'rgba(255,255,255,.45)', ink: '#1D1D1F' },
  { id: 'mint', name: '青苔', desc: '薄荷 + 天蓝', dark: false, wall: '#DDF0EA', blobs: ['#9FE3C8', '#A9D8FF', '#CFF3B8', '#8ED6E6'], card: 'rgba(255,255,255,.7)', side: 'rgba(255,255,255,.45)', ink: '#1D1D1F' },
  { id: 'night', name: '夜幕', desc: '深色毛玻璃', dark: true, wall: '#0A0A12', blobs: ['#2F49B8', '#7A2FA0', '#0F6B7A', '#B0476E'], card: 'rgba(30,30,44,.7)', side: 'rgba(10,10,18,.55)', ink: '#F5F5F7' },
  { id: 'graphite', name: '石墨', desc: '纯黑实色，无毛玻璃', dark: true, wall: '#16161A', blobs: ['#16161A', '#16161A', '#16161A', '#16161A'], card: '#1C1C1E', side: '#000', ink: '#F5F5F7' },
  { id: 'paper', name: '宣', desc: '米白 + 墨，朱砂点缀', dark: false, wall: '#EFE8DC', blobs: ['#E9D3B8', '#F0C4B2', '#D9D2C2', '#F3E2C0'], card: 'rgba(253,250,244,.7)', side: 'rgba(253,250,244,.45)', ink: '#18181B' },
  { id: 'ink', name: '墨', desc: '墨色毛玻璃，宣的反色', dark: true, wall: '#121213', blobs: ['#3A2A20', '#5A2418', '#2A2A2E', '#463A26'], card: 'rgba(34,33,36,.7)', side: 'rgba(14,14,16,.55)', ink: '#F2EDE4' },
]
export const themeSwatch = (t: (typeof THEMES)[number]) => (t.id === 'graphite' ? '#1C1C1E' : `linear-gradient(135deg, ${t.blobs[0]}, ${t.blobs[1]})`)

export interface Appearance { theme: ThemeSetting; reduceTransparency: boolean; nativeGlass: boolean }
const DEFAULTS: Appearance = { theme: 'system', reduceTransparency: false, nativeGlass: false }
const CACHE = 'toolbox:appearance'
const NATIVE_CACHE = 'toolbox:nativeGlassActive'

type Ctx = Appearance & {
  /** 实际生效的主题（跟随系统时解析为晨雾 / 夜幕） */
  resolved: ThemeId
  material: WindowMaterialInfo | null
  update: (patch: Partial<Appearance>) => Promise<void>
}
const AppearanceCtx = createContext<Ctx>({ ...DEFAULTS, resolved: 'mist', material: null, update: async () => {} })

const readCache = (): Appearance => {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(CACHE) ?? '{}') } } catch { return DEFAULTS }
}
const isTheme = (t: unknown): t is ThemeSetting => typeof t === 'string' && (t === 'system' || THEMES.some((x) => x.id === t))
const darkQuery = () => window.matchMedia?.('(prefers-color-scheme: dark)')

/**
 * 外观：主题 / 减少透明度 / 原生毛玻璃。
 * 真实值保存在 settings.json（settings:get/set），同时缓存到 localStorage 供 public/boot.js 在首帧前读取，避免闪烁。
 * URL 带 ?theme=night 时临时覆盖（截图 / 调试用，不保存）。
 */
export function AppearanceProvider({ children }: { children: ReactNode }) {
  const urlTheme = useMemo(() => { const t = new URLSearchParams(location.search).get('theme'); return isTheme(t) ? t : null }, [])
  const [a, setA] = useState<Appearance>(readCache)
  const [systemDark, setSystemDark] = useState(() => Boolean(darkQuery()?.matches))
  const [material, setMaterial] = useState<WindowMaterialInfo | null>(null)

  useEffect(() => {
    window.toolbox.settings.get().then((s) => {
      setA({ theme: isTheme(s.theme) ? s.theme : 'system', reduceTransparency: Boolean(s.reduceTransparency), nativeGlass: Boolean(s.nativeGlass) })
    }).catch(() => {})
    const mq = darkQuery()
    const on = (e: MediaQueryListEvent) => setSystemDark(e.matches)
    mq?.addEventListener('change', on)
    return () => mq?.removeEventListener('change', on)
  }, [])

  const theme = urlTheme ?? a.theme
  const resolved: ThemeId = theme === 'system' ? (systemDark ? 'night' : 'mist') : theme
  const reduce = a.reduceTransparency || new URLSearchParams(location.search).has('solid')

  useLayoutEffect(() => {
    const d = document.documentElement
    d.setAttribute('data-theme', resolved)
    d.toggleAttribute('data-reduce-transparency', reduce)
    // 原生材质状态未知（首帧）时沿用上次结果（boot.js 已按缓存设置），避免透明 ↔ 色块闪一下
    const native = material ? material.active && resolved !== 'graphite' : d.hasAttribute('data-native-glass')
    d.toggleAttribute('data-native-glass', native)
    try {
      localStorage.setItem(CACHE, JSON.stringify(a))
      if (material) localStorage.setItem(NATIVE_CACHE, material.active ? '1' : '0')
    } catch {}
  }, [resolved, reduce, material, a])

  // 主进程按设置应用原生材质（Win11 acrylic / macOS vibrancy）；浏览器预览没有该接口
  useEffect(() => {
    const fn = (window.toolbox.win as any).material as (() => Promise<WindowMaterialInfo>) | undefined
    fn?.().then(setMaterial).catch(() => setMaterial(null))
  }, [a.nativeGlass, a.reduceTransparency, resolved])

  const update = useCallback(async (patch: Partial<Appearance>) => {
    // 切换时临时开启全局颜色过渡（0.6s），平时不加，避免影响普通交互的性能
    const d = document.documentElement
    d.classList.add('theme-anim')
    window.setTimeout(() => d.classList.remove('theme-anim'), 700)
    setA((x) => ({ ...x, ...patch }))
    await window.toolbox.settings.set(patch)
  }, [])

  return <AppearanceCtx.Provider value={{ ...a, theme, reduceTransparency: reduce, resolved, material, update }}>{children}</AppearanceCtx.Provider>
}

export const useAppearance = () => useContext(AppearanceCtx)
