// Helabogen 界面动效：全部是 t（秒）的纯函数，不读时钟、不用 CSS transition/animation，逐帧 seek 结果完全确定。
// 注意：在 .hb-3d 窗口里，卡片的 z 要保持在窗口平面之上（≥ 约 20px，且大于倾斜时半边下沉的量），否则会和窗口底面相交被切掉。
// 约定「姿态」pose = { x, y, z, rx, ry, rz, s, o, blur }（px / 度 / 倍数 / 0–1 / px），用 addPose 叠加，applyPose 写到元素上。
// API 说明见 ui/README.md「动效 API」。

// ---------- 基础 ----------
export const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x))
export const mix = (a, b, k) => a + (b - a) * k
export const E = {
  linear: (k) => k,
  inOutSine: (k) => 0.5 - 0.5 * Math.cos(Math.PI * k),
  inOutCubic: (k) => (k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2),
  outCubic: (k) => 1 - (1 - k) ** 3,
  outQuart: (k) => 1 - (1 - k) ** 4,
  outExpo: (k) => (k >= 1 ? 1 : 1 - 2 ** (-10 * k)),
  // 轻微过冲（参考片卡片浮入时略冲过再回落，幅度很小）
  outSoft: (k) => { const c = 1.25; return 1 + (c + 1) * (k - 1) ** 3 + c * (k - 1) ** 2 },
}
/** 区间进度：t 在 [t0, t0+dur] 内 0→1，再过缓动 */
export const seg = (t, t0, dur, ease = E.outCubic) => ease(clamp((t - t0) / dur))

export const POSE0 = { x: 0, y: 0, z: 0, rx: 0, ry: 0, rz: 0, s: 1, o: 1, blur: 0 }
/** 叠加姿态：位移/角度/模糊相加，缩放/不透明度相乘 */
export function addPose(...ps) {
  const r = { ...POSE0 }
  for (const p of ps) if (p) for (const k in p) {
    if (k === 's' || k === 'o') r[k] *= p[k]
    else r[k] += p[k]
  }
  return r
}
export const mixPose = (a, b, k) => { const r = {}; for (const key in POSE0) r[key] = mix(a[key] ?? POSE0[key], b[key] ?? POSE0[key], k); return r }
export const poseCSS = (p) => `translate3d(${p.x}px, ${p.y}px, ${p.z}px) rotateZ(${p.rz}deg) rotateX(${p.rx}deg) rotateY(${p.ry}deg) scale(${p.s})`
/** 把姿态写到元素（baseTransform 为元素原本的 transform，会放在姿态左侧） */
export function applyPose(el, p, baseTransform = '') {
  el.style.transform = `${baseTransform} ${poseCSS(p)}`.trim()
  el.style.opacity = clamp(p.o).toFixed(4)
  el.style.filter = p.blur > 0.05 ? `blur(${p.blur.toFixed(2)}px)` : ''
}

// ---------- 镜头 ----------
/** 把窗口里的点 at=[x,y] 放到屏幕 to=[x,y]，深度 z（>0 靠近镜头），绕该点转 rx/ry/rz，再整体缩放 scale。
 *  返回给「装窗口的 rig 元素」用的 transform（rig 需 transform-origin: 0 0，父级设 perspective） */
export function cam({ at, to, z = 0, rx = 0, ry = 0, rz = 0, scale = 1 }, persp = 1500, screen = [1920, 1080]) {
  const o = [screen[0] / 2, screen[1] / 2], f = (persp - z) / persp
  const s = [o[0] + (to[0] - o[0]) * f, o[1] + (to[1] - o[1]) * f]
  return `translate3d(${s[0]}px, ${s[1]}px, ${z}px) rotateZ(${rz}deg) rotateX(${rx}deg) rotateY(${ry}deg) scale(${scale}) translate(${-at[0]}px, ${-at[1]}px)`
}
/** 镜头关键帧插值：keys = [{ t, at, to, z, rx, ry, rz, scale }, ...]（按 t 升序），段内 ease 缓动 */
export function camAt(t, keys, ease = E.inOutSine) {
  if (t <= keys[0].t) return keys[0]
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i], b = keys[i + 1]
    if (t <= b.t) {
      const k = ease((t - a.t) / (b.t - a.t)), r = {}
      for (const key of ['z', 'rx', 'ry', 'rz', 'scale']) r[key] = mix(a[key] ?? (key === 'scale' ? 1 : 0), b[key] ?? (key === 'scale' ? 1 : 0), k)
      r.at = [mix(a.at[0], b.at[0], k), mix(a.at[1], b.at[1], k)]
      r.to = [mix(a.to[0], b.to[0], k), mix(a.to[1], b.to[1], k)]
      return r
    }
  }
  return keys[keys.length - 1]
}

// ---------- 卡片动效 ----------
/** 错落浮入：第 i 张在 t0 + i*stagger 开始，从 from 姿态（偏下、偏后、前倾、透明、虚）飞到原位 */
export function floatIn(t, { t0 = 0, i = 0, stagger = 0.09, dur = 0.9, ease = E.outSoft,
  from = { y: 90, z: 50, rx: 16, ry: -5, o: 0, blur: 12, s: 0.96 } } = {}) {
  const k = seg(t, t0 + i * stagger, dur, ease)
  const ko = seg(t, t0 + i * stagger, dur * 0.55, E.outCubic)   // 透明度和模糊比位移先到位
  const p = mixPose({ ...POSE0, ...from }, POSE0, k)
  p.o = mix(from.o ?? 1, 1, ko); p.blur = mix(from.blur ?? 0, 0, ko)
  return p
}
/** 悬浮微动（视差层）：按深度 depth 做缓慢、确定的漂移和轻微倾斜；depth 越大动得越多 */
export function drift(t, { i = 0, depth = 1, amp = 8, tilt = 1.1, speed = 0.32 } = {}) {
  const ph = i * 1.7
  return { x: amp * depth * Math.sin(t * speed * 2 * Math.PI * 0.5 + ph), y: amp * 0.6 * depth * Math.sin(t * speed * 2 * Math.PI * 0.37 + ph * 1.3),
    rx: tilt * depth * Math.sin(t * speed * 2 * Math.PI * 0.41 + ph), ry: tilt * depth * Math.cos(t * speed * 2 * Math.PI * 0.33 + ph) }
}
/** 镜头横移造成的视差：pan 为镜头横移量（px），卡片离窗口平面 lift（px）越高，反向位移越多 */
export const parallax = (pan, lift, k = 0.0012) => ({ x: -pan * lift * k, y: 0 })

/** 描边光扫：返回 --sw 值（-1 表示不显示；0→1 光带从左上扫到右下）。第 i 张错开 stagger 秒 */
export function sweep(t, { t0 = 0, i = 0, stagger = 0.07, dur = 0.8 } = {}) {
  const u = (t - t0 - i * stagger) / dur
  return u < 0 || u > 1 ? -1 : E.inOutSine(u)
}
export const setSweep = (el, v) => el.style.setProperty('--sw', v.toFixed(4))

/** 近处卡片放大成焦点：focus 号卡片抬起、放大、移向 toward（相对自身的位移），其余卡片后退、变淡、变虚 */
export function focusPull(t, { t0 = 0, dur = 0.9, i = 0, focus = 0, lift = 160, scale = 1.14, toward = [0, 0],
  recede = -40, dim = 0.55, blur = 7, spread = 40, ease = E.inOutCubic } = {}) {
  const k = seg(t, t0, dur, ease)
  if (i === focus) return { x: toward[0] * k, y: toward[1] * k, z: lift * k, s: mix(1, scale, k), o: 1, blur: 0 }
  const side = Math.sign(i - focus)
  return { x: side * spread * k, z: recede * k, o: mix(1, dim, k), blur: blur * k, s: 1 }
}

/** 卡片展开为结果：在两个矩形之间插值（{x,y,w,h,r} 同一坐标系），返回 { x,y,w,h,r,k } 直接写 left/top/width/height/borderRadius */
export function expand(t, { t0 = 0, dur = 0.9, from, to, ease = E.inOutCubic } = {}) {
  const k = seg(t, t0, dur, ease)
  return { x: mix(from.x, to.x, k), y: mix(from.y, to.y, k), w: mix(from.w, to.w, k), h: mix(from.h, to.h, k), r: mix(from.r ?? 20, to.r ?? 22, k), k }
}
export function applyRect(el, r) {
  Object.assign(el.style, { left: r.x + 'px', top: r.y + 'px', width: r.w + 'px', height: r.h + 'px', borderRadius: r.r + 'px' })
}
/** 翻转：返回 { ry, back }，ry 0→180，back=true 时应显示背面（结果面） */
export function flip(t, { t0 = 0, dur = 0.8, ease = E.inOutCubic, axis = 'y' } = {}) {
  const k = seg(t, t0, dur, ease), a = 180 * k
  return { [axis === 'y' ? 'ry' : 'rx']: a, back: a > 90, k }
}

// ---------- 文字 / 生成 ----------
/** 逐字打出：返回已打出的字符串（cps 每秒字数；标点后略停 pause 秒） */
export function typeOn(t, { t0 = 0, text, cps = 24, pause = 0.12 } = {}) {
  const chars = [...text]; let tt = t0, n = 0
  for (const c of chars) { tt += 1 / cps + ('，。、；：,.!?！？'.includes(c) ? pause : 0); if (tt > t) break; n++ }
  return chars.slice(0, n).join('')
}
/** 光标闪烁（确定性）：打字时常亮，停下后按 period 闪 */
export const caretOn = (t, { typingUntil = 0, period = 1.0 } = {}) => t < typingUntil || (t - typingUntil) % period < period * 0.55
/** 海报「长出来」的进度（配合 GenCard({ grow }) 的 el.setGrow） */
export const grow = (t, { t0 = 0, dur = 1.4, ease = E.inOutSine } = {}) => seg(t, t0, dur, ease)
/** 流动渐变相位（配合 .flow 的 --phase） */
export const flowPhase = (t, { speed = 0.12, base = 0.2 } = {}) => (base + t * speed) % 1

// ---------- 景深 ----------
/** 按元素在屏幕上的放大率估景深：m = 屏幕宽 / 布局宽；与焦点放大率 focusMag 的对数差越大越虚 */
export function depthBlur(el, { focusMag = 1, k = 9, max = 14, near = 0.6 } = {}) {
  const r = el.getBoundingClientRect(), m = r.width / (el.offsetWidth || 1)
  const d = Math.log(m / focusMag)
  return clamp((d > 0 ? d * near : -d) * k, 0, max)
}

// ---------- 组合：一组卡片的常用时间线 ----------
/** 卡片组：错落浮入 + 悬浮微动 + 光扫 + 可选焦点拉近。cards 为元素数组，返回每张的最终姿态（已写入元素）
 *  opt: { inAt, stagger, sweepAt, focusAt, focus, focusOpt, lifts[], driftAmp } */
export function animateCards(t, cards, opt = {}) {
  const { inAt = 0, stagger = 0.09, sweepAt = null, focusAt = null, focus = 0, focusOpt = {}, lifts = [], driftAmp = 6, from } = opt
  return cards.map((el, i) => {
    const p = addPose(
      floatIn(t, { t0: inAt, i, stagger, from }),
      drift(t, { i, depth: 1 + (lifts[i] || 0) / 120, amp: driftAmp }),
      { z: lifts[i] || 0 },
      focusAt != null ? focusPull(t, { t0: focusAt, i, focus, ...focusOpt }) : null)
    applyPose(el, p)
    if (sweepAt != null) setSweep(el, sweep(t, { t0: sweepAt, i }))
    return p
  })
}

/** 背景光团缓慢漂移（Backdrop 返回的元素） */
export function backdropDrift(bd, t, { amp = 60, speed = 0.05 } = {}) {
  ;[...bd.children].forEach((b, i) => {
    const a = t * speed * 2 * Math.PI + i * 2.1
    b.style.transform = `translate(${amp * Math.sin(a)}px, ${amp * 0.6 * Math.cos(a * 0.8 + i)}px)`
  })
}
/** 一组元素的景深：先量出焦点元素的放大率，再给每个元素加上相对模糊（叠在已有姿态模糊上）。poses 与 els 一一对应。
 *  focus 可以是小数（配合 focusTrack）：焦点放大率在相邻两张之间按对数插值，焦点换卡时模糊连续不跳 */
export function depthOfField(els, poses, { focus = 0, k = 9, max = 12, near = 0.6 } = {}) {
  const mag = (el) => el.getBoundingClientRect().width / (el.offsetWidth || 1)
  const f0 = clamp(Math.floor(focus), 0, els.length - 1), f1 = clamp(f0 + 1, 0, els.length - 1), fr = clamp(focus - f0)
  const fm = Math.exp(mix(Math.log(mag(els[f0])), Math.log(mag(els[f1])), fr))
  els.forEach((el, i) => {
    const b = (poses[i]?.blur || 0) + depthBlur(el, { focusMag: fm, k, max, near })
    el.style.filter = b > 0.05 ? `blur(${b.toFixed(2)}px)` : ''
  })
}

// ---------- 焦点在一排卡片间移动（参考 52–64s 暗场：镜头沿卡片排横移，焦点一张张递过去） ----------
/** 焦点位置（可为小数）：keys = [{ t, f }, ...]，段间 ease 缓动；f=1.5 表示焦点在 1、2 号卡正中间 */
export function focusTrack(t, keys, ease = E.inOutCubic) {
  if (t <= keys[0].t) return keys[0].f
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i], b = keys[i + 1]
    if (t <= b.t) return mix(a.f, b.f, ease((t - a.t) / (b.t - a.t)))
  }
  return keys[keys.length - 1].f
}
/** 第 i 张卡相对焦点 f 的姿态与亮度：焦点卡抬起、放大、正对；旁边的卡让开、退暗、变虚，并朝焦点微微转过去。
 *  返回 { pose, k }，k 为「当焦点的程度」0–1（可直接喂给 setGlow / typeInto 的开关） */
export function trackPose(i, f, { lift = 120, scale = 1.06, dim = 0.5, blur = 5, spread = 26, turn = 7, reach = 1 } = {}) {
  const d = (i - f) / reach, ad = Math.abs(d), k = E.inOutSine(clamp(1 - ad))
  return { k, pose: { x: Math.sign(d) * spread * clamp(ad), z: lift * k, s: mix(1, scale, k), o: mix(1, dim, clamp(ad)),
    blur: blur * clamp(ad, 0, 1.6), ry: -turn * clamp(d, -1, 1) } }
}

// ---------- 底边光（参考 60–64s：焦点卡底边一道彩色亮线 + 向下的辉光） ----------
/** 写 --gl（0–1）；元素需先用 components.js 的 glowable(el) 加光层 */
export const setGlow = (el, v) => el.style.setProperty('--gl', clamp(v).toFixed(4))
/** 底边光的时间包络：t0 起 dur 秒亮起，hold 秒后 out 秒熄灭（hold=Infinity 常亮） */
export const glowEnv = (t, { t0 = 0, dur = 0.5, hold = Infinity, out = 0.6 } = {}) =>
  seg(t, t0, dur, E.inOutSine) * (1 - seg(t, t0 + dur + hold, out, E.inOutSine))

// ---------- 翻转的两面 ----------
/** 配合 flip() 与 components.js 的 FlipCard：按 back 切换正反面（不依赖 backface-visibility，祖先被压平也不会穿帮） */
export function applyFlip(el, fl) {
  el.querySelector(':scope > .face.front').style.visibility = fl.back ? 'hidden' : ''
  el.querySelector(':scope > .face.back').style.visibility = fl.back ? '' : 'hidden'
}

// ---------- 卡内文字逐字出现 ----------
/** 把 text 按 typeOn 逐字写进 el：已打出的字正常显示，剩下的字透明占位（排版不跳）。返回已打出的字数 */
export function typeInto(el, t, { t0 = 0, text, cps = 30, pause = 0.06 } = {}) {
  const s = typeOn(t, { t0, text, cps, pause }), rest = [...text].slice([...s].length).join('')
  if (el.__typed !== s) {
    el.__typed = s; el.textContent = s
    if (rest) { const r = document.createElement('span'); r.style.opacity = '0'; r.textContent = rest; el.append(r) }
  }
  return [...s].length
}
/** 子元素逐个浮现（卡片里的行、图片等）：els 依次晚 stagger 秒，从下方 dy、模糊 blur 浮到原位 */
export function stepIn(t, els, { t0 = 0, stagger = 0.08, dur = 0.5, dy = 14, blur = 6 } = {}) {
  els.forEach((el, i) => applyPose(el, floatIn(t, { t0, i, stagger, dur, ease: E.outCubic, from: { y: dy, o: 0, blur } })))
}
