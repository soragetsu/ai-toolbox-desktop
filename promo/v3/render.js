// Helabogen 宣传片 v3 渲染：逐帧 __seek(t) → 截图 → ffmpeg 编码 + 混入配乐对应段
// 例：node render.js --from 12 --to 20 --fps 60 --out /data/promo-v3-out/sample.mp4
//     node render.js --stills 12.5,14.3,15.2 --outdir /data/promo-v3-out/stills [--scale 0.5]
// 无 GPU 的机器自动走 SwiftShader（--enable-unsafe-swiftshader）。
const { spawn, spawnSync } = require('child_process')
const path = require('path')
const fs = require('fs')
const { startServer } = require('./server.js')

function parseArgs() {
  const a = { from: 12, to: 20, fps: 60, scale: 1, n: 12000, out: '', outdir: path.join(__dirname, 'out'), stills: '', crf: 14,
    audio: path.join(__dirname, 'ref', 'music.m4a'), chrome: process.env.CHROME_PATH || '', workers: 1, format: 'jpeg', gpu: false }
  const v = process.argv.slice(2)
  for (let i = 0; i < v.length; i++) {
    const k = v[i].replace(/^--/, ''), n = v[i + 1]
    if (k === 'gpu') { a.gpu = true; continue }
    if (!(k in a)) throw new Error(`未知参数 ${v[i]}`)
    a[k] = typeof a[k] === 'number' ? Number(n) : n; i++
  }
  if (!a.out) a.out = path.join(a.outdir, `particle-${a.from}-${a.to}s-${Math.round(1080 * a.scale)}p${a.fps}.mp4`)
  return a
}
const args = parseArgs()

function findChrome() {
  if (args.chrome) return args.chrome
  for (const p of ['/usr/local/bin/chromium', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome']) if (fs.existsSync(p)) return p
  return undefined   // 用 playwright 自带的
}

async function launch() {
  const { chromium } = require('playwright')
  const flags = ['--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-dev-shm-usage',
    ...(args.gpu ? ['--enable-gpu', '--ignore-gpu-blocklist'] : ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'])]
  return chromium.launch({ executablePath: findChrome(), args: flags })
}

async function openPage(browser, url) {
  const page = await browser.newPage({ viewport: { width: Math.round(1920 * args.scale), height: Math.round(1080 * args.scale) }, deviceScaleFactor: 1 })
  page.setDefaultTimeout(0)
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') console.log('  页面：' + m.text()) })
  page.on('pageerror', (e) => console.log('  页面错误：' + e.message))
  await page.goto(`${url}?scale=${args.scale}&n=${args.n}`, { timeout: 0 })
  await page.evaluate(() => window.ready)
  return page
}

const shot = (page) => page.screenshot({ type: args.format, ...(args.format === 'jpeg' ? { quality: 95 } : {}), timeout: 0,
  clip: { x: 0, y: 0, width: Math.round(1920 * args.scale), height: Math.round(1080 * args.scale) } })

;(async () => {
  const { server, page: url } = await startServer()
  const browser = await launch()
  const t0 = Date.now()
  const page = await openPage(browser, url)
  console.log(`页面就绪 ${((Date.now() - t0) / 1000).toFixed(1)}s  WebGL：${await page.evaluate(() => {
    const g = document.getElementById('gl').getContext('webgl2'); const d = g.getExtension('WEBGL_debug_renderer_info'); return d ? g.getParameter(d.UNMASKED_RENDERER_WEBGL) : '?' })}`)

  if (args.stills) {
    fs.mkdirSync(args.outdir, { recursive: true })
    for (const s of args.stills.split(',').map(Number)) {
      const t1 = Date.now()
      await page.evaluate((t) => window.__seek(t), s)
      const f = path.join(args.outdir, `still-${s.toFixed(2)}.png`)
      fs.writeFileSync(f, await page.screenshot({ type: 'png', timeout: 0 }))
      console.log(`${f}  ${((Date.now() - t1) / 1000).toFixed(2)}s`)
    }
    await browser.close(); server.close(); return
  }

  fs.mkdirSync(path.dirname(args.out), { recursive: true })
  const first = Math.round(args.from * args.fps), last = Math.round(args.to * args.fps), n = last - first
  const dur = args.to - args.from
  const ff = ['-y', '-v', 'warning', '-f', 'image2pipe', '-framerate', String(args.fps), '-i', '-']
  const hasAudio = args.audio && fs.existsSync(args.audio)
  if (hasAudio) ff.push('-ss', String(args.from), '-t', String(dur), '-i', args.audio, '-map', '0:v', '-map', '1:a',
    '-af', `afade=t=in:d=0.03,afade=t=out:st=${(dur - 0.25).toFixed(3)}:d=0.25`)
  ff.push('-c:v', 'libx264', '-preset', 'slow', '-crf', String(args.crf), '-profile:v', 'high', '-pix_fmt', 'yuv420p',
    '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709')
  if (hasAudio) ff.push('-c:a', 'aac', '-b:a', '320k', '-shortest')
  ff.push('-movflags', '+faststart', args.out)
  const ffp = spawn('ffmpeg', ff, { stdio: ['pipe', 'inherit', 'inherit'] })
  const ffDone = new Promise((res, rej) => ffp.on('close', (c) => (c === 0 ? res() : rej(new Error('ffmpeg 退出码 ' + c)))))
  const tr = Date.now()
  for (let f = first; f < last; f++) {
    await page.evaluate((t) => window.__seek(t), f / args.fps)
    const buf = await shot(page)
    if (!ffp.stdin.write(buf)) await new Promise((r) => ffp.stdin.once('drain', r))
    const k = f - first + 1
    if (k % 10 === 0 || k === n) {
      const s = (Date.now() - tr) / 1000
      process.stdout.write(`\r${k}/${n} 帧  ${(s / k).toFixed(2)} 秒/帧  已用 ${Math.round(s)}s  预计剩余 ${Math.round((n - k) * s / k)}s   `)
    }
  }
  ffp.stdin.end()
  await ffDone
  await browser.close(); server.close()
  console.log(`\n完成：${args.out}（渲染 ${Math.round((Date.now() - tr) / 1000)} 秒，总计 ${Math.round((Date.now() - t0) / 1000)} 秒）`)
})().catch((e) => { console.error('\n渲染失败：', e.stack || e.message); process.exit(1) })
