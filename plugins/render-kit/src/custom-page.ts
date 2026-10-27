/**
 * 自定义层页面（docs/AGENT-DRIVEN-CREATION.md §3.2）：宿主把 main.js / style.css / index.html 拼成一个静态 HTML，
 * 经专用协议 rk-layer://layer/page.html 伺服（custom-protocol.ts，不再用 file:）。
 * - CSP：脚本只放行这几段内联脚本的 sha256（没有 'unsafe-inline' / 'unsafe-eval'），connect / worker / frame / media / object 全部 'none'，
 *   图片 / 字体只认 rk-layer://layer（本层 assets/ + 内置字体）与 data:；协议处理再给 page.html 加一份 CSP 响应头；
 * - 运行时先于 main.js 执行，这里只是「让错误早、让结果确定」的一层，真正的网络 / 文件隔离在宿主（专用分区 + 协议白名单 +
 *   默认拒绝 file/http/https + 黑洞代理 + WebRTC 禁 UDP + webRequest 白名单 + 子 frame 即杀进程）：
 *   · 时钟：Date（含 new (new Date(0).constructor)() 这条路：Date.prototype.constructor 指向安全构造器）、Intl 无参格式化、
 *     Performance.prototype 上的 now / timeOrigin / timing / getEntries…、Event.timeStamp、document.lastModified、
 *     document.timeline.currentTime（返回当前帧时间）、Temporal；
 *   · 随机：Math.random、crypto.getRandomValues / randomUUID / subtle；
 *   · 定时器 / rAF / scheduler、网络 API（fetch / XHR / WebSocket / WebTransport / EventSource / RTCPeerConnection / sendBeacon …）、
 *     Worker / 弹窗 / 打印 / 音频；
 *   · 新 realm：createElement(NS) 拒绝 iframe / frame / object / embed / portal / fencedframe / script / link / meta / base，
 *     所有节点插入与 HTML 字符串入口先扫描、插入后再用 window.length 复核（多出子 frame 立即移除并报错），
 *     contentWindow / contentDocument 读即抛错，MutationObserver 兜底；document.write / execCommand / designMode / setHTMLUnsafe 禁用；
 *   · canvas 单边 / 面积上限（width / height 赋值、getContext、OffscreenCanvas）；
 *   所有替换都用 defineProperty 锁成不可改写，调用原函数一律走预先取到的 Reflect.apply（防 Function.prototype.call 被改），
 *   任何一处锁失败 → ready() 报错（失败即关闭）。
 * - 每帧：宿主调 __rk.customFrame(f) → await __frame(f, ctx) → seekCss 时把动画定到 f 对应的时间 → 等 <img>、CSS 背景 / 遮罩图、
 *   SVG <image> 解码与字体 → 复核隔离（无子 frame、无违规、canvas 未超限）；错误返回结构化对象，不让 executeJavaScript 抛异常。
 */
import { createHash } from 'node:crypto'
import { FONT_FAMILY } from './page'
import { CUSTOM_LIMITS, type CustomManifest, type LoadedCustom } from './custom'
import { RK_FONT_URL, RK_ORIGIN } from './custom-protocol'

export interface CustomPageInput {
  width: number
  height: number
  fps: number
  /** 兼容旧调用；字体一律经 rk-layer://layer/__rk/font.ttf 伺服，不再拼 file: 地址 */
  fontPath?: string
  manifest: CustomManifest
  sources: LoadedCustom['sources']
  /** 覆盖后的 params */
  params: Record<string, unknown>
}

const sha = (s: string) => `'sha256-${createHash('sha256').update(s, 'utf8').digest('base64')}'`
const jsonInScript = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c').replace(/[\u2028\u2029]/g, (c) => (c === '\u2028' ? '\\u2028' : '\\u2029'))

/** index.html：只取 <body> 里的内容（写成完整文档也行） */
export function bodyFragment(html: string | undefined): string {
  if (!html) return ''
  const m = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(html)
  const inner = m ? m[1] : html.replace(/<!doctype[^>]*>/gi, '').replace(/<head[\s\S]*?<\/head>/gi, '').replace(/<\/?html[^>]*>/gi, '')
  return inner
}

/** 页面里禁止出现的元素（会开新的页面环境 / 发请求 / 改基准地址） */
export const FORBIDDEN_TAGS = ['iframe', 'frame', 'frameset', 'object', 'embed', 'portal', 'fencedframe', 'script', 'link', 'meta', 'base', 'webview', 'applet'] as const
const FRAME_TAGS = ['iframe', 'frame', 'frameset', 'object', 'embed', 'portal', 'fencedframe', 'webview', 'applet']

/** 运行时脚本（导出给离线 Chromium 测试直接用） */
export function runtimeJs(o: Pick<CustomPageInput, 'width' | 'height' | 'fps' | 'manifest' | 'params'>): string {
  const u = o.width / 1080
  const stage = { width: o.width, height: o.height, fps: o.fps, u, durationFrames: o.manifest.durationFrames }
  return `
(() => {
  'use strict'
  const STAGE = Object.freeze(${jsonInScript(stage)})
  const PARAMS = Object.freeze(${jsonInScript(o.params)})
  const SEEK = ${o.manifest.seekCss ? 'true' : 'false'}
  const FONT = ${jsonInScript(FONT_FAMILY)}
  const DOM_LIMIT = ${CUSTOM_LIMITS.domNodes}
  const CANVAS_SIDE = ${CUSTOM_LIMITS.canvasSide}
  const CANVAS_PIXELS = ${CUSTOM_LIMITS.canvasPixels}
  const ORIGIN = ${jsonInScript(RK_ORIGIN)}
  const FORBID = ${jsonInScript(FORBIDDEN_TAGS)}
  const FORBID_SEL = FORBID.join(',')
  const FRAME_SEL = ${jsonInScript(FRAME_TAGS.join(','))}

  // ---- 先取原件（之后 main.js 改什么都碰不到这些引用） ----
  const W = window
  const D = document
  const apply = Reflect.apply
  const construct = Reflect.construct
  const gOPD = Object.getOwnPropertyDescriptor
  const dP = Object.defineProperty
  const freeze = Object.freeze
  const Str = String
  const Num = Number
  const assign = Object.assign
  const getter = (proto, name) => { const d = proto && gOPD(proto, name); return d && d.get }
  const call = (fn, self, ...a) => apply(fn, self, a)
  const realTimeout = W.setTimeout.bind(W)
  const RealImage = W.Image
  const RealPromise = Promise
  const lengthGet = getter(W, 'length') || getter(Object.getPrototypeOf(W), 'length')
  const frameCount = () => (lengthGet ? call(lengthGet, W) : 0)
  const nodeTypeGet = getter(Node.prototype, 'nodeType')
  const parentGet = getter(Node.prototype, 'parentNode')
  const shadowGet = getter(Element.prototype, 'shadowRoot')
  const oRemoveChild = Node.prototype.removeChild
  const oMatches = Element.prototype.matches
  const oElQS = Element.prototype.querySelector
  const oElQSA = Element.prototype.querySelectorAll
  const oFragQS = DocumentFragment.prototype.querySelector
  const oFragQSA = DocumentFragment.prototype.querySelectorAll
  const oDocQS = Document.prototype.querySelector
  const oDocQSA = Document.prototype.querySelectorAll
  const oGetByTag = Element.prototype.getElementsByTagName
  const nlLength = getter(NodeList.prototype, 'length')
  const hcLength = getter(HTMLCollection.prototype, 'length')
  const nlItem = NodeList.prototype.item
  const hcItem = HTMLCollection.prototype.item
  const oCreateElement = Document.prototype.createElement
  const oCreateElementNS = Document.prototype.createElementNS
  const innerD = gOPD(Element.prototype, 'innerHTML')
  const contentGet = getter(HTMLTemplateElement.prototype, 'content')
  const oGetAttr = Element.prototype.getAttribute
  const oGetAnimations = Document.prototype.getAnimations
  const oGetCS = W.getComputedStyle
  const oFontsReady = getter(Object.getPrototypeOf(D.fonts), 'ready')
  const probe = call(oCreateElement, D, 'template')

  const stage = D.getElementById('stage')
  const errors = []
  const logs = []
  const blocked = []
  const lockFailures = []
  let violationCount = 0
  let lastViolation = ''
  let curMs = 0
  const fmt = (e, line, col) => {
    const msg = e && e.message ? (e.name ? e.name + ': ' : '') + e.message : String(e)
    return { message: msg.slice(0, 500), stack: e && e.stack ? String(e.stack).slice(0, 2000) : '', line: line || 0, col: col || 0 }
  }
  addEventListener('error', (e) => { errors[errors.length] = fmt(e.error || e.message, e.lineno, e.colno) })
  addEventListener('unhandledrejection', (e) => { errors[errors.length] = fmt(e.reason) })
  D.addEventListener('securitypolicyviolation', (e) => { if (blocked.length < 40) blocked[blocked.length] = (e.blockedURI || '(inline)') + ' ← ' + e.effectiveDirective })
  for (const k of ['log', 'info', 'warn', 'error']) {
    const orig = console[k].bind(console)
    console[k] = (...a) => {
      logs[logs.length] = k + ': ' + a.map((x) => { try { return typeof x === 'string' ? x : JSON.stringify(x) } catch { return String(x) } }).join(' ').slice(0, 300)
      if (logs.length > 40) logs.shift()
      orig(...a)
    }
  }

  // ---- 锁 ----
  const define = (obj, name, desc, label) => {
    if (!obj) return
    try { dP(obj, name, assign({ configurable: false, enumerable: false }, desc)) } catch (e) { lockFailures[lockFailures.length] = label || String(name) }
  }
  const lock = (obj, name, value, label) => define(obj, name, { value, writable: false }, label)
  const lockIf = (obj, name, value, label) => { if (obj && name in obj) lock(obj, name, value, label) }
  const getterOnly = (obj, name, get, label) => define(obj, name, { get, set: undefined }, label)
  const no = (name, hint) => function () { throw new Error('自定义层不允许调用 ' + name + '：' + hint) }
  const CLOCK = '画面只能由帧号决定，用 __frame 的 f 或 ctx.t'
  const RAND = '用 __rk.random(种子) 得到确定的伪随机函数'
  const TIMER = '不要自己驱动动画，在 __frame(f, ctx) 里按帧号把画面算出来'
  const NET = '自定义层不能联网，数据写进 layer.json 的 params，图片放进 assets/'

  // 时钟：Date（构造器本身 + Date.prototype.constructor，堵住 new (new Date(0).constructor)()）
  const RealDate = Date
  const SafeDate = function Date(...a) {
    if (!new.target) throw new Error('自定义层不允许调用 Date()：' + CLOCK)
    if (!a.length) throw new Error('自定义层不允许 new Date()（当前时间）：' + CLOCK)
    return construct(RealDate, a, new.target)
  }
  define(SafeDate, 'prototype', { value: RealDate.prototype, writable: false }, 'Date.prototype')
  lock(SafeDate, 'UTC', RealDate.UTC)
  lock(SafeDate, 'parse', RealDate.parse)
  lock(SafeDate, 'now', no('Date.now', CLOCK))
  lock(RealDate.prototype, 'constructor', SafeDate, 'Date.prototype.constructor')
  freeze(SafeDate)
  lock(W, 'Date', SafeDate)
  // Intl 不给日期时用当前时间
  const DTF = Intl.DateTimeFormat.prototype
  const fmtGet = getter(DTF, 'format')
  if (fmtGet) getterOnly(DTF, 'format', function () { const f = call(fmtGet, this); return function (d) { if (d === undefined) throw new Error('自定义层不允许 Intl.DateTimeFormat().format()（当前时间）：' + CLOCK); return f(d) } }, 'Intl.format')
  const oFtp = DTF.formatToParts
  lock(DTF, 'formatToParts', function (d) { if (d === undefined) throw new Error('自定义层不允许 formatToParts()（当前时间）：' + CLOCK); return call(oFtp, this, d) }, 'Intl.formatToParts')
  lockIf(W, 'Temporal', undefined)
  // performance：打在原型上（Performance.prototype.now.call(performance) 也拿不到真时间）
  const PP = W.Performance && Performance.prototype
  if (PP) {
    for (const n of ['now', 'mark', 'measure', 'getEntries', 'getEntriesByName', 'getEntriesByType', 'toJSON', 'clearMarks', 'clearMeasures', 'clearResourceTimings', 'setResourceTimingBufferSize', 'measureUserAgentSpecificMemory']) if (gOPD(PP, n)) lock(PP, n, no('performance.' + n, CLOCK), 'performance.' + n)
    for (const n of ['timeOrigin', 'timing', 'navigation', 'memory', 'eventCounts', 'interactionCount']) if (getter(PP, n)) getterOnly(PP, n, no('performance.' + n, CLOCK), 'performance.' + n)
  }
  for (const n of ['PerformanceObserver', 'PerformanceEntry', 'PerformanceMark', 'PerformanceMeasure', 'IntersectionObserver']) lockIf(W, n, no(n, CLOCK))
  if (getter(Event.prototype, 'timeStamp')) getterOnly(Event.prototype, 'timeStamp', () => 0, 'Event.timeStamp')
  if (getter(Document.prototype, 'lastModified')) getterOnly(Document.prototype, 'lastModified', () => '01/01/2000 00:00:00', 'document.lastModified')
  for (const C of [W.AnimationTimeline, W.DocumentTimeline]) if (C && getter(C.prototype, 'currentTime')) getterOnly(C.prototype, 'currentTime', () => curMs, 'timeline.currentTime')
  lockIf(W, 'DocumentTimeline', no('new DocumentTimeline', CLOCK))
  if (!SEEK) {
    lock(Element.prototype, 'animate', no('element.animate', '要用 Web Animations / CSS 动画，在 layer.json 写 "seekCss": true'))
    lockIf(W, 'Animation', no('new Animation', '要用 Web Animations，在 layer.json 写 "seekCss": true'))
  }
  // 随机
  lock(Math, 'random', no('Math.random', RAND))
  freeze(Math)
  if (W.Crypto) {
    lock(Crypto.prototype, 'getRandomValues', no('crypto.getRandomValues', RAND), 'crypto.getRandomValues')
    if (gOPD(Crypto.prototype, 'randomUUID')) lock(Crypto.prototype, 'randomUUID', no('crypto.randomUUID', RAND), 'crypto.randomUUID')
    if (getter(Crypto.prototype, 'subtle')) getterOnly(Crypto.prototype, 'subtle', no('crypto.subtle', RAND), 'crypto.subtle')
  }
  // 定时器
  for (const n of ['setTimeout', 'setInterval', 'requestAnimationFrame', 'requestIdleCallback', 'requestPostAnimationFrame']) lockIf(W, n, no(n, TIMER))
  lockIf(W, 'scheduler', undefined)
  // 网络 / 新上下文 / 弹窗
  for (const n of ['fetch', 'XMLHttpRequest', 'WebSocket', 'WebSocketStream', 'WebTransport', 'EventSource', 'Worker', 'SharedWorker', 'BroadcastChannel',
    'RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel', 'RTCIceCandidate', 'RTCSessionDescription', 'MediaStream', 'MediaRecorder',
    'AudioContext', 'webkitAudioContext', 'OfflineAudioContext', 'Audio', 'ShadowRealm', 'Notification', 'PaymentRequest', 'PresentationRequest',
    'XSLTProcessor', 'open', 'print', 'alert', 'confirm', 'prompt', 'showOpenFilePicker', 'showSaveFilePicker', 'showDirectoryPicker', 'IdleDetector']) lockIf(W, n, no(n, NET))
  const NP = Navigator.prototype
  for (const n of ['sendBeacon', 'serviceWorker', 'mediaDevices', 'getUserMedia', 'webkitGetUserMedia', 'requestMIDIAccess', 'requestMediaKeySystemAccess', 'bluetooth', 'usb', 'hid', 'serial', 'geolocation', 'credentials', 'clipboard', 'share', 'wakeLock', 'xr', 'getGamepads']) {
    const d = gOPD(NP, n)
    if (!d) continue
    if (d.get) getterOnly(NP, n, no('navigator.' + n, NET), 'navigator.' + n)
    else lock(NP, n, no('navigator.' + n, NET), 'navigator.' + n)
  }
  if (W.CSS) for (const n of ['paintWorklet', 'layoutWorklet', 'animationWorklet']) lockIf(W.CSS, n, undefined, 'CSS.' + n)

  // ---- 新 realm（iframe 等）：创建、插入、HTML 字符串三类入口都拦 ----
  const violation = (what) => {
    violationCount++
    lastViolation = '自定义层不允许创建 ' + what + '（会开新的页面环境或发请求；只用普通 DOM / SVG / canvas）'
    return new Error(lastViolation)
  }
  const forbiddenName = (n) => { const s = Str(n).toLowerCase(); const i = s.lastIndexOf(':'); return FORBID.indexOf(i >= 0 ? s.slice(i + 1) : s) >= 0 }
  const nt = (n) => { try { return call(nodeTypeGet, n) } catch { return 0 } }
  const each = (list, lenGet, item, fn) => { const len = call(lenGet, list); for (let i = 0; i < len; i++) fn(call(item, list, i)) }
  const shadowBad = (root) => {
    let hit = false
    each(call(oGetByTag, root, '*'), hcLength, hcItem, (el) => { if (!hit) { const sr = call(shadowGet, el); if (sr && bad(sr)) hit = true } })
    return hit
  }
  function bad(node) {
    if (!node || (typeof node !== 'object' && typeof node !== 'function')) return false
    const t = nt(node)
    if (t === 1) {
      if (call(oMatches, node, FORBID_SEL) || call(oElQS, node, FORBID_SEL)) return true
      const sr = call(shadowGet, node)
      return (sr && bad(sr)) || shadowBad(node)
    }
    if (t === 11) {
      if (call(oFragQS, node, FORBID_SEL)) return true
      let hit = false
      each(call(oFragQSA, node, '*'), nlLength, nlItem, (el) => { if (!hit) { const sr = call(shadowGet, el); if (sr && bad(sr)) hit = true } })
      return hit
    }
    if (t === 9) return !!call(oDocQS, node, FORBID_SEL)
    return false
  }
  const htmlBad = (s) => {
    call(innerD.set, probe, s)
    const r = bad(call(contentGet, probe))
    call(innerD.set, probe, '')
    return r
  }
  const purgeFrames = () => {
    const list = call(oDocQSA, D, FRAME_SEL)
    each(list, nlLength, nlItem, (el) => { const p = call(parentGet, el); if (p) try { call(oRemoveChild, p, el) } catch {} })
  }
  const afterInsert = (before) => {
    if (frameCount() > before) { purgeFrames(); throw violation('子页面（iframe 等）') }
  }
  // index.html 里静态写的 iframe 等在运行时之前就已解析：立即移除并记违规（setup 会失败）
  if (frameCount() > 0 || call(oDocQS, D, FRAME_SEL) || call(oElQS, stage, FORBID_SEL)) { purgeFrames(); violation('iframe / object / embed / script 等元素') }
  lock(Document.prototype, 'createElement', function (name, opts) {
    const n = Str(name)
    if (forbiddenName(n)) throw violation('<' + n + '>')
    return apply(oCreateElement, this, opts === undefined ? [n] : [n, opts])
  }, 'createElement')
  lock(Document.prototype, 'createElementNS', function (ns, name, opts) {
    const n = Str(name)
    if (forbiddenName(n)) throw violation('<' + n + '>')
    return apply(oCreateElementNS, this, opts === undefined ? [ns, n] : [ns, n, opts])
  }, 'createElementNS')
  const guardNodes = (proto, name, idx) => {
    const orig = proto && proto[name]
    if (typeof orig !== 'function') return
    lock(proto, name, function (...args) {
      const from = idx < 0 ? 0 : idx
      const to = idx < 0 ? args.length : idx + 1
      for (let i = from; i < to; i++) if (bad(args[i])) throw violation('iframe / object / embed / script 等元素')
      const before = frameCount()
      const r = apply(orig, this, args)
      afterInsert(before)
      return r
    }, name)
  }
  for (const n of ['appendChild', 'insertBefore', 'replaceChild', 'moveBefore']) guardNodes(Node.prototype, n, 0)
  for (const P of [Element.prototype, Document.prototype, DocumentFragment.prototype]) for (const n of ['append', 'prepend', 'replaceChildren']) guardNodes(P, n, -1)
  for (const P of [Element.prototype, CharacterData.prototype, DocumentType.prototype]) for (const n of ['before', 'after', 'replaceWith']) guardNodes(P, n, -1)
  guardNodes(Element.prototype, 'insertAdjacentElement', 1)
  for (const n of ['insertNode', 'surroundContents']) guardNodes(Range.prototype, n, 0)
  guardNodes(HTMLSelectElement.prototype, 'add', 0)
  if (W.HTMLOptionsCollection) guardNodes(HTMLOptionsCollection.prototype, 'add', 0)
  const wrapSetter = (proto, name, isHtml) => {
    const d = proto && gOPD(proto, name)
    if (!d || !d.set) return
    define(proto, name, { get: d.get, set: function (v) {
      const x = isHtml ? Str(v) : v
      if (isHtml ? htmlBad(x) : bad(x)) throw violation('iframe / object / embed / script 等元素')
      const before = frameCount()
      call(d.set, this, x)
      afterInsert(before)
    } }, name)
  }
  wrapSetter(Element.prototype, 'innerHTML', true)
  wrapSetter(Element.prototype, 'outerHTML', true)
  wrapSetter(ShadowRoot.prototype, 'innerHTML', true)
  wrapSetter(Document.prototype, 'body', false)
  for (const n of ['caption', 'tHead', 'tFoot']) wrapSetter(HTMLTableElement.prototype, n, false)
  const oIAH = Element.prototype.insertAdjacentHTML
  lock(Element.prototype, 'insertAdjacentHTML', function (pos, html) {
    const s = Str(html)
    if (htmlBad(s)) throw violation('iframe / object / embed / script 等元素')
    const before = frameCount()
    apply(oIAH, this, [pos, s])
    afterInsert(before)
  }, 'insertAdjacentHTML')
  for (const P of [Element.prototype, ShadowRoot.prototype]) for (const n of ['setHTMLUnsafe', 'setHTML']) lockIf(P, n, no(n, '用 innerHTML / DOM 方法'))
  lockIf(Document, 'parseHTMLUnsafe', no('Document.parseHTMLUnsafe', '用 innerHTML / DOM 方法'))
  for (const n of ['write', 'writeln', 'open', 'execCommand']) lockIf(Document.prototype, n, no('document.' + n, '用 DOM 方法改 #stage'))
  define(Document.prototype, 'designMode', { get: () => 'off', set: no('document.designMode', '用 DOM 方法改 #stage') }, 'designMode')
  const oAttachShadow = Element.prototype.attachShadow
  // closed shadow root 会挡住扫描：一律开成 open
  lock(Element.prototype, 'attachShadow', function (init) { return apply(oAttachShadow, this, [assign({}, init, { mode: 'open' })]) }, 'attachShadow')
  for (const C of [W.HTMLIFrameElement, W.HTMLFrameElement, W.HTMLObjectElement]) if (C) for (const n of ['contentWindow', 'contentDocument']) if (getter(C.prototype, n)) getterOnly(C.prototype, n, no(n, '自定义层不能嵌套页面'), n)
  for (const C of [W.HTMLObjectElement, W.HTMLEmbedElement, W.HTMLIFrameElement]) if (C && C.prototype.getSVGDocument) lock(C.prototype, 'getSVGDocument', no('getSVGDocument', '自定义层不能嵌套页面'))
  new MutationObserver((recs) => {
    for (let i = 0; i < recs.length; i++) {
      const added = recs[i].addedNodes
      each(added, nlLength, nlItem, (n) => {
        if (nt(n) === 1 && (call(oMatches, n, FRAME_SEL) || call(oElQS, n, FRAME_SEL))) { violation('子页面（iframe 等）'); purgeFrames() }
      })
    }
  }).observe(D.documentElement, { childList: true, subtree: true })

  // ---- canvas 尺寸上限 ----
  const capCheck = (w, h) => { if (!(w <= CANVAS_SIDE && h <= CANVAS_SIDE && w * h <= CANVAS_PIXELS)) throw new Error('canvas 尺寸 ' + w + '×' + h + ' 超过上限（单边 ' + CANVAS_SIDE + '，面积 ' + CANVAS_PIXELS + ' 像素）') }
  const capSize = (proto) => {
    const wd = gOPD(proto, 'width')
    const hd = gOPD(proto, 'height')
    if (!wd || !hd || !wd.set || !hd.set) { lockFailures[lockFailures.length] = 'canvas size'; return }
    define(proto, 'width', { get: wd.get, set: function (v) { const n = Num(v) >>> 0; capCheck(n, call(hd.get, this)); call(wd.set, this, n) } }, 'canvas.width')
    define(proto, 'height', { get: hd.get, set: function (v) { const n = Num(v) >>> 0; capCheck(call(wd.get, this), n); call(hd.set, this, n) } }, 'canvas.height')
    return wd
  }
  const CP = HTMLCanvasElement.prototype
  const cwd = gOPD(CP, 'width')
  const chd = gOPD(CP, 'height')
  capSize(CP)
  const oGetContext = CP.getContext
  lock(CP, 'getContext', function (...a) { capCheck(call(cwd.get, this), call(chd.get, this)); return apply(oGetContext, this, a) }, 'getContext')
  if (W.OffscreenCanvas) {
    const OC = W.OffscreenCanvas
    capSize(OC.prototype)
    const SafeOC = function OffscreenCanvas(w, h) {
      if (!new.target) throw new TypeError('OffscreenCanvas 要用 new')
      const a = Num(w) >>> 0
      const b = Num(h) >>> 0
      capCheck(a, b)
      return construct(OC, [a, b], new.target)
    }
    define(SafeOC, 'prototype', { value: OC.prototype, writable: false }, 'OffscreenCanvas.prototype')
    lock(OC.prototype, 'constructor', SafeOC, 'OffscreenCanvas.constructor')
    lock(W, 'OffscreenCanvas', SafeOC)
  }
  const canvasCheck = () => {
    each(call(oDocQSA, D, 'canvas'), nlLength, nlItem, (c) => capCheck(call(cwd.get, c), call(chd.get, c)))
  }
  // 最后：Function.prototype（call / apply / bind）与 Reflect 冻住，免得 main.js 借它们截获原件
  freeze(Function.prototype)
  freeze(Reflect)

  // ---- 等资源 ----
  const random = (seed) => { let a = seedOf(seed === undefined ? 1 : seed); return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }
  const seedOf = (s) => { if (typeof s === 'number') return s >>> 0; let h = 2166136261; for (const ch of String(s)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) } return h >>> 0 }
  const ctxOf = (f) => Object.freeze({ frame: f, t: f / STAGE.fps, fps: STAGE.fps, width: STAGE.width, height: STAGE.height, u: STAGE.u, durationFrames: STAGE.durationFrames, params: PARAMS, stage })
  const painted = (i) => {
    for (let el = i; el && el !== stage.parentElement; el = el.parentElement) {
      const cs = oGetCS(el)
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false
    }
    return true
  }
  // CSS 里 url(...)：样式表（含动态插入 / insertRule）、style 属性；SVG <image> / <feImage> 的 href
  const urlsIn = (v, out) => {
    let i = 0
    for (;;) {
      i = v.indexOf('url(', i)
      if (i < 0) return
      const j = v.indexOf(')', i)
      if (j < 0) return
      let s = v.slice(i + 4, j).trim()
      const q = s[0]
      if ((q === '"' || q === "'") && s[s.length - 1] === q) s = s.slice(1, -1)
      if (s && s[0] !== '#') out.add(s)
      i = j + 1
    }
  }
  const cssImages = () => {
    const out = new Set()
    for (const sh of Array.from(D.styleSheets)) {
      let rules
      try { rules = sh.cssRules } catch { continue }
      // @font-face 的 url 是字体（单独等 document.fonts），不当图片
      for (const r of Array.from(rules)) { if (r instanceof CSSFontFaceRule) continue; const t = r.cssText; if (t.indexOf('url(') >= 0) urlsIn(t, out) }
    }
    each(call(oDocQSA, D, '[style*="url("]'), nlLength, nlItem, (el) => urlsIn(String(call(oGetAttr, el, 'style')), out))
    each(call(oDocQSA, D, 'image, feImage'), nlLength, nlItem, (el) => { const h = call(oGetAttr, el, 'href') || call(oGetAttr, el, 'xlink:href'); if (h) out.add(h) })
    return out
  }
  const loaded = new Map()
  const loadImage = (url) => {
    let abs
    try { abs = new URL(url, D.baseURI).href } catch { return RealPromise.resolve('地址不合法') }
    if (abs.indexOf('data:') !== 0 && abs.indexOf(ORIGIN + '/assets/') !== 0) return RealPromise.resolve('只能引用本层 assets/ 里的图片')
    if (!loaded.has(abs)) {
      const img = new RealImage()
      img.src = abs
      loaded.set(abs, img.decode().then(() => '', () => (img.complete && img.naturalWidth ? '' : '加载 / 解码失败')))
    }
    return loaded.get(abs)
  }
  const settle = async () => {
    for (const i of Array.from(D.images)) {
      const src = call(oGetAttr, i, 'src')
      if (!src) continue
      if (!painted(i)) { if (i.complete && !i.naturalWidth) throw new Error('图片加载失败：' + src); continue }
      try { await i.decode() } catch (e) {
        if (!(e && e.name === 'EncodingError') || !i.complete || !i.naturalWidth) throw new Error('图片加载 / 解码失败：' + src + '（只能用本层 assets/ 里的图片）')
        await new RealPromise((r) => realTimeout(r, 16))
        try { await i.decode() } catch { throw new Error('图片解码重试失败：' + src) }
      }
    }
    for (const u of cssImages()) {
      const why = await loadImage(u)
      if (why) throw new Error('背景图 / SVG 图片' + why + '：' + u + '（只能用本层 assets/ 里的图片，写相对路径 assets/xxx.png）')
    }
    await call(oFontsReady, D.fonts)
    for (const ff of Array.from(D.fonts)) if (ff.status === 'error') throw new Error('字体加载失败：' + ff.family + '（只能用内置字体 var(--rk-font)）')
    void stage.offsetHeight
  }
  /** 隔离复核：任何违规都让这一帧失败 */
  const guardCheck = () => {
    if (lockFailures.length) return '页面隔离没有生效（' + lockFailures.slice(0, 5).join('、') + '）'
    if (violationCount) return lastViolation
    if (frameCount() > 0 || call(oDocQS, D, FRAME_SEL)) { purgeFrames(); return violation('子页面（iframe 等）').message }
    if (call(oElQS, stage, FORBID_SEL)) return violation('script / link / meta / base 等元素').message
    try { canvasCheck() } catch (e) { return e.message }
    return ''
  }
  const seekAll = (f) => { const list = call(oGetAnimations, D); for (let i = 0; i < list.length; i++) { const a = list[i]; a.pause(); a.currentTime = (f * 1000) / STAGE.fps } }
  const failure = (stageName, e, frame) => ({ ok: false, stage: stageName, frame, ...fmt(e) })
  const isolation = (stageName, frame) => { const g = guardCheck(); return g ? { ok: false, stage: stageName, frame, message: g, stack: '', line: 0, col: 0 } : null }
  window.__params = PARAMS
  window.__stage = STAGE
  const rk = {
    stage, random, params: PARAMS,
    async ready() {
      if (location.protocol !== 'rk-layer:') return { ok: false, stage: 'host', message: '页面不是经 rk-layer: 协议加载的（' + location.protocol + '），拒绝渲染' }
      if (lockFailures.length) return { ok: false, stage: 'host', message: '页面隔离没有生效：' + lockFailures.join('、') }
      const sample = '得意黑 Aa09，。！'
      await D.fonts.load('64px "' + FONT + '"', sample)
      if (!D.fonts.check('64px "' + FONT + '"', sample)) return { ok: false, stage: 'host', message: '内置字体（得意黑）加载失败' }
      return { ok: true }
    },
    async setup() {
      try {
        if (errors.length) return { ok: false, stage: 'load', ...errors[0] }
        const g0 = isolation('load')
        if (g0) return g0
        if (typeof window.__frame !== 'function') return { ok: false, stage: 'load', message: 'main.js 执行完后 window.__frame 不是函数', stack: '', line: 0, col: 0 }
        if (typeof window.__setup === 'function') await window.__setup(ctxOf(0))
        await settle()
        if (errors.length) return { ok: false, stage: 'setup', ...errors[0] }
        return isolation('setup') || { ok: true }
      } catch (e) { return failure('setup', e) }
    },
    blank() { stage.style.visibility = 'hidden'; void stage.offsetHeight; return true },
    async customFrame(f) {
      errors.length = 0
      curMs = (f * 1000) / STAGE.fps
      stage.style.visibility = ''
      try {
        if (SEEK) seekAll(f)
        await window.__frame(f, ctxOf(f))
        if (SEEK) seekAll(f)
        await settle()
        if (errors.length) return { ok: false, stage: 'frame', frame: f, ...errors[0] }
        const g = isolation('frame', f)
        if (g) return g
        const n = call(oGetByTag, D.documentElement, '*').length
        if (n > DOM_LIMIT) return { ok: false, stage: 'dom-limit', frame: f, message: 'DOM 节点 ' + n + ' 个，超过 ' + DOM_LIMIT, stack: '', line: 0, col: 0 }
        return { ok: true }
      } catch (e) { return failure('frame', e, f) }
    },
    diag() { return { console: logs.slice(-20), blocked: blocked.slice(-10), violations: violationCount, lockFailures: lockFailures.slice() } },
  }
  lock(window, '__rk', Object.freeze(rk))
})()
`
}

/** 页面 meta CSP（协议处理另加一份响应头，两份取交集） */
export function customCsp(scriptHashes: string[]): string {
  return [
    "default-src 'none'", `script-src ${scriptHashes.join(' ')}`, "style-src 'unsafe-inline'", `img-src ${RK_ORIGIN} data:`, `font-src ${RK_ORIGIN}`,
    "media-src 'none'", "connect-src 'none'", "worker-src 'none'", "frame-src 'none'", "child-src 'none'", "object-src 'none'", "manifest-src 'none'",
    "base-uri 'none'", "form-action 'none'",
  ].join('; ')
}

/** 拼装页面；mainLine = main.js 第 1 行在页面里的行号（把页面行号换算回 main.js:行） */
export function customPageHtml(o: CustomPageInput): { html: string; mainLine: number } {
  const runtime = runtimeJs(o)
  // main.js 原样内联；只把 </script 转义掉（字符串 / 正则里 <\/ 与 </ 等价），免得提前结束脚本。
  // 换行先归一成 LF：HTML 解析器会把内联脚本里的 CRLF / CR 归一成 LF，CSP 的 sha256 是对归一后的文本算的，
  // Windows 检出（core.autocrlf=true）带 CRLF 的 main.js 不归一的话 hash 必然对不上，整段脚本被 script-src-elem 拦掉
  const main = `\n${o.sources['main.js'].replace(/\r\n?/g, '\n').replace(/<\/script/gi, '<\\/script')}\n`
  const csp = customCsp([sha(runtime), sha(main)])
  const baseCss = `@font-face { font-family: '${FONT_FAMILY}'; src: url('${RK_FONT_URL}') format('truetype'); font-display: block; }
:root { --rk-font: '${FONT_FAMILY}'; --rk-u: ${+(o.width / 1080).toFixed(6)}; }
html, body { margin: 0; padding: 0; background: transparent; overflow: hidden; width: ${o.width}px; height: ${o.height}px; }
#stage { position: relative; width: ${o.width}px; height: ${o.height}px; overflow: hidden; font-family: '${FONT_FAMILY}'; font-synthesis: none; -webkit-font-smoothing: antialiased; text-rendering: geometricPrecision; color: #fff; }
#stage, #stage * { transition: none !important; caret-color: transparent; box-sizing: border-box; }${o.manifest.seekCss ? '' : '\n#stage, #stage * { animation: none !important; }'}`
  const head = `<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta http-equiv="x-dns-prefetch-control" content="off">
<meta name="referrer" content="no-referrer">
<style>
${baseCss}
</style>
<style>
${(o.sources['style.css'] ?? '').replace(/<\/style/gi, '<\\/style')}
</style>
</head>
<body><div id="stage">${bodyFragment(o.sources['index.html'])}</div>
<script>${runtime}</script>
<script>`
  const mainLine = head.split('\n').length + 1
  return { html: `${head}${main}</script>\n</body></html>\n`, mainLine }
}

/** 页面里的行号 / 堆栈 → main.js:行:列 */
export function whereInMain(e: { line?: number; col?: number; stack?: string }, mainLine: number): string | undefined {
  const fromStack = /page\.html:(\d+):(\d+)/.exec(e.stack ?? '')
  const line = fromStack ? Number(fromStack[1]) : e.line ?? 0
  const col = fromStack ? Number(fromStack[2]) : e.col ?? 0
  if (!line || line < mainLine) return undefined
  return `main.js:${line - mainLine + 1}:${col}`
}
