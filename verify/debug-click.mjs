import { chromium } from 'playwright'

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
const page = await ctx.newPage()
page.on('console', m => { if (m.type() === 'error') console.log('CONSOLE-ERR:', m.text()) })
page.on('pageerror', e => console.log('PAGEERROR:', e.message))
await page.goto('http://127.0.0.1:5173/desk/recheck.html?seed=scenario', { waitUntil: 'domcontentloaded' })
await page.waitForSelector('[data-testid="task-card-P1"]')
await page.waitForTimeout(500)

async function probe(label, selector) {
  const info = await page.evaluate((sel) => {
    const el = document.querySelector(sel)
    if (!el) return { missing: true }
    const r = el.getBoundingClientRect()
    const cx = r.x + r.width / 2, cy = r.y + r.height / 2
    const top = document.elementFromPoint(cx, cy)
    const chain = []
    let n = top
    while (n && chain.length < 6) { chain.push(n.tagName + (n.id ? '#' + n.id : '') + (n.className && typeof n.className === 'string' ? '.' + n.className.split(' ').join('.') : '')); n = n.parentElement }
    return { rect: { x: r.x, y: r.y, w: r.width, h: r.height }, center: [cx, cy], top: top?.tagName + ' ' + (top?.getAttribute('data-testid') || top?.className || ''), chain, scrollY: window.scrollY, innerH: window.innerHeight }
  }, selector)
  console.log(`\n== ${label} ==`, JSON.stringify(info, null, 1))
}

await probe('initial seg-up-DH', '[data-testid="seg-up-RIVER-DH"]')
await page.screenshot({ path: '/workspace/verify/artifacts/debug-1-initial.png', fullPage: false })

// 用普通点击 down
await page.click('[data-testid="seg-down-RIVER-DH"]')
await page.waitForFunction(() => document.querySelector('[data-testid="segment-card-RIVER-DH"] .seg-rank')?.textContent === '2')
await page.waitForTimeout(300)
await probe('after down: seg-up-DH', '[data-testid="seg-up-RIVER-DH"]')
await page.screenshot({ path: '/workspace/verify/artifacts/debug-2-after-down.png', fullPage: false })
await page.screenshot({ path: '/workspace/verify/artifacts/debug-2-full.png', fullPage: true })

// 尝试 JS 直接点击，验证业务链路
await page.$eval('[data-testid="seg-up-RIVER-DH"]', el => el.click())
await page.waitForFunction(() => document.querySelector('[data-testid="segment-card-RIVER-DH"] .seg-rank')?.textContent === '1')
console.log('\nJS click seg-up 后 rank 恢复 1 ✓')
await browser.close()
