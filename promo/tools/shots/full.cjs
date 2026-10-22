const { chromium } = require('/root/.cache/pw-tool/node_modules/playwright-core')
;(async () => {
  const b = await chromium.launch({ executablePath: '/root/.cache/ms-playwright/chromium-1140/chrome-linux/chrome', args: ['--no-sandbox', ...process.argv.slice(2)] })
  const page = await (await b.newContext({ viewport: { width: 1360, height: 860 }, deviceScaleFactor: 3 })).newPage()
  await page.goto('http://127.0.0.1:5182/?noanim&theme=ink#/home', { waitUntil: 'networkidle' })
  await page.waitForTimeout(1000)
  try { await page.screenshot({ path: 'full.png' }); console.log('OK', process.argv.slice(2).join(' ')) } catch (e) { console.log('FAIL', process.argv.slice(2).join(' '), e.message.split('\n')[0]) }
  try { const cdp = await page.context().newCDPSession(page); const r = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false }); require('fs').writeFileSync('full2.png', Buffer.from(r.data, 'base64')); console.log('CDP OK') } catch (e) { console.log('CDP FAIL', e.message.split('\n')[0]) }
  await b.close()
})()
