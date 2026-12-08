/**
 * 风险复查分拨页面控制器（移动值班台 /desk/recheck.html）。
 * 业务规则全部在 ./recheck-core.js；本文件只负责渲染与事件绑定。
 */
import { $, notify } from './client.js'
import * as recheckCore from './recheck-core.js'
import {
  MEMBERS,
  PROGRESS,
  SEGMENTS,
  STORAGE_KEY,
  catalogPoint,
  createRecheckStore,
  followUpFor,
  taskView,
  uid,
} from './recheck-core.js'

const store = createRecheckStore()

/* ------------------------------ 小工具 ------------------------------ */

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function fmtTime(at) {
  if (!at) return ''
  const d = new Date(at)
  if (Number.isNaN(d.getTime())) return esc(at)
  return d.toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}

function downloadJson(filename, data) {
  const url = URL.createObjectURL(
    new Blob([typeof data === 'string' ? data : JSON.stringify(data, null, 2)], {
      type: 'application/json;charset=utf-8',
    }),
  )
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    let ok = false
    try {
      ok = document.execCommand('copy')
    } catch {
      ok = false
    }
    ta.remove()
    return ok
  }
}

function importSummary(res) {
  if (res.kind === 'handover') {
    return res.message || '接班清单已恢复'
  }
  const parts = [`导入回执 ${res.count ?? res.applied?.length ?? 0} 条`]
  if (res.applied?.length) parts.push(`新应用 ${res.applied.length}`)
  if (res.duplicates?.length) parts.push(`幂等重复 ${res.duplicates.length}`)
  if (res.errors?.length) parts.push(`错误 ${res.errors.length}`)
  return parts.join('，') + (res.errors?.length ? `：${res.errors[0].message}` : '')
}

/* ------------------------------ 界面状态 ------------------------------ */

const ui = {
  selectedSegment: null,
  checkedCodes: new Set(['P1', 'P2', 'P3']),
  memberOverrides: {},
  walkDrafts: {},
}

function memberFor(code) {
  return (
    ui.memberOverrides[code] ||
    store.state.tasks[code]?.member?.name ||
    catalogPoint(code)?.defaultMember ||
    MEMBERS[0].name
  )
}

function riskBadgeClass(level) {
  if (level === '高') return 'badge-risk-high'
  if (level === '中') return 'badge-risk-mid'
  return 'badge-risk-low'
}

/* ------------------------------ 设备身份 ------------------------------ */

function renderDevice(device) {
  $('device-name').textContent = device.name || '本机值班手机'
  $('device-id').textContent = `${device.id} · ${device.role === 'leader' ? '队长/值班台' : '队员手机'}`
}

$('device-toggle').addEventListener('click', () => {
  const panel = $('device-panel')
  const hidden = !panel.hidden
  panel.hidden = hidden
  $('device-toggle').setAttribute('aria-expanded', String(!hidden))
  if (!hidden) {
    $('device-name-input').value = store.device.name || ''
    $('device-role').value = store.device.role || 'member'
  }
})

$('device-save').addEventListener('click', () => {
  const name = $('device-name-input').value.trim() || '本机值班手机'
  const role = $('device-role').value
  store.setDevice({ name, role })
  notify(`设备身份已保存：${name}`)
})

$('device-reset-id').addEventListener('click', () => {
  store.setDevice({ id: uid('dev') })
  notify('已重新生成设备号（历史回执仍保留原设备号）')
})

/* ------------------------------ ① 河段与点位挑选 ------------------------------ */

function segmentCounts(state, segmentId) {
  const tasks = Object.values(state.tasks).filter((t) => t.segmentId === segmentId)
  return {
    total: tasks.length,
    accepted: tasks.filter((t) => t.accept).length,
    claimed: tasks.filter((t) => t.claim && !t.accept).length,
    waiting: tasks.filter((t) => !t.claim && !t.accept).length,
  }
}

function renderSegments(state) {
  if (!ui.selectedSegment || !state.segments.some((s) => s.id === ui.selectedSegment)) {
    ui.selectedSegment = state.segments[0]?.id || null
  }
  const host = $('segment-list')
  host.replaceChildren(
    ...state.segments.map((seg) => {
      const counts = segmentCounts(state, seg.id)
      const card = document.createElement('article')
      card.className = `segment-card${ui.selectedSegment === seg.id ? ' active' : ''}`
      card.dataset.segmentId = seg.id
      card.dataset.testid = `segment-card-${seg.id}`
      card.innerHTML = `
        <div class="seg-top">
          <span class="seg-rank" aria-label="优先级第 ${seg.priority} 位">${seg.priority}</span>
          <span class="seg-name">${esc(seg.name)}</span>
          <span class="badge ${riskBadgeClass(seg.riskLevel)}">${esc(seg.riskLevel)}风险河段</span>
        </div>
        <div class="seg-meta">${esc(seg.note || '')}</div>
        <div class="seg-counts">
          <span class="badge badge-progress">清单点位 ${counts.total || seg.pointCodes?.length || 0}</span>
          <span class="badge badge-progress p-已领取">已真领 ${counts.claimed}</span>
          <span class="badge badge-progress p-已核收">已核收 ${counts.accepted}</span>
          <span class="badge badge-progress p-待接">待接/预览 ${counts.waiting}</span>
        </div>
        <div class="seg-actions">
          <button class="mini-btn secondary" type="button" data-seg-action="select" data-testid="seg-select-${seg.id}">挑选本段点位</button>
          <button class="mini-btn" type="button" data-seg-action="up" data-testid="seg-up-${seg.id}">↑ 优先级提前</button>
          <button class="mini-btn secondary" type="button" data-seg-action="down" data-testid="seg-down-${seg.id}">↓ 优先级靠后</button>
        </div>`
      return card
    }),
  )
}

$('segment-list').addEventListener('click', (event) => {
  const btn = event.target.closest('button[data-seg-action]')
  if (!btn) return
  const card = event.target.closest('.segment-card')
  const segmentId = card?.dataset.segmentId
  if (!segmentId) return
  const action = btn.dataset.segAction
  try {
    if (action === 'select') {
      ui.selectedSegment = segmentId
      renderSegments(store.state)
      renderPicker(store.state)
      $('point-picker').scrollIntoView({ behavior: 'smooth', block: 'start' })
    } else {
      btn.disabled = true
      const result = store.changePriority(segmentId, {
        direction: action === 'up' ? 'up' : 'down',
        reason: '队长根据领取响应情况调整河段复查优先级',
      })
      notify(result.message)
    }
  } catch (err) {
    notify(err.message, true)
  }
})

function renderPicker(state) {
  const host = $('point-picker')
  const points = state.catalog.filter((p) => !ui.selectedSegment || p.segmentId === ui.selectedSegment)
  host.replaceChildren(
    ...points.map((def) => {
      const task = state.tasks[def.code]
      const checked = ui.checkedCodes.has(def.code)
      const currentMember = memberFor(def.code)
      const view = task ? taskView(task) : null
      const card = document.createElement('article')
      card.className = `point-card${checked ? ' selected' : ''}`
      card.dataset.pointCode = def.code
      card.dataset.testid = `point-card-${def.code}`
      const sourceItems = (def.hazardSources || [])
        .map(
          (s) => `<li>
            <span class="source-ref">${esc(s.ref)}</span> · ${esc(s.kind)}｜<strong>${esc(s.title)}</strong>
            <div>${esc(s.basis)}</div>
          </li>`,
        )
        .join('')
      const memberOptions = MEMBERS.map(
        (m) => `<option value="${esc(m.name)}"${m.name === currentMember ? ' selected' : ''}>${esc(m.name)}（${esc(m.title)}）</option>`,
      ).join('')
      card.innerHTML = `
        <div class="point-head">
          <div class="point-check-wrap">
            <input type="checkbox" class="point-check" id="check-${def.code}" data-task-code="${def.code}" ${checked ? 'checked' : ''} data-testid="point-check-${def.code}">
            <label for="check-${def.code}">挑选</label>
          </div>
          <div>
            <div class="point-title">
              <span class="point-code">${esc(def.code)}</span>${esc(def.name)}
              <span class="badge ${riskBadgeClass(def.riskLevel)}">${esc(def.riskLevel)}</span>
            </div>
            <div class="point-sub">${esc(def.pointCode)} · ${esc(segmentName(def.segmentId, state))} · ${esc(def.frequency || '')}</div>
          </div>
        </div>
        <div class="point-fields">
          <div class="point-assign">
            <label for="member-${def.code}"><span class="field-label">保留队员</span></label>
            <select id="member-${def.code}" class="member-select" data-task-code="${def.code}" data-testid="member-select-${def.code}">${memberOptions}</select>
            <button class="mini-btn" type="button" data-point-action="dispatch-single" data-task-code="${def.code}" data-testid="dispatch-single-${def.code}">独立发出该点</button>
          </div>
          <div>
            <span class="field-label">险情来源 / 风险依据</span>
            <ul class="source-list" data-testid="sources-${def.code}">${sourceItems || '<li>未登记险情来源</li>'}</ul>
          </div>
          <div>
            <span class="field-label">接班进度</span>
            <span class="badge badge-progress p-${view?.progress || PROGRESS.CREATED}" data-testid="picker-progress-${def.code}">${view?.progress || PROGRESS.CREATED}</span>
          </div>
        </div>`
      return card
    }),
  )
  syncCheckAll()
}

function segmentName(id, state = store.state) {
  return state.segments.find((s) => s.id === id)?.name || SEGMENTS.find((s) => s.id === id)?.name || id
}

$('point-picker').addEventListener('change', (event) => {
  const check = event.target.closest('input.point-check')
  if (check) {
    const code = check.dataset.taskCode
    if (check.checked) ui.checkedCodes.add(code)
    else ui.checkedCodes.delete(code)
    check.closest('.point-card')?.classList.toggle('selected', check.checked)
    syncCheckAll()
    return
  }
  const select = event.target.closest('select.member-select')
  if (select) {
    ui.memberOverrides[select.dataset.taskCode] = select.value
    notify(`已将 ${select.dataset.taskCode} 的复查队员改为 ${select.value}（分拨时写入）`)
  }
})

$('point-picker').addEventListener('click', (event) => {
  const btn = event.target.closest('button[data-point-action="dispatch-single"]')
  if (!btn) return
  const code = btn.dataset.taskCode
  try {
    dispatchOne(code)
  } catch (err) {
    notify(err.message, true)
  }
})

function syncCheckAll() {
  const visible = [...document.querySelectorAll('#point-picker input.point-check')]
  const all = $('check-all')
  all.checked = visible.length > 0 && visible.every((c) => c.checked)
  all.indeterminate = !all.checked && visible.some((c) => c.checked)
}

$('check-all').addEventListener('change', (event) => {
  const checked = event.target.checked
  document.querySelectorAll('#point-picker input.point-check').forEach((c) => {
    c.checked = checked
    const code = c.dataset.taskCode
    if (checked) ui.checkedCodes.add(code)
    else ui.checkedCodes.delete(code)
    c.closest('.point-card')?.classList.toggle('selected', checked)
  })
})

function ensureBatchFor(codes) {
  const state = store.state
  if (!state.batch) {
    store.arrangeBatch({ codes })
    return
  }
  const missing = codes.filter((c) => !state.tasks[c])
  if (missing.length) {
    store.arrangeBatch({ codes: missing, batchId: state.batch.id, label: state.batch.label, shift: state.batch.shift })
  }
}

function dispatchOne(code) {
  ensureBatchFor([code])
  const member = memberFor(code)
  const result = store.dispatch({ taskCode: code, member, mode: 'single', batchId: store.state.batch?.id })
  notify(result.message)
}

$('dispatch-selected').addEventListener('click', () => {
  try {
    const codes = [...ui.checkedCodes].filter((c) => catalogPoint(c))
    if (!codes.length) throw new Error('请先勾选至少一个点位')
    ensureBatchFor(codes)
    for (const code of codes) {
      store.dispatch({ taskCode: code, member: memberFor(code), mode: 'batch', batchId: store.state.batch?.id })
    }
    notify(`已按河段挑选分拨 ${codes.join('、')}；各点队员、险情来源与接班进度均已保留`)
  } catch (err) {
    notify(err.message, true)
  }
})

$('seed-scenario').addEventListener('click', () => {
  try {
    store.seedScenario()
    ui.selectedSegment = 'RIVER-DH'
    ui.checkedCodes = new Set(['P1', 'P2', 'P3'])
    ui.memberOverrides = {}
    notify('已载入题述场景：P1 旧班已核收、P2 待另一部手机领取回执、队长已上调东湖支流优先级、P3 待接')
  } catch (err) {
    notify('场景载入失败：' + err.message, true)
  }
})

$('reset-all').addEventListener('click', () => {
  if (!window.confirm('确定清空本机风险复查数据？（不影响其他模块与现场观察记录）')) return
  store.reset()
  ui.checkedCodes = new Set(['P1', 'P2', 'P3'])
  ui.memberOverrides = {}
  ui.walkDrafts = {}
  notify('本机复查数据已清空，可重新挑选河段分拨或载入标准场景')
})

/* ------------------------------ ② 清单与回执交换 ------------------------------ */

function renderBatchMeta(state) {
  const host = $('batch-meta')
  if (!state.batch) {
    host.textContent = '尚未安排同批清单。可在上方按河段挑选点位后「分拨选中」，或一键载入 P1/P2/P3 标准演练场景。'
    return
  }
  const b = state.batch
  host.innerHTML = `
    <div><strong>批次：</strong>${esc(b.label || b.id)} <span class="hint">（${esc(b.id)}${b.shift ? ' · ' + esc(b.shift) : ''}）</span></div>
    <div><strong>同批点位：</strong>${b.itemCodes.map((c) => `<span class="point-code">${esc(c)}</span>`).join(' ')}　<strong>本机设备：</strong>${esc(state.device.name)}（${esc(state.device.id)}）</div>`
}

function sourceListHtml(sources, testidPrefix) {
  if (!sources?.length) return '<ul class="source-list"><li>未登记险情来源</li></ul>'
  return `<ul class="source-list"${testidPrefix ? ` data-testid="${testidPrefix}"` : ''}>` +
    sources
      .map(
        (s) => `<li>
          <span class="source-ref">${esc(s.ref)}</span> · ${esc(s.kind)}｜<strong>${esc(s.title)}</strong>
          <div class="point-sub">${esc(s.detail || '')}</div>
          <div>${esc(s.basis)}</div>
        </li>`,
      )
      .join('') +
    '</ul>'
}

function renderTasks(state) {
  const host = $('task-list')
  const codes = state.catalog.map((p) => p.code).filter((code) => state.tasks[code])
  if (!codes.length) {
    host.innerHTML = '<p class="hint">清单还是空的：先在上方选择河段与点位并分拨，或点击「载入 P1/P2/P3 标准演练场景」。</p>'
    return
  }
  host.replaceChildren(...codes.map((code) => taskCard(state, code)))
}

function taskCard(state, code) {
  const task = state.tasks[code]
  const view = taskView(task)
  const followUp = followUpFor(task, view)
  const seg = state.segments.find((s) => s.id === task.segmentId)
  const cardClass =
    view.progress === PROGRESS.ACCEPTED
      ? 'is-accepted'
      : view.claimed
        ? 'is-claimed'
        : view.previewOnly
          ? 'is-preview'
          : ''
  const card = document.createElement('article')
  card.className = `task-card ${cardClass}`
  card.id = `card-${code}`
  card.dataset.taskId = code
  card.dataset.testid = `task-card-${code}`
  card.dataset.progress = view.progress

  const chainHtml = task.chain
    .map((entry) => {
      const meta = [entry.by ? `操作人 ${entry.by}` : '', entry.deviceId ? `设备 ${entry.deviceId}` : '', entry.receiptId ? entry.receiptId : '']
        .filter(Boolean)
        .map(esc)
        .join(' · ')
      return `<li class="chain-${esc(entry.type)}">
        <span class="chain-text">${esc(entry.text || entry.type)}</span>
        <span class="chain-meta">${fmtTime(entry.at)}${meta ? ' · ' + meta : ''}</span>
      </li>`
    })
    .join('')

  let actions = ''
  if (!view.accepted) {
    actions += `<button class="btn-outline" type="button" data-task-action="preview" data-task-code="${code}" data-testid="action-preview-${code}">打开预览（仅查看，不领取）</button>`
    if (!view.claimed) {
      actions += `<button type="button" data-task-action="claim" data-task-code="${code}" data-testid="action-claim-${code}">确认领取（真领）</button>`
    }
    if (view.claimed && !view.walked) {
      actions += `<button class="btn-outline" type="button" data-task-action="resubmit-receipt" data-task-code="${code}" data-testid="action-resubmit-${code}">重交 ${code} 单点回执</button>`
    }
    if (view.walked) {
      actions += `<button class="btn-outline" type="button" data-task-action="accept" data-task-code="${code}" data-testid="action-accept-${code}">值班台核收</button>`
    }
  }

  const walkForm =
    view.claimed && !view.walked && !view.accepted
      ? `<div class="walk-form">
          <textarea id="walk-findings-${code}" data-testid="walk-findings-${code}" maxlength="2000" placeholder="填写现场复查观察：水位、堤防、水泵/排涝工况、处置情况…">${esc(ui.walkDrafts[code] || '')}</textarea>
          <button type="button" class="btn-warn" data-task-action="walk-submit" data-task-code="${code}" data-testid="action-walk-${code}">提交复查回执（实际走点）</button>
        </div>`
      : ''

  const claimLine = view.claimed
    ? `<dd data-testid="task-member-${code}">${esc(task.claim.member)}<div class="point-sub">真领回执 ${esc(task.claim.receiptId)} · 设备 ${esc(task.claim.deviceId)} · ${fmtTime(task.claim.at)}</div></dd>`
    : `<dd data-testid="task-member-${code}">${esc(task.member?.name || '未分配')}${view.previewOnly ? `<div class="point-sub">已有 ${task.previewCount} 次预览，尚无真领</div>` : ''}</dd>`

  card.innerHTML = `
    <div class="task-head">
      <span class="task-code">${esc(code)}</span>
      <span class="task-name">${esc(task.name)}</span>
      <span class="badge ${riskBadgeClass(task.riskLevel)}">${esc(task.riskLevel || '一般')}风险</span>
      <span class="spacer"></span>
      <span class="badge badge-progress p-${view.progress}" data-testid="task-progress-${code}">${view.progress}</span>
    </div>
    <dl class="task-facts">
      <div class="task-fact"><dt>点位编号</dt><dd>${esc(task.pointCode)}</dd></div>
      <div class="task-fact"><dt>所属河段</dt><dd>${esc(seg?.name || task.segmentId || '—')}${seg ? `（优先级第 ${seg.priority} 位）` : ''}</dd></div>
      <div class="task-fact"><dt>保留队员</dt>${claimLine}</div>
      <div class="task-fact"><dt>险情来源</dt><dd data-testid="task-sources-${code}">${sourceListHtml(task.hazardSources)}</dd></div>
    </dl>
    <ol class="chain" data-testid="task-chain-${code}">${chainHtml}</ol>
    <div class="followup-banner kind-${followUp.key}" data-testid="followup-${code}">
      <strong>${esc(followUp.title)}</strong>
      <span>${esc(followUp.action)}</span>
    </div>
    ${walkForm}
    <div class="task-actions">${actions}
      ${view.accepted ? `<span class="protected-note" data-testid="protected-${code}">✓ 已按${esc(task.accept.shift || '值班台')}核收（${esc(task.accept.receiptId)}）；接班清单恢复时该确认不会被冲掉。</span>` : ''}
    </div>`
  return card
}

$('task-list').addEventListener('input', (event) => {
  const ta = event.target.closest('textarea[data-testid^="walk-findings-"]')
  if (ta) {
    const code = ta.dataset.testid.replace('walk-findings-', '')
    ui.walkDrafts[code] = ta.value
  }
})

$('task-list').addEventListener('click', async (event) => {
  const btn = event.target.closest('button[data-task-action]')
  if (!btn) return
  const code = btn.dataset.taskCode
  const action = btn.dataset.taskAction
  btn.disabled = true
  try {
    if (action === 'preview') {
      const r = store.preview(code)
      notify(r.message)
    } else if (action === 'claim') {
      const r = store.claim(code, { member: memberFor(code) })
      notify(r.message)
    } else if (action === 'walk-submit') {
      const findings = ui.walkDrafts[code] || $(`walk-findings-${code}`)?.value || ''
      if (!findings.trim()) throw new Error('请先填写现场复查观察，再提交走点回执')
      const r = store.submitWalk(code, findings.trim(), { member: store.state.tasks[code]?.claim?.member || memberFor(code) })
      ui.walkDrafts[code] = ''
      notify(r.message)
    } else if (action === 'accept') {
      const r = store.accept(code, { by: '值班台', note: '队长/值班台核对回执后核收' })
      notify(r.message)
    } else if (action === 'resubmit-receipt') {
      const { bundle, receiptIds } = store.resubmitTaskReceipt(code)
      downloadJson(`P${code.replace(/^P/, '')}-单点回执重交-${Date.now()}.json`, bundle)
      notify(`${code} 单点回执已重交（${receiptIds.join('、') || '已补领'}）并生成交换文件`)
    }
  } catch (err) {
    notify(err.message, true)
  } finally {
    btn.disabled = false
  }
})

$('restore-handover').addEventListener('click', () => {
  try {
    const r = store.restoreLastHandover()
    notify(r.message, !r.ok)
  } catch (err) {
    notify('恢复接班清单失败：' + err.message, true)
  }
})

$('export-handover').addEventListener('click', () => {
  const snapshot = store.createHandover({ label: '接班清单（移动值班台导出）' })
  downloadJson(`接班清单-${snapshot.id}-${Date.now()}.json`, snapshot)
  notify('接班清单已导出（含全部确认回执，可在另一部手机恢复合并）')
})

$('resubmit-batch').addEventListener('click', () => {
  const r = store.resubmitBatch()
  const bundle = store.exportBundle({ receiptIds: [r.receipt.receiptId], note: '同一批回执重交' })
  downloadJson(`同一批回执重交-${store.state.batch?.id || 'BATCH'}-${Date.now()}.json`, bundle)
  notify(r.message)
})

$('export-bundle').addEventListener('click', () => {
  const bundle = store.exportBundle()
  downloadJson(`recheck-回执包-${store.device.id}-${Date.now()}.json`, bundle)
  notify(`已导出本机 ${Object.keys(store.state.receipts).length} 条回执，可在另一部手机导入`)
})

$('import-bundle-btn').addEventListener('click', () => $('bundle-file').click())
$('bundle-file').addEventListener('change', async (event) => {
  const file = event.target.files?.[0]
  if (!file) return
  try {
    const text = await file.text()
    const res = store.applyText(text)
    notify(importSummary(res), res.errors?.length > 0)
  } catch (err) {
    notify('导入失败：' + err.message, true)
  } finally {
    event.target.value = ''
  }
})

$('import-paste').addEventListener('click', () => {
  const text = $('bundle-paste').value.trim()
  if (!text) {
    notify('请先粘贴回执 JSON', true)
    return
  }
  try {
    const res = store.applyText(text)
    notify(importSummary(res), res.errors?.length > 0)
    $('bundle-paste').value = ''
  } catch (err) {
    notify('导入失败：' + err.message, true)
  }
})

/* ------------------------------ ③ 核对面板 ------------------------------ */

function renderAudit(state) {
  const report = store.reconcile()
  $('recheck-report').textContent = JSON.stringify(report, null, 2)

  const cards = [
    ['复查点位', report.summary.total],
    ['高风险', report.summary.highRisk],
    ['实际走点', report.summary.walked],
    ['真实领取', report.summary.claimed],
    ['仅预览', report.summary.previewOnly],
    ['待接', report.summary.waiting],
    ['已核收', report.summary.accepted],
  ]
  $('audit-summary').replaceChildren(
    ...cards.map(([label, value]) => {
      const el = document.createElement('article')
      el.className = 'audit-card'
      el.innerHTML = `<span class="label">${label}</span><strong class="value">${value}</strong>`
      return el
    }),
  )

  $('audit-checks').replaceChildren(
    ...report.checks.map((c) => {
      const el = document.createElement('div')
      el.className = `check-item ${c.pass ? 'pass' : 'fail'}`
      el.dataset.testid = `check-${c.id}`
      el.innerHTML = `<span class="check-icon">${c.pass ? '✓' : '✗'}</span>
        <span><strong>${esc(c.label)}</strong><span class="check-detail">${esc(c.detail)}</span></span>`
      return el
    }),
  )

  $('audit-tbody').innerHTML = report.points
    .map((p) => {
      const walkedCell = p.walked
        ? `是 · ${esc(p.walkedBy)}<br><small class="hint">${esc(p.walkReceiptId)}<br>${fmtTime(p.walkedAt)}</small>`
        : p.previewOnly
          ? `否（仅预览 ${p.previewCount} 次，不计走点）`
          : '否'
      const respCell = `${esc(p.responsibility.holder)}<br><small class="hint">${esc(p.responsibility.basis)}</small>`
      const basis = (p.riskBasis || [])
        .map(
          (s) => `<li><span class="source-ref">${esc(s.ref)}</span> ${esc(s.kind)}｜${esc(s.title)}<div class="point-sub">${esc(s.basis)}</div></li>`,
        )
        .join('')
      return `<tr data-testid="audit-row-${p.code}" data-task-id="${p.code}" data-progress="${esc(p.progress)}">
        <td><strong><span class="point-code">${esc(p.code)}</span></strong><br>${esc(p.pointCode)}<br>${esc(p.name)}</td>
        <td>${esc(p.segment)}<br><small class="hint">优先级第 ${p.segmentPriority ?? '—'} 位 · ${esc(p.segmentRiskLevel || p.riskLevel)}风险</small></td>
        <td>${esc(p.member || '未分配')}${p.claimDevice ? `<br><small class="hint">领取设备 ${esc(p.claimDevice)}</small>` : ''}</td>
        <td><span class="badge badge-progress p-${esc(p.progress)}">${esc(p.progress)}</span></td>
        <td>${walkedCell}</td>
        <td>${respCell}</td>
        <td><ul class="source-list">${basis}</ul></td>
      </tr>`
    })
    .join('')

  $('member-walks').innerHTML = report.members
    .map((m) => {
      const walkTags = m.walkedPoints.map((c) => `<span class="tag walk">走点 ${esc(c)}</span>`).join('')
      const claimTags = m.claimedPoints.map((c) => `<span class="tag claim">真领 ${esc(c)}</span>`).join('')
      const waitTags = m.assigned.filter((c) => !m.claimed).map((c) => `<span class="tag wait">待接 ${esc(c)}</span>`).join('')
      const lines = []
      lines.push(`<div><strong>实际走哪些点：</strong>${m.walkedPoints.length ? m.walkedPoints.map((c) => `${esc(c)}（${esc(report.points.find((p) => p.code === c)?.name || '')}）`).join('、') : '暂无'}</div>`)
      lines.push(`<div><strong>领取/责任：</strong>${m.claimedPoints.length ? m.claimedPoints.join('、') : '无真实领取'}${m.devices.length ? `　<small class="hint">设备：${m.devices.map(esc).join('、')}</small>` : ''}</div>`)
      return `<div class="member-row" data-testid="member-row-${esc(m.member)}">
        <div class="member-name">${esc(m.member)}</div>
        <div>${walkTags}${claimTags}${waitTags}</div>
        <div class="member-line">${lines.join('')}</div>
      </div>`
    })
    .join('')

  $('receipt-ledger').innerHTML = report.ledger.length
    ? report.ledger
        .map(
          (r) => `<div class="ledger-row" data-testid="ledger-${esc(r.receiptId)}">
            <span class="ledger-id">${esc(r.receiptId)}</span>
            <span class="ledger-kind">${esc(r.kind)}</span>
            <span class="ledger-meta">${fmtTime(r.at)} · ${esc(r.taskCode)} · ${esc(r.operator || r.deviceId)}${r.member ? ' · ' + esc(r.member) : ''}${r.deviceId ? ' · ' + esc(r.deviceId) : ''}</span>
          </div>`,
        )
        .join('')
    : '<span class="hint">暂无回执</span>'
}

/* ------------------------------ 启动 ------------------------------ */

function renderAll(state) {
  renderDevice(state.device)
  renderSegments(state)
  renderPicker(state)
  renderBatchMeta(state)
  renderTasks(state)
  renderAudit(state)
}

// URL 深链：?seed=scenario 载入队长机场景；?device-id=...&device-name=...&role=member 指定另一部手机身份。
const params = new URLSearchParams(location.search)
const devicePatch = {}
if (params.get('device-id')) devicePatch.id = params.get('device-id')
if (params.get('device-name')) devicePatch.name = params.get('device-name')
if (params.get('role')) devicePatch.role = params.get('role')
if (Object.keys(devicePatch).length) store.setDevice(devicePatch)
if (params.get('seed') === 'scenario' && (!store.state.batch || params.get('seed') === 'force')) {
  store.seedScenario()
  ui.selectedSegment = 'RIVER-DH'
}

store.subscribe(renderAll)
renderAll(store.state)

// 同一浏览器多标签页（模拟同站点双机）时，本机键变化后自动重载。
window.addEventListener('storage', (event) => {
  if (event.key === STORAGE_KEY) store.reload()
})

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {
    /* 离线缓存未就绪不影响在线使用 */
  })
}

// 供自动化核对 / 双机脚本调用的调试与集成入口（core 为完整领域命名空间）。
window.Recheck = {
  store,
  core: recheckCore,
}
