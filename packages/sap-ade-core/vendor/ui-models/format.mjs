export const emptyCell = '—'

const numericTypes = /^(?:INT[1248]?|DEC|CURR|QUAN|FLTP|NUMC|PREC)$/i
const dateTypes = /^(?:DATS|TIMS)$/i

export function cellText(value) {
  if (value === null || value === undefined) return emptyCell
  const text = String(value)
  if (text === '') return emptyCell
  if (/^\s+$/.test(text)) return text.replace(/ /g, '\u00a0')
  return text
}

export function csvCell(value) {
  const text = value === null || value === undefined ? '' : String(value)
  // Spreadsheet programs treat a leading =, +, -, @, tab or CR as a formula
  // even after optional whitespace. Force the cell to text before quoting.
  const safe = /^[\s]*[=+\-@\t\r]/.test(text) ? `'${text}` : text
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
}

export function csvText(columns, rows) {
  const names = columns.map((column) => column.name ?? column)
  const lines = [names.map(csvCell).join(',')]
  for (const row of rows) {
    lines.push(names.map((name) => csvCell(row?.[name])).join(','))
  }
  return `${lines.join('\r\n')}\r\n`
}

export function abapValue(type, value) {
  const text = value === null || value === undefined ? '' : String(value)
  const kind = String(type ?? '').toUpperCase().replace(/\(.*$/, '')
  if (!text) return `''`
  if (numericTypes.test(kind) && /^-?\d+(?:[.,]\d+)?$/.test(text)) return text.replace(',', '.')
  if (dateTypes.test(kind) && /^\d{8}$/.test(text)) {
    return kind === 'TIMS' ? `'${text.slice(0, 2)}:${text.slice(2, 4)}:${text.slice(4, 6)}'`
      : `'${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}'`
  }
  return `'${text.replaceAll("'", "''")}'`
}

export function abapRowValue(fields, row) {
  const parts = fields.map((field) => `${field.fieldname} = ${abapValue(field.datatype, row?.[field.fieldname])}`)
  return `VALUE #( ${parts.join(' ')} )`
}

export function normalizedQuery(text) {
  return String(text ?? '').trim().toLocaleLowerCase()
}

export function matchesRow(row, columns, query) {
  const needle = normalizedQuery(query)
  if (!needle) return true
  return columns.some((column) => String(row?.[column.name ?? column] ?? '').toLocaleLowerCase().includes(needle))
}

export function compareValues(left, right) {
  const a = left === null || left === undefined ? '' : String(left)
  const b = right === null || right === undefined ? '' : String(right)
  const numeric = /^-?\d+(?:[.,]\d+)?$/
  if (numeric.test(a) && numeric.test(b)) return Number(a.replace(',', '.')) - Number(b.replace(',', '.'))
  return a.localeCompare(b, 'ru', { numeric: true, sensitivity: 'base' })
}

export function sortRows(rows, column, direction = 1) {
  return [...rows].sort((left, right) => compareValues(left?.[column], right?.[column]) * direction)
}

export function typedField(field) {
  const type = String(field?.datatype ?? '').toUpperCase()
  const length = String(field?.leng ?? '').replace(/^0+/, '')
  return length ? `${type}(${length})` : type
}

export function escapeHtml(text) {
  return String(text ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character])
}
