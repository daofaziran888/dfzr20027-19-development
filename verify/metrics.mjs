import { chromium } from 'playwright'
const libs = process.env.LD_LIBRARY_PATH || ''
for (const mode of ['shell-default', 'full-chrome']) {
  const opts = { headless: true, args: ['--no-sandbox','--disable-dev-shm-usage','--window-size=390,844'] }
  if (mode === 'full-chrome') opts.executablePath = '/home/node/.cache/ms-playwright/chromium-1148/chrome-linux/chrome'
  const browser = await chromium.launch(opts)
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true })
  const page = await ctx.newPage()
  await page.goto('about:blank')
  const m = await page.evaluate(() => ({ iw: innerWidth, ih: innerHeight, dpr: devicePixelRatio, ua: navigator.userAgent.slice(0,90) }))
  console.log(mode, JSON.stringify(m))
  await browser.close()
}
