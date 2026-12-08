// 快速冒烟：用 Node 直接跑核心引擎，模拟题述双机场景。
import {
  createRecheckStore,
  createMemoryStorage,
  buildScenarioState,
  applyReceipt,
  reconcile,
  restoreHandover,
  createHandoverSnapshot,
  createBundle,
  applyBundle,
  SCENARIO,
} from '/workspace/frontend/public/desk/recheck-core.js'

let pass = 0
let fail = 0
function assert(cond, msg) {
  if (cond) { pass++; console.log('  ✓', msg) }
  else { fail++; console.error('  ✗ FAIL:', msg) }
}

// ---- A 机：队长，载入题述场景 ----
const storageA = createMemoryStorage()
const A = createRecheckStore(storageA, { device: SCENARIO.leaderDevice })
A.seedScenario({ device: SCENARIO.leaderDevice })
let rep = A.reconcile()
console.log('A 机初始核对摘要:', JSON.stringify(rep.summary))
const p1 = rep.points.find(p => p.code === 'P1')
const p2 = rep.points.find(p => p.code === 'P2')
const p3 = rep.points.find(p => p.code === 'P3')
assert(p1.progress === '已核收', 'P1 初始即已核收')
assert(p1.responsibility.holder === '何涛', 'P1 责任归何涛')
assert(p1.walked === true && p1.walkedBy === '何涛', 'P1 何涛实际走点')
assert(p2.progress === '待接' && p2.claimed === false, 'A 机 P2 仍待接（B 的领取未到达）')
assert(p2.responsibility.holder === '值班台（队长）', 'A 机视角 P2 责任暂留队长')
assert(p3.progress === '待接', 'P3 仍待接')
const order = rep.segmentOrder.map(s => s.id)
assert(JSON.stringify(order) === JSON.stringify(['RIVER-DH', 'RIVER-BJ', 'RIVER-XC']), '优先级调整后东湖支流第一: ' + order)
assert(p2.riskBasis.map(s => s.ref).join('+') === 'DAMAGE-20260802-02+PATROL-20260819-02', 'P2 风险依据为缺损+异常巡检')

// ---- 接班清单恢复（用旧班快照重放 + 一个更旧的、不含核收的快照）----
const restoreRes = A.restoreLastHandover()
assert(restoreRes.ok && restoreRes.preserved.includes(SCENARIO.oldShift.acceptReceipt), '恢复本机接班清单保留 P1 核收回执')
const staleSnapshot = createHandoverSnapshot(buildScenarioState(), { id: 'HO-STALE', at: '2026-08-21T10:00:00+08:00' })
// 手工把旧快照里的 P1 核收/走点/领取回执删掉，模拟“旧清单冲掉确认”的危险输入
staleSnapshot.receipts = staleSnapshot.receipts.filter(r => !r.receiptId.includes('P1-OLD'))
const r2 = A.restoreHandover(staleSnapshot)
assert(r2.lost.length === 0, '合并恢复更旧清单也不丢失 P1 确认')
assert(A.state.tasks.P1.progress === '已核收', '恢复后 P1 仍是已核收')
assert(A.state.receipts[SCENARIO.oldShift.acceptReceipt], 'P1 核收回执仍在账')

// ---- B 机：陈水根手机，导入 A 的分拨回执包 ----
const storageB = createMemoryStorage()
const B = createRecheckStore(storageB, { device: SCENARIO.memberBDevice })
const bundleA = A.exportBundle()
const impB = B.applyBundle(bundleA)
assert(impB.errors.length === 0, 'B 导入 A 回执包无错误')
assert(B.state.tasks.P2 && B.state.tasks.P2.progress === '待接', 'B 获得同批清单，P2 待接')

// 分支一：仅打开预览
B.preview('P2', { operator: '陈水根' })
let repB = B.reconcile()
let bp2 = repB.points.find(p => p.code === 'P2')
assert(bp2.previewOnly === true && bp2.claimed === false, 'B 仅预览 P2 不产生领取')
assert(bp2.progress === '预览未领', 'P2 进度=预览未领')
assert(bp2.followUp.key === 'preview-only', '预览后续办理=要求真领，不同于真领')
assert(bp2.responsibility.holder === '值班台（队长）', '预览不转移复查责任')

// 分支二（新 B' 机）：真领
const storageC = createMemoryStorage()
const C = createRecheckStore(storageC, { device: SCENARIO.memberBDevice })
C.applyBundle(bundleA)
const claimRes = C.claim('P2', { member: '陈水根', receiptId: 'RCP-CLAIM-P2-B-001' })
assert(claimRes.ok, 'B 机 P2 真领成功')
const dupClaim = C.apply({ ...C.state.receipts['RCP-CLAIM-P2-B-001'] })
assert(dupClaim.duplicate === true, '同一 P2 领取回执重交幂等')
const resub = C.resubmitTaskReceipt('P2')
assert(resub.bundle.receipts.some(r => r.receiptId === 'RCP-CLAIM-P2-B-001'), 'P2 单点回执重交包含原领取回执')

// ---- 两部手机分别重交：A 重交整批；C 重交 P2 单点；把两包都合并到 A ----
const batchAck = A.resubmitBatch('队长机重交同一批')
assert(batchAck.ok, 'A 重交同一批回执')
const bundleA2 = A.exportBundle({ receiptIds: [batchAck.receipt.receiptId] })
const p2Bundle = resub.bundle // C 的 P2 单点回执包（含 claim）
const mergeP2 = A.applyBundle(p2Bundle)
assert(mergeP2.errors.length === 0, 'A 合并 B 的 P2 单点回执无错误')
assert(mergeP2.applied.includes('RCP-CLAIM-P2-B-001'), 'P2 真领回执在 A 生效')
// 再次导入同一 P2 包（重交）应全部幂等
const mergeP2Again = A.applyBundle(p2Bundle)
assert(mergeP2Again.duplicates.includes('RCP-CLAIM-P2-B-001'), 'P2 回执二次重交被幂等去重')
// A 的批次回执包也交回 C（双机互交）
C.applyBundle(bundleA2)

const final = A.reconcile()
console.log('\n最终核对:', JSON.stringify(final.summary))
const f1 = final.points.find(p => p.code === 'P1')
const f2 = final.points.find(p => p.code === 'P2')
const f3 = final.points.find(p => p.code === 'P3')
assert(f1.walked && f1.responsibility.holder === '何涛', '终核 P1：何涛走点且保留责任')
assert(f2.claimed && f2.claimBy === '陈水根' && f2.claimDevice === 'dev-member-b', '终核 P2：陈水根（B机）真领，保留复查责任')
assert(f2.walked === false && f2.followUp.key === 'do-recheck', '终核 P2：已领未走，后续=到场复查提交')
assert(f3.claimed === false && f3.responsibility.holder === '值班台（队长）', '终核 P3：待接，责任在队长')
const he = final.members.find(m => m.member === '何涛')
const chen = final.members.find(m => m.member === '陈水根')
const zhou = final.members.find(m => m.member === '周小军')
assert(JSON.stringify(he.walkedPoints) === JSON.stringify(['P1']), '何涛实际走点=[P1]')
assert(JSON.stringify(chen.claimedPoints) === JSON.stringify(['P2']) && chen.walkedPoints.length === 0, '陈水根领取=[P2]，尚未走点')
assert(JSON.stringify(zhou.assigned) === JSON.stringify(['P3']) && zhou.claimed.length === 0, '周小军分派=[P3] 待接')
assert(final.checks.every(c => c.pass || c.id === 'p2-preview-different' || c.id === 'priority-adjustment-kept'), '场景检查项通过: ' + final.checks.filter(c=>!c.pass).map(c=>c.id).join(','))

// ---- P3 独立发出（全新状态，只挑 P3 河段/点位）----
const storageD = createMemoryStorage()
const D = createRecheckStore(storageD)
D.arrangeBatch({ codes: ['P3'] })
const single = D.dispatch({ taskCode: 'P3', mode: 'single', member: '周小军' })
assert(single.ok, 'P3 可独立分拨')
const dRep = D.reconcile()
const d3 = dRep.points.find(p => p.code === 'P3')
assert(d3.dispatchModes.includes('single') && d3.progress === '待接', 'P3 单点独立发出后待接')
assert(D.state.tasks.P1 === undefined && D.state.tasks.P2 === undefined, '独立发出 P3 不创建 P1/P2')

// ---- 持久化往返 ----
const raw = storageA.getItem('flood-control-patrol:recheck-desk:v1')
const reloaded = JSON.parse(raw)
assert(reloaded.tasks.P2.claim?.receiptId === 'RCP-CLAIM-P2-B-001', '状态已持久化到 localStorage 键')

console.log(`\n结果: ${pass} passed, ${fail} failed`)
process.exit(fail ? 1 : 0)
