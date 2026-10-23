/** 小屏仔表情 / 状态一览（截图与评审用：#/office?sheet=buddy） */
import { useEffect, useRef } from 'react'
import { EMPLOYEES } from '@toolbox/office'
import { drawBuddy } from './buddy'
import type { Act, Face } from '../shared/actors'

const CELLS: { label: string; face: Face; act: Act; prop?: string }[] = [
  { label: '空闲', face: 'idle', act: 'stand' },
  { label: '工作中', face: 'work', act: 'type' },
  { label: '等审批', face: 'wait', act: 'tap' },
  { label: '失败', face: 'fail', act: 'scratch' },
  { label: '庆祝', face: 'done', act: 'jump' },
  { label: '打盹', face: 'sleep', act: 'nap' },
  { label: '委屈（被拒）', face: 'sad', act: 'sad' },
  { label: '被拎起来', face: 'surprised', act: 'stand' },
  { label: '思考', face: 'think', act: 'stand' },
  { label: '开心', face: 'happy', act: 'wave' },
]

export function BuddySheet() {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const cv = ref.current!
    const dpr = Math.min(2, devicePixelRatio || 1)
    let raf = 0
    const t0 = performance.now()
    const draw = (now: number) => {
      const W = cv.clientWidth, H = cv.clientHeight
      cv.width = W * dpr; cv.height = H * dpr
      const ctx = cv.getContext('2d')!
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.fillStyle = '#f4ecdf'; ctx.fillRect(0, 0, W, H)
      ctx.fillStyle = '#3a3128'; ctx.font = '600 20px "PingFang SC","Microsoft YaHei",sans-serif'; ctx.fillText('小屏仔 · 屏幕表情与状态', 32, 44)
      ctx.font = '13px "PingFang SC","Microsoft YaHei",sans-serif'; ctx.fillStyle = '#8c7f6d'
      ctx.fillText('原创体素角色（方块身体 + 屏幕脸 + 配饰），代码绘制；上排是 BRIEF §10-8 要求的五种状态，下排是场景里用到的其他表情。', 32, 68)
      const cols = 5, cw = (W - 64) / cols, ch = (H - 120) / 2
      CELLS.forEach((c, i) => {
        const e = EMPLOYEES[i % EMPLOYEES.length]
        const cx = 32 + (i % cols) * cw + cw / 2, cy = 96 + Math.floor(i / cols) * ch + ch * 0.62
        ctx.fillStyle = '#fffaf0'; ctx.strokeStyle = '#e6d8c0'
        ctx.beginPath(); ctx.roundRect(cx - cw / 2 + 8, 96 + Math.floor(i / cols) * ch + 8, cw - 16, ch - 16, 14); ctx.fill(); ctx.stroke()
        ctx.save()
        ctx.translate(cx, cy); ctx.scale(2.1, 2.1)
        ctx.fillStyle = 'rgba(60,40,20,.12)'; ctx.beginPath(); ctx.ellipse(0, 0, 34, 14, 0, 0, Math.PI * 2); ctx.fill()
        drawBuddy(ctx, ctx.getTransform(), { gx: 0, gy: 0, lift: c.label === '被拎起来' ? 0.3 : 0, dir: 1, act: c.act, t: (now - t0) / 1000, stride: 0, face: c.face, color: e.color, decor: e.decor, prop: c.prop ?? null, now })
        ctx.restore()
        ctx.fillStyle = '#3a3128'; ctx.font = '600 15px "PingFang SC","Microsoft YaHei",sans-serif'; ctx.textAlign = 'center'
        ctx.fillText(c.label, cx, 96 + Math.floor(i / cols) * ch + ch - 28)
        ctx.fillStyle = '#9a8b76'; ctx.font = '12px "PingFang SC","Microsoft YaHei",sans-serif'
        ctx.fillText(`${e.name} · ${c.face}`, cx, 96 + Math.floor(i / cols) * ch + ch - 10)
        ctx.textAlign = 'left'
      })
      raf = requestAnimationFrame(draw)
    }
    raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
  }, [])
  return <canvas ref={ref} className="h-full w-full rounded-2xl" />
}
