// 数字滚动 + 粒子（canvas）。粒子不存状态：每帧用同一个种子重建随机序列，位置只由帧号决定。
const clamp = (x) => Math.min(1, Math.max(0, x))
const easeOut = (x) => 1 - Math.pow(1 - clamp(x), 4)
let canvas
let g

window.__setup = (ctx) => {
  canvas = document.createElement('canvas')
  canvas.width = ctx.width
  canvas.height = ctx.height
  ctx.stage.appendChild(canvas)
  g = canvas.getContext('2d')
}

window.__frame = (f, ctx) => {
  const p = ctx.params
  const W = ctx.width
  const H = ctx.height
  const u = ctx.u
  const cy = H * 0.45
  const roll = Math.round(ctx.durationFrames * 0.6) // 前 60% 的帧滚数字
  const font = getComputedStyle(ctx.stage).fontFamily
  g.clearRect(0, 0, W, H)

  const burst = f - roll
  const rnd = __rk.random(7)
  for (let i = 0; i < 40; i++) {
    const angle = rnd() * Math.PI * 2
    const speed = (8 + rnd() * 14) * u
    const size = (5 + rnd() * 7) * u
    const alpha = 1 - burst / 18
    if (burst <= 0 || alpha <= 0) continue
    g.globalAlpha = alpha
    g.fillStyle = p.color || '#FFE14D'
    g.beginPath()
    g.arc(W / 2 + Math.cos(angle) * speed * burst, cy + Math.sin(angle) * speed * burst, size, 0, Math.PI * 2)
    g.fill()
  }
  g.globalAlpha = 1

  const from = Number(p.from) || 0
  const to = Number(p.to) || 0
  const value = from + (to - from) * easeOut(f / roll)
  const text = `${p.prefix || ''}${value.toFixed(Number(p.decimals) || 0)}${p.suffix || ''}`
  const pop = burst > 0 ? 1 + 0.12 * Math.max(0, 1 - burst / 6) : 1
  g.save()
  g.translate(W / 2, cy)
  g.scale(pop, pop)
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  g.font = `${Math.round(230 * u)}px ${font}`
  g.lineJoin = 'round'
  g.lineWidth = 18 * u
  g.strokeStyle = '#000'
  g.strokeText(text, 0, 0)
  g.fillStyle = p.color || '#FFE14D'
  g.fillText(text, 0, 0)
  g.restore()

  if (p.label) {
    g.globalAlpha = clamp(f / 10)
    g.textAlign = 'center'
    g.font = `${Math.round(72 * u)}px ${font}`
    g.fillStyle = '#fff'
    g.fillText(String(p.label), W / 2, cy - 190 * u)
    g.globalAlpha = 1
  }
}
