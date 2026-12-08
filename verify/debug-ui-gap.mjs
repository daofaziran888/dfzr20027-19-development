import { chromium } from 'playwright'
import { readFile } from 'node:fs/promises'

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
const ctx = await browser.newContext({ viewport: null })
const page = await ctx.newPage()
const errors = []
page.on('pageerror', e => errors.push(e.message))
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })

let ok = 0, bad = 0
const check = (c, m) => { if (c) { ok++; console.log('✓', m) } else { bad++; console.error('✗', m) } }

await page.goto('http://127.0.0.1:5173/desk/recheck.html', { waitUntil: 'domcontentloaded' }).catch(() => {})
// 5173 已停；改用 4173？两个服务都停了。这里直接起不了服务——由外层保证 BASE。
const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173'
if (page.url().startsWith('about:') || true) {
  await page.goto(`${BASE}/desk/recheck.html`, { waitUntil: 'domcontentloaded' })
}
await page.waitForSelector('#device-toggle')

// 设备面板保存
await page.click('#device-toggle')
check(await page.isVisible('#device-panel'), '设备面板可展开')
await page.fill('#device-name-input', '验证队长机')
await page.selectOption('#device-role', 'leader')
await page.click('#device-save')
await page.waitForFunction(() => document.getElementById('device-name').textContent.includes('验证队长机'))
const devKey = await page.evaluate(() => localStorage.getItem('flood-control-patrol:recheck-device:v1'))
check(JSON.parse(devKey).name === '验证队长机' && JSON.parse(devKey).role === 'leader', '设备身份保存到 DEVICE_STORAGE_KEY')

// 载入场景
await page.click('[data-testid="seed-scenario"]')
await page.waitForSelector('[data-testid="task-card-P1"]')
await page.waitForFunction(() => document.querySelector('[data-testid="task-progress-P1"]')?.textContent === '已核收')

// 导出接班清单（下载）
const [hoDl] = await Promise.all([
  page.waitForEvent('download', { timeout: 15000 }),
  page.click('[data-testid="export-handover"]'),
])
const hoPath = `/workspace/verify/artifacts/ui-gap-handover.json`
await hoDl.saveAs(hoPath)
const hoText = await readFile(hoPath, 'utf8')
check(JSON.parse(hoText).kind === 'recheck-handover-list', '导出接班清单为 handover-list 快照')

// 展开粘贴区（textarea 在 collapsed details 内）
await page.locator('details.paste-box').evaluate((el) => { el.open = true })

// 粘贴导入接班清单（应识别为 handover 并合并，全部幂等）
await page.fill('#bundle-paste', hoText)
await page.click('[data-testid="import-paste"]')
await page.waitForFunction(() => /接班清单已合并恢复/.test(document.getElementById('status').textContent))
check(/P1 等既有确认全部保留/.test(await page.textContent('#status')), '粘贴导入接班清单走 restore 合并路径')

// 粘贴导入一个单条回执（新的 preview 回执），验证 parseBundleText 的单回执兼容
const single = JSON.stringify({
  receiptId: 'RCP-PASTE-PREVIEW-P2-01', kind: 'preview', at: new Date().toISOString(),
  deviceId: JSON.parse(devKey).id, operator: '验证队长机', taskCode: 'P2',
})
await page.fill('#bundle-paste', single)
await page.click('[data-testid="import-paste"]')
await page.waitForFunction(() => /导入回执 1 条，新应用 1/.test(document.getElementById('status').textContent))
const st = await page.evaluate(() => JSON.parse(localStorage.getItem('flood-control-patrol:recheck-desk:v1')))
check(st.tasks.P2.previewCount >= 1 && st.receipts['RCP-PASTE-PREVIEW-P2-01'], '粘贴单条 preview 回执被应用且 P2 增加预览记录')
check(st.tasks.P2.claim === null || st.tasks.P2.claim.receiptId !== 'RCP-PASTE-PREVIEW-P2-01', 'preview 回执不会变成领取')

// window.Recheck 集成入口可用
const apiOk = await page.evaluate(() => !!(window.Recheck && window.Recheck.store && window.Recheck.core.reconcile))
check(apiOk, 'window.Recheck 集成 API 已暴露')

check(errors.filter(e => !/favicon/i.test(e)).length === 0, '无页面错误' + (errors.length ? ': ' + errors.join(' | ') : ''))
console.log(`\nUI-GAP: ${ok} passed, ${bad} failed`)
await browser.close()
process.exit(bad ? 1 : 0)
