// 纸页卷起翻走（参考片 11.9–12.4s）：把整页画面渲进 RT，贴到细分平面上，
// 顶点着色器沿一条从右下往左上推进的卷轴线把纸卷到圆柱上，卷过半圈后背面朝上继续飞走。
import * as THREE from 'three'

const VERT = /* glsl */ `
uniform float uLine, uR;
uniform vec2 uDir;
varying vec2 vUv; varying float vShade;
void main() {
  vUv = uv;
  vec3 p = position;
  float d = dot(p.xy, uDir) - uLine;            // 卷轴线之外的距离
  vShade = 1.0;
  if (d > 0.0) {
    float a = d / uR;
    vec2 base = p.xy - uDir * d;
    if (a < 3.14159) {
      p.xy = base + uDir * uR * sin(a);
      p.z = uR * (1.0 - cos(a));
      vShade = 0.80 + 0.20 * abs(cos(a)) + 0.12 * sin(a);
    } else {
      p.xy = base - uDir * (d - 3.14159 * uR);
      p.z = 2.0 * uR + (d - 3.14159 * uR) * 0.12;
      vShade = 0.9;
    }
  }
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}
`
const FRAG = /* glsl */ `
uniform sampler2D map;
varying vec2 vUv; varying float vShade;
void main() {
  vec3 c = gl_FrontFacing ? texture2D(map, vUv).rgb : mix(vec3(0.985, 0.975, 0.955), vec3(0.90, 0.885, 0.86), vUv.x);
  gl_FragColor = vec4(c * vShade, 1.0);
}
`

export function createCurl(scale = 1) {
  const rt = new THREE.WebGLRenderTarget(1920 * scale, 1080 * scale, { depthBuffer: false })
  const geo = new THREE.PlaneGeometry(1920, 1080, 192, 108)
  const mat = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, side: THREE.DoubleSide, depthTest: false, depthWrite: false,
    uniforms: { map: { value: rt.texture }, uLine: { value: 2000 }, uR: { value: 210 }, uDir: { value: new THREE.Vector2(0.93, -0.37).normalize() } } })
  const mesh = new THREE.Mesh(geo, mat)
  mesh.frustumCulled = false
  return { rt, mesh, u: mat.uniforms }
}
