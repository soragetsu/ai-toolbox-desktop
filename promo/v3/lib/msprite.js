// 带运动模糊的图形精灵（风车用）：一帧内按快门取 8 个时刻的位置 / 角度 / 缩放，
// 片元里逐个反变换采样再平均，平移和自转都能拖出正确的模糊。
import * as THREE from 'three'
import { PREMUL, quadGeo } from './stage.js'
import { GLSL_PALETTE } from './palette.js'

const TAPS = 8
const VERT = /* glsl */ `
varying vec2 vScr;
void main() { vec4 wp = modelMatrix * vec4(position, 1.0); vScr = wp.xy; gl_Position = projectionMatrix * viewMatrix * wp; }
`
const FRAG = /* glsl */ `
${GLSL_PALETTE}
uniform sampler2D map;
uniform vec4 uTap[${TAPS}];        // x, y, angle, size(px)
uniform float uTapA[${TAPS}];
uniform float uBlur, uGradScale, uGradPhase, uLight, uGray, uOpacity;
uniform vec3 uGrayColor;
varying vec2 vScr;
void main() {
  float a = 0.0;
  for (int i = 0; i < ${TAPS}; i++) {
    vec4 tp = uTap[i];
    vec2 d = vScr - tp.xy;
    float c = cos(-tp.z), s = sin(-tp.z);
    vec2 l = vec2(c * d.x - s * d.y, s * d.x + c * d.y) / tp.w;
    vec2 uv = vec2(l.x + 0.5, 0.5 - l.y);
    float inside = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);
    a += texture2D(map, clamp(uv, 0.0, 1.0), uBlur).a * inside * uTapA[i];
  }
  a /= float(${TAPS});
  vec3 col = mix(brandGradW(vScr.x / uGradScale - uGradPhase, uLight), uGrayColor, uGray);
  a *= uOpacity;
  gl_FragColor = vec4(col * a, a);
}
`

export async function loadSvgMask(url, px = 512) {
  const src = await (await fetch(url)).text()
  const svg = src.replace(/currentColor/g, '#ffffff')
  const img = new Image()
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg)
  await img.decode()
  const c = document.createElement('canvas'); c.width = c.height = px
  const g = c.getContext('2d')
  const pad = px * 0.06
  g.drawImage(img, pad, pad, px - pad * 2, px - pad * 2)
  const tex = new THREE.CanvasTexture(c)
  tex.generateMipmaps = true; tex.minFilter = THREE.LinearMipmapLinearFilter; tex.premultiplyAlpha = true
  return { tex, canvas: c, padFrac: 0.06 }
}

export function motionSprite(mask) {
  const taps = Array.from({ length: TAPS }, () => new THREE.Vector4())
  const tapA = new Array(TAPS).fill(1)
  const mat = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: FRAG, ...PREMUL,
    uniforms: { map: { value: mask.tex }, uTap: { value: taps }, uTapA: { value: tapA }, uBlur: { value: 0 }, uGradScale: { value: 900 },
      uGradPhase: { value: 0 }, uLight: { value: 1 }, uGray: { value: 0 }, uOpacity: { value: 1 }, uGrayColor: { value: new THREE.Color(0.333, 0.333, 0.357) } } })
  const mesh = new THREE.Mesh(quadGeo, mat)
  mesh.frustumCulled = false
  return {
    mesh, u: mat.uniforms,
    /** stateAt(t) → {x, y, angle, size, alpha}；在 [t-shutter/2, t+shutter/2] 取 8 个时刻 */
    update(stateAt, t, shutter) {
      let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9
      for (let i = 0; i < TAPS; i++) {
        const s = stateAt(t + ((i + 0.5) / TAPS - 0.5) * shutter)
        taps[i].set(s.x, s.y, s.angle, s.size); tapA[i] = s.alpha
        const r = s.size * 0.75
        x0 = Math.min(x0, s.x - r); x1 = Math.max(x1, s.x + r); y0 = Math.min(y0, s.y - r); y1 = Math.max(y1, s.y + r)
      }
      mesh.position.set((x0 + x1) / 2, (y0 + y1) / 2, 0)
      mesh.scale.set(x1 - x0 + 8, y1 - y0 + 8, 1)
    },
  }
}
