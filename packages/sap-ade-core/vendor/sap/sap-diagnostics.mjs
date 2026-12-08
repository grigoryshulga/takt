const messages = new Map(Object.entries({
  ACTIVATION_FAILED: 'SAP не подтвердил активацию.',
  ADAPTER_EXIT: 'Адаптер SAP неожиданно завершился.',
  CANCELLED: 'Запрос SAP отменён.',
  HTTP_400: 'SAP отклонил запрос (HTTP 400).',
  INVALID_ARGUMENTS: 'Адаптер SAP отклонил аргументы.',
  INVALID_DDIC_DEFINITION: 'Некорректное определение DDIC.',
  INVALID_ETAG: 'Адаптер SAP отклонил ETag.',
  INVALID_RESPONSE: 'SAP вернул ответ в неизвестном формате.',
  INVALID_TARGET: 'Адаптер SAP отклонил объект.',
  GATEWAY_404: 'Шлюз SAP вернул 404, не подтвердив отсутствие объекта.',
  NO_INACTIVE_VERSION: 'У функционального модуля нет неактивного черновика.',
  OBJECT_NOT_FOUND: 'Объект SAP не найден.',
  COMPONENT_NOT_FOUND: 'Компонент класса не найден.',
  PACKAGE_NOT_FOUND: 'Пакет SAP не найден.',
  CTS_PRECHECK_FAILED: 'CTS не подтвердил занятость include UXX.',
  SAP_PRINCIPAL_MISMATCH: 'Use the SAP account that submitted this transport request.',
  SAP_PRINCIPAL_UNRECORDED: 'This transport plan has no recorded submitting account. Restore trusted submission evidence before retrying.',
  SAP_RECOVERY_ARGUMENTS_MISMATCH: 'JSON-файл не совпадает с сохранёнными аргументами операции SAP.',
  OBJECT_LOCKED: 'Объект заблокирован редактором SAP.',
  READBACK_MISMATCH: 'SAP сохранил исходник, но обратное чтение отличается от отправленного текста.',
  RESPONSE_TOO_LARGE: 'Ответ SAP превышает допустимый размер. Ограничьте поля или строки.',
  STALE_SOURCE: 'Версия исходника в SAP изменилась.',
  SYNTAX_CHECK_FAILED: 'Исходник не прошёл проверку синтаксиса SAP.',
  TRANSPORT_CONFLICT: 'Объект уже связан с другим запросом CTS.',
  TRANSPORT_NOT_MODIFIABLE: 'Запрос CTS закрыт для изменений.',
  WRITES_DISABLED: 'В адаптере SAP отключена запись.',
  ENV_POLICY_DENIED: 'Операция запрещена политикой среды SAP.',
  ENV_POLICY_CONFIRM_REQUIRED: 'Операция требует явного подтверждения разработчика по политике среды SAP.'
}))

const knownCodes = new Set([
  ...messages.keys(), 'ERROR', 'INTERNAL_ERROR', 'NETWORK_ERROR', 'TIMEOUT', 'ACTIVATION_UNSUPPORTED', 'BRIDGE_UNAVAILABLE',
  'BUFFER_CHECK_UNSUPPORTED', 'CLASS_NOT_TRANSPORTABLE', 'CREATION_UNSUPPORTED', 'DDIC_CATALOG_MISMATCH',
  'DRAFT_NOT_SYNTAX_VERIFIED', 'INCOMPLETE_CTS_HEADERS', 'INVALID_DDIC_DEFINITION', 'INVALID_DDIC_KIND',
  'INVALID_PATH', 'INVALID_SOURCE', 'NO_CODE', 'OBJECT_EXISTS', 'OBJECT_NOT_FOUND', 'OWN_TASK_REQUIRED',
  'PACKAGE_EXISTS', 'PACKAGE_NOT_CONFIRMED', 'PACKAGE_NOT_FOUND', 'COMPONENT_NOT_FOUND', 'CTS_PRECHECK_FAILED',
  'PACKAGE_REQUIRED', 'PARTIAL_OPERATION', 'POST_ACTIVATION_CHECK_FAILED', 'POST_WRITE_CHECK_FAILED', 'READBACK_MISMATCH',
  'STRUCTURE_NOT_WRITABLE', 'TRANSPORT_NOT_CONFIRMED', 'TRANSPORT_READBACK_MISMATCH', 'TRANSPORT_REQUIRED',
  'TRANSPORT_TASK_NOT_OWNED', 'UNEXPECTED_ACTIVE_CHANGE', 'UNKNOWN_CTS_STATUS', 'WORKBENCH_REQUEST_REQUIRED',
  'WRITE_NOT_CONFIRMED', 'SUBMISSION_INTERRUPTED', 'UNVERIFIED_RESULT', 'STATE_WRITE_FAILED'
])

export const sapErrorCode = (value) => typeof value === 'string' &&
  (knownCodes.has(value) || /^HTTP_[45][0-9]{2}$/.test(value)) ? value : undefined

export const sapErrorMessage = (code) => messages.get(code) ?? `Запрос к SAP завершился ошибкой (${code}).`

export const diagnosticPhases = new Set([
  'write', 'readback', 'repository_check', 'transport_readback', 'create_transport', 'record_object',
  'activate', 'active_readback', 'write_response', 'ddic_readback', 'create_package', 'package_readback',
  'block_readback', 'revert', 'inactive_readback', 'maintenance_dialog', 'maintenance_dialog_readback',
  'create_component', 'component_readback', 'write_class_texts', 'class_text_readback', 'move_method_visibility',
  'visibility_readback', 'write_class_part', 'part_readback', 'create_function_group', 'function_group_readback',
  'create_function_module', 'function_module_readback', 'delete_editor_buffer', 'editor_buffer_readback',
  'patch_structure', 'structure_readback', 'move_object_package', 'install_bridge', 'bridge_readback',
  'delete_class_component', 'component_absence_readback', 'source_readback', 'delete_ddic',
  'ddic_absence_readback', 'delete_object', 'object_absence_readback', 'tadir_absence_readback'
])

export function containsCredential(value, { user, password } = {}, includeUser = true) {
  if (typeof value !== 'string') return false
  if (includeUser && user && value.toUpperCase() === user.toUpperCase() || password && value === password) return true
  if (password?.length >= 8 && value.includes(password)) return true
  if (!user || !password) return false
  const credential = Buffer.from(`${user}:${password}`)
  return ['base64', 'base64url'].some((encoding) => value.includes(credential.toString(encoding).replace(/=+$/, '')))
}

export function safeTransportIdentifier(value, login) {
  return typeof value === 'string' && /^[A-Z0-9]{1,20}$/.test(value) && !containsCredential(value, login) ? value : undefined
}

const transportFields = new Set([
  'trkorr', 'strkorr', 'transport', 'request', 'task', 'number', 'existingTransport', 'requestedTransport', 'parent'
])
const ownerFields = new Set(['owner', 'lockOwner', 'user'])

function credentialPattern({ user, password } = {}) {
  const basic = user && password ? Buffer.from(`${user}:${password}`) : null
  const values = [password,
    basic?.toString('base64'), basic?.toString('base64').replace(/=+$/, ''), basic?.toString('base64url')].filter(Boolean)
  const alternatives = (items) => [...new Set(items.flatMap((value) => [value, JSON.stringify(value).slice(1, -1)]))]
    .sort((a, b) => b.length - a.length).map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  const secrets = alternatives(values)
  const names = user ? alternatives([user, user.toUpperCase(), user.toLowerCase()]) : ''
  // A short SAP login can also be the prefix of a transport, system, or object name.
  const standaloneLogin = names && `(?<![\\p{L}\\p{N}_])(?:${names})(?![\\p{L}\\p{N}_])`
  return [secrets, standaloneLogin].filter(Boolean).join('|')
}

export function credentialTextGuard(login) {
  const source = credentialPattern(login)
  const pattern = source ? new RegExp(source, 'u') : null
  return (text) => typeof text === 'string' && Boolean(pattern?.test(text))
}

export function credentialRedactor(login) {
  const source = credentialPattern(login)
  const pattern = source ? new RegExp(source, 'gu') : null
  return (text) => pattern ? text.replace(pattern, '[redacted]') : text
}

export function redactTransportIdentifiers(value, login, key) {
  if (typeof value === 'string') {
    const confidential = transportFields.has(key) ? containsCredential(value, login) :
      ownerFields.has(key) && containsCredential(value, login, false)
    return confidential ? null : value
  }
  if (Array.isArray(value)) {
    if (['tasks', 'matchingRequests'].includes(key)) return value.map((item) => redactTransportIdentifiers(item, login, 'task'))
    return value.map((item) => redactTransportIdentifiers(item, login))
  }
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([field, item]) =>
    [field, redactTransportIdentifiers(item, login, field)]))
  return value
}

function syntaxEntries(items, credentials) {
  return items.slice(0, 10).map((item) => {
    const fields = {}
    for (const key of ['line', 'column', 'col', 'row', 'position']) {
      const value = item?.[key]
      if (Number.isInteger(value) && value >= 0 && value <= 10_000_000) fields[key] = value
    }
    const code = item?.code
    if (typeof code === 'string' && (sapErrorCode(code) || /^[A-Z][A-Z0-9]{0,7}[-:][0-9]{1,4}$/.test(code)) &&
        !containsCredential(code, credentials)) fields.code = code
    return fields
  })
}

export function syntaxCheckResult(data, credentials) {
  const result = {}
  if (['BUFFER', 'REPOSITORY'].includes(data?.checkedSource)) result.checkedSource = data.checkedSource
  if (['OK', 'SYNTAX_ERROR'].includes(data?.status)) result.status = data.status
  if (Number.isInteger(data?.subrc)) result.subrc = data.subrc
  // Keep the presence of errors even when every diagnostic field was filtered out.
  for (const key of ['errors', 'warnings']) {
    if (Array.isArray(data?.[key])) result[key] = syntaxEntries(data[key], credentials)
  }
  return result
}

export const preMutationWritePhases = new Set([
  'write', 'create_transport', 'record_object', 'activate', 'create_package', 'revert',
  'create_component', 'write_class_texts', 'move_method_visibility', 'write_class_part',
  'create_function_group', 'create_function_module', 'delete_editor_buffer', 'patch_structure',
  'move_object_package', 'install_bridge', 'delete_class_component', 'delete_ddic', 'delete_object'
])

const validationDetailCodes = new Set(['HTTP_400', 'INVALID_DDIC_DEFINITION'])
const maxDiagnosticDetailChars = 500

export const isValidationDetailCode = (code) => validationDetailCodes.has(code)

export function isPreMutationBadRequest(cause) {
  const code = sapErrorCode(cause?.sapCode) ?? sapErrorCode(cause?.code)
  if (code !== 'HTTP_400' && cause?.status !== 400) return false
  if (cause?.responded === true) return false
  const phase = cause?.phase
  return phase === undefined || phase === null || preMutationWritePhases.has(phase)
}

function sanitizeDiagnosticText(value, credentials) {
  if (typeof value !== 'string') return ''
  const redact = credentialRedactor(credentials)
  const cleaned = redact(value).replace(/[\u0000-\u001F\u007F]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (!cleaned) return ''
  return cleaned.length > maxDiagnosticDetailChars ? `${cleaned.slice(0, maxDiagnosticDetailChars - 1)}…` : cleaned
}

export function toolDiagnostics(data, credentials = {}, options = {}) {
  const result = {}
  for (const key of ['lockOwner', 'owner', 'existingTransport']) {
    const value = data?.[key]
    const pattern = key === 'existingTransport' ? /^[A-Z0-9]{1,20}$/ : /^[A-Z0-9_.@-]{1,40}$/i
    if (typeof value === 'string' && pattern.test(value) && !containsCredential(value, credentials)) result[key] = value
  }
  const errors = (data?.syntax ?? data?.check)?.errors
  if (Array.isArray(errors)) {
    const entries = syntaxEntries(errors, credentials).filter((item) => Object.keys(item).length)
    if (entries.length) result.syntax = { errors: entries }
  }
  if (data?.adapterExit && Number.isInteger(data.adapterExit.code) && data.adapterExit.code >= 0 && data.adapterExit.code <= 255) {
    result.adapterExit = { code: data.adapterExit.code }
  }
  const allowDetail = options.allowDetail === true || isValidationDetailCode(data?.code) || data?.status === 400
  if (allowDetail) {
    const rawDetail = typeof data?.detail === 'string' && data.detail.trim() ? data.detail
      : data?.code === 'INVALID_DDIC_DEFINITION' && typeof data?.message === 'string' ? data.message : ''
    const detail = sanitizeDiagnosticText(rawDetail, credentials)
    if (detail) result.detail = detail
    const backendCode = data?.backendCode
    if (typeof backendCode === 'string' && /^[A-Z0-9_.:-]{1,64}$/i.test(backendCode) &&
        !containsCredential(backendCode, credentials)) {
      result.backendCode = backendCode
    }
  }
  return result
}

export function formatToolDiagnostics(message, details) {
  if (!details || typeof details !== 'object') return message
  const detailText = typeof details.detail === 'string' && details.detail.trim() ? details.detail.trim() : ''
  const rest = Object.entries(details)
    .filter(([key]) => key !== 'detail')
    .map(([key, value]) => `${key}=${typeof value === 'string' ? value : JSON.stringify(value)}`)
    .join(' · ')
  return [message, detailText, rest].filter(Boolean).join(' ')
}

export function publicationDiagnostic(error) {
  const code = sapErrorCode(error?.sapCode) ?? 'ERROR'
  return formatToolDiagnostics(
    sapErrorMessage(code),
    toolDiagnostics(error?.details, undefined, { allowDetail: isValidationDetailCode(code) })
  )
}
