// 棚拍三点光（PLAN-v2 §1.2）：主光 RectAreaLight 大面积柔光、轮廓光窄条 RectAreaLight、很弱的补光，
// 外加一盏与主光同向的投影灯（RectAreaLight 不能投影）负责 PCFSoft 阴影。
import * as THREE from 'three'
import { RectAreaLightUniformsLib } from 'three/addons/lights/RectAreaLightUniformsLib.js'

let inited = false

/**
 * @param scene
 * @param o.target     主体中心
 * @param o.key        { pos, w, h, intensity, color }
 * @param o.rim        { pos, w, h, intensity }
 * @param o.fill       { intensity, color }
 * @param o.shadow     { size, radius, extent } | false
 */
export function makeRig(scene, o = {}) {
  if (!inited) { RectAreaLightUniformsLib.init(); inited = true }
  const target = o.target ? o.target.clone() : new THREE.Vector3()
  const k = Object.assign({ pos: new THREE.Vector3(-4, 4, 4), w: 4, h: 4, intensity: 6, color: 0xfffaf2 }, o.key)
  const r = Object.assign({ pos: new THREE.Vector3(3, 1.5, -3), w: 0.35, h: 5, intensity: 14, color: 0xffffff }, o.rim)
  const f = Object.assign({ intensity: 0.08, color: 0xf2ede4 }, o.fill)

  const key = new THREE.RectAreaLight(k.color, k.intensity, k.w, k.h)
  key.position.copy(k.pos); key.lookAt(target)
  const rim = new THREE.RectAreaLight(r.color, r.intensity, r.w, r.h)
  rim.position.copy(r.pos); rim.lookAt(target)
  const fill = new THREE.HemisphereLight(f.color, 0x0b0b0c, f.intensity)
  scene.add(key, rim, fill)

  let caster = null
  if (o.shadow !== false) {
    const s = Object.assign({ size: 2048, radius: 6, extent: 4, intensity: 0.35, near: 0.5, far: 30 }, o.shadow)
    caster = new THREE.DirectionalLight(k.color, s.intensity)
    caster.position.copy(k.pos)
    caster.target.position.copy(target)
    caster.castShadow = true
    caster.shadow.mapSize.set(s.size, s.size)
    caster.shadow.radius = s.radius
    caster.shadow.bias = -0.0004
    caster.shadow.normalBias = 0.02
    const c = caster.shadow.camera
    c.left = c.bottom = -s.extent; c.right = c.top = s.extent; c.near = s.near; c.far = s.far
    scene.add(caster, caster.target)
  }
  const base = { key: k.intensity, rim: r.intensity, fill: f.intensity, caster: caster ? caster.intensity : 0 }

  return {
    key, rim, fill, caster, target, base,
    /** 按比例设置亮度（0..1 乘以初始值） */
    set({ key: kk, rim: rr, fill: ff } = {}) {
      if (kk != null) { key.intensity = base.key * kk; if (caster) caster.intensity = base.caster * kk }
      if (rr != null) rim.intensity = base.rim * rr
      if (ff != null) fill.intensity = base.fill * ff
    },
    /** 移动轮廓光（光扫） */
    moveRim(pos, look = target) { rim.position.copy(pos); rim.lookAt(look) },
    moveKey(pos, look = target) {
      key.position.copy(pos); key.lookAt(look)
      if (caster) { caster.position.copy(pos); caster.target.position.copy(look) }
    },
  }
}

/** 左上 45° 的主光位置：从 target 出发，向左、向上、向前 */
export function upperLeft45(target, dist = 6, forward = 0.6) {
  const d = new THREE.Vector3(-1, 1, forward).normalize().multiplyScalar(dist)
  return target.clone().add(d)
}
export function upperRight45(target, dist = 6, forward = 0.6) {
  const d = new THREE.Vector3(1, 1, forward).normalize().multiplyScalar(dist)
  return target.clone().add(d)
}
