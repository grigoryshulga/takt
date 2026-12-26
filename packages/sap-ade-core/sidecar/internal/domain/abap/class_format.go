package abap

import (
	"cmp"
	"errors"
	"regexp"
	"slices"
	"strings"
)

type sectionKind string

const (
	sectionNone      sectionKind = ""
	sectionPublic    sectionKind = "PUBLIC"
	sectionProtected sectionKind = "PROTECTED"
	sectionPrivate   sectionKind = "PRIVATE"
)

var (
	wrapperEndClassRe      = regexp.MustCompile(`(?i)^ENDCLASS\s*\.$`)
	wrapperClassImplRe     = regexp.MustCompile(`(?i)^CLASS\s+(\S+)\s+IMPLEMENTATION\s*\.$`)
	sapClassBuilderSpacing = implSpacing{2, 2, 2, 0}
	plainSectionMap        = map[string]sectionKind{"PROTECTED SECTION.": sectionProtected, "PRIVATE SECTION.": sectionPrivate}
)

func lexOne(line string) lexedLine { return lexLine(line, &lexState{}, nil) }
func isBlank(line string) bool     { return strings.TrimLeft(line, " \t") == "" }
func isCommentLine(line string) bool {
	return strings.HasPrefix(line, "*") || strings.HasPrefix(strings.TrimLeft(line, " \t"), `"`)
}
func allBlankLines(ls []string) bool {
	return !slices.ContainsFunc(ls, func(l string) bool { return !isBlank(l) })
}
func sameTrimmedLines(a, b []string) bool {
	return slices.EqualFunc(a, b, func(x, y string) bool { return trimTrailingWS(x) == trimTrailingWS(y) })
}
func plainSectionKind(line string) sectionKind {
	return plainSectionMap[strings.ToUpper(strings.TrimSpace(line))]
}
func replaceLine(idx int, line string) lineReplacement {
	return lineReplacement{idx, idx + 1, []string{line}}
}
func sameMethodOrder(a, b []implMethodItem) bool {
	return slices.EqualFunc(a, b, func(x, y implMethodItem) bool { return x.name == y.name })
}
func readbackCanonicalTokens(lines []string) []canonicalToken {
	return canonicalTokensLines(lines, "upper", nil, true)
}
func trimTrailingBlanks(ls []string) []string { _, e := trimBlankBounds(ls); return ls[:e] }
func appendBlanks(out []string, n int) []string {
	if n > 0 {
		return append(out, make([]string, n)...)
	}
	return out
}

func codeToks(line string) ([]Token, bool) {
	if b := lexOne(line); b.kind == "code" {
		return slices.DeleteFunc(b.tokens, func(t Token) bool { return t.Kind == "INLINE_COMMENT" }), true
	}
	return nil, false
}
func trimBlankBounds(lines []string) (s, e int) {
	for s < len(lines) && isBlank(lines[s]) {
		s++
	}
	for e = len(lines); e > s && isBlank(lines[e-1]); e-- {
	}
	return s, e
}
func splitCommentGap(gap []string) (trail, lead []string, blanks int) {
	fb := slices.IndexFunc(gap, isBlank)
	if fb < 0 {
		return nil, cond(len(gap) > 0, gap, nil), 0
	}
	rest, rs := gap[fb+1:], 0
	for rs < len(rest) && isBlank(rest[rs]) {
		rs++
	}
	return cond(fb > 0, gap[:fb], nil), cond(rs < len(rest), rest[rs:], nil), 1 + rs
}
func readQualifiedToken(tokens []Token, i int) (u, raw string, next int) {
	start := i
	if i < len(tokens) && tokens[i].Kind == "OP" && tokens[i].Raw == "!" {
		i++
	}
	if i >= len(tokens) || tokens[i].Kind != "WORD" {
		return "", "", start
	}
	u, raw, i = tokens[i].Upper, tokens[i].Raw, i+1
	if i+1 < len(tokens) && tokens[i].Kind == "SELECTOR" && tokens[i].Raw == "~" && tokens[i+1].Kind == "WORD" {
		u, raw, i = u+"~"+tokens[i+1].Upper, raw+"~"+tokens[i+1].Raw, i+2
	}
	return u, raw, i
}
func updateOpaqueState(words []string, st *lexState) bool {
	if len(words) == 0 {
		return false
	}
	switch h := words[0]; {
	case st.opaque == "" && h == "EXEC" && len(words) > 1 && words[1] == "SQL":
		st.opaque = "EXEC_SQL"
		return true
	case st.opaque == "" && h == "DEFINE":
		st.opaque = "DEFINE"
		return true
	case st.opaque == "" && h == "METHOD" && slices.Contains(words, "DATABASE") && (slices.Contains(words, "PROCEDURE") || slices.Contains(words, "FUNCTION")):
		st.opaque = "AMDP"
		return true
	case opaqueClosers[h] != "" && st.opaque == opaqueClosers[h]:
		st.opaque = ""
	}
	return false
}
func walkStatements(lines []string, trackOpaque bool, onLine func(int, string, bool, lexedLine, int), onStmt func([]Token, int, int, int)) {
	state, stmt, stmtStart := &lexState{}, []Token(nil), -1
	for idx, line := range lines {
		if trackOpaque && isOpaqueLine(line, state) {
			if onLine != nil {
				onLine(idx, line, true, lexedLine{}, -1)
			}
			continue
		}
		blob, opaqueTail := lexLine(line, state, nil), -1
		if blob.kind == "code" && (trackOpaque || onStmt != nil) {
			periods := 0
			for _, t := range blob.tokens {
				if t.Kind == "PERIOD" {
					periods++
				}
			}
			for i := 0; i < len(blob.tokens); {
				if len(stmt) == 0 {
					if i = skipInlineComments(blob.tokens, i); i >= len(blob.tokens) {
						break
					}
					stmtStart = idx
				}
				p := nextPeriod(blob.tokens, i)
				if p < 0 {
					stmt = append(stmt, blob.tokens[i:]...)
					break
				}
				stmt = append(stmt, blob.tokens[i:p+1]...)
				opened := updateOpaqueState(wordsOf(topOf(stmt)), state)
				if onStmt != nil {
					onStmt(stmt, stmtStart, idx, periods)
				}
				stmt, stmtStart, i = nil, -1, p+1
				if opened && opaqueTail < 0 && i < len(blob.tokens) {
					opaqueTail = i
				}
			}
		}
		if onLine != nil {
			onLine(idx, line, false, blob, opaqueTail)
		}
	}
}
func canonicalTokensLines(lines []string, keywordCase string, ciLines map[int]bool, trackOpaque bool) []canonicalToken {
	var tokens []canonicalToken
	walkStatements(lines, trackOpaque, func(idx int, line string, opaque bool, blob lexedLine, opaqueTail int) {
		switch {
		case opaque:
			tokens = append(tokens, canonicalToken{"OPAQUE_LINE", trimTrailingWS(line)})
		case blob.kind == "blank":
		case blob.kind == "comment-full":
			tokens = append(tokens, canonicalToken{"COMMENT_FULL", trimTrailingWS(blob.content)})
		case blob.kind == "comment-standalone":
			tokens = append(tokens, canonicalToken{"COMMENT_STANDALONE", trimTrailingWS(blob.content)})
		default:
			ignoreCase := trackOpaque || keywordCase != "preserve" || ciLines[idx]
			for ti, tok := range blob.tokens {
				switch {
				case opaqueTail >= 0 && ti >= opaqueTail:
					tokens = append(tokens, canonicalToken{"OPAQUE_TAIL", tok.Raw})
				case tok.Kind == "INLINE_COMMENT":
					tokens = append(tokens, canonicalToken{"COMMENT_INLINE", trimTrailingWS(tok.Raw)})
				case tok.Kind == "WORD" && ignoreCase:
					tokens = append(tokens, canonicalToken{"WORD", tok.Upper})
				default:
					tokens = append(tokens, canonicalToken{tok.Kind, tok.Raw})
				}
			}
			if trackOpaque && blob.endsInTemplateText {
				tokens = append(tokens, canonicalToken{"TEMPLATE_NL", "\n"})
			}
		}
	}, nil)
	return tokens
}

type (
	classDefInfo struct {
		name                          string
		isPublic                      bool
		startLine, headerEnd, endLine int
	}
	rawMethodSpan struct {
		name       string
		start, end int
	}
	implMethodItem struct {
		name                                         string
		origIndex                                    int
		leadingComments, bodyLines, trailingComments []string
	}
	implSpacing   struct{ blanksAfterHeader, blanksAfterPreamble, blankSeparatorCount, blanksBeforeEnd int }
	classImplInfo struct {
		name                               string
		headerStart, headerEnd, endLine    int
		canReorder, hasBlankBeforeEpilogue bool
		preamble, epilogue                 []string
		spacing                            implSpacing
		gapBlanks                          []int
		methods                            []implMethodItem
	}
	globalClassBoundaries struct {
		definitions                             map[string]*classDefInfo
		implementations                         []*classImplInfo
		globalWrapperLines, defToImplBlankLines map[int]bool
	}
	lineReplacement struct {
		start, end int
		lines      []string
	}
	defSegment struct {
		kind       sectionKind
		headerLine string
		lines      []string
	}
)

func parseClassStructures(lines []string) (map[string]*classDefInfo, []*classImplInfo) {
	defs, impls := map[string]*classDefInfo{}, []*classImplInfo(nil)
	var curDef *classDefInfo
	var curImpl *classImplInfo
	var rawMs []rawMethodSpan
	var seen map[string]bool
	var openM *rawMethodSpan
	walkStatements(lines, true, nil, func(stmt []Token, sLine, eLine, periods int) {
		top := topNonComment(stmt)
		words := wordsOf(top)
		if len(words) == 0 {
			return
		}
		head := words[0]
		kind, clsName := classStatementKind(stmt)
		if curDef == nil && kind == "CLASS_DEF" {
			curDef = &classDefInfo{clsName, slices.Contains(words, "PUBLIC"), sLine, eLine, -1}
		} else if curDef != nil && head == "ENDCLASS" {
			curDef.endLine = eLine
			defs[curDef.name], curDef = curDef, nil
		}
		switch {
		case curImpl == nil:
			if kind == "CLASS_IMPL" {
				curImpl, rawMs, seen, openM = &classImplInfo{name: clsName, headerStart: sLine, headerEnd: eLine, canReorder: periods == 1}, nil, map[string]bool{}, nil
			}
		case openM != nil:
			if head == "ENDMETHOD" {
				curImpl.canReorder, rawMs, openM = curImpl.canReorder && periods == 1 && sLine == eLine, append(rawMs, rawMethodSpan{openM.name, openM.start, eLine}), nil
			} else if head == "METHOD" || head == "ENDCLASS" {
				curImpl.canReorder = false
			}
		case head == "ENDCLASS":
			curImpl.endLine, curImpl.canReorder = eLine, curImpl.canReorder && periods == 1 && sLine == eLine && eLine > curImpl.headerEnd
			impls, curImpl = append(impls, finalizeImplementation(curImpl, rawMs, lines)), nil
		case head == "METHOD":
			name, _, _ := readQualifiedToken(top, 1)
			curImpl.canReorder = curImpl.canReorder && name != "" && periods == 1 && !seen[name]
			if name != "" {
				seen[name] = true
			}
			openM = &rawMethodSpan{name: name, start: sLine}
		default:
			curImpl.canReorder = false
		}
	})
	return defs, impls
}
func finalizeImplementation(impl *classImplInfo, rawMethods []rawMethodSpan, lines []string) *classImplInfo {
	if !impl.canReorder || len(rawMethods) == 0 {
		return impl
	}
	items, gapBlanks := make([]implMethodItem, len(rawMethods)), make([]int, len(rawMethods))
	for i, m := range rawMethods {
		items[i] = implMethodItem{name: m.name, origIndex: i, bodyLines: slices.Clone(lines[m.start : m.end+1])}
	}
	gap0, split := lines[impl.headerEnd+1:rawMethods[0].start], rawMethods[0].start-impl.headerEnd-1
	for split > 0 && !isBlank(gap0[split-1]) {
		split--
	}
	if split < len(gap0) {
		items[0].leadingComments = slices.Clone(gap0[split:])
	}
	ps, pe := trimBlankBounds(gap0[:split])
	impl.spacing.blanksAfterHeader = ps
	if pe > ps {
		impl.preamble, impl.spacing.blanksAfterPreamble = slices.Clone(gap0[ps:pe]), split-pe
	}
	for i := 1; i < len(rawMethods); i++ {
		tr, ld, bl := splitCommentGap(lines[rawMethods[i-1].end+1 : rawMethods[i].start])
		items[i-1].trailingComments, items[i].leadingComments, gapBlanks[i] = slices.Clone(tr), slices.Clone(ld), bl
		impl.spacing.blankSeparatorCount = max(impl.spacing.blankSeparatorCount, bl)
	}
	gapK, te := lines[rawMethods[len(rawMethods)-1].end+1:impl.endLine], 0
	for te < len(gapK) && !isBlank(gapK[te]) {
		te++
	}
	if te > 0 {
		items[len(items)-1].trailingComments = slices.Clone(gapK[:te])
	}
	rest := gapK[te:]
	if es, ee := trimBlankBounds(rest); ee > es {
		impl.epilogue, impl.hasBlankBeforeEpilogue, impl.spacing.blanksBeforeEnd = slices.Clone(rest[es:ee]), es > 0, len(rest)-ee
	} else {
		impl.spacing.blanksBeforeEnd = len(rest)
	}
	impl.gapBlanks, impl.methods = gapBlanks, items
	return impl
}
func assembleImplementationBodyWithGaps(impl *classImplInfo, ordered []implMethodItem, sp implSpacing, perGapBlanks []int) []string {
	var out []string
	if len(impl.preamble) > 0 || len(ordered) > 0 {
		out = appendBlanks(out, sp.blanksAfterHeader)
	}
	if len(impl.preamble) > 0 {
		out = appendBlanks(append(out, impl.preamble...), cond(len(ordered) > 0, max(1, sp.blanksAfterPreamble), 0))
	}
	for i, m := range ordered {
		if i > 0 {
			sep := sp.blankSeparatorCount
			if i < len(perGapBlanks) {
				sep = perGapBlanks[i]
			}
			out = appendBlanks(out, cond(len(ordered[i-1].trailingComments) > 0, max(1, sep), sep))
		}
		out = append(append(append(out, m.leadingComments...), m.bodyLines...), m.trailingComments...)
	}
	if len(impl.epilogue) > 0 {
		if len(out) > 0 && (impl.hasBlankBeforeEpilogue || (len(ordered) > 0 && len(ordered[len(ordered)-1].trailingComments) > 0)) {
			out = append(out, "")
		}
		out = append(out, impl.epilogue...)
	}
	return appendBlanks(out, cond(len(out) > 0, sp.blanksBeforeEnd, 0))
}
func splitInlineComment(line string) (string, string) {
	if blob := lexOne(line); blob.kind == "code" {
		for _, tok := range blob.tokens {
			if tok.Kind == "INLINE_COMMENT" {
				if pos := strings.LastIndex(blob.content, tok.Raw); pos >= 0 {
					return strings.TrimSpace(blob.content[:pos]), trimTrailingWS(blob.content[pos:])
				}
			}
		}
		return strings.TrimSpace(blob.content), ""
	}
	return strings.TrimSpace(line), ""
}
func formatGlobalWrapperLine(line, kind, className string) (string, bool) {
	code, comment := splitInlineComment(line)
	upper := ""
	if kind == "ENDCLASS" && wrapperEndClassRe.MatchString(code) {
		upper = "ENDCLASS."
	} else if kind == "CLASS_IMPL" {
		if m := wrapperClassImplRe.FindStringSubmatch(code); m != nil && strings.ToUpper(m[1]) == className {
			upper = "CLASS " + className + " IMPLEMENTATION."
		}
	}
	if upper == "" {
		return line, false
	}
	return strings.TrimRight(upper+" "+comment, " "), true
}
func findGlobalClassBoundaries(lines []string) globalClassBoundaries {
	defs, impls := parseClassStructures(lines)
	wrappers, defToImpl := map[int]bool{}, map[int]bool{}
	for _, impl := range impls {
		def := defs[impl.name]
		if def == nil || !def.isPublic {
			continue
		}
		for _, idx := range [3]int{def.endLine, impl.headerStart, impl.endLine} {
			if idx >= 0 && (idx != impl.headerStart || impl.headerStart == impl.headerEnd) {
				wrappers[idx] = true
			}
		}
		if def.endLine >= 0 && impl.headerStart > def.endLine && allBlankLines(lines[def.endLine+1:impl.headerStart]) {
			for i := def.endLine + 1; i < impl.headerStart; i++ {
				defToImpl[i] = true
			}
		}
	}
	return globalClassBoundaries{defs, impls, wrappers, defToImpl}
}
func applyLineReplacements(lines []string, reps []lineReplacement) []string {
	if len(reps) == 0 {
		return lines
	}
	slices.SortFunc(reps, func(a, b lineReplacement) int {
		return cmp.Or(cmp.Compare(a.start, b.start), cmp.Compare(a.end, b.end))
	})
	out, cur := make([]string, 0, len(lines)), 0
	for _, rep := range reps {
		if rep.start >= cur {
			out, cur = append(append(out, lines[cur:rep.start]...), rep.lines...), rep.end
		}
	}
	return append(out, lines[cur:]...)
}
func reorderClassImplementations(lines []string) ([]string, bool) {
	defs, impls := parseClassStructures(lines)
	if len(defs) == 0 || len(impls) == 0 {
		return lines, false
	}
	var reps []lineReplacement
	reordered, matched := false, map[int]*classImplInfo{}
	upperRep := func(idx int, kind, name string) {
		if u, _ := formatGlobalWrapperLine(lines[idx], kind, name); u != lines[idx] {
			reps = append(reps, replaceLine(idx, u))
		}
	}
	for _, impl := range impls {
		def := defs[impl.name]
		if def == nil || !def.isPublic {
			continue
		}
		matched[def.endLine] = impl
		if impl.headerStart == impl.headerEnd {
			upperRep(impl.headerStart, "CLASS_IMPL", impl.name)
		}
		upperRep(impl.endLine, "ENDCLASS", impl.name)
		if !impl.canReorder {
			continue
		}
		if len(impl.methods) == 0 {
			if impl.endLine-impl.headerEnd > 1 && allBlankLines(lines[impl.headerEnd+1:impl.endLine]) {
				reps = append(reps, lineReplacement{impl.headerEnd + 1, impl.endLine, nil})
			}
			continue
		}
		ordered := slices.Clone(impl.methods)
		slices.SortFunc(ordered, func(a, b implMethodItem) int {
			return cmp.Or(cmp.Compare(a.name, b.name), cmp.Compare(a.origIndex, b.origIndex))
		})
		reordered = reordered || slices.ContainsFunc(ordered, func(m implMethodItem) bool { return ordered[m.origIndex].name != m.name })
		reps = append(reps, lineReplacement{impl.headerEnd + 1, impl.endLine, assembleImplementationBodyWithGaps(impl, ordered, sapClassBuilderSpacing, nil)})
	}
	for defEnd, impl := range matched {
		if _, trimStart := trimBlankBounds(lines[:defEnd]); trimStart < defEnd {
			reps = append(reps, lineReplacement{trimStart, defEnd, nil})
		}
		upperRep(defEnd, "ENDCLASS", impl.name)
		if impl.headerStart > defEnd && allBlankLines(lines[defEnd+1:impl.headerStart]) && impl.headerStart-defEnd-1 != 3 {
			reps = append(reps, lineReplacement{defEnd + 1, impl.headerStart, []string{"", "", ""}})
		}
	}
	return applyLineReplacements(lines, reps), reordered
}
func collectOutsideImpls(lines []string, impls []*classImplInfo, wrapperLines map[int]bool) ([]string, map[int]bool) {
	var kept []string
	keptWrap, cur := map[int]bool{}, 0
	add := func(from, to int) {
		for i := from; i < to; i++ {
			if wrapperLines[i] {
				keptWrap[len(kept)] = true
			}
			kept = append(kept, lines[i])
		}
	}
	for _, impl := range impls {
		if impl.endLine > impl.headerEnd {
			add(cur, impl.headerEnd+1)
			cur = impl.endLine
		}
	}
	add(cur, len(lines))
	return kept, keptWrap
}
func stealBoundaryTokens(dst, src, target *[]canonicalToken, fromEnd bool) {
	if len(*dst) > 0 || len(*target) == 0 || len(*src) < len(*target) {
		return
	}
	if !fromEnd && slices.Equal((*src)[:len(*target)], *target) {
		*dst, *src = *target, (*src)[len(*target):]
	} else if fromEnd && slices.Equal((*src)[len(*src)-len(*target):], *target) {
		*dst, *src = *target, (*src)[:len(*src)-len(*target)]
	}
}
func sameReorderedImpl(li, ri *classImplInfo, tokFn func([]string) []canonicalToken, steal bool) bool {
	if li.name != ri.name || len(li.methods) != len(ri.methods) {
		return false
	}
	tokMs := func(ms []implMethodItem) [][3][]canonicalToken {
		out := make([][3][]canonicalToken, len(ms))
		for i, m := range ms {
			out[i] = [3][]canonicalToken{tokFn(m.leadingComments), tokFn(m.bodyLines), tokFn(m.trailingComments)}
		}
		return out
	}
	lPre, rPre, lEpi, rEpi, lMs, rMs := tokFn(li.preamble), tokFn(ri.preamble), tokFn(li.epilogue), tokFn(ri.epilogue), tokMs(li.methods), tokMs(ri.methods)
	if steal && len(ri.methods) > 0 {
		n := len(ri.methods)
		stealBoundaryTokens(&rPre, &rMs[0][0], &lPre, false)
		stealBoundaryTokens(&lPre, &lMs[0][0], &rPre, false)
		stealBoundaryTokens(&rEpi, &rMs[n-1][2], &lEpi, true)
		stealBoundaryTokens(&lEpi, &lMs[n-1][2], &rEpi, true)
	}
	if !slices.Equal(lPre, rPre) || !slices.Equal(lEpi, rEpi) {
		return false
	}
	rightByName := make(map[string][]canonicalToken, len(ri.methods))
	for i, m := range ri.methods {
		rightByName[m.name] = slices.Concat(rMs[i][0], rMs[i][1], rMs[i][2])
	}
	return !slices.ContainsFunc(li.methods, func(m implMethodItem) bool {
		rt, ok := rightByName[m.name]
		return !ok || !slices.Equal(slices.Concat(lMs[m.origIndex][0], lMs[m.origIndex][1], lMs[m.origIndex][2]), rt)
	})
}
func sameClassImplementations(lLines, rLines []string, lImpls, rImpls []*classImplInfo, lWrap, rWrap map[int]bool, tokFn func([]string, map[int]bool) []canonicalToken, steal bool) bool {
	if len(lImpls) != len(rImpls) {
		return false
	}
	lOut, lKeepWrap := collectOutsideImpls(lLines, lImpls, lWrap)
	rOut, rKeepWrap := collectOutsideImpls(rLines, rImpls, rWrap)
	if !slices.Equal(tokFn(lOut, lKeepWrap), tokFn(rOut, rKeepWrap)) {
		return false
	}
	plainTok := func(ls []string) []canonicalToken { return tokFn(ls, nil) }
	for i, li := range lImpls {
		ri := rImpls[i]
		if steal && sameMethodOrder(li.methods, ri.methods) {
			if (li.endLine > li.headerEnd) != (ri.endLine > ri.headerEnd) || (li.endLine > li.headerEnd && !slices.Equal(plainTok(lLines[li.headerEnd+1:li.endLine]), plainTok(rLines[ri.headerEnd+1:ri.endLine]))) {
				return false
			}
		} else if !sameReorderedImpl(li, ri, plainTok, steal) {
			return false
		}
	}
	return true
}
func assertEquivalentReordered(before, after, keywordCase string, allowMethodReorder bool) error {
	errGuard := errors.New("ABAP formatter internal guard rejected an unexpected token change.")
	bLines, aLines := normalizeLines(before), normalizeLines(after)
	bBounds, aBounds := findGlobalClassBoundaries(bLines), findGlobalClassBoundaries(aLines)
	tokFn := func(ls []string, w map[int]bool) []canonicalToken {
		return canonicalTokensLines(ls, keywordCase, w, false)
	}
	if !allowMethodReorder {
		return cond(slices.Equal(tokFn(bLines, bBounds.globalWrapperLines), tokFn(aLines, aBounds.globalWrapperLines)), nil, errGuard)
	}
	filter := func(b globalClassBoundaries) []*classImplInfo {
		return slices.DeleteFunc(slices.Clone(b.implementations), func(impl *classImplInfo) bool {
			def := b.definitions[impl.name]
			return def == nil || !def.isPublic || !impl.canReorder || len(impl.methods) == 0
		})
	}
	return cond(sameClassImplementations(bLines, aLines, filter(bBounds), filter(aBounds), bBounds.globalWrapperLines, aBounds.globalWrapperLines, tokFn, false), nil, errGuard)
}
func parseSectionHeaderLine(line string) (sectionKind, bool) {
	if toks, ok := codeToks(line); ok && len(toks) == 3 && toks[0].Kind == "WORD" && wordAt(toks, 1) == "SECTION" && toks[2].Kind == "PERIOD" {
		if k := sectionKind(toks[0].Upper); k == sectionPublic || k == sectionProtected || k == sectionPrivate {
			return k, true
		}
	}
	return sectionNone, false
}
func IsSapSectionBoilerplateLine(line, sectionKind, className string) bool {
	t := strings.ToLower(strings.TrimSpace(line))
	return t == `*"* do not include other source files here!!!` ||
		((sectionKind == "PROTECTED" || sectionKind == "PRIVATE") && t == `*"* `+strings.ToLower(sectionKind)+` components of class `+strings.ToLower(className))
}
func splitDefSegments(body []string) []defSegment {
	segs := []defSegment{{kind: sectionNone}}
	for _, line := range body {
		if k, ok := parseSectionHeaderLine(line); ok {
			segs = append(segs, defSegment{kind: k, headerLine: line})
		} else {
			segs[len(segs)-1].lines = append(segs[len(segs)-1].lines, line)
		}
	}
	return segs
}
func stripSynthesizedEmptySections(sapLines, localLines []string) []string {
	sapDefs, _ := parseClassStructures(sapLines)
	localDefs, _ := parseClassStructures(localLines)
	var reps []lineReplacement
	for name, sd := range sapDefs {
		ld := localDefs[name]
		if ld == nil || !sd.isPublic || !ld.isPublic || sd.endLine <= sd.headerEnd || ld.endLine <= ld.headerEnd {
			continue
		}
		sapBody, localBody := sapLines[sd.headerEnd+1:sd.endLine], localLines[ld.headerEnd+1:ld.endLine]
		hasProt := slices.ContainsFunc(localBody, func(l string) bool { return plainSectionKind(l) == sectionProtected })
		privIdx := slices.IndexFunc(localBody, func(l string) bool { return plainSectionKind(l) == sectionPrivate })
		if hasProt && privIdx >= 0 {
			continue
		}
		segs, kept, dropped := splitDefSegments(sapBody), make([]defSegment, 0, 4), false
		for idx, seg := range segs {
			pk := plainSectionKind(seg.headerLine)
			if ((pk == sectionProtected && !hasProt) || (pk == sectionPrivate && privIdx < 0)) &&
				(idx == len(segs)-1 || (pk == sectionProtected && plainSectionKind(segs[idx+1].headerLine) == sectionPrivate)) &&
				!slices.ContainsFunc(seg.lines, func(l string) bool { return !isBlank(l) && !IsSapSectionBoilerplateLine(l, string(pk), name) }) {
				dropped = true
				continue
			}
			kept = append(kept, seg)
		}
		if !dropped {
			continue
		}
		blanksBeforePriv, trailingBlanks := 0, len(localBody)-len(trimTrailingBlanks(localBody))
		if privIdx > 0 {
			blanksBeforePriv = privIdx - len(trimTrailingBlanks(localBody[:privIdx]))
		}
		var out []string
		for i, seg := range kept {
			if seg.kind != sectionNone {
				if plainSectionKind(seg.headerLine) == sectionPrivate && len(out) > 0 {
					out = appendBlanks(trimTrailingBlanks(out), blanksBeforePriv)
				}
				out = append(out, seg.headerLine)
			}
			out = cond(i == len(kept)-1, appendBlanks(append(out, trimTrailingBlanks(seg.lines)...), trailingBlanks), append(out, seg.lines...))
		}
		reps = append(reps, lineReplacement{sd.headerEnd + 1, sd.endLine, out})
	}
	return applyLineReplacements(sapLines, reps)
}
func lineTemplateTextFlags(lines []string) []bool {
	flags := make([]bool, len(lines))
	walkStatements(lines, true, func(idx int, _ string, opaque bool, blob lexedLine, _ int) {
		flags[idx] = !opaque && blob.endsInTemplateText
	}, nil)
	return flags
}
func sameCodeTokensIgnoringWordCase(sapLine, localLine string) bool {
	sb, lb := lexOne(sapLine), lexOne(localLine)
	return sb.kind == "code" && lb.kind == "code" && len(sb.tokens) > 0 && slices.EqualFunc(sb.tokens, lb.tokens, func(st, lt Token) bool {
		return st.Kind == lt.Kind && ((st.Kind == "WORD" && st.Upper == lt.Upper) ||
			(st.Kind == "INLINE_COMMENT" && trimTrailingWS(st.Raw) == trimTrailingWS(lt.Raw)) ||
			(st.Kind != "WORD" && st.Kind != "INLINE_COMMENT" && st.Raw == lt.Raw))
	})
}
func isSingleLineMethodWrapper(line string, isEnd bool) bool {
	toks, ok := codeToks(line)
	return ok && cond(isEnd, len(toks) == 2 && wordAt(toks, 0) == "ENDMETHOD" && toks[1].Kind == "PERIOD", len(toks) >= 3 && wordAt(toks, 0) == "METHOD" && nextPeriod(toks, 0) == len(toks)-1)
}
func alignDefinitionBody(sapBody, localBody []string) []string {
	sapSegs, localByKind := splitDefSegments(sapBody), map[sectionKind]defSegment{}
	for _, seg := range splitDefSegments(localBody) {
		if _, exists := localByKind[seg.kind]; !exists {
			localByKind[seg.kind] = seg
		}
	}
	var out []string
	for _, s := range sapSegs {
		l, ok := localByKind[s.kind]
		if !ok {
			if s.kind != sectionNone {
				out = append(out, s.headerLine)
			}
			out = append(out, s.lines...)
			continue
		}
		if s.kind != sectionNone {
			out = append(out, cond(s.headerLine != l.headerLine && sameCodeTokensIgnoringWordCase(s.headerLine, l.headerLine), l.headerLine, s.headerLine))
		}
		sf, se := trimBlankBounds(s.lines)
		lf, le := trimBlankBounds(l.lines)
		switch {
		case sf == se && lf == le:
			out = append(out, l.lines...)
		case sf < se && lf < le:
			sapCore, localCore := s.lines[sf:se], l.lines[lf:le]
			sapNB, aligned := nonBlankLinesOnly(sapCore), sapCore
			if len(sapNB) > 0 && sameTrimmedLines(sapNB, nonBlankLinesOnly(localCore)) {
				aligned = make([]string, 0, len(localCore))
				for _, line := range localCore {
					if isBlank(line) {
						aligned = append(aligned, line)
					} else {
						aligned, sapNB = append(aligned, sapNB[0]), sapNB[1:]
					}
				}
			}
			out = append(append(append(out, l.lines[:lf]...), aligned...), l.lines[le:]...)
		default:
			out = append(out, s.lines...)
		}
	}
	return out
}
func alignWrapperIfSame(reps *[]lineReplacement, sapLines, localLines []string, sIdx, lIdx int, kind, name string) {
	if sapLines[sIdx] != localLines[lIdx] {
		s, ok1 := formatGlobalWrapperLine(sapLines[sIdx], kind, name)
		l, ok2 := formatGlobalWrapperLine(localLines[lIdx], kind, name)
		if ok1 && ok2 && s == l {
			*reps = append(*reps, replaceLine(sIdx, localLines[lIdx]))
		}
	}
}
func alignMethodWrappersAndCommentGaps(sapImpl, localImpl *classImplInfo) (classImplInfo, []implMethodItem) {
	adj, sapMethods := *sapImpl, make([]implMethodItem, len(sapImpl.methods))
	adj.preamble, adj.epilogue = slices.Clone(sapImpl.preamble), slices.Clone(sapImpl.epilogue)
	for i, m := range sapImpl.methods {
		sapMethods[i] = implMethodItem{m.name, m.origIndex, slices.Clone(m.leadingComments), slices.Clone(m.bodyLines), slices.Clone(m.trailingComments)}
	}
	if n := len(sapMethods); n > 0 {
		if k := len(localImpl.preamble); len(adj.preamble) == 0 && k > 0 && len(sapMethods[0].leadingComments) >= k && sameTrimmedLines(sapMethods[0].leadingComments[:k], localImpl.preamble) {
			adj.preamble, sapMethods[0].leadingComments = slices.Clone(sapMethods[0].leadingComments[:k]), slices.Clone(sapMethods[0].leadingComments[k:])
		}
		if k := len(sapMethods[n-1].trailingComments) - len(localImpl.epilogue); len(adj.epilogue) == 0 && len(localImpl.epilogue) > 0 && k >= 0 && sameTrimmedLines(sapMethods[n-1].trailingComments[k:], localImpl.epilogue) {
			adj.epilogue, sapMethods[n-1].trailingComments, adj.hasBlankBeforeEpilogue = slices.Clone(sapMethods[n-1].trailingComments[k:]), slices.Clone(sapMethods[n-1].trailingComments[:k]), localImpl.hasBlankBeforeEpilogue
		}
	}
	localRank, localByName := make(map[string]int, len(localImpl.methods)), make(map[string]implMethodItem, len(localImpl.methods))
	for idx, lm := range localImpl.methods {
		localRank[lm.name], localByName[lm.name] = idx, lm
	}
	rankOf := func(name string) int {
		if r, ok := localRank[name]; ok {
			return r
		}
		return len(localImpl.methods)
	}
	slices.SortFunc(sapMethods, func(a, b implMethodItem) int {
		return cmp.Or(cmp.Compare(rankOf(a.name), rankOf(b.name)), cmp.Compare(a.origIndex, b.origIndex))
	})
	alignLine := func(sapL *string, locL string, isEnd bool) {
		if *sapL != locL && isSingleLineMethodWrapper(*sapL, isEnd) && isSingleLineMethodWrapper(locL, isEnd) && sameCodeTokensIgnoringWordCase(*sapL, locL) {
			*sapL = locL
		}
	}
	for i := range sapMethods {
		if item := &sapMethods[i]; len(item.bodyLines) > 0 {
			if lm, ok := localByName[item.name]; ok && len(lm.bodyLines) > 0 {
				alignLine(&item.bodyLines[0], lm.bodyLines[0], false)
				alignLine(&item.bodyLines[len(item.bodyLines)-1], lm.bodyLines[len(lm.bodyLines)-1], true)
			}
		}
	}
	reconcileGap := func(sapA, sapB *[]string, localA, localB []string) bool {
		if sapGap := slices.Concat(*sapA, *sapB); sameTrimmedLines(sapGap, slices.Concat(localA, localB)) {
			*sapA, *sapB = slices.Clone(sapGap[:len(localA)]), slices.Clone(sapGap[len(localA):])
			return true
		}
		return false
	}
	if len(sapMethods) > 0 && len(localImpl.methods) > 0 {
		if sapMethods[0].name == localImpl.methods[0].name {
			reconcileGap(&adj.preamble, &sapMethods[0].leadingComments, localImpl.preamble, localImpl.methods[0].leadingComments)
		}
		for i := 1; i < min(len(sapMethods), len(localImpl.methods)); i++ {
			if sapMethods[i-1].name == localImpl.methods[i-1].name && sapMethods[i].name == localImpl.methods[i].name {
				reconcileGap(&sapMethods[i-1].trailingComments, &sapMethods[i].leadingComments, localImpl.methods[i-1].trailingComments, localImpl.methods[i].leadingComments)
			}
		}
		if ls, ll := len(sapMethods)-1, len(localImpl.methods)-1; sapMethods[ls].name == localImpl.methods[ll].name && reconcileGap(&sapMethods[ls].trailingComments, &adj.epilogue, localImpl.methods[ll].trailingComments, localImpl.epilogue) {
			adj.hasBlankBeforeEpilogue = localImpl.hasBlankBeforeEpilogue
		}
	}
	return adj, sapMethods
}
func alignClassStructuresForCompare(sapLines, localLines []string) []string {
	sapDefs, sapImpls := parseClassStructures(sapLines)
	localDefs, localImpls := parseClassStructures(localLines)
	var reps []lineReplacement
	alignSingle := func(sIdx, lIdx int) {
		if sapLines[sIdx] != localLines[lIdx] && sameCodeTokensIgnoringWordCase(sapLines[sIdx], localLines[lIdx]) {
			reps = append(reps, replaceLine(sIdx, localLines[lIdx]))
		}
	}
	for name, sd := range sapDefs {
		ld := localDefs[name]
		if ld == nil {
			continue
		}
		if sd.endLine <= sd.headerEnd || ld.endLine <= ld.headerEnd {
			if sd.startLine == sd.endLine && ld.startLine == ld.endLine {
				alignSingle(sd.startLine, ld.startLine)
			}
			continue
		}
		sapHdr, localHdr := sapLines[sd.startLine:sd.headerEnd+1], localLines[ld.startLine:ld.headerEnd+1]
		if !slices.Equal(sapHdr, localHdr) && ((len(sapHdr) != len(localHdr) && slices.Equal(readbackCanonicalTokens(sapHdr), readbackCanonicalTokens(localHdr))) ||
			(len(sapHdr) == len(localHdr) && slices.EqualFunc(sapHdr, localHdr, func(a, b string) bool { return a == b || sameCodeTokensIgnoringWordCase(a, b) }))) {
			reps = append(reps, lineReplacement{sd.startLine, sd.headerEnd + 1, slices.Clone(localHdr)})
		}
		if sapBody := sapLines[sd.headerEnd+1 : sd.endLine]; true {
			if aligned := alignDefinitionBody(sapBody, localLines[ld.headerEnd+1:ld.endLine]); !slices.Equal(sapBody, aligned) {
				reps = append(reps, lineReplacement{sd.headerEnd + 1, sd.endLine, aligned})
			}
		}
		alignWrapperIfSame(&reps, sapLines, localLines, sd.endLine, ld.endLine, "ENDCLASS", name)
	}
	localByName := make(map[string]*classImplInfo, len(localImpls))
	for _, impl := range localImpls {
		localByName[impl.name] = impl
	}
	for _, si := range sapImpls {
		li := localByName[si.name]
		if li == nil {
			continue
		}
		if sd, ld := sapDefs[si.name], localDefs[si.name]; sd != nil && ld != nil && si.headerStart > sd.endLine && li.headerStart > ld.endLine {
			if sb, lb := sapLines[sd.endLine+1:si.headerStart], localLines[ld.endLine+1:li.headerStart]; allBlankLines(sb) && allBlankLines(lb) && len(sb) != len(lb) {
				reps = append(reps, lineReplacement{sd.endLine + 1, si.headerStart, make([]string, len(lb))})
			}
		}
		if si.endLine <= si.headerEnd || li.endLine <= li.headerEnd {
			if si.headerStart == si.endLine && li.headerStart == li.endLine {
				alignSingle(si.headerStart, li.headerStart)
			}
			continue
		}
		if si.headerStart == si.headerEnd && li.headerStart == li.headerEnd {
			alignWrapperIfSame(&reps, sapLines, localLines, si.headerStart, li.headerStart, "CLASS_IMPL", si.name)
		}
		alignWrapperIfSame(&reps, sapLines, localLines, si.endLine, li.endLine, "ENDCLASS", si.name)
		if len(si.methods) == 0 && len(li.methods) == 0 {
			if sb, lb := sapLines[si.headerEnd+1:si.endLine], localLines[li.headerEnd+1:li.endLine]; allBlankLines(sb) && allBlankLines(lb) && !slices.Equal(sb, lb) {
				reps = append(reps, lineReplacement{si.headerEnd + 1, si.endLine, slices.Clone(lb)})
			}
		} else if si.canReorder && li.canReorder && len(si.methods) > 0 && len(li.methods) > 0 {
			adjImpl, adjMethods := alignMethodWrappersAndCommentGaps(si, li)
			if assembled := assembleImplementationBodyWithGaps(&adjImpl, adjMethods, li.spacing, li.gapBlanks); !slices.Equal(sapLines[si.headerEnd+1:si.endLine], assembled) {
				reps = append(reps, lineReplacement{si.headerEnd + 1, si.endLine, assembled})
			}
		}
	}
	return applyLineReplacements(sapLines, reps)
}
func AlignClassSourceForCompare(sapSource, localSource string) string {
	if sapSource == localSource {
		return sapSource
	}
	sapLines, localLines := normalizeLines(sapSource), normalizeLines(localSource)
	if len(sapLines) > 0 {
		localExact := map[string]struct{}{}
		for _, l := range localLines {
			if trimTrailingWS(l) != l {
				localExact[l] = struct{}{}
			}
		}
		for i, inT := 0, lineTemplateTextFlags(sapLines); i < len(sapLines); i++ {
			if !inT[i] && !inSet(localExact, sapLines[i]) {
				sapLines[i] = trimTrailingWS(sapLines[i])
			}
		}
	}
	sapLines = alignClassStructuresForCompare(stripSynthesizedEmptySections(sapLines, localLines), localLines)
	if sf, se := trimBlankBounds(sapLines); sf < se {
		if lf, le := trimBlankBounds(localLines); lf < le && (!slices.Equal(sapLines[:sf], localLines[:lf]) || !slices.Equal(sapLines[se:], localLines[le:])) {
			sapLines = slices.Concat(localLines[:lf], sapLines[sf:se], localLines[le:])
		}
	}
	if len(sapLines) == len(localLines) && len(sapLines) > 0 {
		sapInT, localInT := lineTemplateTextFlags(sapLines), lineTemplateTextFlags(localLines)
		for i := range sapLines {
			if !sapInT[i] && !localInT[i] && sapLines[i] != localLines[i] && trimTrailingWS(sapLines[i]) == trimTrailingWS(localLines[i]) {
				sapLines[i] = localLines[i]
			}
		}
	}
	return cond(len(sapLines) == 0, "", strings.Join(sapLines, "\n")+cond(strings.HasSuffix(sapSource, "\n"), "\n", ""))
}
func ClassReadbackEquivalent(className string, expected, actual []string) bool {
	targetName := strings.ToUpper(strings.TrimSpace(className))
	if targetName == "" {
		return false
	}
	expLines, actLines := slices.Clone(expected), stripSynthesizedEmptySections(slices.Clone(actual), expected)
	expDefs, expImpls := parseClassStructures(expLines)
	actDefs, actImpls := parseClassStructures(actLines)
	if expDefs[targetName] == nil || len(expDefs) != len(actDefs) || len(expImpls) != len(actImpls) {
		return false
	}
	for name := range expDefs {
		if actDefs[name] == nil {
			return false
		}
	}
	anyReordered := false
	for i, ei := range expImpls {
		ai := actImpls[i]
		if ei.name != ai.name {
			return false
		}
		if !sameMethodOrder(ei.methods, ai.methods) {
			if anyReordered = true; !ei.canReorder || !ai.canReorder || len(ei.methods) != len(ai.methods) {
				return false
			}
		}
	}
	if !anyReordered {
		return slices.Equal(readbackCanonicalTokens(expLines), readbackCanonicalTokens(actLines))
	}
	return sameClassImplementations(expLines, actLines, expImpls, actImpls, nil, nil, func(ls []string, _ map[int]bool) []canonicalToken { return readbackCanonicalTokens(ls) }, true)
}
