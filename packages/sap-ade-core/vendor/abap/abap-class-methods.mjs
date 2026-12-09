import { classParts, sourceText } from '../git/diff.mjs'
import { digest } from '../publish/publication-snapshots.mjs'

import { methodIdentifier } from './abap-names.mjs'
const methodHeader = new RegExp(`^METHOD\\s+(${methodIdentifier})\\s*\\.$`, 'i')
export const partNames = Object.entries(classParts)

function lines(value) {
  return value === '' ? [] : value.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n')
}

export function lineArray(value) {
  return Array.isArray(value) && value.every((line) => typeof line === 'string' && !/[\r\n\0]/.test(line))
}

export const equal = (a, b) => digest(a) === digest(b)

function codeLine(line) {
  if (line.startsWith('*')) return ''
  // Mask ABAP literals before looking for wrapper statements or inline comments.
  return line.replace(/'(?:[^']|'')*'|`(?:[^`]|``)*`/g, '_').split('"', 1)[0].trim()
}

function isBlankLine(line) {
  return /^[ \t]*$/.test(line)
}

function isCommentLine(line) {
  return line.startsWith('*') || /^[ \t]*"/.test(line)
}

function normalizeOutsidePrefix(prefix) {
  let implIdx = prefix.length - 1
  while (implIdx >= 0 && isBlankLine(prefix[implIdx])) implIdx--
  if (implIdx < 0) return prefix
  const implMatch = /^\s*CLASS\s+(\S+)\s+IMPLEMENTATION\s*\.$/i.exec(prefix[implIdx])
  if (!implMatch) return prefix
  const normalizedImpl = `CLASS ${implMatch[1].toUpperCase()} IMPLEMENTATION.`
  let defEndIdx = implIdx - 1
  while (defEndIdx >= 0 && isBlankLine(prefix[defEndIdx])) defEndIdx--
  if (defEndIdx >= 0 && /^\s*ENDCLASS\s*\.$/i.test(prefix[defEndIdx])) {
    return [...prefix.slice(0, defEndIdx), 'ENDCLASS.', '', normalizedImpl]
  }
  return [...prefix.slice(0, implIdx), normalizedImpl]
}

function normalizeOutsideSuffix(suffix) {
  let idx = 0
  while (idx < suffix.length && isBlankLine(suffix[idx])) idx++
  if (idx === suffix.length - 1 && /^\s*ENDCLASS\s*\.$/i.test(suffix[idx])) {
    return ['ENDCLASS.']
  }
  return suffix
}

function canonicalOutside(source, spans) {
  if (!spans.length) return [...source]
  const items = spans.map((span) => ({
    name: span.name,
    leading: [],
    header: source[span.start],
    footer: source[span.end],
    trailing: []
  }))

  let prefixEnd = spans[0].start
  while (prefixEnd > 0 && isCommentLine(source[prefixEnd - 1])) prefixEnd--
  items[0].leading = source.slice(prefixEnd, spans[0].start)
  const prefix = normalizeOutsidePrefix(source.slice(0, prefixEnd))

  for (let i = 1; i < spans.length; i++) {
    const gap = source.slice(spans[i - 1].end + 1, spans[i].start)
    if (gap.some((line) => !isBlankLine(line) && !isCommentLine(line))) {
      return null
    }
    const firstBlank = gap.findIndex((line) => isBlankLine(line))
    if (firstBlank >= 0) {
      if (firstBlank > 0) items[i - 1].trailing = gap.slice(0, firstBlank)
      const rest = gap.slice(firstBlank + 1)
      let restStart = 0
      while (restStart < rest.length && isBlankLine(rest[restStart])) restStart++
      items[i].leading = rest.slice(restStart)
    } else if (gap.length > 0) {
      items[i].leading = gap
    }
  }

  let suffixStart = spans.at(-1).end + 1
  let trailEnd = suffixStart
  while (trailEnd < source.length && isCommentLine(source[trailEnd])) trailEnd++
  if (trailEnd > suffixStart) {
    items.at(-1).trailing = source.slice(suffixStart, trailEnd)
    suffixStart = trailEnd
  }
  const suffix = normalizeOutsideSuffix(source.slice(suffixStart))

  items.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  return [
    ...prefix,
    ['__METHODS__', ...items.map((item) => [item.name, item.leading, item.header, item.footer, item.trailing])],
    ...suffix
  ]
}

export function classMethods(source) {
  const methods = new Map()
  const positionalOutside = []
  const spans = []
  let open = null
  for (const [index, line] of source.entries()) {
    const code = codeLine(line)
    const header = code.match(methodHeader)
    const end = /^ENDMETHOD\s*\.$/i.test(code)
    if (header) {
      const name = header[1].toUpperCase()
      if (open || methods.has(name) || name.length > 61) throw new Error('Границы методов в исходнике неоднозначны.')
      open = { name, start: index }
      positionalOutside.push([line, name])
    } else if (end) {
      if (!open) throw new Error('В исходнике найден ENDMETHOD без METHOD.')
      methods.set(open.name, source.slice(open.start, index + 1))
      spans.push({ name: open.name, start: open.start, end: index })
      positionalOutside.push(line)
      open = null
    } else {
      if (/(?:^|\.\s*)\b(?:METHOD|ENDMETHOD)\b/i.test(code)) {
        throw new Error('Для загрузки отдельного метода его METHOD и ENDMETHOD должны быть на отдельных строках.')
      }
      if (!open) positionalOutside.push(line)
    }
  }
  if (open) throw new Error('В исходнике отсутствует закрывающий ENDMETHOD.')
  const outside = canonicalOutside(source, spans) ?? positionalOutside
  return { methods, outside }
}

export function classSnapshot(files, prefix) {
  return {
    main: lines(files.get(`${prefix}.abap`)),
    parts: Object.fromEntries(partNames.map(([, suffix]) => [
      suffix, files.has(`${prefix}.${suffix}.abap`) ? lines(files.get(`${prefix}.${suffix}.abap`)) : []
    ]))
  }
}

export function selectMethod(before, proposed, checkpoint) {
  const base = classMethods(before.main)
  const local = classMethods(proposed.main)
  if (!equal(base.outside, local.outside) || !equal(before.parts, proposed.parts)) {
    throw new Error('Для загрузки отдельного метода определение класса и его локальные части должны совпадать с Git-базой.')
  }
  const changed = [...base.methods].filter(([method, block]) => !equal(block, local.methods.get(method))).map(([name]) => name)
  if (changed.length > 1 || (checkpoint && changed.some((method) => method !== checkpoint.method))) {
    throw new Error('Правки охватывают несколько методов. Выберите файл класса для загрузки целиком.')
  }
  const method = changed[0] ?? checkpoint?.method
  if (!method || !local.methods.has(method)) throw new Error('В рабочем файле нет изменения тела существующего метода.')
  return { method, block: local.methods.get(method) }
}

export function methodPayload(remote, fullBlock, localBlock, method) {
  const { lines: narrow } = remote
  if (!fullBlock || narrow[0] === undefined || !/^ENDMETHOD\s*\.$/i.test(codeLine(narrow.at(-1)))) {
    throw new Error('Узкое чтение SAP не совпадает с блоком активного класса.')
  }
  const remoteMethod = codeLine(narrow[0]).match(methodHeader)?.[1].toUpperCase()
  if (remoteMethod !== method && remoteMethod !== method.split('~').at(-1)) {
    throw new Error('Узкое чтение SAP вернуло другую обёртку метода.')
  }
  const indentation = (line) => line.match(/^[ \t]*/)[0]
  const fullIndent = indentation(fullBlock[0])
  const methodIndent = indentation(narrow[0])
  const convert = (line) => {
    if (fullIndent === methodIndent || line === '' || line.startsWith('*')) return line
    if (!line.startsWith(fullIndent)) throw new Error('Формат узкого метода отличается от исходника класса.')
    return methodIndent + line.slice(fullIndent.length)
  }
  if (!equal(fullBlock.slice(1, -1).map(convert), narrow.slice(1, -1))) {
    throw new Error('Узкое чтение SAP не совпадает с телом метода в активном классе.')
  }
  return [narrow[0], ...localBlock.slice(1, -1).map(convert), narrow.at(-1)]
}

export function bufferArgs(target, buffer) {
  return {
    ...target, source: sourceText(buffer.main),
    classParts: Object.fromEntries(Object.entries(buffer.parts).filter(([, value]) => value.length))
  }
}
