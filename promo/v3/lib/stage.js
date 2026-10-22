// 舞台：一块 1920×1080 逻辑尺寸的 WebGL 画布 + 两台相机
// - ortho：屏幕像素坐标（原点在画面中心，y 向上），放文字、2D 图层
// - persp：z=0 平面正好 1px = 1 单位（fov 40°，相机距离 D），粒子和纸页在这里，z>0 朝向镜头
import * as THREE from 'three'

THREE.ColorManagement.enabled = false

export const W = 1920, H = 1080
export const FOV = 40
export const D = (H / 2) / Math.tan((FOV / 2) * Math.PI / 180)   // ≈ 1483.6

export function createStage(canvas, scale = 1) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' })
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace
  renderer.setPixelRatio(1)
  renderer.setSize(W * scale, H * scale, false)
  renderer.autoClear = false
  renderer.sortObjects = false

  const ortho = new THREE.OrthographicCamera(-W / 2, W / 2, H / 2, -H / 2, -10, 10)
  const persp = new THREE.PerspectiveCamera(FOV, W / H, 5, 40000)
  persp.position.set(0, 0, D)
  persp.lookAt(0, 0, 0)

  return { renderer, ortho, persp, scale, w: W * scale, h: H * scale }
}

export const quadGeo = new THREE.PlaneGeometry(1, 1)
export const fsGeo = new THREE.PlaneGeometry(2, 2)

/** 预乘 alpha 的 over 混合 */
export const PREMUL = { blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
  blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor, depthTest: false, depthWrite: false, transparent: true }
/** 纯相加（粒子累积） */
export const ADD = { blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
  blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneFactor, depthTest: false, depthWrite: false, transparent: true }

/** 全屏 pass 的顶点着色器（不经过相机） */
export const FS_VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`

/** 单独渲染一个物体（不建场景树，按调用顺序画 = 图层顺序） */
const tmpScene = new THREE.Scene()
export function draw(stage, obj, camera = stage.ortho, target = null) {
  tmpScene.children.length = 0
  tmpScene.add(obj)
  stage.renderer.setRenderTarget(target)
  stage.renderer.render(tmpScene, camera)
  tmpScene.remove(obj)
}
