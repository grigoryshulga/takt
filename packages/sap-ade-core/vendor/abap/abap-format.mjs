// Deterministic ABAP 7.02 formatter aligned with SAP Class Builder / abapGit serialization.
// Changes leading indentation, blank-line runs, trailing whitespace, optional reserved
// keyword case, and canonical global-class formatting (UPPERCASE ASCII alphabetical method
// order in CLASS ... IMPLEMENTATION, UPPERCASE structural ENDCLASS./CLASS ... IMPLEMENTATION.
// wrappers, and Class Builder blank-line spacing). Literals, comments, pragmas and opaque
// bodies stay byte-for-byte intact, comments attached to methods move with their methods,
// and a token-equivalence guard rejects any unexpected token change.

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

function canonicalLines(lines, keywordCase, caseInsensitiveLines = null) {
  const tokens = []
  const state = { templateStack: [], quote: null }
  const warnings = new Set()
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx]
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
    const ignoreCase = keywordCase !== 'preserve' || (caseInsensitiveLines !== null && caseInsensitiveLines.has(lineIdx))
    for (const token of blob.tokens) {
      if (token.kind === 'INLINE_COMMENT') tokens.push({ kind: 'COMMENT_INLINE', value: token.raw.replace(trailing, '') })
      else if (token.kind === 'WORD') tokens.push({ kind: 'WORD', value: ignoreCase ? token.upper : token.raw })
      else tokens.push({ kind: token.kind, value: token.raw })
    }
  }
  return tokens
}

function canonical(source, keywordCase, caseInsensitiveLines = null) {
  return canonicalLines(normalize(source), keywordCase, caseInsensitiveLines)
}

function equalTokenLists(left, right) {
  return left.length === right.length && left.every((token, index) =>
    token.kind === right[index].kind && token.value === right[index].value)
}

function readQualifiedName(tokens, startIndex) {
  let index = startIndex
  if (tokens[index]?.kind === 'OP' && tokens[index].raw === '!') index++
  if (tokens[index]?.kind !== 'WORD') return { name: null, next: startIndex }
  let name = tokens[index].upper
  index++
  if (tokens[index]?.kind === 'SELECTOR' && tokens[index].raw === '~' && tokens[index + 1]?.kind === 'WORD') {
    name = `${name}~${tokens[index + 1].upper}`
    index += 2
  }
  return { name, next: index }
}

function parseClassDefinitions(lines) {
  const definitions = new Map()
  const state = { templateStack: [], quote: null, opaque: null }
  const warnings = new Set()
  let current = null
  let stmtTokens = []
  let stmtStartLine = -1

  const flushStatement = (tokens, startLine, endLine) => {
    const words = wordsOf(topOf(tokens))
    const head = words[0]
    if (!head) return
    if (!current) {
      if (head === 'CLASS' && words.includes('DEFINITION') &&
          !(words.includes('DEFERRED') || words.includes('LOAD') || (words.includes('LOCAL') && words.includes('FRIENDS')))) {
        const className = words[1]
        if (className) {
          current = {
            name: className,
            isPublic: words.includes('PUBLIC'),
            startLine,
            endLine: -1
          }
        }
      }
      return
    }
    if (head === 'ENDCLASS') {
      current.endLine = endLine
      definitions.set(current.name, {
        name: current.name,
        isPublic: current.isPublic,
        startLine: current.startLine,
        endLine: current.endLine
      })
      current = null
    }
  }

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx]
    if (state.opaque !== null) {
      if (!opaqueCloserPatterns.get(state.opaque)?.test(line)) continue
    }
    const blob = lexLine(line, state, warnings)
    if (blob.kind !== 'code') continue
    let index = 0
    while (index < blob.tokens.length) {
      if (!stmtTokens.length) {
        while (index < blob.tokens.length && blob.tokens[index].kind === 'INLINE_COMMENT') index++
        if (index >= blob.tokens.length) break
        stmtStartLine = lineIdx
      }
      const period = blob.tokens.findIndex((token, pos) => pos >= index && token.kind === 'PERIOD')
      if (period < 0) {
        stmtTokens.push(...blob.tokens.slice(index))
        break
      }
      stmtTokens.push(...blob.tokens.slice(index, period + 1))
      const words = wordsOf(topOf(stmtTokens))
      const head = words[0]
      if (head === 'EXEC' && words[1] === 'SQL' && state.opaque === null) state.opaque = 'EXEC_SQL'
      else if (head === 'DEFINE' && state.opaque === null) state.opaque = 'DEFINE'
      else if (head === 'METHOD' && words.includes('DATABASE') && (words.includes('PROCEDURE') || words.includes('FUNCTION')) && state.opaque === null) state.opaque = 'AMDP'
      else if (head && opaqueClosers.has(head) && state.opaque === opaqueClosers.get(head)) state.opaque = null
      flushStatement(stmtTokens, stmtStartLine, lineIdx)
      stmtTokens = []
      stmtStartLine = -1
      index = period + 1
    }
  }
  return definitions
}

function classifyNonCodeLine(line) {
  if (/^[ \t]*$/.test(line)) return 'blank'
  if (line.startsWith('*')) return 'comment-full'
  if (/^[ \t]*"/.test(line)) return 'comment-standalone'
  return 'code'
}

function parseClassImplementations(lines) {
  const implementations = []
  const state = { templateStack: [], quote: null, opaque: null }
  const warnings = new Set()
  let current = null
  let openMethod = null
  let stmtTokens = []
  let stmtStartLine = -1

  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx]
    if (state.opaque !== null) {
      if (!opaqueCloserPatterns.get(state.opaque)?.test(line)) continue
    }
    const blob = lexLine(line, state, warnings)
    if (blob.kind !== 'code') continue

    const periodsOnLine = blob.tokens.filter((token) => token.kind === 'PERIOD').length
    let index = 0
    while (index < blob.tokens.length) {
      if (!stmtTokens.length) {
        while (index < blob.tokens.length && blob.tokens[index].kind === 'INLINE_COMMENT') index++
        if (index >= blob.tokens.length) break
        stmtStartLine = lineIdx
      }
      const period = blob.tokens.findIndex((token, pos) => pos >= index && token.kind === 'PERIOD')
      if (period < 0) {
        stmtTokens.push(...blob.tokens.slice(index))
        break
      }
      stmtTokens.push(...blob.tokens.slice(index, period + 1))
      const top = topOf(stmtTokens).map(({ token }) => token).filter((token) => token.kind !== 'INLINE_COMMENT')
      const words = top.filter((token) => token.kind === 'WORD').map((token) => token.upper)
      const head = words[0]

      if (head === 'EXEC' && words[1] === 'SQL' && state.opaque === null) state.opaque = 'EXEC_SQL'
      else if (head === 'DEFINE' && state.opaque === null) state.opaque = 'DEFINE'
      else if (head === 'METHOD' && words.includes('DATABASE') && (words.includes('PROCEDURE') || words.includes('FUNCTION')) && state.opaque === null) state.opaque = 'AMDP'
      else if (head && opaqueClosers.has(head) && state.opaque === opaqueClosers.get(head)) state.opaque = null

      if (!current) {
        if (head === 'CLASS' && words.includes('IMPLEMENTATION') && words[1]) {
          current = {
            name: words[1],
            headerStart: stmtStartLine,
            headerEnd: lineIdx,
            endLine: -1,
            canReorder: periodsOnLine === 1,
            methods: [],
            seenMethods: new Set()
          }
          openMethod = null
        }
      } else if (openMethod) {
        if (head === 'ENDMETHOD') {
          if (periodsOnLine !== 1 || stmtStartLine !== lineIdx) current.canReorder = false
          current.methods.push({
            name: openMethod.name,
            start: openMethod.start,
            end: lineIdx
          })
          openMethod = null
        } else if (head === 'METHOD' || head === 'ENDCLASS') {
          current.canReorder = false
        }
      } else {
        if (head === 'ENDCLASS') {
          if (periodsOnLine !== 1 || stmtStartLine !== lineIdx) current.canReorder = false
          current.endLine = lineIdx
          implementations.push(finalizeImplementation(current, lines))
          current = null
        } else if (head === 'METHOD') {
          const { name } = readQualifiedName(top, 1)
          if (!name || periodsOnLine !== 1 || current.seenMethods.has(name)) {
            current.canReorder = false
          }
          if (name) current.seenMethods.add(name)
          openMethod = { name: name ?? '', start: stmtStartLine }
        } else {
          // Non-comment directive or statement outside METHOD ... ENDMETHOD.
          current.canReorder = false
        }
      }

      stmtTokens = []
      stmtStartLine = -1
      index = period + 1
    }
  }
  return implementations
}

function finalizeImplementation(raw, lines) {
  const impl = {
    name: raw.name,
    headerStart: raw.headerStart,
    headerEnd: raw.headerEnd,
    endLine: raw.endLine,
    canReorder: raw.canReorder && raw.endLine > raw.headerEnd,
    preamble: [],
    epilogue: [],
    blanksAfterHeader: 0,
    blanksAfterPreamble: 0,
    blankSeparatorCount: 0,
    blanksBeforeEnd: 0,
    hasBlankBeforeEpilogue: false,
    methods: []
  }
  if (!impl.canReorder || raw.methods.length === 0) return impl

  const bodyStart = raw.headerEnd + 1
  const bodyEnd = raw.endLine
  const items = raw.methods.map((method, origIndex) => ({
    name: method.name,
    origIndex,
    leadingComments: [],
    bodyLines: lines.slice(method.start, method.end + 1),
    trailingComments: []
  }))

  // Gap 0: between CLASS ... IMPLEMENTATION. and first METHOD
  {
    const gap = lines.slice(bodyStart, raw.methods[0].start)
    let split = gap.length
    while (split > 0 && classifyNonCodeLine(gap[split - 1]) !== 'blank') split--
    items[0].leadingComments = gap.slice(split)
    const pre = gap.slice(0, split)
    let preStart = 0
    while (preStart < pre.length && classifyNonCodeLine(pre[preStart]) === 'blank') preStart++
    let preEnd = pre.length
    while (preEnd > preStart && classifyNonCodeLine(pre[preEnd - 1]) === 'blank') preEnd--
    impl.blanksAfterHeader = preStart
    impl.preamble = pre.slice(preStart, preEnd)
    impl.blanksAfterPreamble = impl.preamble.length > 0 ? pre.length - preEnd : 0
  }

  // Gaps 1..k-1: between consecutive methods
  for (let i = 1; i < raw.methods.length; i++) {
    const gap = lines.slice(raw.methods[i - 1].end + 1, raw.methods[i].start)
    const firstBlank = gap.findIndex((line) => classifyNonCodeLine(line) === 'blank')
    if (firstBlank >= 0) {
      if (firstBlank > 0) items[i - 1].trailingComments = gap.slice(0, firstBlank)
      const rest = gap.slice(firstBlank + 1)
      let restStart = 0
      while (restStart < rest.length && classifyNonCodeLine(rest[restStart]) === 'blank') restStart++
      const blankCount = 1 + restStart
      if (blankCount > impl.blankSeparatorCount) impl.blankSeparatorCount = blankCount
      items[i].leadingComments = rest.slice(restStart)
    } else if (gap.length > 0) {
      items[i].leadingComments = gap
    }
  }

  // Gap k: after last ENDMETHOD. before ENDCLASS.
  {
    const last = raw.methods.at(-1)
    const gap = lines.slice(last.end + 1, bodyEnd)
    let trailEnd = 0
    while (trailEnd < gap.length && classifyNonCodeLine(gap[trailEnd]) !== 'blank') trailEnd++
    if (trailEnd > 0) items.at(-1).trailingComments = gap.slice(0, trailEnd)
    const rest = gap.slice(trailEnd)
    let epiStart = 0
    while (epiStart < rest.length && classifyNonCodeLine(rest[epiStart]) === 'blank') epiStart++
    let epiEnd = rest.length
    while (epiEnd > epiStart && classifyNonCodeLine(rest[epiEnd - 1]) === 'blank') epiEnd--
    if (epiEnd > epiStart) {
      impl.epilogue = rest.slice(epiStart, epiEnd)
      impl.hasBlankBeforeEpilogue = epiStart > 0
      impl.blanksBeforeEnd = rest.length - epiEnd
    } else {
      impl.blanksBeforeEnd = rest.length
    }
  }

  impl.methods = items
  return impl
}

function pushBlanks(out, count) {
  for (let i = 0; i < count; i++) out.push('')
}

function assembleImplementationBody(impl, orderedMethods, spacing = null) {
  const blanksAfterHeader = spacing ? spacing.blanksAfterHeader : impl.blanksAfterHeader
  const blanksAfterPreamble = spacing ? spacing.blanksAfterPreamble : impl.blanksAfterPreamble
  const blankSeparatorCount = spacing ? spacing.blankSeparatorCount : impl.blankSeparatorCount
  const blanksBeforeEnd = spacing ? spacing.blanksBeforeEnd : impl.blanksBeforeEnd
  const out = []
  if (impl.preamble.length || orderedMethods.length) {
    pushBlanks(out, blanksAfterHeader)
  }
  if (impl.preamble.length) {
    out.push(...impl.preamble)
    if (orderedMethods.length) pushBlanks(out, Math.max(1, blanksAfterPreamble))
  }
  for (let index = 0; index < orderedMethods.length; index++) {
    const method = orderedMethods[index]
    if (index > 0) {
      const sep = orderedMethods[index - 1].trailingComments.length > 0
        ? Math.max(1, blankSeparatorCount)
        : blankSeparatorCount
      pushBlanks(out, sep)
    }
    out.push(...method.leadingComments, ...method.bodyLines, ...method.trailingComments)
  }
  if (impl.epilogue.length) {
    if (out.length && (impl.hasBlankBeforeEpilogue || orderedMethods.at(-1)?.trailingComments.length > 0)) {
      out.push('')
    }
    out.push(...impl.epilogue)
  }
  if (out.length) {
    pushBlanks(out, blanksBeforeEnd)
  }
  return out
}

// SAP Class Builder / abapGit sorts global class method implementations strictly
// by full method name in UPPERCASE ASCII ('A'..'Z' [65..90] < '_' [95] < '~' [126]).
function compareClassBuilderMethodNames(a, b) {
  if (a.name !== b.name) return a.name < b.name ? -1 : 1
  return a.origIndex - b.origIndex
}

function splitInlineComment(line) {
  const state = { templateStack: [], quote: null }
  const warnings = new Set()
  const blob = lexLine(line, state, warnings)
  if (blob.kind !== 'code') return { code: line.trim(), comment: '' }
  const inline = blob.tokens.find((token) => token.kind === 'INLINE_COMMENT')
  if (!inline) return { code: blob.content.trim(), comment: '' }
  const pos = blob.content.lastIndexOf(inline.raw)
  if (pos < 0) return { code: blob.content.trim(), comment: '' }
  return {
    code: blob.content.slice(0, pos).trim(),
    comment: blob.content.slice(pos).replace(trailing, '')
  }
}

function formatGlobalWrapperLine(line, kind, className) {
  const { code, comment } = splitInlineComment(line)
  let upper = null
  if (kind === 'ENDCLASS' && /^ENDCLASS\s*\.$/i.test(code)) {
    upper = 'ENDCLASS.'
  } else if (kind === 'CLASS_IMPL') {
    const match = /^CLASS\s+(\S+)\s+IMPLEMENTATION\s*\.$/i.exec(code)
    if (match && match[1].toUpperCase() === className) {
      upper = `CLASS ${className} IMPLEMENTATION.`
    }
  }
  if (upper === null) return line
  return comment ? `${upper} ${comment}` : upper
}

function findGlobalClassBoundaries(lines) {
  const definitions = parseClassDefinitions(lines)
  const implementations = parseClassImplementations(lines)
  const globalWrapperLines = new Set()
  const defToImplBlankLines = new Set()
  for (const impl of implementations) {
    const def = definitions.get(impl.name)
    if (!def || !def.isPublic) continue
    if (def.endLine >= 0) globalWrapperLines.add(def.endLine)
    if (impl.headerStart === impl.headerEnd && impl.headerStart >= 0) globalWrapperLines.add(impl.headerStart)
    if (impl.endLine >= 0) globalWrapperLines.add(impl.endLine)
    if (def.endLine >= 0 && impl.headerStart > def.endLine) {
      const between = lines.slice(def.endLine + 1, impl.headerStart)
      if (between.every((line) => classifyNonCodeLine(line) === 'blank')) {
        for (let idx = def.endLine + 1; idx < impl.headerStart; idx++) defToImplBlankLines.add(idx)
      }
    }
  }
  return { definitions, implementations, globalWrapperLines, defToImplBlankLines }
}

const sapClassBuilderSpacing = {
  blanksAfterHeader: 2,
  blanksAfterPreamble: 2,
  blankSeparatorCount: 2,
  blanksBeforeEnd: 0
}

function reorderClassImplementations(lines) {
  const definitions = parseClassDefinitions(lines)
  if (definitions.size === 0) return { lines, reordered: false }
  const implementations = parseClassImplementations(lines)
  if (implementations.length === 0) return { lines, reordered: false }

  const replacements = []
  let reordered = false
  const matchedGlobalDefs = new Map()

  for (const impl of implementations) {
    const def = definitions.get(impl.name)
    // Only global classes (CLASS <name> DEFINITION ... PUBLIC ...) are serialized by SAP Class Builder.
    if (!def || !def.isPublic) continue
    matchedGlobalDefs.set(def.endLine, { def, impl })
    if (impl.headerStart === impl.headerEnd) {
      const upperHeader = formatGlobalWrapperLine(lines[impl.headerStart], 'CLASS_IMPL', impl.name)
      if (upperHeader !== lines[impl.headerStart]) {
        replacements.push({ start: impl.headerStart, end: impl.headerStart + 1, lines: [upperHeader] })
      }
    }
    const upperImplEnd = formatGlobalWrapperLine(lines[impl.endLine], 'ENDCLASS', impl.name)
    if (upperImplEnd !== lines[impl.endLine]) {
      replacements.push({ start: impl.endLine, end: impl.endLine + 1, lines: [upperImplEnd] })
    }
    if (!impl.canReorder) continue
    if (impl.methods.length === 0) {
      // Empty implementation: trim any blank lines between header and ENDCLASS.
      if (impl.endLine - impl.headerEnd > 1) {
        const gap = lines.slice(impl.headerEnd + 1, impl.endLine)
        if (gap.every((line) => classifyNonCodeLine(line) === 'blank')) {
          replacements.push({ start: impl.headerEnd + 1, end: impl.endLine, lines: [] })
        }
      }
      continue
    }
    const ordered = [...impl.methods].sort(compareClassBuilderMethodNames)
    const orderChanged = ordered.some((item, idx) => item.origIndex !== idx)
    if (orderChanged) reordered = true
    const assembled = assembleImplementationBody(impl, ordered, sapClassBuilderSpacing)
    replacements.push({ start: impl.headerEnd + 1, end: impl.endLine, lines: assembled })
  }

  // Normalize global class boundaries to SAP Class Builder / abapGit layout:
  // - Trim trailing blank lines immediately before DEFINITION ENDCLASS.
  // - Uppercase DEFINITION ENDCLASS.
  // - Exactly 3 blank lines between DEFINITION ENDCLASS. and CLASS <UPPER> IMPLEMENTATION.
  for (const [defEndLine, { def, impl }] of matchedGlobalDefs) {
    let trimStart = defEndLine
    while (trimStart > 0 && classifyNonCodeLine(lines[trimStart - 1]) === 'blank') trimStart--
    if (trimStart < defEndLine) {
      replacements.push({ start: trimStart, end: defEndLine, lines: [] })
    }
    const upperDefEnd = formatGlobalWrapperLine(lines[defEndLine], 'ENDCLASS', def.name)
    if (upperDefEnd !== lines[defEndLine]) {
      replacements.push({ start: defEndLine, end: defEndLine + 1, lines: [upperDefEnd] })
    }
    if (impl.headerStart > defEndLine) {
      const between = lines.slice(defEndLine + 1, impl.headerStart)
      if (between.every((line) => classifyNonCodeLine(line) === 'blank') && between.length !== 3) {
        replacements.push({ start: defEndLine + 1, end: impl.headerStart, lines: ['', '', ''] })
      }
    }
  }

  if (replacements.length === 0) return { lines, reordered: false }
  replacements.sort((a, b) => a.start - b.start || a.end - b.end)
  const out = []
  let cursor = 0
  for (const rep of replacements) {
    if (rep.start < cursor) continue
    out.push(...lines.slice(cursor, rep.start))
    out.push(...rep.lines)
    cursor = rep.end
  }
  out.push(...lines.slice(cursor))
  return { lines: out, reordered }
}

function assertEquivalent(before, after, keywordCase, allowMethodReorder = false) {
  const beforeLines = normalize(before)
  const afterLines = normalize(after)
  const beforeBounds = findGlobalClassBoundaries(beforeLines)
  const afterBounds = findGlobalClassBoundaries(afterLines)
  if (!allowMethodReorder) {
    const left = canonicalLines(beforeLines, keywordCase, beforeBounds.globalWrapperLines)
    const right = canonicalLines(afterLines, keywordCase, afterBounds.globalWrapperLines)
    if (!equalTokenLists(left, right)) {
      throw new Error('ABAP formatter internal guard rejected an unexpected token change.')
    }
    return
  }
  const beforeImpls = beforeBounds.implementations.filter((impl) => impl.canReorder && impl.methods.length > 0 && beforeBounds.definitions.get(impl.name)?.isPublic)
  const afterImpls = afterBounds.implementations.filter((impl) => impl.canReorder && impl.methods.length > 0 && afterBounds.definitions.get(impl.name)?.isPublic)
  if (beforeImpls.length !== afterImpls.length) {
    throw new Error('ABAP formatter internal guard rejected an unexpected token change.')
  }
  const collectOutside = (lines, impls, wrapperLines) => {
    const kept = []
    const keptWrapper = new Set()
    let cursor = 0
    for (const impl of impls) {
      for (let idx = cursor; idx <= impl.headerEnd; idx++) {
        if (wrapperLines.has(idx)) keptWrapper.add(kept.length)
        kept.push(lines[idx])
      }
      cursor = impl.endLine
    }
    for (let idx = cursor; idx < lines.length; idx++) {
      if (wrapperLines.has(idx)) keptWrapper.add(kept.length)
      kept.push(lines[idx])
    }
    return canonicalLines(kept, keywordCase, keptWrapper)
  }
  if (!equalTokenLists(
    collectOutside(beforeLines, beforeImpls, beforeBounds.globalWrapperLines),
    collectOutside(afterLines, afterImpls, afterBounds.globalWrapperLines)
  )) {
    throw new Error('ABAP formatter internal guard rejected an unexpected token change.')
  }
  for (let i = 0; i < beforeImpls.length; i++) {
    const leftImpl = beforeImpls[i]
    const rightImpl = afterImpls[i]
    if (leftImpl.name !== rightImpl.name || leftImpl.methods.length !== rightImpl.methods.length) {
      throw new Error('ABAP formatter internal guard rejected an unexpected token change.')
    }
    if (!equalTokenLists(canonicalLines(leftImpl.preamble, keywordCase), canonicalLines(rightImpl.preamble, keywordCase)) ||
        !equalTokenLists(canonicalLines(leftImpl.epilogue, keywordCase), canonicalLines(rightImpl.epilogue, keywordCase))) {
      throw new Error('ABAP formatter internal guard rejected an unexpected token change.')
    }
    const rightMap = new Map(rightImpl.methods.map((method) => [method.name, method]))
    for (const leftMethod of leftImpl.methods) {
      const rightMethod = rightMap.get(leftMethod.name)
      if (!rightMethod) throw new Error('ABAP formatter internal guard rejected an unexpected token change.')
      const leftBlock = [...leftMethod.leadingComments, ...leftMethod.bodyLines, ...leftMethod.trailingComments]
      const rightBlock = [...rightMethod.leadingComments, ...rightMethod.bodyLines, ...rightMethod.trailingComments]
      if (!equalTokenLists(canonicalLines(leftBlock, keywordCase), canonicalLines(rightBlock, keywordCase))) {
        throw new Error('ABAP formatter internal guard rejected an unexpected token change.')
      }
    }
  }
}

function sectionHeaderKind(line) {
  const trimmed = line.trim().toUpperCase()
  if (trimmed === 'PROTECTED SECTION.') return 'PROTECTED'
  if (trimmed === 'PRIVATE SECTION.') return 'PRIVATE'
  return ''
}

function isSapSectionBoilerplateLine(line, sectionKind, className) {
  const trimmed = line.trim().toLowerCase()
  if (trimmed === '*"* do not include other source files here!!!') return true
  if (sectionKind === 'PROTECTED' && trimmed === `*"* protected components of class ${className.toLowerCase()}`) return true
  if (sectionKind === 'PRIVATE' && trimmed === `*"* private components of class ${className.toLowerCase()}`) return true
  return false
}

function stripSynthesizedEmptySections(sapLines, localLines) {
  const sapDefs = parseClassDefinitions(sapLines)
  const localDefs = parseClassDefinitions(localLines)
  if (sapDefs.size === 0 || localDefs.size === 0) return sapLines

  const replacements = []
  for (const [name, sapDef] of sapDefs) {
    const localDef = localDefs.get(name)
    if (!localDef) continue
    const sapBody = sapLines.slice(sapDef.startLine + 1, sapDef.endLine)
    const localBody = localLines.slice(localDef.startLine + 1, localDef.endLine)
    const localHasProtected = localBody.some((line) => sectionHeaderKind(line) === 'PROTECTED')
    const localHasPrivate = localBody.some((line) => sectionHeaderKind(line) === 'PRIVATE')
    if (localHasProtected && localHasPrivate) continue

    const dropped = new Array(sapBody.length).fill(false)
    let anyDropped = false
    for (let i = 0; i < sapBody.length; i++) {
      const kind = sectionHeaderKind(sapBody[i])
      if (kind === 'PROTECTED' && !localHasProtected) {
        let j = i + 1
        while (j < sapBody.length && (sapBody[j].trim() === '' || isSapSectionBoilerplateLine(sapBody[j], 'PROTECTED', name))) j++
        if (j === sapBody.length || sectionHeaderKind(sapBody[j]) === 'PRIVATE') {
          for (let k = i; k < j; k++) dropped[k] = true
          anyDropped = true
        }
      } else if (kind === 'PRIVATE' && !localHasPrivate) {
        let j = i + 1
        while (j < sapBody.length && (sapBody[j].trim() === '' || isSapSectionBoilerplateLine(sapBody[j], 'PRIVATE', name))) j++
        if (j === sapBody.length) {
          for (let k = i; k < j; k++) dropped[k] = true
          anyDropped = true
        }
      }
    }
    if (!anyDropped) continue
    const inSplice = new Array(sapBody.length).fill(false)
    for (let k = 0; k < dropped.length; k++) {
      if (!dropped[k]) continue
      inSplice[k] = true
      for (let l = k - 1; l >= 0 && sapBody[l].trim() === ''; l--) inSplice[l] = true
      for (let r = k + 1; r < sapBody.length && sapBody[r].trim() === ''; r++) inSplice[r] = true
    }
    const localPrivateIdx = localBody.findIndex((line) => sectionHeaderKind(line) === 'PRIVATE')
    let localBlanksBeforePrivate = 0
    if (localPrivateIdx > 0) {
      for (let p = localPrivateIdx - 1; p >= 0 && localBody[p].trim() === ''; p--) localBlanksBeforePrivate++
    }
    let localTrailingBlanks = 0
    for (let p = localBody.length - 1; p >= 0 && localBody[p].trim() === ''; p--) localTrailingBlanks++

    const filtered = []
    for (let idx = 0; idx < sapBody.length; ) {
      if (!inSplice[idx]) {
        filtered.push(sapBody[idx])
        idx++
        continue
      }
      while (idx < sapBody.length && inSplice[idx]) idx++
      if (idx < sapBody.length && sectionHeaderKind(sapBody[idx]) === 'PRIVATE') {
        for (let b = 0; b < localBlanksBeforePrivate; b++) filtered.push('')
      } else if (idx === sapBody.length) {
        for (let b = 0; b < localTrailingBlanks; b++) filtered.push('')
      }
    }
    replacements.push({ start: sapDef.startLine + 1, end: sapDef.endLine, lines: filtered })
  }
  if (replacements.length === 0) return sapLines
  replacements.sort((a, b) => a.start - b.start || a.end - b.end)
  const out = []
  let cursor = 0
  for (const rep of replacements) {
    if (rep.start < cursor) continue
    out.push(...sapLines.slice(cursor, rep.start), ...rep.lines)
    cursor = rep.end
  }
  out.push(...sapLines.slice(cursor))
  return out
}

function isPureWrapperLine(line, kind, className) {
  const { code } = splitInlineComment(line)
  if (kind === 'ENDCLASS') return /^ENDCLASS\s*\.$/i.test(code)
  if (kind === 'CLASS_IMPL') {
    const match = /^CLASS\s+(\S+)\s+IMPLEMENTATION\s*\.$/i.exec(code)
    return Boolean(match && match[1].toUpperCase() === className)
  }
  return false
}

function sameWrapperLineIgnoringCase(sapLine, localLine, kind, className) {
  return isPureWrapperLine(sapLine, kind, className) &&
    isPureWrapperLine(localLine, kind, className) &&
    formatGlobalWrapperLine(sapLine, kind, className) === formatGlobalWrapperLine(localLine, kind, className)
}

// Align an SAP active class source to the local class's method implementation order,
// global class wrapper casing/spacing (abapGit 3/2/2/0 vs sap-mcp 1/0/0/0), and drop
// SAP-synthesized empty PROTECTED/PRIVATE sections (including standard *"* boilerplate)
// when absent locally. Method bodies, comments, declarations and all other lines stay
// byte-for-byte intact so real code or formatting differences remain visible in diffs.
export function alignClassSourceForCompare(sapSource, localSource) {
  if (typeof sapSource !== 'string' || typeof localSource !== 'string' || sapSource === localSource) {
    return sapSource
  }
  let sapLines = normalize(sapSource)
  const localLines = normalize(localSource)
  sapLines = stripSynthesizedEmptySections(sapLines, localLines)

  const sapDefs = parseClassDefinitions(sapLines)
  const localDefs = parseClassDefinitions(localLines)
  const sapImpls = parseClassImplementations(sapLines)
  const localImpls = parseClassImplementations(localLines)
  if (sapImpls.length > 0 && localImpls.length > 0) {
    const localByName = new Map(localImpls.map((impl) => [impl.name, impl]))
    const replacements = []
    for (const sapImpl of sapImpls) {
      const localImpl = localByName.get(sapImpl.name)
      if (!localImpl) continue
      const sapDef = sapDefs.get(sapImpl.name)
      const localDef = localDefs.get(sapImpl.name)

      // Align wrapper casing & blank-line gap between DEFINITION ENDCLASS. and CLASS ... IMPLEMENTATION.
      if (sapDef && localDef) {
        if (sapLines[sapDef.endLine] !== localLines[localDef.endLine] &&
            sameWrapperLineIgnoringCase(sapLines[sapDef.endLine], localLines[localDef.endLine], 'ENDCLASS', sapImpl.name)) {
          replacements.push({ start: sapDef.endLine, end: sapDef.endLine + 1, lines: [localLines[localDef.endLine]] })
        }
        if (sapImpl.headerStart > sapDef.endLine && localImpl.headerStart > localDef.endLine) {
          const sapBetween = sapLines.slice(sapDef.endLine + 1, sapImpl.headerStart)
          const localBetween = localLines.slice(localDef.endLine + 1, localImpl.headerStart)
          if (sapBetween.every((line) => classifyNonCodeLine(line) === 'blank') &&
              localBetween.every((line) => classifyNonCodeLine(line) === 'blank') &&
              sapBetween.length !== localBetween.length) {
            replacements.push({
              start: sapDef.endLine + 1,
              end: sapImpl.headerStart,
              lines: new Array(localBetween.length).fill('')
            })
          }
        }
      }
      if (sapImpl.headerStart === sapImpl.headerEnd && localImpl.headerStart === localImpl.headerEnd &&
          sapLines[sapImpl.headerStart] !== localLines[localImpl.headerStart] &&
          sameWrapperLineIgnoringCase(sapLines[sapImpl.headerStart], localLines[localImpl.headerStart], 'CLASS_IMPL', sapImpl.name)) {
        replacements.push({ start: sapImpl.headerStart, end: sapImpl.headerStart + 1, lines: [localLines[localImpl.headerStart]] })
      }
      if (sapLines[sapImpl.endLine] !== localLines[localImpl.endLine] &&
          sameWrapperLineIgnoringCase(sapLines[sapImpl.endLine], localLines[localImpl.endLine], 'ENDCLASS', sapImpl.name)) {
        replacements.push({ start: sapImpl.endLine, end: sapImpl.endLine + 1, lines: [localLines[localImpl.endLine]] })
      }

      if (!sapImpl.canReorder || !localImpl.canReorder || sapImpl.methods.length === 0 || localImpl.methods.length === 0) continue
      const localRank = new Map(localImpl.methods.map((method, idx) => [method.name, idx]))
      const ordered = [...sapImpl.methods].sort((a, b) => {
        const aIn = localRank.has(a.name)
        const bIn = localRank.has(b.name)
        if (aIn && bIn) return localRank.get(a.name) - localRank.get(b.name)
        if (aIn) return -1
        if (bIn) return 1
        return a.origIndex - b.origIndex
      })
      const orderDiffers = ordered.some((item, idx) => item.origIndex !== idx)
      const spacingDiffers =
        sapImpl.blanksAfterHeader !== localImpl.blanksAfterHeader ||
        sapImpl.blanksAfterPreamble !== localImpl.blanksAfterPreamble ||
        sapImpl.blankSeparatorCount !== localImpl.blankSeparatorCount ||
        sapImpl.blanksBeforeEnd !== localImpl.blanksBeforeEnd
      if (orderDiffers || spacingDiffers) {
        replacements.push({
          start: sapImpl.headerEnd + 1,
          end: sapImpl.endLine,
          lines: assembleImplementationBody(sapImpl, ordered, {
            blanksAfterHeader: localImpl.blanksAfterHeader,
            blanksAfterPreamble: localImpl.blanksAfterPreamble,
            blankSeparatorCount: localImpl.blankSeparatorCount,
            blanksBeforeEnd: localImpl.blanksBeforeEnd
          })
        })
      }
    }
    if (replacements.length > 0) {
      replacements.sort((a, b) => a.start - b.start || a.end - b.end)
      const out = []
      let cursor = 0
      for (const rep of replacements) {
        if (rep.start < cursor) continue
        out.push(...sapLines.slice(cursor, rep.start), ...rep.lines)
        cursor = rep.end
      }
      out.push(...sapLines.slice(cursor))
      sapLines = out
    }
  }
  const hasTrailingNewline = sapSource.endsWith('\n')
  if (!sapLines.length) return ''
  return hasTrailingNewline ? `${sapLines.join('\n')}\n` : sapLines.join('\n')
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
  const originalLines = normalize(source)
  const { lines, reordered } = reorderClassImplementations(originalLines)
  const { globalWrapperLines, defToImplBlankLines } = findGlobalClassBoundaries(lines)
  const warnings = new Set()
  const state = { templateStack: [], quote: null, opaque: null }
  const out = []
  const blockStack = []
  let blankRun = 0
  let statement = null
  let depth = 0
  const size = indentSize
  const limit = () => blockStack.some((tag) => ['METHOD', 'FORM', 'FUNCTION', 'MODULE'].includes(tag)) ? 1 : 2
  const emitBlank = (allowThree = false) => {
    const cap = allowThree ? 3 : limit()
    if (!out.length || blankRun >= cap) return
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
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx]
    if (state.opaque !== null) {
      if (!opaqueCloserPatterns.get(state.opaque)?.test(line)) {
        out.push(line)
        continue
      }
    }
    const blob = lexLine(line, state, warnings)
    const wordState = { keywordCase }
    if (blob.kind === 'blank') {
      emitBlank(defToImplBlankLines.has(lineIdx))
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
      // Global class structural wrappers (ENDCLASS., CLASS <UPPER> IMPLEMENTATION., ENDCLASS.)
      // keep SAP Class Builder / abapGit uppercase casing regardless of keywordCase.
      let outputText = text
      if (keywordCase !== 'preserve' && !blob.endsInTemplateText && !globalWrapperLines.has(lineIdx)) {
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
  const length = Math.max(originalLines.length, outputLines.length)
  for (let index = 0; index < length; index++) if (originalLines[index] !== outputLines[index]) linesChanged++
  const changed = formatted !== source
  if (changed) assertEquivalent(source, formatted, keywordCase, reordered)
  return { formatted, changed, linesChanged, totalLines: originalLines.length, warnings: [...warnings] }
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
