/**
 * 自定义层确定性自检的证据与定性（docs/TASK-CUSTOM-LAYER-DETERMINISM.md）+ main.js 编码报错：
 * - 假宿主：模块级计数器 → nondeterministic，报告带每帧像素差异比例、差异范围、A / B 两张截图路径、同窗口重渲结果；
 *   纯函数 → 通过；两个窗口同尺寸、像素相同但 PNG 编码不同 → 不再误判；
 * - 本机 Chrome（CDP 真截图，按 host.ts 的截帧参数）：同样三种情况在真实 Chromium 合成器上成立（没有浏览器就跳过）；
 * - main.js 存成 UTF-16LE（带 BOM）/ 无 BOM UTF-16 / GBK → load 报错写明具体编码和改法；UTF-8 带 BOM 照常加载。
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import test from 'node:test'
import { CustomLayerError, decodePng, detectTextEncoding, loadCustomDir, pngDiff, previewCustom, reportText, type CustomSurface, type RenderHost } from '../src/index'
import { FONT, LAYER, loaded, okMain, png, tmp, writeLayer } from './custom-helpers'
import { chromiumHost, findChromium } from './chromium'
import { fontPath } from './electron'

const env = (host: RenderHost, width = 360, height = 640) => ({ host, fontPath: FONT, width, height, fps: 30 })

/** 每次 openCustom = 一个新窗口；page(win) 返回这个窗口里「__frame」的行为（可以带窗口内状态） */
function scriptedHost(page: (win: number) => (f: number) => Buffer) {
  const opened: { width: number; height: number; root: string }[] = []
  const host: RenderHost = {
    name: 'fake-scripted',
    async open() { throw new Error('内置层不该被调用') },
    async openCustom(o) {
      opened.push({ width: o.width, height: o.height, root: o.root })
      const draw = page(opened.length)
      return {
        setup: async () => ({ ok: true }),
        async frame(f) { return { ok: true, png: draw(f) } },
        async blank() {},
        async diag() { return { console: [], blocked: [] } },
        async close() {},
      } satisfies CustomSurface
    },
  }
  return { host, opened }
}

test('自检：__frame 用模块级计数器 → 判不确定，报告含每帧「像素差异 x%」、差异范围与 A / B 两张截图路径，同窗口重渲判为「每调一次就变」', async () => {
  // 窗口内的模块级 let n = 0；每次 __frame 调用 n++，画面取决于 n
  const h = scriptedHost(() => { let n = 0; return () => png(255, ++n & 0xff) })
  const out = tmp()
  const r = await previewCustom({ layer: loaded(), env: env(h.host), outDir: out })
  assert.equal(r.ok, false)
  if (r.ok) return
  assert.equal(r.report.stage, 'nondeterministic')
  const text = reportText(r.report)
  assert.match(text, /像素差异 \d+(\.\d+)?%/)
  const d = r.report.diffs!
  assert.ok(d.length >= 1 && d.length === r.report.frames!.length)
  for (const e of d) {
    assert.equal(e.a, join(out, 'nondeterministic', `f${e.frame}-a.png`))
    assert.equal(e.b, join(out, 'nondeterministic', `f${e.frame}-b.png`))
    assert.ok(existsSync(e.a) && existsSync(e.b))
    assert.ok(text.includes(e.a) && text.includes(e.b), '报错里要有两次截图的路径')
    // 4×4 图只有第一个像素随计数器变：1/16 = 6.25%，在左上角
    assert.equal(e.changedPixels, 1)
    assert.equal(e.totalPixels, 16)
    assert.equal(e.ratio, 1 / 16)
    assert.deepEqual(e.box, { x: 0, y: 0, w: 1, h: 1 })
    assert.equal(e.region, '左上角')
    assert.equal(e.repeat, 'changed')
    assert.ok(e.b2 && existsSync(e.b2))
    // 落盘的就是两次截图本身
    assert.equal(pngDiff(readFileSync(e.a), readFileSync(e.b))!.changed, 1)
  }
  assert.match(text, /6\.25%/)
  assert.match(r.report.hint, /计数器|累加/)
  assert.match(r.report.hint, /__rk\.random/)
})

test('自检：__frame 纯函数（只依赖 f）→ 通过（回归）；不写 nondeterministic 证据目录', async () => {
  const h = scriptedHost(() => (f) => png(255, f))
  const out = tmp()
  const r = await previewCustom({ layer: loaded(), env: env(h.host), outDir: out })
  assert.equal(r.ok, true, JSON.stringify(!r.ok && r.report))
  assert.equal(h.opened.length, 2)
  assert.ok(!existsSync(join(out, 'nondeterministic')))
})

test('自检：依赖渲染顺序的状态（记住上一帧）→ 判不确定，同窗口重渲稳定 → 定性为「取决于之前渲过哪些帧」', async () => {
  const h = scriptedHost(() => { let last = -1; return (f) => { const p = png(255, f > last ? 1 : 2); last = f; return p } })
  const r = await previewCustom({ layer: loaded(), env: env(h.host), outDir: tmp() })
  assert.equal(!r.ok && r.report.stage, 'nondeterministic')
  if (r.ok) return
  assert.ok(r.report.diffs!.every((e) => e.repeat === 'stable'), JSON.stringify(r.report.diffs))
  assert.match(r.report.hint, /之前渲过哪些帧/)
})

test('自检：两个窗口同尺寸、像素完全相同但 PNG 编码不同（压缩级别不同）→ 不再判不确定；差 1 个像素照样判不确定（不放宽）', async () => {
  // 同一组像素按不同 zlib 级别编码：字节不同、解码后完全相同（旧版比 PNG 哈希会误判）
  const raw = (r: number) => { const rows: Buffer[] = []; for (let y = 0; y < 4; y++) { const row = Buffer.alloc(17); for (let x = 0; x < 4; x++) { row[1 + x * 4] = x === 0 && y === 0 ? r : 10; row[4 + x * 4] = 255 } rows.push(row) } return Buffer.concat(rows) }
  const enc = (r: number, level: number) => { const p = png(255, r); const idat = deflateSync(raw(r), { level }); return rebuildIdat(p, idat) }
  assert.notDeepEqual(enc(5, 0), enc(5, 9))
  assert.equal(pngDiff(enc(5, 0), enc(5, 9))!.changed, 0)
  const h = scriptedHost((win) => (f) => enc(f, win === 1 ? 0 : 9))
  const r = await previewCustom({ layer: loaded(), env: env(h.host), outDir: tmp() })
  assert.equal(r.ok, true, JSON.stringify(!r.ok && r.report))
  // 两次渲染同一尺寸、同一渲染目录
  assert.equal(h.opened.length, 2)
  assert.deepEqual(h.opened[0], h.opened[1])
  // 只差一个像素、一个通道差 1：仍然失败（判定是「像素完全相同」，没有容差）
  const off = scriptedHost((win) => (f) => (f === 14 && win === 2 ? enc(f + 1, 9) : enc(f, 0)))
  const r2 = await previewCustom({ layer: loaded(), env: env(off.host), outDir: tmp() })
  assert.equal(!r2.ok && r2.report.stage, 'nondeterministic')
  if (r2.ok) return
  assert.deepEqual(r2.report.frames, [14])
  assert.equal(r2.report.diffs![0].maxDelta, 1)
  assert.equal(r2.report.diffs![0].changedPixels, 1)
})

/** 用新的 IDAT 数据替换 PNG 里的 IDAT 块（重算 CRC） */
function rebuildIdat(p: Buffer, idat: Buffer): Buffer {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
  const chunks: Buffer[] = [p.subarray(0, 8)]
  for (let off = 8; off + 8 <= p.length;) {
    const len = p.readUInt32BE(off)
    const kind = p.toString('latin1', off + 4, off + 8)
    if (kind === 'IDAT') {
      const l = Buffer.alloc(4); l.writeUInt32BE(idat.length)
      const td = Buffer.concat([Buffer.from('IDAT', 'latin1'), idat])
      const c = Buffer.alloc(4); c.writeUInt32BE(crc(td))
      chunks.push(l, td, c)
    } else chunks.push(p.subarray(off, off + 12 + len))
    off += 12 + len
  }
  return Buffer.concat(chunks)
}

test('PNG 解码：RGBA 逐像素比较；IDAT 数据不够时返回 undefined', () => {
  const a = png(255, 3)
  assert.equal(decodePng(a)!.rgba.length, 64)
  assert.equal(pngDiff(a, a)!.changed, 0)
  const big = rebuildIdat(Buffer.from(a), deflateSync(Buffer.alloc(0)))
  assert.equal(pngDiff(a, big), undefined, '坏 PNG 读不了时返回 undefined（调用方退回字节比较）')
})

// ---------- main.js 编码 ----------

test('main.js 存成 UTF-16LE（带 BOM）→ load 报错明确说是 UTF-16LE，并给出用 UTF-8 保存的具体办法', () => {
  const ws = tmp()
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(okMain, 'utf16le')])
  const dir = writeLayer(ws, 'motion/ai-temp', { 'layer.json': LAYER(), 'main.js': utf16 })
  let err: unknown
  try { loadCustomDir(dir, 'motion/ai-temp') } catch (e) { err = e }
  assert.ok(err instanceof CustomLayerError, String(err))
  const r = (err as CustomLayerError).report
  assert.equal(r.stage, 'load')
  assert.equal(r.where, 'main.js')
  assert.match(r.message, /main\.js 的编码是 UTF-16LE（带 BOM）/)
  assert.match(r.message, /请用 UTF-8 保存/)
  assert.match(r.hint, /写文件工具/)
  assert.match(r.hint, /Out-File/)
  assert.match(r.hint, /Set-Content -Encoding utf8/)
  assert.doesNotMatch(reportText(r), /invalid UTF-8/)
})

test('编码识别：UTF-16BE / 无 BOM 的 UTF-16LE / GBK（给出行号）/ layer.json 也查；UTF-8（含 BOM）照常加载', () => {
  assert.deepEqual(detectTextEncoding(Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from('ab', 'utf16le').swap16()])), { ok: false, encoding: 'UTF-16BE（带 BOM）' })
  assert.equal((detectTextEncoding(Buffer.from(okMain, 'utf16le')) as any).encoding, 'UTF-16LE（无 BOM）')
  // 「// 中文」的 GBK 字节在第 2 行
  const gbk = Buffer.concat([Buffer.from('window.__frame = () => {}\n// ', 'latin1'), Buffer.from([0xd6, 0xd0, 0xce, 0xc4]), Buffer.from('\n')])
  const g = detectTextEncoding(gbk) as any
  assert.match(g.encoding, /GBK/)
  assert.match(g.detail, /第 2 行/)
  assert.deepEqual(detectTextEncoding(Buffer.from('// 中文\n' + okMain, 'utf8')), { ok: true })
  const ws = tmp()
  const badJson = writeLayer(ws, 'motion/j', { 'layer.json': Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(LAYER(), 'utf16le')]), 'main.js': okMain })
  assert.throws(() => loadCustomDir(badJson, 'motion/j'), (e: any) => e instanceof CustomLayerError && /layer\.json 的编码是 UTF-16LE/.test(e.report.message))
  const bom = writeLayer(ws, 'motion/b', { 'layer.json': LAYER(), 'main.js': Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(okMain, 'utf8')]) })
  assert.equal(loadCustomDir(bom, 'motion/b').sources['main.js'], okMain)
})

// ---------- 本机 Chrome（CDP 真截图） ----------

const browser = findChromium()
const font = fontPath()
const skip = !browser ? '本机没有 Chrome / Edge（可设 RK_CHROMIUM）' : !font ? '找不到得意黑字体' : false

test('Chromium 真截图：纯函数层两窗口顺序 / 倒序逐像素一致（同尺寸）；模块级计数器判不确定并落盘两张截图', { skip, timeout: 240_000 }, async () => {
  const ch = await chromiumHost(browser!, font!)
  try {
    const pure = loadCustomDir(writeLayer(tmp(), 'motion/pure', {
      'layer.json': LAYER({ durationFrames: 120 }),
      'index.html': '<div id="t" style="position:absolute;left:20px;top:80px;font-size:48px;color:#fff;text-shadow:0 2px 6px rgba(0,0,0,.6)"></div><canvas id="c" width="360" height="640"></canvas>',
      'main.js': `window.__frame = (f, ctx) => {
  const p = f / (ctx.durationFrames - 1)
  const t = document.getElementById('t'); t.textContent = '温度 ' + (p * 39.9).toFixed(1)
  t.style.transform = 'translateX(' + (p * 120).toFixed(3) + 'px) rotate(' + (p * 7.3) + 'deg)'
  const g = document.getElementById('c').getContext('2d'); g.clearRect(0, 0, 360, 640)
  const rnd = __rk.random(42)
  for (let i = 0; i < 40; i++) { g.beginPath(); g.fillStyle = 'rgba(255,' + Math.floor(rnd() * 255) + ',80,0.8)'; g.arc(rnd() * 360 + Math.cos(p * 6 + i) * 20, rnd() * 640, 3 + rnd() * 10, 0, Math.PI * 2); g.fill() }
}
`,
    }), 'motion/pure')
    const ok = await previewCustom({ layer: pure, env: env(ch.host), outDir: tmp() })
    assert.equal(ok.ok, true, JSON.stringify(!ok.ok && ok.report))
    assert.equal(ch.opened.length, 2)
    assert.deepEqual(ch.opened[0], ch.opened[1])
    const counter = loadCustomDir(writeLayer(tmp(), 'motion/counter', {
      // 显式关预检：要测的是运行时逐帧比对，预检命中同一脚本另见 custom-prelint.test.ts
      'layer.json': LAYER({ durationFrames: 120, prelint: false }),
      'index.html': '<div id="t" style="position:absolute;left:20px;top:80px;font-size:48px;color:#fff"></div>',
      'main.js': `// 本夹具故意非确定（模块级计数器），用于验证运行时逐帧比对\nlet n = 0\nwindow.__frame = (f) => { n++; document.getElementById('t').textContent = 'n=' + n }\n`,
    }), 'motion/counter')
    const out = tmp()
    const bad = await previewCustom({ layer: counter, env: env(ch.host), outDir: out })
    assert.equal(!bad.ok && bad.report.stage, 'nondeterministic')
    if (bad.ok) return
    const text = reportText(bad.report)
    assert.match(text, /像素差异 \d+(\.\d+)?%/)
    for (const e of bad.report.diffs!) {
      assert.ok(existsSync(e.a) && existsSync(e.b), `${e.a} / ${e.b}`)
      assert.ok(text.includes(e.a) && text.includes(e.b))
      assert.ok(e.ratio! > 0 && e.ratio! < 0.2, String(e.ratio))
      assert.ok(e.box && e.box.y >= 60 && e.box.y < 160, JSON.stringify(e.box))
      assert.equal(e.repeat, 'changed')
    }
  } finally {
    await ch.close()
  }
})
