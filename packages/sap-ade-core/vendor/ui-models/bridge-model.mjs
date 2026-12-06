// BridgeCatalog from sap-mcp v1.32.4. Labels stay short so the whole block
// fits a 320 px sidebar as plain typographic rows inside one Collapsible.
export const bridgeCapabilities = [
  { key: 'classTexts', label: 'Тексты классов', modules: ['Z_MCP_CHANGE_CLIF_TEXT'] },
  { key: 'classActivate', label: 'Активация классов', modules: ['Z_MCP_ACTIVATE_CLAS'] },
  { key: 'unitDetails', label: 'Подробности ABAP Unit', modules: ['Z_MCP_RUN_AUNIT'] },
  { key: 'methodCreate', label: 'Создание методов', modules: ['Z_MCP_CREATE_CLIF_METHOD'] },
  { key: 'classWrite', label: 'Запись классов', modules: ['Z_MCP_WRITE_CLAS'] },
  { key: 'packageCreate', label: 'Создание пакетов', modules: ['Z_MCP_CREATE_PACKAGE'] },
  { key: 'sectionMetadata', label: 'Секции классов', modules: ['Z_MCP_WRITE_CLAS_SECTION'] },
  { key: 'methodVisibility', label: 'Видимость методов', modules: ['Z_MCP_CHANGE_METH_EXPOSURE'] },
  { key: 'methodRedefine', label: 'Переопределение методов', modules: ['Z_MCP_CREATE_CLAS_REDEF'] },
  { key: 'interfaceMetadata', label: 'Секции интерфейсов', modules: ['Z_MCP_WRITE_INTF_SECTION'] },
  { key: 'functionInactive', label: 'Черновики функций', modules: ['Z_MCP_FUNC_WRITE', 'Z_MCP_FUNC_ACTIVATE', 'Z_MCP_FUNC_RESET'] },
  { key: 'functionBuffer', label: 'Буфер редактора SE37', modules: ['Z_MCP_FUNC_EDITOR_BUFFER'] },
  { key: 'structureWrite', label: 'Запись структур', modules: ['Z_MCP_WRITE_TABL'] },
  { key: 'ddicRead', label: 'Чтение DDIC', modules: ['Z_MCP_READ_DDIC'] },
  { key: 'ddicWrite', label: 'Запись DDIC', modules: ['Z_MCP_WRITE_DDIC'] },
  { key: 'ddicDelete', label: 'Удаление DDIC', modules: ['Z_MCP_DELETE_DDIC'] },
  { key: 'maintenanceDialog', label: 'Диалог обслуживания SE54', modules: ['Z_MCP_GEN_MAINT'] },
  { key: 'parameterTexts', label: 'Тексты параметров', modules: ['Z_MCP_CHANGE_SUBCO_TEXT'] },
  { key: 'classCheck', label: 'Проверка классов', modules: ['Z_MCP_CHECK_CLAS'] }
]

// Manual modules are not part of the auto-install catalog but appear in the
// installed list of a real ZMCP_BRIDGE group.
export const manualBridgeModules = [
  { name: 'Z_MCP_DELETE_OBJECT', label: 'Удаление объектов' },
  { name: 'Z_MCP_CREATE_CLASS_TYPE', label: 'Создание типа класса' }
]

export const bridgeCapabilityLabel = (key) =>
  bridgeCapabilities.find((item) => item.key === key)?.label ?? key

export function bridgeModuleLabel(name) {
  const key = bridgeCapabilities.find((item) => item.modules.some((module) => module === name))
  return key?.label ?? name
}

function plural(count, one, few, many) {
  const mod10 = count % 10
  const mod100 = count % 100
  if (mod10 === 1 && mod100 !== 11) return one
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 10 || mod100 >= 20)) return few
  return many
}

/** Forward-compatible view: unknown future capability keys are shown by key. */
export function bridgeStatusView(status) {
  const known = new Set(bridgeCapabilities.map((item) => item.key))
  const unknown = Object.keys(status.capabilities).filter((key) => !known.has(key)).sort()
  const missing = []
  const represented = new Set()
  for (const key of [...bridgeCapabilities.map((item) => item.key), ...unknown]) {
    if (status.capabilities[key] === true) continue
    missing.push({ key, label: bridgeCapabilityLabel(key), status: 'Отсутствует' })
    for (const module of bridgeCapabilities.find((item) => item.key === key)?.modules ?? []) represented.add(module)
  }
  for (const { name } of status.missing) {
    if (represented.has(name)) continue
    missing.push({ key: name, label: bridgeModuleLabel(name), status: 'Отсутствует' })
  }
  const manual = manualBridgeModules.filter(({ name }) => status.installed.some((module) => module === name))
    .map(({ name, label }) => ({ key: name, label, status: 'Вручную' }))
  const total = Math.max(bridgeCapabilities.length, Object.keys(status.capabilities).length)
  const available = Math.max(0, total - missing.length)
  const allAvailable = missing.length === 0
  return {
    total, available, allAvailable, missing, manual,
    summary: allAvailable
      ? `Все ${total} ${plural(total, 'возможность', 'возможности', 'возможностей')} доступны`
      : `Не хватает ${missing.length} ${plural(missing.length, 'возможности', 'возможностей', 'возможностей')}`
  }
}
