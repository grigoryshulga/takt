const types = [
  { code: 'CLAS', name: 'Класс', icon: 'code', category: 'source' },
  { code: 'INTF', name: 'Интерфейс', icon: 'layers', category: 'source' },
  { code: 'PROG', name: 'Программа', icon: 'file-text', category: 'source' },
  { code: 'INCL', name: 'Инклуд', icon: 'file', category: 'source' },
  { code: 'FUGR', name: 'Группа функций', icon: 'folder', category: 'container' },
  { code: 'FUNC', name: 'Функциональный модуль', icon: 'blocks', category: 'source' },
  { code: 'TABL', name: 'Таблица', icon: 'database', category: 'ddic' },
  { code: 'STRU', name: 'Структура', icon: 'database', category: 'ddic' },
  { code: 'DTEL', name: 'Элемент данных', icon: 'puzzle', category: 'ddic' },
  { code: 'DOMA', name: 'Домен', icon: 'puzzle', category: 'ddic' },
  { code: 'TTYP', name: 'Табличный тип', icon: 'layers', category: 'ddic' },
  { code: 'VIEW', name: 'Ракурс', icon: 'database', category: 'ddic' },
  { code: 'ENQU', name: 'Объект блокировки', icon: 'flag', category: 'ddic' },
  { code: 'SHLP', name: 'Средство поиска', icon: 'search', category: 'ddic' },
  { code: 'MSAG', name: 'Класс сообщений', icon: 'info', category: 'messages' },
  { code: 'DEVC', name: 'Пакет', icon: 'folder', category: 'container' }
]

const aliases = new Map(types.map((info) => [info.code, info]))
for (const [alias, code] of [
  ['CLASS', 'CLAS'], ['INTERFACE', 'INTF'], ['REPORT', 'PROG'], ['INCLUDE', 'INCL'],
  ['FUNCTION', 'FUNC'], ['STRUCTURE', 'STRU']
]) aliases.set(alias, types.find((info) => info.code === code))

/** Canonical 4-character ABAP/DDIC code for a backend alias such as `CLASS` or `STRUCTURE`. */
export function objectTypeCode(type) {
  const value = type.trim().toUpperCase()
  return aliases.get(value)?.code ?? value
}

export function objectTypeInfo(type) {
  return aliases.get(type.trim().toUpperCase())
}

export function objectTypeName(type) {
  return objectTypeInfo(type)?.name
}

export function objectTypeIcon(type) {
  return objectTypeInfo(type)?.icon ?? 'file-text'
}
