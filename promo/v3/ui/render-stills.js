// 渲染 3 张界面静帧：node ui/render-stills.js [--only 1,2,3] [--scales 1,2] [--outdir out/stills]
// 每张：清晰层截图（PNG）+ 角注层（透明 PNG）→ ui/post.py 做景深、叠角注、出 JPG（q90）与对比图
const path = require('path'), fs = require('fs')
const { spawnSync } = require('child_process')
const { startServer } = require('../server.js')
const { chromium } = require('playwright')

const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d }
const only = arg('only', '1,2,3').split(',').map(Number)
const scales = arg('scales', '1,2').split(',').map(Number)
const outdir = path.resolve(__dirname, '..', arg('outdir', 'out/stills'))
const tmp = path.join(outdir, '_raw'); fs.mkdirSync(tmp, { recursive: true })

;(async () => {
  const { server, base } = await startServer()
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || ['/usr/local/bin/chromium', '/usr/bin/chromium'].find((p) => fs.existsSync(p)),
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage', '--force-color-profile=srgb'] })
  for (const s of only) for (const k of scales) {
    const t0 = Date.now()
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: k })
    const shoot = async (note) => {
      await page.goto(`${base}/v3/ui/stills.html?s=${s}${note ? '&note' : ''}`)
      await page.waitForFunction('window.__ready === true', null, { timeout: 60000 })
      await page.waitForTimeout(300)
      const f = path.join(tmp, `s${s}_${k}x${note ? '_note' : ''}.png`)
      await page.screenshot({ path: f, omitBackground: !!note })
      return f
    }
    const sharp = await shoot(false)
    const dof = await page.evaluate(() => window.__dof)
    const note = await shoot(true)
    await page.close()
    fs.writeFileSync(path.join(tmp, `s${s}_dof.json`), JSON.stringify(dof))
    const r = spawnSync('python3', [path.join(__dirname, 'post.py'), sharp, note, path.join(tmp, `s${s}_dof.json`), String(k), outdir, String(s)], { stdio: 'inherit' })
    if (r.status) throw new Error('post.py 失败')
    console.log(`still ${s} @${k}x  ${((Date.now() - t0) / 1000).toFixed(1)}s`)
  }
  await browser.close(); server.close(); process.exit(0)
})().catch((e) => { console.error(e); process.exit(1) })
