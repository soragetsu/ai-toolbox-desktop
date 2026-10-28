/**
 * 自定义层静态预检（docs/TASK-CUSTOM-PRELINT.md）：跨帧状态 / 随机 / 定时器命中，纯函数脚本不误报，预检可关。
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { CUSTOM_EXAMPLES, CustomLayerError, loadCustomLayer } from '../src/index'
import { lintCustomScript } from '../src/custom-prelint'

const LAYER = (extra: object = {}) => JSON.stringify({ kind: 'render-kit.custom', version: 1, durationFrames: 30, ...extra })
function layerDir(main: string, extra: object = {}) {
  const ws = mkdtempSync(join(tmpdir(), 'rk-prelint-'))
  mkdirSync(join(ws, 'm'))
  writeFileSync(join(ws, 'm', 'layer.json'), LAYER(extra))
  writeFileSync(join(ws, 'm', 'main.js'), main)
  return ws
}

test('预检：顶层 let 计数器在 __frame 里累加 → 命中并给出行号与修正建议', () => {
  const src = 'let t = 0\nwindow.__frame = (f, ctx) => {\n  t += 1\n  ctx.stage.style.opacity = String(t / 30)\n}\n'
  const r = lintCustomScript(src)
  assert.equal(r.length, 1)
  assert.equal(r[0].code, 'cross-frame-state')
  assert.equal(r[0].line, 3)
  assert.match(r[0].message, /「t」/)
  assert.match(r[0].hint, /每帧从 f 重新算/)
  // 经辅助函数、IIFE 包裹、先读后写、数组累积同样命中
  assert.equal(lintCustomScript('let n = 0\nfunction tick() { n++ }\nwindow.__frame = (f) => { tick() }').length, 1)
  assert.equal(lintCustomScript('(function () {\n let last = 0\n window.__frame = function (f) { const d = f - last; last = f }\n})()').length, 1)
  assert.equal(lintCustomScript('const trail = []\nwindow.__frame = (f) => { trail.push(f) }').length, 1)
  // 加载时同样在出片前拦下，stage = lint，where 带行号
  const ws = layerDir(src)
  assert.throws(() => loadCustomLayer('m', ws), (e: any) => e instanceof CustomLayerError && e.report.stage === 'lint' && e.report.where === 'main.js:3' && /prelint/.test(e.report.hint))
})

test('预检：Math.random / 时钟命中（注释和字符串里的不算）', () => {
  const r = lintCustomScript('window.__frame = (f) => {\n  const x = Math.random()\n  const t = Date.now() + performance.now()\n}')
  assert.deepEqual(r.map((i) => [i.line, i.code]), [[2, 'random'], [3, 'clock']])
  assert.match(r[0].hint, /__rk\.random/)
  assert.equal(lintCustomScript("// Math.random()\nwindow.__frame = (f) => { const s = 'Date.now()'; const d = new Date(2024, 0, 1) }").length, 0)
})

test('预检：纯函数脚本不误报（只读 f、__setup 里写的引用、帧内临时变量、局部同名、惰性初始化、内置示例）', () => {
  const pure = [
    'window.__frame = (f, ctx) => { const p = Math.min(1, f / ctx.durationFrames); ctx.stage.style.opacity = String(p) }',
    'let box\nwindow.__setup = (ctx) => { box = document.createElement("div"); ctx.stage.appendChild(box) }\nwindow.__frame = (f) => { box.style.left = f + "px"; box.dataset.n = String(f) }',
    'let sum = 0\nwindow.__frame = (f) => { sum = 0; for (let i = 0; i < f; i++) sum += i; document.title = String(sum) }',
    'let t = 0\nwindow.__frame = (f) => { let t = f * 2; t += 1; return t }',
    'let cache\nwindow.__frame = (f) => { if (!cache) cache = [1, 2, 3]; return cache[f % 3] }',
    'const items = []\nwindow.__frame = (f) => { items.length = 0; items.push(f); return items }',
    'const P = [1, 2]\nconst o = { t: 1 }\nwindow.__frame = (f) => { const t = o.t + P[0]; const s = `${f}: ${t}`; return s.replace(/a+/g, "") / 2 }',
  ]
  for (const src of pure) assert.deepEqual(lintCustomScript(src), [], src)
  for (const ex of CUSTOM_EXAMPLES) assert.deepEqual(lintCustomScript(ex.files['main.js']), [], ex.name)
})

test('预检：requestAnimationFrame / setTimeout / setInterval 命中', () => {
  const r = lintCustomScript('window.__frame = (f) => {}\nrequestAnimationFrame(() => {})\nwindow.setTimeout(() => {}, 10)\nsetInterval(go, 5)')
  assert.deepEqual(r.map((i) => [i.line, i.code]), [[2, 'timer'], [3, 'timer'], [4, 'timer']])
  assert.match(r[0].hint, /__frame\(f, ctx\)/)
  assert.equal(lintCustomScript('window.__frame = (f) => { obj.setTimeout(1) }').length, 0)
})

test('预检：可关——参数 / layer.json 的 prelint:false 都直接放行', () => {
  const src = 'let t = 0\nwindow.__frame = (f) => { t += 1 }\n'
  assert.equal(lintCustomScript(src, { enabled: false }).length, 0)
  const ws = layerDir(src)
  assert.throws(() => loadCustomLayer('m', ws), (e: any) => e.report.stage === 'lint')
  assert.equal(loadCustomLayer('m', ws, { prelint: false }).manifest.durationFrames, 30)
  const ws2 = layerDir(src, { prelint: false })
  assert.equal(loadCustomLayer('m', ws2).manifest.prelint, false)
  assert.throws(() => loadCustomLayer('m', layerDir(src, { prelint: 'no' })), (e: any) => e.report.stage === 'load' && /prelint/.test(e.report.message))
})

test('预检：两个运行时不确定性夹具（motion/counter、g-state）的计数器脚本，预检默认开启时在出片前就拦下', () => {
  // 与 custom-determinism.test.ts / custom-electron-job.ts 里的夹具同一脚本（那两处显式 prelint:false，去测运行时逐帧比对）
  const draw = 'window.__setup = (c) => { c.stage.innerHTML = "<div style=\\"width:100px;height:100px;background:red\\"></div>" }\n'
  const cases: [string, string][] = [
    [`let n = 0\nwindow.__frame = (f) => { n++; document.getElementById('t').textContent = 'n=' + n }\n`, 'main.js:2'],
    [`${draw}let n = 0\nwindow.__frame = (f) => { n++; __rk.stage.firstChild.style.width = (n * 7) + 'px' }\n`, 'main.js:3'],
  ]
  for (const [src, where] of cases) {
    const ws = layerDir(src)
    assert.throws(() => loadCustomLayer('m', ws), (e: any) => {
      assert.ok(e instanceof CustomLayerError, String(e))
      assert.equal(e.report.stage, 'lint')
      assert.equal(e.report.where, where)
      assert.match(e.report.message, new RegExp(`${where.replace('.', '\\.')} .*「n」`))
      assert.match(e.message, /静态检查失败/)
      return true
    })
    // 同一脚本显式 prelint:false 才放行（交给运行时逐帧比对）
    assert.equal(loadCustomLayer('m', layerDir(src, { prelint: false })).manifest.prelint, false)
  }
})
