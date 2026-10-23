// 成片调度：按时间把每一帧交给对应的场景；所有场景只读 t，不读时钟
import { createStage } from './stage.js'
import { createBg } from './bg.js'
import { loadFonts } from './text.js'
import { createParticleScene } from '../scenes/particle.js'
import { createWorkbenchScene } from '../scenes/workbench.js'
import { createIntroScene } from '../scenes/intro.js'
import { createEndScene } from '../scenes/end.js'
import { PARTICLE as P, END, UI } from './timing.js'

export async function boot(canvas, { scale = 1, n = 12000, sub = 4 } = {}) {
  await loadFonts()
  const stage = createStage(canvas, scale)
  const bg = createBg()
  const intro = await createIntroScene(stage, { bg })
  const particle = await createParticleScene(stage, { bg, n, sub, pageContent: intro.render })
  const workbench = await createWorkbenchScene(stage, { bg, lockup: particle.lockup })
  const end = await createEndScene(stage, { sub })
  const scenes = [
    { t0: 0, t1: P.curl[0], s: intro },          // T3 开场亮场文字
    { t0: P.curl[0], t1: P.cutUI, s: particle },
    { t0: UI.t0, t1: UI.end, s: workbench },     // T4 界面段（替换 v2 截图的 u1）
    await (await import('../scenes/more.js')).createMoreScene(stage, { bg }),   // T6 还不止这些 → 专家团 → 还有更多（MORE.t0–MORE.end）
    { t0: END.t0, t1: END.end + 1, s: end },     // T7 片尾
    await (await import('../scenes/vscreen.js')).t5Entry(stage, { bg }),   // T5 竖版悬浮屏 30.333–46.10
  ]
  const gl = stage.renderer.getContext()
  function seek(t) {
    const r = stage.renderer
    r.setRenderTarget(null)
    r.setClearColor(0x000000, 1)
    r.clear()
    const sc = scenes.find((x) => t >= x.t0 && t < x.t1)
    for (const x of scenes) if (x !== sc) x.s.hide?.()   // 有 DOM 层的场景（ui/ 界面）不在本帧时隐藏
    if (sc) sc.s.render(t)
    gl.finish()
  }
  return { seek, stage }
}
