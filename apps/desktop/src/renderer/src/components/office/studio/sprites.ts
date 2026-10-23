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

/** 以模型原点为锚点画一张等距图；scale 为额外缩放（自然包会先换算到家具包的单位） */
export function drawSprite(ctx: CanvasRenderingContext2D, key: string, gx: number, gy: number, h = 0, scale = 1, alpha = 1) {
  const m = meta(key)
  const im = img(m.pack, key)
  if (!im.complete || !im.naturalWidth) return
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
