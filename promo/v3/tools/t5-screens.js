// T5 竖版悬浮屏「生视频」界面贴图：node tools/t5-screens.js [--dpr 5] → scenes/t5/screen-v1.jpg + scenes/t5/layout.json
// 界面 450×800 CSS 像素 × dpr（默认 5 → 2250×4000）。场景里屏幕平面固定 900×1600 逻辑单位（= 2 单位/CSS 像素），
// 视频区 414 CSS 宽 → 828 逻辑单位；最大特写时视频区约占画面宽，2K 下 ≈ 2560 设备像素，贴图 5 倍 ≈ 2.3 贴图像素/逻辑单位，够用。
const path = require('path'), fs = require('fs')
const { startServer } = require('../server.js')
const { chromium } = require('playwright')
;(async () => {
  const { server, base } = await startServer()
  const browser = await chromium.launch({ executablePath: ['/usr/local/bin/chromium', '/usr/bin/chromium'].find((p) => fs.existsSync(p)),
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage', '--force-color-profile=srgb'] })
  const ai = process.argv.indexOf('--dpr'), dpr = ai > 0 ? Number(process.argv[ai + 1]) : 5
  const page = await browser.newPage({ viewport: { width: 450, height: 800 }, deviceScaleFactor: dpr })
  page.on('pageerror', (e) => console.log('页面错误：' + e.message))
  await page.goto(`${base}/v3/tools/t5-screens.html`)
  await page.waitForFunction('window.__ready === true', null, { timeout: 60000 })
  await page.waitForTimeout(300)
  const dir = path.join(__dirname, '..', 'scenes', 't5')
  fs.mkdirSync(dir, { recursive: true })
  const f = path.join(dir, 'screen-v1.jpg')
  await page.screenshot({ path: f, type: 'jpeg', quality: 92, clip: { x: 0, y: 0, width: 450, height: 800 } })
  const lay = await page.evaluate(() => window.__layout)
  fs.writeFileSync(path.join(dir, 'layout.json'), JSON.stringify(lay, null, 1))
  console.log(f, fs.statSync(f).size, JSON.stringify(lay))
  await browser.close(); server.close(); process.exit(0)
})().catch((e) => { console.error(e); process.exit(1) })
