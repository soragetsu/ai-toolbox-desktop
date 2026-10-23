// T7 片尾两块悬浮屏贴图：node tools/end-screens.js → scenes/end/screen-light.jpg、screen-ink.jpg（2880×1800，窗口 1440×900 @2x）
// ui/ 组件有改动时重跑一次即可
const path = require('path'), fs = require('fs')
const { startServer } = require('../server.js')
const { chromium } = require('playwright')
;(async () => {
  const { server, base } = await startServer()
  const browser = await chromium.launch({ executablePath: ['/usr/local/bin/chromium', '/usr/bin/chromium'].find((p) => fs.existsSync(p)),
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage', '--force-color-profile=srgb'] })
  for (const s of ['light', 'ink']) {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 2 })
    page.on('pageerror', (e) => console.log('页面错误：' + e.message))
    await page.goto(`${base}/v3/tools/end-screens.html?s=${s}`)
    await page.waitForFunction('window.__ready === true', null, { timeout: 60000 })
    await page.waitForTimeout(300)
    const f = path.join(__dirname, '..', 'scenes', 'end', `screen-${s}.jpg`)
    await page.screenshot({ path: f, type: 'jpeg', quality: 92, clip: { x: 0, y: 0, width: 1440, height: 900 } })
    console.log(f, fs.statSync(f).size)
    await page.close()
  }
  await browser.close(); server.close(); process.exit(0)
})().catch((e) => { console.error(e); process.exit(1) })
