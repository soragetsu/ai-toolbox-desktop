/**
 * 离线用本机 Chrome / Edge（headless --dump-dom）跑自定义层页面运行时：不需要 Electron，也不经 rk-layer 协议，
 * 只验证页面内那一层（时钟 / 随机 / 新 realm / canvas / CSP）。找不到浏览器时测试跳过。
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

export function findChromium(): string | undefined {
  const env = process.env.RK_CHROMIUM
  if (env && existsSync(env)) return env
  const c = process.platform === 'win32'
    ? [
        join(process.env['ProgramFiles'] ?? 'C:\\Program Files', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Google', 'Chrome', 'Application', 'chrome.exe'),
        join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
        join(process.env['ProgramFiles'] ?? 'C:\\Program Files', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      ]
    : process.platform === 'darwin'
      ? ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge']
      : ['/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/microsoft-edge']
  return c.find((p) => existsSync(p))
}

const DRIVER = `(async () => {
  const out = {}
  const tryy = async (k, fn) => { try { out[k] = await fn() } catch (e) { out[k] = { thrown: String(e && e.message || e) } } }
  await tryy('ready', () => __rk.ready())
  await tryy('setup', () => __rk.setup())
  await tryy('frame0', () => __rk.customFrame(0))
  await tryy('frame1', () => __rk.customFrame(1))
  out.results = window.__results || null
  out.diag = __rk.diag()
  out.frames = window.length
  document.documentElement.setAttribute('data-rk-result', JSON.stringify(out))
})()`

/** 把页面 HTML 加一段驱动脚本（CSP 里补它的 hash），用 headless 浏览器跑完，读回结果 */
export async function runInChromium(browser: string, html: string, font?: string): Promise<any> {
  const hash = `'sha256-${createHash('sha256').update(DRIVER, 'utf8').digest('base64')}'`
  let page = html.replace(/script-src ([^;"]+)/, (_m, s) => `script-src ${s} ${hash}`).replace('</body></html>', `<script>${DRIVER}</script>\n</body></html>`)
  // file: 下没有 rk-layer 协议：字体换成 data:（只在测试里放宽 font-src）
  if (font) page = page.replace(/url\('rk-layer:\/\/layer\/__rk\/font\.ttf'\)/, `url('data:font/ttf;base64,${readFileSync(font).toString('base64')}')`).replace(/font-src ([^;"]+)/, (_m, s) => `font-src ${s} data:`)
  else page = page.replace(/@font-face \{[^}]*\}/, '')
  const dir = mkdtempSync(join(tmpdir(), 'rk-chromium-'))
  const file = join(dir, 'page.html')
  writeFileSync(file, page, 'utf8')
  try {
    const dom = await new Promise<string>((resolve, reject) => {
      execFile(browser, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--disable-extensions', `--user-data-dir=${join(dir, 'profile')}`, '--virtual-time-budget=15000', '--dump-dom', pathToFileURL(file).href], { timeout: 90_000, maxBuffer: 32 * 1024 * 1024, windowsHide: true }, (err, stdout) => (err && !stdout ? reject(err) : resolve(stdout)))
    })
    const m = /data-rk-result="([^"]*)"/.exec(dom)
    if (!m) throw new Error(`页面没有写回结果：${dom.slice(0, 400)}`)
    const text = m[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    return JSON.parse(text)
  } finally {
    try { rmSync(dir, { recursive: true, force: true }) } catch {}
  }
}
