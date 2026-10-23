// T5 竖版悬浮屏：圆角薄板（不是手机外形）。正面 = 界面贴图 / 视频帧，沿边一圈渐变描边微光；
// 背后叠 N 层同形圆角片做出板厚（斜看时露出暖灰侧边 + 渐变光），再下面一团柔和投影。
// 景深同 lib/uiplane.js：按片元到镜头距离与对焦距离之差取 mip 偏移（+ log2(scale) 补偿，2K 下逻辑模糊量不变）。
import * as THREE from 'three'
import { PREMUL } from '../../lib/stage.js'

const VERT = /* glsl */ `
varying vec2 vUv; varying float vDist;
void main() {
  vUv = uv;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vDist = -mv.z;
  gl_Position = projectionMatrix * mv;
}
`
const COMMON = /* glsl */ `
uniform vec2 uSize; uniform float uRadius, uOpacity, uT, uW;
varying vec2 vUv; varying float vDist;
float rrect(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
// 描边渐变：朱砂 → 珊瑚 → 琥珀 → 灰蓝 → 青，沿周长缓慢流动
vec3 rimGrad(float x) {
  x = fract(x);
  vec3 a = vec3(0.812, 0.306, 0.200), b = vec3(0.933, 0.463, 0.337), c = vec3(0.949, 0.643, 0.263), d = vec3(0.553, 0.690, 0.863), e = vec3(0.365, 0.722, 0.706);
  if (x < 0.2) return mix(a, b, x / 0.2);
  if (x < 0.4) return mix(b, c, (x - 0.2) / 0.2);
  if (x < 0.6) return mix(c, d, (x - 0.4) / 0.2);
  if (x < 0.8) return mix(d, e, (x - 0.6) / 0.2);
  return mix(e, a, (x - 0.8) / 0.2);
}
float perim(vec2 p) { return atan(p.y, p.x * uSize.y / uSize.x) / 6.2831853; }
`
const FACE = /* glsl */ `
${COMMON}
uniform sampler2D map, vid;
uniform vec4 uTile;                       // map 的 uv 变换（图集格）：uv * zw + xy
uniform float uChrome;                    // 1：map 是界面贴图，视频画在 uVidRect 里
uniform vec4 uVidRect; uniform float uVidR;   // 视频区（面上坐标，左上为原点，单位同 uSize）
uniform vec4 uTrack; uniform float uProg;     // 进度条（面上坐标）与进度 0–1（<0 不画）
uniform float uFocus, uDof, uMaxBlur, uBias, uRim, uSheen, uDim;
vec3 tap(sampler2D s, vec2 uv, vec2 texel, float blur) {
  float off = exp2(max(blur, 0.0)) * 0.5;
  vec3 c = texture2D(s, uv, blur + uBias).rgb * 0.4;
  c += texture2D(s, uv + vec2( off,  off * 0.4) * texel, blur + uBias).rgb * 0.15;
  c += texture2D(s, uv + vec2(-off * 0.4,  off) * texel, blur + uBias).rgb * 0.15;
  c += texture2D(s, uv + vec2(-off, -off * 0.4) * texel, blur + uBias).rgb * 0.15;
  c += texture2D(s, uv + vec2( off * 0.4, -off) * texel, blur + uBias).rgb * 0.15;
  return c;
}
void main() {
  float blur = clamp(uDof * abs(vDist - uFocus) / vDist, 0.0, uMaxBlur);
  vec2 q = vec2(vUv.x, 1.0 - vUv.y) * uSize;          // 面上坐标（左上原点）
  vec2 p = (vUv - 0.5) * uSize;                       // 中心原点，y 向上
  vec2 texel = 1.0 / uSize;
  vec3 c = tap(map, vUv * uTile.zw + uTile.xy, texel * uTile.zw, blur);
  if (uChrome > 0.5) {
    vec2 vc = uVidRect.xy + uVidRect.zw * 0.5;
    float vs = rrect(q - vc, uVidRect.zw * 0.5, uVidR);
    float va = 1.0 - smoothstep(-fwidth(vs), fwidth(vs), vs);
    if (va > 0.0) {
      vec2 vuv = (q - uVidRect.xy) / uVidRect.zw; vuv.y = 1.0 - vuv.y;
      c = mix(c, tap(vid, vuv, 1.0 / uVidRect.zw, blur), va);
    }
    if (uProg >= 0.0) {
      vec2 tq = q - uTrack.xy;
      float inb = step(0.0, tq.y + 1.5) * step(tq.y, uTrack.w + 1.5);
      float fx = smoothstep(-1.0, 1.0, uProg * uTrack.z - tq.x) * step(0.0, tq.x) * inb;
      c = mix(c, mix(vec3(0.722, 0.263, 0.169), vec3(0.949, 0.643, 0.263), tq.x / uTrack.z), fx);
      // 播放头：小亮点
      float hd = length(vec2(tq.x - uProg * uTrack.z, tq.y - uTrack.w * 0.5));
      c = mix(c, vec3(1.0, 0.98, 0.95), (1.0 - smoothstep(3.5, 5.0, hd)) * step(0.001, uProg));
    }
  }
  c *= 1.0 - uDim;
  float sd = rrect(p, uSize * 0.5, uRadius);
  float px = fwidth(sd);
  float a = 1.0 - smoothstep(-px, px, sd);
  // 渐变描边微光：极细亮线 + 内侧淡淡一圈
  float line = 1.0 - smoothstep(px * 0.5, px * 0.5 + 2.6, -sd);
  float inner = (1.0 - smoothstep(0.0, 34.0, -sd)) * 0.28;
  vec3 rc = rimGrad(perim(p) - uT * 0.07);
  c = mix(c, rc, clamp((line * 0.9 + inner) * uRim, 0.0, 1.0));
  c += rc * line * uRim * 0.25;
  // 玻璃反光：一道很淡的斜向亮带，位置随屏的朝向走
  float band = dot(vUv - 0.5, normalize(vec2(1.0, 0.55)));
  c += vec3(1.0, 0.97, 0.93) * 0.07 * uSheen * exp(-pow((band - (uSheen - 1.0)) / 0.12, 2.0));
  a *= uOpacity * uW;
  gl_FragColor = vec4(c * a, a);
}
`
const EDGE = /* glsl */ `
${COMMON}
uniform vec3 uCol; uniform float uGlow;
void main() {
  vec2 p = (vUv - 0.5) * uSize;
  float sd = rrect(p, uSize * 0.5, uRadius);
  float px = fwidth(sd);
  float a = (1.0 - smoothstep(-px, px, sd)) * uOpacity * uW;
  vec3 rc = rimGrad(perim(p) - uT * 0.07);
  vec3 c = mix(uCol, rc, uGlow);
  gl_FragColor = vec4(c * a, a);
}
`
const SHADOW = /* glsl */ `
${COMMON}
uniform float uSoft;
void main() {
  vec2 p = (vUv - 0.5) * (uSize + 2.0 * uSoft);
  float sd = rrect(p, uSize * 0.5, uRadius);
  float a = (1.0 - smoothstep(-uSoft * 0.6, uSoft, sd)) * uOpacity * uW;
  gl_FragColor = vec4(vec3(0.30, 0.20, 0.14) * a, a);
}
`
const geo = new THREE.PlaneGeometry(1, 1)

/** 一块悬浮屏。w×h 逻辑单位；layers = 板厚层数（远处小屏可少画） */
export function slab({ w = 900, h = 1600, radius = 56, thick = 18, layers = 12, scale = 1, shadow = true } = {}) {
  const size = new THREE.Vector2(w, h)
  const shared = { uSize: { value: size }, uRadius: { value: radius }, uOpacity: { value: 1 }, uT: { value: 0 }, uW: { value: 1 } }
  const group = new THREE.Group()
  const mk = (frag, u, gw = w, gh = h) => {
    const m = new THREE.Mesh(geo, new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: frag, ...PREMUL, extensions: { derivatives: true }, uniforms: { ...shared, ...u } }))
    m.scale.set(gw, gh, 1); m.frustumCulled = false; return m
  }
  const soft = 160
  const sh = shadow ? mk(SHADOW, { uSoft: { value: soft }, uOpacity: { value: 0.16 } }, w + soft * 2, h + soft * 2) : null
  if (sh) { sh.material.uniforms.uOpacity = { value: 0.16 }; sh.position.set(30, -70, -thick - 50) }
  const edges = []
  for (let i = layers; i >= 1; i--) {
    const k = i / layers
    const e = mk(EDGE, { uOpacity: { value: 1 }, uCol: { value: new THREE.Color().setRGB(0.80 - 0.16 * k, 0.77 - 0.16 * k, 0.73 - 0.15 * k) }, uGlow: { value: 0.30 * (1 - k) + 0.12 } })
    e.position.z = -thick * k
    edges.push(e)
  }
  const fu = { map: { value: null }, vid: { value: null }, uTile: { value: new THREE.Vector4(0, 0, 1, 1) }, uChrome: { value: 0 },
    uVidRect: { value: new THREE.Vector4() }, uVidR: { value: 0 }, uTrack: { value: new THREE.Vector4() }, uProg: { value: -1 },
    uFocus: { value: 2000 }, uDof: { value: 3.0 }, uMaxBlur: { value: 5 }, uBias: { value: Math.log2(Math.max(1, scale)) },
    uRim: { value: 1 }, uSheen: { value: 0 }, uDim: { value: 0 }, uOpacity: { value: 1 } }
  const face = mk(FACE, fu)
  if (sh) group.add(sh)
  edges.forEach((e) => group.add(e))
  group.add(face)
  const all = [sh, ...edges, face].filter(Boolean)
  return {
    group, face, u: face.material.uniforms, w, h,
    set({ opacity = 1, t = 0, wgt = 1, shadowK = 1 } = {}) {
      for (const m of all) { const u = m.material.uniforms; u.uT.value = t; u.uW.value = wgt }
      for (const e of edges) e.material.uniforms.uOpacity.value = opacity
      face.material.uniforms.uOpacity.value = opacity
      if (sh) sh.material.uniforms.uOpacity.value = 0.16 * opacity * shadowK
    },
    meshes: all,
  }
}
