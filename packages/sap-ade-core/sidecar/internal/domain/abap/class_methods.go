package abap

import (
	"cmp"
	"errors"
	"reflect"
	"regexp"
	"slices"
	"strings"
)

type (
	ClassPartEntry     struct{ Property, Suffix string }
	OutsideEntry       struct{ Line, MethodName string }
	ParsedClassMethods struct {
		Methods     map[string][]string
		MethodOrder []string
		Outside     []OutsideEntry
	}
	ClassSnapshot struct {
		Main  []string            `json:"main"`
		Parts map[string][]string `json:"parts"`
	}
	ClassBlockChange      struct{ Before, After []string }
	ClassMainBlockChanges struct {
		Sections     map[string]ClassBlockChange
		SectionOrder []string
		Methods      map[string]ClassBlockChange
		MethodOrder  []string
	}
	parsedClassMainLayout struct {
		className                   string
		preamble, midGap, postamble []string
		sections                    map[string][]string
		implStart, implEnd          int
	}
)

var (
	PartNames         = []ClassPartEntry{{"localsDef", "locals_def"}, {"localsImp", "locals_imp"}, {"macros", "macros"}, {"testClasses", "testclasses"}}
	ClassParts        = map[string]string{"localsDef": "locals_def", "localsImp": "locals_imp", "macros": "macros", "testClasses": "testclasses"}
	methodHeaderRe    = regexp.MustCompile(`(?i)^METHOD\s+(` + MethodIdentifier + `)\s*\.$`)
	endMethodRe       = regexp.MustCompile(`(?i)^ENDMETHOD\s*\.$`)
	inlineMethodRe    = regexp.MustCompile(`(?i)(?:^|\.\s*)\b(?:METHOD|ENDMETHOD)\b`)
	wrapperClassDefRe = regexp.MustCompile(`(?i)^CLASS\s+(\S+)\s+DEFINITION\b`)
	classDefSkipRe    = regexp.MustCompile(`(?i)^CLASS\s+\S+\s+DEFINITION\s+(?:DEFERRED|LOCAL\s+FRIENDS)\b`)
	abapLiteralRe     = regexp.MustCompile(`'(?:[^']|'')*'|` + "`(?:[^`]|``)*`")
	leadingIndentRe   = regexp.MustCompile(`^[ \t]*`)
)

func Equal(a, b any) bool { return reflect.DeepEqual(a, b) }
func LineArray(value []string) bool {
	return value != nil && !slices.ContainsFunc(value, func(l string) bool { return strings.ContainsAny(l, "\r\n\x00") })
}
func nonBlankLinesOnly(lines []string) []string {
	return slices.DeleteFunc(slices.Clone(lines), isBlank)
}
func SourceText(lines []string) string {
	return cond(len(lines) == 0, "", strings.Join(lines, "\n")+"\n")
}
func codeLine(line string) string {
	if strings.HasPrefix(line, "*") {
		return ""
	}
	before, _, _ := strings.Cut(abapLiteralRe.ReplaceAllString(line, "_"), `"`)
	return strings.TrimSpace(before)
}
func canonicalOutsideEntries(source []string, spans []rawMethodSpan) []OutsideEntry {
	if len(spans) == 0 {
		out := make([]OutsideEntry, len(source))
		for i, line := range source {
			out[i] = OutsideEntry{Line: line}
		}
		return out
	}
	type shellItem struct {
		name, header, footer string
		leading, trailing    []string
	}
	items := make([]shellItem, len(spans))
	for i, s := range spans {
		items[i] = shellItem{name: s.name, header: source[s.start], footer: source[s.end]}
	}
	prefixEnd := spans[0].start
	for prefixEnd > 0 && isCommentLine(source[prefixEnd-1]) {
		prefixEnd--
	}
	items[0].leading = source[prefixEnd:spans[0].start]
	prefix := source[:prefixEnd]
	if _, implEnd := trimBlankBounds(prefix); implEnd > 0 {
		if m := wrapperClassImplRe.FindStringSubmatch(strings.TrimSpace(prefix[implEnd-1])); m != nil {
			normImpl := "CLASS " + strings.ToUpper(m[1]) + " IMPLEMENTATION."
			if _, defEnd := trimBlankBounds(prefix[:implEnd-1]); defEnd > 0 && wrapperEndClassRe.MatchString(strings.TrimSpace(prefix[defEnd-1])) {
				prefix = append(slices.Clone(prefix[:defEnd-1]), "ENDCLASS.", "", normImpl)
			} else {
				prefix = append(slices.Clone(prefix[:implEnd-1]), normImpl)
			}
		}
	}
	for i := 1; i < len(spans); i++ {
		gap := source[spans[i-1].end+1 : spans[i].start]
		if slices.ContainsFunc(gap, func(l string) bool { return !isBlank(l) && !isCommentLine(l) }) {
			return nil
		}
		items[i-1].trailing, items[i].leading, _ = splitCommentGap(gap)
	}
	suffixStart := spans[len(spans)-1].end + 1
	trailEnd := suffixStart
	for trailEnd < len(source) && isCommentLine(source[trailEnd]) {
		trailEnd++
	}
	if trailEnd > suffixStart {
		items[len(items)-1].trailing, suffixStart = source[suffixStart:trailEnd], trailEnd
	}
	suffix := source[suffixStart:]
	if idx, _ := trimBlankBounds(suffix); idx == len(suffix)-1 && wrapperEndClassRe.MatchString(strings.TrimSpace(suffix[idx])) {
		suffix = []string{"ENDCLASS."}
	}
	slices.SortFunc(items, func(a, b shellItem) int { return cmp.Compare(a.name, b.name) })
	out := make([]OutsideEntry, 0, len(prefix)+len(suffix)+len(items)*3+1)
	addLines := func(ls []string, tag string) {
		for _, l := range ls {
			out = append(out, OutsideEntry{l, tag})
		}
	}
	addLines(prefix, "")
	out = append(out, OutsideEntry{Line: "__METHODS__"})
	for _, item := range items {
		out = append(out, OutsideEntry{"__METHOD__", item.name})
		addLines(item.leading, "L")
		out = append(out, OutsideEntry{item.header, "H"}, OutsideEntry{item.footer, "F"})
		addLines(item.trailing, "T")
	}
	addLines(suffix, "")
	return out
}
func ClassMethods(source []string) (*ParsedClassMethods, error) {
	methods, posOutside := map[string][]string{}, make([]OutsideEntry, 0, len(source))
	var methodOrder []string
	var spans []rawMethodSpan
	openName, openStart := "", -1
	for i, line := range source {
		code := codeLine(line)
		switch {
		case methodHeaderRe.MatchString(code):
			name := strings.ToUpper(methodHeaderRe.FindStringSubmatch(code)[1])
			if _, dup := methods[name]; openStart >= 0 || dup || len(name) > 61 {
				return nil, errors.New("Границы методов в исходнике неоднозначны.")
			}
			openName, openStart, posOutside = name, i, append(posOutside, OutsideEntry{line, name})
		case endMethodRe.MatchString(code):
			if openStart < 0 {
				return nil, errors.New("В исходнике найден ENDMETHOD без METHOD.")
			}
			methods[openName], methodOrder, spans = slices.Clone(source[openStart:i+1]), append(methodOrder, openName), append(spans, rawMethodSpan{openName, openStart, i})
			posOutside, openName, openStart = append(posOutside, OutsideEntry{Line: line}), "", -1
		case inlineMethodRe.MatchString(code):
			return nil, errors.New("Для загрузки отдельного метода его METHOD и ENDMETHOD должны быть на отдельных строках.")
		case openStart < 0:
			posOutside = append(posOutside, OutsideEntry{Line: line})
		}
	}
	if openStart >= 0 {
		return nil, errors.New("В исходнике отсутствует закрывающий ENDMETHOD.")
	}
	outside := canonicalOutsideEntries(source, spans)
	if outside == nil {
		outside = posOutside
	}
	return &ParsedClassMethods{methods, methodOrder, outside}, nil
}
func BuildClassSnapshot(files map[string]string, prefix string) ClassSnapshot {
	parts := make(map[string][]string, len(PartNames))
	for _, entry := range PartNames {
		parts[entry.Suffix] = normalizeLines(files[prefix+"."+entry.Suffix+".abap"])
	}
	return ClassSnapshot{normalizeLines(files[prefix+".abap"]), parts}
}
func IsClassMainSource(source []string) bool {
	return slices.ContainsFunc(source, func(line string) bool {
		c := codeLine(line)
		return wrapperClassDefRe.MatchString(c) || wrapperClassImplRe.MatchString(c)
	})
}
func DetectChangedClassMethods(before, after []string) ([]string, bool) {
	base, err1 := ClassMethods(before)
	local, err2 := ClassMethods(after)
	if err1 != nil || err2 != nil || !slices.Equal(base.Outside, local.Outside) || len(base.MethodOrder) != len(local.MethodOrder) {
		return nil, false
	}
	var changed []string
	for _, m := range base.MethodOrder {
		if lb, ok := local.Methods[m]; !ok {
			return nil, false
		} else if !slices.Equal(base.Methods[m], lb) {
			changed = append(changed, m)
		}
	}
	if len(changed) == 0 {
		return nil, false
	}
	slices.Sort(changed)
	return changed, true
}
func MethodPayload(remoteLines, fullBlock, localBlock []string, method string) ([]string, error) {
	if len(fullBlock) < 2 || len(localBlock) < 2 || len(remoteLines) < 2 || !endMethodRe.MatchString(codeLine(remoteLines[len(remoteLines)-1])) {
		return nil, errors.New("Узкое чтение SAP не совпадает с блоком активного класса.")
	}
	remoteMethod, shortMethod := "", method
	if m := methodHeaderRe.FindStringSubmatch(codeLine(remoteLines[0])); m != nil {
		remoteMethod = strings.ToUpper(m[1])
	}
	if idx := strings.LastIndexByte(method, '~'); idx >= 0 {
		shortMethod = method[idx+1:]
	}
	if remoteMethod != method && remoteMethod != shortMethod {
		return nil, errors.New("Узкое чтение SAP вернуло другую обёртку метода.")
	}
	fullIndent, methodIndent := leadingIndentRe.FindString(fullBlock[0]), leadingIndentRe.FindString(remoteLines[0])
	convertLines := func(lines []string) ([]string, error) {
		out := make([]string, 0, len(lines))
		for _, line := range lines {
			if fullIndent == methodIndent || line == "" || strings.HasPrefix(line, "*") {
				out = append(out, line)
			} else if !strings.HasPrefix(line, fullIndent) {
				return nil, errors.New("Формат узкого метода отличается от исходника класса.")
			} else {
				out = append(out, methodIndent+line[len(fullIndent):])
			}
		}
		return out, nil
	}
	convertedFull, err := convertLines(fullBlock[1 : len(fullBlock)-1])
	if err != nil {
		return nil, err
	}
	if !slices.Equal(convertedFull, remoteLines[1:len(remoteLines)-1]) {
		return nil, errors.New("Узкое чтение SAP не совпадает с телом метода в активном классе.")
	}
	body, err := convertLines(localBlock[1 : len(localBlock)-1])
	if err != nil {
		return nil, err
	}
	return append(append([]string{remoteLines[0]}, body...), remoteLines[len(remoteLines)-1]), nil
}
func parseClassMainLayout(source []string) (*parsedClassMainLayout, bool) {
	defStart, defEnd, implStart, implEnd, defName, implName := -1, -1, -1, -1, "", ""
	for i, line := range source {
		code := codeLine(line)
		if code == "" {
			continue
		}
		isDef, isImpl, isEnd := wrapperClassDefRe.FindStringSubmatch(code), wrapperClassImplRe.FindStringSubmatch(code), wrapperEndClassRe.MatchString(code)
		switch {
		case defStart < 0:
			if classDefSkipRe.MatchString(code) {
				return nil, false
			}
			if isDef != nil {
				defStart, defName = i, strings.ToUpper(isDef[1])
			}
		case defEnd < 0 && isEnd:
			defEnd = i
		case defEnd >= 0 && implStart < 0 && isImpl != nil:
			implStart, implName = i, strings.ToUpper(isImpl[1])
		case implStart >= 0 && implEnd < 0 && isEnd:
			implEnd = i
		case isDef != nil || (isImpl != nil && (defEnd < 0 || implStart >= 0)):
			return nil, false
		}
	}
	if defStart < 0 || defEnd <= defStart || implStart <= defEnd || implEnd <= implStart || defName == "" || defName != implName {
		return nil, false
	}
	sections, curSec, seen := map[string][]string{"public": nil, "protected": nil, "private": nil}, "public", [3]bool{}
	secIdx := map[sectionKind]int{sectionPublic: 0, sectionProtected: 1, sectionPrivate: 2}
	for i := defStart; i < defEnd; i++ {
		if kind, ok := parseSectionHeaderLine(source[i]); ok {
			if idx := secIdx[kind]; slices.Contains(seen[idx:], true) {
				return nil, false
			}
			seen[secIdx[kind]], curSec = true, strings.ToLower(string(kind))
		}
		sections[curSec] = append(sections[curSec], source[i])
	}
	return &parsedClassMainLayout{defName, source[:defStart], source[defEnd+1 : implStart], source[implEnd+1:], sections, implStart, implEnd}, true
}
func isBoilerplateEmptySection(lines []string) bool {
	started := false
	for _, line := range lines {
		if isBlank(line) {
			continue
		}
		if !started {
			if _, ok := parseSectionHeaderLine(line); !ok {
				return false
			}
			started = true
		} else if !strings.HasPrefix(strings.TrimSpace(line), `*"*`) {
			return false
		}
	}
	return true
}
func normalizeOutsideForBlockCompare(entries []OutsideEntry) []OutsideEntry {
	out := slices.Clone(entries)
	for i, e := range out {
		if e.Line != "__METHOD__" && (e.MethodName == "H" || e.MethodName == "F") {
			code := strings.ToUpper(strings.Join(strings.Fields(codeLine(e.Line)), " "))
			if _, comment := splitInlineComment(e.Line); comment != "" {
				code += " " + comment
			}
			out[i] = OutsideEntry{code, e.MethodName}
		}
	}
	return out
}
func DecomposeClassMainChanges(before, after []string) (*ClassMainBlockChanges, string, bool) {
	bLayout, ok1 := parseClassMainLayout(before)
	aLayout, ok2 := parseClassMainLayout(after)
	if !ok1 || !ok2 {
		return nil, "parse_failed", false
	}
	if bLayout.className != aLayout.className || !slices.Equal(nonBlankLinesOnly(bLayout.preamble), nonBlankLinesOnly(aLayout.preamble)) || !slices.Equal(nonBlankLinesOnly(bLayout.midGap), nonBlankLinesOnly(aLayout.midGap)) || !slices.Equal(nonBlankLinesOnly(bLayout.postamble), nonBlankLinesOnly(aLayout.postamble)) {
		return nil, "outside_changed", false
	}
	bImpl, err1 := ClassMethods(before[bLayout.implStart : bLayout.implEnd+1])
	aImpl, err2 := ClassMethods(after[aLayout.implStart : aLayout.implEnd+1])
	if err1 != nil || err2 != nil {
		return nil, "parse_failed", false
	}
	if len(bImpl.MethodOrder) != len(aImpl.MethodOrder) || slices.ContainsFunc(bImpl.MethodOrder, func(m string) bool { _, ok := aImpl.Methods[m]; return !ok }) {
		return nil, "method_set_changed", false
	}
	if !slices.Equal(normalizeOutsideForBlockCompare(bImpl.Outside), normalizeOutsideForBlockCompare(aImpl.Outside)) {
		return nil, "outside_changed", false
	}
	out := &ClassMainBlockChanges{Sections: map[string]ClassBlockChange{}, Methods: map[string]ClassBlockChange{}}
	for _, sec := range [3]string{"public", "protected", "private"} {
		bSec, aSec := bLayout.sections[sec], aLayout.sections[sec]
		if slices.Equal(bSec, aSec) {
			continue
		}
		if len(aSec) == 0 {
			if sec != "public" && isBoilerplateEmptySection(bSec) {
				continue
			}
			return nil, "section_removed", false
		}
		out.Sections[sec], out.SectionOrder = ClassBlockChange{slices.Clone(bSec), slices.Clone(aSec)}, append(out.SectionOrder, sec)
	}
	for _, m := range bImpl.MethodOrder {
		if bBlk, aBlk := bImpl.Methods[m], aImpl.Methods[m]; !slices.Equal(bBlk, aBlk) {
			out.Methods[m], out.MethodOrder = ClassBlockChange{slices.Clone(bBlk), slices.Clone(aBlk)}, append(out.MethodOrder, m)
		}
	}
	slices.Sort(out.MethodOrder)
	if len(out.SectionOrder) == 0 && len(out.MethodOrder) == 0 {
		return nil, "no_block_changes", false
	}
	return out, "", true
}
func SectionPayload(remoteLines, fullBefore, fullAfter []string) ([]string, error) {
	if len(fullAfter) == 0 {
		return nil, errors.New("Секция класса не может быть пустой.")
	}
	if len(fullBefore) == 0 {
		if !isBoilerplateEmptySection(remoteLines) {
			return nil, errors.New("Узкое чтение секции SAP содержит объявления, отсутствующие в базовом исходнике класса.")
		}
		return slices.Clone(fullAfter), nil
	}
	if !slices.Equal(trimTrailingBlanks(remoteLines), trimTrailingBlanks(fullBefore)) {
		return nil, errors.New("Узкое чтение секции SAP не совпадает с определением активного класса.")
	}
	return slices.Clone(fullAfter), nil
}
