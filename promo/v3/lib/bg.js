// 背景：宣色底 + 几团很淡、虚得很厉害的彩色光团缓慢漂移；light=0 时是墨色暗场
import * as THREE from 'three'
import { FS_VERT, fsGeo } from './stage.js'

const FRAG = /* glsl */ `
uniform float uT, uLight, uSeed;
uniform vec2 uRes;
varying vec2 vUv;
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
vec3 blob(vec3 col, vec2 p, vec2 c, float r, vec3 bc, float a) {
  float d = length(p - c);
  return mix(col, bc, a * exp(-d * d / (r * r)));
}
void main() {
  vec2 p = vec2(vUv.x * 16.0 / 9.0, vUv.y);
  float t = uT + uSeed;
  // 宣色底：左上更亮
  vec3 L = mix(vec3(0.992, 0.980, 0.957), vec3(0.949, 0.929, 0.894), smoothstep(0.0, 1.4, length(vec2(p.x * 0.45, 1.0 - p.y))));
  L = blob(L, p, vec2(1.35 + 0.18 * sin(t * 0.21), 0.18 + 0.10 * cos(t * 0.17)), 0.55, vec3(0.957, 0.800, 0.745), 0.55); // 珊瑚
  L = blob(L, p, vec2(0.30 + 0.15 * cos(t * 0.15 + 1.0), 0.80 + 0.08 * sin(t * 0.19)), 0.50, vec3(0.945, 0.890, 0.930), 0.45); // 淡紫灰，压一点冷
  L = blob(L, p, vec2(0.75 + 0.20 * sin(t * 0.12 + 2.0), 0.25 + 0.10 * sin(t * 0.23 + 0.5)), 0.42, vec3(0.965, 0.870, 0.720), 0.40); // 琥珀
  L = blob(L, p, vec2(1.55 + 0.10 * cos(t * 0.18 + 3.0), 0.92 + 0.06 * cos(t * 0.13)), 0.38, vec3(0.945, 0.835, 0.820), 0.35); // 浅朱
  // 暗场：墨色 + 极淡暖光
  vec3 K = vec3(0.078, 0.075, 0.086);
  K = blob(K, p, vec2(0.9 + 0.2 * sin(t * 0.2), 0.45), 0.7, vec3(0.13, 0.085, 0.08), 0.35);
  vec3 col = mix(K, L, uLight);
  col += (hash(gl_FragCoord.xy + fract(uT) * 91.7) - 0.5) / 255.0;   // 抖动，防止渐变色带
  gl_FragColor = vec4(col, 1.0);
}
`

export function createBg() {
  const mat = new THREE.ShaderMaterial({
    vertexShader: FS_VERT, fragmentShader: FRAG, depthTest: false, depthWrite: false,
    uniforms: { uT: { value: 0 }, uLight: { value: 1 }, uSeed: { value: 0 }, uRes: { value: new THREE.Vector2(1920, 1080) } },
  })
  const mesh = new THREE.Mesh(fsGeo, mat)
  mesh.frustumCulled = false
  return { mesh, set(t, light) { mat.uniforms.uT.value = t; mat.uniforms.uLight.value = light } }
}
