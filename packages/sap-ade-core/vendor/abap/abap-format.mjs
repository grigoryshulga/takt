// Deterministic, line-preserving ABAP 7.02 formatter.
// The engine only changes leading indentation, blank-line runs, trailing whitespace and,
// on explicit request, reserved keyword case. Literals, comments, pragmas and opaque
// bodies stay byte-for-byte intact, and a token-equivalence guard rejects any other change.

const aggregates = new Set(['COUNT', 'SUM', 'AVG', 'MIN', 'MAX'])
const sectionKeywords = new Set(['EXPORTING', 'IMPORTING', 'CHANGING', 'RETURNING', 'RECEIVING', 'TABLES', 'EXCEPTIONS', 'USING', 'RAISING'])
const structOpener = new Set(['DATA', 'TYPES', 'CONSTANTS', 'STATICS', 'CLASS-DATA'])
const hyphenatedKeywords = new Set([
  'CLASS-DATA', 'CLASS-METHODS', 'CLASS-EVENTS', 'FIELD-SYMBOLS', 'SELECT-OPTIONS', 'END-OF-DEFINITION',
  'SYSTEM-EXCEPTIONS', 'ENHANCEMENT-SECTION', 'END-ENHANCEMENT-SECTION', 'TEST-SEAM', 'END-TEST-SEAM',
  'TEST-INJECTION', 'END-TEST-INJECTION', 'MOVE-CORRESPONDING', 'ADD-CORRESPONDING', 'SUBTRACT-CORRESPONDING',
  'MULTIPLY-CORRESPONDING', 'DIVIDE-CORRESPONDING', 'START-OF-SELECTION', 'END-OF-SELECTION', 'TOP-OF-PAGE',
  'END-OF-PAGE', 'LINE-SELECTION', 'USER-COMMAND', 'SELECTION-SCREEN', 'NO-GAP', 'NO-SIGN', 'NO-ZERO',
  'LEFT-JUSTIFIED', 'RIGHT-JUSTIFIED', 'NON-UNIQUE', 'SORTED', 'END-OF-LINE', 'FUNCTION-POOL'
])
// Uppercase only reserved words: a non-reserved identifier is never rewritten.
const caseKeywords = new Set([...hyphenatedKeywords,
  'ADD', 'ALIAS', 'AND', 'APPEND', 'APPENDING', 'ASSIGN', 'ASSIGNED', 'ASSIGNING', 'AT', 'AUTHORITY-CHECK',
  'ABSTRACT',
  'BEGIN', 'BETWEEN', 'BINARY', 'BLOCK', 'BREAK-POINT', 'BY', 'CALL', 'CASE', 'CATCH', 'CHANGING', 'CHECK',
  'CLASS', 'CLEANUP', 'CLEAR', 'COLLECT', 'COMMIT', 'COMMON', 'COMPONENTS', 'COMPUTE', 'CONCATENATE', 'CONDENSE',
  'CONSTANTS', 'CONTINUE', 'CONTROLS', 'CONVERT', 'CORRESPONDING', 'CREATE', 'DATA', 'DEFAULT', 'DEFINITION', 'DELETE',
  'DESCENDING', 'DESCRIBE', 'DISTINCT', 'DIVIDE', 'DO', 'ELSE', 'ELSEIF', 'END', 'ENDAT', 'ENDCASE', 'ENDCLASS',
  'ENDDO', 'ENDENHANCEMENT', 'ENDEXEC', 'ENDFORM', 'ENDFUNCTION', 'ENDIF', 'ENDINTERFACE', 'ENDLOOP', 'ENDMETHOD',
  'ENDMODULE', 'ENDPROVIDE', 'ENDSELECT', 'ENDTRY', 'ENDWHILE', 'ENHANCEMENT', 'EVENTS', 'EXCEPTIONS', 'EXEC',
  'EXIT', 'EXPORT', 'EXPORTING', 'EXTENSION', 'FIELD-SYMBOLS', 'FINAL', 'FOR', 'FORM', 'FOUND', 'FREE', 'FROM',
  'FUNCTION', 'FUNCTION-POOL', 'GET', 'GROUP', 'HASHED', 'HEADER', 'IF', 'IMPLEMENTATION', 'IMPORT', 'IMPORTING',
  'IN', 'INCLUDE', 'INHERITING', 'INITIAL', 'INNER', 'INSERT', 'INTERFACE', 'INTERFACES', 'INTO', 'IS', 'LANGUAGE',
  'LEAVE', 'LIKE', 'LINE', 'LOOP', 'MACRO', 'MACROS', 'MESSAGE', 'METHOD', 'METHODS', 'MODIFY', 'MODULE', 'MOVE',
  'NEW', 'NOT', 'OBJECT', 'OF', 'ON', 'OPEN', 'OPTIONAL', 'OTHERS', 'PACKAGE', 'PARAMETERS', 'PERFORM', 'PREFERRED', 'PRIVATE',
  'PROCEDURE', 'PROGRAM', 'PROTECTED', 'PROVIDE', 'PUBLIC', 'RAISE', 'RAISING', 'RANGE', 'RANGES', 'READ',
  'RECEIVING', 'REDEFINITION', 'REFERENCE', 'REFRESH', 'REPLACE', 'REPORT', 'RESUMABLE', 'RETURN', 'RETURNING', 'ROLLBACK', 'ROWS', 'SCAN', 'SECTION',
  'SELECT', 'SELECT-OPTIONS', 'SELECTION-SCREEN', 'SET', 'SINGLE', 'SORT', 'SORTED', 'SPLIT', 'STANDARD', 'START',
  'STATICS', 'SUBMIT', 'SUM', 'SYSTEM-EXCEPTIONS', 'TABLE', 'TABLES', 'TEST-INJECTION', 'TEST-SEAM', 'THEN',
  'TIMES', 'TO', 'TOP', 'TOP-OF-PAGE', 'TRANSACTION', 'TRANSPORT', 'TRY', 'TYPE', 'TYPES', 'UNASSIGN', 'UNIQUE',
  'UPDATE', 'UP', 'USING', 'VALUE', 'VALUES', 'WHEN', 'WHERE', 'WHILE', 'WITH', 'WITHOUT', 'WORK', 'WRITE'
])
// A word after one of these declares a name, so it is not cased as a keyword.
const nameKeywords = new Set([
  'DATA', 'TYPES', 'CONSTANTS', 'STATICS', 'CLASS-DATA', 'FIELD-SYMBOLS', 'METHOD', 'FORM', 'FUNCTION',
  'CLASS', 'INTERFACE', 'PERFORM', 'MODULE', 'ENHANCEMENT', 'TEST-SEAM', 'TEST-INJECTION', 'MACRO', 'METHODS',
  'EVENTS', 'CLASS-METHODS', 'CLASS-EVENTS', 'PARAMETERS', 'SELECT-OPTIONS', 'RANGES', 'TABLES', 'ASSIGNING',
  'REFERENCE', 'INTO', 'FROM', 'APPENDING', 'EXPORTING', 'IMPORTING', 'CHANGING', 'RETURNING', 'RECEIVING', 'USING', 'RAISING',
  'EXCEPTIONS', 'TYPE', 'LIKE'
])
const structuralAfterName = new Set([
  'BEGIN', 'END', 'TYPE', 'LIKE', 'VALUE', 'TABLE', 'OF', 'STANDARD', 'SORTED', 'HASHED', 'WITH', 'HEADER', 'LINE',
  'PUBLIC', 'PROTECTED', 'PRIVATE', 'SECTION', 'DEFINITION', 'IMPLEMENTATION', 'INHERITING', 'FINAL', 'ABSTRACT',
  'CREATE', 'DEFERRED', 'LOAD', 'REDEFINITION', 'WHERE', 'AND', 'OR', 'NOT', 'EQ', 'NE', 'LT', 'LE', 'GT', 'GE', 'IN', 'IS',
  'INITIAL', 'BOUND', 'ASSIGNED', 'CORRESPONDING', 'FIELDS', 'UP', 'TO', 'ROWS', 'SINGLE', 'DISTINCT', 'ORDER',
  'GROUP', 'BY', 'ASCENDING', 'DESCENDING', 'EXPORTING', 'IMPORTING', 'CHANGING', 'RETURNING', 'RECEIVING', 'TABLES',
  'EXCEPTIONS', 'USING', 'RAISING', 'OTHERS', 'RESUMABLE', 'PREFERRED', 'REFERENCE'
])
const closers = new Map([
  ['ENDCLASS', ['CLASS_DEF', 'CLASS_IMPL']],
  ['ENDINTERFACE', ['INTERFACE']],
  ['ENDMETHOD', ['METHOD']],
  ['ENDFORM', ['FORM']],
  ['ENDFUNCTION', ['FUNCTION']],
  ['ENDMODULE', ['MODULE']],
  ['ENDENHANCEMENT', ['ENHANCEMENT']],
  ['END-ENHANCEMENT-SECTION', ['ENHANCEMENT_SECTION']],
  ['END-OF-DEFINITION', ['DEFINE']],
  ['END-TEST-SEAM', ['TEST_SEAM']],
  ['END-TEST-INJECTION', ['TEST_INJECTION']],
  ['ENDIF', ['IF']],
  ['ENDCASE', ['CASE']],
  ['ENDLOOP', ['LOOP']],
  ['ENDDO', ['DO']],
  ['ENDWHILE', ['WHILE']],
  ['ENDAT', ['AT']],
  ['ENDPROVIDE', ['PROVIDE']],
  ['ENDON', ['ON_CHANGE']],
  ['ENDSELECT', ['SELECT']],
  ['ENDTRY', ['TRY']],
  ['ENDCATCH', ['CATCH_SYS']],
  ['ENDEXEC', ['EXEC_SQL']]
])
const opaqueClosers = new Map([
  ['ENDEXEC', 'EXEC_SQL'],
  ['END-OF-DEFINITION', 'DEFINE'],
  ['ENDMETHOD', 'AMDP']
])
const opaqueCloserPatterns = new Map([
  ['EXEC_SQL', /^\s*ENDEXEC\s*\./i],
  ['DEFINE', /^\s*END-OF-DEFINITION\s*\./i],
  ['AMDP', /^\s*ENDMETHOD\s*\./i]
])
const alwaysOpaqueOpeners = new Set(['EXEC', 'DEFINE'])

const isWordStart = (ch) => ch !== undefined && /[A-Za-z_/<>]/.test(ch)
const isWordPart = (ch) => ch !== undefined && /[A-Za-z0-9_/$<>]/.test(ch)
const trailing = /[ \t]+$/
const controls = /[\x00-\x08\x0b-\x1f\x7f]/g

function normalize(source) {
  const text = source.replace(/\r\n?/g, '\n')
  const lines = text.split('\n')
  if (lines.length && lines.at(-1) === '') lines.pop()
  return lines
}

function lexLine(line, state, warnings) {
  const tokens = []
  const templateText = state.templateStack.length > 0 && state.templateStack.at(-1).kind === 'TEMPLATE_TEXT'
  const topLevel = state.templateStack.length === 0
  const templateExpression = state.templateStack.at(-1)?.kind === 'TEMPLATE_EXPR'
  let contentStart = 0
  if (!templateText) while (contentStart < line.length && (line[contentStart] === ' ' || line[contentStart] === '\t')) contentStart++
  const preserveLeading = templateText
  let opaqueLine = false
  // A column-one asterisk is a full-line comment even while a multiline template
  // expression keeps the template stack non-empty.
  if ((topLevel || templateExpression) && contentStart === 0 && line.startsWith('*')) {
    return { kind: 'comment-full', content: line.replace(trailing, ''), tokens, preserveLeading: false, warnings }
  }
  if (topLevel && contentStart === line.length) {
    return { kind: 'blank', content: '', tokens, preserveLeading: false, warnings }
  }
  if (topLevel && line[contentStart] === '"') {
    return { kind: 'comment-standalone', content: line.slice(contentStart).replace(trailing, ''), tokens, preserveLeading: false, warnings }
  }
  let index = templateText ? 0 : contentStart
  let mode = templateText ? 'TEMPLATE_TEXT' : 'CODE'
  let quoteStart = -1
  const push = (kind, raw, upper) => tokens.push({ kind, raw, ...(upper === undefined ? {} : { upper }) })
  const emitWord = () => {
    const start = index
    index++
    while (index < line.length && isWordPart(line[index])) index++
    // A known hyphenated ABAP keyword is lexed as one word; otherwise `-` is a selector.
    while (line[index] === '-') {
      const segment = line.slice(index + 1).split(/[^A-Za-z0-9_$<>]/)[0]
      if (!segment) break
      const candidate = `${line.slice(start, index)}-${segment}`.toUpperCase()
      if (![...hyphenatedKeywords].some((keyword) => keyword === candidate || keyword.startsWith(`${candidate}-`))) break
      index += 1 + segment.length
    }
    const raw = line.slice(start, index)
    const afterSelector = tokens.at(-1)?.kind === 'SELECTOR'
    push('WORD', raw, raw.toUpperCase())
    tokens[tokens.length - 1].afterSelector = afterSelector
  }
  while (index < line.length) {
    const ch = line[index]
    if (mode === 'TEMPLATE_TEXT') {
      if (ch === '\\') {
        // A trailing backslash at the end of a physical line is part of the template
        // text and must never stall the scanner without advancing.
        if (index + 1 < line.length) {
          push('TEMPLATE_TEXT', line.slice(index, index + 2))
          index += 2
        } else {
          push('TEMPLATE_TEXT', '\\')
          index++
        }
        continue
      }
      if (ch === '{') {
        push('LBRACE', '{')
        state.templateStack.push({ kind: 'TEMPLATE_EXPR', braceDepth: 1 })
        mode = 'CODE'
        index++
        continue
      }
      if (ch === '|') {
        push('PIPE', '|')
        state.templateStack.pop()
        mode = state.templateStack.at(-1)?.kind === 'TEMPLATE_EXPR' ? 'CODE' : 'CODE'
        index++
        continue
      }
      const start = index
      while (index < line.length && !['\\', '{', '|'].includes(line[index])) index++
      if (index > start) push('TEMPLATE_TEXT', line.slice(start, index))
      continue
    }
    if (mode === 'PRAGMA') {
      const start = index - 2
      while (index < line.length && /[A-Za-z0-9_]/.test(line[index])) index++
      if (line[index] === '[') {
        const bracket = line.indexOf(']', index)
        index = bracket === -1 ? line.length : bracket + 1
      }
      push('PRAGMA', line.slice(start, index))
      mode = 'CODE'
      continue
    }
    if (mode === 'INLINE_COMMENT') {
      push('INLINE_COMMENT', line.slice(index).replace(trailing, ''))
      index = line.length
      break
    }
    if (mode === 'SINGLE_QUOTE' || mode === 'BACKTICK') {
      const quote = mode === 'SINGLE_QUOTE' ? "'" : '`'
      if (ch === quote) {
        if (line[index + 1] === quote) {
          index += 2
          continue
        }
        push(mode === 'SINGLE_QUOTE' ? 'SINGLE_QUOTE' : 'BACKTICK', line.slice(quoteStart, index + 1))
        index++
        mode = 'CODE'
        continue
      }
      index++
      continue
    }
    if (ch === '"') {
      push('INLINE_COMMENT', line.slice(index).replace(trailing, ''))
      index = line.length
      break
    }
    if (ch === '#' && line[index + 1] === '#') {
      index += 2
      mode = 'PRAGMA'
      continue
    }
    if (ch === "'" || ch === '`') {
      mode = ch === "'" ? 'SINGLE_QUOTE' : 'BACKTICK'
      quoteStart = index
      index++
      continue
    }
    if (ch === '|') {
      push('PIPE', '|')
      state.templateStack.push({ kind: 'TEMPLATE_TEXT' })
      mode = 'TEMPLATE_TEXT'
      index++
      continue
    }
    if (ch === '{' && state.templateStack.at(-1)?.kind === 'TEMPLATE_EXPR') {
      push('LBRACE', '{')
      state.templateStack.at(-1).braceDepth++
      index++
      continue
    }
    if (ch === '}' && state.templateStack.at(-1)?.kind === 'TEMPLATE_EXPR') {
      push('RBRACE', '}')
      state.templateStack.at(-1).braceDepth--
      if (state.templateStack.at(-1).braceDepth === 0) {
        state.templateStack.pop()
        mode = 'TEMPLATE_TEXT'
      }
      index++
      continue
    }
    if (ch === ' ' || ch === '\t') {
      index++
      continue
    }
    if (ch === '.') {
      push('PERIOD', '.')
      index++
      continue
    }
    if (ch === ':') {
      push('COLON', ':')
      index++
      continue
    }
    if (ch === ',') {
      push('COMMA', ',')
      index++
      continue
    }
    if (ch === '(') {
      push('LPAREN', '(')
      index++
      continue
    }
    if (ch === ')') {
      push('RPAREN', ')')
      index++
      continue
    }
    if (ch === '=' && line[index + 1] === '>') {
      push('SELECTOR', '=>')
      index += 2
      continue
    }
    if (ch === '-' && line[index + 1] === '>') {
      push('SELECTOR', '->')
      index += 2
      continue
    }
    if (ch === '-' && (isWordPart(line[index - 1] ?? '') || line[index - 1] === ')')) {
      push('SELECTOR', '-')
      index++
      continue
    }
    if (ch === '~') {
      push('SELECTOR', '~')
      index++
      continue
    }
    if (isWordStart(ch) && !(ch === '/' && !/[A-Za-z]/.test(line[index + 1] ?? ''))) {
      emitWord()
      continue
    }
    push('OP', ch)
    index++
  }
  if (mode === 'SINGLE_QUOTE' || mode === 'BACKTICK') {
    warnings.add(mode === 'SINGLE_QUOTE' ? 'unterminated-single-quote' : 'unterminated-backtick')
    push(mode === 'SINGLE_QUOTE' ? 'SINGLE_QUOTE' : 'BACKTICK', line.slice(quoteStart))
    opaqueLine = true
    mode = 'CODE'
  }
  return {
    kind: 'code', content: line.slice(contentStart), tokens, preserveLeading,
    opaqueLine, endsInTemplateText: state.templateStack.at(-1)?.kind === 'TEMPLATE_TEXT'
  }
}

function annotated(tokens) {
  const result = []
  let depth = 0
  for (const token of tokens) {
    if (token.kind === 'RPAREN') {
      depth = Math.max(0, depth - 1)
      result.push({ token, depth })
    } else {
      result.push({ token, depth })
      if (token.kind === 'LPAREN') depth++
    }
  }
  return result
}

function topOf(tokens) {
  return annotated(tokens).filter(({ token, depth }) => depth === 0 && token.kind !== 'PRAGMA')
}

function wordsOf(top) {
  return top.filter(({ token }) => token.kind === 'WORD').map(({ token }) => token.upper)
}

function hasSequence(words, sequence) {
  for (let index = 0; index + sequence.length <= words.length; index++) {
    if (sequence.every((word, offset) => words[index + offset] === word)) return true
  }
  return false
}

const wordAt = (tokens, index) => tokens[index]?.kind === 'WORD' ? tokens[index].upper : undefined

function hasAdjacentWords(tokens, sequence) {
  for (let index = 0; index + sequence.length <= tokens.length; index++) {
    if (sequence.every((word, offset) => wordAt(tokens, index + offset) === word)) return true
  }
  return false
}

export function opensSelectBlock(tokens) {
  const top = topOf(tokens)
  // Inline comments between clause words are whitespace for classification, while
  // operators such as `=` must stay visible so `package = size` is not PACKAGE SIZE.
  const clauseTop = top.filter(({ token }) => token.kind !== 'INLINE_COMMENT')
  const flat = clauseTop.map(({ token }) => token)
  const words = wordsOf(top)
  if (words[0] !== 'SELECT') return false
  const hasSingle = wordAt(flat, 1) === 'SINGLE'
  const hasIntoTable = flat.some((token, index) => {
    if (token.kind !== 'WORD' || (token.upper !== 'INTO' && token.upper !== 'APPENDING')) return false
    let next = index + 1
    if (wordAt(flat, next) === 'CORRESPONDING' && wordAt(flat, next + 1) === 'FIELDS' &&
        wordAt(flat, next + 2) === 'OF') next += 3
    return wordAt(flat, next) === 'TABLE'
  })
  // Token adjacency keeps a `=` separator from turning `WHERE package = size` into
  // the PACKAGE SIZE clause.
  const hasGroupBy = hasAdjacentWords(flat, ['GROUP', 'BY'])
  const hasPackageSize = hasAdjacentWords(flat, ['PACKAGE', 'SIZE'])
  const isPureAggregate = (() => {
    if (hasGroupBy) return false
    const stop = clauseTop.findIndex(({ token }) => token.kind === 'WORD' && ['FROM', 'INTO', 'APPENDING'].includes(token.upper))
    if (stop < 0) return false
    let start = clauseTop.findIndex(({ token }) => token.kind === 'WORD' && token.upper === 'SELECT') + 1
    if (clauseTop[start]?.token.kind === 'WORD' && clauseTop[start].token.upper === 'DISTINCT') start++
    const list = clauseTop.slice(start, stop)
    if (!list.length) return false
    const segments = [[]]
    for (const item of list) {
      if (item.token.kind === 'COMMA') segments.push([])
      else segments.at(-1).push(item)
    }
    return segments.every((segment) => {
      const index = segment.findIndex(({ token }) => token.kind === 'WORD')
      if (index < 0 || !aggregates.has(segment[index].token.upper)) return false
      return segment[index + 1]?.token.kind === 'LPAREN'
    })
  })()
  return !hasSingle && (!hasIntoTable || hasPackageSize) && !isPureAggregate
}

function startsEndOf(tokens) {
  const words = tokens.filter((token) => token.kind === 'WORD').slice(0, 2).map((token) => token.upper)
  return words[0] === 'END' && words[1] === 'OF'
}

// Net BEGIN OF / END OF change on one physical line. The leading END OF is already
// applied before indentation, so it is skipped here while a later BEGIN OF still opens.
function chainDepthDelta(tokens, skipLeadingEnd) {
  let delta = 0
  let skipped = false
  for (let index = 0; index + 1 < tokens.length; index++) {
    if (tokens[index].kind !== 'WORD' || tokens[index + 1].kind !== 'WORD') continue
    const pair = `${tokens[index].upper} ${tokens[index + 1].upper}`
    if (pair === 'BEGIN OF') delta++
    else if (pair === 'END OF') {
      if (skipLeadingEnd && !skipped) { skipped = true; continue }
      delta--
    }
  }
  return delta
}

function canonical(source, keywordCase) {
  const tokens = []
  const state = { templateStack: [], quote: null }
  const warnings = new Set()
  for (const line of normalize(source)) {
    const blob = lexLine(line, state, warnings)
    if (blob.kind === 'blank') continue
    if (blob.kind === 'comment-full') {
      tokens.push({ kind: 'COMMENT_FULL', value: blob.content.replace(trailing, '') })
      continue
    }
    if (blob.kind === 'comment-standalone') {
      tokens.push({ kind: 'COMMENT_STANDALONE', value: blob.content.replace(trailing, '') })
      continue
    }
    for (const token of blob.tokens) {
      if (token.kind === 'INLINE_COMMENT') tokens.push({ kind: 'COMMENT_INLINE', value: token.raw.replace(trailing, '') })
      else if (token.kind === 'WORD') tokens.push({ kind: 'WORD', value: keywordCase === 'preserve' ? token.raw : token.upper })
      else tokens.push({ kind: token.kind, value: token.raw })
    }
  }
  return tokens
}

function assertEquivalent(before, after, keywordCase) {
  const left = canonical(before, keywordCase)
  const right = canonical(after, keywordCase)
  if (left.length !== right.length || left.some((token, index) =>
    token.kind !== right[index].kind || token.value !== right[index].value)) {
    throw new Error('ABAP formatter internal guard rejected an unexpected token change.')
  }
}

function hunkHeader(startOld, countOld, startNew, countNew) {
  const range = (start, count) => `${count === 0 ? start - 1 : start},${count}`
  return `@@ -${range(startOld, countOld)} +${range(startNew, countNew)} @@`
}

export function boundedLineDiff(left, right, { maxDepth = 4_000, maxCells = 200_000, maxLines = 50_000 } = {}) {
  const n = left.length
  const m = right.length
  if (n + m > maxLines) return { ops: null, truncated: true }
  const max = Math.min(n + m, maxDepth)
  const v = new Map([[1, 0]])
  const trace = []
  let cells = 0
  for (let depth = 0; depth <= max; depth++) {
    cells += v.size
    // Stop before the retained frontier can exhaust the worker heap.
    if (cells > maxCells) return { ops: null, truncated: true }
    trace.push(new Map(v))
    for (let k = -depth; k <= depth; k += 2) {
      const down = v.get(k + 1) ?? Number.NEGATIVE_INFINITY
      const rightward = v.get(k - 1) ?? Number.NEGATIVE_INFINITY
      let x = k === -depth || (k !== depth && rightward < down) ? down : rightward + 1
      let y = x - k
      while (x < n && y < m && left[x] === right[y]) { x++; y++ }
      v.set(k, x)
      if (x >= n && y >= m) return { ops: backtrack(trace, left, right, depth), truncated: false }
    }
  }
  return { ops: null, truncated: true }
}

export function lineDiff(left, right, options = {}) {
  return boundedLineDiff(left, right, options).ops ?? []
}

function backtrack(trace, left, right, depth) {
  const ops = []
  let x = left.length
  let y = right.length
  for (let level = depth; level > 0; level--) {
    const layer = trace[level]
    const k = x - y
    const down = layer.get(k + 1) ?? Number.NEGATIVE_INFINITY
    const rightward = layer.get(k - 1) ?? Number.NEGATIVE_INFINITY
    const previous = k === -level || (k !== level && rightward < down) ? k + 1 : k - 1
    const prevX = layer.get(previous) ?? 0
    const prevY = prevX - previous
    while (x > prevX && y > prevY) { ops.push({ type: 'same', text: left[--x] }); y-- }
    if (x === prevX) ops.push({ type: 'add', text: right[--y] })
    else ops.push({ type: 'del', text: left[--x] })
  }
  while (x > 0 && y > 0) { ops.push({ type: 'same', text: left[--x] }); y-- }
  while (x > 0) ops.push({ type: 'del', text: left[--x] })
  while (y > 0) ops.push({ type: 'add', text: right[--y] })
  return ops.reverse()
}

export function boundedUnifiedDiff(before, after, path, { context = 3, ...budget } = {}) {
  const left = normalize(before)
  const right = normalize(after)
  const result = boundedLineDiff(left, right, budget)
  if (!result.ops) return { diff: '', truncated: true }
  const ops = result.ops
  const changed = ops.flatMap((op, index) => op.type === 'same' ? [] : [index])
  if (!changed.length) return { diff: '', truncated: false }
  const groups = []
  let start = changed[0]
  let end = changed[0]
  for (const index of changed.slice(1)) {
    if (index - end <= context * 2 + 1) end = index
    else { groups.push([start, end]); start = index; end = index }
  }
  groups.push([start, end])
  let oldLine = 1
  let newLine = 1
  let cursor = 0
  const output = [`--- a/${path}`, `+++ b/${path}`]
  for (const [first, last] of groups) {
    const from = Math.max(0, first - context)
    const to = Math.min(ops.length, last + context + 1)
    for (; cursor < from; cursor++) {
      if (ops[cursor].type !== 'add') oldLine++
      if (ops[cursor].type !== 'del') newLine++
    }
    const body = []
    let oldCount = 0
    let newCount = 0
    for (; cursor < to; cursor++) {
      const op = ops[cursor]
      if (op.type === 'same') { body.push(` ${op.text}`); oldCount++; newCount++ }
      else if (op.type === 'del') { body.push(`-${op.text}`); oldCount++ }
      else { body.push(`+${op.text}`); newCount++ }
    }
    output.push(hunkHeader(oldLine, oldCount, newLine, newCount), ...body)
    oldLine += oldCount
    newLine += newCount
  }
  return { diff: `${output.join('\n')}\n`, truncated: false }
}

export function unifiedDiff(before, after, path, options = {}) {
  return boundedUnifiedDiff(before, after, path, options).diff
}

export function formatAbap(source, options = {}) {
  const indentSize = Number.isInteger(options.indentSize) ? options.indentSize : 2
  const keywordCase = ['upper', 'lower'].includes(options.keywordCase) ? options.keywordCase : 'preserve'
  if (indentSize < 2 || indentSize > 4) throw new Error('Indent size must be 2, 3 or 4 spaces.')
  if (typeof source !== 'string') throw new TypeError('ABAP source must be a string.')
  if (source.includes('\0')) throw new Error('ABAP source must not contain NUL characters.')
  if (source === '') return { formatted: '', changed: false, linesChanged: 0, totalLines: 0, warnings: [] }
  const lines = normalize(source)
  const warnings = new Set()
  const state = { templateStack: [], quote: null, opaque: null }
  const out = []
  const blockStack = []
  let blankRun = 0
  let statement = null
  let depth = 0
  const size = indentSize
  const limit = () => blockStack.some((tag) => ['METHOD', 'FORM', 'FUNCTION', 'MODULE'].includes(tag)) ? 1 : 2
  const emitBlank = () => {
    if (!out.length || blankRun >= limit()) return
    out.push('')
    blankRun++
  }
  const emit = (text, preserve) => {
    out.push(preserve ? text : text.replace(trailing, ''))
    blankRun = 0
  }
  const warn = (message) => warnings.add(message)
  const tolerated = new Map([
    ['ENDCLASS', new Set(['CLASS_SECTION'])],
    ['ENDCASE', new Set(['WHEN'])]
  ])
  const unwind = (head, tags) => {
    const index = blockStack.findLastIndex((tag) => tags.includes(tag))
    if (index < 0) {
      if (head === 'ENDSELECT') { warn('unbalanced-block:ENDSELECT'); return depth }
      blockStack.length = 0
      warn(`unbalanced-block:${head}`)
      return 0
    }
    const allowed = tolerated.get(head) ?? new Set()
    if (blockStack.slice(index + 1).some((tag) => !allowed.has(tag))) warn(`unbalanced-block:${head}`)
    blockStack.length = index
    return blockStack.length
  }
  const before = (tokens) => {
    const words = wordsOf(topOf(tokens))
    const head = words[0]
    if (!head) return depth
    if (closers.has(head)) {
      const lineDepth = unwind(head, closers.get(head))
      depth = blockStack.length
      return lineDepth
    }
    if (head === 'ELSE' || head === 'ELSEIF') return blockStack.at(-1) === 'IF' ? Math.max(0, depth - 1) : depth
    if (head === 'WHEN') {
      if (blockStack.at(-1) === 'WHEN') { blockStack.pop(); depth = blockStack.length; return depth }
      return depth
    }
    if (head === 'CATCH' && words[1] !== 'SYSTEM-EXCEPTIONS') return blockStack.at(-1) === 'TRY' ? Math.max(0, depth - 1) : depth
    if (head === 'CLEANUP') return blockStack.at(-1) === 'TRY' ? Math.max(0, depth - 1) : depth
    if (structOpener.has(head)) {
      const chained = tokens.some((token) => token.kind === 'COLON')
      if (!chained && words[1] === 'END' && words[2] === 'OF' && blockStack.at(-1) === 'STRUCT_DEF') {
        blockStack.pop()
        depth = blockStack.length
        return depth
      }
    }
    return depth
  }
  const after = (tokens) => {
    const words = wordsOf(topOf(tokens))
    const head = words[0]
    if (!head) return
    if (head === 'CLASS' && words.includes('DEFINITION') &&
        !(words.includes('DEFERRED') || words.includes('LOAD') || (words.includes('LOCAL') && words.includes('FRIENDS')))) {
      blockStack.push('CLASS_DEF')
    } else if (head === 'CLASS' && words.includes('IMPLEMENTATION')) {
      blockStack.push('CLASS_IMPL')
    } else if (head === 'INTERFACE' && !(words.includes('DEFERRED') || words.includes('LOAD'))) {
      blockStack.push('INTERFACE')
    } else if (head === 'PUBLIC' || head === 'PROTECTED' || head === 'PRIVATE') {
      if (words[1] === 'SECTION') blockStack.push('CLASS_SECTION')
    } else if (head === 'METHOD') {
      blockStack.push('METHOD')
      if (words.includes('DATABASE') && (words.includes('PROCEDURE') || words.includes('FUNCTION'))) {
        if (state.opaque === null) state.opaque = 'AMDP'
      }
    } else if (head === 'FORM') blockStack.push('FORM')
    else if (head === 'FUNCTION') blockStack.push('FUNCTION')
    else if (head === 'MODULE') blockStack.push('MODULE')
    else if (head === 'ENHANCEMENT') blockStack.push('ENHANCEMENT')
    else if (head === 'ENHANCEMENT-SECTION') blockStack.push('ENHANCEMENT_SECTION')
    else if (head === 'TEST-SEAM') blockStack.push('TEST_SEAM')
    else if (head === 'TEST-INJECTION') blockStack.push('TEST_INJECTION')
    else if (head === 'DEFINE') {
      blockStack.push('DEFINE')
      if (state.opaque === null) state.opaque = 'DEFINE'
    } else if (head === 'IF') blockStack.push('IF')
    else if (head === 'CASE') blockStack.push('CASE')
    else if (head === 'WHEN') blockStack.push('WHEN')
    else if (head === 'LOOP') blockStack.push('LOOP')
    else if (head === 'DO') blockStack.push('DO')
    else if (head === 'WHILE') blockStack.push('WHILE')
    else if (head === 'TRY') blockStack.push('TRY')
    else if (head === 'CATCH' && words[1] === 'SYSTEM-EXCEPTIONS') blockStack.push('CATCH_SYS')
    else if (head === 'PROVIDE') blockStack.push('PROVIDE')
    else if (head === 'ON' && words[1] === 'CHANGE') blockStack.push('ON_CHANGE')
    else if (head === 'AT' && (['FIRST', 'LAST', 'NEW'].includes(words[1]) || (words[1] === 'END' && words[2] === 'OF'))) {
      blockStack.push('AT')
    } else if (head === 'EXEC' && words[1] === 'SQL') {
      blockStack.push('EXEC_SQL')
      if (state.opaque === null) state.opaque = 'EXEC_SQL'
    } else if (head === 'SELECT' && opensSelectBlock(tokens)) blockStack.push('SELECT')
    if (!alwaysOpaqueOpeners.has(head) && head !== 'METHOD' && head !== 'SELECT') {
      const chained = tokens.some((token) => token.kind === 'COLON')
      if (!chained && structOpener.has(head) && hasSequence(words, ['BEGIN', 'OF'])) blockStack.push('STRUCT_DEF')
    }
    depth = blockStack.length
  }
  const finish = (tokens) => {
    after(tokens)
    const head = wordsOf(topOf(tokens))[0]
    if (head && opaqueClosers.has(head) && state.opaque !== null) {
      const expected = opaqueClosers.get(head)
      if (expected === 'AMDP' ? state.opaque === 'AMDP' || state.opaque === 'METHOD' : state.opaque === expected) state.opaque = null
    }
    if (head === 'END-OF-DEFINITION' && state.opaque === 'DEFINE') state.opaque = null
  }
  const start = (tokens) => {
    const words = wordsOf(topOf(tokens))
    const head = words[0]
    let lineDepth = depth
    if (head === 'ELSE' || head === 'ELSEIF') lineDepth = before(tokens)
    else if (head === 'CATCH' && words[1] !== 'SYSTEM-EXCEPTIONS') lineDepth = before(tokens)
    else if (head === 'CLEANUP') lineDepth = before(tokens)
    else if (head && closers.has(head)) lineDepth = before(tokens)
    else if (head === 'WHEN') lineDepth = before(tokens)
    else if ((head === 'PUBLIC' || head === 'PROTECTED' || head === 'PRIVATE') && words[1] === 'SECTION') {
      if (blockStack.at(-1) === 'CLASS_SECTION') { blockStack.pop(); depth = blockStack.length }
      lineDepth = depth
    } else if (structOpener.has(head) && !tokens.some((token) => token.kind === 'COLON') &&
      words[1] === 'END' && words[2] === 'OF' && blockStack.at(-1) === 'STRUCT_DEF') {
      lineDepth = before(tokens)
    }
    statement = {
      baseDepth: lineDepth, tokens: [], chained: false, beginOfDepth: 0, paramSection: false, first: true
    }
    return lineDepth
  }
  const consumes = (tokens) => {
    let index = 0
    while (index < tokens.length) {
      if (!statement) {
        while (index < tokens.length && tokens[index].kind === 'INLINE_COMMENT') index++
        if (index >= tokens.length) return
        const lineDepth = start(tokens.slice(index))
        if (statement) statement.baseDepth = lineDepth
      }
      if (!statement) return
      const period = tokens.findIndex((token, position) => position >= index && token.kind === 'PERIOD')
      if (period < 0) {
        statement.tokens.push(...tokens.slice(index))
        if (!statement.chained && tokens.slice(index).some((token) => token.kind === 'COLON')) statement.chained = true
        return
      }
      const slice = tokens.slice(index, period + 1)
      statement.tokens.push(...slice)
      if (!statement.chained && slice.some((token) => token.kind === 'COLON')) statement.chained = true
      const complete = statement
      statement = null
      finish(complete.tokens)
      index = period + 1
    }
  }
  for (const line of lines) {
    if (state.opaque !== null) {
      if (!opaqueCloserPatterns.get(state.opaque)?.test(line)) {
        out.push(line)
        continue
      }
    }
    const blob = lexLine(line, state, warnings)
    const wordState = { keywordCase }
    if (blob.kind === 'blank') {
      emitBlank()
      continue
    }
    if (blob.kind === 'comment-full') {
      emit(blob.content, false)
      continue
    }
    if (blob.kind === 'comment-standalone') {
      emit(`${' '.repeat(depth * size)}${blob.content}`, false)
      continue
    }
    if (blob.preserveLeading || blob.opaqueLine) {
      emit(line, true)
    } else {
      let indentDepth
      if (!statement) {
        indentDepth = start(blob.tokens)
      } else {
        statement.first = false
        if (statement.chained) {
          if (startsEndOf(blob.tokens) && statement.beginOfDepth > 0) statement.beginOfDepth--
          indentDepth = statement.baseDepth + 1 + statement.beginOfDepth
        } else {
          const firstWord = blob.tokens.find((token) => token.kind === 'WORD')?.upper
          if (sectionKeywords.has(firstWord)) {
            statement.paramSection = true
            indentDepth = statement.baseDepth + 1
          } else {
            indentDepth = statement.baseDepth + (statement.paramSection ? 2 : 1)
          }
        }
      }
      const text = `${' '.repeat(indentDepth * size)}${blob.content}`
      // Apply optional keyword case to the leading code segment of the line only.
      let outputText = text
      if (keywordCase !== 'preserve' && !blob.endsInTemplateText) {
        outputText = `${' '.repeat(indentDepth * size)}${caseLine(blob.tokens, blob.content, wordState) ?? blob.content}`
      }
      emit(outputText, blob.endsInTemplateText)
      consumes(blob.tokens)
      if (statement?.chained) {
        statement.beginOfDepth = Math.max(0,
          statement.beginOfDepth + chainDepthDelta(blob.tokens, startsEndOf(blob.tokens)))
      }
      continue
    }
    consumes(blob.tokens)
    if (statement?.chained) {
      statement.beginOfDepth = Math.max(0,
        statement.beginOfDepth + chainDepthDelta(blob.tokens, startsEndOf(blob.tokens)))
    }
  }
  while (out.length && out.at(-1) === '') out.pop()
  const formatted = out.length ? `${out.join('\n')}\n` : ''
  let linesChanged = 0
  const outputLines = formatted ? formatted.slice(0, -1).split('\n') : []
  const length = Math.max(lines.length, outputLines.length)
  for (let index = 0; index < length; index++) if (lines[index] !== outputLines[index]) linesChanged++
  const changed = formatted !== source
  if (changed) assertEquivalent(source, formatted, keywordCase)
  return { formatted, changed, linesChanged, totalLines: lines.length, warnings: [...warnings] }
}

// Rebuild only the code prefix of one physical line so comments, literals and pragmas
// keep their exact bytes while reserved keywords take the requested case.
function caseLine(tokens, content, state) {
  let cursor = 0
  let output = ''
  let identifierExpected = false
  let prevUpper = ''
  for (const token of tokens) {
    if (token.kind === 'INLINE_COMMENT') break
    const position = content.indexOf(token.raw, cursor)
    if (position < 0) return null
    output += content.slice(cursor, position)
    if (token.kind === 'WORD') {
      const isKeyword = (caseKeywords.has(token.upper) || (prevUpper === 'PREFERRED' && token.upper === 'PARAMETER')) &&
        !token.afterSelector && !(identifierExpected && !structuralAfterName.has(token.upper))
      const replacement = isKeyword ? (state.keywordCase === 'upper' ? token.raw.toUpperCase() : token.raw.toLowerCase()) : token.raw
      output += replacement
      identifierExpected = nameKeywords.has(token.upper) || (prevUpper === 'PREFERRED' && token.upper === 'PARAMETER')
      prevUpper = token.upper
    } else {
      output += token.raw
      if (token.kind !== 'PRAGMA') {
        identifierExpected = false
        prevUpper = ''
      }
    }
    cursor = position + token.raw.length
  }
  return output + content.slice(cursor)
}
