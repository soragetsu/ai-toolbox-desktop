// 场景公共件：建 Scene + 50mm 相机，以及由焦距换算视场角。
import * as THREE from 'three'

/** 35mm 等效焦距 → 垂直视场角（度），16:9 画幅按 36×20.25mm 计算 */
export const fovFromMM = (mm) => (2 * Math.atan(20.25 / 2 / mm) * 180) / Math.PI

export function baseScene(ctx, { bg = 0x000000, mm = 50, near = 0.05, far = 200 } = {}) {
  const scene = new THREE.Scene()
  scene.background = new THREE.Color(bg)
  scene.environment = ctx.env
  const camera = new THREE.PerspectiveCamera(fovFromMM(mm), ctx.aspect, near, far)
  return { scene, camera }
}

/** 世界点沿相机视线方向的深度（BokehPass 的 focus 是 view-space 深度） */
const _f = new THREE.Vector3()
export function focusDist(camera, p) {
  camera.updateMatrixWorld()
  camera.getWorldDirection(_f)
  return _f.dot(p.clone().sub(camera.position))
}

/** 世界坐标 → 逻辑像素坐标（1920×1080） */
export function toScreen(camera, p, W = 1920, H = 1080) {
  const v = p.clone().project(camera)
  return { x: (v.x * 0.5 + 0.5) * W, y: (-v.y * 0.5 + 0.5) * H, z: v.z }
}
