package publishorder

import (
	"cmp"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

const (
	MaxSteps               = 100
	DeleteTier             = 9
	NewTransportTargetName = "$NEW_TRANSPORT"
)

type (
	BatchError struct{ Code, Target, Message string }
	TierInfo   struct {
		Tier      int    `json:"tier"`
		SubTier   string `json:"subTier"`
		TierLabel string `json:"tierLabel"`
	}
	Target struct {
		Type string `json:"type"`
		Name string `json:"name"`
	}
	StepSummary struct {
		Target       *Target `json:"target,omitempty"`
		PackageName  string  `json:"packageName,omitempty"`
		SuperPackage string  `json:"superPackage,omitempty"`
	}
	Step struct {
		Name       string              `json:"name,omitempty"`
		Tool       string              `json:"tool,omitempty"`
		Summary    *StepSummary        `json:"summary,omitempty"`
		Args       map[string]any      `json:"args,omitempty"`
		ClassParts map[string][]string `json:"classParts,omitempty"`
		DependsOn  []string            `json:"dependsOn,omitempty"`
	}
	StepTier struct {
		Tier        int    `json:"tier"`
		SubTier     string `json:"subTier"`
		TierLabel   string `json:"tierLabel"`
		TierRank    int    `json:"tierRank"`
		SubTierRank int    `json:"subTierRank"`
		Type        string `json:"type"`
		WireType    string `json:"wireType"`
		Activate    bool   `json:"activate"`
	}
	OrderedEntry struct {
		Step   Step
		Index  int
		Target Target
		Tier   StepTier
	}
	OrderResult struct {
		Steps         []Step
		CycleWarnings [][]string
		Entries       []OrderedEntry
	}
)

func (e *BatchError) Error() string { return e.Message }

func wordSet(s string) map[string]struct{} {
	f := strings.Fields(s)
	m := make(map[string]struct{}, len(f))
	for _, w := range f {
		m[w] = struct{}{}
	}
	return m
}
func parseTierTable(spec string) map[string]TierInfo {
	m := map[string]TierInfo{}
	for _, row := range strings.Split(strings.TrimSpace(spec), ";") {
		p := strings.SplitN(strings.TrimSpace(row), "|", 4)
		tier, _ := strconv.Atoi(p[1])
		m[p[0]] = TierInfo{tier, p[2], p[3]}
	}
	return m
}

var (
	aliases      = map[string]string{"STRU": "STRUCTURE", "PROG": "REPORT", "INCL": "INCLUDE", "INTF": "INTERFACE", "CLAS": "CLASS", "FUNC": "FUNCTION", "FM": "FUNCTION", "FUNCTION_GROUP": "FUGR", "TABLE_TYPE": "TTYP", "TABLE": "TABL", "DATA_ELEMENT": "DTEL", "DOMAIN": "DOMA", "MESSAGE_CLASS": "MSAG", "PACKAGE": "DEVC"}
	subTierRanks = func() map[string]int {
		m := map[string]int{}
		for i, k := range strings.Fields(`0a 0 1 2 3a 3b 3c 3d 4 5 5b 6 6b 6c 6d 7 7a 7b 7c 7d 7e 8 9a 9b 9c 9d 9e 9f 9g 9h 9i 9j`) {
			m[k] = i - 1
		}
		return m
	}()
	deleteTiers      = parseTierTable("ENHO|9|9a|Удаление реализации BAdI (ENHO);SRVD|9|9a|Удаление определения сервиса (SRVD);BDEF|9|9a|Удаление определения поведения (BDEF);CDS|9|9a|Удаление CDS-ракурса;FUNCTION|9|9a|Удаление функционального модуля;REPORT|9|9a|Удаление программы;INCLUDE|9|9a|Удаление инклюда;CLASS|9|9b|Удаление класса;INTERFACE|9|9c|Удаление интерфейса;FUGR|9|9c|Удаление группы функций;ENQU|9|9d|Удаление DDIC Блокировки;SHLP|9|9d|Удаление DDIC Средства поиска;TTYP|9|9d|Удаление DDIC Табличного типа;VIEW|9|9d|Удаление DDIC Ракурса;TABL|9|9e|Удаление DDIC Таблицы;STRUCTURE|9|9f|Удаление DDIC Структуры;DTEL|9|9g|Удаление DDIC Элемента данных;DOMA|9|9h|Удаление DDIC Домена;MSAG|9|9i|Удаление класса сообщений;TOBJ|9|9i|Удаление объекта ведения (TOBJ);DEVC|9|9j|Удаление пакета")
	tiers            = parseTierTable("TRKORR|0|0a|Транспортный запрос;DEVC|0|0|Пакет;DOMA|1|1|DDIC Домен;DTEL|2|2|DDIC Элемент данных;STRUCTURE|3|3a|DDIC Структура;TABL|3|3b|DDIC Таблица;VIEW|3|3c|DDIC Ракурс;TTYP|3|3c|DDIC Табличный тип;ENQU|3|3d|DDIC Блокировка;SHLP|3|3d|DDIC Средство поиска;FUGR|4|4|Группа функций;MSAG|4|4|Класс сообщений;INTERFACE|5|5|Интерфейс;CLASS|6|6|Класс;ENHO|7|7|Реализация BAdI (ENHO);INCLUDE|7|7a|Инклюд;REPORT|7|7b|Программа;FUNCTION|7|7c|Функциональный модуль;MOVE_PACKAGE|7|7d|Перенос в пакет;RECORD|7|7e|Запись в запрос;ACTIVATE|8|8|Активация")
	opTierMap        = parseTierTable("sap_create_interface_component|5|5b|Компонент интерфейса;sap_create_class_component|6|6b|Компонент класса;sap_move_method_visibility|6|6b|Видимость метода;sap_write_class_part|6|6c|Часть пула класса;sap_write_class_texts|6|6d|Тексты класса")
	opTypeOverrides  = map[string]string{"sap_activate": "ACTIVATE", "sap_record_object": "RECORD", "sap_move_object_package": "MOVE_PACKAGE"}
	secondaryStepOps = wordSet(`sap_write_class_part sap_write_class_texts sap_create_class_component sap_create_interface_component sap_move_method_visibility`)
	deleteStepOps    = wordSet(`sap_delete_object sap_delete_ddic sap_delete_class_component`)
	classPartOrder   = map[string]int{"macros": 0, "locals_def": 1, "locals_imp": 2, "testclasses": 3}
	opTargetArgMap   = map[string][2]string{"sap_create_function_group": {"FUGR", "functionGroup"}, "sap_create_function_module": {"FUNCTION", "functionName"}, "sap_patch_structure": {"STRUCTURE", "name"}, "sap_write_class_blocks": {"CLASS", "name"}, "sap_write_class_part": {"CLASS", "name"}, "sap_write_class_texts": {"CLASS", "name"}, "sap_create_class_component": {"CLASS", "name"}, "sap_delete_class_component": {"CLASS", "name"}, "sap_move_method_visibility": {"CLASS", "name"}, "sap_create_interface_component": {"INTERFACE", "name"}}
	ddicRefFields    = wordSet(`entitytab domname shlpname rollname precfield checktable rowtype tabname selmtab type includename componenttype impl_class badi_name spot_name`)
	tokenPattern     = regexp.MustCompile(`(?i)(?:/[A-Z0-9_]+/)?[A-Z0-9_]+`)
	validTokenRe     = regexp.MustCompile(`^(?:/[A-Z0-9_]+/)?[A-Z0-9_]+$`)
	abapDeclRe       = regexp.MustCompile(`(?im)^\s*(?:(?:CLASS-)?METHODS|(?:CLASS-)?EVENTS|TYPES)\s+(?::\s*)?(?:BEGIN\s+OF\s+)?([A-Z0-9_/~]+)`)
	abapChainStartRe = regexp.MustCompile(`(?i)^\s*(?:(?:CLASS-)?METHODS|(?:CLASS-)?EVENTS|TYPES)\s*:`)
	abapBeginOfRe    = regexp.MustCompile(`(?i)\bBEGIN\s+OF\s+([A-Z0-9_/]+)`)
	abapEndOfRe      = regexp.MustCompile(`(?i)\bEND\s+OF\b`)
	abapSymbolIgnore = wordSet(`TYPE TABLE BEGIN END VALUE DEFAULT IMPORTING EXPORTING CHANGING RETURNING RAISING EXCEPTIONS OPTIONAL REF STANDARD SORTED HASHED WITH KEY LIKE LINE DATA CONSTANTS METHODS TYPES EVENTS PUBLIC PROTECTED PRIVATE SECTION CLASS INTERFACE ENDCLASS ENDINTERFACE METHOD ENDMETHOD FINAL ABSTRACT REDEFINITION FOR TESTING READ-ONLY MANDT CLIENT STRING INT4 CHAR FLAG ABAP_TRUE ABAP_FALSE ABAP_BOOL CONSTRUCTOR CLASS_CONSTRUCTOR INCLUDE APPEND RUN GET SET LOAD SAVE INIT FREE CLEAR CHECK READ WRITE OPEN CLOSE CALL EXEC EXECUTE MAIN TEST START STOP PARSE BUILD FILL MAP COPY CLONE RESET VALID VALIDATE PROCESS HANDLE CREATE UPDATE DELETE INSERT SELECT FETCH FIND LIST COUNT EXIST EXISTS FORMAT CONVERT STATUS RESULT ERROR ERRORS MESSAGE MESSAGES ITEM ITEMS LINES KEYS NAME NAMES CODE TEXT TEXTS VALUES INDEX HEADER BODY ENTRY ENTRIES FIELD FIELDS OBJECT OBJECTS ORDER ORDERS DOCUMENT DOCUMENTS PARAM PARAMS CONFIG OPTION OPTIONS STATE LEVEL RANGE TABLES TARGET SOURCE INPUT OUTPUT REQUEST RESPONSE CONTEXT SESSION USER DATE TIME NUMBER AMOUNT TOTAL LENGTH OFFSET LIMIT`)
)

func CanonicalType(typ string) string {
	v := strings.ToUpper(strings.TrimSpace(typ))
	return cmp.Or(aliases[v], v)
}
func TierFor(typ string) (TierInfo, bool)             { info, ok := tiers[CanonicalType(typ)]; return info, ok }
func IsDeleteOp(opName string) bool                   { _, ok := deleteStepOps[strings.TrimSpace(opName)]; return ok }
func hasKey[K comparable, V any](m map[K]V, k K) bool { _, ok := m[k]; return ok }
func stepOpName(step Step) string                     { return cmp.Or(step.Name, step.Tool) }
func isSecondaryStep(name string) bool                { return hasKey(secondaryStepOps, name) }
func targetKey(t Target) string {
	return CanonicalType(t.Type) + ":" + strings.ToUpper(strings.TrimSpace(t.Name))
}
func SubTierRank(subTier string) int {
	if rank, ok := subTierRanks[subTier]; ok {
		return rank
	}
	return 999
}
func stepArgString(step Step, key string) string {
	s, _ := step.Args[key].(string)
	return strings.TrimSpace(s)
}
func DeleteTierFor(opName, typ string) (TierInfo, bool) {
	op := strings.TrimSpace(opName)
	if !IsDeleteOp(op) {
		return TierInfo{}, false
	}
	if op == "sap_delete_class_component" {
		return TierInfo{DeleteTier, "9b", "Удаление компонента класса"}, true
	}
	if c := CanonicalType(typ); hasKey(deleteTiers, c) {
		return deleteTiers[c], true
	} else if op == "sap_delete_ddic" && c != "" {
		return TierInfo{DeleteTier, "9i", "Удаление DDIC"}, true
	}
	return TierInfo{}, false
}
func StepTarget(step Step) *Target {
	name := stepOpName(step)
	switch name {
	case "sap_create_transport":
		return &Target{"TRKORR", NewTransportTargetName}
	case "sap_create_transport_task":
		return &Target{"TRKORR", strings.ToUpper(cmp.Or(stepArgString(step, "transport"), "$TRANSPORT_TASK"))}
	case "sap_update_transport_description":
		return &Target{"TRKORR", strings.ToUpper(cmp.Or(stepArgString(step, "transport"), "$TRANSPORT_DESCRIPTION"))}
	}
	if step.Summary != nil && step.Summary.Target != nil && step.Summary.Target.Type != "" && step.Summary.Target.Name != "" {
		return &Target{strings.ToUpper(step.Summary.Target.Type), strings.ToUpper(step.Summary.Target.Name)}
	}
	switch {
	case name == "sap_create_package":
		pkg := stepArgString(step, "packageName")
		if step.Summary != nil && step.Summary.PackageName != "" {
			pkg = step.Summary.PackageName
		}
		if pkg != "" {
			return &Target{"DEVC", strings.ToUpper(pkg)}
		}
	case hasKey(opTargetArgMap, name):
		if spec := opTargetArgMap[name]; stepArgString(step, spec[1]) != "" {
			return &Target{spec[0], strings.ToUpper(stepArgString(step, spec[1]))}
		}
	case name == "sap_delete_object" || name == "sap_delete_ddic":
		if typ, n := stepArgString(step, "type"), stepArgString(step, "name"); typ != "" && n != "" {
			return &Target{strings.ToUpper(typ), strings.ToUpper(n)}
		}
	}
	return nil
}
func ClassifyStep(step Step) (StepTier, error) {
	name, target := stepOpName(step), StepTarget(step)
	if target == nil {
		return StepTier{}, &BatchError{Code: "UNSUPPORTED_BATCH_STEP", Message: "The batch step does not identify an SAP object."}
	}
	typ, tier, ok := CanonicalType(target.Type), TierInfo{}, false
	switch {
	case hasKey(opTypeOverrides, name):
		typ, tier, ok = opTypeOverrides[name], tiers[opTypeOverrides[name]], true
	case hasKey(opTierMap, name):
		tier, ok = opTierMap[name], true
	case IsDeleteOp(name):
		tier, ok = DeleteTierFor(name, typ)
	default:
		tier, ok = tiers[typ]
	}
	if !ok {
		return StepTier{}, &BatchError{Code: "UNSUPPORTED_BATCH_STEP", Message: fmt.Sprintf("The %s object type has no dependency tier.", target.Type)}
	}
	return StepTier{tier.Tier, tier.SubTier, tier.TierLabel, tier.Tier, subTierRanks[tier.SubTier], typ, target.Type, name == "sap_activate"}, nil
}
func StripAbapCommentsAndLiterals(text string) string {
	var out strings.Builder
	out.Grow(len(text))
	var quote byte
	lineStart := true
	for i := 0; i < len(text); i++ {
		ch := text[i]
		switch {
		case quote != 0 && ch == '\n':
			quote, lineStart = 0, true
			out.WriteByte(ch)
		case quote != 0 && ch == quote:
			if i+1 < len(text) && text[i+1] == quote {
				i++
			} else {
				quote = 0
			}
		case quote == '|' && ch == '\\' && i+1 < len(text) && text[i+1] == '|':
			i++
		case quote != 0:
		case ch == '\n':
			lineStart = true
			out.WriteByte(ch)
		case (lineStart && ch == '*') || ch == '"':
			if nl := strings.IndexByte(text[i:], '\n'); nl >= 0 {
				i, lineStart = i+nl, true
				out.WriteByte('\n')
			} else {
				i = len(text)
			}
		case ch == '\'' || ch == '`' || ch == '|':
			quote, lineStart = ch, false
		default:
			lineStart = false
			out.WriteByte(ch)
		}
	}
	return out.String()
}
func iterMapSlice(v any, fn func(map[string]any)) {
	switch list := v.(type) {
	case []any:
		for _, raw := range list {
			if m, ok := raw.(map[string]any); ok {
				fn(m)
			}
		}
	case []map[string]any:
		for _, m := range list {
			fn(m)
		}
	}
}
func abapTexts(args map[string]any) []string {
	var texts []string
	var add func(any)
	add = func(v any) {
		switch t := v.(type) {
		case string:
			texts = append(texts, t)
		case []string:
			texts = append(texts, strings.Join(t, "\n"))
		case []any:
			ls := make([]string, 0, len(t))
			for _, e := range t {
				if s, ok := e.(string); !ok {
					return
				} else {
					ls = append(ls, s)
				}
			}
			texts = append(texts, strings.Join(ls, "\n"))
		case map[string]any:
			for _, x := range t {
				add(x)
			}
		case map[string][]string:
			for _, x := range t {
				add(x)
			}
		}
	}
	add(args["source"])
	add(args["lines"])
	add(args["classParts"])
	for _, key := range [3]string{"parts", "methods", "sections"} {
		iterMapSlice(args[key], func(m map[string]any) { add(m["lines"]) })
	}
	return texts
}
func ExtractReferences(step Step) map[string]struct{} {
	names := map[string]struct{}{}
	add := func(v any) {
		if s, ok := v.(string); ok {
			if tok := strings.ToUpper(strings.TrimSpace(s)); tok != "" && validTokenRe.MatchString(tok) {
				names[tok] = struct{}{}
			}
		}
	}
	var visit func(any, int)
	visit = func(v any, depth int) {
		if depth > 6 || v == nil {
			return
		}
		switch t := v.(type) {
		case []any:
			for _, x := range t {
				visit(x, depth+1)
			}
		case []map[string]any:
			for _, x := range t {
				visit(x, depth+1)
			}
		case map[string]any:
			for k, x := range t {
				if hasKey(ddicRefFields, strings.ToLower(k)) {
					add(x)
				} else {
					visit(x, depth+1)
				}
			}
		}
	}
	for _, k := range [3]string{"tables", "components", "operations"} {
		visit(step.Args[k], 0)
	}
	for _, f := range [5]string{"superPackage", "parentPackage", "parent", "packageName", "functionGroup"} {
		add(step.Args[f])
	}
	if step.Summary != nil {
		add(step.Summary.SuperPackage)
		add(step.Summary.PackageName)
	}
	for _, text := range abapTexts(step.Args) {
		for _, tok := range tokenPattern.FindAllString(StripAbapCommentsAndLiterals(text), -1) {
			add(tok)
		}
	}
	for _, lines := range step.ClassParts {
		for _, tok := range tokenPattern.FindAllString(StripAbapCommentsAndLiterals(strings.Join(lines, "\n")), -1) {
			add(tok)
		}
	}
	if target := StepTarget(step); target != nil {
		delete(names, target.Name)
	}
	return names
}
func addIntroducedSymbol(out map[string]struct{}, raw string) {
	tok := strings.TrimRight(strings.ToUpper(strings.TrimSpace(raw)), ".,")
	if tok == "" || strings.HasPrefix(tok, ".") {
		return
	}
	if idx := strings.LastIndex(tok, "~"); idx >= 0 && idx+1 < len(tok) {
		addIntroducedSymbol(out, tok[idx+1:])
	}
	if len(tok) >= 3 && validTokenRe.MatchString(tok) && !hasKey(abapSymbolIgnore, tok) {
		out[tok] = struct{}{}
	}
}
func ExtractIntroducedSymbols(step Step) map[string]struct{} {
	out := map[string]struct{}{}
	if step.Args == nil {
		return out
	}
	addStr := func(m map[string]any, keys ...string) {
		for _, k := range keys {
			if s, ok := m[k].(string); ok {
				addIntroducedSymbol(out, s)
			}
		}
	}
	switch stepOpName(step) {
	case "sap_patch_structure":
		iterMapSlice(step.Args["operations"], func(m map[string]any) {
			addStr(m, "name", "include")
			if comp, ok := m["component"].(map[string]any); ok {
				addStr(comp, "name")
				if kind, _ := comp["kind"].(string); strings.EqualFold(strings.TrimSpace(kind), "include") {
					addStr(comp, "type")
				}
			}
		})
	case "sap_write_ddic":
		iterMapSlice(step.Args["components"], func(m map[string]any) { addStr(m, "name") })
		switch tables := step.Args["tables"].(type) {
		case map[string]any:
			for k, v := range tables {
				if strings.EqualFold(k, "DD03P") {
					iterMapSlice(v, func(rm map[string]any) { addStr(rm, "FIELDNAME") })
				}
			}
		case map[string][]map[string]string:
			for k, rows := range tables {
				if strings.EqualFold(k, "DD03P") {
					for _, rm := range rows {
						addIntroducedSymbol(out, rm["FIELDNAME"])
					}
				}
			}
		}
	case "sap_create_class_component", "sap_create_interface_component":
		addIntroducedSymbol(out, stepArgString(step, "component"))
	case "sap_move_method_visibility":
		addIntroducedSymbol(out, stepArgString(step, "method"))
	case "sap_write_source", "sap_write_class_blocks":
		for _, text := range abapTexts(step.Args) {
			stripped := StripAbapCommentsAndLiterals(text)
			for _, m := range abapDeclRe.FindAllStringSubmatch(stripped, -1) {
				addIntroducedSymbol(out, m[1])
			}
			structDepth, inChain, expectIdent := 0, false, false
			for _, rawLine := range strings.Split(stripped, "\n") {
				line := strings.TrimSpace(rawLine)
				if line == "" {
					continue
				}
				if abapChainStartRe.MatchString(line) {
					_, after, _ := strings.Cut(line, ":")
					inChain, expectIdent, line = true, true, strings.TrimSpace(after)
				}
				if m := abapBeginOfRe.FindStringSubmatch(line); m != nil {
					if structDepth == 0 {
						addIntroducedSymbol(out, m[1])
					}
					structDepth++
				}
				isEndOf := abapEndOfRe.MatchString(line)
				if structDepth > 0 && isEndOf {
					structDepth--
				}
				if inChain {
					if expectIdent && line != "" && structDepth == 0 && !isEndOf {
						addIntroducedSymbol(out, strings.Fields(line)[0])
						expectIdent = false
					}
					expectIdent = expectIdent || strings.HasSuffix(line, ",")
					if strings.HasSuffix(line, ".") {
						inChain, expectIdent = false, false
					}
				}
			}
		}
	}
	if target := StepTarget(step); target != nil {
		delete(out, target.Name)
	}
	return out
}
func ExplicitDependsOnMatches(dep string, target Target) bool {
	norm, targetName := strings.ToUpper(strings.TrimSpace(dep)), strings.ToUpper(strings.TrimSpace(target.Name))
	if norm == "" || targetName == "" {
		return false
	}
	if typ, name, hasColon := strings.Cut(norm, ":"); hasColon {
		return CanonicalType(typ) == CanonicalType(target.Type) && strings.TrimSpace(name) == targetName
	}
	return norm == targetName
}
func compareEntries(left, right *OrderedEntry) int {
	if c := cmp.Or(cmp.Compare(left.Tier.TierRank, right.Tier.TierRank), cmp.Compare(left.Tier.SubTierRank, right.Tier.SubTierRank), cmp.Compare(left.Tier.Type, right.Tier.Type), cmp.Compare(left.Target.Name, right.Target.Name)); c != 0 {
		return c
	}
	if stepOpName(left.Step) == "sap_write_class_part" && stepOpName(right.Step) == "sap_write_class_part" {
		lp, rp := strings.ToLower(stepArgString(left.Step, "part")), strings.ToLower(stepArgString(right.Step, "part"))
		if lo, lok := classPartOrder[lp]; lok && hasKey(classPartOrder, rp) && lo != classPartOrder[rp] {
			return cmp.Compare(lo, classPartOrder[rp])
		}
		if lp != rp {
			return cmp.Compare(lp, rp)
		}
	}
	return cmp.Compare(left.Index, right.Index)
}
func cyclicComponents(remaining map[*OrderedEntry]struct{}, outgoing map[*OrderedEntry]map[*OrderedEntry]struct{}) [][]*OrderedEntry {
	nextIndex, index, low, onStack := 0, map[*OrderedEntry]int{}, map[*OrderedEntry]int{}, map[*OrderedEntry]struct{}{}
	var stack []*OrderedEntry
	var components [][]*OrderedEntry
	var connect func(*OrderedEntry)
	connect = func(node *OrderedEntry) {
		index[node], low[node], nextIndex = nextIndex, nextIndex, nextIndex+1
		stack, onStack[node] = append(stack, node), struct{}{}
		neighbors := slices.DeleteFunc(slices.Collect(maps.Keys(outgoing[node])), func(d *OrderedEntry) bool { return !hasKey(remaining, d) })
		slices.SortFunc(neighbors, compareEntries)
		for _, d := range neighbors {
			if _, visited := index[d]; !visited {
				connect(d)
				low[node] = min(low[node], low[d])
			} else if hasKey(onStack, d) {
				low[node] = min(low[node], index[d])
			}
		}
		if low[node] == index[node] {
			var comp []*OrderedEntry
			for {
				m := stack[len(stack)-1]
				stack = stack[:len(stack)-1]
				delete(onStack, m)
				comp = append(comp, m)
				if m == node {
					break
				}
			}
			if len(comp) > 1 {
				slices.SortFunc(comp, compareEntries)
				components = append(components, comp)
			}
		}
	}
	nodes := slices.Collect(maps.Keys(remaining))
	slices.SortFunc(nodes, compareEntries)
	for _, n := range nodes {
		if _, visited := index[n]; !visited {
			connect(n)
		}
	}
	slices.SortFunc(components, func(a, b []*OrderedEntry) int { return compareEntries(a[0], b[0]) })
	return components
}
func stepSuperPackage(step Step) string {
	if step.Summary != nil && strings.TrimSpace(step.Summary.SuperPackage) != "" {
		return strings.ToUpper(strings.TrimSpace(step.Summary.SuperPackage))
	}
	return strings.ToUpper(cmp.Or(stepArgString(step, "superPackage"), stepArgString(step, "parentPackage"), stepArgString(step, "parent")))
}
func topoSortGroup(group []*OrderedEntry, incoming, outgoing map[*OrderedEntry]map[*OrderedEntry]struct{}, warn func([]string), preferSourceSCC bool) []*OrderedEntry {
	remaining, sorted := make(map[*OrderedEntry]struct{}, len(group)), make([]*OrderedEntry, 0, len(group))
	for _, e := range group {
		remaining[e] = struct{}{}
	}
	isSourceSCC := func(c []*OrderedEntry) bool {
		for _, e := range c {
			for u := range incoming[e] {
				if hasKey(remaining, u) && !slices.Contains(c, u) {
					return false
				}
			}
		}
		return true
	}
	for len(remaining) > 0 {
		remList := slices.Collect(maps.Keys(remaining))
		slices.SortFunc(remList, compareEntries)
		var chosen *OrderedEntry
		for _, entry := range remList {
			if !slices.ContainsFunc(slices.Collect(maps.Keys(incoming[entry])), func(u *OrderedEntry) bool { return hasKey(remaining, u) }) {
				chosen = entry
				break
			}
		}
		if chosen == nil {
			if components := cyclicComponents(remaining, outgoing); len(components) > 0 {
				comp := components[0]
				if preferSourceSCC {
					if idx := slices.IndexFunc(components, isSourceSCC); idx >= 0 {
						comp = components[idx]
					}
				}
				chosen = comp[0]
				warnKeys := make([]string, len(comp))
				for i, e := range comp {
					warnKeys[i] = targetKey(e.Target)
				}
				slices.Sort(warnKeys)
				warn(warnKeys)
			} else {
				chosen = remList[0]
			}
		}
		delete(remaining, chosen)
		sorted = append(sorted, chosen)
		for d := range outgoing[chosen] {
			delete(incoming[d], chosen)
		}
	}
	return sorted
}
func buildAndSortSubgroup(group []*OrderedEntry, warn func([]string), isDelete bool) []*OrderedEntry {
	incoming, outgoing, devcByName := make(map[*OrderedEntry]map[*OrderedEntry]struct{}, len(group)), make(map[*OrderedEntry]map[*OrderedEntry]struct{}, len(group)), map[string]*OrderedEntry{}
	byName, primaryByTarget := map[string][]*OrderedEntry{}, map[string]*OrderedEntry{}
	var transportEntry *OrderedEntry
	var transportTaskEntries []*OrderedEntry
	for _, entry := range group {
		incoming[entry], outgoing[entry] = map[*OrderedEntry]struct{}{}, map[*OrderedEntry]struct{}{}
		if entry.Tier.Type == "DEVC" && entry.Target.Name != "" {
			devcByName[entry.Target.Name] = entry
		}
		if !isDelete {
			switch opName := stepOpName(entry.Step); opName {
			case "sap_create_transport":
				transportEntry = entry
			case "sap_create_transport_task":
				transportTaskEntries = append(transportTaskEntries, entry)
			}
			if !isSecondaryStep(stepOpName(entry.Step)) {
				byName[entry.Target.Name], primaryByTarget[targetKey(entry.Target)] = append(byName[entry.Target.Name], entry), entry
			}
		}
	}
	addEdge := func(u, v *OrderedEntry) { incoming[v][u], outgoing[u][v] = struct{}{}, struct{}{} }
	for _, entry := range group {
		if entry.Tier.Type == "DEVC" {
			if superPkg := stepSuperPackage(entry.Step); superPkg == entry.Target.Name {
				warn([]string{targetKey(entry.Target)})
			} else if parent := devcByName[superPkg]; superPkg != "" && parent != nil && parent != entry {
				if isDelete {
					addEdge(entry, parent)
				} else {
					addEdge(parent, entry)
				}
			}
		}
		opName := stepOpName(entry.Step)
		for _, dep := range entry.Step.DependsOn {
			if ExplicitDependsOnMatches(dep, entry.Target) {
				if isDelete || !isSecondaryStep(opName) {
					warn([]string{targetKey(entry.Target)})
				}
				continue
			}
			for _, cand := range group {
				if cand != entry && ExplicitDependsOnMatches(dep, cand.Target) {
					addEdge(cand, entry)
				}
			}
		}
		if isDelete {
			continue
		}
		if transportEntry != nil && entry != transportEntry {
			addEdge(transportEntry, entry)
		}
		if opName != "sap_create_transport" && opName != "sap_create_transport_task" && opName != "sap_update_transport_description" {
			for _, te := range transportTaskEntries {
				addEdge(te, entry)
			}
		}
		if isSecondaryStep(opName) {
			if primary := primaryByTarget[targetKey(entry.Target)]; primary != nil && primary != entry {
				addEdge(primary, entry)
			}
		}
		for ref := range ExtractReferences(entry.Step) {
			if cands := byName[ref]; len(cands) == 1 && cands[0] != entry {
				addEdge(cands[0], entry)
			}
		}
	}
	return topoSortGroup(group, incoming, outgoing, warn, !isDelete)
}
func stepDedupKey(entry *OrderedEntry) string {
	base, arg := targetKey(entry.Target), func(k string) string { return strings.ToUpper(stepArgString(entry.Step, k)) }
	switch stepOpName(entry.Step) {
	case "sap_create_transport":
		return "TRKORR:" + NewTransportTargetName
	case "sap_create_transport_task":
		return "TRKORR_TASK:" + arg("transport")
	case "sap_update_transport_description":
		return "TRKORR_DESC:" + arg("transport")
	case "sap_write_class_part":
		return base + ":PART:" + arg("part")
	case "sap_create_class_component", "sap_create_interface_component":
		return base + ":COMP:" + arg("component")
	case "sap_delete_class_component":
		return base + ":DEL_COMP:" + cmp.Or(arg("component"), arg("method"))
	case "sap_move_method_visibility":
		return base + ":VIS:" + arg("method")
	case "sap_write_class_texts":
		return base + ":TEXTS"
	case "sap_record_object":
		return "RECORD:" + base
	case "sap_move_object_package":
		return "MOVE:" + base
	}
	return base
}
func OrderBatch(steps []Step) (*OrderResult, error) {
	if len(steps) == 0 {
		return nil, &BatchError{Code: "EMPTY_BATCH", Message: "A batch requires at least one SAP object."}
	}
	if len(steps) > MaxSteps {
		return nil, &BatchError{Code: "BATCH_TOO_LARGE", Message: fmt.Sprintf("A batch may contain at most %d SAP objects.", MaxSteps)}
	}
	entries, duplicates, dupKeyOrder := make([]*OrderedEntry, 0, len(steps)), map[string][]*OrderedEntry{}, []string(nil)
	for i, step := range steps {
		target := StepTarget(step)
		if target == nil {
			return nil, &BatchError{Code: "UNSUPPORTED_BATCH_STEP", Message: "The batch step does not identify an SAP object."}
		}
		tier, err := ClassifyStep(step)
		if err != nil {
			return nil, err
		}
		entry := &OrderedEntry{step, i, *target, tier}
		entries = append(entries, entry)
		key := stepDedupKey(entry)
		if !hasKey(duplicates, key) {
			dupKeyOrder = append(dupKeyOrder, key)
		}
		duplicates[key] = append(duplicates[key], entry)
	}
	for _, key := range dupKeyOrder {
		if group := duplicates[key]; len(group) > 1 {
			activates := 0
			for _, e := range group {
				if e.Tier.Activate {
					activates++
				}
			}
			if activates > 0 && len(group) > activates {
				return nil, &BatchError{"FUNCTION_ACTIVATION_PAIR", key, fmt.Sprintf("Activate %s in a separate operation after its verified draft.", key)}
			}
			return nil, &BatchError{"DUPLICATE_BATCH_TARGET", key, fmt.Sprintf("The batch contains the same SAP object more than once: %s.", key)}
		}
	}
	groups, cycleWarnings, seenWarn := map[int][]*OrderedEntry{}, [][]string{}, map[string]struct{}{}
	for _, e := range entries {
		groups[e.Tier.Tier] = append(groups[e.Tier.Tier], e)
	}
	warn := func(keys []string) {
		if k := strings.Join(keys, "|"); len(keys) > 0 && !hasKey(seenWarn, k) {
			seenWarn[k], cycleWarnings = struct{}{}, append(cycleWarnings, keys)
		}
	}
	orderedPtrs := make([]*OrderedEntry, 0, len(entries))
	for _, t := range slices.Sorted(maps.Keys(groups)) {
		if t == DeleteTier {
			subGroups := map[int][]*OrderedEntry{}
			for _, e := range groups[t] {
				subGroups[e.Tier.SubTierRank] = append(subGroups[e.Tier.SubTierRank], e)
			}
			for _, sk := range slices.Sorted(maps.Keys(subGroups)) {
				if sg := subGroups[sk]; len(sg) <= 1 {
					orderedPtrs = append(orderedPtrs, sg...)
				} else {
					orderedPtrs = append(orderedPtrs, buildAndSortSubgroup(sg, warn, true)...)
				}
			}
		} else {
			orderedPtrs = append(orderedPtrs, buildAndSortSubgroup(groups[t], warn, false)...)
		}
	}
	outSteps, outEntries := make([]Step, len(orderedPtrs)), make([]OrderedEntry, len(orderedPtrs))
	for i, e := range orderedPtrs {
		outSteps[i], outEntries[i] = e.Step, *e
	}
	return &OrderResult{outSteps, cycleWarnings, outEntries}, nil
}
