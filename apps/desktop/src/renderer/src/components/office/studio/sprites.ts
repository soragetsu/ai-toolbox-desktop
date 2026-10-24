/** 成人版素材：Kenney Furniture Kit / Nature Kit（CC0）的等距渲染图 + scripts/office-sprites.py 算出的锚点 */
import manifest from '../../../assets/office/studio-sprites.json'
import { SPRITE_K, iso } from './iso'

export interface SpriteMeta { w: number; h: number; ox: number; oy: number; k: number; box: [number, number, number, number, number] }
type Pack = 'furniture' | 'nature'
const META = manifest as unknown as Record<Pack, Record<string, SpriteMeta>>

const URLS = {
  ...import.meta.glob('../../../assets/office/kenney-furniture-kit/*.png', { eager: true, query: '?url', import: 'default' }),
  ...import.meta.glob('../../../assets/office/kenney-nature-kit/*.png', { eager: true, query: '?url', import: 'default' }),
} as Record<string, string>

const cache = new Map<string, HTMLImageElement>()
let pending = 0
let onLoad: (() => void) | null = null
export const spritesReady = () => pending === 0
export const whenSprites = (cb: () => void) => { onLoad = cb }

function img(pack: Pack, key: string) {
  const id = `${pack}/${key}`
  let im = cache.get(id)
  if (!im) {
    const dir = pack === 'furniture' ? 'kenney-furniture-kit' : 'kenney-nature-kit'
    const url = URLS[`../../../assets/office/${dir}/${key}.png`]
    im = new Image()
    if (url) {
      pending++
      im.onload = im.onerror = () => { pending--; if (!pending) onLoad?.() }
      im.src = url
    }
    cache.set(id, im)
  }
  return im
}

export function meta(key: string): SpriteMeta & { pack: Pack } {
  const f = META.furniture[key]
  if (f) return { ...f, pack: 'furniture' }
  const n = META.nature[key]
  if (n) return { ...n, pack: 'nature' }
  throw new Error(`office 素材不存在：${key}`)
}

/** 预加载全部用到的图 */
export function preload(keys: Iterable<string>) { for (const k of keys) { const m = meta(k); img(m.pack, k) } }

/**
 * 去色：Kenney 原图按像素亮度映射到一段灰阶（白色工作室：默认 #D8D8D4–#FFFFFF），叶子映射到灰绿、地毯映射到暖灰。
 * 每张图先按自身亮度范围拉伸，保留明暗层次；结果按「图 + 模式」缓存。不用 CSS filter 着色。
 */
export type Tone = 'white' | 'grey' | 'mid' | 'leaf' | 'rug' | 'sofa' | 'raw'
type Ramp = [[number, number, number], [number, number, number]]
const RAMP: Record<Exclude<Tone, 'raw' | 'leaf'>, Ramp> = {
  white: [[0xd8, 0xd8, 0xd4], [0xff, 0xff, 0xff]],
  sofa: [[0xc9, 0xc9, 0xc5], [0xf4, 0xf4, 0xf2]],
  grey: [[0x8e, 0x8e, 0x8c], [0xe8, 0xe8, 0xe6]],
  mid: [[0x4a, 0x4b, 0x4e], [0xf2, 0xf2, 0xf0]],
  rug: [[0xd2, 0xc8, 0xbb], [0xdc, 0xd3, 0xc7]],
}
const LEAF: Ramp = [[0x6e, 0x7c, 0x69], [0xb4, 0xc0, 0xae]] // 灰绿 #8E9C88 上下
/** 没指定时按素材名猜 */
export function toneOf(key: string): Tone {
  if (/^(plant|tree|flower|crop|pottedPlant)/.test(key) || key.startsWith('plant_')) return 'leaf'
  if (key.startsWith('rug')) return 'rug'
  if (/^(chair|stoolBar|speaker)/.test(key)) return 'grey'
  if (/^(laptop|computerScreen|televisionModern|kitchenCoffeeMachine|kitchenMicrowave)/.test(key)) return 'mid'
  if (/^(loungeSofa|loungeChair|benchCushion|loungeDesignSofa)/.test(key)) return 'sofa'
  return 'white'
}
const toned = new Map<string, HTMLCanvasElement>()
const lerp = (r: Ramp, t: number, i: number) => Math.round(r[0][i] + (r[1][i] - r[0][i]) * t)
function toneImg(im: HTMLImageElement, key: string, tone: Tone) {
  const id = key + '|' + tone
  let c = toned.get(id)
  if (c) return c
  c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight
  const x = c.getContext('2d', { willReadFrequently: true })!
  x.drawImage(im, 0, 0)
  try {
    const d = x.getImageData(0, 0, c.width, c.height), px = d.data
    // 亮度范围（忽略透明像素，取 2%–98% 分位）
    const hist = new Uint32Array(256); let n = 0
    for (let i = 0; i < px.length; i += 4) if (px[i + 3] > 40) { hist[Math.round(px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114)]++; n++ }
    let lo = 0, hi = 255, acc = 0
    for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= n * 0.02) { lo = v; break } }
    acc = 0
    for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= n * 0.02) { hi = v; break } }
    const span = Math.max(24, hi - lo)
    const ramp = tone === 'leaf' ? RAMP.white : RAMP[tone as keyof typeof RAMP]
    for (let i = 0; i < px.length; i += 4) {
      if (!px[i + 3]) continue
      const r = px[i], g = px[i + 1], b = px[i + 2]
      const t = Math.min(1, Math.max(0, ((r * 0.299 + g * 0.587 + b * 0.114) - lo) / span))
      const leafy = tone === 'leaf' && g > r + 8 && g >= b
      const rp = leafy ? LEAF : ramp
      px[i] = lerp(rp, t, 0); px[i + 1] = lerp(rp, t, 1); px[i + 2] = lerp(rp, t, 2)
    }
    x.putImageData(d, 0, 0)
  } catch {
    // 读不到像素（跨源）时退回灰度
    x.clearRect(0, 0, c.width, c.height); x.filter = 'grayscale(1) contrast(.45) brightness(1.5)'; x.drawImage(im, 0, 0)
  }
  toned.set(id, c)
  return c
}

/** 以模型原点为锚点画一张等距图；scale 为额外缩放（自然包会先换算到家具包的单位）；tone 不传按素材名猜 */
export function drawSprite(ctx: CanvasRenderingContext2D, key: string, gx: number, gy: number, h = 0, scale = 1, alpha = 1, tone?: Tone) {
  const m = meta(key)
  const raw = img(m.pack, key)
  if (!raw.complete || !raw.naturalWidth) return
  const t = tone ?? toneOf(key)
  const im: CanvasImageSource = t === 'raw' ? raw : toneImg(raw, key, t)
  const s = (SPRITE_K / m.k) * scale
  const p = iso(gx, gy, h)
  if (alpha !== 1) ctx.globalAlpha = alpha
  ctx.drawImage(im, p.x - m.ox * s, p.y - m.oy * s, m.w * s, m.h * s)
  if (alpha !== 1) ctx.globalAlpha = 1
}

/** 图在世界像素里的包围盒（命中测试用） */
export function spriteRect(key: string, gx: number, gy: number, h = 0, scale = 1) {
  const m = meta(key)
  const s = (SPRITE_K / m.k) * scale
  const p = iso(gx, gy, h)
  return { x: p.x - m.ox * s, y: p.y - m.oy * s, w: m.w * s, h: m.h * s }
}
