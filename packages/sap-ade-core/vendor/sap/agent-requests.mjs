import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'

const maxRequests = 20
export const isActiveAgentRequest = ({ state }) => state === 'pending' || state === 'submitted'

export function saveAgentRequest(saved, request) {
  const previous = (saved.agentRequests ?? []).filter(({ id }) => id !== request.id)
  const pending = previous.filter(isActiveAgentRequest)
  const history = previous.filter((item) => !isActiveAgentRequest(item))
  const historyLimit = maxRequests - pending.length - 1
  return { ...saved, agentRequests: [...pending, ...(historyLimit > 0 ? history.slice(-historyLimit) : []), request] }
}

export function findAgentRequest(saved, kind, id) {
  const request = saved?.agentRequests?.find((item) => item.id === id && item.kind === kind)
  if (!request) throw new Error('Agent request not found in this worktree.')
  return request
}

export function propose(saved, kind, fields) {
  const pending = saved.agentRequests?.find((item) => item.kind === kind && isActiveAgentRequest(item))
  if (pending) {
    if (Object.entries(fields).every(([key, value]) => isDeepStrictEqual(pending[key], value))) return pending
    throw new Error('Resolve the pending request for this worktree in the SAP Worktree panel first.')
  }
  return { ...fields, id: randomUUID(), kind, state: 'pending' }
}

export function transportDraft(text, packageName) {
  const description = typeof text === 'string' ? text.trim() : ''
  const pkg = typeof packageName === 'string' ? packageName.trim().toUpperCase() : ''
  if (!description || description.length > 60 || /[\p{Cc}\uFFFD]/u.test(description)) {
    throw new Error('Введите описание транспорта от 1 до 60 символов без управляющих символов.')
  }
  if (pkg.length > 30 || /[\p{Cc}\uFFFD]/u.test(pkg) || (packageName != null && typeof packageName !== 'string')) {
    throw new Error('Укажите имя пакета SAP длиной до 30 символов.')
  }
  return { text: description, packageName: pkg }
}

export function finishTransportRequest(saved, id, fields) {
  if (!id) return saved
  return saveAgentRequest(saved, { ...findAgentRequest(saved, 'transport', id), ...fields })
}
