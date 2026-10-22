const { chromium } = require('/root/.cache/pw-tool/node_modules/playwright-core')
;(async () => {
  const b = await chromium.launch({ executablePath: '/root/.cache/ms-playwright/chromium-1140/chrome-linux/chrome', args: ['--no-sandbox'] })
  const page = await (await b.newContext({ viewport: { width: 1360, height: 860 } })).newPage()
  await page.goto('http://127.0.0.1:5182/?noanim&theme=ink#/editor', { waitUntil: 'networkidle' })
  await require('./actions.cjs').editorResults(page)
  console.log(await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find((b) => b.textContent === '清空列表'); const m = document.querySelector('[data-testid=page-scroll]'); const r = b.getBoundingClientRect(); let e = b, ops = []; while (e) { const cs = getComputedStyle(e); if (cs.opacity !== '1' || cs.transform !== 'none') ops.push([e.className?.toString().slice(0, 30), cs.opacity, cs.transform]); e = e.parentElement } return [m.scrollTop, m.scrollHeight, r.top, ops] }))
  await b.close()
})()
