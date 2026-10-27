// 动画全在 style.css 的 @keyframes 里（seekCss: true，运行时按帧 seek）；这里只填文字。
window.__setup = (ctx) => {
  document.getElementById('caption').textContent = String(ctx.params.caption || '')
}

// __frame 必须定义；CSS 动画由运行时定到第 f 帧，这里不用做别的
window.__frame = () => {}
