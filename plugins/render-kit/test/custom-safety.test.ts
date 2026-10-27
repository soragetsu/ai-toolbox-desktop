/**
 * 自定义层安全相关的离线测试：路径穿越 id、报错去本机路径、lint 新规则、Electron 宿主控制流（假 Electron：
 * 协议 / 默认拒绝 / 黑洞代理 / WebRTC / 失败即关闭 / 超时与内存超限杀进程 / 子 frame / 并发上限）。
 * 页面运行时在真实 Chromium 里的测试见 custom-chromium.test.ts，真 Electron 见 custom-e2e.test.ts。
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import renderKit, {
  BLACKHOLE_PROXY, LayerError, RK_PAGE_URL, RK_SCHEME, attachCustoms, customChildPath, electronHost, lintCustom, planLayer, prepareCustoms,
  renderLayer, runPreview, safeRmDir, scrubPaths, semaphore, setRenderHost, writeCustomSnapshot, type CustomSurface, type ElectronLike,
} from '../src/index'
import { FONT, LAYER, ctxOf, ev, fakeHost, loaded, okMain, png, tmp, withEvents, writeLayer } from './custom-helpers'
import { makeTimeline } from './fixture'

// ---------- 路径穿越（实例 id 会拼进渲染目录） ----------

test('穿越 id：事件 id / custom[].id 含 .. \\ / 盘符 / 设备名 → 计划阶段报错；手工构造的计划在 rm / 写入前就被拒，工作区外的目录不受影响', async () => {
  const evil = ['..\\..\\..\\Users\\x', '../../etc', 'a/b', 'C:x', 'nul', 'x'.repeat(41), 'a b', '..']
  for (const id of evil) {
    assert.throws(() => planLayer(withEvents([ev(id, 'custom', { dir: 'motion/a' })]), { captions: false }), (e: any) => e instanceof LayerError && /不能用作自定义层/.test(e.message), id)
    assert.throws(() => planLayer(withEvents([]), { captions: false, custom: [{ id, dir: 'motion/a', startFrame: 0 }] }), (e: any) => e instanceof LayerError && /不合法/.test(e.message), id)
  }
  assert.equal(planLayer(withEvents([ev('e_5-ok', 'custom', { dir: 'motion/a' })]), { captions: false }).customs[0].id, 'e_5-ok')
  // 每个拼接点自己也校验
  const parent = tmp()
  const victimName = `rk-victim-${process.pid}-${Date.now()}`
  const victim = join(parent, '..', victimName)
  mkdirSync(victim, { recursive: true })
  writeFileSync(join(victim, 'keep.txt'), 'keep')
  for (const id of ['..', `../${victimName}`, `..\\${victimName}`, 'a/b', 'nul']) assert.throws(() => customChildPath(parent, id), /不合法|不在预期目录/, id)
  await assert.rejects(safeRmDir(victim, parent), /不在预期目录/)
  const c = loaded()
  await assert.rejects(writeCustomSnapshot(c, parent, `../${victimName}`), /不合法/)
  const plan = planLayer(withEvents([]), { captions: false })
  const badId = `..\\..\\${victimName}`
  ;(plan.customs as any).push({ id: badId, dir: 'motion/x', startFrame: 0, endFrame: 10, z: 40, params: {} })
  await assert.rejects(renderLayer(plan, { outDir: join(parent, 'out'), host: fakeHost().host, ffmpeg: 'ffmpeg', ffprobe: 'ffprobe', fontPath: FONT, customs: new Map([[badId, c]]) }), /不合法/)
  assert.throws(() => attachCustoms(plan, new Map([[badId, c]])), /不合法/)
  assert.throws(() => prepareCustoms(plan, tmp()), /不合法/)
  assert.equal(readFileSync(join(victim, 'keep.txt'), 'utf8'), 'keep')
  // 要清理的目录是 junction：拒绝（不跟进去删）
  const target = tmp()
  writeFileSync(join(target, 'keep.txt'), 'keep')
  symlinkSync(target, join(parent, 'jn'), 'junction')
  await assert.rejects(safeRmDir(join(parent, 'jn'), parent), /链接/)
  assert.ok(existsSync(join(target, 'keep.txt')))
  const snap = await writeCustomSnapshot(c, parent, 'ok-1')
  assert.equal(snap, join(parent, 'ok-1'))
  assert.ok(existsSync(join(snap, 'main.js')))
})

// ---------- 报错去掉本机路径 ----------

test('报错去路径：工作区 / 数据目录前缀（\\ 与 /、大小写、file:///）换成占位；render.preview / render.layer 的报错里不出现本机路径', async () => {
  const ws = tmp()
  const fwd = ws.replace(/\\/g, '/')
  const s = scrubPaths(`打不开 ${ws}\\motion\\a 与 ${fwd}/b 和 file:///${fwd.replace(/^\//, '')}/c${process.platform === 'win32' ? ` 以及 ${ws.toUpperCase()}\\d` : ''}`, [[ws, '<workspace>']])
  assert.ok(!s.includes(ws) && !s.includes(fwd), s)
  assert.match(s, /<workspace>\\motion\\a.*<workspace>\/b.*<workspace>\/c/)
  const ctx = ctxOf(ws)
  const r = (await runPreview({ dir: 'motion/none' }, ctx)) as any
  assert.equal(r.report.stage, 'path')
  assert.ok(!JSON.stringify(r.report).includes(ws), JSON.stringify(r.report))
  const f = fakeHost({ frame: () => ({ ok: false, stage: 'frame', message: `Error: boom at ${ctx.dataDir}\\render\\x`, stack: '' }) })
  setRenderHost(f.host)
  writeLayer(ws, 'motion/ok', { 'layer.json': LAYER(), 'main.js': okMain })
  const r2 = (await runPreview({ dir: 'motion/ok' }, ctx)) as any
  assert.equal(r2.ok, false)
  assert.ok(!r2.report.message.includes(ctx.dataDir), r2.report.message)
  assert.match(r2.report.message, /<data>/)
  const tool = renderKit.tools.find((t) => t.name === 'render.layer')!
  await assert.rejects(tool.run({ timeline: makeTimeline(3), custom: [{ dir: 'motion/none', startFrame: 0 }] } as any, ctx), (e: any) => !e.message.includes(ws) && /不存在/.test(e.message))
  setRenderHost(undefined)
})

// ---------- lint 新规则 ----------

test('lint：crypto 随机 / WebRTC / performance 计时 / iframe 等元素 / document.write / 超大 canvas / assets 外的地址', () => {
  const at = (s: Record<string, string>) => lintCustom(s)?.message ?? ''
  assert.match(at({ 'main.js': `${okMain}crypto.getRandomValues(a)` }), /crypto/)
  assert.match(at({ 'main.js': `${okMain}new RTCPeerConnection()` }), /WebRTC/)
  assert.match(at({ 'main.js': `${okMain}performance.timeOrigin` }), /performance/)
  assert.match(at({ 'main.js': `${okMain}document.createElement('iframe')` }), /iframe/)
  assert.match(at({ 'main.js': `${okMain}el.innerHTML = '<iframe></iframe>'` }), /iframe/)
  assert.match(at({ 'main.js': `${okMain}document.write('x')` }), /document\.write/)
  assert.match(at({ 'main.js': `${okMain}canvas.width = 100000` }), /canvas 尺寸/)
  assert.match(at({ 'main.js': `${okMain}new OffscreenCanvas(10, 99999)` }), /canvas 尺寸/)
  assert.equal(at({ 'main.js': `${okMain}canvas.width = 1080` }), '')
  assert.match(at({ 'main.js': okMain, 'index.html': '<canvas width="10" height="99999"></canvas>' }), /canvas 尺寸/)
  assert.match(at({ 'main.js': okMain, 'index.html': '<img src="../secret.png">' }), /assets\/ 之外/)
  assert.match(at({ 'main.js': okMain, 'index.html': '<img src="C:\\Windows\\x.png">' }), /外部地址/)
  assert.match(at({ 'main.js': okMain, 'index.html': '<meta http-equiv="refresh" content="0">' }), /meta/)
  assert.match(at({ 'main.js': okMain, 'style.css': '#a { background: url(../../x.png) }' }), /assets\/ 之外/)
  assert.match(at({ 'main.js': okMain, 'style.css': '#a { background: url("\\\\host\\share\\x.png") }' }), /外部地址|assets\/ 之外/)
  assert.equal(at({ 'main.js': okMain, 'style.css': '#a { background: url(assets/a.png) } #b { mask: url(#m) } #c { background: url("data:image/png;base64,AA") }', 'index.html': '<img src="assets/a.png"><svg><use href="#s"/></svg>' }), '')
})

// ---------- Electron 宿主（假 Electron） ----------

function fakeElectron(o: { exec?: (code: string, win: any) => Promise<any>; proxy?: string; noProtocol?: boolean; noApp?: boolean; memMB?: () => number; policyStuck?: boolean } = {}) {
  const log = { handled: [] as string[], unhandled: [] as string[], handlers: new Map<string, any>(), proxy: undefined as any, crashed: 0, destroyed: 0, loadURL: [] as string[], loadFile: 0, prefs: [] as any[], windows: [] as any[], webRequest: undefined as any, cleared: 0 }
  class WC {
    listeners = new Map<string, ((...a: any[]) => void)[]>()
    policy = ''
    win: any
    debugger = { attach() {}, detach() {}, isAttached: () => true, sendCommand: async (m: string) => (m === 'Page.captureScreenshot' ? { data: png(255).toString('base64') } : {}) }
    on(ev: string, h: (...a: any[]) => void) { this.listeners.set(ev, [...(this.listeners.get(ev) ?? []), h]) }
    emit(ev: string, ...a: any[]) { for (const h of this.listeners.get(ev) ?? []) h(...a) }
    setWindowOpenHandler() {}
    setWebRTCIPHandlingPolicy(p: string) { if (!o.policyStuck) this.policy = p }
    getWebRTCIPHandlingPolicy() { return this.policy || 'default' }
    forcefullyCrashRenderer() { log.crashed++ }
    getOSProcessId() { return 4242 }
    executeJavaScript(code: string) {
      if (o.exec) return o.exec(code, this.win)
      if (code.includes('blank()')) return Promise.resolve(true)
      if (code.includes('diag()')) return Promise.resolve({ console: [], blocked: [] })
      return Promise.resolve({ ok: true })
    }
  }
  class Win {
    webContents = new WC()
    destroyed = false
    constructor(opts: any) { log.prefs.push(opts.webPreferences); log.windows.push(this); this.webContents.win = this }
    loadFile() { log.loadFile++; return Promise.resolve() }
    loadURL(u: string) { log.loadURL.push(u); return Promise.resolve() }
    destroy() { if (!this.destroyed) { this.destroyed = true; log.destroyed++ } }
    isDestroyed() { return this.destroyed }
  }
  const e: ElectronLike = {
    BrowserWindow: Win as any,
    session: {
      fromPartition: () => ({
        ...(o.noProtocol ? {} : { protocol: { handle: (s: string, h: any) => { log.handled.push(s); log.handlers.set(s, h) }, unhandle: (s: string) => { log.unhandled.push(s) } } }),
        webRequest: { onBeforeRequest: (l: any) => { log.webRequest = l } },
        setProxy: async (c: any) => { log.proxy = c },
        resolveProxy: async () => o.proxy ?? 'SOCKS5 127.0.0.1:9',
        setPermissionRequestHandler() {},
        setPermissionCheckHandler() {},
        on() {},
        clearStorageData: async () => { log.cleared++ },
      }),
    },
    ...(o.noApp ? {} : { app: { getAppMetrics: () => [{ pid: 4242, memory: { workingSetSize: (o.memMB?.() ?? 100) * 1024 } }] } }),
  }
  return { e, log }
}

const openOpts = () => { const root = join(tmp(), 'page'); mkdirSync(join(root, 'assets'), { recursive: true }); writeFileSync(join(root, 'page.html'), 'x'); return { width: 360, height: 640, root, font: FONT } }
const within = <T>(p: Promise<T>, ms = 2000, why = '超时') => Promise.race([p, new Promise<never>((_r, j) => setTimeout(() => j(new Error(why)), ms))])
const okExec = (code: string) => Promise.resolve(code.includes('blank()') ? true : { ok: true })

test('Electron 宿主：独立分区 + rk-layer 协议（不用 loadFile）+ file/http/https 默认拒绝 + 黑洞代理 + WebRTC 策略 + 加固的 webPreferences；关闭时全部撤掉', async () => {
  const { e, log } = fakeElectron()
  const s = await electronHost(e).openCustom!(openOpts())
  assert.deepEqual(log.handled, [RK_SCHEME, 'file', 'http', 'https'])
  assert.deepEqual(log.loadURL, [RK_PAGE_URL])
  assert.equal(log.loadFile, 0)
  assert.deepEqual(log.proxy, BLACKHOLE_PROXY)
  assert.equal(log.windows[0].webContents.policy, 'disable_non_proxied_udp')
  const p = log.prefs[0]
  for (const [k, v] of Object.entries({ sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, webSecurity: true, webviewTag: false, plugins: false, webgl: false, disableDialogs: true })) assert.equal(p[k], v, k)
  assert.match(p.partition, /^render-kit-custom-/)
  assert.equal((await log.handlers.get('file')({ url: 'file:///C:/Windows/win.ini' })).status, 403)
  assert.equal((await log.handlers.get('file')({ url: 'file://evil.example.com/share/x' })).status, 403)
  assert.equal((await log.handlers.get('https')({ url: 'https://example.com/' })).status, 403)
  assert.equal((await log.handlers.get(RK_SCHEME)({ url: RK_PAGE_URL, method: 'GET' })).status, 200)
  assert.equal((await log.handlers.get(RK_SCHEME)({ url: 'rk-layer://layer/assets/..%2f..%2fx.png', method: 'GET' })).status, 403)
  const verdict = (url: string) => new Promise((r) => log.webRequest({ url }, r))
  assert.deepEqual(await verdict(RK_PAGE_URL), {})
  assert.deepEqual(await verdict('file:///C:/Windows/win.ini'), { cancel: true })
  assert.deepEqual(await verdict('https://example.com/'), { cancel: true })
  assert.equal((await s.frame(0, 1000)).ok, true)
  await s.close()
  await s.close()
  assert.equal(log.destroyed, 1)
  assert.deepEqual(log.unhandled, [RK_SCHEME, 'file', 'http', 'https'])
  assert.equal(log.webRequest, null)
  assert.equal(log.cleared, 1)
})

test('Electron 宿主：缺协议 / 代理是 DIRECT / WebRTC 策略没生效 / 没注入 app → 拒绝渲染（失败即关闭），窗口与名额都回收', async () => {
  const cases: [Parameters<typeof fakeElectron>[0], RegExp][] = [[{ noProtocol: true }, /protocol/], [{ proxy: 'DIRECT' }, /黑洞代理/], [{ policyStuck: true }, /WebRTC/], [{ noApp: true }, /app/]]
  for (const [o, re] of cases) {
    const { e, log } = fakeElectron(o)
    const host = electronHost(e, { maxWindows: 1 })
    await assert.rejects(host.openCustom!(openOpts()), re)
    assert.equal(log.windows.filter((w) => !w.destroyed).length, 0)
    if (!o?.noApp) {
      // 名额回收：同一个宿主（maxWindows = 1）换成正常的 Electron 还能再开
      const good = fakeElectron()
      ;(e as any).session = good.e.session
      ;(e as any).BrowserWindow = good.e.BrowserWindow
      const s = await within(host.openCustom!(openOpts()), 2000, '名额没回收')
      await s.close()
    }
  }
})

test('Electron 宿主：帧超时 → 强制结束渲染进程 + 销毁窗口 + 释放名额，之后的调用直接返回失败', async () => {
  const { e, log } = fakeElectron({ exec: (code) => (code.includes('customFrame') ? new Promise(() => {}) : okExec(code)) })
  const host = electronHost(e, { maxWindows: 1 })
  const s = await host.openCustom!(openOpts())
  const r = (await s.frame(3, 50)) as any
  assert.equal(r.ok, false)
  assert.equal(r.stage, 'timeout')
  assert.equal(r.frame, 3)
  assert.equal(log.crashed, 1)
  await new Promise((res) => setTimeout(res, 10))
  assert.equal(log.destroyed, 1)
  assert.equal(((await s.frame(4, 50)) as any).stage, 'timeout')
  assert.equal(((await s.setup(50)) as any).ok, false)
  const s2: CustomSurface = await within(host.openCustom!(openOpts()), 2000, '名额没回收')
  await s2.close()
  await s.close()
})

test('Electron 宿主：内存超限（看门狗）/ 出现子 frame → 杀进程并返回 memory / blocked；主 frame 不算；页面加载超时也杀', async () => {
  let mem = 100
  const pending = fakeElectron({ memMB: () => mem, exec: (code) => (code.includes('customFrame') ? new Promise(() => {}) : okExec(code)) })
  const s = await electronHost(pending.e, { watchdogMs: 10, memoryMB: 1000 }).openCustom!(openOpts())
  const p = s.frame(1, 5000)
  mem = 5000
  const r = (await within(p)) as any
  assert.equal(r.stage, 'memory')
  assert.equal(pending.log.crashed, 1)
  await s.close()

  const fr = fakeElectron({ exec: (code, win) => { if (code.includes('customFrame')) { win.webContents.emit('frame-created', {}, { frame: { parent: {} } }); return new Promise(() => {}) } return okExec(code) } })
  const s2 = await electronHost(fr.e).openCustom!(openOpts())
  const r2 = (await within(s2.frame(2, 5000))) as any
  assert.equal(r2.stage, 'blocked')
  assert.match(r2.message, /子 frame/)
  assert.equal(fr.log.crashed, 1)
  assert.ok((await s2.diag()).blocked.includes('(子 frame)'))

  const main = fakeElectron({ exec: (code, win) => { if (code.includes('customFrame')) win.webContents.emit('frame-created', {}, { frame: { parent: null } }); return okExec(code) } })
  const s3 = await electronHost(main.e).openCustom!(openOpts())
  assert.equal((await s3.frame(0, 1000)).ok, true)
  assert.equal(main.log.crashed, 0)
  await s3.close()

  const hang = fakeElectron()
  const Base = hang.e.BrowserWindow as any
  hang.e.BrowserWindow = class extends Base { loadURL() { return new Promise(() => {}) } } as any
  await assert.rejects(electronHost(hang.e, { loadTimeoutMs: 30 }).openCustom!(openOpts()), /加载超时/)
  assert.equal(hang.log.crashed, 1)
  assert.equal(hang.log.windows[0].destroyed, true)
})

test('Electron 宿主：同时存在的自定义层窗口有上限，关一个才放下一个', async () => {
  const sem = semaphore(2)
  await sem.acquire(); await sem.acquire()
  let third = false
  const w = sem.acquire().then(() => { third = true })
  await new Promise((r) => setTimeout(r, 10))
  assert.equal(third, false)
  sem.release()
  await w
  assert.equal(third, true)
  const { e, log } = fakeElectron()
  const host = electronHost(e, { maxWindows: 2 })
  const a = await host.openCustom!(openOpts())
  const b = await host.openCustom!(openOpts())
  let opened = false
  const c = host.openCustom!(openOpts()).then((s) => { opened = true; return s })
  await new Promise((r) => setTimeout(r, 20))
  assert.equal(opened, false)
  assert.equal(log.windows.length, 2)
  await a.close()
  const cs = await within(c)
  assert.equal(opened, true)
  await b.close(); await cs.close()
})
