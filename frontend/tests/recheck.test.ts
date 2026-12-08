/**
 * 风险复查分拨 —— 双机接班场景的领域逻辑测试。
 * 直接测试移动值班台共用的框架无关核心 public/desk/recheck-core.js，
 * 与 public/desk/recheck.js 页面运行的是同一套实现。
 */
import { describe, expect, it } from 'vitest'
import {
  SCENARIO,
  applyBundle,
  buildScenarioState,
  createHandoverSnapshot,
  createMemoryStorage,
  createRecheckStore,
  followUpFor,
  reconcile,
  restoreHandover,
  taskView,
} from '../public/desk/recheck-core.js'

function leaderStore() {
  const store = createRecheckStore(createMemoryStorage(), { device: SCENARIO.leaderDevice })
  store.seedScenario({ device: SCENARIO.leaderDevice })
  return store
}

function memberStore(device = SCENARIO.memberBDevice) {
  return createRecheckStore(createMemoryStorage(), { device })
}

describe('P1/P2/P3 同批场景初始态（队长 A 机视角）', () => {
  it('P1 已按旧班核收，保留队员何涛与完整确认链', () => {
    const store = leaderStore()
    const p1 = store.state.tasks.P1
    expect(p1.progress).toBe('已核收')
    expect(p1.claim?.member).toBe('何涛')
    expect(p1.walk?.member).toBe('何涛')
    expect(p1.accept?.receiptId).toBe(SCENARIO.oldShift.acceptReceipt)
    const view = taskView(p1)
    expect(view.responsibility.holder).toBe('何涛')
    expect(view.accepted).toBe(true)
  })

  it('P2 高风险复查在 A 机仍为待接（B 机领取确认未到达）', () => {
    const store = leaderStore()
    const p2 = store.state.tasks.P2
    expect(p2.claim).toBeNull()
    expect(p2.progress).toBe('待接')
    expect(taskView(p2).responsibility.holder).toBe('值班台（队长）')
    expect(p2.riskLevel).toBe('高')
    expect(p2.hazardSources.map((s) => s.ref)).toEqual([
      'DAMAGE-20260802-02',
      'PATROL-20260819-02',
    ])
  })

  it('队长未收到响应后已把东湖支流（P2）优先级调到第一位', () => {
    const store = leaderStore()
    const order = store.state.segments.map((s) => s.id)
    expect(order).toEqual(['RIVER-DH', 'RIVER-BJ', 'RIVER-XC'])
    expect(store.state.priorityHistory[0].segmentId).toBe('RIVER-DH')
  })

  it('P3 仍待接且保留新城区泵站的风险依据', () => {
    const store = leaderStore()
    const p3 = store.state.tasks.P3
    expect(p3.progress).toBe('待接')
    expect(p3.member.name).toBe('周小军')
    expect(p3.hazardSources[0].ref).toBe('DRAFT-20260820-01')
  })
})

describe('接班清单恢复：P1 的确认不能冲掉', () => {
  it('恢复本机旧班接班快照后 P1 核收确认仍在账', () => {
    const store = leaderStore()
    const result = store.restoreLastHandover()
    expect(result.ok).toBe(true)
    expect(result.preserved).toContain(SCENARIO.oldShift.acceptReceipt)
    expect(store.state.tasks.P1.progress).toBe('已核收')
  })

  it('即使导入一份早于 P1 核收、不含 P1 确认的旧清单，合并恢复也不丢确认', () => {
    const store = leaderStore()
    const stale = createHandoverSnapshot(buildScenarioState(), {
      id: 'HO-STALE',
      at: '2026-08-21T10:00:00+08:00',
    })
    stale.receipts = stale.receipts.filter((r) => !String(r.receiptId).includes('P1-OLD'))
    const result = restoreHandover(store.state, stale)
    expect(result.ok).toBe(true)
    expect(result.lost).toEqual([])
    expect(result.preserved).toContain(SCENARIO.oldShift.acceptReceipt)
    expect(result.state.tasks.P1.progress).toBe('已核收')
    expect(result.state.receipts[SCENARIO.oldShift.acceptReceipt]).toBeTruthy()
  })

  it('重复恢复同一清单按回执幂等，不产生重复任务链副作用', () => {
    const store = leaderStore()
    const first = store.restoreLastHandover()
    const chainLen = store.state.tasks.P1.chain.length
    const second = store.restoreLastHandover()
    expect(first.duplicates.length).toBeGreaterThan(0)
    expect(second.duplicates.length).toBeGreaterThan(0)
    // 全部回执均为已处理的同一批回执，幂等重放不向任务链追加重复节点
    expect(store.state.tasks.P1.chain.length).toBe(chainLen)
  })
})

describe('P2：真领与仅打开预览必须给出不同后续办理', () => {
  it('仅打开预览：不产生领取、责任不转移、后续要求真领', () => {
    const leader = leaderStore()
    const phoneB = memberStore()
    phoneB.applyBundle(leader.exportBundle())

    const preview = phoneB.preview('P2', { operator: '陈水根' })
    expect(preview.ok).toBe(true)
    const p2 = phoneB.state.tasks.P2
    expect(p2.claim).toBeNull()
    expect(p2.previewCount).toBe(1)
    const view = taskView(p2)
    expect(view.progress).toBe('预览未领')
    expect(view.previewOnly).toBe(true)
    expect(view.responsibility.holder).toBe('值班台（队长）')
    const followUp = followUpFor(p2, view)
    expect(followUp.key).toBe('preview-only')
    expect(followUp.nextAction).toBe('claim')
  })

  it('真实领取确认：写 claim、责任归陈水根、后续进入到场复查办理', () => {
    const leader = leaderStore()
    const phoneB = memberStore()
    phoneB.applyBundle(leader.exportBundle())

    const claim = phoneB.claim('P2', { member: '陈水根', receiptId: 'RCP-CLAIM-P2-B-001' })
    expect(claim.ok).toBe(true)
    const p2 = phoneB.state.tasks.P2
    expect(p2.claim?.receiptId).toBe('RCP-CLAIM-P2-B-001')
    expect(p2.claim?.deviceId).toBe('dev-member-b')
    const view = taskView(p2)
    expect(view.progress).toBe('已领取')
    expect(view.responsibility.holder).toBe('陈水根')
    expect(followUpFor(p2, view).key).toBe('do-recheck')
    expect(followUpFor(p2, view).nextAction).toBe('walk')
  })

  it('同一 P2 领取回执重交幂等；不同回执的重复领取不转移责任', () => {
    const phoneB = memberStore()
    phoneB.claim('P2', { member: '陈水根', receiptId: 'RCP-CLAIM-P2-B-001' })
    const again = phoneB.apply(phoneB.state.receipts['RCP-CLAIM-P2-B-001'])
    expect(again.duplicate).toBe(true)

    const other = phoneB.claim('P2', { member: '陈水根', receiptId: 'RCP-CLAIM-P2-B-002' })
    expect(other.contested).toBe(true)
    expect(phoneB.state.tasks.P2.claim.receiptId).toBe('RCP-CLAIM-P2-B-001')
  })
})

describe('P3 可独立发出', () => {
  it('全新状态只挑选 P3 也能单独分拨，且不创建 P1/P2', () => {
    const solo = createRecheckStore(createMemoryStorage())
    solo.arrangeBatch({ codes: ['P3'] })
    const result = solo.dispatch({ taskCode: 'P3', member: '周小军', mode: 'single' })
    expect(result.ok).toBe(true)
    expect(solo.state.tasks.P3.dispatchModes).toContain('single')
    expect(solo.state.tasks.P3.progress).toBe('待接')
    expect(solo.state.tasks.P1).toBeUndefined()
    expect(solo.state.tasks.P2).toBeUndefined()
  })
})

describe('两部手机分别重交同一批与 P2 单点回执后的核对', () => {
  function mergedEndState() {
    const leader = leaderStore()
    const phoneB = memberStore()
    phoneB.applyBundle(leader.exportBundle())

    // B 机：P2 真领，并重交 P2 单点回执包
    phoneB.claim('P2', { member: '陈水根', receiptId: 'RCP-CLAIM-P2-B-001' })
    const p2Resubmit = phoneB.resubmitTaskReceipt('P2')
    expect(p2Resubmit.bundle.receipts.some((r) => r.receiptId === 'RCP-CLAIM-P2-B-001')).toBe(true)

    // A 机：重交同一批回执
    const batchAck = leader.resubmitBatch()
    expect(batchAck.ok).toBe(true)

    // 交换合并：A 收 B 的 P2 单点回执；B 收 A 的批次重交回执
    const merged = leader.applyBundle(p2Resubmit.bundle)
    expect(merged.errors).toEqual([])
    expect(merged.applied).toContain('RCP-CLAIM-P2-B-001')
    const batchBundle = leader.exportBundle({ receiptIds: [batchAck.receipt.receiptId] })
    phoneB.applyBundle(batchBundle)

    // P2 包再次重交/导入：幂等
    const again = leader.applyBundle(p2Resubmit.bundle)
    expect(again.duplicates).toContain('RCP-CLAIM-P2-B-001')

    return { leader, phoneB }
  }

  it('核对队员实际走哪些点：只有何涛的 P1 实际走点', () => {
    const { leader } = mergedEndState()
    const report = reconcile(leader.state)
    expect(report.summary.walked).toBe(1)
    const p1 = report.points.find((p) => p.code === 'P1')
    const p2 = report.points.find((p) => p.code === 'P2')
    const p3 = report.points.find((p) => p.code === 'P3')
    expect(p1.walked).toBe(true)
    expect(p1.walkedBy).toBe('何涛')
    expect(p2.walked).toBe(false)
    expect(p3.walked).toBe(false)
    const he = report.members.find((m) => m.member === '何涛')
    const chen = report.members.find((m) => m.member === '陈水根')
    const zhou = report.members.find((m) => m.member === '周小军')
    expect(he.walkedPoints).toEqual(['P1'])
    expect(chen.claimedPoints).toEqual(['P2'])
    expect(chen.walkedPoints).toEqual([])
    expect(zhou.assigned).toEqual(['P3'])
    expect(zhou.claimed).toEqual([])
  })

  it('核对谁保留复查责任：P1 何涛（旧班核收）、P2 陈水根（B 机真领）、P3 队长台待接', () => {
    const { leader } = mergedEndState()
    const report = reconcile(leader.state)
    const byCode = Object.fromEntries(report.points.map((p) => [p.code, p]))
    expect(byCode.P1.responsibility.holder).toBe('何涛')
    expect(byCode.P1.acceptReceiptId).toBe(SCENARIO.oldShift.acceptReceipt)
    expect(byCode.P2.responsibility.holder).toBe('陈水根')
    expect(byCode.P2.claimDevice).toBe('dev-member-b')
    expect(byCode.P3.responsibility.holder).toBe('值班台（队长）')
    expect(byCode.P3.progress).toBe('待接')
  })

  it('核对每点采用的风险依据：来源引用不丢失、不被优先级调整覆盖', () => {
    const { leader } = mergedEndState()
    const report = reconcile(leader.state)
    const byCode = Object.fromEntries(report.points.map((p) => [p.code, p]))
    expect(byCode.P1.riskBasis.map((s) => s.ref)).toEqual([
      'WARN-20260821-01',
      'PATROL-20260821-DRAFT',
    ])
    expect(byCode.P2.riskBasis.map((s) => s.ref)).toEqual([
      'DAMAGE-20260802-02',
      'PATROL-20260819-02',
    ])
    expect(byCode.P3.riskBasis.map((s) => s.ref)).toEqual(['DRAFT-20260820-01'])
    // 优先级顺序保留队长调整结果
    expect(report.segmentOrder.map((s) => s.id)).toEqual(['RIVER-DH', 'RIVER-BJ', 'RIVER-XC'])
  })

  it('场景不变量检查项全部通过', () => {
    const { leader } = mergedEndState()
    const report = reconcile(leader.state)
    const failed = report.checks.filter((c) => !c.pass)
    expect(failed).toEqual([])
  })

  it('批次重交回执只登记台账，不重置任何点位进度', () => {
    const leader = leaderStore()
    const before = JSON.stringify(leader.state.tasks)
    leader.resubmitBatch()
    expect(JSON.stringify(leader.state.tasks)).toBe(before)
    expect(leader.state.batchAcks.length).toBe(1)
  })
})

describe('持久化与回执包', () => {
  it('状态写入 localStorage 键并可由新 store 实例读回', () => {
    const storage = createMemoryStorage()
    const a = createRecheckStore(storage, { device: SCENARIO.leaderDevice })
    a.seedScenario({ device: SCENARIO.leaderDevice })
    const b = createRecheckStore(storage)
    expect(b.state.tasks.P1.progress).toBe('已核收')
    expect(b.state.tasks.P2.claim).toBeNull()
    const raw = storage.getItem('flood-control-patrol:recheck-desk:v1')
    expect(raw).toContain('RCP-ACCEPT-P1-OLD-01')
  })

  it('applyBundle 能处理空包与错误回执', () => {
    const store = createRecheckStore(createMemoryStorage())
    const empty = applyBundle(store.state, { receipts: [] })
    expect(empty.applied).toEqual([])
    const bad = applyBundle(store.state, { receipts: [{ receiptId: 'X' }] })
    expect(bad.errors.length).toBe(1)
  })
})
