// 界面截图做 3D 斜角透视：平面 1 单位 = 截图 1 像素，原点在截图中心。
// 景深：按片元到镜头的距离和对焦距离之差取 mip 偏移 + 4 点旋转采样，近清远虚；
// 圆角、渐变描边微光、柔和投影都在 shader 里画。
import * as THREE from 'three'
import { GLSL_PALETTE } from './palette.js'

const VERT = /* glsl */ `
varying vec2 vUv; varying float vDist;
void main() {
  vUv = uv;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vDist = -mv.z;
  gl_Position = projectionMatrix * mv;
}
`
const FRAG = /* glsl */ `
${GLSL_PALETTE}
uniform sampler2D map;
uniform vec2 uSize;
uniform float uFocus, uDof, uMaxBlur, uRadius, uOpacity, uRim, uT;
varying vec2 vUv; varying float vDist;
float rrect(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
void main() {
  float blur = clamp(uDof * abs(vDist - uFocus) / vDist, 0.0, uMaxBlur);
  vec2 texel = 1.0 / uSize;
  float off = exp2(blur) * 0.5;
  vec3 c = texture2D(map, vUv, blur).rgb * 0.4;
  c += texture2D(map, vUv + vec2( off,  off * 0.4) * texel, blur).rgb * 0.15;
  c += texture2D(map, vUv + vec2(-off * 0.4,  off) * texel, blur).rgb * 0.15;
  c += texture2D(map, vUv + vec2(-off, -off * 0.4) * texel, blur).rgb * 0.15;
  c += texture2D(map, vUv + vec2( off * 0.4, -off) * texel, blur).rgb * 0.15;
  vec2 p = (vUv - 0.5) * uSize;
  float sd = rrect(p, uSize * 0.5, uRadius);
  float px = fwidth(sd);
  float a = 1.0 - smoothstep(-px, px, sd);
  // 渐变描边：沿边一圈 朱砂→琥珀 的细光，缓慢流动
  float rim = (1.0 - smoothstep(0.0, 10.0, -sd)) * a;
  vec3 rc = brandGrad((vUv.x * 0.6 + vUv.y * 0.4) * 0.6 - uT * 0.08, 1.0);
  c = mix(c, mix(c, rc, 0.85), rim * uRim);
  a *= uOpacity;
  gl_FragColor = vec4(c * a, a);
}
`
const SHADOW = /* glsl */ `
uniform vec2 uSize; uniform float uSoft, uOpacity;
varying vec2 vUv; varying float vDist;
float rrect(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }
void main() {
  vec2 p = (vUv - 0.5) * (uSize + 2.0 * uSoft);
  float sd = rrect(p, uSize * 0.5, 40.0);
  float a = (1.0 - smoothstep(-uSoft * 0.6, uSoft, sd)) * uOpacity;
  vec3 c = vec3(0.30, 0.20, 0.14);
  gl_FragColor = vec4(c * a, a);
}
`

const premul = { blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
  blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor, transparent: true, depthTest: false, depthWrite: false }

export async function loadTexture(url) {
  const img = new Image(); img.src = url; await img.decode()
  const tex = new THREE.Texture(img)
  tex.generateMipmaps = true; tex.minFilter = THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter
  tex.anisotropy = 1; tex.needsUpdate = true
  return { tex, w: img.naturalWidth, h: img.naturalHeight }
}

export function uiPlane(t) {
  const size = new THREE.Vector2(t.w, t.h)
  const group = new THREE.Group()
  const soft = 220
  const shadow = new THREE.Mesh(new THREE.PlaneGeometry(t.w + soft * 2, t.h + soft * 2), new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader: SHADOW, ...premul, uniforms: { uSize: { value: size }, uSoft: { value: soft }, uOpacity: { value: 0.22 } } }))
  shadow.position.set(40, -90, -60)
  const mat = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, ...premul, extensions: { derivatives: true },
    uniforms: { map: { value: t.tex }, uSize: { value: size }, uFocus: { value: 2000 }, uDof: { value: 3.2 }, uMaxBlur: { value: 4.5 },
      uRadius: { value: 54 }, uOpacity: { value: 1 }, uRim: { value: 0.9 }, uT: { value: 0 } } })
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(t.w, t.h), mat)
  group.add(shadow, plane)
  shadow.frustumCulled = plane.frustumCulled = false
  /** 截图像素坐标 → 平面局部坐标 */
  const px = (x, y) => new THREE.Vector3(x - t.w / 2, t.h / 2 - y, 0)
  return { group, plane, shadow, u: mat.uniforms, px, w: t.w, h: t.h }
}
