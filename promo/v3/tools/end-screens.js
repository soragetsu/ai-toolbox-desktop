// T7 片尾两块悬浮屏贴图：node tools/end-screens.js [--res 1440] → scenes/end/screen-light.jpg、screen-ink.jpg
// 按目标成片高度出图：窗口 1440×900 CSS 像素 × dpr，dpr = max(2, 2 × res/1080)
//   --res 1080 → 2880×1800；--res 1440（默认，2K 交付）→ 3840×2400；--res 2160 → 5760×3600
// 屏幕在画面里最大约 850 逻辑像素宽（2K 约 1130px），2K 贴图有 3 倍余量，景深 / 斜角压缩下也不糊。
// 场景里平面尺寸按 2880×1800 逻辑单位固定，换贴图分辨率不改布局。ui/ 组件或目标分辨率变了重跑即可
const path = require('path'), fs = require('fs')
const { startServer } = require('../server.js')
const { chromium } = require('playwright')
;(async () => {
  const { server, base } = await startServer()
  const browser = await chromium.launch({ executablePath: ['/usr/local/bin/chromium', '/usr/bin/chromium'].find((p) => fs.existsSync(p)),
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage', '--force-color-profile=srgb'] })
  const ai = process.argv.indexOf('--res'), res = ai > 0 ? Number(process.argv[ai + 1]) : 1440
  const dpr = Math.max(2, 2 * res / 1080)
  console.log(`目标 ${res}p → 贴图 ${Math.round(1440 * dpr)}×${Math.round(900 * dpr)}`)
  for (const s of ['light', 'ink']) {
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: dpr })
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
