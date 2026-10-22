// U1 工作台斜角透视（参考片 16.9–20.7s）：
// 匹配切——上一镜灰色字标「Hela…」的位置 = 截图左上角标题「Hela」的位置（缩放约 0.75 倍），
// 然后镜头一边拉远一边转到大斜角，近清远虚，之后慢摇。
import * as THREE from 'three'
import { draw, D } from '../lib/stage.js'
import { PARTICLE as P } from '../lib/timing.js'
import { loadTexture, uiPlane } from '../lib/uiplane.js'
import { rasterText, textSprite, FONT_ZH } from '../lib/text.js'
import { lerp, inv, easeInOutCubic, easeInOutSine } from '../lib/util.js'

// U1p.png（4080×2580）里「Hela」标题：H 左缘 x=202，墨迹 x 202–299，大写高度 y 177–206（tools 实测）
const HELA_IMG = { x: 250.5, y: 191.5, cap: 30 }

export async function createU1Scene(stage, { bg, hela }) {
  const tex = await loadTexture('../v2/assets/U1p.png')
  const ui = uiPlane(tex)
  const cam = new THREE.PerspectiveCamera(40, 16 / 9, 5, 60000)
  const note = textSprite(rasterText('画面经缩短与模拟', { family: FONT_ZH, weight: 400, size: 15, k: 2 }))
  note.u.uColor.value.set(0.52, 0.5, 0.48)
  note.u.uOpacity.value = 0.85
  note.place(-960 + 40 + 60, -540 + 34)

  // 切点姿态：正对平面，「Hela」落在上一镜字标「Hela」的屏幕位置
  const sCut = (0.75 * hela.cap) / HELA_IMG.cap
  const dCut = D / sCut
  const pH = ui.px(HELA_IMG.x, HELA_IMG.y)
  const T0 = new THREE.Vector3(pH.x - hela.x / sCut, pH.y - hela.y / sCut, 0)
  // 斜角姿态：看向截图左半部（问候语、积分卡），镜头在左上方
  const Q1 = ui.px(1500, 1050), Q2 = ui.px(1800, 1120)
  const pose = (t) => {
    if (t < P.uiTilt[1]) {
      const k = easeInOutCubic(inv(P.uiTilt[0], P.uiTilt[1], t))
      return { T: new THREE.Vector3().lerpVectors(T0, Q1, k), dist: Math.exp(lerp(Math.log(dCut), Math.log(3300), k)),
        yaw: lerp(0, -0.62, k), pitch: lerp(0, 0.2, k), roll: lerp(0, -0.07, k) }
    }
    const k = easeInOutSine(inv(P.uiTilt[1], P.end, t))
    return { T: new THREE.Vector3().lerpVectors(Q1, Q2, k), dist: lerp(3300, 3000, k), yaw: lerp(-0.62, -0.52, k), pitch: lerp(0.2, 0.17, k), roll: -0.07 }
  }

  function render(t) {
    bg.set(t, 1); draw(stage, bg.mesh)
    const p = pose(t)
    const dir = new THREE.Vector3(Math.sin(p.yaw) * Math.cos(p.pitch), Math.sin(p.pitch), Math.cos(p.yaw) * Math.cos(p.pitch))
    cam.position.copy(p.T).addScaledVector(dir, p.dist)
    cam.up.set(Math.sin(p.roll), Math.cos(p.roll), 0)
    cam.lookAt(p.T)
    cam.updateMatrixWorld()
    ui.u.uFocus.value = p.dist
    ui.u.uT.value = t
    draw(stage, ui.group, cam)
    draw(stage, note.mesh)
  }
  return { render }
}
