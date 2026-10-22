// 节拍 / 段落分析：读 11025Hz 单声道 f32，输出 BPM、拍点相位、每 2 秒能量
const fs = require('fs');
const SR = 11025;
const buf = fs.readFileSync(process.argv[2]);
const x = new Float32Array(buf.buffer, buf.byteOffset, buf.length / 4);
const HOP = 256, WIN = 1024;
const fps = SR / HOP;
const nF = Math.floor((x.length - WIN) / HOP);

// 简易谱通量：分低频（<200Hz 近似，滑动均值低通）与全频能量差分
const rms = new Float32Array(nF), low = new Float32Array(nF);
let lp = 0;
const lpx = new Float32Array(x.length);
const a = Math.exp(-2 * Math.PI * 150 / SR);
for (let i = 0; i < x.length; i++) { lp = a * lp + (1 - a) * x[i]; lpx[i] = lp; }
for (let f = 0; f < nF; f++) {
  let s = 0, l = 0;
  for (let i = f * HOP; i < f * HOP + WIN; i++) { s += x[i] * x[i]; l += lpx[i] * lpx[i]; }
  rms[f] = Math.sqrt(s / WIN); low[f] = Math.sqrt(l / WIN);
}
const onset = new Float32Array(nF);
for (let f = 1; f < nF; f++) {
  onset[f] = Math.max(0, Math.log1p(100 * rms[f]) - Math.log1p(100 * rms[f - 1]))
    + Math.max(0, Math.log1p(100 * low[f]) - Math.log1p(100 * low[f - 1]));
}
// 自相关求 BPM（70–180）
let best = 0, bestLag = 0;
const scores = [];
for (let bpm = 70; bpm <= 180; bpm += 0.25) {
  const lag = 60 / bpm * fps;
  let s = 0;
  for (let f = 0; f + lag * 4 < nF; f++) {
    const l0 = Math.floor(f + lag), fr = f + lag - l0;
    s += onset[f] * (onset[l0] * (1 - fr) + onset[l0 + 1] * fr);
  }
  scores.push([bpm, s]);
  if (s > best) { best = s; bestLag = bpm; }
}
scores.sort((p, q) => q[1] - p[1]);
console.log('top BPM', scores.slice(0, 8).map(s => s[0] + ':' + s[1].toFixed(1)).join('  '));
const bpm = bestLag, period = 60 / bpm * fps;
// 相位：拍点网格与 onset 对齐最好的偏移
let bp = 0, bs = -1;
for (let ph = 0; ph < period; ph += 0.25) {
  let s = 0;
  for (let t = ph; t < nF - 1; t += period) s += onset[Math.round(t)];
  if (s > bs) { bs = s; bp = ph; }
}
console.log('BPM', bpm, 'beat phase s', (bp / fps).toFixed(3), 'beat len s', (60 / bpm).toFixed(4));
// 每 2 秒的 RMS 与低频能量
const step = Math.round(2 * fps);
let line = '';
for (let f = 0; f < nF; f += step) {
  let s = 0, l = 0, n = 0;
  for (let k = f; k < Math.min(nF, f + step); k++) { s += rms[k]; l += low[k]; n++; }
  const t = (f / fps).toFixed(0).padStart(3);
  line += `${t}s ${'#'.repeat(Math.round(s / n * 300)).padEnd(40)} low ${'*'.repeat(Math.round(l / n * 300))}\n`;
}
console.log(line);
// 强重音：onset 局部峰，取前 40
const peaks = [];
for (let f = 2; f < nF - 2; f++) if (onset[f] > onset[f - 1] && onset[f] >= onset[f + 1]) peaks.push([f / fps, onset[f]]);
peaks.sort((p, q) => q[1] - p[1]);
console.log('strong hits', peaks.slice(0, 40).map(p => p[0].toFixed(2)).sort((a, b) => a - b).join(' '));
