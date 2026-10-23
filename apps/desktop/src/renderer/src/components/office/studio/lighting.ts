/** 成人版的昼夜与光照参数：白天明亮 → 黄昏暖橙斜光 → 夜里开灯（BRIEF §3.1 光影） */
export type TimeMode = 'auto' | 'day' | 'dusk' | 'night' | 'cycle'
export const TIME_TXT: Record<TimeMode, string> = { auto: '跟随时间', day: '白天', dusk: '黄昏', night: '夜晚', cycle: '昼夜循环' }

export interface Light {
  hour: number
  /** multiply 到画面的环境色 */
  ambient: [number, number, number]
  /** 阳光强度 0–1 和颜色 */
  sun: number
  sunColor: string
  /** 投影方向（地面坐标，每单位高度的偏移）和浓度 */
  shadow: { dx: number; dy: number; alpha: number }
  /** 灯亮度 0–1 */
  lamps: number
  /** 天空色（窗户里看到的） */
  sky: [string, string]
}

const KEYS: { h: number; amb: [number, number, number]; sun: number; lamps: number; sky: [string, string]; sunColor: string }[] = [
  { h: 0, amb: [86, 98, 140], sun: 0, lamps: 1, sky: ['#1d2a4a', '#36466e'], sunColor: '#ffffff' },
  { h: 5.5, amb: [96, 104, 146], sun: 0, lamps: 1, sky: ['#2c3558', '#5a5f86'], sunColor: '#ffd6b0' },
  { h: 7, amb: [236, 214, 200], sun: 0.55, lamps: 0.2, sky: ['#f6c9a8', '#a9c7e6'], sunColor: '#ffd9b3' },
  { h: 9, amb: [255, 255, 255], sun: 0.85, lamps: 0, sky: ['#bfe0f7', '#e9f4fb'], sunColor: '#fff4d6' },
  { h: 15.5, amb: [255, 252, 246], sun: 0.85, lamps: 0, sky: ['#bfe0f7', '#e9f4fb'], sunColor: '#fff1cc' },
  { h: 17.6, amb: [255, 206, 160], sun: 0.9, lamps: 0.45, sky: ['#f59a62', '#ffd39a'], sunColor: '#ffb070' },
  { h: 18.8, amb: [170, 140, 170], sun: 0.25, lamps: 0.9, sky: ['#6a4c7a', '#e08a6a'], sunColor: '#ff9060' },
  { h: 20, amb: [92, 102, 146], sun: 0, lamps: 1, sky: ['#1f2b4c', '#3a4a72'], sunColor: '#ffffff' },
  { h: 24, amb: [86, 98, 140], sun: 0, lamps: 1, sky: ['#1d2a4a', '#36466e'], sunColor: '#ffffff' },
]

const mix = (a: number, b: number, t: number) => a + (b - a) * t
const hex = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16))
const mixHex = (a: string, b: string, t: number) => '#' + hex(a).map((v, i) => Math.round(mix(v, hex(b)[i], t)).toString(16).padStart(2, '0')).join('')

export function hourOf(mode: TimeMode, now: number) {
  if (mode === 'day') return 11
  if (mode === 'dusk') return 17.8
  if (mode === 'night') return 21.5
  if (mode === 'cycle') return ((now / 1000 / 180) * 24 + 8) % 24 // 3 分钟一天
  const d = new Date(now)
  return d.getHours() + d.getMinutes() / 60
}

export function lightAt(hour: number): Light {
  let i = 0
  while (i < KEYS.length - 2 && KEYS[i + 1].h <= hour) i++
  const a = KEYS[i], b = KEYS[i + 1]
  const t = Math.min(1, Math.max(0, (hour - a.h) / (b.h - a.h)))
  // 阳光从左后方照进来；越接近傍晚越斜、越长
  const day = Math.min(1, Math.max(0, (hour - 6) / 12))
  const len = 0.5 + Math.abs(day - 0.5) * 2.6
  const sun = mix(a.sun, b.sun, t)
  return {
    hour,
    ambient: [0, 1, 2].map((k) => Math.round(mix(a.amb[k], b.amb[k], t))) as [number, number, number],
    sun,
    sunColor: mixHex(a.sunColor, b.sunColor, t),
    shadow: sun > 0.05 ? { dx: len * (0.4 + day * 0.9), dy: len * (1.2 - day * 0.9), alpha: 0.1 + sun * 0.12 } : { dx: 0.05, dy: 0.05, alpha: 0.2 },
    lamps: mix(a.lamps, b.lamps, t),
    sky: [mixHex(a.sky[0], b.sky[0], t), mixHex(a.sky[1], b.sky[1], t)],
  }
}
