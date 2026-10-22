const fs = require('fs')
const A0 = fs.readFileSync('/root/projects/ai-toolbox-promo/v2/assets/A0.txt', 'utf8').trim()
const V1P = '镜头极其缓慢地向前推进，杯口的热气袅袅上升、轻轻旋转飘散，奶泡表面微微反光，侧逆光在杯沿上缓缓流动，画面稳定，商业广告质感'
const settleVideos = (page) => page.evaluate(async () => {
  const vs = [...document.querySelectorAll('video')]
  await Promise.all(vs.map((v) => new Promise((r) => { const go = () => { v.currentTime = Math.min(1.2, (v.duration || 2) / 2); v.addEventListener('seeked', r, { once: true }); setTimeout(r, 3000) }; v.readyState >= 1 ? go() : (v.addEventListener('loadedmetadata', go, { once: true }), setTimeout(r, 4000)) })))
  return vs.map((v) => [v.currentSrc.split('/').pop(), v.readyState, v.videoWidth])
})
module.exports = {
  async image(page) {
    await page.fill('textarea', A0)
    await page.getByText('4K', { exact: true }).first().click().catch(() => {})
  },
  async video(page) {
    await page.fill('textarea', V1P)
    await page.getByText('16:9', { exact: true }).first().click().catch(() => {})
    await page.getByRole('button', { name: /^生成/ }).last().click()
    await page.waitForTimeout(2500)
    await page.evaluate(() => { document.querySelector('[data-testid=page-scroll]').scrollTop = 0 })
    console.log(await settleVideos(page))
  },
  async editor(page) {
    await page.evaluate(() => localStorage.setItem('editor.params', JSON.stringify({ ratio: '9:16', fit: 'crop', styles: ['classic', 'yellow', 'box', 'title', 'minimal'], variants: 24, keepOriginalAudio: false, pick: 'random', pickSeconds: 8, coverAt: 1 })))
    await page.reload({ waitUntil: 'networkidle' }); await page.waitForTimeout(1200)
    await page.getByRole('button', { name: /选择素材文件夹/ }).click()
    await page.waitForTimeout(2500)
    await page.getByRole('button', { name: /开始批量混剪/ }).click()
    await page.waitForTimeout(3000)
    await page.evaluate(() => { document.querySelector('[data-testid=page-scroll]').scrollTop = 0 })
  },
  async editorResults(page) {
    await module.exports.editor(page)
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some((b) => b.textContent === '清空列表'))
    await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find((b) => b.textContent === '清空列表'); const m = document.querySelector('[data-testid=page-scroll]'); m.scrollTop += b.getBoundingClientRect().top - 70 })
    // 结果卡片挂载晚于页面 Stagger 动画，停在 opacity 0（疑似应用 bug），截图时强制显示
    await page.evaluate(() => { let e = [...document.querySelectorAll('button')].find((b) => b.textContent === '清空列表'); while (e) { if (getComputedStyle(e).opacity !== '1') { e.style.opacity = '1'; e.style.transform = 'none' } e = e.parentElement } })
    await page.waitForTimeout(1200)
  },
  async experts(page) {
    const box = page.getByPlaceholder(/说说你要做什么/).first()
    await box.fill('帮我做一套中秋营销方案')
    await box.press('Enter')
    await page.waitForTimeout(16000)
    await page.evaluate(() => document.querySelectorAll('*').forEach((e) => { if (e.scrollHeight > e.clientHeight + 50 && getComputedStyle(e).overflowY !== 'visible') e.scrollTop = e.scrollHeight }))
    await page.waitForTimeout(800)
  },
  async expertsTop(page) {
    await module.exports.experts(page)
    await page.getByText('帮我做一套中秋营销方案', { exact: true }).last().evaluate((el) => el.scrollIntoView({ block: 'start' }))
    await page.waitForTimeout(600)
  },
}
