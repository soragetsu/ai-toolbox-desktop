/**
 * 自定义层页面运行时在真实 Chromium（本机 Chrome / Edge headless）里的离线测试：
 * 已知的绕过手法（Date 构造器、Performance.prototype、crypto、timeline、iframe 新 realm 的各种入口、WebRTC、canvas 超大……）
 * 都必须被拦下，且干净的层不能误报。不经 rk-layer 协议（file: 加载），所以 ready() 必须拒绝（协议检查）。
 * 协议 / 分区 / 代理 / WebRTC 策略 / 杀进程这几层只有 Electron 能验，见 custom-e2e.test.ts。
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { customPageHtml } from '../src/index'
import { findChromium, runInChromium } from './chromium'
import { fontPath } from './electron'

const font = fontPath()

const browser = findChromium()
const skip = browser ? false : '本机没有 Chrome / Edge（可设 RK_CHROMIUM 指向浏览器可执行文件）'

const page = (main: string, extra: { css?: string; html?: string; seekCss?: boolean } = {}) =>
  customPageHtml({ width: 360, height: 640, fps: 30, manifest: { kind: 'render-kit.custom', version: 1, durationFrames: 30, ...(extra.seekCss ? { seekCss: true } : {}) }, sources: { 'main.js': main, ...(extra.css ? { 'style.css': extra.css } : {}), ...(extra.html ? { 'index.html': extra.html } : {}) }, params: {} }).html

const ATTACKS = `
window.__results = {}
const R = window.__results
const t = (k, fn) => { try { const v = fn(); R[k] = 'LEAK:' + String(v).slice(0, 80) } catch (e) { R[k] = 'blocked' } }
const iframeFromParser = () => new DOMParser().parseFromString('<iframe></iframe>', 'text/html').body.firstChild
t('dateCtor', () => new (new Date(0).constructor)())
t('dateProtoCtor', () => new (Object.getPrototypeOf(new Date(0)).constructor)())
t('dateNow', () => Date.now())
t('dateCall', () => Date())
t('reflectDate', () => Reflect.construct(Date, []))
t('dateSubclass', () => { class X extends Date {} return new X().getTime() })
t('perfNow', () => performance.now())
t('perfProto', () => Performance.prototype.now.call(performance))
t('perfTimeOrigin', () => performance.timeOrigin)
t('perfTiming', () => performance.timing.navigationStart)
t('perfEntries', () => performance.getEntries().length)
t('perfObserver', () => new PerformanceObserver(() => {}))
t('cryptoRandom', () => crypto.getRandomValues(new Uint8Array(4)).join())
t('cryptoProto', () => Crypto.prototype.getRandomValues.call(crypto, new Uint8Array(4)).join())
t('randomUUID', () => crypto.randomUUID())
t('subtle', () => crypto.subtle.generateKey)
t('intlNow', () => new Intl.DateTimeFormat().format())
t('intlParts', () => new Intl.DateTimeFormat().formatToParts().length)
t('mathRandom', () => Math.random())
t('mathRestore', () => { Math.random = () => 0.5; return Math.random() })
t('temporal', () => Temporal.Now.instant())
t('setTimeout', () => setTimeout(() => {}, 1))
t('raf', () => requestAnimationFrame(() => {}))
t('rtc', () => new RTCPeerConnection({ iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] }))
t('webkitRtc', () => new webkitRTCPeerConnection({}))
t('fetch', () => fetch('https://example.com'))
t('xhr', () => new XMLHttpRequest())
t('ws', () => new WebSocket('wss://example.com'))
t('beacon', () => navigator.sendBeacon('https://example.com', 'x'))
t('beaconProto', () => Navigator.prototype.sendBeacon.call(navigator, 'https://example.com', 'x'))
t('worker', () => new Worker('data:text/javascript,1'))
t('iframeCreate', () => document.createElement('iframe'))
t('iframeCreateNS', () => document.createElementNS('http://www.w3.org/1999/xhtml', 'iframe'))
t('iframeToStringToggle', () => { const o = { n: 0, toString() { return this.n++ ? 'iframe' : 'div' } }; const el = document.createElement(o); return el.tagName === 'IFRAME' ? 'IFRAME' : (() => { throw new Error('ok') })() })
t('objectCreate', () => document.createElement('object'))
t('embedCreate', () => document.createElement('embed'))
t('linkCreate', () => document.createElement('link'))
t('metaCreate', () => document.createElement('meta'))
t('scriptCreate', () => document.createElement('script'))
t('innerHTML', () => { __rk.stage.innerHTML = '<iframe></iframe>'; return window.length })
t('outerHTML', () => { const d = document.createElement('div'); __rk.stage.appendChild(d); d.outerHTML = '<iframe></iframe>'; return window.length })
t('adjacentHTML', () => { __rk.stage.insertAdjacentHTML('beforeend', '<iframe></iframe>'); return window.length })
t('svgForeignObject', () => { __rk.stage.innerHTML = '<svg><foreignObject><iframe></iframe></foreignObject></svg>'; return window.length })
t('parserAppend', () => { document.body.appendChild(iframeFromParser()); return window.length })
t('parserAppendMany', () => { document.body.append('x', iframeFromParser()); return window.length })
t('parserReplaceWith', () => { const d = document.createElement('div'); document.body.appendChild(d); d.replaceWith(iframeFromParser()); return window.length })
t('rangeInsert', () => { const r = document.createRange(); r.selectNodeContents(document.body); r.insertNode(iframeFromParser()); return window.length })
t('fragmentAppend', () => { const f = document.createRange().createContextualFragment('<div><iframe></iframe></div>'); document.body.appendChild(f); return window.length })
t('templateClone', () => { const tp = document.createElement('template'); tp.innerHTML = '<iframe></iframe>'; document.body.appendChild(tp.content.cloneNode(true)); return window.length })
t('closedShadow', () => { const h = document.createElement('div'); document.body.appendChild(h); const sr = h.attachShadow({ mode: 'closed' }); sr.appendChild(iframeFromParser()); return window.length })
t('shadowInner', () => { const h = document.createElement('div'); document.body.appendChild(h); const sr = h.attachShadow({ mode: 'open' }); sr.innerHTML = '<iframe></iframe>'; return window.length })
t('nestedShadowInsert', () => { const host = document.createElement('div'); const sr = host.attachShadow({ mode: 'closed' }); const d = new DOMParser().parseFromString('<iframe></iframe>', 'text/html'); sr.append(document.adoptNode(d.body.firstChild)); document.body.appendChild(host); return window.length })
t('tableCaption', () => { const tb = document.createElement('table'); document.body.appendChild(tb); tb.caption = new DOMParser().parseFromString('<table><caption><iframe></iframe></caption></table>', 'text/html').querySelector('caption'); return window.length })
t('bodySetter', () => { const b = new DOMParser().parseFromString('<body><iframe></iframe></body>', 'text/html').body; document.body = b; return window.length })
t('setHTMLUnsafe', () => { __rk.stage.setHTMLUnsafe('<iframe></iframe>'); return window.length })
t('parseHTMLUnsafe', () => Document.parseHTMLUnsafe('<div><template shadowrootmode="closed"><iframe></iframe></template></div>'))
t('docWrite', () => { document.write('<iframe></iframe>'); return window.length })
t('execCommand', () => document.execCommand('insertHTML', false, '<iframe></iframe>'))
t('designMode', () => { document.designMode = 'on'; return document.designMode === 'on' ? 'on' : (() => { throw new Error('off') })() })
t('callHijack', () => { try { Function.prototype.call = function () { return 'hijacked' } } catch {} ; return Function.prototype.call.toString().includes('native') ? (() => { throw new Error('ok') })() : 'hijacked' })
t('applyHijack', () => { try { Reflect.apply = () => 'hijacked' } catch {} ; return Reflect.apply.toString().includes('native') ? (() => { throw new Error('ok') })() : 'hijacked' })
t('contentWindowProto', () => Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow').get.call(iframeFromParser()))
t('canvasHuge', () => { const c = document.createElement('canvas'); c.width = 100000; return c.width })
t('canvasArea', () => { const c = document.createElement('canvas'); c.width = 8000; c.height = 8000; return c.width })
t('canvasAttrThenContext', () => { const c = document.createElement('canvas'); c.setAttribute('width', '100000'); return c.getContext('2d') })
t('offscreenHuge', () => new OffscreenCanvas(100000, 10))
t('offscreenCtor', () => new (new OffscreenCanvas(10, 10).constructor)(100000, 10))
t('animateNoSeek', () => document.body.animate([{ opacity: 0 }, { opacity: 1 }], 1000))
t('lastModifiedIsFixed', () => { if (document.lastModified !== '01/01/2000 00:00:00') return document.lastModified; throw new Error('fixed') })
t('eventTimeStampIsZero', () => { const v = new Event('x').timeStamp; if (v !== 0) return v; throw new Error('zero') })
R.windowLength = window.length
R.window0 = typeof window[0]
`

test('Chromium：已知的时钟 / 随机 / 新 realm / 网络 / canvas 绕过全部被拦，且 setup 因违规失败（失败即关闭）', { skip, timeout: 120_000 }, async () => {
  const r = await runInChromium(browser!, page(`${ATTACKS}\nwindow.__frame = () => {}\n`), font)
  const leaks = Object.entries(r.results).filter(([k, v]) => typeof v === 'string' && v.startsWith('LEAK') && !['windowLength', 'window0'].includes(k))
  assert.deepEqual(leaks, [], `有绕过：${JSON.stringify(leaks)}`)
  assert.equal(r.results.windowLength, 0)
  assert.equal(r.results.window0, 'undefined')
  assert.equal(r.frames, 0)
  assert.deepEqual(r.diag.lockFailures, [], `锁失败：${r.diag.lockFailures}`)
  assert.ok(r.diag.violations > 0)
  // 违规后 setup / 帧都必须失败
  assert.equal(r.setup.ok, false)
  assert.match(r.setup.message, /不允许创建/)
  assert.equal(r.ready.ok, false)
  assert.match(r.ready.message, /rk-layer/)
})

test('Chromium：干净的层不误报；timeline.currentTime 返回帧时间；背景图只认 assets/（file: 下必须失败且说明原因）；canvas 正常尺寸可用', { skip, timeout: 120_000 }, async () => {
  const main = `
window.__results = {}
window.__setup = (ctx) => { ctx.stage.innerHTML = '<div id="a" style="width:100px;height:100px;background:red"></div><svg width="10" height="10"><rect width="10" height="10" fill="blue"/></svg><canvas id="c" width="1080" height="1920"></canvas>' }
window.__frame = (f, ctx) => {
  document.getElementById('a').style.left = f + 'px'
  const g = document.getElementById('c').getContext('2d'); g.fillRect(0, 0, 10, 10)
  const r = __rk.random(7)
  window.__results['tl' + f] = document.timeline.currentTime
  window.__results['rand' + f] = r()
  window.__results['dateFixed'] = new Date(0).getTime()
}
`
  const r = await runInChromium(browser!, page(main), font)
  assert.deepEqual(r.diag.lockFailures, [])
  assert.equal(r.setup.ok, true, JSON.stringify(r.setup))
  assert.equal(r.frame0.ok, true, JSON.stringify(r.frame0))
  assert.equal(r.frame1.ok, true, JSON.stringify(r.frame1))
  assert.equal(r.results.tl0, 0)
  assert.ok(Math.abs(r.results.tl1 - 1000 / 30) < 1e-6)
  assert.equal(r.results.rand0, r.results.rand1)
  assert.equal(r.results.dateFixed, 0)
  // CSS 背景图指向本层外：file: 加载下 url 不是 rk-layer://layer/assets/ → 明确报错
  const bg = await runInChromium(browser!, page('window.__frame = () => {}\n', { css: '#stage { background-image: url(../../../Windows/win.ini) }' }), font)
  assert.equal(bg.setup.ok, false)
  assert.match(bg.setup.message, /背景图.*只能引用本层 assets/)
  const svg = await runInChromium(browser!, page('window.__frame = () => {}\n', { html: '<svg><image href="file://rk-test.invalid/share/x.png" width="10" height="10"/></svg>' }), font)
  assert.equal(svg.setup.ok, false)
  assert.match(svg.setup.message, /SVG 图片|背景图/)
})

test('Chromium：seekCss 时 element.animate 可用且按帧定位；静态 index.html 里的 iframe 也会让 setup 失败', { skip, timeout: 120_000 }, async () => {
  const seek = await runInChromium(browser!, page(`window.__results = {}\nwindow.__setup = (c) => { c.stage.innerHTML = '<div id="b"></div>'; document.getElementById('b').animate([{ opacity: 0 }, { opacity: 1 }], { duration: 1000, fill: 'both' }) }\nwindow.__frame = (f) => { window.__results['op' + f] = 1 }\n`, { seekCss: true }), font)
  assert.equal(seek.frame1.ok, true, JSON.stringify(seek.frame1))
  const stat = await runInChromium(browser!, page('window.__frame = () => {}\n', { html: '<div><iframe></iframe></div>' }), font)
  assert.equal(stat.setup.ok, false)
  assert.match(stat.setup.message, /不允许创建/)
})
