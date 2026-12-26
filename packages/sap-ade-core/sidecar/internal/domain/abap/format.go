package abap

import (
	"cmp"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/pmezard/go-difflib/difflib"
)

func wordSet(s string) map[string]struct{} {
	f := strings.Fields(s)
	m := make(map[string]struct{}, len(f))
	for _, w := range f {
		m[w] = struct{}{}
	}
	return m
}
func cond[T any](ok bool, a, b T) T {
	if ok {
		return a
	}
	return b
}
func inSet(m map[string]struct{}, s string) bool { _, ok := m[s]; return ok }
func parseClosers(spec string) map[string][]string {
	m := map[string][]string{}
	for _, p := range strings.Fields(spec) {
		k, v, _ := strings.Cut(p, "=")
		m[k] = strings.Split(v, ",")
	}
	return m
}

var (
	aggregates              = wordSet(`COUNT SUM AVG MIN MAX`)
	sectionKeywords         = wordSet(`EXPORTING IMPORTING CHANGING RETURNING RECEIVING TABLES EXCEPTIONS USING RAISING`)
	inlineSectionStatements = wordSet(`METHODS CLASS-METHODS EVENTS CLASS-EVENTS FORM PERFORM CALL CREATE RAISE`)
	selectClauseStarters    = wordSet(`FROM INTO APPENDING INNER LEFT RIGHT JOIN FOR WHERE GROUP HAVING ORDER UP PACKAGE BYPASSING CLIENT CONNECTION`)
	selectLine1Clauses      = wordSet(`FROM INTO APPENDING WHERE FOR GROUP ORDER HAVING UP PACKAGE BYPASSING CLIENT CONNECTION`)
	structOpener            = wordSet(`DATA TYPES CONSTANTS STATICS CLASS-DATA`)
	alwaysOpaqueOpeners     = wordSet(`EXEC DEFINE`)
	hyphenatedKeywordsList  = strings.Fields(`CLASS-DATA CLASS-METHODS CLASS-EVENTS FIELD-SYMBOLS SELECT-OPTIONS END-OF-DEFINITION SYSTEM-EXCEPTIONS ENHANCEMENT-POINT ENHANCEMENT-SECTION END-ENHANCEMENT-SECTION TEST-SEAM END-TEST-SEAM TEST-INJECTION END-TEST-INJECTION MOVE-CORRESPONDING ADD-CORRESPONDING SUBTRACT-CORRESPONDING MULTIPLY-CORRESPONDING DIVIDE-CORRESPONDING START-OF-SELECTION END-OF-SELECTION TOP-OF-PAGE END-OF-PAGE LINE-SELECTION USER-COMMAND SELECTION-SCREEN NO-GAP NO-SIGN NO-ZERO LEFT-JUSTIFIED RIGHT-JUSTIFIED NON-UNIQUE SORTED END-OF-LINE FUNCTION-POOL`)
	caseKeywords            = wordSet(`ADD ALIAS AND APPEND APPENDING ASSIGN ASSIGNED ASSIGNING AT AUTHORITY-CHECK ABSTRACT BEGIN BETWEEN BINARY BLOCK BREAK-POINT BY CALL CASE CATCH CHANGING CHECK CLASS CLEANUP CLEAR COLLECT COMMIT COMMON COMPONENTS COMPUTE CONCATENATE CONDENSE CONSTANTS CONTINUE CONTROLS CONVERT CORRESPONDING CREATE DATA DEFAULT DEFINITION DELETE DESCENDING DESCRIBE DISTINCT DIVIDE DO ELSE ELSEIF END ENDAT ENDCASE ENDCLASS ENDDO ENDENHANCEMENT ENDEXEC ENDFORM ENDFUNCTION ENDIF ENDINTERFACE ENDLOOP ENDMETHOD ENDMODULE ENDPROVIDE ENDSELECT ENDTRY ENDWHILE ENHANCEMENT EVENTS EXCEPTIONS EXEC EXIT EXPORT EXPORTING EXTENSION FIELD-SYMBOLS FINAL FOR FORM FOUND FREE FROM FUNCTION FUNCTION-POOL GET GROUP HASHED HEADER IF IMPLEMENTATION IMPORT IMPORTING IN INCLUDE INHERITING INITIAL INNER INSERT INTERFACE INTERFACES INTO IS LANGUAGE LEAVE LIKE LINE LOOP MACRO MACROS MESSAGE METHOD METHODS MODIFY MODULE MOVE NEW NOT OBJECT OF ON OPEN OPTIONAL OTHERS PACKAGE PARAMETERS PERFORM PREFERRED PRIVATE PROCEDURE PROGRAM PROTECTED PROVIDE PUBLIC RAISE RAISING RANGE RANGES READ RECEIVING REDEFINITION REFERENCE REFRESH REPLACE REPORT RESUMABLE RETURN RETURNING ROLLBACK ROWS SCAN SECTION SELECT SELECT-OPTIONS SELECTION-SCREEN SET SINGLE SORT SORTED SPLIT STANDARD START STATICS SUBMIT SUM SYSTEM-EXCEPTIONS TABLE TABLES TEST-INJECTION TEST-SEAM THEN TIMES TO TOP TOP-OF-PAGE TRANSACTION TRANSPORT TRY TYPE TYPES UNASSIGN UNIQUE UPDATE UP USING VALUE VALUES WHEN WHERE WHILE WITH WITHOUT WORK WRITE CLASS-DATA CLASS-METHODS CLASS-EVENTS END-OF-DEFINITION ENHANCEMENT-POINT ENHANCEMENT-SECTION END-ENHANCEMENT-SECTION END-TEST-SEAM END-TEST-INJECTION MOVE-CORRESPONDING ADD-CORRESPONDING SUBTRACT-CORRESPONDING MULTIPLY-CORRESPONDING DIVIDE-CORRESPONDING START-OF-SELECTION END-OF-SELECTION END-OF-PAGE LINE-SELECTION USER-COMMAND NO-GAP NO-SIGN NO-ZERO LEFT-JUSTIFIED RIGHT-JUSTIFIED NON-UNIQUE END-OF-LINE`)
	nameKeywords            = wordSet(`DATA TYPES CONSTANTS STATICS CLASS-DATA FIELD-SYMBOLS METHOD FORM FUNCTION CLASS INTERFACE PERFORM MODULE ENHANCEMENT TEST-SEAM TEST-INJECTION MACRO METHODS EVENTS CLASS-METHODS CLASS-EVENTS PARAMETERS SELECT-OPTIONS RANGES TABLES ASSIGNING REFERENCE INTO FROM APPENDING EXPORTING IMPORTING CHANGING RETURNING RECEIVING USING RAISING EXCEPTIONS TYPE LIKE`)
	structuralAfterName     = wordSet(`BEGIN END TYPE LIKE VALUE TABLE OF STANDARD SORTED HASHED WITH HEADER LINE PUBLIC PROTECTED PRIVATE SECTION DEFINITION IMPLEMENTATION INHERITING FINAL ABSTRACT CREATE DEFERRED LOAD REDEFINITION WHERE AND OR NOT EQ NE LT LE GT GE IN IS INITIAL BOUND ASSIGNED CORRESPONDING FIELDS UP TO ROWS SINGLE DISTINCT ORDER GROUP BY ASCENDING DESCENDING EXPORTING IMPORTING CHANGING RETURNING RECEIVING TABLES EXCEPTIONS USING RAISING OTHERS RESUMABLE PREFERRED REFERENCE`)
	simpleBlockOpeners      = wordSet(`FORM FUNCTION MODULE ENHANCEMENT ENHANCEMENT-SECTION TEST-SEAM TEST-INJECTION IF CASE WHEN LOOP DO WHILE TRY PROVIDE METHOD DEFINE`)
	closers                 = parseClosers(`ENDCLASS=CLASS_DEF,CLASS_IMPL ENDINTERFACE=INTERFACE ENDMETHOD=METHOD ENDFORM=FORM ENDFUNCTION=FUNCTION ENDMODULE=MODULE ENDENHANCEMENT=ENHANCEMENT END-ENHANCEMENT-SECTION=ENHANCEMENT_SECTION END-OF-DEFINITION=DEFINE END-TEST-SEAM=TEST_SEAM END-TEST-INJECTION=TEST_INJECTION ENDIF=IF ENDCASE=CASE ENDLOOP=LOOP ENDDO=DO ENDWHILE=WHILE ENDAT=AT ENDPROVIDE=PROVIDE ENDON=ON_CHANGE ENDSELECT=SELECT ENDTRY=TRY ENDCATCH=CATCH_SYS ENDEXEC=EXEC_SQL`)
	opaqueClosers           = map[string]string{"ENDEXEC": "EXEC_SQL", "END-OF-DEFINITION": "DEFINE", "ENDMETHOD": "AMDP"}
	opaqueCloserPatterns    = map[string]*regexp.Regexp{"EXEC_SQL": regexp.MustCompile(`(?i)^\s*ENDEXEC\s*\.`), "DEFINE": regexp.MustCompile(`(?i)^\s*END-OF-DEFINITION\s*\.`), "AMDP": regexp.MustCompile(`(?i)^\s*ENDMETHOD\s*\.`)}
	toleratedUnwind         = map[string]map[string]struct{}{"ENDCLASS": wordSet("CLASS_SECTION"), "ENDCASE": wordSet("WHEN")}
	singleCharTokenKinds    = map[byte]string{'.': "PERIOD", ':': "COLON", ',': "COMMA", '(': "LPAREN", ')': "RPAREN", '~': "SELECTOR"}
)

func isAlpha(b byte) bool            { return (b >= 'A' && b <= 'Z') || (b >= 'a' && b <= 'z') }
func isAlnumUnder(b byte) bool       { return isAlpha(b) || (b >= '0' && b <= '9') || b == '_' }
func isWordStart(b byte) bool        { return isAlpha(b) || b == '_' || b == '/' || b == '<' || b == '>' }
func isWordPart(b byte) bool         { return isAlnumUnder(b) || b == '/' || b == '$' || b == '<' || b == '>' }
func isHyphenSeg(b byte) bool        { return isAlnumUnder(b) || b == '$' || b == '<' || b == '>' }
func trimTrailingWS(s string) string { return strings.TrimRight(s, " \t") }
func leadingSpaceCount(s string) int { return len(s) - len(strings.TrimLeft(s, " \t")) }
func isOpaqueLine(line string, st *lexState) bool {
	return st.opaque != "" && (opaqueCloserPatterns[st.opaque] == nil || !opaqueCloserPatterns[st.opaque].MatchString(line))
}
func normalizeLines(source string) []string {
	lines := strings.Split(strings.ReplaceAll(strings.ReplaceAll(source, "\r\n", "\n"), "\r", "\n"), "\n")
	if len(lines) > 0 && lines[len(lines)-1] == "" {
		return lines[:len(lines)-1]
	}
	return lines
}
func addWarn(w *[]string, msg string) {
	if w != nil && !slices.Contains(*w, msg) {
		*w = append(*w, msg)
	}
}

type (
	Token struct {
		Kind, Raw, Upper string
		AfterSelector    bool
	}
	templateFrame struct {
		kind       string
		braceDepth int
	}
	lexState struct {
		templateStack []templateFrame
		opaque        string
	}
	lexedLine struct {
		kind, content                                   string
		tokens                                          []Token
		preserveLeading, opaqueLine, endsInTemplateText bool
	}
	canonicalToken struct{ kind, value string }
	DiffOp         struct{ Type, Text string }
	DiffBudget     struct{ MaxDepth, MaxCells, MaxLines, Context int }
	LineRange      struct {
		Start int `json:"start"`
		End   int `json:"end"`
	}
	FormatOptions struct {
		IndentSize  int
		KeywordCase string
		LineRanges  []LineRange
	}
	FormatResult struct {
		Formatted    string   `json:"formatted"`
		Changed      bool     `json:"changed"`
		LinesChanged int      `json:"linesChanged"`
		TotalLines   int      `json:"totalLines"`
		Warnings     []string `json:"warnings"`
	}
	sectionAlign struct {
		hasSection, paramSection bool
		sectionCol, paramCol     int
	}
	parenFrame struct {
		sectionAlign
		hasInlineContent     bool
		baseSpaces, alignCol int
	}
	activeStatement struct {
		sectionAlign
		baseCol, openerCol, beginOfDepth, methodCol, selectFieldCol int
		tokens                                                      []Token
		chained, methodDecl, first                                  bool
		selectActive, inSelectFields, inSelectCondition             bool
		parenStack                                                  []parenFrame
	}
)

func skipInlineComments(tokens []Token, from int) int {
	for from < len(tokens) && tokens[from].Kind == "INLINE_COMMENT" {
		from++
	}
	return from
}
func nextPeriod(tokens []Token, from int) int {
	if i := slices.IndexFunc(tokens[from:], func(t Token) bool { return t.Kind == "PERIOD" }); i >= 0 {
		return from + i
	}
	return -1
}

func lexLine(line string, state *lexState, warnings *[]string) lexedLine {
	var tokens []Token
	n := len(state.templateStack)
	inTpl, topLevel, contentStart := n > 0 && state.templateStack[n-1].kind == "TEMPLATE_TEXT", n == 0, 0
	if !inTpl {
		contentStart = leadingSpaceCount(line)
	}
	switch {
	case !inTpl && contentStart == 0 && strings.HasPrefix(line, "*"):
		return lexedLine{kind: "comment-full", content: trimTrailingWS(line)}
	case topLevel && contentStart == len(line):
		return lexedLine{kind: "blank"}
	case topLevel && line[contentStart] == '"':
		return lexedLine{kind: "comment-standalone", content: trimTrailingWS(line[contentStart:])}
	}
	idx, tplMode, opaqueLine := contentStart, inTpl, false
	push := func(kind, raw string) { tokens = append(tokens, Token{Kind: kind, Raw: raw}) }
	for idx < len(line) {
		ch := line[idx]
		switch {
		case tplMode && ch == '\\':
			sz := 0
			if idx+1 < len(line) {
				_, sz = utf8.DecodeRuneInString(line[idx+1:])
			}
			push("TEMPLATE_TEXT", line[idx:idx+1+sz])
			idx += 1 + sz
		case tplMode && ch == '{':
			push("LBRACE", "{")
			state.templateStack, tplMode, idx = append(state.templateStack, templateFrame{"TEMPLATE_EXPR", 1}), false, idx+1
		case tplMode && ch == '|':
			push("PIPE", "|")
			state.templateStack, tplMode, idx = state.templateStack[:max(0, len(state.templateStack)-1)], false, idx+1
		case tplMode:
			end := len(line)
			if j := strings.IndexAny(line[idx:], `\{|`); j >= 0 {
				end = idx + j
			}
			push("TEMPLATE_TEXT", line[idx:end])
			idx = end
		case ch == '"':
			push("INLINE_COMMENT", trimTrailingWS(line[idx:]))
			idx = len(line)
		case ch == '#' && idx+1 < len(line) && line[idx+1] == '#':
			start := idx
			for idx += 2; idx < len(line) && isAlnumUnder(line[idx]); idx++ {
			}
			if idx < len(line) && line[idx] == '[' {
				if br := strings.IndexByte(line[idx:], ']'); br < 0 {
					idx = len(line)
				} else {
					idx += br + 1
				}
			}
			push("PRAGMA", line[start:idx])
		case ch == '\'' || ch == '`':
			kind, warn := "SINGLE_QUOTE", "unterminated-single-quote"
			if ch == '`' {
				kind, warn = "BACKTICK", "unterminated-backtick"
			}
			if endIdx, ok := skipQuotedLiteral(line, idx); ok {
				push(kind, line[idx:endIdx+1])
				idx = endIdx + 1
			} else {
				addWarn(warnings, warn)
				push(kind, line[idx:])
				opaqueLine, idx = true, len(line)
			}
		case ch == '|':
			push("PIPE", "|")
			state.templateStack, tplMode, idx = append(state.templateStack, templateFrame{kind: "TEMPLATE_TEXT"}), true, idx+1
		case (ch == '{' || ch == '}') && len(state.templateStack) > 0 && state.templateStack[len(state.templateStack)-1].kind == "TEMPLATE_EXPR":
			top := &state.templateStack[len(state.templateStack)-1]
			if ch == '{' {
				push("LBRACE", "{")
				top.braceDepth++
			} else {
				push("RBRACE", "}")
				if top.braceDepth--; top.braceDepth == 0 {
					state.templateStack, tplMode = state.templateStack[:len(state.templateStack)-1], true
				}
			}
			idx++
		case ch == ' ' || ch == '\t':
			idx++
		case singleCharTokenKinds[ch] != "":
			push(singleCharTokenKinds[ch], line[idx:idx+1])
			idx++
		case (ch == '=' || ch == '-') && idx+1 < len(line) && line[idx+1] == '>':
			push("SELECTOR", line[idx:idx+2])
			idx += 2
		case ch == '-' && idx > 0 && (isWordPart(line[idx-1]) || line[idx-1] == ')'):
			push("SELECTOR", "-")
			idx++
		case isWordStart(ch) && !(ch == '/' && (idx+1 >= len(line) || !isAlpha(line[idx+1]))):
			start := idx
			for idx++; idx < len(line) && isWordPart(line[idx]); idx++ {
			}
			for idx < len(line) && line[idx] == '-' {
				segEnd := idx + 1
				for segEnd < len(line) && isHyphenSeg(line[segEnd]) {
					segEnd++
				}
				cand := strings.ToUpper(line[start:segEnd])
				if segEnd == idx+1 || !slices.ContainsFunc(hyphenatedKeywordsList, func(kw string) bool { return kw == cand || strings.HasPrefix(kw, cand+"-") }) {
					break
				}
				idx = segEnd
			}
			raw := line[start:idx]
			tokens = append(tokens, Token{"WORD", raw, strings.ToUpper(raw), len(tokens) > 0 && tokens[len(tokens)-1].Kind == "SELECTOR"})
		default:
			_, sz := utf8.DecodeRuneInString(line[idx:])
			push("OP", line[idx:idx+sz])
			idx += sz
		}
	}
	return lexedLine{"code", line[contentStart:], tokens, inTpl, opaqueLine, len(state.templateStack) > 0 && state.templateStack[len(state.templateStack)-1].kind == "TEMPLATE_TEXT"}
}

func topOf(tokens []Token) []Token {
	out, depth := make([]Token, 0, len(tokens)), 0
	for _, tok := range tokens {
		if tok.Kind == "RPAREN" {
			if depth = max(0, depth-1); depth == 0 {
				out = append(out, tok)
			}
		} else {
			if depth == 0 && tok.Kind != "PRAGMA" {
				out = append(out, tok)
			}
			if tok.Kind == "LPAREN" {
				depth++
			}
		}
	}
	return out
}
func topNonComment(tokens []Token) []Token {
	return slices.DeleteFunc(topOf(tokens), func(t Token) bool { return t.Kind == "INLINE_COMMENT" })
}
func wordsOf(top []Token) []string {
	var w []string
	for _, tok := range top {
		if tok.Kind == "WORD" {
			w = append(w, tok.Upper)
		}
	}
	return w
}
func wordAt(tokens []Token, i int) string {
	if i >= 0 && i < len(tokens) && tokens[i].Kind == "WORD" {
		return tokens[i].Upper
	}
	return ""
}
func hasWordPair(words []string, a, b string) bool {
	for i := 0; i+1 < len(words); i++ {
		if words[i] == a && words[i+1] == b {
			return true
		}
	}
	return false
}
func hasAdjacentPair(tokens []Token, a, b string) bool {
	for i := 0; i+1 < len(tokens); i++ {
		if wordAt(tokens, i) == a && wordAt(tokens, i+1) == b {
			return true
		}
	}
	return false
}
func classStatementKind(tokens []Token) (string, string) {
	c := topNonComment(tokens)
	if len(c) < 3 || wordAt(c, 0) != "CLASS" || c[1].Kind != "WORD" || c[1].AfterSelector || c[1].Upper == "" || c[2].Kind != "WORD" || c[2].AfterSelector {
		return "", ""
	}
	if c[2].Upper == "DEFINITION" {
		if add := wordsOf(c[3:]); !slices.Contains(add, "DEFERRED") && !slices.Contains(add, "LOAD") && !hasWordPair(add, "LOCAL", "FRIENDS") {
			return "CLASS_DEF", c[1].Upper
		}
	} else if c[2].Upper == "IMPLEMENTATION" {
		return "CLASS_IMPL", c[1].Upper
	}
	return "", ""
}
func OpensSelectBlock(tokens []Token) bool {
	flat := topNonComment(tokens)
	if words := wordsOf(flat); len(words) == 0 || words[0] != "SELECT" || wordAt(flat, 1) == "SINGLE" {
		return false
	}
	for i, tok := range flat {
		if tok.Kind == "WORD" && (tok.Upper == "INTO" || tok.Upper == "APPENDING") {
			next := i + 1
			if wordAt(flat, next) == "CORRESPONDING" && wordAt(flat, next+1) == "FIELDS" && wordAt(flat, next+2) == "OF" {
				next += 3
			}
			if wordAt(flat, next) == "TABLE" {
				return hasAdjacentPair(flat, "PACKAGE", "SIZE")
			}
		}
	}
	if hasAdjacentPair(flat, "GROUP", "BY") {
		return true
	}
	start := slices.IndexFunc(flat, func(t Token) bool { return t.Kind == "WORD" && t.Upper == "SELECT" }) + 1
	stop := slices.IndexFunc(flat[start:], func(t Token) bool {
		return t.Kind == "WORD" && (t.Upper == "FROM" || t.Upper == "INTO" || t.Upper == "APPENDING")
	})
	if wordAt(flat, start) == "DISTINCT" {
		start++
	}
	if start <= 0 || stop <= 0 {
		return true
	}
	for s, end := start, start+stop; s < end; {
		e := s
		for e < end && flat[e].Kind != "COMMA" {
			e++
		}
		if seg := flat[s:e]; func() bool {
			w := slices.IndexFunc(seg, func(t Token) bool { return t.Kind == "WORD" })
			return w < 0 || w+1 >= len(seg) || seg[w+1].Kind != "LPAREN" || !inSet(aggregates, seg[w].Upper)
		}() {
			return true
		}
		s = e + 1
	}
	return false
}
func startsEndOf(tokens []Token) bool {
	w := wordsOf(tokens)
	return len(w) >= 2 && w[0] == "END" && w[1] == "OF"
}
func chainDepthDelta(tokens []Token, skipLeadingEnd bool) int {
	delta, skipped := 0, false
	for i := 0; i+1 < len(tokens); i++ {
		if a, b := wordAt(tokens, i), wordAt(tokens, i+1); a == "BEGIN" && b == "OF" {
			delta++
		} else if a == "END" && b == "OF" {
			if skipLeadingEnd && !skipped {
				skipped = true
			} else {
				delta--
			}
		}
	}
	return delta
}

func (b DiffBudget) withDefaults() DiffBudget {
	return DiffBudget{cmp.Or(b.MaxDepth, 4000), cmp.Or(b.MaxCells, 200000), cmp.Or(b.MaxLines, 50000), cmp.Or(b.Context, 3)}
}
func commonPrefixSuffix(left, right []string) (p, s int) {
	for p < len(left) && p < len(right) && left[p] == right[p] {
		p++
	}
	for s < len(left)-p && s < len(right)-p && left[len(left)-1-s] == right[len(right)-1-s] {
		s++
	}
	return p, s
}
func BoundedLineDiff(left, right []string, budget DiffBudget) ([]DiffOp, bool) {
	b, n, m := budget.withDefaults(), len(left), len(right)
	if n+m > b.MaxLines {
		return nil, true
	}
	ops := make([]DiffOp, 0, n+m)
	emit := func(kind string, ls []string) {
		for _, l := range ls {
			ops = append(ops, DiffOp{kind, l})
		}
	}
	if n == 0 || m == 0 {
		emit("del", left)
		emit("add", right)
		return ops, false
	}
	p, s := commonPrefixSuffix(left, right)
	midL, midR := left[p:n-s], right[p:m-s]
	opcodes, edits := difflib.NewMatcher(midR, midL).GetOpCodes(), 0
	for _, op := range opcodes {
		if op.Tag != 'e' {
			edits += (op.I2 - op.I1) + (op.J2 - op.J1)
		}
	}
	if edits > b.MaxDepth || (edits+1)*(edits+1) > b.MaxCells {
		return nil, true
	}
	emit("same", left[:p])
	for _, op := range opcodes {
		if op.Tag == 'e' {
			emit("same", midL[op.J1:op.J2])
		} else {
			if op.Tag != 'd' {
				emit("del", midL[op.J1:op.J2])
			}
			if op.Tag != 'i' {
				emit("add", midR[op.I1:op.I2])
			}
		}
	}
	emit("same", left[n-s:])
	return ops, false
}
func BoundedUnifiedDiff(before, after, path string, budget DiffBudget) (string, bool) {
	b, left, right := budget.withDefaults(), normalizeLines(before), normalizeLines(after)
	ops, trunc := BoundedLineDiff(left, right, b)
	if trunc || ops == nil {
		return "", true
	}
	if !slices.ContainsFunc(ops, func(op DiffOp) bool { return op.Type != "same" }) {
		return "", false
	}
	withNL := func(ls []string) []string {
		out := make([]string, len(ls))
		for i, l := range ls {
			out[i] = l + "\n"
		}
		return out
	}
	text, _ := difflib.GetUnifiedDiffString(difflib.UnifiedDiff{A: withNL(left), B: withNL(right), FromFile: "a/" + path, ToFile: "b/" + path, Context: b.Context})
	return text, false
}
func UnifiedDiff(before, after, path string, budget DiffBudget) string {
	d, _ := BoundedUnifiedDiff(before, after, path, budget)
	return d
}
func UnifiedDiffWithFallback(before, after, path string, budget DiffBudget) string {
	if diff, trunc := BoundedUnifiedDiff(before, after, path, budget); !trunc {
		return diff
	}
	b, left, right := budget.withDefaults(), normalizeLines(before), normalizeLines(after)
	if slices.Equal(left, right) {
		return ""
	}
	p, s := commonPrefixSuffix(left, right)
	oldCore, newCore, ctxB, ctxA := left[p:len(left)-s], right[p:len(right)-s], min(b.Context, p), min(b.Context, s)
	rng := func(st, cnt int) string {
		if cnt == 0 {
			return fmt.Sprintf("%d,0", st-1)
		}
		return fmt.Sprintf("%d,%d", st, cnt)
	}
	out := []string{"--- a/" + path, "+++ b/" + path, fmt.Sprintf("@@ -%s +%s @@", rng(p-ctxB+1, ctxB+len(oldCore)+ctxA), rng(p-ctxB+1, ctxB+len(newCore)+ctxA))}
	for _, g := range [4]struct {
		p string
		l []string
	}{{" ", left[p-ctxB : p]}, {"-", oldCore}, {"+", newCore}, {" ", left[len(left)-s : len(left)-s+ctxA]}} {
		for _, line := range g.l {
			out = append(out, g.p+line)
		}
	}
	return strings.Join(out, "\n") + "\n"
}

func tokenLineColumns(line string, tokens []Token, contentStart, prefixCols int) []int {
	cols, cur := make([]int, len(tokens)), max(0, min(contentStart, len(line)))
	for i, tok := range tokens {
		if tok.Raw != "" {
			if idx := strings.Index(line[cur:], tok.Raw); idx >= 0 {
				cur += idx
			}
		}
		cols[i], cur = prefixCols+utf8.RuneCountInString(line[contentStart:cur]), min(cur+len(tok.Raw), len(line))
	}
	return cols
}
func firstWordOf(tokens []Token) string {
	for _, tok := range tokens {
		if tok.Kind == "WORD" || tok.Kind == "INLINE_COMMENT" {
			return tok.Upper
		}
	}
	return ""
}
func nextItemIdx(tokens []Token, from int, stopPunct bool) int {
	for j := from; j < len(tokens); j++ {
		switch k := tokens[j].Kind; {
		case k == "RPAREN" || k == "INLINE_COMMENT" || (stopPunct && (k == "PERIOD" || k == "COMMA")):
			return -1
		case k != "PRAGMA" && k != "COMMA":
			return j
		}
	}
	return -1
}
func (s *sectionAlign) set(tokens []Token, cols []int, kwIdx, size int, keepCol, stopAtPunct bool) {
	s.paramSection = true
	if !keepCol || !s.hasSection {
		s.hasSection, s.sectionCol = true, cols[kwIdx]
	}
	s.paramCol = s.sectionCol + size
	if j := nextItemIdx(tokens, kwIdx+1, stopAtPunct); j >= 0 {
		s.paramCol = cols[j]
	}
}
func sectionKeywordIndex(tokens []Token) int {
	for i, tok := range tokens {
		if tok.Kind != "PRAGMA" && tok.Kind != "COMMA" {
			if tok.Kind == "WORD" && inSet(sectionKeywords, tok.Upper) {
				return i
			}
			return -1
		}
	}
	return -1
}
func findInlineSectionKeyword(tokens []Token, startIdx int) int {
	for i, depth := startIdx, 0; i < len(tokens); i++ {
		switch tok := tokens[i]; tok.Kind {
		case "LPAREN":
			depth++
		case "RPAREN":
			depth = max(0, depth-1)
		case "PERIOD", "COMMA", "INLINE_COMMENT":
			if depth == 0 {
				return -1
			}
		case "WORD":
			if depth == 0 && !tok.AfterSelector && inSet(sectionKeywords, tok.Upper) {
				return i
			}
		}
	}
	return -1
}
func endsWithTopLevelComma(tokens []Token) bool {
	depth, last := 0, ""
	for _, tok := range tokens {
		switch tok.Kind {
		case "INLINE_COMMENT", "PRAGMA":
		case "LPAREN":
			depth, last = depth+1, tok.Kind
		case "RPAREN":
			depth, last = max(0, depth-1), tok.Kind
		default:
			if depth == 0 {
				last = tok.Kind
			}
		}
	}
	return last == "COMMA"
}
func trackParens(stmt *activeStatement, tokens []Token, cols []int, baseSpaces, size int) {
	for i, tok := range tokens {
		switch tok.Kind {
		case "PERIOD":
			stmt.parenStack = stmt.parenStack[:0]
		case "LPAREN":
			depth, closed := 0, false
			for j := i; j < len(tokens) && !closed; j++ {
				if tokens[j].Kind == "LPAREN" {
					depth++
				} else if tokens[j].Kind == "RPAREN" {
					depth--
					closed = depth == 0
				}
			}
			if closed {
				continue
			}
			frame := parenFrame{baseSpaces: baseSpaces}
			if next := nextItemIdx(tokens, i+1, false); next >= 0 {
				frame.hasInlineContent, frame.alignCol, frame.paramCol = true, cols[next], cols[next]
				if tokens[next].Kind == "WORD" && inSet(sectionKeywords, tokens[next].Upper) {
					frame.set(tokens, cols, next, size, false, false)
				}
			}
			stmt.parenStack = append(stmt.parenStack, frame)
		case "RPAREN":
			stmt.parenStack = stmt.parenStack[:max(0, len(stmt.parenStack)-1)]
		}
	}
}
func (f *parenFrame) indentCols(tokens []Token, size int) (int, bool) {
	switch {
	case len(tokens) > 0 && tokens[0].Kind == "RPAREN":
		return f.baseSpaces, false
	case inSet(sectionKeywords, firstWordOf(tokens)):
		if !f.hasInlineContent {
			f.paramSection = true
			return f.baseSpaces + size, false
		}
		return cmp.Or(func() int {
			if f.hasSection {
				return f.sectionCol
			}
			return f.alignCol
		}(), 0), true
	case !f.hasInlineContent:
		if f.paramSection {
			return f.baseSpaces + 2*size, false
		}
		return f.baseSpaces + size, false
	case f.hasSection:
		return f.paramCol, false
	}
	return f.alignCol, false
}
func (stmt *activeStatement) initHeader(tokens []Token, cols []int, size int) {
	words := wordsOf(topOf(tokens))
	if len(words) == 0 {
		return
	}
	head := words[0]
	if head == "SELECT" {
		stmt.selectActive = true
		idx := slices.IndexFunc(tokens, func(t Token) bool { return t.Kind == "WORD" && t.Upper == "SELECT" })
		for idx >= 0 && (wordAt(tokens, idx+1) == "SINGLE" || wordAt(tokens, idx+1) == "DISTINCT") {
			idx++
		}
		fieldIdx, clauseOnLine, condOnLine := -1, false, false
		for j := idx + 1; idx >= 0 && j < len(tokens) && tokens[j].Kind != "PERIOD" && tokens[j].Kind != "INLINE_COMMENT"; j++ {
			if tok := tokens[j]; tok.Kind == "WORD" {
				condOnLine = condOnLine || tok.Upper == "WHERE" || tok.Upper == "HAVING" || tok.Upper == "ON"
				if inSet(selectLine1Clauses, tok.Upper) {
					clauseOnLine = true
					continue
				}
			}
			if !clauseOnLine && fieldIdx < 0 && tokens[j].Kind != "PRAGMA" && tokens[j].Kind != "COMMA" {
				fieldIdx = j
			}
		}
		if fieldIdx >= 0 {
			stmt.selectFieldCol = cols[fieldIdx]
		}
		stmt.inSelectFields, stmt.inSelectCondition = !clauseOnLine, condOnLine
		return
	}
	if head == "METHODS" || head == "CLASS-METHODS" {
		stmt.methodDecl, stmt.methodCol = true, stmt.baseCol+size
		if ci := slices.IndexFunc(tokens, func(t Token) bool { return t.Kind == "COLON" }); ci >= 0 {
			for j := ci + 1; j < len(tokens) && tokens[j].Kind != "RPAREN" && tokens[j].Kind != "INLINE_COMMENT" && tokens[j].Kind != "PERIOD"; j++ {
				if tokens[j].Kind != "PRAGMA" && tokens[j].Kind != "COMMA" {
					stmt.methodCol = cols[j]
					break
				}
			}
		}
	}
	if inSet(inlineSectionStatements, head) {
		if kwIdx := findInlineSectionKeyword(tokens, max(0, slices.IndexFunc(tokens, func(t Token) bool { return t.Kind == "WORD" && t.Upper == head })+1)); kwIdx >= 0 {
			stmt.set(tokens, cols, kwIdx, size, false, true)
		}
	}
}
func (stmt *activeStatement) selectIndentColumns(tokens []Token, size int) int {
	fw := firstWordOf(tokens)
	switch {
	case inSet(selectClauseStarters, fw) || (len(tokens) > 0 && tokens[0].Kind == "OP" && tokens[0].Raw == "%"):
		stmt.inSelectFields = false
		stmt.inSelectCondition = fw == "WHERE" || fw == "HAVING" || fw == "ON" || slices.ContainsFunc(tokens, func(t Token) bool { return t.Kind == "WORD" && t.Upper == "ON" })
		return stmt.baseCol + size
	case fw == "AND" || fw == "OR" || fw == "ON" || stmt.inSelectCondition:
		stmt.inSelectCondition = true
		return stmt.baseCol + 2*size
	case stmt.inSelectFields && stmt.selectFieldCol > 0:
		return stmt.selectFieldCol
	}
	return stmt.baseCol + size
}
func (stmt *activeStatement) continuationIndent(tokens []Token, size int) (int, bool, bool) {
	stmt.first = false
	switch {
	case len(stmt.parenStack) > 0:
		f := &stmt.parenStack[len(stmt.parenStack)-1]
		col, rf := f.indentCols(tokens, size)
		return col, rf && f.hasInlineContent, false
	case stmt.selectActive:
		return stmt.selectIndentColumns(tokens, size), false, false
	case stmt.chained && !stmt.methodDecl:
		if startsEndOf(tokens) && stmt.beginOfDepth > 0 {
			stmt.beginOfDepth--
		}
		return stmt.baseCol + (1+stmt.beginOfDepth)*size, false, false
	case inSet(sectionKeywords, firstWordOf(tokens)):
		stmt.paramSection = true
		if stmt.hasSection {
			return stmt.sectionCol, false, true
		}
		if stmt.chained && stmt.methodDecl {
			return stmt.methodCol + size, false, true
		}
		return stmt.baseCol + size, false, true
	case stmt.paramSection:
		if stmt.paramCol > 0 {
			return stmt.paramCol, false, false
		}
		if stmt.hasSection {
			return stmt.sectionCol + size, false, false
		}
		return stmt.baseCol + 2*size, false, false
	case stmt.chained && stmt.methodDecl:
		return stmt.methodCol, false, findInlineSectionKeyword(tokens, 0) >= 0
	}
	return stmt.baseCol + size, false, stmt.methodDecl && findInlineSectionKeyword(tokens, 0) >= 0
}

func FormatAbap(source string, options FormatOptions) (FormatResult, error) {
	size := cmp.Or(options.IndentSize, 2)
	switch {
	case size < 2 || size > 4:
		return FormatResult{}, errors.New("Indent size must be 2, 3 or 4 spaces.")
	case slices.ContainsFunc(options.LineRanges, func(lr LineRange) bool { return lr.Start < 1 || lr.End < lr.Start }):
		return FormatResult{}, errors.New("Line ranges must be 1-based intervals with Start <= End.")
	case strings.IndexByte(source, 0) >= 0:
		return FormatResult{}, errors.New("ABAP source must not contain NUL characters.")
	case source == "":
		return FormatResult{Warnings: []string{}}, nil
	}
	keywordCase := "preserve"
	if options.KeywordCase == "upper" || options.KeywordCase == "lower" {
		keywordCase = options.KeywordCase
	}
	originalLines, ranged := normalizeLines(source), len(options.LineRanges) > 0
	lines, reordered := originalLines, false
	if !ranged {
		lines, reordered = reorderClassImplementations(originalLines)
	}
	rangeFlags := make([]bool, len(originalLines))
	for _, lr := range options.LineRanges {
		for i := max(1, lr.Start) - 1; i < min(len(rangeFlags), lr.End); i++ {
			rangeFlags[i] = true
		}
	}
	bounds, warnings, state := findGlobalClassBoundaries(lines), []string{}, &lexState{}
	type blockFrame struct {
		tag                string
		openerCol, bodyCol int
	}
	var out []string
	var outVerbatim []bool
	var blockStack []blockFrame
	rangedChanged, blankRun, currentBaseSpaces := false, 0, 0
	var statement *activeStatement

	emit := func(text string, preserve, verbatim bool) {
		if !preserve && !verbatim {
			text = trimTrailingWS(text)
		}
		out, outVerbatim = append(out, text), append(outVerbatim, verbatim)
		if verbatim && strings.TrimSpace(text) == "" {
			blankRun++
		} else {
			blankRun = 0
		}
	}
	stackCol := func(body bool) int {
		if len(blockStack) == 0 {
			return 0
		}
		if body {
			return blockStack[len(blockStack)-1].bodyCol
		}
		return blockStack[len(blockStack)-1].openerCol
	}
	pushBlock := func(tag string, oc int) {
		if !ranged {
			oc = len(blockStack) * size
		}
		blockStack = append(blockStack, blockFrame{tag, oc, oc + size})
	}
	hasColon := func(toks []Token) bool {
		return slices.ContainsFunc(toks, func(t Token) bool { return t.Kind == "COLON" })
	}
	start := func(tokens []Token, actualOpenerCol int) int {
		words, head, topTag := wordsOf(topOf(tokens)), "", ""
		if len(words) > 0 {
			head = words[0]
		}
		if len(blockStack) > 0 {
			topTag = blockStack[len(blockStack)-1].tag
		}
		lineCol := stackCol(true)
		switch {
		case closers[head] != nil:
			tags, idx := closers[head], -1
			for i := len(blockStack) - 1; i >= 0; i-- {
				if slices.Contains(tags, blockStack[i].tag) {
					idx = i
					break
				}
			}
			if idx < 0 {
				addWarn(&warnings, "unbalanced-block:"+head)
				if head != "ENDSELECT" {
					blockStack, lineCol = blockStack[:0], 0
				}
			} else {
				if slices.ContainsFunc(blockStack[idx+1:], func(f blockFrame) bool { return !inSet(toleratedUnwind[head], f.tag) }) {
					addWarn(&warnings, "unbalanced-block:"+head)
				}
				lineCol, blockStack = blockStack[idx].openerCol, blockStack[:idx]
			}
		case ((head == "ELSE" || head == "ELSEIF") && topTag == "IF") || (((head == "CATCH" && (len(words) < 2 || words[1] != "SYSTEM-EXCEPTIONS")) || head == "CLEANUP") && topTag == "TRY"):
			lineCol = stackCol(false)
		case (head == "WHEN" && topTag == "WHEN") ||
			((head == "PUBLIC" || head == "PROTECTED" || head == "PRIVATE") && len(words) > 1 && words[1] == "SECTION" && topTag == "CLASS_SECTION") ||
			(inSet(structOpener, head) && !hasColon(tokens) && len(words) >= 3 && words[1] == "END" && words[2] == "OF" && topTag == "STRUCT_DEF"):
			lineCol, blockStack = blockStack[len(blockStack)-1].openerCol, blockStack[:len(blockStack)-1]
		}
		stmtOpener := lineCol
		if actualOpenerCol >= 0 {
			stmtOpener = actualOpenerCol
		}
		statement = &activeStatement{baseCol: lineCol, openerCol: stmtOpener, first: true}
		return lineCol
	}
	finish := func(tokens []Token, oc int) {
		words := wordsOf(topOf(tokens))
		if len(words) == 0 {
			return
		}
		head := words[0]
		switch classKind, _ := classStatementKind(tokens); {
		case classKind == "CLASS_DEF" || classKind == "CLASS_IMPL":
			pushBlock(classKind, oc)
		case head == "INTERFACE" && !slices.Contains(words, "DEFERRED") && !slices.Contains(words, "LOAD"):
			pushBlock("INTERFACE", oc)
		case (head == "PUBLIC" || head == "PROTECTED" || head == "PRIVATE") && len(words) > 1 && words[1] == "SECTION":
			pushBlock("CLASS_SECTION", oc)
		case head == "CATCH" && len(words) > 1 && words[1] == "SYSTEM-EXCEPTIONS":
			pushBlock("CATCH_SYS", oc)
		case head == "ON" && len(words) > 1 && words[1] == "CHANGE":
			pushBlock("ON_CHANGE", oc)
		case head == "AT" && len(words) > 1 && (words[1] == "FIRST" || words[1] == "LAST" || words[1] == "NEW" || (words[1] == "END" && len(words) > 2 && words[2] == "OF")):
			pushBlock("AT", oc)
		case head == "EXEC" && len(words) > 1 && words[1] == "SQL":
			pushBlock("EXEC_SQL", oc)
		case head == "SELECT" && OpensSelectBlock(tokens):
			pushBlock("SELECT", oc)
		case inSet(simpleBlockOpeners, head):
			pushBlock(strings.ReplaceAll(head, "-", "_"), oc)
		}
		if !inSet(alwaysOpaqueOpeners, head) && head != "METHOD" && head != "SELECT" && inSet(structOpener, head) && !hasColon(tokens) && hasWordPair(words, "BEGIN", "OF") {
			pushBlock("STRUCT_DEF", oc)
		}
		updateOpaqueState(words, state)
	}
	for lineIdx, line := range lines {
		currentBaseSpaces = leadingSpaceCount(line)
		if isOpaqueLine(line, state) {
			emit(line, false, true)
			continue
		}
		blob, formatThis := lexLine(line, state, &warnings), !ranged || (lineIdx < len(rangeFlags) && rangeFlags[lineIdx])
		if blob.kind != "code" {
			if !formatThis {
				emit(line, false, true)
				continue
			}
			prevLen := len(out)
			switch blob.kind {
			case "blank":
				capLimit := 2
				if bounds.defToImplBlankLines[lineIdx] {
					capLimit = 3
				} else if slices.ContainsFunc(blockStack, func(f blockFrame) bool {
					return f.tag == "METHOD" || f.tag == "FORM" || f.tag == "FUNCTION" || f.tag == "MODULE"
				}) {
					capLimit = 1
				}
				if len(out) > 0 && blankRun < capLimit {
					out, outVerbatim, blankRun = append(out, ""), append(outVerbatim, false), blankRun+1
				}
			case "comment-full":
				emit(blob.content, false, false)
			case "comment-standalone":
				emit(strings.Repeat(" ", stackCol(true))+blob.content, false, false)
			}
			rangedChanged = rangedChanged || len(out) == prevLen || out[len(out)-1] != line
			continue
		}
		contentStart, passthrough := len(line)-len(blob.content), blob.preserveLeading || blob.opaqueLine || !formatThis
		indentCols, refreshFrame, refreshStmt := contentStart, false, false
		if !passthrough {
			if statement == nil {
				indentCols = start(blob.tokens, -1)
			} else {
				indentCols, refreshFrame, refreshStmt = statement.continuationIndent(blob.tokens, size)
			}
		} else if statement != nil {
			statement.first = false
			if !formatThis {
				isSec := inSet(sectionKeywords, firstWordOf(blob.tokens))
				switch {
				case len(statement.parenStack) > 0:
					if f := &statement.parenStack[len(statement.parenStack)-1]; isSec {
						refreshFrame, f.paramSection = f.hasInlineContent, f.paramSection || !f.hasInlineContent
					}
				case statement.selectActive:
					statement.selectIndentColumns(blob.tokens, size)
				case !statement.chained || statement.methodDecl:
					refreshStmt = isSec || (statement.methodDecl && findInlineSectionKeyword(blob.tokens, 0) >= 0)
				}
			}
		}
		cols := tokenLineColumns(line, blob.tokens, contentStart, indentCols)
		if refreshFrame && statement != nil && len(statement.parenStack) > 0 {
			if f, idx := &statement.parenStack[len(statement.parenStack)-1], sectionKeywordIndex(blob.tokens); idx >= 0 {
				if !f.hasSection {
					f.hasSection, f.sectionCol = true, f.alignCol
				}
				f.set(blob.tokens, cols, idx, size, true, false)
			}
		}
		if refreshStmt && statement != nil {
			idx, keepCol := sectionKeywordIndex(blob.tokens), true
			if idx < 0 && statement.methodDecl {
				idx, keepCol = findInlineSectionKeyword(blob.tokens, 0), !passthrough
			}
			if idx >= 0 {
				statement.set(blob.tokens, cols, idx, size, keepCol, true)
			}
		}
		if passthrough {
			emit(line, formatThis, !formatThis)
		} else {
			content := blob.content
			if keywordCase != "preserve" && !blob.endsInTemplateText && !bounds.globalWrapperLines[lineIdx] {
				if cased, ok := caseLine(blob.tokens, content, keywordCase); ok {
					content = cased
				}
			}
			currentBaseSpaces = indentCols
			emit(strings.Repeat(" ", indentCols)+content, blob.endsInTemplateText, false)
			rangedChanged = rangedChanged || out[len(out)-1] != line
		}
		for index := 0; index < len(blob.tokens); {
			if statement == nil {
				if index = skipInlineComments(blob.tokens, index); index >= len(blob.tokens) {
					break
				}
				start(blob.tokens[index:], indentCols)
			}
			period, end := nextPeriod(blob.tokens, index), len(blob.tokens)
			if period >= 0 {
				end = period + 1
			}
			seg, segCols := blob.tokens[index:end], cols[index:end]
			if statement.first {
				statement.initHeader(seg, segCols, size)
				statement.first = false
			}
			statement.tokens, statement.chained = append(statement.tokens, seg...), statement.chained || hasColon(seg)
			trackParens(statement, seg, segCols, currentBaseSpaces, size)
			if statement.chained && statement.methodDecl && endsWithTopLevelComma(seg) {
				statement.sectionAlign = sectionAlign{}
			}
			if period < 0 {
				break
			}
			complete := statement
			statement, index = nil, period+1
			finish(complete.tokens, complete.openerCol)
		}
		if statement != nil && statement.chained {
			statement.beginOfDepth = max(0, statement.beginOfDepth+chainDepthDelta(blob.tokens, startsEndOf(blob.tokens)))
		}
	}
	for len(out) > 0 && out[len(out)-1] == "" && (len(outVerbatim) == 0 || !outVerbatim[len(outVerbatim)-1]) {
		out, outVerbatim = out[:len(out)-1], outVerbatim[:max(0, len(outVerbatim)-1)]
	}
	formatted := SourceText(out)
	if ranged && !rangedChanged {
		formatted = source
	}
	outputLines := normalizeLines(formatted)
	linesChanged := max(len(originalLines), len(outputLines)) - min(len(originalLines), len(outputLines))
	for i := range min(len(originalLines), len(outputLines)) {
		if originalLines[i] != outputLines[i] {
			linesChanged++
		}
	}
	if formatted != source {
		if err := assertEquivalentReordered(source, formatted, keywordCase, reordered); err != nil {
			return FormatResult{}, err
		}
		return FormatResult{formatted, true, linesChanged, len(originalLines), warnings}, nil
	}
	return FormatResult{formatted, false, linesChanged, len(originalLines), warnings}, nil
}

func caseLine(tokens []Token, content, keywordCase string) (string, bool) {
	cur, identExpected, prevUpper := 0, false, ""
	var out strings.Builder
	out.Grow(len(content))
	for _, tok := range tokens {
		if tok.Kind == "INLINE_COMMENT" {
			break
		}
		rel := strings.Index(content[cur:], tok.Raw)
		if rel < 0 {
			return "", false
		}
		pos := cur + rel
		out.WriteString(content[cur:pos])
		if tok.Kind == "WORD" {
			w := tok.Raw
			if (inSet(caseKeywords, tok.Upper) || (prevUpper == "PREFERRED" && tok.Upper == "PARAMETER")) && !tok.AfterSelector && !(identExpected && !inSet(structuralAfterName, tok.Upper)) {
				if w = strings.ToLower(w); keywordCase == "upper" {
					w = tok.Upper
				}
			}
			out.WriteString(w)
			identExpected, prevUpper = inSet(nameKeywords, tok.Upper) || (prevUpper == "PREFERRED" && tok.Upper == "PARAMETER"), tok.Upper
		} else {
			out.WriteString(tok.Raw)
			if tok.Kind != "PRAGMA" {
				identExpected, prevUpper = false, ""
			}
		}
		cur = pos + len(tok.Raw)
	}
	out.WriteString(content[cur:])
	return out.String(), true
}
