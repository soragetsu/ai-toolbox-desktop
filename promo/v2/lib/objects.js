// 常用物件：悬浮玻璃屏、相纸卡片、地面。
import * as THREE from 'three'
import * as M from './materials.js'

export function roundedRect(w, h, r) {
  const s = new THREE.Shape()
  const x = -w / 2, y = -h / 2
  s.moveTo(x + r, y)
  s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r)
  s.lineTo(x + w, y + h - r); s.quadraticCurveTo(x + w, y + h, x + w - r, y + h)
  s.lineTo(x + r, y + h); s.quadraticCurveTo(x, y + h, x, y + h - r)
  s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y)
  return s
}

/** ShapeGeometry 的 UV 归一化到 0..1（按包围盒） */
function normUV(geo) {
  geo.computeBoundingBox()
  const b = geo.boundingBox, uv = geo.attributes.uv, p = geo.attributes.position
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (p.getX(i) - b.min.x) / (b.max.x - b.min.x), (p.getY(i) - b.min.y) / (b.max.y - b.min.y))
  uv.needsUpdate = true
  return geo
}

/**
 * 悬浮玻璃屏（代替笔记本）：16:10 圆角薄板，厚 1.2%，拉丝铝边框，屏幕面是截图自发光 + 很淡的玻璃反射。
 * tex 为空时不画屏幕面（素材缺失时只留铝框，不画假界面）。
 * 返回 Group，userData: { screenMat, frameMat, w, h, t, face }
 */
export function glassScreen(tex, { width = 3.2, aspect = 1.6, mix2 = null, emissive = 0.92, frameEnv = 0.7, reveal = false } = {}) {
  const w = width, h = width / aspect, t = width * 0.012, r = width * 0.028, bezel = width * 0.010
  const g = new THREE.Group()
  const frameMat = M.aluminum(frameEnv)
  M.addSweep(frameMat)
  const body = new THREE.Mesh(new THREE.ExtrudeGeometry(roundedRect(w, h, r), {
    depth: t * 0.6, bevelEnabled: true, bevelThickness: t * 0.2, bevelSize: t * 0.2, bevelOffset: -t * 0.2, bevelSegments: 4, curveSegments: 10,
  }), frameMat)
  body.geometry.translate(0, 0, -t / 2)
  body.castShadow = true; body.receiveShadow = true
  g.add(body)
  let screenMat = null, face = null
  if (tex) {
    const st = tex.clone(); st.needsUpdate = true
    M.coverUV(st, (w - 2 * bezel) / (h - 2 * bezel))
    let m2 = null
    if (mix2) { m2 = mix2.clone(); m2.needsUpdate = true; M.coverUV(m2, (w - 2 * bezel) / (h - 2 * bezel)) }
    screenMat = M.screenGlass(st, { emissive })
    M.addSweep(screenMat, { mix2: m2, reveal })
    // 第二张图共用第一张的 UV 变换：让两张贴图的 repeat/offset 一致
    face = new THREE.Mesh(normUV(new THREE.ShapeGeometry(roundedRect(w - 2 * bezel, h - 2 * bezel, r * 0.7), 10)), screenMat)
    face.position.z = t / 2 + 0.0015
    g.add(face)
  }
  const fw = w - 2 * bezel, fh = h - 2 * bezel
  // 截图坐标（u 从左、yTop 从上，0..1）→ 屏幕组局部坐标（按屏面贴图的 cover 裁切换算）
  const uvToLocal = (u, yTop) => {
    const m = screenMat && screenMat.emissiveMap
    const rep = m ? m.repeat : { x: 1, y: 1 }, off = m ? m.offset : { x: 0, y: 0 }
    // 两种贴图（canvas 的 flipY=true、翻转位图的 flipY=false）都是 v=1 对应图像顶部
    const fu = (u - off.x) / rep.x, fv = (1 - yTop - off.y) / rep.y
    return new THREE.Vector3((fu - 0.5) * fw, (fv - 0.5) * fh, t / 2)
  }
  g.userData = { screenMat, frameMat, w, h, t, face, body, faceW: fw, faceH: fh, uvToLocal }
  return g
}

/**
 * 相纸卡片：有厚度，纸面 roughness 0.55，四周极细白边；背面可贴另一张图（S3→S4 匹配切）。
 * 返回 Group，userData: { faceMat, backMat, w, h }
 */
export function photoCard(tex, { w = 1.2, h = 1.6, backTex = null, border = 0.012 } = {}) {
  const g = new THREE.Group()
  const t = w * 0.012
  const edge = M.paperEdge()
  M.addSweep(edge)
  const body = new THREE.Mesh(new THREE.BoxGeometry(w, h, t), edge)
  body.castShadow = true; body.receiveShadow = true
  g.add(body)
  const b = w * border
  const mk = (tx) => {
    const tt = tx.clone(); tt.needsUpdate = true
    M.coverUV(tt, (w - 2 * b) / (h - 2 * b))
    const m = M.paperFace(tt)
    M.addSweep(m)
    return m
  }
  let faceMat = null, backMat = null
  if (tex) {
    faceMat = mk(tex)
    const f = new THREE.Mesh(new THREE.PlaneGeometry(w - 2 * b, h - 2 * b), faceMat)
    f.position.z = t / 2 + 0.0008
    f.receiveShadow = true
    g.add(f)
  }
  if (backTex) {
    backMat = mk(backTex)
    const k = new THREE.Mesh(new THREE.PlaneGeometry(w - 2 * b, h - 2 * b), backMat)
    k.rotation.y = Math.PI
    k.position.z = -t / 2 - 0.0008
    g.add(k)
  }
  g.userData = { faceMat, backMat, edgeMat: edge, w, h, t }
  return g
}

/** 地面：shadowOnly=true 时只显示阴影（亮场的无缝背景纸）；否则是能接光的暗色地面 */
export function ground({ color = 0x0b0b0c, shadowOnly = false, opacity = 0.32, size = 80, y = 0, envI = 0.15, rough = 0.62 } = {}) {
  const mat = shadowOnly ? new THREE.ShadowMaterial({ opacity, color: 0x2a2520 }) : M.floor(color, envI, rough)
  const m = new THREE.Mesh(new THREE.PlaneGeometry(size, size), mat)
  m.rotation.x = -Math.PI / 2
  m.position.y = y
  m.receiveShadow = true
  return m
}
