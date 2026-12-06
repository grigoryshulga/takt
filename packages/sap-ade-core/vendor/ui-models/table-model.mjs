import { matchesRow, normalizedQuery } from './format.mjs'

export const rowLimits = [50, 100, 250, 500]
const sapFieldName = /^(?:\/[A-Za-z0-9_]+\/)?[A-Za-z0-9_]{1,30}$/
const normalizeColumn = (name) => {
  const text = String(name)
  return sapFieldName.test(text) ? text.toUpperCase() : text
}

export function definitionFields(snapshot) {
  const fields = snapshot?.definition?.fields
  return Array.isArray(fields) ? fields.filter((field) => typeof field?.fieldname === 'string' && field.fieldname) : []
}

export function returnedFields(snapshot) {
  const data = snapshot?.data
  if (!data) return []
  const names = Array.isArray(data.fields) && data.fields.length
    ? data.fields.map(normalizeColumn)
    : data.rows?.[0] && typeof data.rows[0] === 'object' ? Object.keys(data.rows[0]).map(normalizeColumn) : []
  const known = new Map(definitionFields(snapshot).map((field) => [normalizeColumn(field.fieldname), field]))
  return names.map((name) => known.get(name) ?? { fieldname: name, datatype: '', leng: '', domname: '', description: '' })
}

export function keyFieldNames(snapshot) {
  return definitionFields(snapshot).filter((field) => field.keyflag === 'X').map((field) => normalizeColumn(field.fieldname))
}

export function initialColumns(snapshot) {
  const dataFields = snapshot?.data?.fields
  if (Array.isArray(dataFields) && dataFields.length) return dataFields.map(normalizeColumn)
  const definition = definitionFields(snapshot).map((field) => normalizeColumn(field.fieldname))
  if (definition.length) return definition.slice(0, 8)
  const row = snapshot?.data?.rows?.[0]
  return row && typeof row === 'object' ? Object.keys(row) : []
}

export function initialMode(snapshot) {
  return snapshot?.mode === 'struct' || snapshot?.kind === 'structure' ? 'struct' : 'data'
}

export function initialLimit(snapshot) {
  const value = Number(snapshot?.maxRows)
  return rowLimits.includes(value) ? value : 100
}

export function filterTableRows(rows, columns, query) {
  if (!Array.isArray(rows)) return []
  const names = columns.map((name) => ({ name }))
  return rows.filter((row) => matchesRow(row, names, query))
}

export function structureFields(snapshot, query) {
  const needle = normalizedQuery(query)
  const fields = definitionFields(snapshot)
  if (!needle) return fields
  return fields.filter((field) => `${field.fieldname} ${field.datatype} ${field.domname} ${field.description}`
    .toLocaleLowerCase().includes(needle))
}

export function tooLargeHint(snapshot) {
  return snapshot?.tooLarge === true
}

export function queryFields(columns, keyFields) {
  const selected = [...new Set([...keyFields, ...columns])]
    .map((name) => String(name))
    .filter((name) => sapFieldName.test(name))
    .map((name) => name.toUpperCase())
  return selected.slice(0, 100)
}

export function describeKind(kind) {
  return { table: 'Прозрачная таблица', view: 'Ракурс', structure: 'Структура' }[kind] ?? 'Таблица SAP'
}
