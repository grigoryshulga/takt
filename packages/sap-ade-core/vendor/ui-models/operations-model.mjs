const operationNames = {
  sap_connection_info: 'Сведения о маршруте SAP',
  sap_list_transports: 'Список запросов',
  sap_get_transport: 'Состав запроса',
  sap_workbench_tasks: 'Задачи Workbench',
  sap_search_classes: 'Поиск классов',
  sap_search_objects: 'Поиск объектов',
  sap_repository_children: 'Содержимое пакета или группы функций',
  sap_read_source: 'Чтение исходного кода',
  sap_list_object_history: 'История версий объекта',
  sap_read_history_source: 'Исходный код исторической версии',
  sap_object_status: 'Блокировки и статус CTS',
  sap_check_source: 'Проверка синтаксиса',
  sap_bridge_status: 'Статус шлюза SAP',
  sap_preview_write: 'Предпросмотр записи исходного кода',
  sap_write_source: 'Запись исходного кода',
  sap_read_ddic: 'Чтение определения DDIC',
  sap_read_message_class: 'Чтение класса сообщений',
  sap_preview_ddic: 'Предпросмотр изменения DDIC',
  sap_write_ddic: 'Запись определения DDIC',
  sap_read_class_part: 'Чтение части пула класса',
  sap_preview_class_blocks: 'Предпросмотр изменений в классе',
  sap_write_class_blocks: 'Запись блоков класса',
  sap_create_transport: 'Создание запроса',
  sap_read_package: 'Чтение пакета',
  sap_create_package: 'Создание пакета',
  sap_record_object: 'Добавление объекта в запрос',
  sap_activate: 'Активация функционального модуля',
  sap_revert_source: 'Сброс неактивной версии функционального модуля',
  sap_run_unit_tests: 'Запуск ABAP Unit',
  sap_table_definition: 'Поля таблицы или структуры',
  sap_table_data: 'Данные таблицы (SE16)',
  sap_where_used: 'Где используется объект',
  sap_definition: 'Переход к определению символа',
  sap_source_search: 'Поиск по исходному коду',
  sap_outline: 'Структура класса или интерфейса',
  sap_class_overview: 'Обзор класса или интерфейса',
  sap_read_editor_buffer: 'Буфер восстановления SE37',
  sap_read_function_group: 'Чтение группы функций',
  sap_check_new_fm_request: 'Проверка запроса для нового модуля',
  sap_preview_structure_patch: 'Предпросмотр изменения структуры',
  sap_write_class_texts: 'Запись текстов класса',
  sap_create_class_component: 'Создание компонента класса',
  sap_create_interface_component: 'Создание компонента интерфейса',
  sap_move_method_visibility: 'Перенос метода в другую секцию',
  sap_write_class_part: 'Запись части пула класса',
  sap_create_function_group: 'Создание группы функций',
  sap_create_function_module: 'Создание функционального модуля',
  sap_delete_editor_buffer: 'Удаление буфера SE37',
  sap_patch_structure: 'Изменение структуры',
  sap_move_object_package: 'Перенос объекта в пакет',
  sap_install_bridge: 'Установка моста SAP',
  sap_delete_class_component: 'Удаление метода класса',
  sap_delete_ddic: 'Удаление объекта DDIC',
  sap_delete_object: 'Удаление объекта репозитория'
}

const fieldLabels = {
  type: 'Тип объекта', name: 'Имя объекта', at: 'Метка времени версии', query: 'Имя или маска',
  method: 'Метод', section: 'Секция', part: 'Часть пула класса', source: 'Исходный код',
  state: 'Версия исходного кода', status: 'Статус запроса', withPackages: 'Включить пакеты',
  offset: 'Смещение', limit: 'Максимум записей', transport: 'Запрос', packageName: 'Пакет',
  text: 'Описание запроса', description: 'Краткое описание', language: 'Ключ языка SAP',
  expectedEtag: 'Версия (ETag)', transportLayer: 'Транспортный слой', tables: 'Таблицы DDIC',
  components: 'Компоненты структуры', enhancementCategory: 'Категория расширения',
  classParts: 'Части пула класса', sections: 'Секции класса', methods: 'Методы', parts: 'Части пула класса',
  table: 'Таблица SAP', fields: 'Поля таблицы', where: 'Условие WHERE', maxRows: 'Максимум строк',
  packages: 'Пакеты SAP', regex: 'Регулярное выражение', maxResults: 'Максимум результатов',
  contextLines: 'Строк контекста', runMode: 'Режим запуска', symbol: 'Символ ABAP',
  lineText: 'Строка исходного кода', objectType: 'Тип объекта', objectName: 'Имя объекта',
  functionGroup: 'Группа функций', functionName: 'Функциональный модуль', shortText: 'Краткое описание',
  component: 'Компонент', kind: 'Вид компонента', visibility: 'Видимость', typeSpec: 'Тип',
  lines: 'Строки исходного кода', confirmation: 'Подтверждение', operations: 'Операции структуры',
  maintenanceDialog: 'Диалог обслуживания', functionTables: 'Табличные параметры',
  importing: 'Импортируемые параметры', exporting: 'Экспортируемые параметры', changing: 'Изменяемые параметры',
  exceptions: 'Исключения'
}

export const planOutcomes = {
  pending: { label: 'Ожидает подтверждения', tone: 'accent' },
  submitted: { label: 'Отправлено в SAP', tone: 'warning' },
  confirmed: { label: 'Подтверждено', tone: 'success' },
  unknown: { label: 'Требуется сверка', tone: 'danger' },
  dismissed: { label: 'Отклонено', tone: 'neutral' },
  partial_stopped: { label: 'Остановлено', tone: 'warning' }
}

export function batchStepAfter(step, steps) {
  const indices = [...new Set((step.dependsOn ?? []).flatMap((target) => {
    const index = steps.findIndex((entry) => entry.target &&
      `${entry.target.type}:${entry.target.name}` === target)
    return index < 0 ? [] : [index + 1]
  }))].sort((a, b) => a - b)
  if (!indices.length) return undefined
  const contiguous = indices.every((value, index) => index === 0 || value === indices[index - 1] + 1)
  return `После #${contiguous && indices.length > 1 ? `${indices[0]}–${indices.at(-1)}` : indices.join(', #')}`
}

export function batchStepStatus(step, steps) {
  if (step.state === 'confirmed') return 'Подтверждено'
  if (step.state === 'failed_preflight') return 'Ошибка проверки'
  if (step.state === 'unattempted') return 'Не выполнялся'
  if (step.state === 'submitted' || step.state === 'unknown') return 'Сверка CTS'
  return step.syntaxMode === 'deferred_upstream' ? batchStepAfter(step, steps) ?? 'Готов' : 'Готов'
}

export function batchTransport(plan) {
  const summary = asJsonObject(plan.summary)
  const transports = Array.isArray(summary?.transports)
    ? summary.transports.filter((value) => typeof value === 'string') : []
  return transports.length === 1 ? transports[0] : undefined
}

export function proposalSummary(plan) {
  const summary = asJsonObject(plan.summary)
  const title = typeof summary?.title === 'string' && summary.title.trim() ? summary.title.trim() : undefined
  const description = typeof summary?.description === 'string' && summary.description.trim()
    ? summary.description.trim() : undefined
  return { ...(title ? { title } : {}), ...(description ? { description } : {}) }
}

export function objectCountRu(count) {
  const mod100 = Math.abs(count) % 100
  const mod10 = mod100 % 10
  const word = mod100 >= 11 && mod100 <= 14 ? 'объектов'
    : mod10 === 1 ? 'объект' : mod10 >= 2 && mod10 <= 4 ? 'объекта' : 'объектов'
  return `${count} ${word}`
}

export function formatTransportLine(transport, name) {
  const code = transport?.trim()
  if (!code || code === '—' || code === '$TMP') return undefined
  const label = name?.trim()
  return label ? `${code} · ${label}` : code
}

export function operationName(name) {
  return operationNames[name] ?? name
}

export function fieldName(name) {
  return fieldLabels[name] ?? name
}

export function asJsonObject(value) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : undefined
}

export function isReadTool(tool) {
  return tool.annotations?.readOnlyHint === true
}

export function fieldKind(schema) {
  if (schema.enum?.every((value) => typeof value === 'string')) return 'enum'
  const { type } = schema
  if (type === 'string' || type === 'integer' || type === 'number' || type === 'boolean') return type
  return 'json'
}

function parseArgument(name, schema, value) {
  const kind = fieldKind(schema)
  if (kind === 'string' || kind === 'enum') return value
  if (kind === 'boolean') return value === 'true'
  if (kind === 'integer' || kind === 'number') {
    const number = Number(value)
    if (!value.trim() || !Number.isFinite(number) || (kind === 'integer' && !Number.isSafeInteger(number))) {
      throw new Error(`«${fieldName(name)}» — введите ${kind === 'integer' ? 'целое число' : 'число'}.`)
    }
    return number
  }
  try {
    const parsed = JSON.parse(value)
    if (schema.type === 'object' && !asJsonObject(parsed)) throw new Error()
    if (schema.type === 'array' && !Array.isArray(parsed)) throw new Error()
    return parsed
  } catch {
    const shape = schema.type === 'object' ? 'объект JSON' : schema.type === 'array' ? 'массив JSON' : 'значение JSON'
    throw new Error(`«${fieldName(name)}» — введите корректный ${shape}.`)
  }
}

export function buildArgumentInput(tool, current) {
  if (current.fromFile) {
    const path = current.path.trim()
    if (!path || /^([/\\]|[A-Za-z]:)/.test(path) || path.split(/[/\\]/).includes('..')) {
      throw new Error('Укажите путь к JSON-файлу внутри worktree.')
    }
    return { argsFile: path }
  }
  const args = Object.fromEntries(Object.entries(tool.inputSchema.properties ?? {}).flatMap(([name, schema]) => {
    const value = current.values[name]
    if (value === undefined || value === '') {
      if (tool.inputSchema.required?.includes(name)) throw new Error(`Заполните поле «${fieldName(name)}».`)
      return []
    }
    return [[name, parseArgument(name, schema, value)]]
  }))
  return { args }
}

export function hasDeferredDiff(value) {
  if (Array.isArray(value)) return value.some(hasDeferredDiff)
  const data = asJsonObject(value)
  return Boolean(data && ((typeof data.diffDigest === 'string' && typeof data.diff !== 'string') ||
    Object.values(data).some(hasDeferredDiff)))
}

export function paginateCode(code) {
  const chunks = []
  let start = 0
  while (start < code.length) {
    let end = Math.min(start + 8000, code.length)
    if (end < code.length) {
      const breakAt = code.lastIndexOf('\n', end - 1) + 1
      if (breakAt > start) end = breakAt
    }
    chunks.push(code.slice(start, end))
    start = end
  }
  return chunks
}

export function splitOperationPayload(data) {
  const details = asJsonObject(data)
  const blockDiffs = Array.isArray(details?.blocks) ? details.blocks.flatMap((item) => {
    const block = asJsonObject(item)
    return typeof block?.diff === 'string' && block.diff ? [`# ${block.block ?? ''}\n${block.diff}`] : []
  }) : []
  const diff = typeof details?.diff === 'string' ? details.diff : blockDiffs.join('\n')
  const removed = details?.removedTableFields
  const removedColumns = Array.isArray(removed) ? removed.filter((field) => typeof field === 'string') : []
  const summary = details ? Object.fromEntries(Object.entries(details).filter(([key]) => !['diff', 'removedTableFields'].includes(key))
    .map(([key, value]) => key === 'blocks' && Array.isArray(value) ? [key, value.map((item) => {
      const block = asJsonObject(item)
      if (!block) return item
      const { diff: _diff, ...rest } = block
      return rest
    })] : [key, value])) : data
  return { diff, removedColumns, summary }
}

export function profileName(profile) {
  const route = `${profile.system}/${profile.client}`
  return profile.label ? `${profile.label} · ${route}` : route
}

export const destructiveOperations = new Set(['sap_delete_class_component', 'sap_delete_ddic', 'sap_delete_object'])

export function destructiveImpact(plan) {
  const preview = asJsonObject(plan.preview)
  const impact = asJsonObject(preview?.impact)
  const whereUsed = impact?.whereUsed
  const table = impact?.tableHasRows
  return {
    destructive: destructiveOperations.has(plan.name),
    whereUsed: typeof whereUsed === 'number' && Number.isSafeInteger(whereUsed) && whereUsed > 0 ? whereUsed : null,
    tableHasRows: table === true ? true : table === false ? false : null,
    tableUnverified: plan.name === 'sap_delete_ddic' && table !== true && table !== false
  }
}

export function planTransport(plan) {
  const preview = asJsonObject(plan.preview)
  const transport = preview?.transport
  return typeof transport === 'string' && transport ? transport : plan.name === 'sap_create_transport'
    ? 'Новый запрос Workbench' : '—'
}

export function planDescription(plan) {
  const preview = asJsonObject(plan.preview)
  const target = asJsonObject(preview?.target)
  const destination = planTransport(plan)
  const objectName = target?.name ?? preview?.packageName ?? preview?.text
  return typeof objectName === 'string' && objectName ? `${objectName} · ${destination}` : destination
}

export { relativeTimeRu } from './relative-time.mjs'
