// 生成 UI 重做第一期示例图 v3：node docs/ui-revamp/mockups-v3/src/build.mjs
// 1) 把仓仓定稿 SVG（docs/ui-calm/mascot-cangcang/svg）、风车 mark.svg、线性图标拼成一个 <symbol> 雪碧图；
// 2) 把 sidebar.html 片段塞进 home.html / chat.html；
// 3) 产品图（assets/，AI 生成，无品牌）内联成 data URI；
// 4) Playwright 截 1440×900 的 1x 与 2x。浏览器路径可用 CHROMIUM_PATH 指定（默认用 Playwright 自带的）。
import fs from 'node:fs'; import path from 'node:path'; import { chromium } from 'playwright'
const SRC = path.dirname(new URL(import.meta.url).pathname), OUT = path.resolve(SRC, '..'), ROOT = path.resolve(SRC, '../../../..')
const read = (p) => fs.readFileSync(path.resolve(ROOT, p), 'utf8')

// ---- 仓仓：去掉每个 SVG 开头的背景矩形，换成透明底的 symbol ----
const MASCOTS = { idle: 'state-idle', think: 'state-think', work: 'state-work', done: 'state-done',
  guan: 'expert-guan', ya: 'expert-ya', jian: 'expert-jian', nuan: 'expert-nuan', tuo: 'expert-tuo' }
const VB = { done: '12 22 176 176' } // 「完成」做小头像时收紧裁切
const mascot = (id, file) => {
  const s = read(`docs/ui-calm/mascot-cangcang/svg/${file}-light.svg`).replace(/<!--.*?-->\s*/s, '')
  const vb = VB[id] || s.match(/viewBox="([^"]+)"/)[1]
  const inner = s.replace(/^<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '').replace(/^<rect[^>]*\/>/, '')
  return `<symbol id="m-${id}" viewBox="${vb}">${inner}</symbol>`
}
// ---- 风车 ----
const markD = read('apps/desktop/build/icon-src/mark.svg').match(/ d="([^"]+)"/)[1]
// ---- 线性图标（lucide 风格 24 栅格，描边 1.5，由 .ic 控制） ----
const I = {
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  pen: '<path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.4 2.6a2.1 2.1 0 0 1 3 3L12 15l-4 1 1-4Z"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2.5"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>',
  video: '<path d="m16 13 5.2 3.1a.5.5 0 0 0 .8-.4V8.3a.5.5 0 0 0-.8-.4L16 11"/><rect x="2" y="6" width="14" height="12" rx="2.5"/>',
  scissors: '<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M20 4 8.1 15.9M14.5 14.5 20 20M8.1 8.1 12 12"/>',
  message: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
  target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r=".8"/>',
  office: '<rect x="4" y="2.5" width="16" height="19" rx="2"/><path d="M9.5 21.5v-4h5v4M8.5 7h1M14.5 7h1M8.5 11h1M14.5 11h1M8.5 15h1M14.5 15h1"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', at: '<circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/>',
  up: '<path d="m5 12 7-7 7 7M12 19V5"/>', right: '<path d="M5 12h14M13 6l6 6-6 6"/>', upright: '<path d="M7 17 17 7M8 7h9v9"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  settings: '<path d="M20 7h-9M14 17H5"/><circle cx="17" cy="17" r="3"/><circle cx="7" cy="7" r="3"/>',
  check: '<path d="M20 6 9 17l-5-5"/>', refresh: '<path d="M3 12a9 9 0 0 1 15-6.7L21 8M21 3v5h-5M21 12a9 9 0 0 1-15 6.7L3 16M3 21v-5h5"/>',
  panel: '<rect x="3" y="3" width="18" height="18" rx="2.5"/><path d="M15 3v18"/>', more: '<circle cx="5" cy="12" r=".9"/><circle cx="12" cy="12" r=".9"/><circle cx="19" cy="12" r=".9"/>',
  list: '<path d="m3 17 2 2 4-4M3 7l2 2 4-4M13 6h8M13 12h8M13 18h8"/>', info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>',
  clip: '<path d="m21.4 11.1-9.2 9.2a6 6 0 0 1-8.5-8.5l8.6-8.6a4 4 0 0 1 5.7 5.7l-8.6 8.6a2 2 0 0 1-2.8-2.8l8.5-8.5"/>',
  spark: '<path d="M12 3.5 13.8 9 19.5 10.8 13.8 12.6 12 18.5 10.2 12.6 4.5 10.8 10.2 9Z"/><path d="M19 3v3M17.5 4.5h3"/>',
  inbox: '<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.5 5.1 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.5-6.9A2 2 0 0 0 16.8 4H7.2a2 2 0 0 0-1.7 1.1Z"/>',
  hand: '<path d="M12 9V4.5a1.5 1.5 0 0 1 3 0V10M15 9.5V6a1.5 1.5 0 0 1 3 0v8a7 7 0 0 1-7 7h-1a6 6 0 0 1-5-2.7L2.6 14.6a1.5 1.5 0 0 1 2.4-1.8L7 15V6.5a1.5 1.5 0 0 1 3 0V10M10 9V3.5a1.5 1.5 0 0 1 3 0"/>',
  pause: '<rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>', down: '<path d="m6 9 6 6 6-6"/>', file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
}
// ---- 灰阶产品占位：俯视扫地机 ----
const vac = `<symbol id="vac" viewBox="0 0 100 70"><ellipse cx="50" cy="58" rx="40" ry="6" fill="rgba(17,17,17,.10)"/><ellipse cx="50" cy="44" rx="38" ry="13" fill="#2A2A2A"/><rect x="12" y="36" width="76" height="8" fill="#2A2A2A"/><ellipse cx="50" cy="36" rx="38" ry="13" fill="#3C3C3C"/><ellipse cx="50" cy="35" rx="30" ry="9.5" fill="#474747"/><ellipse cx="50" cy="31" rx="7" ry="3.2" fill="#D9D9D6"/><path d="M33 41h34" stroke="#6A6A6A" stroke-width="1.6" stroke-linecap="round"/></symbol>`

const sprite = `<svg width="0" height="0" style="position:absolute" aria-hidden="true">
<symbol id="mark" viewBox="0 0 1024 1024"><path fill="currentColor" d="${markD}"/></symbol>
${Object.entries(I).map(([k, v]) => `<symbol id="i-${k}" viewBox="0 0 24 24">${v}</symbol>`).join('\n')}
${Object.entries(MASCOTS).map(([k, f]) => mascot(k, f)).join('\n')}
${vac}</svg>`

const page = (name) => fs.readFileSync(path.join(SRC, `${name}.html`), 'utf8')
  .replace('<!--@sprite-->', sprite)
  .replace(/<!--@include (\S+)-->/g, (_, f) => fs.readFileSync(path.join(SRC, f), 'utf8'))
  .replace(/assets\/([\w@.-]+\.jpg)/g, (_, f) => `data:image/jpeg;base64,${fs.readFileSync(path.join(SRC, 'assets', f)).toString('base64')}`)
  .replace(/<link rel="stylesheet" href="([^"]+)">/g, (_, f) => `<style>${fs.readFileSync(path.join(SRC, f), 'utf8')}</style>`)

const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {})
for (const name of ['home', 'chat']) {
  for (const scale of [1, 2]) {
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: scale })
    const p = await ctx.newPage()
    await p.setContent(page(name), { waitUntil: 'load' })
    await p.evaluate(() => document.fonts.ready)
    await p.screenshot({ path: path.join(OUT, `${name}${scale === 2 ? '@2x' : ''}.png`) })
    await ctx.close()
  }
}
await browser.close()
console.log('done →', OUT)
