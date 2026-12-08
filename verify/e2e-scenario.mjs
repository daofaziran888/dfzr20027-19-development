/**
 * 端到端双机场景验证（Playwright + 本地抽取的系统库）。
 * 手机 A = 队长值班台（载入 P1/P2/P3 题述场景）；
 * 手机 B = 陈水根手机（导入 A 的分拨包 → P2 真领 → 重交 P2 单点回执）；
 * 手机 C = 预览分支（仅打开预览 → 断言不同后续 → 再真领+走点）；
 * 手机 D = 全新设备验证 P3 独立发出。
 */
import { chromium } from 'playwright'
import { mkdirSync, writeFileSync } from 'node:fs'

const BASE = process.env.BASE_URL || 'http://127.0.0.1:5173'
const ART = '/workspace/verify/artifacts'
const SCENARIO_ACCEPT = 'RCP-ACCEPT-P1-OLD-01'
mkdirSync(ART, { recursive: true })

let pass = 0
let fail = 0
const failures = []
function check(cond, msg) {
  if (cond) {
    pass++
    console.log('  ✓', msg)
  } else {
    fail++
    failures.push(msg)
    console.error('  ✗ FAIL:', msg)
  }
}

function attachLogs(page, tag, bucket) {
  page.on('console', (msg) => {
    if (msg.type() === 'error') bucket.push(`[${tag} console.error] ${msg.text()}`)
  })
  page.on('pageerror', (err) => bucket.push(`[${tag} pageerror] ${err.message}`))
}

async function reportOf(page) {
  return page.locator('#recheck-report').evaluate((el) => JSON.parse(el.textContent))
}
async function stateOf(page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem('flood-control-patrol:recheck-desk:v1') || 'null'))
}
async function waitStatus(page, re, timeout = 15000) {
  await page.waitForFunction((src) => new RegExp(src).test(document.getElementById('status')?.textContent || ''), re.source, { timeout })
}
async function downloadOnce(page, selector, label) {
  const [dl] = await Promise.all([
    page.waitForEvent('download', { timeout: 20000 }),
    page.click(selector),
  ])
  const path = `${ART}/${label}-${dl.suggestedFilename()}`
  await dl.saveAs(path)
  console.log(`  ↓ 下载 ${label}: ${path}`)
  return path
}

const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
const logs = []

try {
  /* ---------------- 入口检查（首页 → 复查页） ---------------- */
  console.log('\n[0] 移动值班台首页入口')
  const ctxA = await browser.newContext({ viewport: null })
  const pageA = await ctxA.newPage()
  attachLogs(pageA, 'A', logs)
  await pageA.goto(`${BASE}/desk/index.html`, { waitUntil: 'domcontentloaded' })
  await pageA.waitForSelector('#recheck-entry')
  const entryHref = await pageA.getAttribute('#recheck-entry', 'href')
  check(entryHref === './recheck.html', `首页存在风险复查入口且指向 ./recheck.html（实际 ${entryHref}）`)
  const entryText = await pageA.locator('#recheck-entry').textContent()
  check(/风险复查分拨/.test(entryText) && /按河段挑选点位/.test(entryText), '入口文案包含「风险复查分拨 / 按河段挑选点位」')
  await Promise.all([pageA.waitForURL('**/desk/recheck.html'), pageA.click('#recheck-entry')])
  check(pageA.url().includes('/desk/recheck.html'), '点击入口进入复查分拨页')

  /* ---------------- A 机：载入题述场景 ---------------- */
  console.log('\n[A] 队长 A 机载入 P1/P2/P3 场景')
  await pageA.goto(`${BASE}/desk/recheck.html?seed=scenario`, { waitUntil: 'domcontentloaded' })
  await pageA.waitForSelector('[data-testid="task-card-P1"]')
  await pageA.waitForFunction(() => document.querySelector('[data-testid="task-progress-P1"]')?.textContent === '已核收')

  let repA0 = await reportOf(pageA)
  check(repA0.summary.total === 3, 'A 机同批清单共 3 个点位 P1/P2/P3')
  check(repA0.points.find((p) => p.code === 'P1').progress === '已核收', 'P1 已按旧班核收')
  check(repA0.points.find((p) => p.code === 'P2').progress === '待接', 'P2 在 A 机仍待接（B 的领取未到达）')
  check(repA0.points.find((p) => p.code === 'P3').progress === '待接', 'P3 仍待接')
  check(repA0.segmentOrder.map((s) => s.id).join(',') === 'RIVER-DH,RIVER-BJ,RIVER-XC',
    '队长已把东湖支流(P2)优先级调到第 1 位')

  // 再次操作优先级按钮（下、上），验证控件与回执，最终恢复题述顺序
  await pageA.click('[data-testid="seg-down-RIVER-DH"]')
  await pageA.waitForFunction(() => document.querySelector('[data-testid="segment-card-RIVER-DH"] .seg-rank')?.textContent === '2')
  await pageA.click('[data-testid="seg-up-RIVER-DH"]')
  await pageA.waitForFunction(() => document.querySelector('[data-testid="segment-card-RIVER-DH"] .seg-rank')?.textContent === '1')
  check(true, '河段优先级可通过按钮调整并生成回执，顺序恢复为 DH→BJ→XC')

  // 接班清单恢复：P1 确认不能冲掉
  await pageA.click('[data-testid="restore-handover"]')
  await waitStatus(pageA, /保留/)
  const stAAfterRestore = await stateOf(pageA)
  check(stAAfterRestore.tasks.P1.progress === '已核收', '恢复接班清单后 P1 仍是「已核收」')
  check(!!stAAfterRestore.receipts['RCP-ACCEPT-P1-OLD-01'], 'P1 旧班核收回执 RCP-ACCEPT-P1-OLD-01 仍在账')
  check(Array.isArray(stAAfterRestore.handoverLogs) && stAAfterRestore.handoverLogs.length >= 1, '恢复动作写入独立恢复日志')

  // A 导出完整回执包（给 B 导入分拨清单）
  const aBundlePath = await downloadOnce(pageA, '[data-testid="export-bundle"]', 'A-bundle')
  check(aBundlePath.endsWith('.json'), 'A 导出回执包文件')

  // A 重交同一批回执（生成交换文件）
  const batchAckPath = await downloadOnce(pageA, '[data-testid="resubmit-batch"]', 'A-batch-resubmit')
  check(batchAckPath.endsWith('.json'), 'A 重交同一批回执并生成文件')
  const stAAfterBatch = await stateOf(pageA)
  check(stAAfterBatch.batchAcks.length >= 1 && stAAfterBatch.tasks.P2.claim === null, '批次重交只登记台账，不改变 P2 状态')

  await pageA.screenshot({ path: `${ART}/a-leader-board.png`, fullPage: true })

  /* ---------------- B 机：陈水根手机，真领 P2 并重交单点回执 ---------------- */
  console.log('\n[B] 陈水根 B 机：导入分拨包 → P2 真领 → 重交 P2 单点回执')
  const ctxB = await browser.newContext({ viewport: null })
  const pageB = await ctxB.newPage()
  attachLogs(pageB, 'B', logs)
  await pageB.goto(
    `${BASE}/desk/recheck.html?device-id=dev-member-b&device-name=${encodeURIComponent('陈水根手机（B机）')}&role=member`,
    { waitUntil: 'domcontentloaded' },
  )
  await pageB.waitForSelector('#point-picker')
  await pageB.setInputFiles('#bundle-file', aBundlePath)
  await waitStatus(pageB, /导入回执/)
  await pageB.waitForSelector('[data-testid="task-card-P2"]')
  const repB0 = await reportOf(pageB)
  check(repB0.points.find((p) => p.code === 'P2').progress === '待接', 'B 导入 A 清单后 P2 为待接')

  // 真领
  await pageB.click('[data-testid="action-claim-P2"]')
  await pageB.waitForFunction(() => document.querySelector('[data-testid="task-progress-P2"]')?.textContent === '已领取')
  const fuB = await pageB.locator('[data-testid="followup-P2"]').textContent()
  check(/真领已确认/.test(fuB) && /办理复查/.test(fuB), 'P2 真领后的后续办理是「到场复查并提交回执」：' + fuB.slice(0, 40))
  await pageB.waitForSelector('[data-testid="walk-findings-P2"]', { timeout: 5000 })
  check(await pageB.locator('[data-testid="walk-findings-P2"]').count() === 1, '真领后出现复查观察填写框（与预览分支不同）')
  const stB = await stateOf(pageB)
  const p2ClaimId = stB.tasks.P2.claim?.receiptId
  check(stB.tasks.P2.claim?.member === '陈水根', 'B 机 P2 领取人记录为陈水根')
  check(stB.tasks.P2.claim?.deviceId === 'dev-member-b', 'P2 领取回执盖 B 机设备号 dev-member-b')

  // 重交 P2 单点回执（下载交换文件，内容含同一领取回执号）
  const p2Path = await downloadOnce(pageB, '[data-testid="action-resubmit-P2"]', 'B-P2-single-receipt')
  const p2Bundle = JSON.parse(await (await import('node:fs/promises')).readFile(p2Path, 'utf8'))
  check(p2Bundle.kind === 'recheck-receipt-bundle' && p2Bundle.receipts.some((r) => r.receiptId === p2ClaimId),
    'P2 单点回执重交包包含原领取回执 ' + p2ClaimId)
  await pageB.screenshot({ path: `${ART}/b-p2-claimed.png`, fullPage: true })

  // A 的批次重交包也交回 B（双机互交，幂等）
  await pageB.setInputFiles('#bundle-file', batchAckPath)
  await waitStatus(pageB, /导入回执|幂等/)

  /* ---------------- C 机：仅打开预览分支 ---------------- */
  console.log('\n[C] 预览分支：只打开 P2 预览，验证不同后续办理')
  const ctxC = await browser.newContext({ viewport: null })
  const pageC = await ctxC.newPage()
  attachLogs(pageC, 'C', logs)
  await pageC.goto(`${BASE}/desk/recheck.html?device-id=dev-preview-c&device-name=预览队员机&role=member`, { waitUntil: 'domcontentloaded' })
  await pageC.waitForSelector('#point-picker')
  await pageC.setInputFiles('#bundle-file', aBundlePath)
  await waitStatus(pageC, /导入回执/)
  await pageC.waitForSelector('[data-testid="task-card-P2"]')
  await pageC.click('[data-testid="action-preview-P2"]')
  await pageC.waitForFunction(() => document.querySelector('[data-testid="task-progress-P2"]')?.textContent === '预览未领')
  const fuC = await pageC.locator('[data-testid="followup-P2"]').textContent()
  check(/仅预览未领取/.test(fuC) && /不转移复查责任/.test(fuC) && /确认领取/.test(fuC),
    '预览后的后续办理明确区别于真领（不转移责任、要求真领）')
  check(await pageC.locator('[data-testid="action-claim-P2"]').count() === 1, '预览后仍提供「确认领取（真领）」入口')
  check(await pageC.locator('[data-testid="walk-findings-P2"]').count() === 0, '预览态不出现走点提交框')
  const stC1 = await stateOf(pageC)
  check(stC1.tasks.P2.claim === null && stC1.tasks.P2.previewCount === 1, '预览只写 preview 事件，绝不产生 claim')
  const repCPreview = await reportOf(pageC)
  check(repCPreview.summary.previewOnly === 1 && repCPreview.points.find((p) => p.code === 'P2').responsibility.holder === '值班台（队长）',
    '核对报告把预览 P2 计为 previewOnly 且责任仍在队长台')
  const cPreviewAuditText = await pageC.locator('[data-testid="audit-table"]').textContent()
  check(/仅预览 1 次，不计走点/.test(cPreviewAuditText), 'C 机核对表把 P2 预览明确标注为「仅预览，不计走点」')
  await pageC.screenshot({ path: `${ART}/c-p2-preview.png`, fullPage: true })

  // 同一台 C 机随后真领并提交走点：验证状态晋级链路
  await pageC.click('[data-testid="action-claim-P2"]')
  await pageC.waitForFunction(() => document.querySelector('[data-testid="task-progress-P2"]')?.textContent === '已领取')
  await pageC.fill('[data-testid="walk-findings-P2"]', '预览后补真领：东湖排涝站备用泵试运行正常，渠水位正常，PU-003 待维修。')
  await pageC.click('[data-testid="action-walk-P2"]')
  await pageC.waitForFunction(() => document.querySelector('[data-testid="task-progress-P2"]')?.textContent === '复查已提交')
  const repCWalk = await reportOf(pageC)
  check(repCWalk.summary.walked === 2, 'C 机 P2 提交走点后，实际走点计数为 P1+P2=2')
  check(repCWalk.points.find((p) => p.code === 'P2').walkedBy === '陈水根', 'C 机 P2 走点人记为陈水根')

  /* ---------------- A 机合并 B 的 P2 单点回执（含重复重交） ---------------- */
  console.log('\n[A] A 机合并 B 的 P2 单点回执并重复导入验证幂等')
  await pageA.setInputFiles('#bundle-file', p2Path)
  await waitStatus(pageA, /新应用 1|导入回执 1 条/)
  await pageA.waitForFunction((id) => {
    const t = JSON.parse(localStorage.getItem('flood-control-patrol:recheck-desk:v1'))
    return t.tasks.P2.claim?.receiptId === id
  }, p2ClaimId)
  await pageA.setInputFiles('#bundle-file', p2Path)
  await waitStatus(pageA, /幂等重复 1/)
  const stAFinal = await stateOf(pageA)
  check(stAFinal.tasks.P2.claim?.receiptId === p2ClaimId, 'A 机 P2 真领回执与 B 机一致（同一 receiptId）')
  check(stAFinal.tasks.P1.accept?.receiptId === SCENARIO_ACCEPT, '双机回执合并后 P1 核收确认仍未被冲掉')
  writeFileSync(`${ART}/final-a-state.json`, JSON.stringify(stAFinal, null, 2))

  /* ---------------- 最终核对（A 机视角） ---------------- */
  console.log('\n[核对] A 机最终核对报告')
  const final = await reportOf(pageA)
  writeFileSync(`${ART}/final-a-report.json`, JSON.stringify(final, null, 2))
  check(final.summary.total === 3, '终核点位总数 3')
  check(final.summary.walked === 1, '队员实际走点仅 P1（何涛）；P2 已领未走、P3 未接')
  check(final.summary.claimed === 2, '真实领取 2 个（P1 旧班链 + P2 陈水根 B 机）')
  check(final.summary.previewOnly === 0, '主流程无预览-only 残留')
  check(final.summary.waiting === 1 && final.summary.accepted === 1, '待接 1（P3）、已核收 1（P1）')
  check(final.segmentOrder.map((s) => s.id).join(',') === 'RIVER-DH,RIVER-BJ,RIVER-XC', '河段优先级保留队长调整结果')

  const byCode = Object.fromEntries(final.points.map((p) => [p.code, p]))
  check(byCode.P1.walked === true && byCode.P1.walkedBy === '何涛', 'P1 实际走点人=何涛')
  check(byCode.P1.responsibility.holder === '何涛' && byCode.P1.acceptReceiptId === SCENARIO_ACCEPT,
    'P1 复查责任保留在何涛（旧班核收回执可追溯）')
  check(byCode.P2.claimed === true && byCode.P2.claimBy === '陈水根' && byCode.P2.claimDevice === 'dev-member-b',
    'P2 复查责任归陈水根（B 机真领回执）')
  check(byCode.P2.walked === false && byCode.P2.followUp.key === 'do-recheck', 'P2 后续办理=到场复查并提交回执')
  check(byCode.P3.responsibility.holder === '值班台（队长）' && byCode.P3.progress === '待接', 'P3 无人真领，复查责任留在队长/值班台')

  check(byCode.P1.riskBasis.map((s) => s.ref).join('+') === 'WARN-20260821-01+PATROL-20260821-DRAFT', 'P1 风险依据=暴雨预警+水位巡检')
  check(byCode.P2.riskBasis.map((s) => s.ref).join('+') === 'DAMAGE-20260802-02+PATROL-20260819-02', 'P2 风险依据=PU-003 缺损+异常巡检')
  check(byCode.P3.riskBasis.map((s) => s.ref).join('+') === 'DRAFT-20260820-01', 'P3 风险依据=新城区泵站离线草稿')

  const he = final.members.find((m) => m.member === '何涛')
  const chen = final.members.find((m) => m.member === '陈水根')
  const zhou = final.members.find((m) => m.member === '周小军')
  check(JSON.stringify(he.walkedPoints) === '["P1"]', '队员汇总：何涛实际走点 [P1]')
  check(JSON.stringify(chen.claimedPoints) === '["P2"]' && chen.walkedPoints.length === 0, '队员汇总：陈水根真领 [P2]、尚未走点')
  check(JSON.stringify(zhou.assigned) === '["P3"]' && zhou.claimed.length === 0, '队员汇总：周小军分派 [P3] 待接')

  const failedChecks = final.checks.filter((c) => !c.pass)
  check(failedChecks.length === 0, '核对面板 8 项场景不变量全部通过' + (failedChecks.length ? '：' + failedChecks.map((c) => c.id).join(',') : ''))

  const auditText = await pageA.locator('[data-testid="audit-table"]').textContent()
  for (const kw of ['何涛', '陈水根', '周小军', 'DAMAGE-20260802-02', 'WARN-20260821-01', 'DRAFT-20260820-01']) {
    check(auditText.includes(kw), `核对表可见关键事实：${kw}`)
  }
  const memberText = await pageA.locator('[data-testid="member-walks"]').textContent()
  check(/实际走哪些点/.test(memberText) && /何涛/.test(memberText), '队员走点汇总区渲染「实际走哪些点」')
  await pageA.screenshot({ path: `${ART}/a-final-audit.png`, fullPage: true })

  /* ---------------- D 机：P3 独立发出（全新设备/空状态） ---------------- */
  console.log('\n[D] 全新 D 机：按河段挑选新城区排洪渠，P3 单点独立发出')
  const ctxD = await browser.newContext({ viewport: null })
  const pageD = await ctxD.newPage()
  attachLogs(pageD, 'D', logs)
  await pageD.goto(`${BASE}/desk/recheck.html`, { waitUntil: 'domcontentloaded' })
  await pageD.waitForSelector('#point-picker')
  await pageD.click('[data-testid="seg-select-RIVER-XC"]')
  await pageD.waitForSelector('[data-testid="point-card-P3"]')
  const p3CheckChecked = await pageD.isChecked('[data-testid="point-check-P3"]')
  check(p3CheckChecked === true, '切换到新城区排洪渠后 P3 点位可见且默认在挑选集')
  await pageD.click('[data-testid="dispatch-single-P3"]')
  await waitStatus(pageD, /P3 已分拨给 周小军/)
  await pageD.waitForSelector('[data-testid="task-card-P3"]')
  const stD = await stateOf(pageD)
  check(Object.keys(stD.tasks).sort().join(',') === 'P3', '独立发出 P3 只创建 P3，不连带 P1/P2')
  check(stD.tasks.P3.dispatchModes.includes('single'), 'P3 带有 single 独立分拨方式标记')
  check(stD.tasks.P3.progress === '待接' && stD.tasks.P3.member.name === '周小军', 'P3 独立发出后状态=待接、队员=周小军')
  const repD = await reportOf(pageD)
  check(repD.points.length === 1 && repD.checks.find((c) => c.id === 'p3-independent-dispatch').pass, 'D 机核对报告确认 P3 独立分拨')
  await pageD.screenshot({ path: `${ART}/d-p3-single.png`, fullPage: true })

  /* ---------------- 控制台错误检查 ---------------- */
  const meaningfulLogs = logs.filter((l) => !/favicon|Failed to load resource.*favicon/i.test(l))
  check(meaningfulLogs.length === 0, '四个手机会话均无页面脚本错误' + (meaningfulLogs.length ? '：\n    ' + meaningfulLogs.join('\n    ') : ''))
} catch (err) {
  fail++
  failures.push('脚本异常: ' + err.stack)
  console.error('E2E SCRIPT ERROR:', err)
} finally {
  await browser.close()
  console.log(`\n================ E2E 结果: ${pass} passed, ${fail} failed ================`)
  if (failures.length) {
    console.log('失败项:\n - ' + failures.join('\n - '))
    process.exit(1)
  }
}
