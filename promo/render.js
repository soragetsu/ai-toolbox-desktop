// AI 工具箱宣传片渲染：逐帧截图 promo.html → ffmpeg 编码 + 合成配乐
// 用法见 README.md，例：node render.js --res 2k --fps 60
const { chromium } = require('playwright')
const { spawn, spawnSync } = require('child_process')
const path = require('path')
const fs = require('fs')
const os = require('os')
const { pathToFileURL } = require('url')

const RES = { '1080p': 1, '2k': 4 / 3, '4k': 2 }
const DURATION = 60

function parseArgs() {
  const a = { res: '1080p', fps: 30, encoder: 'auto', browser: 'auto', workers: Math.max(1, Math.min(4, Math.floor(os.cpus().length / 2))),
    from: 0, to: DURATION, out: '', crf: 16, still: null, gpu: true }
  const v = process.argv.slice(2)
  for (let i = 0; i < v.length; i++) {
    const k = v[i].replace(/^--/, ''), n = v[i + 1]
    if (k === 'no-gpu') { a.gpu = false; continue }
    if (!(k in a)) throw new Error(`未知参数 ${v[i]}`)
    a[k] = typeof a[k] === 'number' ? Number(n) : n; i++
  }
  if (!(a.res in RES)) throw new Error('--res 只能是 1080p / 2k / 4k')
  if (!a.out) a.out = path.join(__dirname, 'out', a.still != null ? `still-${a.still}s-${a.res}.png` : `AI工具箱宣传片-${a.res}${a.fps}.mp4`)
  return a
}

function findFfmpeg() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH
  if (spawnSync('ffmpeg', ['-version']).status === 0) return 'ffmpeg'
  try { return require('ffmpeg-static') } catch { /* 未安装 */ }
  throw new Error('找不到 ffmpeg：请安装 ffmpeg 并加入 PATH，或设置 FFMPEG_PATH，或 npm i ffmpeg-static')
}

// 依次尝试显卡编码器，用 1 帧空视频实测能不能用
function pickEncoder(ff, want) {
  const gpu = [
    ['h264_nvenc', ['-preset', 'p7', '-tune', 'hq', '-rc', 'vbr', '-cq', '16', '-b:v', '0']],   // NVIDIA
    ['h264_amf', ['-quality', 'quality', '-rc', 'cqp', '-qp_i', '16', '-qp_p', '18']],           // AMD
    ['h264_qsv', ['-preset', 'veryslow', '-global_quality', '18']],                              // Intel 核显
    ['h264_videotoolbox', ['-q:v', '75']],                                                       // Mac
  ]
  const cpu = ['libx264', ['-preset', 'slow', '-crf', String(args.crf)]]
  const list = want === 'auto' ? [...gpu, cpu] : want === 'cpu' ? [cpu] : [...gpu, cpu].filter(([n]) => n === want)
  if (!list.length) throw new Error(`不认识的编码器 ${want}`)
  for (const [name, opts] of list) {
    const r = spawnSync(ff, ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=1920x1080:d=0.1', '-c:v', name, ...opts, '-f', 'null', '-'])
    if (r.status === 0) return [name, opts]
  }
  throw new Error(`编码器不可用：${want}`)
}

async function launch() {
  const flags = args.gpu
    ? ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--enable-zero-copy', ...(process.platform === 'win32' ? ['--use-angle=d3d11'] : [])]
    : []
  const tries = args.browser === 'auto' ? ['msedge', 'chrome', 'chromium'] : [args.browser]
  for (const ch of tries) {
    try { return await chromium.launch({ ...(ch === 'chromium' ? {} : { channel: ch }), args: flags }) } catch (e) { if (args.browser !== 'auto') throw e }
  }
  throw new Error('找不到可用浏览器：请安装 Edge 或 Chrome，或运行 npx playwright install chromium')
}

async function openPage(browser) {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: RES[args.res] })
  await page.goto(pathToFileURL(path.join(__dirname, 'promo.html')).href)
  await page.evaluate(() => window.ready)
  return page
}

const args = parseArgs()

;(async () => {
  fs.mkdirSync(path.dirname(args.out), { recursive: true })
  const browser = await launch()
  console.log(`浏览器：${browser.version()}  分辨率：${args.res}  帧率：${args.fps}`)

  if (args.still != null) {                      // 单帧预览：--still 25.3
    const page = await openPage(browser)
    await page.evaluate((t) => window.seek(t), Number(args.still))
    await page.screenshot({ path: args.out })
    console.log('已输出', args.out)
    return browser.close()
  }

  const ff = findFfmpeg()
  const [enc, encOpts] = pickEncoder(ff, args.encoder)
  console.log(`ffmpeg：${ff}  编码器：${enc}  并行页面：${args.workers}`)

  const first = Math.round(args.from * args.fps), last = Math.round(args.to * args.fps)
  const ffArgs = ['-y', '-v', 'warning', '-f', 'image2pipe', '-framerate', String(args.fps), '-i', '-',
    '-ss', String(args.from), '-t', String(args.to - args.from), '-i', path.join(__dirname, 'audio', 'promo60.m4a'),
    '-map', '0:v', '-map', '1:a', '-c:v', enc, ...encOpts, '-pix_fmt', 'yuv420p', '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
    '-c:a', 'aac', '-b:a', '320k', '-shortest', '-movflags', '+faststart', args.out]
  const ffp = spawn(ff, ffArgs, { stdio: ['pipe', 'inherit', 'inherit'] })
  const ffDone = new Promise((res, rej) => ffp.on('close', (c) => (c === 0 ? res() : rej(new Error('ffmpeg 退出码 ' + c)))))

  // 多个页面并行截图，按帧号顺序写入 ffmpeg
  const pages = await Promise.all(Array.from({ length: args.workers }, () => openPage(browser)))
  const done = new Map()
  let next = first, written = first
  const t0 = Date.now()
  const write = async () => {
    while (done.has(written)) {
      const buf = done.get(written); done.delete(written); written++
      if (!ffp.stdin.write(buf)) await new Promise((r) => ffp.stdin.once('drain', r))
    }
  }
  let writing = Promise.resolve()
  await Promise.all(pages.map(async (page) => {
    while (next < last) {
      while (next - written > args.workers * 4) await new Promise((r) => setTimeout(r, 5))
      const f = next++
      await page.evaluate((t) => window.seek(t), f / args.fps)
      done.set(f, await page.screenshot({ type: 'jpeg', quality: 95 }))
      writing = writing.then(write)
      if (f % args.fps === 0) {
        const s = (Date.now() - t0) / 1000, n = f - first + 1
        process.stdout.write(`\r第 ${(f / args.fps).toFixed(0)} 秒  ${n}/${last - first} 帧  ${(n / s).toFixed(1)} 帧/秒  预计剩余 ${Math.round((last - first - n) / (n / s))} 秒   `)
      }
    }
  }))
  await writing
  ffp.stdin.end()
  await ffDone
  await browser.close()
  console.log(`\n完成：${args.out}（用时 ${Math.round((Date.now() - t0) / 1000)} 秒）`)
})().catch((e) => { console.error('\n渲染失败：', e.message); process.exit(1) })
