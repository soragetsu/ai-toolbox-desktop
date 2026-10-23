// Helabogen 宣传片 v3 渲染：逐帧 __seek(t) → 截图 → ffmpeg 编码 → 拼接 + 混入配乐
// 成片：  node render.js                       （默认 2K60 = 2560×1440 @ 60fps，自动用显卡）
//         node render.js --res 1080p | 2k | 4k  [--fps 60] [--workers 2] [--encoder auto|cpu|h264_nvenc|h264_amf|h264_qsv|hevc_nvenc]
// 片段：  node render.js --from 12 --to 20 --res 540p --out out/sample.mp4
// 抽帧：  node render.js --stills 12.5,14.3 --outdir out/stills [--res 1080p]
// 软件渲染：--no-gpu（没显卡 / 显卡驱动异常时，用 SwiftShader，很慢）
// 断点续渲：成片按 10 秒一段渲到 <输出名>.parts/，中途中断后用同样的命令重跑，已完成的段会跳过。
const { spawn, spawnSync } = require('child_process')
const path = require('path')
const fs = require('fs')
const os = require('os')
const { startServer } = require('./server.js')

const RES = { '540p': 0.5, '720p': 2 / 3, '1080p': 1, '2k': 4 / 3, '1440p': 4 / 3, '4k': 2 }
const DURATION = 73.84
const SEG = 10   // 每段秒数（断点续渲 / 并行的粒度）

function parseArgs() {
  const a = { res: '', scale: 0, from: 0, to: DURATION, fps: 60, n: 12000, out: '', outdir: '', stills: '', crf: 16,
    audio: '', chrome: process.env.CHROME_PATH || '', browser: 'auto', workers: 0, encoder: 'auto', format: 'jpeg', quality: 95,
    gpu: true, keep: false }
  const v = process.argv.slice(2)
  for (let i = 0; i < v.length; i++) {
    const k = v[i].replace(/^--/, ''), n = v[i + 1]
    if (k === 'gpu') { a.gpu = true; continue }
    if (k === 'no-gpu') { a.gpu = false; continue }
    if (k === 'keep') { a.keep = true; continue }
    if (k === 'help' || k === 'h') { console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(0, 7).join('\n').replace(/^\/\/ ?/gm, '')); process.exit(0) }
    if (!(k in a) || n === undefined) throw new Error(`未知参数或缺值 ${v[i]}（node render.js --help 查看用法）`)
    a[k] = typeof a[k] === 'number' ? Number(n) : n; i++
  }
  if (!a.scale) {
    const r = (a.res || '2k').toLowerCase()
    if (!(r in RES)) throw new Error('--res 只能是 1080p / 2k / 4k（自查可用 540p / 720p）')
    a.res = r; a.scale = RES[r]
  } else a.res = `${Math.round(1080 * a.scale)}p`
  a.to = Math.min(a.to, DURATION)
  const dir = a.outdir ? path.resolve(a.outdir) : path.join(__dirname, 'out')
  a.outdir = dir
  const full = a.from === 0 && a.to === DURATION
  if (!a.out) a.out = path.join(dir, full ? `Helabogen宣传片-${a.res}${a.fps}.mp4` : `Helabogen-${a.from}-${a.to}s-${a.res}${a.fps}.mp4`)
  a.out = path.resolve(a.out)
  return a
}
const args = parseArgs()
const W = Math.round(1920 * args.scale / 2) * 2, H = Math.round(1080 * args.scale / 2) * 2

function findAudio() {
  const c = args.audio ? [path.resolve(args.audio)] : [path.join(__dirname, 'ref', 'music.m4a'), path.join(__dirname, 'audio', 'music.m4a')]
  return c.find((p) => fs.existsSync(p)) || null
}

function findFfmpeg() {
  if (process.env.FFMPEG_PATH) return process.env.FFMPEG_PATH
  const local = path.join(__dirname, '..', 'bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg')
  if (fs.existsSync(local)) return local
  if (spawnSync('ffmpeg', ['-version']).status === 0) return 'ffmpeg'
  try { const p = require('ffmpeg-static'); if (p && fs.existsSync(p)) return p } catch { /* 未安装 */ }
  throw new Error('找不到 ffmpeg：请运行 npm install（会装 ffmpeg-static），或安装 ffmpeg 并加入 PATH，或设置 FFMPEG_PATH')
}

// 依次实测显卡编码器（2K/4K 尺寸），用不了就回退 libx264
function pickEncoder(ff, want) {
  const gpu = [
    ['h264_nvenc', ['-preset', 'p7', '-tune', 'hq', '-rc', 'vbr', '-cq', '17', '-b:v', '0', '-maxrate', '120M', '-bufsize', '240M', '-profile:v', 'high', '-bf', '2']],   // NVIDIA
    ['h264_amf', ['-quality', 'quality', '-rc', 'cqp', '-qp_i', '16', '-qp_p', '18', '-qp_b', '20']],                                  // AMD
    ['h264_qsv', ['-preset', 'veryslow', '-global_quality', '18']],                                                                    // Intel
    ['h264_videotoolbox', ['-q:v', '80']],                                                                                             // Mac
  ]
  const extra = [['hevc_nvenc', ['-preset', 'p7', '-tune', 'hq', '-rc', 'vbr', '-cq', '19', '-b:v', '0', '-tag:v', 'hvc1']]]
  const cpu = ['libx264', ['-preset', 'slow', '-crf', String(args.crf), '-profile:v', 'high']]
  const all = [...gpu, ...extra, cpu]
  const list = want === 'auto' ? [...gpu, cpu] : want === 'cpu' ? [cpu] : all.filter(([n]) => n === want)
  if (!list.length) throw new Error(`不认识的编码器 ${want}`)
  for (const [name, opts] of list) {
    const r = spawnSync(ff, ['-v', 'error', '-f', 'lavfi', '-i', `color=c=black:s=${W}x${H}:r=${args.fps}:d=0.2`, '-pix_fmt', 'yuv420p', '-c:v', name, ...opts, '-f', 'null', '-'])
    if (r.status === 0) return [name, opts]
  }
  throw new Error(`编码器不可用：${want}`)
}

function loadPlaywright() {
  for (const m of ['playwright', 'playwright-core', process.env.PLAYWRIGHT_CORE].filter(Boolean)) {
    try { return require(m) } catch { /* 下一个 */ }
  }
  throw new Error('找不到 playwright：请在本目录运行 npm install')
}

function gpuFlags(gpu) {
  if (!gpu) return ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
  const f = ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-gpu-rasterization', '--enable-zero-copy', '--disable-gpu-driver-bug-workarounds']
  if (process.platform === 'win32') f.push('--use-angle=d3d11', '--force_high_performance_gpu')
  if (process.platform === 'darwin') f.push('--use-angle=metal')
  return f
}

function linuxChrome() {
  for (const p of ['/usr/local/bin/chromium', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome']) if (fs.existsSync(p)) return p
}

async function launch(gpu) {
  const { chromium } = loadPlaywright()
  const base = ['--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    '--disable-dev-shm-usage', '--hide-scrollbars', ...gpuFlags(gpu)]
  if (args.chrome) return chromium.launch({ executablePath: args.chrome, args: base })
  const tries = args.browser === 'auto' ? ['msedge', 'chrome', 'chromium', 'system'] : [args.browser]
  let last
  for (const ch of tries) {
    try {
      if (ch === 'system') { const p = linuxChrome(); if (!p) continue; return await chromium.launch({ executablePath: p, args: base }) }
      return await chromium.launch({ ...(ch === 'chromium' ? {} : { channel: ch }), args: base })
    } catch (e) { last = e; if (args.browser !== 'auto') throw e }
  }
  throw new Error('找不到可用浏览器：请安装 Edge 或 Chrome，或运行 npx playwright install chromium，或用 --chrome 指定浏览器路径\n' + (last?.message || ''))
}

async function probeGL(browser) {
  const p = await browser.newPage()
  const r = await p.evaluate(() => {
    const c = document.createElement('canvas').getContext('webgl2')
    if (!c) return null
    const d = c.getExtension('WEBGL_debug_renderer_info')
    return d ? c.getParameter(d.UNMASKED_RENDERER_WEBGL) : c.getParameter(c.RENDERER)
  })
  await p.close()
  return r
}

const seen = new Set()
async function openPage(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: args.scale })
  page.setDefaultTimeout(0)
  page.on('console', (m) => {
    const s = m.text()
    if ((m.type() === 'error' || m.type() === 'warning') && !seen.has(s) && !/Failed to load resource/.test(s)) { seen.add(s); console.log('\n  页面：' + s) }
  })
  page.on('pageerror', (e) => console.log('\n  页面错误：' + e.message))
  await page.goto(`${url}?scale=${args.scale}&n=${args.n}`, { timeout: 0 })
  await page.evaluate(() => window.ready)
  return page
}

const shot = (page) => page.screenshot({ type: args.format, ...(args.format === 'jpeg' ? { quality: args.quality } : {}), timeout: 0,
  clip: { x: 0, y: 0, width: 1920, height: 1080 } })   // CSS px；输出像素 = 1920·scale（DPR）

function fmt(s) { s = Math.max(0, Math.round(s)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return (h ? `${h}时` : '') + `${m}分${s % 60}秒` }

// 渲一段帧 [f0, f1) 到 file（只有视频轨）
async function renderSegment(page, ff, enc, f0, f1, file, onFrame) {
  const tmp = file + '.part.mp4'
  const a = ['-y', '-v', 'error', '-f', 'image2pipe', '-framerate', String(args.fps), '-i', '-',
    '-vf', `scale=${W}:${H}:flags=lanczos,format=yuv420p`, '-r', String(args.fps),
    '-c:v', enc[0], ...enc[1], '-g', String(args.fps * 2),
    '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv', '-an', tmp]
  const p = spawn(ff, a, { stdio: ['pipe', 'inherit', 'inherit'] })
  const done = new Promise((res, rej) => { p.on('error', rej); p.on('close', (c) => (c === 0 ? res() : rej(new Error('ffmpeg 退出码 ' + c)))) })
  for (let f = f0; f < f1; f++) {
    await page.evaluate((t) => window.__seek(t), f / args.fps)
    const buf = await shot(page)
    if (!p.stdin.write(buf)) await new Promise((r) => p.stdin.once('drain', r))
    onFrame()
  }
  p.stdin.end()
  await done
  fs.renameSync(tmp, file)
}

;(async () => {
  const t0 = Date.now()
  const { server, page: url } = await startServer()
  let gpu = args.gpu
  let browser = await launch(gpu)
  let gl = await probeGL(browser)
  if (gpu && !gl) {
    console.log('WebGL2 用显卡起不来，改用软件渲染（SwiftShader，很慢）')
    await browser.close(); gpu = false
    browser = await launch(false); gl = await probeGL(browser)
  }
  if (!gl) throw new Error('浏览器没有 WebGL2，无法渲染')
  const soft = /swiftshader|llvmpipe|software|basic render/i.test(gl)
  if (gpu && soft) console.log(`注意：没用上显卡（${gl}），渲染会很慢。Windows：设置 → 系统 → 屏幕 → 显示卡，把 Edge/Chrome 设为「高性能」。`)
  console.log(`浏览器 ${browser.version()}｜WebGL：${gl}｜输出 ${W}×${H} @ ${args.fps}fps`)

  if (args.stills) {
    fs.mkdirSync(args.outdir, { recursive: true })
    const page = await openPage(browser, url)
    for (const s of args.stills.split(',').map(Number)) {
      const t1 = Date.now()
      await page.evaluate((t) => window.__seek(t), s)
      const f = path.join(args.outdir, `still-${s.toFixed(2)}-${args.res}.png`)
      fs.writeFileSync(f, await page.screenshot({ type: 'png', timeout: 0, clip: { x: 0, y: 0, width: 1920, height: 1080 } }))
      console.log(`${f}  ${((Date.now() - t1) / 1000).toFixed(2)}s`)
    }
    await browser.close(); server.close(); return
  }

  const ff = findFfmpeg()
  const enc = pickEncoder(ff, args.encoder)
  const audio = findAudio()
  const workers = args.workers || (soft ? 1 : Math.max(1, Math.min(3, Math.floor(os.cpus().length / 4))))
  console.log(`ffmpeg：${ff}｜编码器：${enc[0]}｜并行页面：${workers}｜配乐：${audio || '无（输出无声）'}`)

  // 切段
  const first = Math.round(args.from * args.fps), last = Math.round(args.to * args.fps), total = last - first
  const segLen = SEG * args.fps
  const partsDir = args.out + '.parts'
  fs.mkdirSync(partsDir, { recursive: true })
  const sig = JSON.stringify({ W, H, fps: args.fps, enc: enc[0], first, last, seg: SEG, q: args.quality, crf: args.crf })
  const sigFile = path.join(partsDir, 'settings.json')
  if (fs.existsSync(sigFile) && fs.readFileSync(sigFile, 'utf8') !== sig) {
    console.log('设置和上次不同，清掉旧的分段重新渲染')
    for (const f of fs.readdirSync(partsDir)) fs.rmSync(path.join(partsDir, f), { force: true })
  }
  fs.writeFileSync(sigFile, sig)
  const segs = []
  for (let f = first, i = 0; f < last; f += segLen, i++) segs.push({ f0: f, f1: Math.min(last, f + segLen), file: path.join(partsDir, `seg-${String(i).padStart(3, '0')}.mp4`) })
  const todo = segs.filter((s) => !fs.existsSync(s.file))
  const skipped = segs.length - todo.length
  if (skipped) console.log(`续渲：已有 ${skipped}/${segs.length} 段，跳过`)
  const todoFrames = todo.reduce((n, s) => n + s.f1 - s.f0, 0)
  let doneFrames = 0
  const tr = Date.now()
  const tick = () => {
    doneFrames++
    if (doneFrames % 10 === 0 || doneFrames === todoFrames) {
      const s = (Date.now() - tr) / 1000
      process.stdout.write(`\r${doneFrames}/${todoFrames} 帧  ${(s / doneFrames).toFixed(2)} 秒/帧  已用 ${fmt(s)}  预计剩余 ${fmt((todoFrames - doneFrames) * s / doneFrames)}     `)
    }
  }
  const queue = todo.slice()
  await Promise.all(Array.from({ length: Math.min(workers, queue.length) }, async () => {
    const page = await openPage(browser, url)
    for (let s; (s = queue.shift());) await renderSegment(page, ff, enc, s.f0, s.f1, s.file, tick)
    await page.close()
  }))
  await browser.close(); server.close()

  // 拼接 + 配乐
  console.log('\n拼接分段' + (audio ? ' + 混入配乐' : ''))
  const list = path.join(partsDir, 'list.txt')
  fs.writeFileSync(list, segs.map((s) => `file '${path.basename(s.file)}'`).join('\n'))
  const dur = (last - first) / args.fps
  const fa = ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', list]
  if (audio) fa.push('-ss', String(first / args.fps), '-t', dur.toFixed(3), '-i', audio, '-map', '0:v', '-map', '1:a',
    '-af', `afade=t=in:d=0.02,afade=t=out:st=${Math.max(0, dur - 0.3).toFixed(3)}:d=0.3`, '-c:a', 'aac', '-b:a', '320k', '-ar', '48000')
  fa.push('-c:v', 'copy', '-t', dur.toFixed(3), '-movflags', '+faststart', args.out)
  const r = spawnSync(ff, fa, { stdio: 'inherit' })
  if (r.status !== 0) throw new Error('拼接失败（ffmpeg 退出码 ' + r.status + '）')
  if (!args.keep) fs.rmSync(partsDir, { recursive: true, force: true })
  console.log(`完成：${args.out}\n渲染 ${fmt((Date.now() - tr) / 1000)}，总计 ${fmt((Date.now() - t0) / 1000)}（${total} 帧）`)
})().catch((e) => { console.error('\n渲染失败：', e.stack || e.message); process.exit(1) })
