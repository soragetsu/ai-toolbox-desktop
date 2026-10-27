/**
 * 自定义层页面（docs/AGENT-DRIVEN-CREATION.md §3.2）：宿主把 main.js / style.css / index.html 拼成一个静态 HTML 文件。
 * - CSP：脚本只放行这几段内联脚本的 sha256（没有 'unsafe-inline' / 'unsafe-eval'，eval / new Function / 外部脚本都执行不了），
 *   connect / worker / frame / media 全部 'none'，图片 / 字体只认 file:（宿主侧再用请求白名单限定在本层目录 + 字体文件）；
 * - 运行时先于 main.js 执行：Date.now / new Date() / performance.now / Math.random / 定时器 / rAF / 网络 API 调用即抛错，
 *   并且锁成不可改写；提供 __rk.random(seed)（mulberry32）、__params、__stage；
 * - 每帧：宿主调 __rk.customFrame(f) → await __frame(f, ctx) → seekCss 时把 document.getAnimations() 定到 f 对应的时间
 *   → 等可见图片解码 → document.fonts.ready → 强制布局；错误返回结构化对象，不让 executeJavaScript 抛异常。
 */
import { createHash } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { FONT_FAMILY } from './page'
import { CUSTOM_LIMITS, type CustomManifest, type LoadedCustom } from './custom'

export interface CustomPageInput {
  width: number
  height: number
  fps: number
  fontPath: string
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

function runtimeJs(o: CustomPageInput): string {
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
  const stage = document.getElementById('stage')
  const errors = []
  const logs = []
  const blocked = []
  const realTimeout = window.setTimeout.bind(window)
  const fmt = (e, line, col) => {
    const msg = e && e.message ? (e.name ? e.name + ': ' : '') + e.message : String(e)
    return { message: msg.slice(0, 500), stack: e && e.stack ? String(e.stack).slice(0, 2000) : '', line: line || 0, col: col || 0 }
  }
  addEventListener('error', (e) => { errors.push(fmt(e.error || e.message, e.lineno, e.colno)) })
  addEventListener('unhandledrejection', (e) => { errors.push(fmt(e.reason)) })
  document.addEventListener('securitypolicyviolation', (e) => { blocked.push((e.blockedURI || '(inline)') + ' ← ' + e.effectiveDirective) })
  for (const k of ['log', 'info', 'warn', 'error']) {
    const orig = console[k].bind(console)
    console[k] = (...a) => {
      logs.push(k + ': ' + a.map((x) => { try { return typeof x === 'string' ? x : JSON.stringify(x) } catch { return String(x) } }).join(' ').slice(0, 300))
      if (logs.length > 40) logs.shift()
      orig(...a)
    }
  }
  const lock = (obj, name, value) => { try { Object.defineProperty(obj, name, { value, writable: false, configurable: false }) } catch {} }
  const no = (name, hint) => function () { throw new Error('自定义层不允许调用 ' + name + '：' + hint) }
  const CLOCK = '画面只能由帧号决定，用 __frame 的 f 或 ctx.t'
  const TIMER = '不要自己驱动动画，在 __frame(f, ctx) 里按帧号把画面算出来'
  const NET = '自定义层不能联网，数据写进 layer.json 的 params，图片放进 assets/'
  const RealDate = Date
  function SafeDate(...a) {
    if (!new.target) throw new Error('自定义层不允许调用 Date()：' + CLOCK)
    if (!a.length) throw new Error('自定义层不允许 new Date()（当前时间）：' + CLOCK)
    return Reflect.construct(RealDate, a, new.target)
  }
  SafeDate.prototype = RealDate.prototype
  SafeDate.UTC = RealDate.UTC
  SafeDate.parse = RealDate.parse
  SafeDate.now = no('Date.now', CLOCK)
  lock(window, 'Date', SafeDate)
  lock(Math, 'random', no('Math.random', '用 __rk.random(种子) 得到确定的伪随机函数'))
  if (window.performance) lock(window.performance, 'now', no('performance.now', CLOCK))
  for (const n of ['setTimeout', 'setInterval', 'requestAnimationFrame', 'requestIdleCallback']) lock(window, n, no(n, TIMER))
  for (const n of ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'Worker', 'SharedWorker', 'BroadcastChannel', 'RTCPeerConnection']) lock(window, n, no(n, NET))
  if (navigator.sendBeacon) lock(navigator, 'sendBeacon', no('navigator.sendBeacon', NET))
  lock(window, 'open', no('window.open', NET))

  // mulberry32：同一个种子永远得到同一串数
  const seedOf = (s) => { if (typeof s === 'number') return s >>> 0; let h = 2166136261; for (const ch of String(s)) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) } return h >>> 0 }
  const random = (seed) => { let a = seedOf(seed === undefined ? 1 : seed); return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 } }
  const ctxOf = (f) => Object.freeze({ frame: f, t: f / STAGE.fps, fps: STAGE.fps, width: STAGE.width, height: STAGE.height, u: STAGE.u, durationFrames: STAGE.durationFrames, params: PARAMS, stage })
  const painted = (i) => {
    for (let el = i; el && el !== stage.parentElement; el = el.parentElement) {
      const cs = getComputedStyle(el)
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false
    }
    return true
  }
  const settle = async () => {
    for (const i of Array.from(document.images)) {
      const src = i.getAttribute('src')
      if (!src) continue
      if (!painted(i)) { if (i.complete && !i.naturalWidth) throw new Error('图片加载失败：' + src); continue }
      try { await i.decode() } catch (e) {
        if (!(e && e.name === 'EncodingError') || !i.complete || !i.naturalWidth) throw new Error('图片加载 / 解码失败：' + src + '（只能用本层 assets/ 里的图片）')
        await new Promise((r) => realTimeout(r, 16))
        try { await i.decode() } catch { throw new Error('图片解码重试失败：' + src) }
      }
    }
    await document.fonts.ready
    void stage.offsetHeight
  }
  const failure = (stageName, e, frame) => ({ ok: false, stage: stageName, frame, ...fmt(e) })
  window.__params = PARAMS
  window.__stage = STAGE
  const rk = {
    stage, random, params: PARAMS,
    async ready() {
      const sample = '得意黑 Aa09，。！'
      await document.fonts.load('64px "' + FONT + '"', sample)
      if (!document.fonts.check('64px "' + FONT + '"', sample)) return { ok: false, stage: 'host', message: '内置字体（得意黑）加载失败' }
      return { ok: true }
    },
    async setup() {
      try {
        if (errors.length) return { ok: false, stage: 'load', ...errors[0] }
        if (typeof window.__frame !== 'function') return { ok: false, stage: 'load', message: 'main.js 执行完后 window.__frame 不是函数', stack: '', line: 0, col: 0 }
        if (typeof window.__setup === 'function') await window.__setup(ctxOf(0))
        await settle()
        if (errors.length) return { ok: false, stage: 'setup', ...errors[0] }
        return { ok: true }
      } catch (e) { return failure('setup', e) }
    },
    blank() { stage.style.visibility = 'hidden'; void stage.offsetHeight; return true },
    async customFrame(f) {
      errors.length = 0
      stage.style.visibility = ''
      try {
        await window.__frame(f, ctxOf(f))
        if (SEEK) for (const a of document.getAnimations()) { a.pause(); a.currentTime = (f * 1000) / STAGE.fps }
        await settle()
        if (errors.length) return { ok: false, stage: 'frame', frame: f, ...errors[0] }
        const n = document.getElementsByTagName('*').length
        if (n > DOM_LIMIT) return { ok: false, stage: 'dom-limit', frame: f, message: 'DOM 节点 ' + n + ' 个，超过 ' + DOM_LIMIT, stack: '', line: 0, col: 0 }
        return { ok: true }
      } catch (e) { return failure('frame', e, f) }
    },
    diag() { return { console: logs.slice(-20), blocked: blocked.slice(-10) } },
  }
  lock(window, '__rk', Object.freeze(rk))
})()
`
}

/** 拼装页面；mainLine = main.js 第 1 行在页面里的行号（把页面行号换算回 main.js:行） */
export function customPageHtml(o: CustomPageInput): { html: string; mainLine: number } {
  const font = pathToFileURL(o.fontPath).href
  const runtime = runtimeJs(o)
  // main.js 原样内联；只把 </script 转义掉（字符串 / 正则里 <\/ 与 </ 等价），免得提前结束脚本
  const main = `\n${o.sources['main.js'].replace(/<\/script/gi, '<\\/script')}\n`
  const csp = [
    "default-src 'none'", `script-src ${sha(runtime)} ${sha(main)}`, "style-src 'unsafe-inline'", 'img-src file: data:', 'font-src file:',
    "media-src 'none'", "connect-src 'none'", "worker-src 'none'", "frame-src 'none'", "child-src 'none'", "object-src 'none'", "base-uri 'none'", "form-action 'none'",
  ].join('; ')
  const baseCss = `@font-face { font-family: '${FONT_FAMILY}'; src: url('${font}') format('truetype'); font-display: block; }
:root { --rk-font: '${FONT_FAMILY}'; --rk-u: ${+(o.width / 1080).toFixed(6)}; }
html, body { margin: 0; padding: 0; background: transparent; overflow: hidden; width: ${o.width}px; height: ${o.height}px; }
#stage { position: relative; width: ${o.width}px; height: ${o.height}px; overflow: hidden; font-family: '${FONT_FAMILY}'; font-synthesis: none; -webkit-font-smoothing: antialiased; text-rendering: geometricPrecision; color: #fff; }
#stage, #stage * { transition: none !important; caret-color: transparent; box-sizing: border-box; }${o.manifest.seekCss ? '' : '\n#stage, #stage * { animation: none !important; }'}`
  const head = `<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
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
