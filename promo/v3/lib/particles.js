// GPU 粒子：每颗粒子的位置是时间 t 的解析函数（不积分、无状态 → __seek 任意时刻结果完全一样）
//
// 一颗粒子的一生：
//   t < tb        停在起点（关键词 Helabogen 的字形像素）上，不可见（此时画的是文字本身）
//   tb 之后       碎开：一小部分粒子被风往左上吹成一缕；漩涡开始后全部粒子在一条倾斜圆环上的窄带里
//                 （7 股细带、差速旋转 + 湍流）从左下前景扫进来，极少数贴近镜头的化成大光斑
//   ta 之后       （有目标的）从左侧滑进目标点（Helabogen 字形像素），到位后淡出交给清晰字标
//                 （无目标的）在漩涡里散开淡出
//
// 渲染：每颗粒子是一个实例化四边形，按「快门开 → 快门关」两点拉成胶囊（解析运动模糊），
// 每帧再叠 N 个子帧（每个子帧各自一小段快门），曲线轨迹也能拖出弧形拖影。
// 累积：预乘 alpha 的 over 混合画进一张半浮点 RT（粒子顺序是随机的，不排序也看不出），
// 每个子帧的不透明度取 1−(1−a)^(1/N)，静止粒子 N 个子帧叠完正好是 a；最后整张 RT over 到背景上。
// （试过加权平均 OIT：颜色会被平均成一片泥色，放弃。）
import * as THREE from 'three'
import { ADD, PREMUL, FS_VERT, fsGeo, D, draw } from './stage.js'
import { GLSL_PALETTE } from './palette.js'

const COMPUTE = /* glsl */ `
// 位置预计算：每个时间采样一块，块内一个像素 = 一颗粒子 → (x, y, z, alpha)
uniform sampler2D texS, texT, texR;
uniform float uTimes[9];
uniform float uOmega, uTilt, uAssDur;
uniform vec3 uC;
uniform vec2 uCollapse, uBand, uBandSize, uVortex, uDiskR;
uniform vec3 uKick;                            // 甩动 / 盘厚 / 湍流 倍率（默认 1，T7 片尾小漩涡调小）
uniform int uTexW, uTexH;
vec3 turb(vec3 p) {
  return vec3(sin(p.y * 1.7 + p.z) + sin(p.z * 2.3 + p.x * 1.3),
              sin(p.z * 1.9 + p.x) + sin(p.x * 2.1 + p.y * 1.1),
              sin(p.x * 1.5 + p.y) + sin(p.y * 2.7 + p.z * 0.7)) * 0.5;
}

vec3 posAt(float t, vec4 S, vec4 T, vec4 R, out float alpha) {
  float tb = S.z, ta = T.z;
  float u = max(t - tb, 0.0);
  alpha = smoothstep(tb, tb + 0.03, t);
  bool bokeh = R.w > 0.985;                    // 极少数贴近镜头的大虚化光斑
  // —— 碎开：从关键词上剥落，被风往左上吹成一缕 ——
  vec3 W = vec3(S.xy, 0.0);
  W.xy += vec2(-1.0, 0.62) * (380.0 * u + 1500.0 * u * u) * (0.55 + R.y) * uKick.x;
  W += (vec3(R.z, R.w, R.x) - 0.5) * vec3(90.0, 70.0, 160.0) * u * (0.6 + R.y) * uKick.x;
  // —— 漩涡（第一版的饱满圆盘）：从关键词处螺旋展开成一个倾斜的大圆盘，差速旋转 + 湍流 ——
  float kV = smoothstep(uVortex.x + R.x * 0.08, uVortex.y + R.x * 0.08, t);
  bool wisp = R.z < 0.22;                       // 剥落那一缕：先被风吹走，再卷进漩涡；其余粒子在漩涡展开时才显现
  if (kV > 0.0) {
    float tv = max(t - uVortex.x, 0.0);
    float kr = smoothstep(0.0, 0.5, tv - R.x * 0.08);
    vec2 rel = W.xy - uC.xy;
    float r0 = length(rel), th0 = atan(rel.y, rel.x);
    float Rb = mix(uDiskR.x, uDiskR.y, pow(R.x, 0.8));
    float r = mix(r0, Rb, kr);
    float om = uOmega * pow(520.0 / Rb, 0.6) * (0.85 + 0.3 * R.y);
    float ang = th0 + (R.y - 0.5) * 3.4 * kr + om * (tv - 0.18 * (1.0 - exp(-tv / 0.18)));   // 逆时针
    float h = ((R.w - 0.5) * 140.0 + sin(ang * 2.0 + R.y * 6.283) * 60.0) * kr * uKick.y;
    vec3 lp = vec3(r * cos(ang), r * sin(ang), h);
    float tl = uTilt * kr, cs = cos(tl), sn = sin(tl);
    vec3 V = vec3(lp.x, lp.y * cs - lp.z * sn, -lp.y * sn + lp.z * cs);    // 圆盘下半部分朝镜头
    V += vec3(uC.xy, uC.z * kr);
    // 甩动：刚卷进来时整体往左上甩一下、每颗各自炸开一点
    float kick = tv * exp(-tv / 0.2);
    V.xy += vec2(-1.0, 0.45) * 1400.0 * kick * (0.4 + R.z) * uKick.x;
    V += (vec3(R.z, R.w, R.x) - 0.5) * 1100.0 * kick * (0.5 + R.y) * uKick.x;
    V += turb(V * 0.0023 + vec3(0.0, 0.0, t * 0.7 + R.y)) * 55.0 * kr * uKick.z;
    if (bokeh) V += vec3((R.y - 0.5) * 900.0, (R.z - 0.5) * 500.0, 520.0 + R.x * 250.0) * kr;
    W = mix(W, V, kV);
    if (!wisp) alpha *= smoothstep(0.0, 0.4, kV) * smoothstep(0.04, 0.35, kr);   // 展开以后才显现，避免在关键词处堆成一团
  } else if (!wisp) alpha = 0.0;
  // —— 漩涡收成一条横带（字标右侧往右漂），为拼字做准备 ——
  float cB = smoothstep(uCollapse.x, uCollapse.y, t) * (S.w > 0.5 ? 1.0 : 0.55);
  if (cB > 0.0) {
    float bt = t * (1.6 + R.y) + R.x * 6.283;
    vec3 B = vec3(uBand.x + (R.x - 0.5) * uBandSize.x + 70.0 * cos(bt) + (t - uCollapse.x) * 260.0 * (0.4 + R.z),
                  uBand.y + (R.y - 0.5) * uBandSize.y * (0.5 + 0.5 * R.w) + 45.0 * sin(bt),
                  (R.w - 0.5) * 760.0);
    W = mix(W, B, cB);
  }
  // —— 归位 / 散掉 ——
  if (S.w > 0.5) {
    float v = clamp((t - ta) / uAssDur, 0.0, 1.0);
    float e = 1.0 - pow(1.0 - v, 3.0);
    vec3 off = vec3(140.0 * (R.y - 0.5), 120.0 * (R.z - 0.5), 200.0 * (R.w - 0.5)) * (1.0 - e);
    W = mix(W, vec3(T.xy, 0.0) + off, smoothstep(0.0, 1.0, min(1.0, v * 1.3)));
    alpha *= 1.0 - smoothstep(ta + uAssDur * 0.92, ta + uAssDur + 0.14, t);
  } else {
    float v = clamp((t - ta) / 0.32, 0.0, 1.0);
    W += (W - uC) * 0.3 * v * v;
    alpha *= 1.0 - smoothstep(0.0, 1.0, v);
  }
  return W;
}

void main() {
  ivec2 fc = ivec2(gl_FragCoord.xy);
  int blk = fc.y / uTexH;
  ivec2 pc = ivec2(fc.x, fc.y - blk * uTexH);
  vec4 S = texelFetch(texS, pc, 0), T = texelFetch(texT, pc, 0), R = texelFetch(texR, pc, 0);
  float a;
  vec3 w = posAt(uTimes[blk], S, T, R, a);
  gl_FragColor = vec4(w, a);
}
`
const VERT = /* glsl */ `
${GLSL_PALETTE}
attribute vec2 aUV;    // 粒子在数据贴图里的像素坐标
attribute vec3 aS;     // 起点 x,y（屏幕像素，原点中心）, tb 碎开时刻
attribute vec3 aT;     // 目标 x,y, ta 开始归位时刻
attribute vec4 aR;     // 随机数
attribute float aK;    // 1 = 有目标，0 = 散掉
uniform sampler2D texP;
uniform int uBlk, uTexH;
uniform float uT, uWeight, uLight, uFocus, uCoc, uCocMax, uMinR, uSize, uAssDur, uGradScale, uGradPhase, uOpacity, uD, uKeyScale, uKeyPhase;
uniform vec2 uHalf;
varying vec3 vCol; varying float vA; varying vec2 vLocal; varying float vHalfL; varying float vR; varying float vBokeh;

void main() {
  ivec2 pc = ivec2(aUV);
  vec4 p0 = texelFetch(texP, ivec2(pc.x, pc.y + uBlk * uTexH), 0);
  vec4 p1 = texelFetch(texP, ivec2(pc.x, pc.y + (uBlk + 1) * uTexH), 0);
  vec3 w0 = p0.xyz, w1 = p1.xyz;
  float alpha = 0.5 * (p0.w + p1.w);
  float drift = smoothstep(14.02, 14.3, uT);          // 刚剥落时是一缕细碎的点，漩涡扫进来后才完整显现
  alpha *= mix(aR.z < 0.22 ? 0.55 : 0.0, 1.0, drift);   // 只有一小部分粒子组成剥落的那一缕
  mat4 vp = projectionMatrix * viewMatrix;
  vec4 c0 = vp * vec4(w0, 1.0), c1 = vp * vec4(w1, 1.0);
  if (c0.w < 60.0 || c1.w < 60.0 || alpha < 0.002) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec2 s0 = c0.xy / c0.w * uHalf, s1 = c1.xy / c1.w * uHalf;
  float dist = 0.5 * (c0.w + c1.w);
  float base = uSize * mix(0.55, 1.0, drift) * (0.75 + 0.9 * aR.z + 2.8 * pow(aR.z, 10.0)) * (uD / dist);
  bool bokeh = aR.w > 0.985;
  float coc = min(uCoc * abs(dist - uFocus) / dist, bokeh ? 70.0 : uCocMax);
  float rad = max(base, uMinR) + coc;
  alpha *= smoothstep(300.0, 700.0, dist);          // 贴到镜头上的直接淡掉
  vec2 d = s1 - s0; float L = length(d);
  vec2 ax = L > 1e-3 ? d / L : vec2(1.0, 0.0), ny = vec2(-ax.y, ax.x);
  float hx = 0.5 * L + rad + 1.0, hy = rad + 1.0;
  vec2 p = 0.5 * (s0 + s1) + ax * position.x * 2.0 * hx + ny * position.y * 2.0 * hy;
  vLocal = vec2(position.x * 2.0 * hx, position.y * 2.0 * hy);
  vHalfL = 0.5 * L; vR = rad; vBokeh = smoothstep(2.5, 14.0, coc);
  float energy = min(1.0, pow((max(base, uMinR) + 0.6) / rad, 2.0));
  float streak = (2.0 * rad) / (2.0 * rad + L);
  vA = alpha * energy * streak * uOpacity * (0.6 + 0.4 * aR.y);
  vA = max(vA, alpha * uOpacity * 0.05 * smoothstep(3.0, 10.0, coc));
  if (bokeh) vA = alpha * uOpacity * 0.16 * smoothstep(10.0, 40.0, coc);
  // 颜色：碎开瞬间是字的米白 → 漩涡里随机取品牌色 → 归位时变成字标渐变
  float tb = aS.z, ta = aT.z;
  // 两种主色互相融合：朱砂/珊瑚 ↔ 灰蓝。按粒子在盘上的位置（半径、相位）缓慢过渡，成片的冷暖交融而不是五彩纸屑
  float wv = 0.5 + 0.5 * sin(aR.x * 8.0 + aR.y * 3.4 + 1.3);
  float cool = smoothstep(0.15, 0.85, wv + (aR.z - 0.5) * 0.7);   // 过渡带放宽、加抖动：两色在交界处互相掺杂
  vec3 warm = mix(mix(vec3(0.90, 0.36, 0.26), C_CIN, uLight), mix(vec3(0.96, 0.52, 0.40), C_COR, uLight), fract(aR.y * 5.3));
  vec3 blue = mix(vec3(0.52, 0.60, 0.80), vec3(0.34, 0.42, 0.62), uLight);
  vec3 vc = mix(warm, blue, cool);
  vc *= 0.88 + 0.24 * fract(aR.y * 13.7 + aR.x * 3.1);
  vec3 col = mix(brandGradW(aS.x / uKeyScale - uKeyPhase, 0.0), vc, smoothstep(0.02, 0.35, uT - tb));   // 先是关键词自身的渐变色
  if (aK > 0.5) col = mix(col, brandGradW(aT.x / uGradScale - uGradPhase, uLight), smoothstep(ta, ta + uAssDur * 0.8, uT));
  vCol = col;
  gl_Position = vec4(p / uHalf, 0.0, 1.0);
}
`
const FRAG = /* glsl */ `
uniform float uInvSub;
varying vec3 vCol; varying float vA; varying vec2 vLocal; varying float vHalfL; varying float vR; varying float vBokeh;
void main() {
  vec2 q = vLocal; q.x = max(abs(q.x) - vHalfL, 0.0);
  float d = length(q);
  float ew = clamp(vR * 0.18, 0.7, 5.0);
  float disc = 1.0 - smoothstep(vR - ew, vR + 0.3, d);
  float rim = 1.0 + vBokeh * 0.45 * smoothstep(vR * 0.55, vR - ew, d);   // 光斑边缘略亮
  float a = min(vA * disc * rim, 0.995);
  if (a < 1e-4) discard;
  a = 1.0 - pow(1.0 - a, uInvSub);
  gl_FragColor = vec4(vCol * a, a);
}
`
const COMP = /* glsl */ `
uniform sampler2D acc;
varying vec2 vUv;
void main() {
  gl_FragColor = texture2D(acc, vUv);
}
`

function dataTex(arr, w, h) {
  const t = new THREE.DataTexture(arr, w, h, THREE.RGBAFormat, THREE.FloatType)
  t.minFilter = t.magFilter = THREE.NearestFilter; t.generateMipmaps = false; t.needsUpdate = true
  return t
}

export function createParticles({ n, start, target, scale = 1, rtScale = 1, maxSub = 8 }) {
  // start: Float32Array [x,y,tb]*n；target: Float32Array [x,y,ta,kind]*n，target.rand: [r0..r3]*n
  const TW = 512, TH = Math.ceil(n / TW), N = TW * TH
  const S = new Float32Array(N * 4), T = new Float32Array(N * 4), R = new Float32Array(N * 4)
  // 不用实例化：SwiftShader 对每个实例都有固定开销，展开成普通网格（每颗 4 个顶点）快一个数量级
  const g = new THREE.BufferGeometry()
  const V = n * 4
  const pos = new Float32Array(V * 3), aUV = new Float32Array(V * 2), aS = new Float32Array(V * 3), aT = new Float32Array(V * 3), aR = new Float32Array(V * 4), aK = new Float32Array(V)
  const idx = new Uint32Array(n * 6)
  const C = [-0.5, -0.5, 0.5, -0.5, 0.5, 0.5, -0.5, 0.5]
  for (let i = 0; i < n; i++) {
    S[i * 4] = start[i * 3]; S[i * 4 + 1] = start[i * 3 + 1]; S[i * 4 + 2] = start[i * 3 + 2]; S[i * 4 + 3] = target[i * 4 + 3]
    T[i * 4] = target[i * 4]; T[i * 4 + 1] = target[i * 4 + 1]; T[i * 4 + 2] = target[i * 4 + 2]
    for (let c = 0; c < 4; c++) {
      const v = i * 4 + c
      pos[v * 3] = C[c * 2]; pos[v * 3 + 1] = C[c * 2 + 1]
      aUV[v * 2] = i % TW; aUV[v * 2 + 1] = Math.floor(i / TW)
      aS[v * 3] = start[i * 3]; aS[v * 3 + 1] = start[i * 3 + 1]; aS[v * 3 + 2] = start[i * 3 + 2]
      aT[v * 3] = target[i * 4]; aT[v * 3 + 1] = target[i * 4 + 1]; aT[v * 3 + 2] = target[i * 4 + 2]
      for (let q = 0; q < 4; q++) aR[v * 4 + q] = target.rand[i * 4 + q]
      aK[v] = target[i * 4 + 3]
    }
    const b = i * 4
    idx.set([b, b + 1, b + 2, b, b + 2, b + 3], i * 6)
  }
  R.set(target.rand.subarray(0, n * 4))
  for (let i = n; i < N; i++) { S[i * 4 + 2] = 1e9; T[i * 4 + 2] = 1e9 }
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  g.setAttribute('aUV', new THREE.BufferAttribute(aUV, 2))
  g.setAttribute('aS', new THREE.BufferAttribute(aS, 3))
  g.setAttribute('aT', new THREE.BufferAttribute(aT, 3))
  g.setAttribute('aR', new THREE.BufferAttribute(aR, 4))
  g.setAttribute('aK', new THREE.BufferAttribute(aK, 1))
  g.setIndex(new THREE.BufferAttribute(idx, 1))

  // 位置预计算 RT：(maxSub+1) 个时间采样块竖着排
  const posRT = new THREE.WebGLRenderTarget(TW, TH * (maxSub + 1), { type: THREE.FloatType, format: THREE.RGBAFormat, depthBuffer: false,
    minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, generateMipmaps: false })
  const cu = {
    texS: { value: dataTex(S, TW, TH) }, texT: { value: dataTex(T, TW, TH) }, texR: { value: dataTex(R, TW, TH) },
    uTimes: { value: new Array(9).fill(0) }, uOmega: { value: 3.6 }, uTilt: { value: 1.05 }, uAssDur: { value: 0.4 },
    uC: { value: new THREE.Vector3(0, -40, -350) }, uTexW: { value: TW }, uTexH: { value: TH },
    uCollapse: { value: new THREE.Vector2(14.45, 14.85) }, uVortex: { value: new THREE.Vector2(13.95, 14.25) }, uBand: { value: new THREE.Vector2(150, 20) }, uBandSize: { value: new THREE.Vector2(1300, 300) },
    uDiskR: { value: new THREE.Vector2(220, 1550) },   // 漩涡圆盘内外半径（T7 片尾用小圆盘）
    uKick: { value: new THREE.Vector3(1, 1, 1) },
  }
  const compute = new THREE.Mesh(fsGeo, new THREE.ShaderMaterial({ vertexShader: FS_VERT, fragmentShader: COMPUTE, uniforms: cu, depthTest: false, depthWrite: false }))
  compute.frustumCulled = false

  const uniforms = {
    texP: { value: posRT.texture }, uBlk: { value: 0 }, uTexH: { value: TH },
    uT: { value: 0 }, uWeight: { value: 1 }, uLight: { value: 0 }, uFocus: { value: D }, uCoc: { value: 30 }, uCocMax: { value: 22 }, uMinR: { value: 0.75 },
    uSize: { value: 2.6 }, uAssDur: cu.uAssDur, uGradScale: { value: 900 },
    uGradPhase: { value: 0 }, uKeyScale: { value: 300 }, uKeyPhase: { value: 0 }, uOpacity: { value: 1 }, uD: { value: D }, uHalf: { value: new THREE.Vector2(960, 540) }, uInvSub: { value: 0.25 },
    // 运动参数（与预计算共用）
    uTilt: cu.uTilt, uOmega: cu.uOmega, uC: cu.uC, uBand: cu.uBand, uCollapse: cu.uCollapse,
    uVortex: cu.uVortex, uBandSize: cu.uBandSize, uDiskR: cu.uDiskR, uKick: cu.uKick,
  }
  const mat = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, uniforms, ...PREMUL })
  const mesh = new THREE.Mesh(g, mat)
  mesh.frustumCulled = false

  const rt = new THREE.WebGLRenderTarget(Math.round(1920 * scale * rtScale), Math.round(1080 * scale * rtScale), {
    type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, generateMipmaps: false,
    minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
  })
  const comp = new THREE.Mesh(fsGeo, new THREE.ShaderMaterial({ vertexShader: FS_VERT, fragmentShader: COMP, ...PREMUL,
    uniforms: { acc: { value: rt.texture } } }))
  comp.frustumCulled = false
  uniforms.uMinR.value = Math.max(0.75, 0.7 / (scale * rtScale))

  return {
    uniforms, mesh, comp,
    /** 在时刻 t 渲染：sub 个子帧首尾相接铺满快门（shutter 秒），每个子帧画成一段胶囊拖影，合成到当前画面 */
    render(stage, t, { sub = 4, shutter = 1 / 60 } = {}) {
      sub = Math.min(sub, maxSub)
      const r = stage.renderer
      for (let j = 0; j <= sub; j++) cu.uTimes.value[j] = t + (j / sub - 0.5) * shutter
      posRT.viewport.set(0, 0, TW, TH * (sub + 1))      // 只算用得到的时间块
      draw(stage, compute, stage.ortho, posRT)
      r.setRenderTarget(rt)
      r.setClearColor(0x000000, 0)
      r.clear(true, false, false)
      uniforms.uInvSub.value = 1 / sub
      for (let i = 0; i < sub; i++) {
        uniforms.uBlk.value = i
        uniforms.uT.value = t + ((i + 0.5) / sub - 0.5) * shutter
        draw(stage, mesh, stage.persp, rt)
      }
      uniforms.uT.value = t
      draw(stage, comp, stage.ortho, null)
    },
  }
}
