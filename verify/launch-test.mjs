import { chromium } from 'playwright'
try {
  const browser = await chromium.launch({ headless: true })
  const page = await browser.newPage()
  await page.setContent('<h1>ok</h1>')
  console.log('LAUNCH OK:', await page.textContent('h1'))
  await browser.close()
} catch (e) {
  console.error('LAUNCH FAIL:', e.message.split('\n').slice(0, 8).join('\n'))
  process.exit(1)
}
