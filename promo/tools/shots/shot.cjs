// 用法：node shot.cjs <outdir> <scale> name=query#hash[@actions] ...
const { chromium } = require('/root/.cache/pw-tool/node_modules/playwright-core')
const [out, scale, ...jobs] = process.argv.slice(2)
;(async () => {
  const browser = await chromium.launch({ executablePath: '/root/.cache/ms-playwright/chromium-1140/chrome-linux/chrome', args: ['--no-sandbox', '--font-render-hinting=none', '--disable-dev-shm-usage', ...(process.env.PWARGS ? process.env.PWARGS.split(' ') : [])] })
  for (const job of jobs) {
    const k = job.indexOf(':'); const name = job.slice(0, k), rest = job.slice(k + 1)
    const [url, act] = rest.split('@')
    const ctx = await browser.newContext({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: Number(scale) })
    const page = await ctx.newPage()
    page.on('pageerror', (e) => console.log('ERR', name, e.message))
    await page.goto('http://127.0.0.1:5182/' + url, { waitUntil: 'networkidle' })
    await page.waitForTimeout(1500)
    if (act) {
      const fn = require(process.cwd() + '/actions.cjs')[act]
      if (fn) await fn(page)
    }
    await page.evaluate(() => document.fonts.ready)
    await page.waitForTimeout(800)
    // 3 倍整页截图在本机（无 GPU、1GB 内存）会失败，改为 2×2 分块截取后用 ImageMagick 拼接
    if (Number(scale) > 1) {
      // 重叠 60px 分块截取，裁掉边缘（避免 backdrop-filter 模糊在分块边缘失真造成接缝），再拼接
      const S = Number(scale), M = 60, cp = require('child_process'), fs = require('fs')
      const rows = []
      for (const y of [0, 430]) {
        const row = []
        for (const x of [0, 680]) {
          const cx = Math.max(0, x - M), cy = Math.max(0, y - M)
          const cw = Math.min(1360, x + 680 + M) - cx, ch = Math.min(860, y + 430 + M) - cy
          const f = `${out}/${name}_${x}_${y}.png`
          await page.screenshot({ path: f, clip: { x: cx, y: cy, width: cw, height: ch } })
          cp.execFileSync('convert', [f, '-crop', `${680 * S}x${430 * S}+${(x - cx) * S}+${(y - cy) * S}`, '+repage', f])
          row.push(f)
        }
        rows.push(row)
      }
      cp.execFileSync('convert', ['(', ...rows[0], '+append', ')', '(', ...rows[1], '+append', ')', '-append', '+repage', `${out}/${name}.png`])
      rows.flat().forEach((f) => fs.unlinkSync(f))
    } else await page.screenshot({ path: `${out}/${name}.png` })
    console.log('ok', name)
    await ctx.close()
  }
  await browser.close()
})()
