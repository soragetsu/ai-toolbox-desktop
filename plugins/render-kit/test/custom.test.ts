/**
 * 自定义层（离线）：契约 / lint / 路径围栏 / 请求白名单 / 页面 CSP / 计划 / 确定性与全透明自检 / 报错报告 / 工具 / 示例一致性。
 * 截图用假宿主（frame → 生成的 PNG），真 Electron 见 custom-e2e.test.ts。
 */
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import test from 'node:test'
import type { PluginContext } from '@toolbox/plugin-sdk'
import renderKit, {
  CUSTOM_EXAMPLES, CUSTOM_GUIDE, CustomLayerError, LayerError, attachCustoms, customPageHtml, hintFor, installGuides, lintCustom,
  loadCustomDir, loadCustomLayer, overlayArgs, parseManifest, planId, planLayer, pngFullyTransparent, prepareCustoms, previewCustom, reportText,
  runPreview, runTemplates, setRenderHost, whereInMain, type CustomSurface, type RenderHost,
  resolveLayerUrl, layerRequestAllowed, layerProtocolHandler, deniedProtocolHandler, probeFrames, assembleCustom, checkCustom,
  customChildPath, safeRmDir, writeCustomSnapshot, scrubPaths, renderLayer, electronHost, semaphore, BLACKHOLE_PROXY, RK_PAGE_URL, RK_SCHEME, type ElectronLike,
} from '../src/index'
import { makeTimeline } from './fixture'
// @ts-expect-error 生成脚本是 .mjs
import { generate } from '../scripts/gen-custom-examples.mjs'

const tmp = () => mkdtempSync(join(tmpdir(), 'rk-custom-'))
const LAYER = (extra: object = {}) => JSON.stringify({ kind: 'render-kit.custom', version: 1, name: '测试', durationFrames: 30, params: { n: 1 }, ...extra })

/** 在工作区里写一个自定义层目录 */
function writeLayer(ws: string, rel: string, files: Record<string, string | Buffer>) {
  const dir = join(ws, rel)
  mkdirSync(dir, { recursive: true })
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(join(dir, name, '..'), { recursive: true })
    writeFileSync(join(dir, name), text)
  }
  return dir
}

const okMain = 'window.__frame = (f, ctx) => { __rk.stage.style.opacity = String(f / ctx.durationFrames) }\n'

// ---------- PNG（假宿主用） ----------

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
const chunk = (type: string, data: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type, 'latin1'), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]) }
/** 4×4 RGBA，alpha 全部 = a，第一个像素红色通道 = r（区分帧） */
function png(a: number, r = 0, filter = 0): Buffer {
  const W = 4
  const rows: Buffer[] = []
  for (let y = 0; y < W; y++) {
    const row = Buffer.alloc(1 + W * 4)
    row[0] = filter
    for (let x = 0; x < W; x++) { row[1 + x * 4] = x === 0 && y === 0 ? r : 10; row[4 + x * 4] = a }
    if (filter === 1) for (let i = row.length - 1; i > 4; i--) row[i] = (row[i] - row[i - 4] + 256) & 0xff // Sub 滤波
    rows.push(row)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(W, 4); ihdr[8] = 8; ihdr[9] = 6
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))])
}

type FrameFn = (f: number, win: number) => Awaited<ReturnType<CustomSurface['frame']>>
function fakeHost(o: { frame?: FrameFn; setup?: CustomSurface['setup']; diag?: { console: string[]; blocked: string[] } } = {}) {
  let wins = 0
  const opened: { root: string; font: string }[] = []
  const frames: number[][] = []
  const host: RenderHost = {
    name: 'fake',
    async open() { throw new Error('内置层不该被调用') },
    async openCustom(x) {
      const win = ++wins
      opened.push({ root: x.root, font: x.font })
      frames.push([])
      return {
        setup: o.setup ?? (async () => ({ ok: true })),
        async frame(f) { frames[win - 1].push(f); return (o.frame ?? ((ff) => ({ ok: true, png: png(255, ff) })))(f, win) },
        async blank() {},
        async diag() { return o.diag ?? { console: [], blocked: [] } },
        async close() {},
      }
    },
  }
  return { host, opened, frames, wins: () => wins }
}

const FONT = join(tmpdir(), 'rk-fake-font.ttf')
writeFileSync(FONT, 'x')
const env = (host: RenderHost) => ({ host, fontPath: FONT, width: 360, height: 640, fps: 30 })

// ---------- 清单 / lint ----------

test('layer.json：kind / version / durationFrames / params / seekCss 校验给中文报错', () => {
  assert.equal(parseManifest('m', LAYER()).durationFrames, 30)
  const bad = (text: string, re: RegExp) => assert.throws(() => parseManifest('m', text), (e: any) => e instanceof CustomLayerError && e.report.stage === 'load' && re.test(e.report.message))
  bad('{', /不是合法 JSON/)
  bad(LAYER({ kind: 'x' }), /kind/)
  bad(LAYER({ version: 2 }), /version/)
  bad(LAYER({ durationFrames: 901 }), /1–900/)
  bad(LAYER({ durationFrames: 1.5 }), /整数/)
  bad(LAYER({ params: [1] }), /params 要是对象/)
  bad(LAYER({ params: { big: 'x'.repeat(9000) } }), /8 KB/)
  bad(LAYER({ seekCss: 'yes' }), /seekCss/)
})

test('lint：时钟 / 随机数 / 定时器 / 网络 / eval / import / 外部地址都在加载前拦下，并给出行号；注释里的不算', () => {
  const at = (s: Record<string, string>) => lintCustom(s)
  assert.equal(at({ 'main.js': okMain }), undefined)
  assert.equal(at({ 'main.js': `// 不要用 Math.random()\n/* setTimeout( */\n${okMain}` }), undefined)
  const r = at({ 'main.js': `${okMain}\nconst x = Math.random()\n` })!
  assert.match(r.message, /Math\.random/)
  assert.equal(r.where, 'main.js:3')
  assert.match(r.hint, /__rk\.random/)
  assert.match(at({ 'main.js': `${okMain}const t = Date.now()` })!.message, /时间/)
  assert.match(at({ 'main.js': `${okMain}new Date()` })!.message, /时间/)
  assert.match(at({ 'main.js': `${okMain}requestAnimationFrame(go)` })!.message, /定时器/)
  assert.match(at({ 'main.js': `${okMain}fetch('https://x.com')` })!.message, /网络/)
  assert.match(at({ 'main.js': `${okMain}new Function('return 1')` })!.message, /eval/)
  assert.match(at({ 'main.js': `import x from './a.js'\n${okMain}` })!.message, /import/)
  assert.match(at({ 'main.js': 'window.draw = 1' })!.message, /__frame/)
  assert.match(at({ 'main.js': okMain, 'index.html': '<script>alert(1)</script>' })!.message, /<script>/)
  assert.match(at({ 'main.js': okMain, 'index.html': '<img src="https://evil/x.png">' })!.message, /外部地址/)
  assert.match(at({ 'main.js': okMain, 'index.html': '<img src="file:///C:/Windows/win.ini">' })!.message, /外部地址/)
  assert.match(at({ 'main.js': okMain, 'index.html': '<div onclick="x()"></div>' })!.message, /事件属性/)
  assert.match(at({ 'main.js': okMain, 'style.css': 'a { background: url(//evil/x.png) }' })!.message, /外部地址/)
  assert.match(at({ 'main.js': okMain, 'style.css': '@import "x.css";' })!.message, /@import/)
})

// ---------- 路径围栏 ----------

test('路径围栏：没有工作区 / .. 穿越 / 绝对路径越界 / 不存在 / 指向文件都拒绝，报告 stage = path', () => {
  const ws = tmp()
  writeLayer(ws, 'motion/ok', { 'layer.json': LAYER(), 'main.js': okMain })
  const outside = tmp()
  writeLayer(outside, 'evil', { 'layer.json': LAYER(), 'main.js': okMain })
  const path = (dir: unknown, w: string | undefined, re: RegExp) => assert.throws(() => loadCustomLayer(dir, w), (e: any) => e instanceof CustomLayerError && e.report.stage === 'path' && re.test(e.report.message + e.report.hint))
  assert.equal(loadCustomLayer('motion/ok', ws).manifest.durationFrames, 30)
  assert.equal(loadCustomLayer(join(ws, 'motion', 'ok'), ws).label, join(ws, 'motion', 'ok'))
  path('motion/ok', undefined, /没有任务工作区/)
  path('../' + outside.split(/[\\/]/).pop() + '/evil', ws, /不在工作区/)
  path(join(outside, 'evil'), ws, /不在工作区/)
  path('motion/none', ws, /不存在/)
  path('motion/ok/main.js', ws, /不是目录/)
  path('', ws, /dir/)
  if (process.platform === 'win32') {
    path('motion/ok/main.js:ads', ws, /备用数据流/)
    path('\\\\server\\share\\x', ws, /UNC/)
  }
})

test('路径围栏：工作区里的 junction / 软链接目录指向工作区外 → 拒绝；层里的链接文件 / 硬链接 → 拒绝', () => {
  const ws = tmp()
  const outside = tmp()
  writeLayer(outside, 'evil', { 'layer.json': LAYER(), 'main.js': okMain })
  symlinkSync(join(outside, 'evil'), join(ws, 'jump'), 'junction')
  assert.throws(() => loadCustomLayer('jump', ws), (e: any) => e.report?.stage === 'path')
  // 层目录本身是工作区内的链接（指向工作区内）也拒绝：只认普通目录
  writeLayer(ws, 'real', { 'layer.json': LAYER(), 'main.js': okMain })
  symlinkSync(join(ws, 'real'), join(ws, 'alias'), 'junction')
  assert.throws(() => loadCustomLayer('alias', ws), (e: any) => e.report?.stage === 'path' && /链接/.test(e.report.message))
  // 硬链接文件：可能指向工作区外的内容
  writeFileSync(join(outside, 'secret.js'), okMain)
  const hl = writeLayer(ws, 'hard', { 'layer.json': LAYER() })
  linkSync(join(outside, 'secret.js'), join(hl, 'main.js'))
  assert.throws(() => loadCustomLayer('hard', ws), (e: any) => e.report?.stage === 'load' && /硬链接/.test(e.report.message))
  // 工作区本身是 junction
  const root = tmp()
  symlinkSync(ws, join(root, 'task-1'), 'junction')
  assert.throws(() => loadCustomLayer('real', join(root, 'task-1')), (e: any) => e.report?.stage === 'path' && /junction/.test(e.report.message))
})

test('加载：缺文件 / 超体积 / 资源格式 / 多余文件提示；hash 只随内容变', () => {
  const ws = tmp()
  assert.throws(() => loadCustomLayer(writeLayer(ws, 'a', { 'main.js': okMain }), ws), /缺少 layer\.json/)
  assert.throws(() => loadCustomLayer(writeLayer(ws, 'b', { 'layer.json': LAYER() }), ws), /缺少 main\.js/)
  assert.throws(() => loadCustomLayer(writeLayer(ws, 'c', { 'layer.json': LAYER(), 'main.js': okMain + '//' + 'x'.repeat(210 * 1024) }), ws), /太大|超过/)
  assert.throws(() => loadCustomLayer(writeLayer(ws, 'd', { 'layer.json': LAYER(), 'main.js': okMain, 'assets/x.exe': 'MZ' }), ws), /不支持/)
  const e = loadCustomLayer(writeLayer(ws, 'e', { 'layer.json': LAYER(), 'main.js': okMain, 'notes.txt': 'hi', 'assets/a.png': png(255) }), ws)
  assert.ok(e.warnings.some((w) => /notes\.txt.*已忽略/.test(w)))
  assert.equal(e.assets.length, 1)
  const e2 = loadCustomLayer(writeLayer(ws, 'e2', { 'layer.json': LAYER(), 'main.js': okMain, 'notes.txt': 'other', 'assets/a.png': png(255) }), ws)
  assert.equal(e.hash, e2.hash)
  const e3 = loadCustomLayer(writeLayer(ws, 'e3', { 'layer.json': LAYER(), 'main.js': okMain + ' ', 'assets/a.png': png(255) }), ws)
  assert.notEqual(e.hash, e3.hash)
})

// ---------- 请求白名单 / 页面 ----------

test('rk-layer 协议解析：只认 page.html / assets/<白名单文件名> / 内置字体；..、编码穿越、反斜杠、盘符、UNC、file:、别的 host 一律拒绝', () => {
  const m = { root: join(tmpdir(), 'rk', 'custom', 'c1', 'page'), font: FONT }
  const ok = (u: string) => resolveLayerUrl(u, m)
  assert.equal(ok('rk-layer://layer/page.html')?.path, join(m.root, 'page.html'))
  assert.equal(ok('rk-layer://layer/assets/a.png')?.path, join(m.root, 'assets', 'a.png'))
  assert.equal(ok('rk-layer://layer/assets/a.png?v=1')?.mime, 'image/png')
  assert.equal(ok('rk-layer://layer/__rk/font.ttf')?.path, FONT)
  for (const bad of [
    'rk-layer://layer/../secret.txt', 'rk-layer://layer/assets/../../../Windows/win.ini', 'rk-layer://layer/assets/%2e%2e/%2e%2e/x.png', 'rk-layer://layer/assets/..%2fx.png',
    'rk-layer://layer/assets/..%5c..%5cx.png', 'rk-layer://layer/assets\\..\\x.png', 'rk-layer://layer/C:/Windows/win.ini', 'rk-layer://layer/assets/C:x.png', 'rk-layer://layer/assets/a.png:ads',
    'rk-layer://evil/page.html', 'rk-layer://layer:99/page.html', 'rk-layer://u:p@layer/page.html', 'rk-layer://layer/assets/x.exe', 'rk-layer://layer/assets/sub/x.png', 'rk-layer://layer/assets/.x.png',
    'rk-layer://layer/assets/nul.png', 'rk-layer://layer/assets/x%00.png', 'rk-layer://layer/main.js', 'rk-layer://layer/style.css', 'rk-layer://layer/', 'rk-layer://layer/__rk/other.ttf',
    'file:///C:/Windows/win.ini', 'file://evil.example.com/share/x.png', 'https://example.com/x.png', 'http://127.0.0.1:9/x', 'ws://127.0.0.1:9/x', 'javascript:alert(1)',
  ]) {
    assert.equal(ok(bad), undefined, bad)
    assert.equal(layerRequestAllowed(bad, m), false, bad)
  }
  assert.equal(layerRequestAllowed('data:image/png;base64,AAAA', m), true)
  // 解析器会把 rk-layer://layer/../../x 规范化成 rk-layer://layer/x：落在渲染目录里，且不在白名单 → 拒绝
  assert.equal(ok(new URL('../../../../Users/x/secret.png', 'rk-layer://layer/page.html').href), undefined)
})

test('rk-layer 协议读文件：渲染目录里的链接 / junction / 硬链接、指向外面的 assets 都 404；正常文件 200 带 CSP 头；非 GET 405', async () => {
  const root = join(tmp(), 'page')
  mkdirSync(join(root, 'assets'), { recursive: true })
  writeFileSync(join(root, 'page.html'), '<p>hi</p>')
  writeFileSync(join(root, 'assets', 'a.png'), png(255))
  const outside = tmp()
  writeFileSync(join(outside, 'secret.png'), png(1))
  linkSync(join(outside, 'secret.png'), join(root, 'assets', 'hard.png'))
  const m = { root, font: FONT }
  const denied: string[] = []
  const h = layerProtocolHandler(m, (u) => denied.push(u))
  const get = (u: string, method = 'GET') => h({ url: u, method })
  const page = await get('rk-layer://layer/page.html')
  assert.equal(page.status, 200)
  assert.match(page.headers.get('content-security-policy') ?? '', /frame-src 'none'.*|connect-src 'none'/)
  assert.ok(!/file:/.test(page.headers.get('content-security-policy') ?? ''))
  assert.equal(await page.text(), '<p>hi</p>')
  assert.equal((await get('rk-layer://layer/assets/a.png')).status, 200)
  assert.equal((await get('rk-layer://layer/__rk/font.ttf')).status, 200)
  assert.equal((await get('rk-layer://layer/assets/hard.png')).status, 404)
  assert.equal((await get('rk-layer://layer/assets/missing.png')).status, 404)
  assert.equal((await get('rk-layer://layer/../x.png')).status, 403)
  assert.equal((await get('rk-layer://layer/page.html', 'POST')).status, 405)
  // assets 目录被换成指向外面的 junction
  const root2 = join(tmp(), 'page')
  mkdirSync(root2, { recursive: true })
  writeFileSync(join(root2, 'page.html'), 'x')
  symlinkSync(outside, join(root2, 'assets'), 'junction')
  writeFileSync(join(outside, 'b.png'), png(2))
  assert.equal((await layerProtocolHandler({ root: root2, font: FONT })({ url: 'rk-layer://layer/assets/b.png' })).status, 404)
  // 渲染目录本身是 junction
  const real = join(tmp(), 'real')
  mkdirSync(join(real, 'assets'), { recursive: true })
  writeFileSync(join(real, 'page.html'), 'x')
  const linked = join(tmp(), 'linked')
  symlinkSync(real, linked, 'junction')
  assert.equal((await layerProtocolHandler({ root: linked, font: FONT })({ url: 'rk-layer://layer/page.html' })).status, 404)
  // file: / http(s) 在分区上一律 403
  assert.equal((await deniedProtocolHandler((u) => denied.push(u))({ url: 'file://evil.example.com/share/x' })).status, 403)
  assert.ok(denied.includes('file://evil.example.com/share/x'))
  assert.ok(denied.some((u) => u.includes('..')))
})

test('页面：CSP 只放行两段内联脚本的 sha256（无 unsafe-eval / unsafe-inline 脚本），网络全关；params 防 </script> 注入；行号换算', () => {
  const sources = { 'main.js': 'const s = "</script><script>alert(1)</script>"\nwindow.__frame = (f) => { throw new Error("x") }\n', 'style.css': 'b{}', 'index.html': '<html><body><div id="x"></div></body></html>' }
  const { html, mainLine } = customPageHtml({ width: 360, height: 640, fps: 30, fontPath: FONT, manifest: { kind: 'render-kit.custom', version: 1, durationFrames: 30 }, sources, params: { t: '</script><img src=x>' } })
  const csp = /content="([^"]+)"/.exec(html)![1]
  const scriptSrc = /script-src ([^;]+)/.exec(csp)![1]
  assert.ok(!/unsafe-inline|unsafe-eval/.test(scriptSrc))
  for (const d of ["connect-src 'none'", "worker-src 'none'", "frame-src 'none'", "default-src 'none'", "object-src 'none'", 'img-src rk-layer://layer data:', 'font-src rk-layer://layer']) assert.ok(csp.includes(d), d)
  // 不再放行 file:，字体也不再是 file: 地址（页面里没有任何本机路径）
  assert.ok(!/file:/.test(html), '页面里不能出现 file:')
  assert.ok(!html.includes(FONT) && !html.includes(tmpdir()))
  assert.match(html, /x-dns-prefetch-control" content="off"/)
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1])
  assert.equal(scripts.length, 2)
  for (const s of scripts) assert.ok(scriptSrc.includes(`'sha256-${createHash('sha256').update(s, 'utf8').digest('base64')}'`))
  assert.ok(!html.includes('</script><img'))
  assert.ok(html.includes('<div id="stage"><div id="x"></div></div>'))
  assert.match(html, /animation: none !important/)
  const lines = html.split('\n')
  assert.match(lines[mainLine], /window\.__frame/) // main.js 第 2 行
  assert.equal(whereInMain({ stack: `Error: x\n    at window.__frame (rk-layer://layer/page.html:${mainLine + 1}:52)` }, mainLine), 'main.js:2:52')
  assert.equal(whereInMain({ line: 3, col: 1 }, mainLine), undefined)
  const seek = customPageHtml({ width: 360, height: 640, fps: 30, fontPath: FONT, manifest: { kind: 'render-kit.custom', version: 1, durationFrames: 30, seekCss: true }, sources: { 'main.js': okMain }, params: {} })
  assert.ok(!/animation: none/.test(seek.html))
  assert.match(seek.html, /getAnimations/)
  // 运行时把时钟 / 随机数 / 定时器 / 网络锁死
  for (const n of ["'Date'", "'random'", "'now'", "'setTimeout'", "'requestAnimationFrame'", "'fetch'", "'WebSocket'", "'Worker'", "'RTCPeerConnection'", "'getRandomValues'", "'Date.prototype.constructor'", "'createElement'", 'MutationObserver', 'freeze(Function.prototype)']) assert.ok(html.includes(n), n)
})

test('PNG 全透明判定：alpha 全 0 / 有不透明像素 / Sub 滤波', () => {
  assert.equal(pngFullyTransparent(png(0)), true)
  assert.equal(pngFullyTransparent(png(0, 0, 1)), true)
  assert.equal(pngFullyTransparent(png(200)), false)
  assert.equal(pngFullyTransparent(png(200, 5, 1)), false)
  assert.equal(pngFullyTransparent(Buffer.from('nope')), undefined)
})

// ---------- 计划 ----------

const withEvents = (events: any[]) => { const t = makeTimeline(6); return { ...t, events: [...t.events, ...events] } }
const ev = (id: string, component: string, params?: object, startFrame = 30, endFrame = 90) => ({ id, system: id, track: id, kind: 'enter', component, startFrame, endFrame, startMs: 0, endMs: 0, approx: false, serves: '', ...(params ? { params } : {}) })

test('计划：custom / motion / overlay-ui 事件带 params.dir → 自定义层；没 dir → 跳过并提示；layer.custom 用 at 取窗口；上限与 z 校验', () => {
  const p = planLayer(withEvents([ev('m1', 'motion', { dir: 'motion/a', z: 60, price: 9 }), ev('c1', 'custom'), ev('o1', 'overlay-ui', { dir: 'ui/b' }, 10, 20)]), { captions: false, custom: [{ dir: 'motion/c', at: 'm1', params: { k: 1 } }, { id: 'tail', dir: 'motion/d', startFrame: 100 }] })
  assert.deepEqual(p.customs.map((c) => [c.id, c.dir, c.startFrame, c.endFrame, c.z]), [['o1', 'ui/b', 10, 20, 40], ['custom-1', 'motion/c', 30, 90, 40], ['tail', 'motion/d', 100, undefined, 40], ['m1', 'motion/a', 30, 90, 60]])
  assert.deepEqual(p.customs.find((c) => c.id === 'm1')!.params, { price: 9 })
  assert.ok(p.skipped.some((s) => s.event === 'c1' && /params\.dir/.test(s.reason)))
  assert.ok(p.warnings.some((w) => /c1.*自定义层.*render\.preview/.test(w)))
  assert.equal(p.unknownComponents.length, 0)
  assert.throws(() => planLayer(withEvents([]), { custom: [{ dir: 'x', at: 'nope' }] }), (e: any) => e instanceof LayerError && /不是时间线里的事件/.test(e.message))
  assert.throws(() => planLayer(withEvents([]), { custom: [{ dir: 'x' }] }), /startFrame/)
  assert.throws(() => planLayer(withEvents([]), { custom: [{ dir: 'x', startFrame: 0, z: 500 }] }), /z 要是 0–100/)
  assert.throws(() => planLayer(withEvents([]), { custom: Array.from({ length: 7 }, (_, k) => ({ dir: `d${k}`, startFrame: k })) }), /最多 6 个/)
})

test('计划：prepareCustoms 从工作区加载、补 endFrame、合并 params；planId 随源码变化；层比窗口长时提示', () => {
  const ws = tmp()
  writeLayer(ws, 'motion/a', { 'layer.json': LAYER({ durationFrames: 90 }), 'main.js': okMain })
  const plan = () => planLayer(withEvents([]), { captions: false, custom: [{ dir: 'motion/a', startFrame: 10, params: { n: 2 } }, { id: 'short', dir: 'motion/a', startFrame: 0, endFrame: 20 }] })
  const p1 = plan()
  const { loaded, warnings } = prepareCustoms(p1, ws)
  assert.equal(loaded.size, 2)
  assert.equal(p1.customs.find((c) => c.id === 'custom-1')!.endFrame, Math.min(p1.totalFrames, 100))
  assert.ok(warnings.some((w) => /short.*90 帧.*20 帧/.test(w)))
  const id1 = planId(p1)
  writeLayer(ws, 'motion/a', { 'main.js': okMain + '\n' })
  const p2 = plan()
  prepareCustoms(p2, ws)
  assert.notEqual(planId(p2), id1)
  const p3 = plan()
  attachCustoms(p3, loaded)
  assert.equal(planId(p3), id1)
  // 没有自定义层时 planId 与旧版一致（不带 c 字段）
  const plain = planLayer(withEvents([]), { captions: false })
  assert.equal(plain.customs.length, 0)
  assert.throws(() => prepareCustoms(plan(), undefined), (e: any) => e instanceof CustomLayerError && e.report.stage === 'path')
})

test('overlay：自定义层按 z 排进 overlay 链（z<50 在内置层下、z≥50 在上），setpts 对齐 startFrame，音效输入序号顺延', () => {
  const ov = overlayArgs({ base: 'b.mp4', layer: 'l.mov', out: 'o.mp4', width: 1080, height: 1920, fps: 30, sfx: 's.wav', baseHasAudio: true, customs: [{ layer: 'hi.mov', startFrame: 30, z: 60 }, { layer: 'lo.webm', startFrame: 0, z: 40 }] })
  assert.deepEqual(ov.slice(0, 13), ['-y', '-hide_banner', '-loglevel', 'error', '-i', 'b.mp4', '-i', 'l.mov', '-i', 'hi.mov', '-c:v', 'libvpx-vp9', '-i'])
  const fc = ov[ov.indexOf('-filter_complex') + 1].split(';')
  assert.deepEqual(fc.filter((x) => /overlay/.test(x)), [
    '[base][c3]overlay=0:0:eof_action=pass:format=auto[o0]',
    '[o0][layer]overlay=0:0:eof_action=pass:format=auto[o1]',
    '[o1][c2]overlay=0:0:eof_action=pass:format=auto,format=yuv420p[v]',
  ])
  assert.ok(fc.includes('[2:v]format=rgba,setpts=PTS-STARTPTS+30/(30*TB)[c2]'))
  assert.ok(fc.includes('[0:a][4:a]amix=inputs=2:normalize=0:duration=first:dropout_transition=0[a]'))
  // 没有自定义层时与旧版完全一致
  const plain = overlayArgs({ base: 'b.mp4', layer: 'l.mov', out: 'o.mp4', width: 1080, height: 1920, fps: 30, baseHasAudio: false })
  assert.ok(plain[plain.indexOf('-filter_complex') + 1].endsWith('[base][layer]overlay=0:0:eof_action=pass:format=auto,format=yuv420p[v]'))
})

// ---------- 预览 / 自检 / 报告（假宿主） ----------

function loaded(files: Record<string, string> = {}) {
  const ws = tmp()
  return loadCustomDir(writeLayer(ws, 'motion/x', { 'layer.json': LAYER(), 'main.js': okMain, ...files }), 'motion/x')
}

test('预览：默认渲第 0 / 中间 / 最后一帧并写 PNG；自检换一个新窗口倒序再渲；白名单只含本层目录与字体', async () => {
  const f = fakeHost()
  const out = tmp()
  const r = await previewCustom({ layer: loaded(), env: env(f.host), outDir: out, frames: [5, 99, -1] })
  assert.equal(r.ok, true)
  if (!r.ok) return
  assert.deepEqual(r.frames.map((x) => x.frame), [0, 5, 14, 29])
  assert.ok(r.frames.every((x) => existsSync(x.path)))
  assert.ok(r.warnings.some((w) => /99.*已忽略/.test(w)))
  assert.equal(f.wins(), 2)
  assert.deepEqual(f.opened[0], { root: join(out, 'page'), font: FONT })
  assert.ok(existsSync(join(out, 'page', 'page.html')))
  // 自检抽样：首 / 中 / 尾 + 均匀 8 帧 + 种子 4 帧（30 帧的层至少 11 帧），窗口 B 倒序
  assert.ok(f.frames[1].length >= 11, String(f.frames[1]))
  assert.deepEqual(f.frames[1], [...f.frames[1]].sort((a, b) => b - a))
  for (const x of [0, 14, 29, 3, 26]) assert.ok(f.frames[1].includes(x), `抽样缺第 ${x} 帧`)
})

test('自检：非首中尾的抽样帧不一致也能查出来；抽样按层 hash 定种子（同一层每次一样）；超出时间预算只比首 / 中 / 尾', async () => {
  const nd = fakeHost({ frame: (f, win) => ({ ok: true, png: png(255, f === 10 && win === 2 ? 99 : f) }) })
  const r = await previewCustom({ layer: loaded(), env: env(nd.host), outDir: tmp() })
  assert.equal(!r.ok && r.report.stage, 'nondeterministic')
  assert.deepEqual((r as any).report.frames, [10])
  assert.deepEqual(probeFrames(30, 'abc'), probeFrames(30, 'abc'))
  assert.notDeepEqual(probeFrames(900, 'abc'), probeFrames(900, 'abd'))
  assert.deepEqual(probeFrames(1, 'x'), [0])
  // 时间预算：假时钟每次调用 +1 秒，预算 0 → 只渲首 / 中 / 尾
  const c = loaded()
  const f = fakeHost()
  const out = tmp()
  const a = await assembleCustom(c, {}, env(f.host), join(out, 'page'), out)
  let t = 0
  const res = await checkCustom(c, a, env(f.host), [], undefined, { budgetMs: 0, now: () => (t += 1000) })
  assert.deepEqual(res.compared, [0, 14, 29])
  assert.deepEqual(f.frames[1], [29, 14, 0])
})

test('自检：同一帧两个窗口结果不同 → nondeterministic（附帧号）；抽样帧全透明 → blank', async () => {
  const nd = fakeHost({ frame: (f, win) => ({ ok: true, png: png(255, f === 14 && win === 2 ? 99 : f) }) })
  const r = await previewCustom({ layer: loaded(), env: env(nd.host), outDir: tmp() })
  assert.equal(r.ok, false)
  if (r.ok) return
  assert.equal(r.report.stage, 'nondeterministic')
  assert.deepEqual(r.report.frames, [14])
  assert.match(r.report.hint, /__rk\.random/)
  assert.ok(r.report.snapshot && existsSync(r.report.snapshot))
  const blank = fakeHost({ frame: () => ({ ok: true, png: png(0) }) })
  const b = await previewCustom({ layer: loaded(), env: env(blank.host), outDir: tmp() })
  assert.equal(!b.ok && b.report.stage, 'blank')
  assert.match(reportText((b as any).report), /全部透明.*建议/)
})

test('报告：V8 Array buffer 分配失败归 memory，保留原文 / 帧号 / 行号 / 控制台', async () => {
  const message = 'RangeError: Array buffer allocation failed'
  const h = fakeHost({
    frame: (f) => ({ ok: false, stage: 'frame', frame: f, message, stack: `${message}\n    at window.__frame (file:///C:/x/page.html:999:9)` }),
    diag: { console: ['error: allocation failed'], blocked: [] },
  })
  const r = await previewCustom({ layer: loaded(), env: env(h.host), outDir: tmp() })
  assert.equal(r.ok, false)
  if (r.ok) return
  assert.equal(r.report.stage, 'memory')
  assert.equal(r.report.message, message)
  assert.equal(r.report.frame, 0)
  assert.match(r.report.where ?? '', /^main\.js:\d+:9$/)
  assert.deepEqual(r.report.console, ['error: allocation failed'])
  assert.match(r.report.hint, /内存用量太大/)
})

test('报告：普通 RangeError 仍是真正的 frame 异常，不误归 memory', async () => {
  const message = 'RangeError: Invalid array length'
  const h = fakeHost({ frame: (f) => ({ ok: false, stage: 'frame', frame: f, message }) })
  const r = await previewCustom({ layer: loaded(), env: env(h.host), outDir: tmp() })
  assert.equal(r.ok, false)
  if (r.ok) return
  assert.equal(r.report.stage, 'frame')
  assert.equal(r.report.message, message)
  assert.equal(r.report.frame, 0)
  assert.doesNotMatch(r.report.hint, /内存用量太大/)
})

test('报告：脚本异常带 main.js 行号 / 控制台末尾 / 建议；超时、DOM 超限、setup 失败、被拦请求都有对应 stage', async () => {
  const c = loaded()
  const throwing = fakeHost({
    frame: (f) => (f < 14 ? { ok: true, png: png(255, f) } : { ok: false, stage: 'frame', frame: f, message: "TypeError: Cannot read properties of null (reading 'style')", stack: 'TypeError: x\n    at window.__frame (file:///C:/x/page.html:999:9)' }),
    diag: { console: ['warn: 找不到 #bar'], blocked: [] },
  })
  const r = await previewCustom({ layer: c, env: env(throwing.host), outDir: tmp() })
  assert.equal(r.ok, false)
  if (r.ok) return
  assert.equal(r.report.stage, 'frame')
  assert.equal(r.report.frame, 14)
  assert.match(r.report.where ?? '', /^main\.js:\d+:9$/)
  assert.deepEqual(r.report.console, ['warn: 找不到 #bar'])
  assert.match(r.report.hint, /__setup/)
  assert.equal(r.frames.length, 1) // 第 0 帧截到了
  assert.equal(r.report.snapshot, r.frames[0].path)

  const slow = fakeHost({ frame: (f) => ({ ok: false, stage: 'timeout', frame: f, message: `第 ${f} 帧超过 2 秒没有画完` }) })
  const s = await previewCustom({ layer: c, env: env(slow.host), outDir: tmp() })
  assert.equal(!s.ok && s.report.stage, 'timeout')
  assert.match((s as any).report.hint, /死循环/)

  const dom = fakeHost({ frame: (f) => ({ ok: false, stage: 'dom-limit', frame: f, message: 'DOM 节点 6000 个，超过 5000' }) })
  assert.match(((await previewCustom({ layer: c, env: env(dom.host), outDir: tmp() })) as any).report.hint, /canvas/)

  const setup = fakeHost({ setup: async () => ({ ok: false, stage: 'setup-timeout', message: '__setup 超过 5 秒没有返回' }) })
  const st = await previewCustom({ layer: c, env: env(setup.host), outDir: tmp() })
  assert.equal(!st.ok && st.report.stage, 'setup-timeout')

  const blocked = fakeHost({ frame: (f) => ({ ok: false, stage: 'frame', frame: f, message: 'Error: 图片加载 / 解码失败：file:///C:/Windows/win.ini（只能用本层 assets/ 里的图片）' }), diag: { console: [], blocked: ['file:///C:/Windows/win.ini'] } })
  const bl = await previewCustom({ layer: c, env: env(blocked.host), outDir: tmp() })
  assert.equal(!bl.ok && bl.report.stage, 'blocked')
  assert.deepEqual((bl as any).report.blocked, ['file:///C:/Windows/win.ini'])
  assert.match(reportText((bl as any).report), /被拦截的请求：file:\/\/\/C:\/Windows\/win\.ini/)

  const noCustom: RenderHost = { name: 'old', async open() { throw new Error('x') } }
  const nh = await previewCustom({ layer: c, env: env(noCustom), outDir: tmp() })
  assert.equal(!nh.ok && nh.report.stage, 'host')
  assert.match(hintFor('frame', '自定义层不允许调用 Math.random：x'), /__rk\.random/)
})

// ---------- 工具 ----------

const ctxOf = (workspace?: string): PluginContext => ({ dataDir: tmp(), settings: { fontsDir: join(FONT, '..') }, log() {}, progress() {}, cloud: async () => ({}), ...(workspace ? { workspace } : {}) }) as unknown as PluginContext

test('render.preview：没有工作区 / 越界 / lint 失败都返回 { ok: false, report }（不抛异常）；静态检查过了但没有宿主 → host', async () => {
  setRenderHost(undefined)
  const tool = renderKit.tools.find((t) => t.name === 'render.preview')!
  assert.equal(tool.estimate!({} as any, 'local').totalCredits, 0)
  const ws = tmp()
  writeLayer(ws, 'motion/bad', { 'layer.json': LAYER(), 'main.js': `${okMain}setInterval(draw, 16)\n` })
  writeLayer(ws, 'motion/ok', { 'layer.json': LAYER(), 'main.js': okMain })
  const r1 = (await tool.run({ dir: 'motion/ok' }, ctxOf())) as any
  assert.equal(r1.ok, false)
  assert.equal(r1.report.stage, 'path')
  const r2 = (await tool.run({ dir: '../../etc' }, ctxOf(ws))) as any
  assert.equal(r2.report.stage, 'path')
  const r3 = (await runPreview({ dir: 'motion/bad' }, ctxOf(ws))) as any
  assert.equal(r3.report.stage, 'lint')
  assert.equal(r3.report.where, 'main.js:2')
  const r4 = (await runPreview({ dir: 'motion/ok' }, ctxOf(ws))) as any
  assert.equal(r4.report.stage, 'host')
  const r5 = (await runPreview({ dir: 'motion/ok', width: 333 }, ctxOf(ws))) as any
  assert.match(r5.report.message, /画布尺寸/)
})

test('render.layer：自定义层越界时抛中文错误（带报告摘要），不进渲染', async () => {
  const f = fakeHost()
  setRenderHost(f.host)
  const tool = renderKit.tools.find((t) => t.name === 'render.layer')!
  await assert.rejects(tool.run({ timeline: makeTimeline(3), custom: [{ dir: '../outside', startFrame: 0 }] } as any, ctxOf(tmp())), /自定义层 \.\.\/outside 路径失败.*建议/)
  assert.equal(f.wins(), 0)
  setRenderHost(undefined)
})

test('render.templates：内置组件 + 契约 + 示例；example 返回源码；install 只写进工作区 _templates / _skills', async () => {
  const r = (await runTemplates({}, ctxOf())) as any
  assert.ok(r.components.length >= 13)
  assert.deepEqual(r.custom.examples.map((e: any) => e.name), ['bar-chart', 'counter', 'shape-sequence'])
  assert.match(r.custom.guide, /^---\nname: render-custom-layer\ndescription: /)
  const ex = (await runTemplates({ example: 'counter' }, ctxOf())) as any
  assert.match(ex.example.files['main.js'], /__rk\.random/)
  assert.match(((await runTemplates({ example: 'nope' }, ctxOf())) as any).warning, /没有示例/)
  await assert.rejects(runTemplates({ install: true }, ctxOf()), /没有任务工作区/)
  const ws = tmp()
  const inst = installGuides(ws)
  assert.ok(inst.files.includes('_skills/render-custom-layer/SKILL.md'))
  assert.ok(existsSync(join(ws, '_templates', 'custom', 'bar-chart', 'main.js')))
  // 装好的示例本身就能通过加载 / lint
  assert.equal(loadCustomLayer('_templates/custom/counter', ws).manifest.durationFrames, 60)
  // _templates 被换成 junction 时拒绝写
  const ws2 = tmp()
  symlinkSync(tmp(), join(ws2, '_templates'), 'junction')
  assert.throws(() => installGuides(ws2), /链接|不在工作区/)
})

test('内置示例：都能通过加载与 lint；内嵌副本与磁盘文件一致；SKILL.md 是 dsh skill 格式（YAML frontmatter name + description）', () => {
  const root = join(import.meta.dirname, '..')
  for (const e of CUSTOM_EXAMPLES) {
    const l = loadCustomDir(join(root, 'examples', 'custom', e.name), e.name)
    assert.ok(l.manifest.durationFrames > 0 && l.manifest.durationFrames <= 900, e.name)
    assert.deepEqual(l.warnings, [], e.name)
  }
  assert.equal(readFileSync(join(root, 'src', 'custom-examples.gen.ts'), 'utf8').replace(/\r\n/g, '\n'), generate(), '内嵌副本过期：运行 node scripts/gen-custom-examples.mjs')
  const fm = /^---\n([\s\S]*?)\n---\n/.exec(CUSTOM_GUIDE)![1]
  assert.match(fm, /^name: render-custom-layer$/m)
  assert.match(fm, /^description: .{20,}$/m)
  assert.ok(Buffer.byteLength(CUSTOM_GUIDE) < 8 * 1024)
})
