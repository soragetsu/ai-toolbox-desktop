// 把 a-scribe.svg / b-astrolabe.svg / c-owl.svg 内联进 index.html（文件协议下无法 fetch，故内联）。
// 用法（在 docs/ui-calm/mascot-v2 下）：node tools/build.mjs
import fs from 'node:fs';
import path from 'node:path';
const dir = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8').trim();
let html = read('index.src.html').replace(/^<!-- 预览页模板[^\n]*\n/m, '');
html = html.replace('<!doctype html>', '<!doctype html>\n<!-- 由 tools/build.mjs 从 index.src.html 生成，请勿手改 -->');
for (const [k, f] of [['A', 'a-scribe.svg'], ['B', 'b-astrolabe.svg'], ['C', 'c-owl.svg']]) html = html.replace(`{{${k}}}`, read(f));
fs.writeFileSync(path.join(dir, 'index.html'), html + '\n');
console.log('index.html 已生成');
