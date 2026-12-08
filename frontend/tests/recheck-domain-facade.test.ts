/**
 * 验证 src/domain/recheck.ts 门面与移动值班台核心是同一套实现，
 * 方便按本仓库「tests 从 ../src/domain/<模块> 导入」的约定编写用例。
 */
import { describe, expect, it } from 'vitest'
import * as recheck from '../src/domain/recheck'

describe('src/domain/recheck 门面', () => {
  it('导出核心领域 API', () => {
    for (const name of [
      'applyReceipt',
      'applyBundle',
      'buildScenarioState',
      'reconcile',
      'restoreHandover',
      'createHandoverSnapshot',
      'createRecheckStore',
      'createMemoryStorage',
      'taskView',
      'followUpFor',
      'STORAGE_KEY',
      'SCENARIO',
    ]) {
      expect((recheck as Record<string, unknown>)[name], `缺少导出 ${name}`).toBeDefined()
    }
    expect(recheck.STORAGE_KEY).toBe('flood-control-patrol:recheck-desk:v1')
  })

  it('通过门面构造的场景满足 P1 核收、P2/P3 待接与优先级调整', () => {
    const state = recheck.buildScenarioState()
    const report = recheck.reconcile(state)
    const byCode = Object.fromEntries(report.points.map((p) => [p.code, p]))
    expect(byCode.P1.progress).toBe('已核收')
    expect(byCode.P2.progress).toBe('待接')
    expect(byCode.P3.progress).toBe('待接')
    expect(report.segmentOrder.map((s) => s.id)).toEqual(['RIVER-DH', 'RIVER-BJ', 'RIVER-XC'])
    // 队长机初始视角下，唯一尚未满足的核对项是 P2 的另一部手机领取回执（尚未交换合并）；
    // 其余不变量（P1 确认保留、风险依据、优先级调整等）在初始场景即成立。
    const failed = report.checks.filter((c) => !c.pass).map((c) => c.id)
    expect(failed).toEqual(['p2-real-claim'])
  })
})
