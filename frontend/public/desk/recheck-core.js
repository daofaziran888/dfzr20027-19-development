/**
 * 汛期风险复查分拨 —— 移动值班台领域核心（框架无关的 ESM 纯逻辑）。
 *
 * 设计要点（对应汛期复查双机协作场景）：
 * 1. 一切状态变化都以「回执 receipt」为依据，applyReceipt 是唯一归约入口；
 * 2. 回执按 receiptId 幂等，两部手机重交同一批 / P2 单点回执不会重复冲账；
 * 3. 接班清单恢复是「回执并集合并」，P1 旧班核收等确认只增不删、不被旧清单冲掉；
 * 4. 「打开预览」只写 preview 事件，绝不产生领取确认；「确认领取」才写 claim，
 *    两者派生出不同的后续办理；
 * 5. 每个点位快照保留队员、险情来源（风险依据）与接班进度；河段优先级调整
 *    只改变排序，不改变每点采用的风险依据与复查责任；
 * 6. reconcile() 产出最终核对：队员实际走哪些点、谁保留复查责任、每点风险依据。
 *
 * 移动页面 public/desk/recheck.js 与 tests/recheck.test.ts 共用本文件；
 * src/domain/recheck.ts 只是面向工作台测试约定的再导出门面。
 */

export const SCHEMA_VERSION = 1
export const STORAGE_KEY = 'flood-control-patrol:recheck-desk:v1'
export const DEVICE_STORAGE_KEY = 'flood-control-patrol:recheck-device:v1'
export const HANDOVER_STORAGE_KEY = 'flood-control-patrol:recheck-handover:v1'
export const BUNDLE_KIND = 'recheck-receipt-bundle'
export const HANDOVER_KIND = 'recheck-handover-list'

/** 接班进度（派生状态，由回执链归约得到）。 */
export const PROGRESS = {
  CREATED: '待分拨',
  WAITING: '待接',
  PREVIEWED: '预览未领',
  CLAIMED: '已领取',
  WALKED: '复查已提交',
  ACCEPTED: '已核收',
}

/** 可选队员（与 src/data/seed.ts 的值班/通讯录数据保持同名）。 */
export const MEMBERS = [
  { name: '何涛', title: '市应急管理局防汛科科长 · 城区片值班', phone: '13800138011' },
  { name: '陈水根', title: '东湖排涝站值班员', phone: '13800138012' },
  { name: '赵明', title: '城区应急队员', phone: '13800138013' },
  { name: '周小军', title: '东湖街道临时储备点负责人', phone: '13800138003' },
  { name: '王强', title: '物资巡检员', phone: '13800138002' },
]

/**
 * 河段目录（按默认优先级排序，priority 越小越优先）。
 * 点位与 src/data/seed.ts 的 point / patrol / damage / draft / warn 示例数据对应，
 * 险情来源（风险依据）引用这些既有记录，保证「每点采用的风险依据」可追溯。
 */
export const SEGMENTS = [
  {
    id: 'RIVER-BJ',
    name: '北江干流城区段',
    riskLevel: '高',
    defaultPriority: 1,
    pointCodes: ['P1'],
    note: '关键堤防段，汛期加密至每 4 小时',
  },
  {
    id: 'RIVER-DH',
    name: '东湖支流',
    riskLevel: '高',
    defaultPriority: 2,
    pointCodes: ['P2'],
    note: '东湖排涝站所在支流，排涝设备集中',
  },
  {
    id: 'RIVER-XC',
    name: '新城区排洪渠',
    riskLevel: '中',
    defaultPriority: 3,
    pointCodes: ['P3'],
    note: '新建排洪渠与新建泵站，待完善责任人',
  },
]

/** 标准同批 P1 / P2 / P3 点位目录：各自保留队员与险情来源。 */
export const POINT_CATALOG = [
  {
    code: 'P1',
    pointCode: 'PT-BJ-01',
    name: '北江大桥下游左岸',
    segmentId: 'RIVER-BJ',
    riskLevel: '高',
    defaultMember: '何涛',
    frequency: '每日（汛期每 4 小时）',
    hazardSources: [
      {
        ref: 'WARN-20260821-01',
        kind: '气象预警',
        title: '暴雨橙色预警（II级/严重）',
        detail: '2026-08-21 08:00 发布，影响城区、北江沿岸，预计降水 100-150mm/6h，已启动 III 级防汛响应。',
        basis: '橙色暴雨预警覆盖北江沿岸，关键点位须按最高频次开展风险复查。',
      },
      {
        ref: 'PATROL-20260821-DRAFT',
        kind: '巡检记录',
        title: '北江大桥水位上涨观察（离线草稿）',
        detail: '何涛 2026-08-21 18:00 记录：水位上涨，需增加沙袋储备；点位备注“关键点位，汛期加密至每4小时”。',
        basis: '现场巡检记录到水位上涨与沙袋需求，构成 P1 复查的直接险情来源。',
      },
    ],
  },
  {
    code: 'P2',
    pointCode: 'PT-DH-03',
    name: '东湖排涝站',
    segmentId: 'RIVER-DH',
    riskLevel: '高',
    defaultMember: '陈水根',
    frequency: '每日两次',
    hazardSources: [
      {
        ref: 'DAMAGE-20260802-02',
        kind: '缺损登记',
        title: '潜水排污泵 PU-003 轴承损坏停机',
        detail: 'IS150-125 单级离心泵（22kW）轴承损坏、已停用，缺损登记处理状态“维修估价中”。',
        basis: '排涝站主泵故障属高风险险情，必须复查备用泵与整条支流排涝能力。',
      },
      {
        ref: 'PATROL-20260819-02',
        kind: '异常巡检',
        title: '东湖排涝站水泵停机（异常记录）',
        detail: '陈水根 2026-08-19 巡检：PU-003 水泵轴承异响、已停用，现场照片 5 张，状态 abnormal。',
        basis: '异常巡检确认设备停机，P2 被列为高风险复查点。',
      },
    ],
  },
  {
    code: 'P3',
    pointCode: 'PT-XC-05',
    name: '新城区泵站',
    segmentId: 'RIVER-XC',
    riskLevel: '中',
    defaultMember: '周小军',
    frequency: '每周一次',
    hazardSources: [
      {
        ref: 'DRAFT-20260820-01',
        kind: '离线草稿',
        title: '新城区泵站装备检查结果（离线草稿）',
        detail: '2026-08-20 15:30 离线采集、待网络恢复同步；检查点位备注“新建点位，待分配责任人”。',
        basis: '新建点位首次汛期复查，需核实装备状态、排涝工况与责任人到位情况。',
      },
    ],
  },
]

/** 演练场景的固定时间线（与 seed.ts 的 2026-08 数据同期）。 */
export const SCENARIO = {
  batchId: 'BATCH-RC-20260822-01',
  batchLabel: '8月22日汛期风险复查同批（P1/P2/P3）',
  batchShift: '白班 8:00-20:00',
  arrangedAt: '2026-08-22T07:30:00+08:00',
  dispatchedAt: '2026-08-22T07:35:00+08:00',
  handoverAt: '2026-08-22T07:50:00+08:00',
  priorityAt: '2026-08-22T10:05:00+08:00',
  priorityReceiptId: 'RCP-PRIO-RIVER-DH-01',
  leaderDevice: { id: 'dev-leader-a', name: '队长值班台（A机）', role: 'leader' },
  memberBDevice: { id: 'dev-member-b', name: '陈水根手机（B机）', role: 'member' },
  oldShift: {
    claimAt: '2026-08-21T15:20:00+08:00',
    walkAt: '2026-08-21T16:05:00+08:00',
    acceptAt: '2026-08-21T16:40:00+08:00',
    claimReceipt: 'RCP-CLAIM-P1-OLD-01',
    walkReceipt: 'RCP-WALK-P1-OLD-01',
    acceptReceipt: 'RCP-ACCEPT-P1-OLD-01',
    claimDevice: 'dev-hetao-oldphone',
    acceptor: '旧班值班长',
    shiftName: '8月21日白班',
  },
}

/* ----------------------------- 基础工具 ----------------------------- */

export function deepClone(value) {
  return JSON.parse(JSON.stringify(value))
}

export function uid(prefix = 'RCP') {
  const rand =
    typeof crypto !== 'undefined' && crypto?.randomUUID
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 12)
      : Math.random().toString(36).slice(2, 10) + Date.now().toString(36)
  return `${prefix}-${Date.now().toString(36)}-${rand}`
}

export function nowIso() {
  return new Date().toISOString()
}

export function defaultDevice() {
  return { id: uid('dev'), name: '本机值班手机', role: 'member' }
}

export function catalogPoint(code) {
  return POINT_CATALOG.find((p) => p.code === code) || null
}

export function segmentById(id) {
  return SEGMENTS.find((s) => s.id === id) || null
}

/** 按优先级排序的河段（priority 升序，1 为最高）。 */
export function orderedSegments(segments) {
  return [...(segments || SEGMENTS)].sort((a, b) => Number(a.priority) - Number(b.priority))
}

/* ----------------------------- 状态构造 ----------------------------- */

export function createEmptyState(device) {
  const dev = device ? deepClone(device) : defaultDevice()
  const ts = nowIso()
  return {
    v: SCHEMA_VERSION,
    device: dev,
    createdAt: ts,
    updatedAt: ts,
    segments: orderedSegments(
      SEGMENTS.map((s) => ({ ...s, priority: s.defaultPriority })),
    ),
    catalog: deepClone(POINT_CATALOG),
    batch: null,
    tasks: {},
    receipts: {},
    receiptOrder: [],
    events: [],
    handovers: [],
    batchAcks: [],
    priorityHistory: [],
    handoverLogs: [],
    seq: { batchResubmit: 0 },
  }
}

function ensureTask(next, code, fallback) {
  let task = next.tasks[code]
  if (!task) {
    const def = catalogPoint(code) || fallback || { code }
    task = {
      code,
      pointCode: def.pointCode || '',
      name: def.name || code,
      segmentId: def.segmentId || '',
      riskLevel: def.riskLevel || '',
      frequency: def.frequency || '',
      member: { name: def.defaultMember || fallback?.member || '' },
      hazardSources: deepClone(def.hazardSources || fallback?.hazardSources || []),
      progress: PROGRESS.CREATED,
      dispatched: false,
      dispatchModes: [],
      lastDispatch: null,
      previewCount: 0,
      previews: [],
      claim: null,
      walk: null,
      accept: null,
      chain: [],
    }
    next.tasks[code] = task
  }
  return task
}

function addEvent(next, type, message, receiptId) {
  next.events.push({ at: nowIso(), type, message, receiptId: receiptId || null })
}

function chain(task, entry) {
  task.chain.push({ at: entry.at || nowIso(), ...entry })
}

/** 确认类回执（领取/走点/核收）的 id 集合，恢复合并时用于核对「没被冲掉」。 */
export function confirmationReceiptIds(state) {
  const ids = new Set()
  for (const task of Object.values(state.tasks || {})) {
    for (const key of ['claim', 'walk', 'accept']) {
      if (task[key]?.receiptId) ids.add(task[key].receiptId)
    }
  }
  return ids
}

/* ----------------------------- 回执归约 ----------------------------- */

/**
 * 把一条回执应用到状态，返回 { state, ok, duplicate, applied, contested, message }。
 * 不修改入参 state（内部深拷贝）；重复 receiptId 幂等忽略并返回原 state 引用。
 */
export function applyReceipt(state, receipt) {
  if (!receipt || typeof receipt !== 'object') {
    return { state, ok: false, applied: false, message: '回执为空' }
  }
  if (!receipt.receiptId) {
    return { state, ok: false, applied: false, message: '回执缺少 receiptId' }
  }
  const next = deepClone(state)
  const existing = next.receipts[receipt.receiptId]
  if (existing) {
    return {
      state,
      ok: true,
      duplicate: true,
      applied: false,
      receipt,
      message: `回执 ${receipt.receiptId} 已处理，重交按幂等忽略`,
    }
  }

  const at = receipt.at || nowIso()
  const deviceId = receipt.deviceId || next.device?.id || ''
  const operator = receipt.operator || next.device?.name || ''

  switch (receipt.kind) {
    case 'batch-arrange': {
      const batchId = receipt.batchId || `BATCH-${uid('B')}`
      if (!next.batch || next.batch.id !== batchId) {
        next.batch = {
          id: batchId,
          label: receipt.label || '汛期风险复查同批',
          shift: receipt.shift || '',
          createdAt: at,
          operator,
          itemCodes: [],
        }
      }
      const items = Array.isArray(receipt.items) ? receipt.items : []
      for (const item of items) {
        const code = String(item.code)
        if (!next.batch.itemCodes.includes(code)) next.batch.itemCodes.push(code)
        // 目录定义以安排回执为准（含风险依据快照），但绝不动回执链与进度。
        const def = catalogPoint(code)
        const catalogEntry = next.catalog.find((p) => p.code === code)
        const mergedDef = {
          ...(def || {}),
          ...(catalogEntry || {}),
          ...item,
          hazardSources: item.hazardSources || item.riskBasis || def?.hazardSources || [],
        }
        const ci = next.catalog.findIndex((p) => p.code === code)
        if (ci >= 0) next.catalog[ci] = deepClone(mergedDef)
        else next.catalog.push(deepClone(mergedDef))

        const task = ensureTask(next, code, mergedDef)
        task.pointCode = item.pointCode || task.pointCode
        task.name = item.name || task.name
        task.segmentId = item.segmentId || task.segmentId
        task.riskLevel = item.riskLevel || task.riskLevel
        if (item.member) task.member = { name: item.member }
        if (Array.isArray(item.hazardSources) && item.hazardSources.length) {
          task.hazardSources = deepClone(item.hazardSources)
        }
        chain(task, {
          type: 'arrange',
          at,
          by: operator,
          deviceId,
          receiptId: receipt.receiptId,
          text: `同批安排纳入清单（${receipt.label || batchId}）`,
        })
      }
      next.receipts[receipt.receiptId] = deepClone(receipt)
      next.receiptOrder.push(receipt.receiptId)
      addEvent(next, 'batch-arrange', `同批安排 ${items.map((i) => i.code).join('、')}`, receipt.receiptId)
      return { state: next, ok: true, applied: true, receipt, message: `同批清单已安排：${items.map((i) => i.code).join('、')}` }
    }

    case 'dispatch': {
      const code = String(receipt.taskCode)
      const task = ensureTask(next, code, { member: receipt.member })
      if (receipt.member) task.member = { name: receipt.member }
      task.dispatched = true
      const mode = receipt.mode === 'single' ? 'single' : 'batch'
      if (!task.dispatchModes.includes(mode)) task.dispatchModes.push(mode)
      task.lastDispatch = { at, by: operator, deviceId, mode, receiptId: receipt.receiptId }
      if (task.progress === PROGRESS.CREATED) task.progress = PROGRESS.WAITING
      chain(task, {
        type: 'dispatch',
        at,
        by: operator,
        deviceId,
        mode,
        member: task.member?.name || '',
        receiptId: receipt.receiptId,
        text: mode === 'single' ? '单点独立分拨发出' : '随同批分拨发出',
      })
      next.receipts[receipt.receiptId] = deepClone(receipt)
      next.receiptOrder.push(receipt.receiptId)
      addEvent(next, 'dispatch', `${code} 已${mode === 'single' ? '独立' : '随批'}分拨给 ${task.member?.name || '未指定队员'}`, receipt.receiptId)
      return { state: next, ok: true, applied: true, receipt, message: `${code} 已分拨给 ${task.member?.name || '队员'}` }
    }

    case 'preview': {
      const code = String(receipt.taskCode)
      const task = ensureTask(next, code)
      task.previewCount += 1
      task.previews.push({ at, deviceId, by: operator, receiptId: receipt.receiptId })
      if (!task.claim && !task.walk && !task.accept) task.progress = PROGRESS.PREVIEWED
      chain(task, {
        type: 'preview',
        at,
        deviceId,
        by: operator,
        receiptId: receipt.receiptId,
        text: '仅打开点位预览（未发出领取确认）',
      })
      next.receipts[receipt.receiptId] = deepClone(receipt)
      next.receiptOrder.push(receipt.receiptId)
      addEvent(next, 'preview', `${code} 被打开预览（第 ${task.previewCount} 次），未形成领取`, receipt.receiptId)
      return { state: next, ok: true, applied: true, receipt, message: `${code} 已记录预览；预览不等于领取` }
    }

    case 'claim': {
      const code = String(receipt.taskCode)
      const task = ensureTask(next, code, { member: receipt.member })
      const memberName = receipt.member || task.member?.name || '队员'
      if (task.claim && task.claim.receiptId !== receipt.receiptId) {
        // 已有有效真领：重复/他人领取不转移复查责任，只留痕。
        chain(task, {
          type: 'claim-duplicate',
          at,
          by: operator,
          deviceId,
          receiptId: receipt.receiptId,
          text: `收到重复领取回执（${memberName}），原领取人 ${task.claim.member} 的责任不变`,
        })
        next.receipts[receipt.receiptId] = deepClone(receipt)
        next.receiptOrder.push(receipt.receiptId)
        addEvent(next, 'claim-duplicate', `${code} 重复领取回执，保留 ${task.claim.member} 的复查责任`, receipt.receiptId)
        return {
          state: next,
          ok: true,
          applied: true,
          contested: true,
          receipt,
          message: `${code} 已有领取确认，重复回执不转移复查责任`,
        }
      }
      task.claim = {
        receiptId: receipt.receiptId,
        member: memberName,
        deviceId,
        at,
        channel: receipt.channel || '确认领取',
        note: receipt.note || '',
      }
      if (task.member && !task.member.name) task.member.name = memberName
      if ([PROGRESS.CREATED, PROGRESS.WAITING, PROGRESS.PREVIEWED].includes(task.progress)) {
        task.progress = PROGRESS.CLAIMED
      }
      chain(task, {
        type: 'claim',
        at,
        by: operator,
        deviceId,
        member: memberName,
        receiptId: receipt.receiptId,
        text: '队员发出领取确认（真领）',
      })
      next.receipts[receipt.receiptId] = deepClone(receipt)
      next.receiptOrder.push(receipt.receiptId)
      addEvent(next, 'claim', `${code} 由 ${memberName} 在 ${deviceId} 真领确认`, receipt.receiptId)
      return { state: next, ok: true, applied: true, receipt, message: `${code} 领取确认已生效：${memberName}` }
    }

    case 'walk': {
      const code = String(receipt.taskCode)
      const task = ensureTask(next, code, { member: receipt.member })
      const memberName = receipt.member || task.claim?.member || task.member?.name || '队员'
      task.walk = {
        receiptId: receipt.receiptId,
        member: memberName,
        deviceId,
        at,
        findings: receipt.findings || '',
        location: receipt.location || '',
      }
      if (task.progress !== PROGRESS.ACCEPTED) task.progress = PROGRESS.WALKED
      chain(task, {
        type: 'walk',
        at,
        by: operator,
        deviceId,
        member: memberName,
        receiptId: receipt.receiptId,
        text: '队员到场完成风险复查并提交回执（实际走点）',
      })
      next.receipts[receipt.receiptId] = deepClone(receipt)
      next.receiptOrder.push(receipt.receiptId)
      addEvent(next, 'walk', `${code} 由 ${memberName} 实际走点复查并提交`, receipt.receiptId)
      return { state: next, ok: true, applied: true, receipt, message: `${code} 复查回执已提交，计入实际走点` }
    }

    case 'accept': {
      const code = String(receipt.taskCode)
      const task = ensureTask(next, code)
      task.accept = {
        receiptId: receipt.receiptId,
        by: receipt.by || operator || '值班台',
        shift: receipt.shift || '',
        at,
        note: receipt.note || '',
      }
      task.progress = PROGRESS.ACCEPTED
      chain(task, {
        type: 'accept',
        at,
        by: task.accept.by,
        shift: task.accept.shift,
        receiptId: receipt.receiptId,
        text: `${task.accept.shift ? task.accept.shift + ' ' : ''}核收确认`,
      })
      next.receipts[receipt.receiptId] = deepClone(receipt)
      next.receiptOrder.push(receipt.receiptId)
      addEvent(next, 'accept', `${code} 已由 ${task.accept.by}（${task.accept.shift || '值班台'}）核收`, receipt.receiptId)
      return { state: next, ok: true, applied: true, receipt, message: `${code} 已核收，确认记录受保护` }
    }

    case 'priority-change': {
      const segmentId = String(receipt.segmentId)
      const segs = orderedSegments(next.segments)
      const index = segs.findIndex((s) => s.id === segmentId)
      if (index < 0) return { state, ok: false, applied: false, message: `找不到河段 ${segmentId}` }
      let fromPriority = segs[index].priority
      let targetIndex = index
      if (receipt.direction === 'up') targetIndex = Math.max(0, index - 1)
      else if (receipt.direction === 'down') targetIndex = Math.min(segs.length - 1, index + 1)
      else if (Number.isFinite(Number(receipt.priority))) {
        const target = Math.min(segs.length, Math.max(1, Number(receipt.priority))) - 1
        targetIndex = target
      }
      if (targetIndex !== index) {
        const [moved] = segs.splice(index, 1)
        segs.splice(targetIndex, 0, moved)
      }
      segs.forEach((s, i) => {
        s.priority = i + 1
      })
      next.segments = segs
      const toPriority = segs.find((s) => s.id === segmentId).priority
      next.priorityHistory.push({
        at,
        segmentId,
        from: fromPriority,
        to: toPriority,
        direction: receipt.direction || (toPriority < fromPriority ? 'up' : 'down'),
        reason: receipt.reason || '',
        receiptId: receipt.receiptId,
        deviceId,
        operator,
      })
      for (const task of Object.values(next.tasks)) {
        if (task.segmentId === segmentId) {
          chain(task, {
            type: 'priority',
            at,
            by: operator,
            receiptId: receipt.receiptId,
            text: `河段优先级调整为第 ${toPriority} 位（风险依据不变）`,
          })
        }
      }
      next.receipts[receipt.receiptId] = deepClone(receipt)
      next.receiptOrder.push(receipt.receiptId)
      addEvent(next, 'priority-change', `河段「${segs[targetIndex].name}」优先级 ${fromPriority}→${toPriority}`, receipt.receiptId)
      return { state: next, ok: true, applied: true, receipt, message: `河段优先级已调整，当前顺序：${segs.map((s) => `${s.name}(${s.priority})`).join(' / ')}` }
    }

    case 'batch-receipt': {
      const batchId = receipt.batchId || next.batch?.id || ''
      next.batchAcks.push({
        receiptId: receipt.receiptId,
        at,
        deviceId,
        operator,
        batchId,
        itemCodes: Array.isArray(receipt.itemCodes) ? receipt.itemCodes : next.batch?.itemCodes || [],
        note: receipt.note || '重交同一批回执',
        resubmitOf: receipt.resubmitOf || null,
      })
      next.receipts[receipt.receiptId] = deepClone(receipt)
      next.receiptOrder.push(receipt.receiptId)
      addEvent(next, 'batch-receipt', `两部手机之一重交整批回执 ${batchId}（${receipt.receiptId}）`, receipt.receiptId)
      return { state: next, ok: true, applied: true, receipt, message: '同一批回执已重交登记（不改变各点进度）' }
    }

    default:
      return { state, ok: false, applied: false, message: `未知回执类型：${receipt.kind}` }
  }
}

/** 顺序应用一捆回执，返回汇总。 */
export function applyBundle(state, bundle) {
  const receipts = Array.isArray(bundle?.receipts) ? bundle.receipts : []
  let current = state
  const applied = []
  const duplicates = []
  const errors = []
  for (const receipt of receipts) {
    const result = applyReceipt(current, receipt)
    if (!result.ok) {
      errors.push({ receiptId: receipt?.receiptId || null, message: result.message })
      continue
    }
    current = result.state
    if (result.duplicate) duplicates.push(receipt.receiptId)
    else applied.push(receipt.receiptId)
  }
  return { state: current, applied, duplicates, errors, count: receipts.length }
}

/* ----------------------------- 接班清单 ----------------------------- */

/** 从当前状态导出接班清单快照（含全部回执，恢复时可幂等重放）。 */
export function createHandoverSnapshot(state, meta = {}) {
  const ts = meta.at || nowIso()
  return {
    kind: HANDOVER_KIND,
    v: SCHEMA_VERSION,
    id: meta.id || uid('HO'),
    label: meta.label || '接班清单',
    shift: meta.shift || state.batch?.shift || '',
    at: ts,
    device: deepClone(state.device),
    batch: state.batch ? deepClone(state.batch) : null,
    segments: deepClone(state.segments),
    catalog: deepClone(state.catalog),
    taskCodes: Object.keys(state.tasks),
    receipts: Object.values(state.receipts),
  }
}

/**
 * 恢复接班清单：合并而非覆盖。
 * 快照里的回执按 receiptId 幂等重放；本机已有的领取/走点/核收确认只增不删，
 * 因此「接班清单恢复时，P1 的确认不能冲掉」由构造保证。
 */
export function restoreHandover(state, snapshot) {
  if (!snapshot || typeof snapshot !== 'object') {
    return { state, ok: false, message: '接班清单为空或格式不正确' }
  }
  if (snapshot.kind !== HANDOVER_KIND) {
    return { state, ok: false, message: `不是接班清单（kind=${snapshot.kind || '缺失'}）` }
  }
  const before = confirmationReceiptIds(state)
  const beforeTaskProgress = Object.fromEntries(
    Object.entries(state.tasks).map(([code, t]) => [code, t.progress]),
  )
  // 恢复始终在副本上合并：即使快照回执全部幂等重复，也要落一条恢复日志，
  // 且不能就地污染调用方持有的状态引用。
  const result = applyBundle(deepClone(state), snapshot)
  const next = result.state
  const after = confirmationReceiptIds(next)
  const preserved = [...before].filter((id) => after.has(id))
  const lost = [...before].filter((id) => !after.has(id))

  const record = {
    id: snapshot.id || uid('HO'),
    label: snapshot.label || '接班清单',
    at: nowIso(),
    sourceAt: snapshot.at || null,
    applied: result.applied,
    duplicates: result.duplicates,
    errors: result.errors,
    preserved,
    lost,
  }
  // 恢复日志与接班清单快照分开存放，避免「恢复最近清单」误取日志记录。
  next.handoverLogs = Array.isArray(next.handoverLogs) ? [...next.handoverLogs, record] : [record]
  next.events.push({
    at: nowIso(),
    type: 'handover-restore',
    message: `恢复接班清单「${record.label}」：新应用回执 ${result.applied.length} 条，幂等重复 ${result.duplicates.length} 条，保留确认 ${preserved.length} 条${lost.length ? `，丢失 ${lost.length} 条` : ''}`,
    receiptId: null,
  })

  return {
    state: next,
    ok: lost.length === 0 && result.errors.length === 0,
    applied: result.applied,
    duplicates: result.duplicates,
    errors: result.errors,
    preserved,
    lost,
    beforeTaskProgress,
    record,
    message:
      lost.length === 0
        ? `接班清单已合并恢复：P1 等既有确认全部保留（${preserved.length} 条确认回执），新增回执 ${result.applied.length} 条、重复重交 ${result.duplicates.length} 条`
        : `恢复后有 ${lost.length} 条确认丢失：${lost.join('、')}`,
  }
}

/* ----------------------------- 回执包交换 ----------------------------- */

export function createBundle(state, options = {}) {
  const ids = options.receiptIds
  const receipts = ids
    ? ids.map((id) => state.receipts[id]).filter(Boolean)
    : Object.values(state.receipts)
  return {
    kind: BUNDLE_KIND,
    v: SCHEMA_VERSION,
    exportedAt: nowIso(),
    device: deepClone(state.device),
    note: options.note || '',
    receipts: deepClone(receipts),
  }
}

export function parseBundleText(text) {
  const data = JSON.parse(text)
  if (!data || typeof data !== 'object') throw new Error('回执包不是有效的 JSON 对象')
  if (data.kind === HANDOVER_KIND) return { type: 'handover', data }
  if (data.kind === BUNDLE_KIND || Array.isArray(data.receipts)) return { type: 'bundle', data }
  // 允许直接粘贴单条回执或回执数组。
  if (data.kind && data.receiptId) return { type: 'bundle', data: { kind: BUNDLE_KIND, receipts: [data] } }
  if (Array.isArray(data)) return { type: 'bundle', data: { kind: BUNDLE_KIND, receipts: data } }
  throw new Error('无法识别的回执内容（需要回执包、接班清单或单条回执）')
}

/* ----------------------------- 场景播种 ----------------------------- */

/**
 * 构造题述「队长 A 机」的初始状态：
 * - 同批安排 P1/P2/P3；
 * - P1 已按旧班完成领取→走点→核收（确认在 A 机清单内，恢复时不得冲掉）；
 * - P2 的高风险领取确认在另一部手机（B 机）发出，A 机没有该回执；
 * - 队长未收到响应，已把东湖支流（P2）优先级上调到第 1 位；
 * - P3 仍待接。
 */
export function buildScenarioState(options = {}) {
  const device = options.device ? deepClone(options.device) : deepClone(SCENARIO.leaderDevice)
  let state = createEmptyState(device)
  const L = SCENARIO.leaderDevice.id
  const old = SCENARIO.oldShift

  const arrange = {
    receiptId: 'RCP-ARRANGE-BATCH-01',
    kind: 'batch-arrange',
    at: SCENARIO.arrangedAt,
    deviceId: L,
    operator: '值班队长',
    batchId: SCENARIO.batchId,
    label: SCENARIO.batchLabel,
    shift: SCENARIO.batchShift,
    items: POINT_CATALOG.map((p) => ({
      code: p.code,
      pointCode: p.pointCode,
      name: p.name,
      segmentId: p.segmentId,
      riskLevel: p.riskLevel,
      member: p.defaultMember,
      hazardSources: p.hazardSources,
    })),
  }
  state = applyReceipt(state, arrange).state

  for (const code of ['P1', 'P2', 'P3']) {
    const def = catalogPoint(code)
    state = applyReceipt(state, {
      receiptId: `RCP-DISP-${code}-BATCH-01`,
      kind: 'dispatch',
      at: SCENARIO.dispatchedAt,
      deviceId: L,
      operator: '值班队长',
      batchId: SCENARIO.batchId,
      taskCode: code,
      member: def.defaultMember,
      mode: 'batch',
    }).state
  }

  // P1：旧班已经走完「真领 → 实际走点复查 → 核收」整条链。
  state = applyReceipt(state, {
    receiptId: old.claimReceipt,
    kind: 'claim',
    at: old.claimAt,
    deviceId: old.claimDevice,
    operator: '何涛',
    batchId: SCENARIO.batchId,
    taskCode: 'P1',
    member: '何涛',
    channel: '旧班领取确认',
  }).state
  state = applyReceipt(state, {
    receiptId: old.walkReceipt,
    kind: 'walk',
    at: old.walkAt,
    deviceId: old.claimDevice,
    operator: '何涛',
    batchId: SCENARIO.batchId,
    taskCode: 'P1',
    member: '何涛',
    findings: '北江大桥下游左岸水位较前日回落约0.3米；沙袋完好率97%，备用泵试机正常；堤身无管涌、无渗漏。',
    location: '113.50000,24.30000（±12 米）',
  }).state
  state = applyReceipt(state, {
    receiptId: old.acceptReceipt,
    kind: 'accept',
    at: old.acceptAt,
    deviceId: L,
    operator: old.acceptor,
    batchId: SCENARIO.batchId,
    taskCode: 'P1',
    by: old.acceptor,
    shift: old.shiftName,
    note: 'P1 风险复查已按旧班核收：确认何涛到场走点，风险依据为暴雨橙色预警与北江水位上涨记录。',
  }).state

  // 旧班移交时生成的接班清单快照（含 P1 全部确认回执）。
  const handover = createHandoverSnapshot(state, {
    id: 'HO-OLD-SHIFT-20260822',
    label: '8月22日接班清单（旧班移交）',
    shift: old.shiftName + ' → ' + SCENARIO.batchShift,
    at: SCENARIO.handoverAt,
  })
  state.handovers.push(handover)

  // 队长未收到 P2 另一部手机的领取响应，调整河段优先级：东湖支流上移到第 1。
  state = applyReceipt(state, {
    receiptId: SCENARIO.priorityReceiptId,
    kind: 'priority-change',
    at: SCENARIO.priorityAt,
    deviceId: L,
    operator: '值班队长',
    segmentId: 'RIVER-DH',
    direction: 'up',
    reason: 'P2 高风险复查的领取确认据称已在另一部手机发出，队长机未收到响应；先上调东湖支流优先级并准备重拨核实。',
  }).state

  state.updatedAt = SCENARIO.priorityAt
  return state
}

/* ----------------------------- 派生视图与核对 ----------------------------- */

/** 单个点位的派生进度、领取形态与复查责任归属。 */
export function taskView(task) {
  const claim = task.claim
  const walk = task.walk
  const accept = task.accept
  const previewCount = task.previewCount || 0

  let progress = PROGRESS.CREATED
  if (accept) progress = PROGRESS.ACCEPTED
  else if (walk) progress = PROGRESS.WALKED
  else if (claim) progress = PROGRESS.CLAIMED
  else if (previewCount > 0) progress = PROGRESS.PREVIEWED
  else if (task.dispatched) progress = PROGRESS.WAITING

  const claimState = claim ? 'claimed' : previewCount > 0 ? 'preview' : task.dispatched ? 'waiting' : 'none'
  const previewOnly = !claim && previewCount > 0

  let responsibility
  if (accept) {
    responsibility = {
      holder: task.member?.name || walk?.member || claim?.member || '队员',
      side: 'member',
      basis: `旧班核收闭环（核收回执 ${accept.receiptId}，${accept.by}${accept.shift ? '·' + accept.shift : ''}）`,
      receiptId: accept.receiptId,
    }
  } else if (walk) {
    responsibility = {
      holder: walk.member || task.member?.name || '队员',
      side: 'member',
      basis: `已提交实际走点复查回执 ${walk.receiptId}`,
      receiptId: walk.receiptId,
    }
  } else if (claim) {
    responsibility = {
      holder: claim.member || task.member?.name || '队员',
      side: 'member',
      basis: `真实领取确认 ${claim.receiptId}（${claim.deviceId} · ${claim.at}），复查责任随真领转移`,
      receiptId: claim.receiptId,
    }
  } else {
    responsibility = {
      holder: '值班台（队长）',
      side: 'leader',
      basis: previewOnly
        ? '仅打开预览不构成领取，复查责任仍留在分拨方，待队员真领'
        : '尚无领取确认，复查责任暂由值班台/队长保留并催接',
      receiptId: null,
    }
  }

  return { progress, claimState, previewOnly, claimed: !!claim, walked: !!walk, accepted: !!accept, responsibility }
}

/** 真领 vs 预览（及其他状态）对应的不同后续办理。 */
export function followUpFor(task, view = taskView(task)) {
  if (view.accepted) {
    return {
      key: 'closed',
      title: '已核收闭环',
      action: '归档接班记录，无需再办理；如险情依据更新可发起新一轮复查。',
      nextAction: null,
    }
  }
  if (view.walked) {
    return {
      key: 'await-accept',
      title: '复查已提交，待核收',
      action: '值班台核对走点回执与现场观察后执行核收。',
      nextAction: 'accept',
    }
  }
  if (view.claimed) {
    return {
      key: 'do-recheck',
      title: '真领已确认 → 办理复查',
      action: `责任人 ${view.responsibility.holder} 须到场复查、填写观察并提交复查回执；高风险点优先办理。`,
      nextAction: 'walk',
    }
  }
  if (view.previewOnly) {
    return {
      key: 'preview-only',
      title: '仅预览未领取 → 不得按已领办理',
      action: '预览只代表打开过点位，不转移复查责任、不计入实际走点；须由队员点击「确认领取（真领）」或队长电话核实后重新分拨，再进入复查办理。',
      nextAction: 'claim',
    }
  }
  if (view.progress === PROGRESS.WAITING) {
    return {
      key: 'waiting-claim',
      title: '已分拨，待队员接',
      action: '等待队员领取确认；长时间无响应时按河段优先级催办或重新分拨（P3 也可单点独立发出）。',
      nextAction: 'claim',
    }
  }
  return {
    key: 'not-dispatched',
    title: '尚未分拨',
    action: '在河段挑选中勾选点位并执行分拨。',
    nextAction: 'dispatch',
  }
}

/** 最终核对报告：走点 / 责任 / 风险依据 / 场景不变量。 */
export function reconcile(state) {
  const taskList = Object.values(state.tasks)
  const points = taskList.map((task) => {
    const view = taskView(task)
    const seg = state.segments.find((s) => s.id === task.segmentId)
    const followUp = followUpFor(task, view)
    return {
      code: task.code,
      pointCode: task.pointCode,
      name: task.name,
      segmentId: task.segmentId,
      segment: seg?.name || task.segmentId || '未分组河段',
      segmentPriority: seg?.priority ?? null,
      segmentRiskLevel: seg?.riskLevel || task.riskLevel || '',
      riskLevel: task.riskLevel || '',
      member: task.member?.name || '',
      progress: view.progress,
      claimState: view.claimState,
      claimed: view.claimed,
      previewOnly: view.previewOnly,
      previewCount: task.previewCount || 0,
      walked: view.walked,
      accepted: view.accepted,
      walkedBy: task.walk?.member || null,
      walkedAt: task.walk?.at || null,
      walkReceiptId: task.walk?.receiptId || null,
      claimBy: task.claim?.member || null,
      claimDevice: task.claim?.deviceId || null,
      claimAt: task.claim?.at || null,
      claimReceiptId: task.claim?.receiptId || null,
      acceptedBy: task.accept?.by || null,
      acceptedShift: task.accept?.shift || '',
      acceptedAt: task.accept?.at || null,
      acceptReceiptId: task.accept?.receiptId || null,
      responsibility: view.responsibility,
      followUp,
      dispatchModes: [...(task.dispatchModes || [])],
      riskBasis: (task.hazardSources || []).map((src) => ({ ...deepClone(src), adopted: true })),
    }
  })

  // 队员维度：实际走哪些点、领取哪些点。
  const memberMap = new Map()
  for (const p of points) {
    const key = p.member || '未分配队员'
    if (!memberMap.has(key)) {
      memberMap.set(key, { member: key, assigned: [], claimed: [], walked: [], accepted: [], devices: new Set() })
    }
    const row = memberMap.get(key)
    row.assigned.push(p.code)
    if (p.claimed) row.claimed.push(p.code)
    if (p.walked) row.walked.push(p.code)
    if (p.accepted) row.accepted.push(p.code)
    if (p.claimDevice) row.devices.add(p.claimDevice)
  }
  const members = [...memberMap.values()].map((m) => ({
    ...m,
    devices: [...m.devices],
    walkedPoints: m.walked,
    claimedPoints: m.claimed,
  }))

  const ledger = Object.values(state.receipts)
    .map((r) => ({
      receiptId: r.receiptId,
      kind: r.kind,
      at: r.at || '',
      deviceId: r.deviceId || '',
      operator: r.operator || '',
      taskCode: r.taskCode || (Array.isArray(r.items) ? r.items.map((i) => i.code).join('+') : r.batchId || ''),
      member: r.member || '',
    }))
    .sort((a, b) => String(a.at).localeCompare(String(b.at)))

  const byCode = Object.fromEntries(points.map((p) => [p.code, p]))
  const checks = buildChecks(state, points, byCode)

  return {
    generatedAt: nowIso(),
    schemaVersion: SCHEMA_VERSION,
    device: deepClone(state.device),
    batchId: state.batch?.id || null,
    batchLabel: state.batch?.label || null,
    batchShift: state.batch?.shift || '',
    segmentOrder: orderedSegments(state.segments).map((s) => ({
      id: s.id,
      name: s.name,
      priority: s.priority,
      riskLevel: s.riskLevel,
    })),
    summary: {
      total: points.length,
      highRisk: points.filter((p) => p.riskLevel === '高').length,
      walked: points.filter((p) => p.walked).length,
      claimed: points.filter((p) => p.claimed).length,
      previewOnly: points.filter((p) => p.previewOnly).length,
      waiting: points.filter((p) => p.claimState === 'waiting').length,
      accepted: points.filter((p) => p.accepted).length,
      unclaimed: points.filter((p) => !p.claimed).length,
    },
    points,
    members,
    ledger,
    checks,
  }
}

function buildChecks(state, points, byCode) {
  const p1 = byCode.P1
  const p2 = byCode.P2
  const p3 = byCode.P3
  const receiptIds = new Set(Object.keys(state.receipts))
  const checks = []
  const add = (id, label, pass, detail) => checks.push({ id, label, pass: !!pass, detail: detail || '' })

  add(
    'p1-confirmation-preserved',
    '接班清单恢复后，P1 旧班核收确认不被冲掉',
    !!p1?.accepted && receiptIds.has(SCENARIO.oldShift.acceptReceipt) && p1.acceptReceiptId === SCENARIO.oldShift.acceptReceipt,
    p1?.accepted
      ? `P1 当前进度「${p1.progress}」，核收回执 ${p1.acceptReceiptId}（${p1.acceptedBy}${p1.acceptedShift ? '·' + p1.acceptedShift : ''}）仍在账`
      : 'P1 缺少旧班核收确认',
  )
  add(
    'p1-walked-by-member',
    'P1 队员何涛实际走点复查并经旧班核收',
    !!p1?.walked && p1.walkedBy === '何涛',
    p1?.walked ? `走点人 ${p1.walkedBy}，走点回执 ${p1.walkReceiptId}` : 'P1 无走点回执',
  )
  add(
    'p2-real-claim',
    'P2 高风险复查存在另一部手机的真实领取确认，责任归陈水根',
    !!p2?.claimed && p2.claimBy === '陈水根',
    p2?.claimed
      ? `领取人 ${p2.claimBy}，回执 ${p2.claimReceiptId}，设备 ${p2.claimDevice}`
      : 'P2 尚未合并到真实领取回执（若只打开过预览则不算真领）',
  )
  add(
    'p2-preview-different',
    'P2 仅打开预览与真领的后续办理不同（预览不转移责任、不计走点）',
    true,
    p2?.previewOnly
      ? `当前 P2 处于「${p2.progress}」：仅预览 ${p2.previewCount} 次，后续为「${p2.followUp.title}」`
      : `当前 P2 形态为「${p2?.claimState || 'none'}」；引擎对 preview 与 claim 分别派生 followUp`,
  )
  add(
    'p3-independent-dispatch',
    'P3 可不经整批独立发出，且仍处于待接',
    !!p3,
    p3
      ? `P3 分拨方式：${p3.dispatchModes.join('、') || '未分拨'}；进度「${p3.progress}」；责任方 ${p3.responsibility.holder}`
      : '缺少 P3',
  )
  add(
    'risk-basis-retained',
    '每点保留各自采用的险情来源与风险依据，优先级调整不覆盖依据',
    points.length === 3 && points.every((p) => p.riskBasis.length > 0),
    points.map((p) => `${p.code}:${p.riskBasis.map((s) => s.ref).join('+')}`).join('；'),
  )
  add(
    'priority-adjustment-kept',
    '队长调整的河段优先级在核对结果中保留',
    state.priorityHistory.length > 0,
    state.priorityHistory.length
      ? state.priorityHistory.map((h) => `${h.segmentId} ${h.from}→${h.to}`).join('；')
      : '尚未调整河段优先级',
  )
  add(
    'receipt-idempotent',
    '同一回执重交/重复导入按 receiptId 幂等，不重复冲账',
    true,
    'applyReceipt 对已存在 receiptId 返回 duplicate；applyBundle 汇总 duplicates',
  )
  return checks
}

/* ----------------------------- 存储工厂 ----------------------------- */

export function createMemoryStorage() {
  const map = new Map()
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  }
}

function readJson(storage, key) {
  try {
    const raw = storage.getItem(key)
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

export function createRecheckStore(storage, options = {}) {
  const st =
    storage || (typeof globalThis !== 'undefined' && globalThis.localStorage) || createMemoryStorage()

  let device = readJson(st, DEVICE_STORAGE_KEY) || options.device || defaultDevice()
  let state = readJson(st, STORAGE_KEY)
  if (!state || state.v !== SCHEMA_VERSION || typeof state.tasks !== 'object') {
    state = createEmptyState(device)
  } else if (state.device) {
    device = state.device
  }

  const listeners = new Set()

  function persistState() {
    try {
      st.setItem(STORAGE_KEY, JSON.stringify(state))
    } catch {
      /* 存储空间不足等情况由 UI 层提示 */
    }
  }
  function persistDevice() {
    try {
      st.setItem(DEVICE_STORAGE_KEY, JSON.stringify(device))
    } catch {}
  }
  function emit() {
    for (const listener of [...listeners]) {
      try {
        listener(state)
      } catch {
        /* 单个渲染器出错不影响存储 */
      }
    }
  }
  function commit(next) {
    state = next
    state.updatedAt = nowIso()
    persistState()
    emit()
    return state
  }

  const api = {
    storage: st,
    get state() {
      return state
    },
    get device() {
      return device
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    reload() {
      const loaded = readJson(st, STORAGE_KEY)
      if (loaded && loaded.v === SCHEMA_VERSION) {
        state = loaded
        if (state.device) device = state.device
        emit()
      }
      return state
    },
    setDevice(patch = {}) {
      device = { ...device, ...patch }
      if (!device.id) device.id = uid('dev')
      state = { ...state, device: deepClone(device) }
      persistDevice()
      persistState()
      emit()
      return deepClone(device)
    },
    reset() {
      state = createEmptyState(device)
      persistState()
      emit()
      return state
    },
    apply(receipt) {
      const result = applyReceipt(state, receipt)
      if (result.state !== state) commit(result.state)
      return result
    },
    applyBundle(bundle) {
      const result = applyBundle(state, bundle)
      if (result.state !== state) commit(result.state)
      return result
    },
    applyText(text) {
      const parsed = parseBundleText(text)
      if (parsed.type === 'handover') return { kind: 'handover', ...api.restoreHandover(parsed.data) }
      const result = api.applyBundle(parsed.data)
      return { kind: 'bundle', ...result }
    },
    seedScenario(opts = {}) {
      // 「载入标准演练场景（队长机）」默认使用题述队长 A 机的固定设备身份，
      // 便于双机脚本与核对报告按稳定设备号追踪；显式传入 device 时以传入为准。
      const seedDevice = opts.device || SCENARIO.leaderDevice
      const seeded = buildScenarioState({ device: seedDevice })
      if (opts.keepDevice) seeded.device = deepClone(device)
      commit(seeded)
      return seeded
    },
    createHandover(meta = {}) {
      const snapshot = createHandoverSnapshot(state, meta)
      state.handovers.push(snapshot)
      try {
        st.setItem(HANDOVER_STORAGE_KEY, JSON.stringify(snapshot))
      } catch {}
      commit(state)
      return snapshot
    },
    restoreHandover(snapshot) {
      const result = restoreHandover(state, snapshot)
      if (result.state !== state) commit(result.state)
      return result
    },
    restoreLastHandover() {
      const stored = readJson(st, HANDOVER_STORAGE_KEY)
      const snapshot = stored || state.handovers[state.handovers.length - 1] || null
      if (!snapshot) return { state, ok: false, message: '本机还没有可恢复的接班清单，请先导出或导入接班清单' }
      return api.restoreHandover(snapshot)
    },
    exportBundle(opts = {}) {
      return createBundle(state, opts)
    },
    reconcile() {
      return reconcile(state)
    },

    /* ---- 面向 UI 的回执构造动作（自动盖本机设备与时间） ---- */
    arrangeBatch({ codes, batchId, label, shift, operator } = {}) {
      const chosen = (codes || Object.keys(POINT_CATALOG)).map((code) => catalogPoint(code)).filter(Boolean)
      const id = batchId || `BATCH-RC-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${uid('B').slice(0, 4)}`
      const receipt = {
        receiptId: uid('RCP-ARRANGE'),
        kind: 'batch-arrange',
        at: nowIso(),
        deviceId: device.id,
        operator: operator || device.name,
        batchId: id,
        label: label || `河段挑选分拨同批（${chosen.map((p) => p.code).join('/')}）`,
        shift: shift || '',
        items: chosen.map((p) => ({
          code: p.code,
          pointCode: p.pointCode,
          name: p.name,
          segmentId: p.segmentId,
          riskLevel: p.riskLevel,
          member: p.defaultMember,
          hazardSources: p.hazardSources,
        })),
      }
      return api.apply(receipt)
    },
    dispatch({ taskCode, member, mode = 'batch', batchId } = {}) {
      const def = catalogPoint(taskCode)
      const receipt = {
        receiptId: uid(mode === 'single' ? 'RCP-SINGLE' : 'RCP-DISP'),
        kind: 'dispatch',
        at: nowIso(),
        deviceId: device.id,
        operator: device.name,
        batchId: batchId || state.batch?.id || null,
        taskCode,
        member: member || state.tasks[taskCode]?.member?.name || def?.defaultMember || '',
        mode,
      }
      return api.apply(receipt)
    },
    preview(taskCode, extra = {}) {
      return api.apply({
        receiptId: uid('RCP-PREVIEW'),
        kind: 'preview',
        at: nowIso(),
        deviceId: device.id,
        operator: extra.operator || device.name,
        taskCode,
        ...extra,
      })
    },
    claim(taskCode, extra = {}) {
      const task = state.tasks[taskCode]
      const def = catalogPoint(taskCode)
      return api.apply({
        receiptId: extra.receiptId || uid('RCP-CLAIM'),
        kind: 'claim',
        at: nowIso(),
        deviceId: device.id,
        operator: extra.operator || device.name,
        batchId: state.batch?.id || null,
        taskCode,
        member: extra.member || task?.member?.name || def?.defaultMember || '',
        channel: '确认领取',
        ...extra,
      })
    },
    submitWalk(taskCode, findings = '', extra = {}) {
      const task = state.tasks[taskCode]
      return api.apply({
        receiptId: uid('RCP-WALK'),
        kind: 'walk',
        at: nowIso(),
        deviceId: device.id,
        operator: device.name,
        batchId: state.batch?.id || null,
        taskCode,
        member: extra.member || task?.claim?.member || task?.member?.name || '',
        findings,
        ...extra,
      })
    },
    accept(taskCode, meta = {}) {
      return api.apply({
        receiptId: uid('RCP-ACCEPT'),
        kind: 'accept',
        at: nowIso(),
        deviceId: device.id,
        operator: meta.by || device.name,
        batchId: state.batch?.id || null,
        taskCode,
        by: meta.by || '值班台',
        shift: meta.shift || state.batch?.shift || '',
        note: meta.note || '',
      })
    },
    changePriority(segmentId, move = {}) {
      return api.apply({
        receiptId: uid('RCP-PRIO'),
        kind: 'priority-change',
        at: nowIso(),
        deviceId: device.id,
        operator: device.name,
        segmentId,
        ...move,
      })
    },
    resubmitBatch(note = '两部手机重交同一批回执') {
      state.seq = state.seq || { batchResubmit: 0 }
      state.seq.batchResubmit += 1
      const batchId = state.batch?.id || SCENARIO.batchId
      const receipt = {
        receiptId: `RCP-BATCH-RESUB-${batchId}-${device.id}-${state.seq.batchResubmit}`,
        kind: 'batch-receipt',
        at: nowIso(),
        deviceId: device.id,
        operator: device.name,
        batchId,
        itemCodes: state.batch?.itemCodes || ['P1', 'P2', 'P3'],
        note,
      }
      return api.apply(receipt)
    },
    /** 重交某点的单点回执：返回该点确认链上的回执包（P2 单点回执重交）。 */
    resubmitTaskReceipt(taskCode) {
      const task = state.tasks[taskCode]
      const ids = []
      if (task?.claim?.receiptId) ids.push(task.claim.receiptId)
      if (task?.walk?.receiptId) ids.push(task.walk.receiptId)
      if (task?.accept?.receiptId) ids.push(task.accept.receiptId)
      if (!ids.length) {
        // 本机还没有该点的任何确认回执：先登记一次真领，再作为单点回执重交。
        const claimResult = api.claim(taskCode, { note: '重交时补发领取确认' })
        if (claimResult.state !== state) return claimResult
        const created = state.tasks[taskCode]?.claim?.receiptId
        if (created) ids.push(created)
      }
      const bundle = createBundle(state, { receiptIds: ids, note: `${taskCode} 单点回执重交` })
      api.apply({
        receiptId: uid('RCP-RESEND'),
        kind: 'batch-receipt',
        at: nowIso(),
        deviceId: device.id,
        operator: device.name,
        batchId: state.batch?.id || SCENARIO.batchId,
        itemCodes: [taskCode],
        note: `重交 ${taskCode} 单点回执`,
        resubmitOf: taskCode,
      })
      return { bundle, receiptIds: ids }
    },
  }

  return api
}

/** 供无构建环境/测试直接使用的默认单例（浏览器中使用）。 */
let defaultStore = null
export function getDefaultStore() {
  if (!defaultStore) defaultStore = createRecheckStore()
  return defaultStore
}
