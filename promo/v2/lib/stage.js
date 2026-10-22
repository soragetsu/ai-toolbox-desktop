// 舞台：渲染器、环境光、后期、场景调度，以及确定性的 window.__seek(t)。
// 时间只来自 __seek 的参数：页面里不用 requestAnimationFrame 走时间，也不读 Date.now()。
import * as THREE from 'three'
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js'
import { makePost } from './post.js'
import * as A from './assets.js'
import { hideAllCaptions, hideAllElements } from './captions.js'
import { DURATION } from './timeline.js'

import s1 from '../scenes/s1.js'
import s2 from '../scenes/s2.js'
import s3 from '../scenes/s3.js'
import s4 from '../scenes/s4.js'
import s5 from '../scenes/s5.js'
import s6 from '../scenes/s6.js'
import s7 from '../scenes/s7.js'
import s8 from '../scenes/s8.js'

export const SCENES = [s1, s2, s3, s4, s5, s6, s7, s8]
export const W = 1920, H = 1080

export async function boot() {
  const Q = new URLSearchParams(location.search)
  const dpr = window.devicePixelRatio || 1
  const ss = Math.max(1, Number(Q.get('ss') || 1))      // 额外超采样倍率（默认靠 MSAA×4）
  const canvas = document.getElementById('gl')
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true, powerPreference: 'high-performance' })
  renderer.setPixelRatio(dpr * ss)
  renderer.setSize(W, H, false)
  renderer.toneMapping = THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.shadowMap.enabled = true
  renderer.shadowMap.type = THREE.PCFSoftShadowMap
  const gl = renderer.getContext()
  const dbg = gl.getExtension('WEBGL_debug_renderer_info')
  console.log('[舞台] WebGL：' + (dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)) + '  像素比 ' + dpr * ss)

  const pmrem = new THREE.PMREMGenerator(renderer)
  const env = pmrem.fromScene(new RoomEnvironment(renderer), 0.04).texture
  pmrem.dispose()

  A.setTexMax(Number(Q.get('texmax')) || (dpr * ss >= 2 ? 4096 : dpr * ss > 1 ? 3072 : 2048))
  await A.initAssets()
  await Promise.all(['900 80px "Noto Sans SC"', '500 40px "Noto Sans SC"', '600 80px "Inter"', '400 40px "Inter"'].map((f) => document.fonts.load(f)))
  await document.fonts.ready

  const bw = Math.round(W * dpr * ss), bh = Math.round(H * dpr * ss)
  const post = makePost(renderer, bw, bh, ss)
  const ctx = {
    THREE, renderer, env, post, W, H, dpr, ss, A,
    layer: document.getElementById('layer'),
    aspect: W / H,
  }

  const ready = new Map()
  const ensure = (sc) => {
    if (!ready.has(sc)) ready.set(sc, Promise.resolve(sc.setup(ctx)).catch((e) => { console.error('[场景] setup 失败', sc.name, e); throw e }))
    return ready.get(sc)
  }
  const dip = document.getElementById('dip')
  let busy = Promise.resolve()

  async function seekOnce(t) {
    t = Math.min(DURATION - 1e-4, Math.max(0, Number(t) || 0))
    const sc = SCENES.find((s) => t >= s.start && t < s.end) || SCENES[SCENES.length - 1]
    await ensure(sc)
    hideAllCaptions(); hideAllElements()
    const p = (await sc.update(t, ctx)) || {}
    p.seed = (Math.round(t * 1000) % 9973) / 9973
    post.render(sc.scene, sc.camera, p)
    // 黑场 / 白场过渡（≤8 帧）
    if (p.dip) { dip.style.display = ''; dip.style.background = p.dip.color; dip.style.opacity = p.dip.alpha.toFixed(4) }
    else dip.style.display = 'none'
    gl.finish()
    document.getElementById('tc').textContent = t.toFixed(2) + 's  ' + sc.name
  }
  // 串行：上一帧没画完不开始下一帧
  window.__seek = (t) => (busy = busy.then(() => seekOnce(t)))
  window.seek = window.__seek          // 兼容上一版 render.js
  window.__scenes = SCENES.map((s) => ({ name: s.name, start: s.start, end: s.end }))

  // 预热：首屏场景（以及 ?t= 指定的位置）
  await window.__seek(Number(Q.get('t') || 0))
  if (Q.has('all')) for (const s of SCENES) await ensure(s)
  return ctx
}
