// 材质（PLAN-v2 §1.3）：陶瓷、拉丝铝、玻璃屏、相纸、地面、接触阴影，以及通用的「扫光」反射条。
import * as THREE from 'three'
import { C } from './timeline.js'

// ---------- 扫光：在材质上叠一条随时间平移的高光带（世界坐标） ----------
/**
 * 给 MeshStandard/Physical 材质加扫光。返回 uniforms，场景里每帧改：
 *   pos   沿 dir 方向的位置（世界单位）
 *   dir   扫的方向（单位向量）
 *   width 高光带半宽
 *   power 强度（0 关闭）
 *   edge  0..1，越大越偏向倒角/掠射角（让倒角先亮）
 * opts.mix2：S7 用，第二张自发光贴图 + 竖向分界（世界 x），分界左侧显示 map2。
 */
export function addSweep(mat, opts = {}) {
  const u = {
    uSweepPos: { value: -999 }, uSweepDir: { value: new THREE.Vector3(1, -1, 0).normalize() },
    uSweepWidth: { value: 0.25 }, uSweepPower: { value: 0 }, uSweepEdge: { value: 0.6 },
    uSweepColor: { value: new THREE.Color(C.paperHi) },
    uMap2: { value: opts.mix2 || null }, uSplitX: { value: -999 }, uSplitSoft: { value: 0.02 },
    // 逐段揭示（S5）：uRevealRect 是贴图 UV 里的矩形 (u0, v0, u1, v1)，矩形内 v < uRevealV 的部分压暗到 uRevealDim
    uRevealRect: { value: new THREE.Vector4(0, 0, 0, 0) }, uRevealV: { value: 0 }, uRevealDim: { value: 1 },
  }
  const hasReveal = !!opts.reveal
  const hasMix = !!opts.mix2
  mat.userData.sweep = u
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, u)
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSweepW;')
      .replace('#include <project_vertex>', `#include <project_vertex>
        vec4 sweepW = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          sweepW = instanceMatrix * sweepW;
        #endif
        vSweepW = (modelMatrix * sweepW).xyz;`)
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vSweepW;
        uniform float uSweepPos, uSweepWidth, uSweepPower, uSweepEdge, uSplitX, uSplitSoft;
        uniform vec3 uSweepDir, uSweepColor;
        ${hasMix ? 'uniform sampler2D uMap2;' : ''}
        ${hasReveal ? 'uniform vec4 uRevealRect; uniform float uRevealV, uRevealDim;' : ''}`)
    if (hasMix) {
      sh.fragmentShader = sh.fragmentShader.replace('#include <emissivemap_fragment>', `
        #ifdef USE_EMISSIVEMAP
          vec4 em1 = texture2D( emissiveMap, vEmissiveMapUv );
          vec4 em2 = texture2D( uMap2, vEmissiveMapUv );
          float sideK = smoothstep(uSplitX - uSplitSoft, uSplitX + uSplitSoft, vSweepW.x);
          totalEmissiveRadiance *= mix(em2.rgb, em1.rgb, sideK);
        #endif`)
    }
    if (hasReveal) {
      sh.fragmentShader = sh.fragmentShader.replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        #ifdef USE_EMISSIVEMAP
        {
          vec2 ruv = vEmissiveMapUv;
          float inR = step(uRevealRect.x, ruv.x) * step(ruv.x, uRevealRect.z) * step(uRevealRect.y, ruv.y) * step(ruv.y, uRevealRect.w);
          float shown = smoothstep(uRevealV - 0.012, uRevealV + 0.004, ruv.y);
          totalEmissiveRadiance *= mix(1.0, mix(uRevealDim, 1.0, shown), inR);
        }
        #endif`)
    }
    sh.fragmentShader = sh.fragmentShader.replace('#include <opaque_fragment>', `
      {
        float d = (dot(vSweepW, uSweepDir) - uSweepPos) / max(uSweepWidth, 1e-4);
        float band = exp(-d * d);
        float graze = 1.0 - abs(dot(normalize(normal), normalize(vViewPosition)));
        float w = mix(1.0, pow(graze, 2.5) * 3.0 + 0.03, uSweepEdge);
        outgoingLight += uSweepColor * (uSweepPower * band * w);
      }
      #include <opaque_fragment>`)
  }
  mat.customProgramCacheKey = () => 'sweep' + (hasMix ? '2' : '') + (hasReveal ? 'r' : '')
  return u
}

// ---------- 陶瓷（风车） ----------
export function ceramicInk(envI = 0.45) {
  return new THREE.MeshPhysicalMaterial({
    color: C.ink, roughness: 0.35, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.08,
    envMapIntensity: envI,
  })
}
export function ceramicPaper(envI = 0.45) {
  return new THREE.MeshPhysicalMaterial({
    color: C.paper, roughness: 0.6, metalness: 0, sheen: 0.3, sheenColor: new THREE.Color(C.paperHi), sheenRoughness: 0.5,
    envMapIntensity: envI,
  })
}

// ---------- 拉丝铝：程序生成的各向异性法线贴图 ----------
let brushed = null
function brushedNormal() {
  if (brushed) return brushed
  const W = 512, H = 512
  const d = new Uint8Array(W * H * 4)
  let s = 1234567
  const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff)
  const row = new Float32Array(H)
  for (let y = 0; y < H; y++) row[y] = rnd() * 2 - 1
  for (let y = 0; y < H; y++) {
    // 横向拉丝：每行一个随机倾斜 + 少量沿行的抖动
    const ny = (row[y] * 0.6 + (row[(y + 1) % H] - row[(y + H - 1) % H]) * 0.4) * 0.35
    for (let x = 0; x < W; x++) {
      const j = (rnd() - 0.5) * 0.05
      const nx = j, nz = 1
      const l = Math.hypot(nx, ny, nz)
      const i = (y * W + x) * 4
      d[i] = (nx / l * 0.5 + 0.5) * 255; d[i + 1] = (ny / l * 0.5 + 0.5) * 255; d[i + 2] = (nz / l * 0.5 + 0.5) * 255; d[i + 3] = 255
    }
  }
  brushed = new THREE.DataTexture(d, W, H, THREE.RGBAFormat)
  brushed.wrapS = brushed.wrapT = THREE.RepeatWrapping
  brushed.repeat.set(4, 4)
  brushed.needsUpdate = true
  return brushed
}
export function aluminum(envI = 0.6) {
  return new THREE.MeshPhysicalMaterial({
    color: 0xc9c6c0, metalness: 1, roughness: 0.28, anisotropy: 0.75, anisotropyRotation: 0,
    normalMap: brushedNormal(), normalScale: new THREE.Vector2(0.15, 0.15), envMapIntensity: envI,
  })
}

// ---------- 玻璃屏的屏幕面：截图作为自发光，再盖很淡的玻璃反射 ----------
export function screenGlass(tex, opts = {}) {
  return new THREE.MeshPhysicalMaterial({
    color: 0x000000, roughness: 0.12, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.04,
    emissive: 0xffffff, emissiveMap: tex || null, emissiveIntensity: opts.emissive ?? 0.92,
    envMapIntensity: 0.08, transmission: 0,
  })
}

// ---------- 相纸 ----------
export function paperFace(tex) {
  return new THREE.MeshPhysicalMaterial({ map: tex, roughness: 0.55, metalness: 0, clearcoat: 0.25, clearcoatRoughness: 0.35, envMapIntensity: 0.35 })
}
export function paperEdge() {
  return new THREE.MeshPhysicalMaterial({ color: C.paperHi, roughness: 0.6, sheen: 0.4, sheenColor: new THREE.Color(0xffffff), envMapIntensity: 0.4 })
}

// ---------- 地面 ----------
export function floor(color, envI = 0.2, rough = 0.62) {
  return new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: 0, envMapIntensity: envI })
}

// ---------- 接触阴影贴图（模糊的径向渐变，形状可以是圆角矩形） ----------
const csCache = new Map()
export function contactShadowTex(aspect = 1) {
  const key = aspect.toFixed(2)
  if (csCache.has(key)) return csCache.get(key)
  const W = 256, H = Math.max(16, Math.round(256 / aspect))
  const c = document.createElement('canvas'); c.width = W; c.height = H
  const g = c.getContext('2d')
  g.filter = `blur(${Math.round(Math.min(W, H) * 0.12)}px)`
  g.fillStyle = '#000'
  const m = Math.min(W, H) * 0.22
  g.beginPath(); g.roundRect(m, m, W - 2 * m, H - 2 * m, Math.min(W, H) * 0.1); g.fill()
  const t = new THREE.CanvasTexture(c)
  csCache.set(key, t)
  return t
}
export function contactShadow(w, h, opacity = 0.55) {
  const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h),
    new THREE.MeshBasicMaterial({ map: contactShadowTex(w / h), transparent: true, opacity, depthWrite: false, color: 0x000000 }))
  m.renderOrder = 1
  return m
}

/** 让平面贴图按 cover 方式裁切到 aspect（宽/高）的面上 */
export function coverUV(tex, faceAspect) {
  if (!tex) return
  const a = tex.userData.aspect || (tex.image ? tex.image.width / tex.image.height : 1)
  tex.repeat.set(1, 1); tex.offset.set(0, 0)
  if (a > faceAspect) { const k = faceAspect / a; tex.repeat.x = k; tex.offset.x = (1 - k) / 2 }
  else { const k = a / faceAspect; tex.repeat.y = k; tex.offset.y = (1 - k) / 2 }
}
