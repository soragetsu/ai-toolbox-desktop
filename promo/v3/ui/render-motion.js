// 卡片动效小样渲染：node ui/render-motion.js [--demos home,expand,team] [--fps 30] [--outdir out/T2] [--stills 0.6,1.5,2.5] [--dpr 1.3333]
// 页面始终按逻辑 1920×1080 排版；--dpr 只改 deviceScaleFactor（4/3 → 2560×1440），文字/描边/模糊/阴影都由浏览器按 DPR 矢量重绘，不是放大位图
// 逐帧 __seek(t) → JPEG → ffmpeg H.264（1080p，yuv420p，crf 16）
const path = require('path'), fs = require('fs'), os = require('os')
const { spawnSync } = require('child_process')
const { startServer } = require('../server.js')
const { chromium } = require('playwright')
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i > 0 ? process.argv[i + 1] : d }
const demos = arg('demos', 'home,expand').split(','), fps = Number(arg('fps', 30))
const outdir = path.resolve(__dirname, '..', arg('outdir', 'out/T2')); fs.mkdirSync(outdir, { recursive: true })
const dpr = Number(arg('dpr', 1)), tag = dpr === 1 ? '1080p' : `${Math.round(1080 * dpr)}p`
const stills = arg('stills', '').split(',').filter(Boolean).map(Number)

;(async () => {
  const { server, base } = await startServer()
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || ['/usr/local/bin/chromium', '/usr/bin/chromium'].find((p) => fs.existsSync(p)),
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--disable-dev-shm-usage', '--force-color-profile=srgb'] })
  for (const d of demos) {
    const t0 = Date.now()
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: dpr })
    await page.goto(`${base}/v3/ui/motion.html?demo=${d}`)
    await page.waitForFunction('window.__ready === true', null, { timeout: 60000 })
    const dur = await page.evaluate(() => window.__dur)
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `t2-${d}-`))
    const n = Math.round(dur * fps)
    for (let f = 0; f < n; f++) {
      await page.evaluate((t) => window.__seek(t), f / fps)
      await page.screenshot({ path: path.join(tmp, `${String(f).padStart(4, '0')}.jpg`), type: 'jpeg', quality: 95 })
    }
    for (const t of stills) {
      await page.evaluate((t) => window.__seek(t), t)
      await page.screenshot({ path: path.join(outdir, `${d}_${t.toFixed(2)}s${dpr === 1 ? '' : '_' + tag}.jpg`), type: 'jpeg', quality: 90 })
    }
    await page.close()
    const out = path.join(outdir, `T2_motion_${d}_${tag}${fps}.mp4`)
    const r = spawnSync('ffmpeg', ['-loglevel', 'error', '-y', '-framerate', String(fps), '-i', path.join(tmp, '%04d.jpg'),
      '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-c:v', 'libx264', '-preset', 'slow', '-crf', '16', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out], { stdio: 'inherit' })
    if (r.status) throw new Error('ffmpeg 失败')
    fs.rmSync(tmp, { recursive: true, force: true })
    console.log(`${d}: ${n} 帧 ${((Date.now() - t0) / 1000).toFixed(1)}s → ${out}`)
  }
  await browser.close(); server.close(); process.exit(0)
})().catch((e) => { console.error(e); process.exit(1) })
