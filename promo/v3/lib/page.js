// 整页纸翻飞离场（参考片 11.9–12.4s）：把整页画面渲进 RT，贴到细分平面上当成一张刚性略弯的纸。
// 绕左侧一根略斜的铰链轴往画面深处翻（右缘往左收、离镜头越来越远），同时整张纸逆时针转一点、往右下滑，
// 下缘带一点弧度（纸被风兜起来）。边缘在片元里用 fwidth 做抗锯齿（画布本身没开 MSAA），背面不会转到镜头前。
import * as THREE from 'three'
import { PREMUL } from './stage.js'

const VERT = /* glsl */ `
uniform vec2 uPivot, uShift;
uniform float uYaw, uRoll, uBend, uPush;
varying vec2 vUv; varying float vShade;
void main() {
  vUv = uv;
  vec3 p = position;
  // 弯曲：离铰链越远、越靠下缘，往外兜得越多
  float fx = clamp((p.x - uPivot.x) / 1920.0, 0.0, 1.0);
  float fy = clamp((560.0 - p.y) / 1120.0, 0.0, 1.0);
  p.z += uBend * fx * fx * (0.35 + fy * fy);
  // 平面内逆时针转
  vec2 q = p.xy - uPivot;
  float cr = cos(uRoll), sr = sin(uRoll);
  q = vec2(q.x * cr - q.y * sr, q.x * sr + q.y * cr);
  // 绕竖直铰链往里翻（右侧远离镜头）
  float cy = cos(uYaw), sy = sin(uYaw);
  vec3 w = vec3(q.x * cy + p.z * sy, q.y, -q.x * sy + p.z * cy);
  w.xy += uPivot + uShift;
  w.z -= uPush;
  vShade = 1.0 - 0.10 * sy - 0.05 * fx * sy;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(w, 1.0);
}
`
const FRAG = /* glsl */ `
uniform sampler2D map;
varying vec2 vUv; varying float vShade;
void main() {
  vec3 c = texture2D(map, vUv).rgb * vShade;
  // 边缘抗锯齿：到四条边的距离换算成屏幕像素
  vec2 e = min(vUv, 1.0 - vUv);
  vec2 px = e / max(fwidth(vUv), vec2(1e-6));
  float a = clamp(min(px.x, px.y) + 0.5, 0.0, 1.0);
  gl_FragColor = vec4(c * a, a);
}
`

export function createPage(scale = 1) {
  const rt = new THREE.WebGLRenderTarget(1920 * scale, 1080 * scale, { depthBuffer: false })
  const geo = new THREE.PlaneGeometry(1920 * 1.04, 1080 * 1.04, 96, 54)   // 比画面略大，翻走前四边都在画外
  const mat = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, ...PREMUL, side: THREE.DoubleSide,
    uniforms: { map: { value: rt.texture }, uPivot: { value: new THREE.Vector2(-1000, -560) }, uShift: { value: new THREE.Vector2(0, 0) },
      uYaw: { value: 0 }, uRoll: { value: 0 }, uBend: { value: 0 }, uPush: { value: 0 } } })
  const mesh = new THREE.Mesh(geo, mat)
  mesh.frustumCulled = false
  return { rt, mesh, u: mat.uniforms }
}
