// Helabogen 宣传片 v2 渲染：逐帧 __seek(t) → 截图 → ffmpeg 编码 + 合成配乐
// 例：node render.js --res 4k --fps 60        单帧：node render.js --still 25.3 --res 1080p
const { spawn, spawnSync } = require('child_process')
const path = require('path')
const fs = require('fs')
const os = require('os')
const { startServer } = require('./server.js')

const RES = { '540p': 0.5, '1080p': 1, '2k': 4 / 3, '4k': 2 }   // 540p 只用于快速自查
const DURATION = 60

function parseArgs() {
  const a = {
    res: '1080p', fps: 30, encoder: 'auto', browser: 'auto', chrome: process.env.CHROME_PATH || '',
    workers: Math.max(1, Math.min(2, Math.floor(os.cpus().length / 2))),
    from: 0, to: DURATION, out: '', outdir: '', crf: 16, still: null, gpu: true, audio: '', ss: 1, quality: 95,
  }
  const v = process.argv.slice(2)
  for (let i = 0; i < v.length; i++) {
    const k = v[i].replace(/^--/, ''), n = v[i + 1]
    if (k === 'no-gpu') { a.gpu = false; continue }
    if (!(k in a)) throw new Error(`未知参数 ${v[i]}`)
    a[k] = typeof a[k] === 'number' || k === 'still' ? Number(n) : n; i++
  }
  if (!(a.res in RES)) throw new Error('--res 只能是 1080p / 2k / 4k（或自查用的 540p）')
  const dir = a.outdir ? path.resolve(a.outdir) : path.join(__dirname, 'out')
  if (!a.out) a.out = path.join(dir, a.still != null ? `still-${a.still}s-${a.res}.png` : `Helabogen宣传片-${a.res}${a.fps}.mp4`)
  return a
}
const args = parseArgs()

// 配乐：--audio 指定，否则依次找 ../audio/promo60.m4a（开发目录）、./audio/promo60.m4a（渲染包）
function findAudio() {
  const c = args.audio ? [path.resolve(args.audio)] : [path.join(__dirname, '..', 'audio', 'promo60.m4a'), path.join(__dirname, 'audio', 'promo60.m4a')]
  return c.find((p) => fs.existsSync(p)) || null
}

function findFfmpeg() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH
  if (spawnSync('ffmpeg', ['-version']).status === 0) return 'ffmpeg'
  try { return require('ffmpeg-static') } catch { /* 未安装 */ }
  throw new Error('找不到 ffmpeg：请安装 ffmpeg 并加入 PATH，或设置 FFMPEG_PATH，或 npm i ffmpeg-static')
}

// 依次尝试显卡编码器，用一小段空视频实测能不能用
function pickEncoder(ff, want) {
  const gpu = [
    ['h264_nvenc', ['-preset', 'p7', '-tune', 'hq', '-rc', 'vbr', '-cq', '16', '-b:v', '0', '-profile:v', 'high']],   // NVIDIA
    ['h264_amf', ['-quality', 'quality', '-rc', 'cqp', '-qp_i', '16', '-qp_p', '18']],                                // AMD
    ['h264_qsv', ['-preset', 'veryslow', '-global_quality', '18']],                                                   // Intel 核显
    ['h264_videotoolbox', ['-q:v', '75']],                                                                            // Mac
  ]
  const cpu = ['libx264', ['-preset', 'slow', '-crf', String(args.crf), '-profile:v', 'high']]
  const list = want === 'auto' ? [...gpu, cpu] : want === 'cpu' ? [cpu] : [...gpu, cpu].filter(([n]) => n === want)
  if (!list.length) throw new Error(`不认识的编码器 ${want}`)
  for (const [name, opts] of list) {
    const r = spawnSync(ff, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=1920x1080:d=0.1', '-c:v', name, ...opts, '-f', 'null', '-'])
    if (r.status === 0) return [name, opts]
  }
  throw new Error(`编码器不可用：${want}`)
}

function loadPlaywright() {
  for (const m of ['playwright', 'playwright-core', process.env.PLAYWRIGHT_CORE, '/root/.cache/pw-tool/node_modules/playwright-core'].filter(Boolean)) {
    try { return require(m) } catch { /* 下一个 */ }
  }
  throw new Error('找不到 playwright：请在本目录运行 npm install')
}

function gpuFlags() {
  if (!args.gpu) return ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
  const f = ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--enable-zero-copy']
  if (process.platform === 'win32') f.push('--use-angle=d3d11')
  if (process.platform === 'darwin') f.push('--use-angle=metal')
  return f
}

async function launch(flags) {
  const { chromium } = loadPlaywright()
  const base = ['--autoplay-policy=no-user-gesture-required', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', ...flags]
  if (args.chrome) return chromium.launch({ executablePath: args.chrome, args: base })
  const tries = args.browser === 'auto' ? ['msedge', 'chrome', 'chromium'] : [args.browser]
  for (const ch of tries) {
    try { return await chromium.launch({ ...(ch === 'chromium' ? {} : { channel: ch }), args: base }) } catch (e) { if (args.browser !== 'auto') throw e }
  }
  throw new Error('找不到可用浏览器：请安装 Edge 或 Chrome，或运行 npx playwright install chromium，或用 --chrome 指定浏览器路径')
}

const seen = new Set()
async function openPage(browser, url, t0) {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: RES[args.res] })
  page.setDefaultTimeout(0)
  page.on('console', (m) => {
    const s = m.text()
    if ((m.type() === 'warning' || m.type() === 'error' || s.startsWith('[舞台]')) && !seen.has(s)) { seen.add(s); console.log('  页面：' + s) }
  })
  page.on('pageerror', (e) => console.log('  页面错误：' + e.message))
  await page.goto(`${url}?t=${t0}&ss=${args.ss}`, { timeout: 0 })
  await page.evaluate(() => window.ready)
  return page
}

;(async () => {
  fs.mkdirSync(path.dirname(args.out), { recursive: true })
  const { server, page: url } = await startServer()

  // GPU 自动选择：先按显卡参数启动；WebGL 起不来就退回 SwiftShader
  let browser = await launch(gpuFlags())
  const probe = await browser.newPage()
  const gl = await probe.evaluate(() => {
    const c = document.createElement('canvas').getContext('webgl2')
    if (!c) return null
    const d = c.getExtension('WEBGL_debug_renderer_info')
    return d ? c.getParameter(d.UNMASKED_RENDERER_WEBGL) : c.getParameter(c.RENDERER)
  })
  await probe.close()
  if (!gl) {
    console.log('WebGL2 不可用，改用软件渲染（SwiftShader，很慢）')
    await browser.close()
    args.gpu = false
    browser = await launch(gpuFlags())
  } else if (/swiftshader|llvmpipe|software/i.test(gl)) {
    console.log(`注意：没用上显卡（${gl}），渲染会很慢。Windows 上请确认用的是独显，或加 --no-gpu 排查。`)
  }
  console.log(`浏览器：${browser.version()}  WebGL：${gl || 'SwiftShader'}  分辨率：${args.res}  帧率：${args.fps}`)

  if (args.still != null) {                      // 单帧：--still 25.3
    const t1 = Date.now()
    const page = await openPage(browser, url, args.still)
    await page.evaluate((t) => window.__seek(t), args.still)
    await page.screenshot({ path: args.out, timeout: 0 })
    console.log(`已输出 ${args.out}（${((Date.now() - t1) / 1000).toFixed(1)} 秒）`)
    await browser.close(); server.close()
    return
  }

  const ff = findFfmpeg()
  const [enc, encOpts] = pickEncoder(ff, args.encoder)
  const audio = findAudio()
  if (!audio) console.log('注意：找不到配乐 promo60.m4a，输出无声视频（可用 --audio 指定）')
  console.log(`ffmpeg：${ff}  编码器：${enc}  并行页面：${args.workers}  配乐：${audio || '无'}`)

  const first = Math.round(args.from * args.fps), last = Math.round(args.to * args.fps)
  const ffArgs = ['-y', '-v', 'warning', '-f', 'image2pipe', '-framerate', String(args.fps), '-i', '-']
  if (audio) ffArgs.push('-ss', String(args.from), '-t', String(args.to - args.from), '-i', audio, '-map', '0:v', '-map', '1:a')
  ffArgs.push('-c:v', enc, ...encOpts, '-pix_fmt', 'yuv420p', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709')
  if (audio) ffArgs.push('-c:a', 'aac', '-b:a', '320k', '-shortest')
  ffArgs.push('-movflags', '+faststart', args.out)
  const ffp = spawn(ff, ffArgs, { stdio: ['pipe', 'inherit', 'inherit'] })
  const ffDone = new Promise((res, rej) => ffp.on('close', (c) => (c === 0 ? res() : rej(new Error('ffmpeg 退出码 ' + c)))))

  // 多个页面并行截图（轮流领帧），按帧号顺序写入 ffmpeg
  const n = last - first
  const pages = await Promise.all(Array.from({ length: args.workers }, (_, w) => openPage(browser, url, (first + w) / args.fps)))
  const done = new Map()
  let written = first, next = first
  const t0 = Date.now()
  let writing = Promise.resolve()
  const flush = async () => {
    while (done.has(written)) {
      const buf = done.get(written); done.delete(written); written++
      if (!ffp.stdin.write(buf)) await new Promise((r) => ffp.stdin.once('drain', r))
      const k = written - first
      if (k % args.fps === 0 || written === last) {
        const s = (Date.now() - t0) / 1000
        process.stdout.write(`\r已写入 ${k}/${n} 帧  ${(k / s).toFixed(2)} 帧/秒  预计剩余 ${Math.round((n - k) / (k / s))} 秒   `)
      }
    }
  }
  await Promise.all(pages.map(async (page) => {
    while (next < last) {
      while (next - written > args.workers * 4) await new Promise((r) => setTimeout(r, 10))
      const f = next++
      await page.evaluate((t) => window.__seek(t), f / args.fps)
      done.set(f, await page.screenshot({ type: 'jpeg', quality: args.quality, timeout: 0 }))
      writing = writing.then(flush)
    }
  }))
  await writing
  ffp.stdin.end()
  await ffDone
  await browser.close(); server.close()
  console.log(`\n完成：${args.out}（用时 ${Math.round((Date.now() - t0) / 1000)} 秒）`)
})().catch((e) => { console.error('\n渲染失败：', e.message); process.exit(1) })
