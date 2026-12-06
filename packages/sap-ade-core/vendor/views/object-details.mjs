import { readSap } from '../sap/sap.mjs'

const headers = {
  DOMA: 'DD01V', DTEL: 'DD04V', TTYP: 'DD40V', TABL: 'DD02V',
  VIEW: 'DD25V', ENQU: 'DD25V', SHLP: 'DD30V'
}
const namePattern = /^(?:\/[A-Z0-9_]+\/)?[A-Z0-9_]{1,30}$/
const properties = {
  TABCLASS: 'Вид таблицы', DATATYPE: 'Тип данных', LENG: 'Длина', DECIMALS: 'Десятичные знаки',
  DOMNAME: 'Домен', ROWTYPE: 'Тип строки', ACCESSMODE: 'Категория таблицы', ENTITYTAB: 'Таблица значений',
  VIEWCLASS: 'Вид ракурса', SELMETHOD: 'Метод выбора', TABNAME: 'Таблица', CONTFLAG: 'Класс поставки'
}

function ddicType(row) {
  return row.ROLLNAME || row.DTEL || [row.DATATYPE, row.LENG]
    .filter(Boolean).join(' ') || row.DOMNAME || row.PRECFIELD || ''
}

const sections = {
  DD03P: ['Поля', (row) => [row.FIELDNAME, ddicType(row), row.DDTEXT]],
  DD07V: ['Допустимые значения', (row) => [row.DOMVALUE_L || 'Пустое значение',
    row.DOMVALUE_H && row.DOMVALUE_H !== row.DOMVALUE_L ? `до ${row.DOMVALUE_H}` : '', row.DDTEXT]],
  DD12V: ['Индексы', (row) => [row.INDEXNAME, row.UNIQUEFLAG === 'X' ? 'Уникальный' : '', row.DDTEXT]],
  DD17V: ['Поля индексов', (row) => [row.FIELDNAME, row.INDEXNAME]],
  DD26V: ['Таблицы ракурса', (row) => [row.TABNAME]],
  DD26E: ['Таблицы блокировки', (row) => [row.TABNAME, row.ENQMODE]],
  DD27P: ['Поля', (row) => [row.VIEWFIELD || row.FIELDNAME, ddicType(row), row.TABNAME]],
  DD32P: ['Параметры поиска', (row) => [row.SHLPFIELD, ddicType(row), row.DDTEXT]],
  DD42V: ['Поля ключа', (row) => [row.KEYFIELD || row.FIELDNAME]]
}

function entry([name, detail, description]) {
  const text = (value) => typeof value === 'string' ? value.trim() : ''
  return { name: text(name), detail: text(detail), description: text(description) }
}

function detailSections(definition) {
  const groups = definition.type === 'STRUCTURE'
    ? [['Компоненты', definition.components, ({ name, type, dataType, length, description, kind }) =>
        [name || type, type || [dataType, length].filter(Boolean).join(' ') || kind, description]]]
    : Object.entries(sections).map(([key, [title, project]]) => [title, definition.tables?.[key], project])
  let available = 1_500
  const result = []
  for (const [title, rows, project] of groups) {
    if (!Array.isArray(rows) || !rows.length) continue
    const entries = rows.filter((row) => row && typeof row === 'object').map((row) => entry(project(row)))
      .filter(({ name, detail, description }) => name || detail || description)
    if (!entries.length) continue
    const shown = entries.slice(0, available)
    available -= shown.length
    result.push({ title, entries: shown, total: entries.length })
  }
  return result
}

function dictionaryDetails(definition, target) {
  if (definition?.name !== target.name || definition.type !== target.type) {
    throw new Error('SAP вернул определение другого объекта.')
  }
  const header = definition.tables?.[headers[definition.type]]?.[0] ?? {}
  const attributes = Object.entries(properties)
    .filter(([key]) => typeof header[key] === 'string' && header[key].trim())
    .map(([key, label]) => ({ label, value: header[key].trim() }))
  return {
    name: target.name, type: target.type, packageName: definition.packageName || '',
    description: definition.description || header.DDTEXT || '', attributes, sections: detailSections(definition)
  }
}

export async function readObjectDetails({ executable, profile, timeoutMs }, object, language, signal) {
  const rawType = typeof object?.type === 'string' ? object.type.toUpperCase() : ''
  // The shared object taxonomy uses STRU as the canonical structure code.
  const type = rawType === 'STRU' ? 'STRUCTURE' : rawType
  const name = typeof object?.name === 'string' ? object.name.trim().toUpperCase() : ''
  if (!(type === 'STRUCTURE' || type === 'MSAG' || Object.hasOwn(headers, type)) || !namePattern.test(name) || name.length > 30) {
    throw new Error('Для этого объекта просмотр определения пока недоступен.')
  }

  const read = (tool, input) => readSap(executable, profile, tool, input, signal, timeoutMs)
  if (type === 'MSAG') {
    if (typeof language !== 'string' || !/^[A-Z0-9]$/.test(language) || name.length > 20) {
      throw new Error('Введите однобуквенный или цифровой код языка SAP.')
    }
    const messages = await read('sap_read_message_class', { name, language })
    if (messages?.name !== name || messages.type !== type || messages.language !== language || !Array.isArray(messages.messages)) {
      throw new Error('SAP вернул сообщения другого класса или языка.')
    }
    const entries = messages.messages.map((row) => entry([row.number, '', row.text]))
    return { name, type, language, description: '', packageName: '', attributes: [], sections: [{ title: 'Сообщения', entries, total: entries.length }] }
  }

  try {
    const target = { type, name }
    return dictionaryDetails(await read('sap_read_ddic', target), target)
  } catch (error) {
    // CTS uses TABL for both transparent tables and structures.
    if (type !== 'TABL' || !['HTTP_404', 'INVALID_DDIC_KIND'].includes(error.sapCode)) throw error
    const target = { type: 'STRUCTURE', name }
    return dictionaryDetails(await read('sap_read_ddic', target), target)
  }
}
