// 本地静态服务：ES 模块和贴图不能走 file://，所以渲染和预览都经这个服务。
// 根目录是 v3 的上一级（promo/）（这样 ../fonts、../audio 都能访问到），页面地址是 /<v3 目录名>/index.html。
// 另提供 /__manifest：实时列出 assets/ 下的文件（页面据此判断素材在不在、帧序列有多少帧）。
// 单独运行：node server.js [端口]  → 打印预览地址
const http = require('http')
const fs = require('fs')
const path = require('path')

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.ttf': 'font/ttf', '.otf': 'font/otf', '.woff2': 'font/woff2', '.m4a': 'audio/mp4', '.mp3': 'audio/mpeg', '.mp4': 'video/mp4', '.txt': 'text/plain; charset=utf-8', '.md': 'text/plain; charset=utf-8' }

function walk(dir, base = dir, out = []) {
  let ents = []
  try { ents = fs.readdirSync(dir, { withFileTypes: true }) } catch { return out }
  for (const e of ents) {
    if (e.name.startsWith('_') || e.name.startsWith('.')) continue      // _candidates 等草稿目录不算
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, base, out)
    else out.push(path.relative(base, p).split(path.sep).join('/'))
  }
  return out
}

function startServer({ root = path.resolve(__dirname, '..'), port = 0, assets = path.join(__dirname, "..", "v2", "assets") } = {}) {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x')
    if (u.pathname === '/__manifest') {
      res.writeHead(200, { 'content-type': TYPES['.json'], 'cache-control': 'no-store' })
      return res.end(JSON.stringify(walk(assets)))
    }
    const p = path.normalize(path.join(root, decodeURIComponent(u.pathname)))
    if (p !== root && !p.startsWith(root + path.sep)) { res.writeHead(403); return res.end() }
    fs.stat(p, (err, st) => {
      if (err || !st.isFile()) { res.writeHead(404); return res.end() }
      res.writeHead(200, { 'content-type': TYPES[path.extname(p).toLowerCase()] || 'application/octet-stream', 'content-length': st.size, 'cache-control': 'no-cache' })
      fs.createReadStream(p).pipe(res)
    })
  })
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => {
    const base = `http://127.0.0.1:${server.address().port}`
    const page = `${base}/${path.relative(root, __dirname).split(path.sep).join('/')}/index.html`
    resolve({ server, base, page })
  }))
}

module.exports = { startServer }

if (require.main === module) {
  startServer({ port: Number(process.argv[2]) || 5190 }).then(({ page }) => {
    console.log('预览地址：' + page + '?preview')
    console.log('单帧检查：' + page + '?t=25.3')
    console.log('按 Ctrl+C 退出')
  })
}
