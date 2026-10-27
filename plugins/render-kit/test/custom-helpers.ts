/** 自定义层离线测试的共用工具（custom-safety.test.ts 用） */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import type { PluginContext } from '@toolbox/plugin-sdk'
import { loadCustomDir, type CustomSurface, type RenderHost } from '../src/index'
import { makeTimeline } from './fixture'

export const tmp = () => mkdtempSync(join(tmpdir(), 'rk-custom-'))
export const LAYER = (extra: object = {}) => JSON.stringify({ kind: 'render-kit.custom', version: 1, name: '测试', durationFrames: 30, params: { n: 1 }, ...extra })
export const okMain = 'window.__frame = (f, ctx) => { __rk.stage.style.opacity = String(f / ctx.durationFrames) }\n'

export function writeLayer(ws: string, rel: string, files: Record<string, string | Buffer>) {
  const dir = join(ws, rel)
  mkdirSync(dir, { recursive: true })
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true })
    writeFileSync(join(dir, name), text)
  }
  return dir
}

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
const chunk = (type: string, data: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type, 'latin1'), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]) }
/** 4×4 RGBA，alpha 全部 = a，第一个像素红色通道 = r */
export function png(a: number, r = 0): Buffer {
  const W = 4
  const rows: Buffer[] = []
  for (let y = 0; y < W; y++) {
    const row = Buffer.alloc(1 + W * 4)
    for (let x = 0; x < W; x++) { row[1 + x * 4] = x === 0 && y === 0 ? r : 10; row[4 + x * 4] = a }
    rows.push(row)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(W, 4); ihdr[8] = 8; ihdr[9] = 6
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))])
}

type FrameFn = (f: number, win: number) => Awaited<ReturnType<CustomSurface['frame']>>
export function fakeHost(o: { frame?: FrameFn } = {}) {
  let wins = 0
  const host: RenderHost = {
    name: 'fake',
    async open() { throw new Error('内置层不该被调用') },
    async openCustom() {
      const win = ++wins
      return {
        setup: async () => ({ ok: true }),
        async frame(f) { return (o.frame ?? ((ff) => ({ ok: true, png: png(255, ff) })))(f, win) },
        async blank() {},
        async diag() { return { console: [], blocked: [] } },
        async close() {},
      }
    },
  }
  return { host, wins: () => wins }
}

export const FONT = join(tmpdir(), 'rk-fake-font.ttf')
writeFileSync(FONT, 'x')

export function loaded(files: Record<string, string> = {}) {
  return loadCustomDir(writeLayer(tmp(), 'motion/x', { 'layer.json': LAYER(), 'main.js': okMain, ...files }), 'motion/x')
}

export const ctxOf = (workspace?: string): PluginContext => ({ dataDir: tmp(), settings: { fontsDir: join(FONT, '..') }, log() {}, progress() {}, cloud: async () => ({}), ...(workspace ? { workspace } : {}) }) as unknown as PluginContext
export const withEvents = (events: any[]) => { const t = makeTimeline(6); return { ...t, events: [...t.events, ...events] } }
export const ev = (id: string, component: string, params?: object, startFrame = 30, endFrame = 90) => ({ id, system: id, track: id, kind: 'enter', component, startFrame, endFrame, startMs: 0, endMs: 0, approx: false, serves: '', ...(params ? { params } : {}) })
