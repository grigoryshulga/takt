export const maxTimeoutSeconds = 300

// Same defaults as sapIde.serverUrl and sapIde.system in the VS Code extension.
export const defaultGateway = 'https://sap-mcp.itlabs.io'
export const defaultSystem = 'erp-dev-100'
export const emptyLogin = { user: '', password: '' }
export const blankDraft = {
  label: '', system: '', client: '', baseUrl: defaultGateway, git: null
}
export const verificationLabels = {
  legacy: 'Из прежних настроек',
  verified: 'Чтение подтверждено',
  unverified: 'Требуется проверка'
}

export const routeLabel = (profile) => `${profile.system}/${profile.client}`
export const systemKey = ({ id, client }) => `${id}:${client}`

export const sameGit = (left, right) =>
  left?.projectId === right?.projectId && left?.baseBranch === right?.baseBranch

export function sameRoute(left, right) {
  return left.baseUrl === right.baseUrl && left.system === right.system && left.client === right.client
}

export function profileFiles(profile) {
  return { userFile: profile?.userFile ?? '', passwordFile: profile?.passwordFile ?? '' }
}

function sameFiles(left, right) {
  return left.userFile === right.userFile && left.passwordFile === right.passwordFile
}

function loginHasInput(currentLogin) {
  return Boolean(currentLogin.user || currentLogin.password)
}

function needsNewStoredLogin(current, currentLogin) {
  return current.original?.credentialMode !== 'stored' || loginHasInput(currentLogin)
}

export function credentialsChanged(current, currentLogin) {
  if (current.credentialMode === 'stored') return needsNewStoredLogin(current, currentLogin)
  return current.original?.credentialMode !== 'files' || !sameFiles(current.files, profileFiles(current.original))
}

export function applySelectedSystem(system, previous, systems) {
  const former = systems?.find(({ id, client }) => id === previous.system && client === previous.client)
  return {
    ...previous,
    label: !previous.label || previous.label === former?.label ? system.label : previous.label,
    system: system.id,
    client: system.client
  }
}

export function gatewayError(rawUrl) {
  try {
    const url = new URL(rawUrl.trim())
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    if ((url.protocol === 'https:' || (url.protocol === 'http:' && loopback)) &&
        !url.username && !url.password && !/[?#]/.test(rawUrl)) return undefined
  } catch {
    return 'Введите URL шлюза, например https://sap-mcp.example.com.'
  }
  return 'Укажите HTTPS URL без учётных данных, параметров и фрагмента.'
}

function targetErrors(current) {
  if (current.original) return {}
  const { draft, systems, manual } = current
  const errors = {}
  const urlError = gatewayError(draft.baseUrl)
  if (urlError) errors.baseUrl = urlError
  if (manual) {
    if (!/^[\w-]+$/.test(draft.system.trim())) errors.system = 'Введите ID системы из настроек шлюза.'
    if (!/^\d{3}$/.test(draft.client.trim())) errors.client = 'Введите три цифры клиента.'
  } else if (!systems?.some(({ id, client }) => id === draft.system && client === draft.client)) {
    errors.system = 'Загрузите каталог и выберите систему и клиент.'
  }
  return errors
}

function draftNamespaces(current) {
  const raw = current.namespaces ?? current.original?.allowedNamespaces?.join(',') ?? ''
  return raw.trim() ? raw.split(',').map((value) => value.trim().toUpperCase()) : []
}

export function grantsNamespaceAccess(current) {
  return draftNamespaces(current).some((value) => !current.original?.allowedNamespaces?.includes(value))
}

export function namespacesChanged(current) {
  const normalize = (values) => [...new Set(values)].sort().join(',')
  return normalize(draftNamespaces(current)) !== normalize(current.original?.allowedNamespaces ?? [])
}

export function validateProfileDraft(current, currentLogin) {
  const errors = targetErrors(current)
  const namespaces = draftNamespaces(current)
  if (namespaces.length > 32 || namespaces.some((value) => !/^\/[A-Z0-9_]{1,30}\/$/.test(value))) {
    errors.namespaces = 'Введите пространства имён через запятую, например /ACME/, /CORP/.'
  }
  const { label } = current.draft
  if (!label.trim()) errors.label = 'Введите название профиля.'
  if (current.credentialMode === 'files') {
    if (!current.files.userFile.trim()) errors.userFile = 'Укажите путь к файлу логина.'
    if (!current.files.passwordFile.trim()) errors.passwordFile = 'Укажите путь к файлу пароля.'
  } else if (needsNewStoredLogin(current, currentLogin)) {
    const { user, password } = currentLogin
    if (!user.trim() || /[:\r\n\x00]/.test(user.trim())) errors.user = 'Введите логин SAP.'
    if (!password || /[\r\n\x00]/.test(password)) errors.password = 'Введите пароль SAP.'
  }
  return errors
}

export function buildProfileInput(current, currentLogin) {
  const { label, system, client, baseUrl, git } = current.draft
  const profile = {
    ...(current.original ? { id: current.original.id } : {}),
    label, system, client, baseUrl, git,
    ...(namespacesChanged(current) ? { allowedNamespaces: draftNamespaces(current) } : {})
  }
  if (current.credentialMode === 'files') return { ...profile, ...current.files }
  if (needsNewStoredLogin(current, currentLogin)) return { ...profile, credentials: currentLogin }
  return profile
}

export function isDraftDirty(current, currentLogin) {
  const suggested = current.systems?.find(({ id }) => id === defaultSystem)
  const saved = current.original ?? (suggested && current.draft.baseUrl === defaultGateway
    ? { ...blankDraft, label: suggested.label, system: suggested.id, client: suggested.client } : blankDraft)
  const credentialsDirty = current.original ? credentialsChanged(current, currentLogin)
    : loginHasInput(currentLogin) || !sameFiles(current.files, profileFiles())
  return credentialsDirty || namespacesChanged(current) || current.draft.label !== saved.label || !sameRoute(current.draft, saved) || !sameGit(current.draft.git, saved.git)
}

export function rebaseProfileEditor(current, currentLogin, previousRevision, next) {
  const original = current.original
  if (!original) return {}
  const updated = next.profiles.find(({ id }) => id === original.id)
  if (!updated) {
    return { error: 'Профиль больше не найден. Черновик сохранён в открытой форме.' }
  }
  if (!sameRoute(updated, original)) {
    return { error: 'Маршрут профиля изменился в прежних настройках. Черновик сохраняет исходный маршрут.' }
  }
  const { draft } = current
  const rebased = {
    ...updated,
    label: draft.label === original.label ? updated.label : draft.label,
    git: sameGit(draft.git, original.git) ? updated.git : draft.git
  }
  const changedCredentials = credentialsChanged(current, currentLogin)
  return {
    editor: {
      ...current,
      original: updated,
      draft: rebased,
      namespaces: namespacesChanged(current) ? current.namespaces : undefined,
      credentialMode: changedCredentials ? current.credentialMode : updated.credentialMode,
      files: changedCredentials ? current.files : profileFiles(updated),
      tested: current.tested && (changedCredentials || previousRevision === next.revision)
    }
  }
}
