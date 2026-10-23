// 渲染预览：每个方向一张静态总览 PNG（4 状态 × 浅/深）+ 一段 10 秒状态轮播 MP4/GIF；另出 index 页截图。
// 依赖本机已有的 playwright + Chromium + ffmpeg（不作为仓库依赖）。
// 用法：node tools/render.mjs   可选环境变量：CHROMIUM=/path/to/chromium  PLAYWRIGHT_DIR=含 node_modules/playwright 的目录
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const dir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const out = path.join(dir, 'preview');
fs.mkdirSync(out, { recursive: true });
const require = createRequire(path.join(process.env.PLAYWRIGHT_DIR || process.cwd(), 'noop.js'));
const { chromium } = require('playwright');
const exe = process.env.CHROMIUM || execFileSync('sh', ['-c', 'command -v chromium || command -v chromium-browser || true']).toString().trim() || undefined;

const DIRS = [
  { id: 'a-scribe', name: 'A · 司书', line: '披篷捧书的学者 · 胸前风车扣' },
  { id: 'b-astrolabe', name: 'B · 星仪', line: '墨色星球与星盘 · 风车之瞳' },
  { id: 'c-owl', name: 'C · 夜鸮', line: '栖于古书的鸮 · 胸前风车纹' },
];
const STATES = [['idle', '待命'], ['thinking', '思考'], ['working', '工作中'], ['done', '完成']];
const SAY = { idle: '在这儿，静候你的问题。', thinking: '让我想一想。', working: '正在翻阅与书写……', done: '好了，请过目。' };
const THEME = { light: ['#FAFAF8', '#111111', '#6B6B6B'], dark: ['#141414', '#F2F2F2', '#9A9A9A'] };
// 静态帧取样时间（秒，自进入该状态起）
const STILL_T = { idle: 1.2, thinking: 1.5, working: 2.4, done: 2.2 };
// 视频时间轴（秒）
const TIMELINE = [['idle', 0], ['thinking', 3], ['working', 5.6], ['done', 8.4]];
const DURATION = 10.4, FPS = 30;

const font = '"PingFang SC","Noto Sans SC",sans-serif';
const page = (body, bg, fg) => `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:${bg};color:${fg};font-family:${font}}</style></head><body>${body}
<script>
// 虚拟时钟：暂停所有 CSS 动画/过渡并按"进入当前状态的时刻"对齐，逐帧确定性渲染
window.__start = new WeakMap(); window.__since = 0;
window.seek = (svg, t) => { svg.getAnimations({ subtree: true }).forEach(a => { if (!__start.has(a)) __start.set(a, __since); a.pause(); a.currentTime = Math.max(0, (t - __start.get(a)) * 1000); }); };
window.setState = (svg, s, t) => { svg.setAttribute('data-state', s); __since = t; };
</script></body></html>`;

const svgOf = (id) => fs.readFileSync(path.join(dir, `${id}.svg`), 'utf8').replace(/<\?xml[^>]*>/, '');

const browser = await chromium.launch({ executablePath: exe, args: ['--no-sandbox'] });
const ctx = await browser.newContext({ deviceScaleFactor: 2 });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hela-'));

for (const d of DIRS) {
  // —— 静态总览 ——
  let rows = '';
  for (const [th, [bg, fg, sub]] of Object.entries(THEME)) {
    rows += `<div style="display:flex;background:${bg};color:${fg};--m-ink:${fg};--m-paper:${bg};padding:28px 32px 36px">` +
      STATES.map(([s, zh]) => `<div style="flex:1;text-align:center"><div class="cell" data-s="${s}" style="width:300px;height:300px;margin:0 auto">${svgOf(d.id).replace('data-state="idle"', `data-state="${s}"`).replace('width="240" height="240"', 'width="300" height="300"')}</div><div style="font-size:15px;margin-top:6px">${SAY[s]}</div><div style="font-size:12px;color:${sub};margin-top:4px">${zh}${th === 'dark' ? ' · 深色' : ''}</div></div>`).join('') + '</div>';
  }
  const head = `<div style="padding:40px 32px 8px;text-align:center"><div style="font-size:24px;font-weight:600;letter-spacing:.04em">${d.name}</div><div style="font-size:14px;color:#6B6B6B;margin-top:6px">${d.line} · Helabogen 形象 v2 草案（待用户拍板）</div></div>`;
  const p = await ctx.newPage({ viewport: { width: 1400, height: 900 } });
  await p.setViewportSize({ width: 1400, height: 900 });
  await p.setContent(page(head + rows, THEME.light[0], THEME.light[1]));
  await p.evaluate((T) => document.querySelectorAll('.cell').forEach(c => { const svg = c.querySelector('svg'); window.seek(svg, T[c.dataset.s]); }), STILL_T);
  await p.screenshot({ path: path.join(out, `${d.id}-overview.png`), fullPage: true });
  await p.close();

  // —— 动画（10.4 秒：待命→思考→工作中→完成）——
  const v = await ctx.newPage();
  await v.setViewportSize({ width: 480, height: 480 });
  const [bg, fg, sub] = THEME.light;
  await v.setContent(page(`<div style="height:480px;display:flex;flex-direction:column;align-items:center;justify-content:center"><div id="m" style="width:340px;height:340px">${svgOf(d.id).replace('width="240" height="240"', 'width="340" height="340"')}</div><div id="say" style="font-size:16px;margin-top:4px;height:24px">${SAY.idle}</div><div style="font-size:12px;color:${sub};margin-top:4px">${d.name}</div></div>`, bg, fg));
  const fdir = path.join(tmp, d.id); fs.mkdirSync(fdir);
  let cur = null;
  for (let i = 0; i < Math.round(DURATION * FPS); i++) {
    const t = i / FPS;
    const s = [...TIMELINE].reverse().find(([, at]) => t >= at);
    if (s[0] !== cur) { cur = s[0]; await v.evaluate(([st, at, say]) => { setState(document.querySelector('#m svg'), st, at); document.getElementById('say').textContent = say; }, [cur, s[1], SAY[cur]]); }
    await v.evaluate((t) => seek(document.querySelector('#m svg'), t), t);
    await v.screenshot({ path: path.join(fdir, `${String(i).padStart(4, '0')}.png`) });
  }
  await v.close();
  const ff = (args) => execFileSync('ffmpeg', ['-v', 'error', '-y', ...args]);
  ff(['-framerate', String(FPS), '-i', path.join(fdir, '%04d.png'), '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-movflags', '+faststart', path.join(out, `${d.id}.mp4`)]);
  ff(['-framerate', String(FPS), '-i', path.join(fdir, '%04d.png'), '-vf', 'fps=20,scale=480:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=32[p];[b][p]paletteuse=dither=none', path.join(out, `${d.id}.gif`)]);
  console.log('✓', d.id);
}

// —— index 页截图 ——
for (const th of ['light', 'dark']) {
  const p = await ctx.newPage();
  await p.setViewportSize({ width: 1280, height: 860 });
  await p.goto('file://' + path.join(dir, 'index.html') + `?theme=${th}&state=idle`);
  await p.waitForTimeout(400);
  await p.screenshot({ path: path.join(out, `index-${th}.png`) });
  await p.close();
}
await browser.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log('输出目录：', out);
process.exit(0);
