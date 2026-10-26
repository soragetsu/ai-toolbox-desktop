/**
 * 截图页：静态 HTML，只认「摆上第 f 帧的快照」。
 * - CSP 禁一切网络，只放行本机字体 / 图片；页面脚本里 Date.now / Math.random / fetch 一律抛错；CSS 动画与过渡全部关掉（seek-only）；
 * - 字体只用内置得意黑（file:// 加载），font-synthesis: none 禁合成粗体 / 斜体；字体加载失败直接报错（SPEC Q6 / Q12）。
 */
import { pathToFileURL } from 'node:url'

export const FONT_FAMILY = 'RenderKitSmiley'

export function pageHtml(o: { width: number; height: number; fontPath: string }): string {
  const font = pathToFileURL(o.fontPath).href
  return `<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; font-src file:; img-src file: data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<style>
@font-face { font-family: '${FONT_FAMILY}'; src: url('${font}') format('truetype'); font-display: block; }
html, body { margin: 0; padding: 0; background: transparent; overflow: hidden; width: ${o.width}px; height: ${o.height}px; }
#stage { position: relative; width: ${o.width}px; height: ${o.height}px; overflow: hidden; font-family: '${FONT_FAMILY}'; font-synthesis: none; font-kerning: normal; -webkit-font-smoothing: antialiased; text-rendering: geometricPrecision; color: #fff; }
#stage, #stage * { animation: none !important; transition: none !important; caret-color: transparent; box-sizing: border-box; }
.rk-layer { position: absolute; left: 0; top: 0; width: 100%; height: 100%; }
</style></head>
<body><div id="stage"></div>
<script>
(() => {
  const stage = document.getElementById('stage')
  const no = (n) => () => { throw new Error('render-kit 页面不允许调用 ' + n) }
  const sample = '得意黑字幕 Aa09，。！'
  window.__rk = {
    async ready() {
      await document.fonts.load('64px "${FONT_FAMILY}"', sample)
      if (!document.fonts.check('64px "${FONT_FAMILY}"', sample)) throw new Error('内置字体（得意黑）加载失败')
      return true
    },
    async frame(html) {
      stage.innerHTML = html
      const imgs = Array.from(stage.querySelectorAll('img'))
      await Promise.all(imgs.map((i) => i.decode().catch(() => { throw new Error('图片解码失败：' + i.getAttribute('src')) })))
      await document.fonts.ready
      if (document.fonts.status !== 'loaded') throw new Error('字体未就绪')
      void stage.offsetHeight
      return true
    },
  }
  Date.now = no('Date.now')
  Math.random = no('Math.random')
  window.fetch = no('fetch')
  window.XMLHttpRequest = undefined
  window.WebSocket = undefined
  window.EventSource = undefined
})()
</script></body></html>`
}
