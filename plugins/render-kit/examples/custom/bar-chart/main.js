// 柱状图生长：数据来自 params（layer.json 的默认值，可被 render.layer / 模板事件的 params 覆盖）
// 规则：__setup 只建一次 DOM；__frame 只按帧号 f 改样式，不依赖上一帧留下的状态。
const clamp = (x) => Math.min(1, Math.max(0, x))
const easeOut = (x) => 1 - Math.pow(1 - clamp(x), 3)

window.__setup = (ctx) => {
  const items = Array.isArray(ctx.params.items) ? ctx.params.items : []
  const root = document.getElementById('chart')
  root.querySelector('.title').textContent = String(ctx.params.title || '')
  const max = Math.max(1, ...items.map((d) => Number(d.value) || 0))
  const list = root.querySelector('.bars')
  for (const d of items) {
    const row = document.createElement('div')
    row.className = 'row'
    row.innerHTML = '<span class="label"></span><div class="track"><div class="bar"></div></div><span class="value"></span>'
    row.querySelector('.label').textContent = String(d.label)
    row.dataset.ratio = String((Number(d.value) || 0) / max)
    row.dataset.value = String(Number(d.value) || 0)
    list.appendChild(row)
  }
}

window.__frame = (f, ctx) => {
  const unit = String(ctx.params.unit || '')
  const box = document.getElementById('chart')
  box.style.opacity = String(clamp(f / 8))
  box.style.transform = `translateY(${(1 - easeOut(f / 12)) * 60 * ctx.u}px)`
  document.querySelectorAll('#chart .row').forEach((row, i) => {
    const start = 10 + i * 8 // 每根柱子晚 8 帧开始，24 帧长满
    const p = easeOut((f - start) / 24)
    row.style.opacity = String(clamp((f - start) / 6))
    row.querySelector('.bar').style.width = `${(Number(row.dataset.ratio) * p * 100).toFixed(2)}%`
    row.querySelector('.value').textContent = `${Math.round(Number(row.dataset.value) * p)}${unit}`
  })
}
