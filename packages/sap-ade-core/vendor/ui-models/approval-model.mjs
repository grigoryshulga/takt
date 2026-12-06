import { asJsonObject, operationName, proposalSummary } from './operations-model.mjs'
import { relativeTimeRu } from './relative-time.mjs'

const validTransport = /^[A-Z0-9]{1,20}$/i

export function isRouteBlocking(item) {
  if (item.kind !== 'operation' && item.kind !== 'batch') return false
  return item.plan.state === 'unknown' || item.plan.state === 'submitted'
}

export function hasRouteBlocker(items) {
  return items.some(isRouteBlocking)
}

function itemTimestamp(item) {
  const raw = item.kind === 'batch' || item.kind === 'operation'
    ? item.plan.updatedAt ?? item.plan.createdAt
    : item.kind === 'agent_review' ? item.request.createdAt
      : item.kind === 'agent_transport' ? item.proposal.createdAt
        : item.attempt.createdAt
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  if (typeof raw === 'string' && raw) {
    const parsed = Date.parse(raw)
    if (Number.isFinite(parsed)) return parsed
  }
  return 0
}

export function sortApprovalQueue(items) {
  return items
    .map((item, index) => ({ item, index, blocking: isRouteBlocking(item), ts: itemTimestamp(item) }))
    .sort((a, b) => {
      if (a.blocking !== b.blocking) return a.blocking ? -1 : 1
      if (a.ts !== b.ts) return b.ts - a.ts
      return a.index - b.index
    })
    .map(({ item }) => item)
}

export function shortTransportCode(planOrItem) {
  if (!planOrItem || typeof planOrItem !== 'object') return null
  if ('kind' in planOrItem) {
    if (planOrItem.kind === 'agent_review' && 'request' in planOrItem) {
      const code = planOrItem.request.transport?.trim()
      return code && validTransport.test(code) ? code : null
    }
    if (planOrItem.kind === 'agent_transport') return null
    if (planOrItem.kind === 'transport_recovery' && 'attempt' in planOrItem) {
      const code = planOrItem.attempt.number?.trim()
      return code && validTransport.test(code) ? code : null
    }
    if ('plan' in planOrItem && planOrItem.plan) {
      return shortTransportCode(planOrItem.plan)
    }
  }
  const summary = asJsonObject(planOrItem.summary)
  const preview = asJsonObject(planOrItem.preview)
  const list = Array.isArray(summary?.transports)
    ? summary.transports.filter((value) => typeof value === 'string' && validTransport.test(value.trim()))
    : []
  if (list.length > 0) {
    return list.length === 1 ? list[0].trim() : `${list[0].trim()} +${list.length - 1}`
  }
  const single = typeof summary?.transport === 'string' ? summary.transport.trim()
    : typeof preview?.transport === 'string' ? preview.transport.trim() : ''
  if (single && validTransport.test(single)) return single
  const stepTransports = [...new Set((planOrItem.steps ?? [])
    .map((step) => step.transport?.trim())
    .filter((value) => Boolean(value && validTransport.test(value))))]
  if (stepTransports.length > 0) {
    return stepTransports.length === 1 ? stepTransports[0] : `${stepTransports[0]} +${stepTransports.length - 1}`
  }
  return null
}

function targetFromPlan(plan) {
  const preview = asJsonObject(plan.preview)
  const summary = asJsonObject(plan.summary)
  const target = asJsonObject(preview?.target) ?? asJsonObject(summary?.target)
  const type = typeof target?.type === 'string' && target.type ? target.type
    : (typeof preview?.packageName === 'string' || typeof summary?.packageName === 'string' ? 'DEVC' : '')
  const rawName = target?.name ?? preview?.packageName ?? summary?.packageName ?? preview?.text
  return { type, name: typeof rawName === 'string' ? rawName : '' }
}

export function approvalItemTitle(item) {
  if (item.kind === 'batch') {
    const { title, description } = proposalSummary(item.plan)
    return {
      title: title ?? `Пакетная загрузка (${item.plan.steps?.length ?? 0})`,
      subtitle: description ?? ''
    }
  }
  if (item.kind === 'operation') {
    const { title, description } = proposalSummary(item.plan)
    const target = targetFromPlan(item.plan)
    const objectText = [target.type, target.name].filter(Boolean).join(' ')
    return {
      title: title ?? operationName(item.plan.name),
      subtitle: description ?? objectText
    }
  }
  if (item.kind === 'agent_review') {
    const req = item.request
    return {
      title: req.title?.trim() || `${req.name}${req.method ? ` · ${req.method}` : ''}`,
      subtitle: req.description
    }
  }
  if (item.kind === 'agent_transport') {
    const pkg = item.proposal.packageName ? ` · Пакет ${item.proposal.packageName}` : ''
    return {
      title: 'Создать запрос Workbench',
      subtitle: `${item.proposal.text}${pkg}`
    }
  }
  return {
    title: 'Сверка создания запроса',
    subtitle: item.attempt.number ? `Запрос ${item.attempt.number}` : item.attempt.text
  }
}

export function matchesApprovalFilter(item, query) {
  const normalized = query.trim().toLocaleLowerCase()
  if (!normalized) return true
  const { title, subtitle } = approvalItemTitle(item)
  const transport = shortTransportCode(item) ?? ''
  const fields = [title, subtitle, transport]
  if (item.kind === 'batch' || item.kind === 'operation') {
    const target = targetFromPlan(item.plan)
    fields.push(operationName(item.plan.name), target.type, target.name)
    for (const step of item.plan.steps ?? []) {
      fields.push(operationName(step.name), step.target?.name ?? '', step.target?.type ?? '', step.transport ?? '')
    }
  } else if (item.kind === 'agent_review') {
    fields.push(item.request.name, item.request.method ?? '', item.request.description)
  } else if (item.kind === 'agent_transport') {
    fields.push(item.proposal.text, item.proposal.packageName)
  } else {
    fields.push(item.attempt.text, item.attempt.number ?? '')
  }
  return fields.some((value) => value.toLocaleLowerCase().includes(normalized))
}

export function cardMetaParts(item, nowMs = Date.now()) {
  const transport = shortTransportCode(item)
  const ts = itemTimestamp(item)
  const age = ts > 0 ? relativeTimeRu(ts, nowMs) : null
  let stats
  if (item.kind === 'batch' || item.kind === 'operation') {
    stats = item.plan.diffStats
  } else if (item.kind === 'agent_review') {
    stats = item.request.diffStats
  }
  const hasStats = Boolean(stats && (stats.added > 0 || stats.deleted > 0))
  return {
    transport,
    added: hasStats ? stats.added : null,
    deleted: hasStats ? stats.deleted : null,
    age
  }
}

export function computeSubmittingPipeline(plan, progress) {
  const steps = plan.steps ?? []
  const total = Math.max(1, steps.length)
  const states = progress?.stepStates
  const doneCount = states
    ? states.filter((s) => s === 'confirmed').length
    : steps.filter((s) => s.state === 'confirmed').length
  const runningIndex = states ? states.findIndex((s) => s === 'running') : -1
  const activeIndex = progress && Number.isInteger(progress.stepIndex) && progress.stepIndex >= 0
    ? Math.min(total - 1, progress.stepIndex)
    : runningIndex >= 0 ? runningIndex : Math.min(total - 1, doneCount)
  const activeStep = steps[activeIndex]
  const activeType = progress?.objectType ?? activeStep?.target?.type ?? (activeStep?.packageName ? 'DEVC' : '')
  const activeName = progress?.objectName || activeStep?.target?.name || activeStep?.packageName || operationName(activeStep?.name ?? '')
  const activeStepLabel = [activeType, activeName].filter(Boolean).join(' ')
  const prevStep = doneCount > 0 ? steps[doneCount - 1] : undefined
  const prevName = prevStep?.target?.name ?? prevStep?.packageName ?? operationName(prevStep?.name ?? '')
  const prevStepLabel = doneCount > 0
    ? (doneCount === 1 ? prevName : `1–${doneCount} · ${prevName}`)
    : null
  const remainingAfter = Math.max(0, total - activeIndex - 1)
  const pct = progress && Number.isFinite(progress.pct)
    ? Math.max(0, Math.min(100, Math.round(progress.pct)))
    : Math.max(5, Math.round((doneCount / total) * 100))
  return { doneCount, total, prevStepLabel, activeStepLabel, activeIndex, remainingAfter, pct }
}

export function computePartialStoppedBoundary(plan) {
  const steps = plan.steps ?? []
  const total = steps.length
  const rawIndex = Number.isInteger(plan.failedStepIndex) ? plan.failedStepIndex : 0
  const failedIndex = Math.max(0, Math.min(Math.max(0, total - 1), rawIndex))
  const failedStep = steps[failedIndex]
  const targetName = failedStep?.target?.name ?? failedStep?.packageName ?? operationName(failedStep?.name ?? '')
  const failedError = asJsonObject(failedStep?.error)
  const errorMessage = typeof failedError?.message === 'string' ? failedError.message
    : typeof failedError?.code === 'string' ? failedError.code : ''
  const doneText = failedIndex > 0
    ? (failedIndex === 1 ? 'Шаг #1 выполнен' : `Шаги 1–${failedIndex} выполнены`)
    : null
  const failedText = `Шаг #${failedIndex + 1} · ${targetName}`
  const remainingAfter = Math.max(0, total - failedIndex - 1)
  const skippedText = remainingAfter > 0
    ? (remainingAfter === 1 ? `Шаг #${total} не выполнялся` : `Шаги ${failedIndex + 2}–${total} не выполнялись`)
    : null
  const remainingCount = Math.max(0, total - failedIndex)
  return { failedIndex, doneText, failedText, errorMessage, skippedText, remainingCount }
}

export function extractConfirmedTask(plan) {
  if (typeof plan.task === 'string' && plan.task) return plan.task
  const res = asJsonObject(plan.result)
  if (typeof res?.task === 'string' && res.task) return res.task
  const write = asJsonObject(res?.write)
  if (typeof write?.task === 'string' && write.task) return write.task
  for (const step of plan.steps ?? []) {
    const sRes = asJsonObject(step.result)
    if (typeof sRes?.task === 'string' && sRes.task) return sRes.task
    const sWrite = asJsonObject(sRes?.write)
    if (typeof sWrite?.task === 'string' && sWrite.task) return sWrite.task
  }
  const summary = asJsonObject(plan.summary)
  if (typeof summary?.transport === 'string' && validTransport.test(summary.transport)) return summary.transport
  if (Array.isArray(summary?.transports) && typeof summary.transports[0] === 'string' && validTransport.test(summary.transports[0])) {
    return summary.transports[0]
  }
  return null
}
