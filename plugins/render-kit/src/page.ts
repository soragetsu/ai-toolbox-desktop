/**
 * 截图页：静态 HTML，只认「摆上第 f 帧的快照」。
 * - CSP 禁一切网络，只放行本机字体 / 图片；页面脚本里 Date.now / Math.random / fetch 一律抛错；CSS 动画与过渡全部关掉（seek-only）；
 * - 图片解码等待与「失败重试一次」参考 adu-motion-video（MIT），声明见 ../THIRD-PARTY-NOTICES.md；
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
      // 只等「画得出来」的图（自身或祖先 display:none / visibility:hidden / opacity:0 的不算，隐藏图的解码可能被 Chromium 取消）；
      // 隐藏图若资源本身加载失败仍然报错。解码被取消（EncodingError）但图已加载完整时，原样重试一次——不推进时间、不换图。
      const painted = (i) => {
        for (let el = i; el && el !== stage.parentElement; el = el.parentElement) {
          const cs = getComputedStyle(el)
          if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false
        }
        return true
      }
      for (const i of imgs) {
        const src = i.getAttribute('src')
        if (!src) continue
        if (!painted(i)) {
          if (i.complete && !i.naturalWidth) throw new Error('图片加载失败：' + src)
          continue
        }
        try { await i.decode() } catch (e) {
          if (!(e && e.name === 'EncodingError') || !i.complete || !i.naturalWidth) throw new Error('图片解码失败：' + src)
          await new Promise((r) => setTimeout(r, 16))
          try { await i.decode() } catch (e2) { throw new Error('图片解码重试失败：' + src) }
        }
        if (!i.naturalWidth) throw new Error('图片资源损坏：' + src)
      }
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
