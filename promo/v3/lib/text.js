// 文字：用 2D canvas 栅格化成白色蒙版贴图（带 mipmap，模糊 / 辉光直接取高层 mip），
// 着色在 shader 里做：纯色 / 品牌渐变流动 / 褪灰 / 按屏幕 x 擦除或显现。
import * as THREE from 'three'
import { PREMUL, quadGeo } from './stage.js'
import { GLSL_PALETTE } from './palette.js'

export const FONT_ZH = "'Noto Sans SC'"
export const FONT_EN = "'Inter'"

export async function loadFonts() {
  const want = ['300 40px "Noto Sans SC"', '400 40px "Noto Sans SC"', '500 40px "Noto Sans SC"', '400 40px Inter', '500 40px Inter', '600 40px Inter']
  await Promise.all(want.map((f) => document.fonts.load(f, '全部交给写文案做海报剪视频配字幕回评论找客户如果只用一个画面经缩短与模拟Helabogen')))
}

/** 栅格化一段文字。返回贴图和度量（单位：逻辑像素，k 为超采样倍数） */
export function rasterText(text, { family = FONT_ZH, weight = 400, size = 40, spacing = 0, pad = null, k = 2 } = {}) {
  pad = pad ?? Math.ceil(size * 1.2)
  const c = document.createElement('canvas')
  const g = c.getContext('2d')
  const font = `${weight} ${size * k}px ${family}`
  g.font = font
  g.letterSpacing = `${spacing * k}px`
  const m = g.measureText(text)
  const asc = m.actualBoundingBoxAscent / k, desc = m.actualBoundingBoxDescent / k
  const left = m.actualBoundingBoxLeft / k, right = m.actualBoundingBoxRight / k
  const w = Math.ceil(left + right + pad * 2), h = Math.ceil(asc + desc + pad * 2)
  c.width = w * k; c.height = h * k
  g.font = font
  g.letterSpacing = `${spacing * k}px`
  g.fillStyle = '#fff'
  g.textBaseline = 'alphabetic'
  const ox = pad + left, oy = pad + asc            // 基线起点（逻辑像素，canvas 坐标）
  g.fillText(text, ox * k, oy * k)
  const tex = new THREE.CanvasTexture(c)
  tex.generateMipmaps = true
  tex.minFilter = THREE.LinearMipmapLinearFilter
  tex.magFilter = THREE.LinearFilter
  tex.premultiplyAlpha = true
  // 文字墨迹框相对贴图中心的偏移（y 向上）
  const ink = { x0: pad, x1: pad + left + right, y0: pad, y1: pad + asc + desc }
  const advance = m.width / k
  return { tex, canvas: c, w, h, k, ox, oy, asc, desc, advance, ink, font, text, size, weight, family, spacing }
}

const VERT = /* glsl */ `
varying vec2 vUv; varying vec2 vScr;
void main() {
  vUv = uv;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vScr = wp.xy;                              // 屏幕像素坐标（原点中心）
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`
const FRAG = /* glsl */ `
${GLSL_PALETTE}
uniform sampler2D map;
uniform vec3 uColor, uGrayColor;
uniform float uOpacity, uGrad, uGradScale, uGradPhase, uLight, uGray, uGlow, uBlur;
uniform float uCutX, uCutSoft;     // x > uCutX 的部分被擦掉（粒子从右往左碎）
uniform float uShowX, uShowSoft;   // x < uShowX 的部分才显示（从左往右拼出）
varying vec2 vUv; varying vec2 vScr;
void main() {
  float a = texture2D(map, vUv, uBlur).a;
  vec3 g = brandGradW(vScr.x / uGradScale - uGradPhase, uLight);
  vec3 c = mix(uColor, g, uGrad);
  c = mix(c, uGrayColor, uGray);
  float glow = 0.0;
  if (uGlow > 0.0) {
    vec2 e = min(vUv, 1.0 - vUv);
    glow = (texture2D(map, vUv, 3.5 + uBlur).a * 0.6 + texture2D(map, vUv, 5.0 + uBlur).a * 0.5) * smoothstep(0.0, 0.22, min(e.x * 2.0, e.y));
  }
  float m = (1.0 - smoothstep(uCutX - uCutSoft, uCutX + uCutSoft, vScr.x)) * (1.0 - smoothstep(uShowX - uShowSoft, uShowX + uShowSoft, vScr.x));
  a *= uOpacity * m;
  gl_FragColor = vec4(c * a + c * glow * uGlow * uOpacity * m, a);
}
`

/** 文字精灵：position = 文字墨迹中心（屏幕像素，原点中心，y 向上） */
export function textSprite(r) {
  const mat = new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader: FRAG, ...PREMUL,
    uniforms: {
      map: { value: r.tex }, uColor: { value: new THREE.Color(1, 1, 1) }, uGrayColor: { value: new THREE.Color(0.333, 0.333, 0.357) },
      uOpacity: { value: 1 }, uGrad: { value: 0 }, uGradScale: { value: 900 }, uGradPhase: { value: 0 }, uLight: { value: 1 },
      uGray: { value: 0 }, uGlow: { value: 0 }, uBlur: { value: 0 },
      uCutX: { value: 1e5 }, uCutSoft: { value: 20 }, uShowX: { value: 1e5 }, uShowSoft: { value: 20 },
    },
  })
  const mesh = new THREE.Mesh(quadGeo, mat)
  mesh.frustumCulled = false
  const inkCx = (r.ink.x0 + r.ink.x1) / 2, inkCy = (r.ink.y0 + r.ink.y1) / 2
  const u = mat.uniforms
  return {
    mesh, u, r,
    /** 把墨迹中心放到 (x,y)，缩放 s */
    place(x, y, s = 1) {
      mesh.scale.set(r.w * s, r.h * s, 1)
      mesh.position.set(x - (inkCx - r.w / 2) * s, y + (inkCy - r.h / 2) * s, 0)
    },
  }
}
