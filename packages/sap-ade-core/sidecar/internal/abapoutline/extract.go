package abapoutline

import (
	"bytes"
	"cmp"
	"crypto/sha256"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/odvcencio/gotreesitter"
)

const maxCacheEntries, maxCacheSourceSize, maxSignatureLen = 64, 4 * 1024 * 1024, 240

type specDeclConfig struct{ specType, nameField, kind, kwUpper string }
type blockDeclConfig struct {
	keyword, classKind, topKind string
	allowEnum, skipInMethod     bool
}
type cacheKey struct {
	hash                             [sha256.Size]byte
	objectType, objectName, filename string
}
type openDeclState struct {
	owner, vis, kind, name string
	line, openIdx, depth   int
	dst                    *[]Node
}
type classEntry struct {
	idx                                    int
	node                                   Node
	methodByKey                            map[string]int
	intfVis                                map[string]string
	openDecls                              map[string]*openDeclState
	hasPublic, hasTesting, hasDef, hasImpl bool
}
type errScanState struct {
	baseCE, curCE                *classEntry
	baseVis, curVis, curMode     string
	openMethodIdx, openMethodSec int
}
type extractor struct {
	src                                          []byte
	lang                                         *gotreesitter.Language
	objType, objName, inferredType, inferredName string
	totalLines                                   int
	nodes                                        []Node
	sections                                     []Section
	classByKey                                   map[string]*classEntry
	intfByKey                                    map[string]int
	openDecls                                    map[string]*openDeclState
}

var (
	parserPool        sync.Pool
	outlineCacheMu    sync.Mutex
	outlineCacheItems = make(map[cacheKey]Result, maxCacheEntries)
	reTopLevelEvent   = regexp.MustCompile(`(?i)^(END-OF-SELECTION|TOP-OF-PAGE|END-OF-PAGE)$`)
	reWhitespace      = regexp.MustCompile(`\s+`)

	sectionMetaByNodeType = map[string][2]string{"public_section": {VisibilityPublic, SectionPublic}, "protected_section": {VisibilityProtected, SectionProtected}, "private_section": {VisibilityPrivate, SectionPrivate}}
	specDeclConfigs       = map[string]specDeclConfig{"interfaces_declaration": {"interfaces_spec", "name", KindInterface, "INTERFACES"}, "aliases_declaration": {"alias_spec", "alias", KindAlias, "ALIASES"}, "events_declaration": {"event_spec", "name", KindEvent, "EVENTS"}, "class_events_declaration": {"event_spec", "name", KindEvent, "CLASS-EVENTS"}}
	blockDeclConfigs      = map[string]blockDeclConfig{"types_declaration": {"types", KindType, KindType, true, false}, "constants_declaration": {"constants", KindConstant, KindConstant, false, false}, "data_declaration": {"data", KindAttribute, KindVariable, false, true}, "class_data_declaration": {"class-data", KindAttribute, "", false, true}, "statics_declaration": {"statics", "", KindVariable, false, false}}
	topSimpleConfigs      = map[string][2]string{"report_statement": {KindProgram, "PROG"}, "program_statement": {KindProgram, "PROG"}, "function_pool_statement": {KindProgram, "FUGR"}, "include_statement": {KindInclude, ""}}
	eventBlockNames       = map[string]string{"load_of_program_event": "LOAD-OF-PROGRAM", "initialization_event": "INITIALIZATION", "start_of_selection_event": "START-OF-SELECTION"}
	errEventHeads         = " LOAD-OF-PROGRAM INITIALIZATION START-OF-SELECTION END-OF-SELECTION TOP-OF-PAGE END-OF-PAGE "
	topLevelErrTypes      = " class_declaration class_implementation interface_declaration report_statement program_statement function_pool_statement function_definition form_definition include_statement load_of_program_event initialization_event start_of_selection_event at_selscreen_statement "
	errorRecoverableTypes = topLevelErrTypes + "public_section protected_section private_section class_body method_implementation methods_declaration class_methods_declaration interfaces_declaration aliases_declaration events_declaration class_events_declaration types_declaration constants_declaration data_declaration class_data_declaration ERROR "
)

func hasWord(set, w string) bool { return w != "" && strings.Contains(set, " "+w+" ") }
func Parse(source string, opts Options) Result {
	start := time.Now()
	fnType, fnName := inferFromFilename(opts.Filename)
	objType, objName := cmp.Or(NormalizeObjectType(opts.ObjectType), fnType), cmp.Or(strings.ToUpper(strings.TrimSpace(opts.ObjectName)), fnName)
	res := Result{Engine: EngineName, ObjectType: objType, ObjectName: objName, Nodes: []Node{}}
	if lang, err := LoadLanguage(); strings.TrimSpace(source) != "" && err == nil {
		parser, _ := parserPool.Get().(*gotreesitter.Parser)
		if parser == nil {
			parser = gotreesitter.NewParser(lang)
		}
		defer parserPool.Put(parser)
		srcBytes := []byte(source)
		if tree, err := parser.Parse(srcBytes); err == nil && tree != nil {
			defer tree.Release()
			ex := &extractor{src: srcBytes, lang: lang, objType: objType, objName: objName, totalLines: bytes.Count(srcBytes, []byte{'\n'}) + 1, nodes: []Node{}, classByKey: map[string]*classEntry{}, intfByKey: map[string]int{}, openDecls: map[string]*openDeclState{}}
			for i, root := 0, tree.RootNode(); root != nil && i < root.ChildCount(); i++ {
				ex.visit(root.Child(i), nil, "", nil)
			}
			res = ex.finalize()
		}
	}
	res.ParseMs = float64(time.Since(start).Microseconds()) / 1000.0
	return res
}
func ParseCached(source string, opts Options) Result {
	start := time.Now()
	if len(source) > maxCacheSourceSize {
		return Parse(source, opts)
	}
	key := cacheKey{sha256.Sum256([]byte(source)), NormalizeObjectType(opts.ObjectType), strings.ToUpper(strings.TrimSpace(opts.ObjectName)), strings.ToLower(strings.TrimSpace(opts.Filename))}
	outlineCacheMu.Lock()
	cached, ok := outlineCacheItems[key]
	outlineCacheMu.Unlock()
	if ok {
		res := cloneResult(cached)
		res.ParseMs = float64(time.Since(start).Microseconds()) / 1000.0
		return res
	}
	res := Parse(source, opts)
	outlineCacheMu.Lock()
	if len(outlineCacheItems) >= maxCacheEntries {
		clear(outlineCacheItems)
	}
	outlineCacheItems[key] = cloneResult(res)
	outlineCacheMu.Unlock()
	return res
}
func newNode(name, kind, vis string, l, c, el int, sig string, isDef bool) Node {
	n := Node{Name: name, Kind: kind, Visibility: vis, Line: l, Col: c, EndLine: el, Signature: sig, Children: []Node{}}
	if isDef {
		n.DefinitionLine, n.DefinitionEndLine = l, el
	}
	return n
}
func (e *extractor) typ(n *gotreesitter.Node) string {
	if n == nil {
		return ""
	}
	return n.Type(e.lang)
}
func (e *extractor) text(n *gotreesitter.Node) string {
	if n != nil && n.StartByte() < uint32(len(e.src)) && n.EndByte() <= uint32(len(e.src)) && n.StartByte() <= n.EndByte() {
		return string(e.src[n.StartByte():n.EndByte()])
	}
	return ""
}
func (e *extractor) span(n *gotreesitter.Node) (int, int, int) {
	if n == nil {
		return 1, 1, 1
	}
	sp, ep := n.StartPoint(), n.EndPoint()
	return int(sp.Row) + 1, int(sp.Column) + 1, max(int(ep.Row)+1, int(sp.Row)+1)
}
func (e *extractor) fieldUpper(n *gotreesitter.Node, f string) string {
	if n == nil {
		return ""
	}
	return strings.ToUpper(strings.TrimSpace(e.text(n.ChildByFieldName(f, e.lang))))
}
func (e *extractor) addEvent(name, sig string, l, c, el int) {
	e.nodes, e.sections = append(e.nodes, newNode(name, KindEvent, "", l, c, el, sig, false)), append(e.sections, Section{ID: "event:" + name + ":" + strconv.Itoa(l), Kind: SectionEvent, Name: name, Line: l, EndLine: el})
}
func (e *extractor) addDeclSec(owner, vis, kind, name string, l, el int) {
	id := "decl:" + kind + ":" + name
	if owner != "" {
		id = "decl:" + owner + "." + name
	}
	e.sections = append(e.sections, Section{id, SectionDeclaration, name, owner, vis, l, el, false})
}
func (e *extractor) syncClass(ce *classEntry) {
	if ce != nil && ce.idx >= 0 && ce.idx < len(e.nodes) {
		e.nodes[ce.idx] = ce.node
	}
}
func (e *extractor) applyClassSpan(name, sig string, l, c, el int, isDef, isPub, isTest, addSec bool) *classEntry {
	key := strings.ToUpper(strings.TrimSpace(name))
	ce, ok := e.classByKey[key]
	if !ok {
		ce = &classEntry{idx: len(e.nodes), node: newNode(key, KindClass, "", l, c, el, "", false), methodByKey: map[string]int{}, intfVis: map[string]string{}, openDecls: map[string]*openDeclState{}}
		e.nodes, e.classByKey[key] = append(e.nodes, ce.node), ce
	}
	ce.node.EndLine = max(ce.node.EndLine, el)
	if isDef {
		ce.hasDef, ce.node.DefinitionLine, ce.node.DefinitionEndLine, ce.node.Line, ce.node.Col = true, l, max(ce.node.DefinitionEndLine, el), l, c
		ce.hasPublic, ce.hasTesting, ce.node.Signature = ce.hasPublic || isPub, ce.hasTesting || isTest, cmp.Or(ce.node.Signature, sig)
		if ce.hasPublic && e.inferredType == "" {
			e.inferredType, e.inferredName = "CLAS", key
		}
		if addSec {
			e.sections = append(e.sections, Section{ID: "class:" + key + ":def", Kind: SectionClassDefinition, Name: key, Owner: key, Line: l, EndLine: el})
		}
	} else {
		ce.hasImpl, ce.node.ImplementationLine, ce.node.ImplementationEndLine = true, l, max(ce.node.ImplementationEndLine, el)
		if !ce.hasDef {
			ce.node.Line, ce.node.Col, ce.node.Signature = l, c, cmp.Or(ce.node.Signature, "CLASS "+key+" IMPLEMENTATION")
		}
		if addSec {
			e.sections = append(e.sections, Section{ID: "class:" + key + ":impl", Kind: SectionClassImplementation, Name: key, Owner: key, Line: l, EndLine: el})
		}
	}
	e.syncClass(ce)
	return ce
}
func (e *extractor) visit(n *gotreesitter.Node, ce *classEntry, vis string, st *errScanState) {
	typ := e.typ(n)
	if typ == "" {
		return
	}
	if typ == "ERROR" {
		e.handleError(n, ce, vis, st)
		return
	}
	if ce != nil && !hasWord(topLevelErrTypes, typ) {
		switch {
		case typ == "class_body":
			for i := range n.ChildCount() {
				e.visit(n.Child(i), ce, vis, st)
			}
		case sectionMetaByNodeType[typ][0] != "":
			meta := sectionMetaByNodeType[typ]
			if st != nil {
				st.curVis = meta[0]
			}
			sl, _, se := e.span(n)
			e.sections = append(e.sections, Section{"class:" + ce.node.Name + ":" + meta[0], meta[1], meta[0] + " SECTION", ce.node.Name, meta[0], sl, se, false})
			for i := range n.ChildCount() {
				e.visit(n.Child(i), ce, meta[0], st)
			}
			if st == nil {
				e.flushOpen(ce.openDecls, "")
			}
		case typ == "method_implementation":
			if mn := e.fieldUpper(n, "name"); mn != "" {
				l, c, el := e.span(n)
				e.recordMethodImpl(ce, mn, l, c, el, false)
			}
		case specDeclConfigs[typ].specType != "":
			cfg := specDeclConfigs[typ]
			for i := range n.ChildCount() {
				if sp := n.Child(i); e.typ(sp) == cfg.specType {
					if name := e.fieldUpper(sp, cfg.nameField); name != "" {
						l, c, el := e.span(sp)
						if typ == "interfaces_declaration" && ce.intfVis != nil {
							ce.intfVis[name] = vis
						}
						ce.node.Children = append(ce.node.Children, newNode(name, cfg.kind, vis, l, c, el, compactSig(cfg.kwUpper+" "+trimPunct(e.text(sp))), true))
						e.addDeclSec(ce.node.Name, vis, cfg.kind, name, l, el)
					}
				}
			}
		case blockDeclConfigs[typ].classKind != "":
			if cfg := blockDeclConfigs[typ]; !cfg.skipInMethod || st == nil || st.curMode != "method_impl" {
				e.extractBlockDecl(n, cfg.keyword, cfg.classKind, ce.node.Name, vis, &ce.node.Children, ce.openDecls, cfg.allowEnum)
			}
		case typ == "methods_declaration" || typ == "class_methods_declaration":
			kw := map[string]string{"methods_declaration": "METHODS", "class_methods_declaration": "CLASS-METHODS"}[typ]
			for i := range n.ChildCount() {
				sp, styp := n.Child(i), e.typ(n.Child(i))
				name := map[string]string{"constructor_spec": "CONSTRUCTOR", "class_constructor_spec": "CLASS_CONSTRUCTOR"}[styp]
				if styp == "method_spec" {
					name = e.fieldUpper(sp, "name")
				}
				if name == "" {
					continue
				}
				l, c, el, sig := 0, 0, 0, compactSig(kw+" "+trimPunct(e.text(sp)))
				l, c, el = e.span(sp)
				if idx, ok := ce.methodByKey[name]; ok {
					m := &ce.node.Children[idx]
					m.DefinitionLine, m.DefinitionEndLine, m.Signature, m.Visibility = l, el, sig, cmp.Or(m.Visibility, vis)
				} else {
					ce.methodByKey[name], ce.node.Children = len(ce.node.Children), append(ce.node.Children, newNode(name, KindMethod, vis, l, c, el, sig, true))
				}
				e.sections = append(e.sections, Section{"method:" + ce.node.Name + "." + name + ":def", SectionMethodDefinition, name, ce.node.Name, vis, l, el, false})
			}
		}
		e.syncClass(ce)
		return
	}
	switch {
	case topSimpleConfigs[typ][0] != "":
		if cfg, name := topSimpleConfigs[typ], e.fieldUpper(n, "name"); name != "" {
			if cfg[1] != "" && e.inferredType == "" {
				e.inferredType, e.inferredName = cfg[1], name
			}
			l, c, el := e.span(n)
			e.nodes = append(e.nodes, newNode(name, cfg[0], "", l, c, el, compactSig(e.text(n)), false))
		}
	case blockDeclConfigs[typ].topKind != "":
		if cfg := blockDeclConfigs[typ]; !cfg.skipInMethod || st == nil || st.curMode == "" {
			e.extractBlockDecl(n, cfg.keyword, cfg.topKind, "", "", &e.nodes, e.openDecls, cfg.allowEnum)
		}
	case eventBlockNames[typ] != "":
		l, c, el := e.span(n)
		e.addEvent(eventBlockNames[typ], eventBlockNames[typ], l, c, el)
	case typ == "class_declaration" || typ == "class_implementation":
		if name := e.fieldUpper(n, "name"); name != "" {
			l, c, el := e.span(n)
			isDef, pub, tst, body := typ == "class_declaration", false, false, (*gotreesitter.Node)(nil)
			for i := range n.ChildCount() {
				if ch, ct := n.Child(i), e.typ(n.Child(i)); ct == "class_options" {
					for j := range ch.ChildCount() {
						ot := e.typ(ch.Child(j))
						pub, tst = pub || ot == "public", tst || ot == "for_testing"
					}
				} else if ct == "class_body" {
					body = ch
				}
			}
			cls := e.applyClassSpan(name, compactSig(e.headerBeforeBody(n, body)), l, c, el, isDef, pub, tst, true)
			if isDef {
				e.visit(body, cls, "", nil)
			} else {
				for i := range n.ChildCount() {
					if ct := e.typ(n.Child(i)); ct == "method_implementation" || ct == "ERROR" {
						e.visit(n.Child(i), cls, "", nil)
					}
				}
			}
		}
	case typ == "interface_declaration":
		if name := e.fieldUpper(n, "name"); name != "" {
			l, c, el, body := 0, 0, 0, (*gotreesitter.Node)(nil)
			l, c, el = e.span(n)
			for i := range n.ChildCount() {
				if ct := e.typ(n.Child(i)); ct == "public" && e.inferredType == "" {
					e.inferredType, e.inferredName = "INTF", name
				} else if ct == "interface_body" {
					body = n.Child(i)
				}
			}
			dummy := &classEntry{idx: -1, node: newNode(name, KindInterface, "", l, c, el, compactSig(e.headerBeforeBody(n, body)), true), methodByKey: map[string]int{}, intfVis: map[string]string{}, openDecls: map[string]*openDeclState{}}
			e.sections = append(e.sections, Section{ID: "interface:" + name + ":def", Kind: SectionInterfaceDefinition, Name: name, Owner: name, Line: l, EndLine: el})
			for i := 0; body != nil && i < body.ChildCount(); i++ {
				e.visit(body.Child(i), dummy, VisibilityPublic, nil)
			}
			e.flushOpen(dummy.openDecls, "")
			e.intfByKey[name], e.nodes = len(e.nodes), append(e.nodes, dummy.node)
		}
	case typ == "function_definition" || typ == "form_definition":
		if name := e.fieldUpper(n, "name"); name != "" {
			l, c, el := e.span(n)
			body, kind, secKind, pref := n.ChildByFieldName("body", e.lang), KindForm, SectionForm, "form:"
			if typ == "function_definition" {
				kind, secKind, pref, body = KindFunction, SectionFunction, "function:", nil
				if e.inferredType == "" {
					e.inferredType, e.inferredName = "FUNC", name
				}
				for i := range n.ChildCount() {
					if e.typ(n.Child(i)) == "function_body" {
						body = n.Child(i)
					}
				}
			}
			e.nodes, e.sections = append(e.nodes, newNode(name, kind, "", l, c, el, compactSig(e.headerBeforeBody(n, body)), false)), append(e.sections, Section{ID: pref + name, Kind: secKind, Name: name, Line: l, EndLine: el})
		}
	case typ == "at_selscreen_statement":
		l, c, el := e.span(n)
		sig := firstStmtLine(e.text(n))
		e.addEvent(cmp.Or(strings.ToUpper(strings.TrimSuffix(sig, ".")), "AT SELECTION-SCREEN"), compactSig(sig), l, c, el)
	case typ == "component_selection":
		if raw := trimPunct(e.text(n)); reTopLevelEvent.MatchString(raw) {
			name := strings.ToUpper(raw)
			if l, c, el := e.span(n); !slices.ContainsFunc(e.nodes, func(nd Node) bool { return nd.Kind == KindEvent && nd.Name == name && nd.Line == l }) {
				e.addEvent(name, name, l, c, el)
			}
		}
	case typ == "source":
		for i := range n.ChildCount() {
			e.visit(n.Child(i), nil, "", nil)
		}
	}
}
func (e *extractor) recordMethodImpl(ce *classEntry, name string, l, c, el int, skipIfImpl bool) (idx, secIdx int) {
	vis := ""
	if intfName, _, ok := strings.Cut(name, "~"); ok {
		vis = ce.intfVis[intfName]
	}
	if existing, ok := ce.methodByKey[name]; ok {
		m := &ce.node.Children[existing]
		if skipIfImpl && m.ImplementationLine != 0 {
			return -1, -1
		}
		m.ImplementationLine, m.ImplementationEndLine, m.Line, m.Col, m.EndLine, m.Visibility, m.Signature = l, el, l, c, el, cmp.Or(m.Visibility, vis), cmp.Or(m.Signature, "METHOD "+name)
		vis, idx = m.Visibility, existing
	} else {
		idx, ce.methodByKey[name] = len(ce.node.Children), len(ce.node.Children)
		m := newNode(name, KindMethod, vis, l, c, el, "METHOD "+name, false)
		m.ImplementationLine, m.ImplementationEndLine = l, el
		ce.node.Children = append(ce.node.Children, m)
	}
	e.sections = append(e.sections, Section{"method:" + ce.node.Name + "." + name + ":impl", SectionMethodImpl, name, ce.node.Name, vis, l, el, false})
	return idx, len(e.sections) - 1
}
func (e *extractor) extractBlockDecl(n *gotreesitter.Node, keyword, kind, owner, vis string, dst *[]Node, openDecls map[string]*openDeclState, allowEnum bool) {
	kwUpper, st := strings.ToUpper(keyword), openDecls[keyword]
	if st != nil && st.dst != dst {
		e.flushOpen(openDecls, keyword)
		st = nil
	}
	add := func(ch *gotreesitter.Node, name string) (int, int, int) {
		l, c, el := e.span(ch)
		*dst = append(*dst, newNode(name, kind, vis, l, c, el, compactSig(kwUpper+" "+trimPunct(e.text(ch))), true))
		return len(*dst) - 1, l, el
	}
	for i := range n.ChildCount() {
		ch, typ := n.Child(i), e.typ(n.Child(i))
		switch {
		case typ == "begin_of_struct_spec" || (allowEnum && typ == "begin_of_enum_spec"):
			if st != nil {
				st.depth++
			} else if name := e.fieldUpper(ch, "name"); name != "" {
				idx, l, _ := add(ch, name)
				st = &openDeclState{owner, vis, kind, name, l, idx, 1, dst}
				openDecls[keyword] = st
			}
		case st != nil && (typ == "end_of_struct_spec" || (allowEnum && typ == "end_of_enum_spec")):
			if st.depth--; st.depth == 0 {
				if _, _, el := e.span(ch); st.openIdx >= 0 && st.openIdx < len(*st.dst) {
					(*st.dst)[st.openIdx].EndLine, (*st.dst)[st.openIdx].DefinitionEndLine = el, el
					e.addDeclSec(st.owner, st.vis, st.kind, st.name, st.line, el)
				}
				delete(openDecls, keyword)
				st = nil
			}
		case st == nil && strings.HasSuffix(typ, "_spec"):
			if name := e.fieldUpper(ch, "name"); name != "" {
				_, l, el := add(ch, name)
				e.addDeclSec(owner, vis, kind, name, l, el)
			}
		}
	}
}
func (e *extractor) flushOpen(openDecls map[string]*openDeclState, onlyKey string) {
	for kw, st := range openDecls {
		if onlyKey == "" || kw == onlyKey {
			if st != nil && st.dst != nil && st.openIdx >= 0 && st.openIdx < len(*st.dst) {
				nd := &(*st.dst)[st.openIdx]
				e.addDeclSec(st.owner, st.vis, st.kind, nd.Name, nd.Line, nd.EndLine)
			}
			delete(openDecls, kw)
		}
	}
}
func (e *extractor) handleError(n *gotreesitter.Node, ce *classEntry, vis string, st *errScanState) {
	owns := st == nil
	if owns {
		st = &errScanState{baseCE: ce, baseVis: vis, curCE: ce, curVis: vis, openMethodIdx: -1, openMethodSec: -1}
		if ce != nil && ce.hasDef {
			st.curMode = "class_def"
		} else if ce != nil && ce.hasImpl {
			st.curMode = "class_impl"
		}
	}
	closeMethod := func(endLine int) {
		if st.curCE != nil && st.openMethodIdx >= 0 && st.openMethodIdx < len(st.curCE.node.Children) {
			if m := &st.curCE.node.Children[st.openMethodIdx]; endLine >= m.ImplementationLine {
				m.ImplementationEndLine, m.EndLine = endLine, endLine
			}
			if st.openMethodSec >= 0 && st.openMethodSec < len(e.sections) && endLine >= e.sections[st.openMethodSec].Line {
				e.sections[st.openMethodSec].EndLine = endLine
			}
			e.syncClass(st.curCE)
		}
		st.openMethodIdx, st.openMethodSec = -1, -1
	}
	scanGap := func(from, to uint32) {
		if to <= from || to > uint32(len(e.src)) {
			return
		}
		baseLine, endLine, tok := bytes.Count(e.src[:from], []byte{'\n'})+1, bytes.Count(e.src[:to], []byte{'\n'})+1, func(s string) string { return strings.TrimRight(s, ".,:") }
		for offset, rawLine := range strings.Split(string(e.src[from:to]), "\n") {
			lineNum, trimmed := baseLine+offset, stripInlineComment(rawLine)
			if trimmed == "" {
				continue
			}
			fields := strings.Fields(strings.ToUpper(trimmed))
			head, sig := tok(fields[0]), compactSig(trimPunct(trimmed))
			switch {
			case head == "ENDCLASS" || head == "ENDINTERFACE":
				closeMethod(max(lineNum-1, 1))
				if st.curCE != nil {
					if st.curMode == "class_def" {
						st.curCE.node.DefinitionEndLine = lineNum
					} else if st.curMode == "class_impl" {
						st.curCE.node.ImplementationEndLine = lineNum
					}
					st.curCE.node.EndLine = max(st.curCE.node.DefinitionEndLine, st.curCE.node.ImplementationEndLine, lineNum)
					e.syncClass(st.curCE)
				}
				st.curCE, st.curVis, st.curMode = st.baseCE, st.baseVis, ""
			case head == "ENDMETHOD":
				closeMethod(lineNum)
				if st.curMode == "method_impl" {
					st.curMode = "class_impl"
				}
			case head == "ENDFORM" || head == "ENDFUNCTION":
				st.curMode = ""
			case head == "CLASS" && len(fields) >= 3 && (tok(fields[2]) == "DEFINITION" || tok(fields[2]) == "IMPLEMENTATION"):
				isDef, rest := tok(fields[2]) == "DEFINITION", strings.Join(fields[3:], " ")
				st.curCE, st.openMethodIdx, st.openMethodSec, st.curMode = e.applyClassSpan(tok(fields[1]), sig, lineNum, 1, endLine, isDef, strings.Contains(rest, "PUBLIC"), strings.Contains(rest, "FOR TESTING"), false), -1, -1, "class_impl"
				if isDef {
					st.curMode = "class_def"
				}
			case st.curCE != nil && len(fields) >= 2 && tok(fields[1]) == "SECTION" && (head == VisibilityPublic || head == VisibilityProtected || head == VisibilityPrivate):
				st.curVis = head
			case head == "METHOD" && st.curCE != nil && len(fields) >= 2:
				closeMethod(max(lineNum-1, 1))
				if idx, secIdx := e.recordMethodImpl(st.curCE, tok(fields[1]), lineNum, 1, endLine, true); idx >= 0 {
					st.openMethodIdx, st.openMethodSec = idx, secIdx
					e.syncClass(st.curCE)
				}
				st.curMode = "method_impl"
			case (head == "METHODS" || head == "CLASS-METHODS") && st.curCE != nil && st.curMode != "method_impl" && len(fields) >= 2:
				name := tok(fields[1])
				if name == "" && len(fields) >= 3 {
					name = tok(fields[2])
				}
				if _, exists := st.curCE.methodByKey[name]; name != "" && !exists {
					st.curCE.methodByKey[name], st.curCE.node.Children = len(st.curCE.node.Children), append(st.curCE.node.Children, newNode(name, KindMethod, st.curVis, lineNum, 1, lineNum, sig, true))
					e.syncClass(st.curCE)
				}
			case head == "INTERFACE" && len(fields) >= 2 && tok(fields[1]) != "" && e.intfByKey[tok(fields[1])] == 0:
				e.intfByKey[tok(fields[1])], e.nodes = len(e.nodes), append(e.nodes, newNode(tok(fields[1]), KindInterface, "", lineNum, 1, endLine, sig, true))
			case (head == "FORM" || head == "FUNCTION") && len(fields) >= 2:
				kw, name := strings.ToLower(head), tok(fields[1])
				e.nodes, e.sections, st.curMode = append(e.nodes, newNode(name, kw, "", lineNum, 1, endLine, sig, false)), append(e.sections, Section{ID: kw + ":" + name, Kind: kw, Name: name, Line: lineNum, EndLine: endLine}), kw
			case head == "INCLUDE" && st.curCE == nil && st.curMode == "" && len(fields) >= 2 && tok(fields[1]) != "" && tok(fields[1]) != "TYPE" && tok(fields[1]) != "STRUCTURE":
				e.nodes = append(e.nodes, newNode(tok(fields[1]), KindInclude, "", lineNum, 1, lineNum, sig, false))
			case hasWord(errEventHeads, head) || (head == "AT" && len(fields) >= 2 && (tok(fields[1]) == "SELECTION-SCREEN" || tok(fields[1]) == "LINE-SELECTION" || tok(fields[1]) == "USER-COMMAND")):
				if name := strings.ToUpper(sig); !slices.ContainsFunc(e.nodes, func(nd Node) bool { return nd.Kind == KindEvent && nd.Name == name && nd.Line == lineNum }) {
					e.addEvent(name, name, lineNum, 1, endLine)
				}
			}
		}
	}
	cursor := n.StartByte()
	for i := range n.ChildCount() {
		if ch := n.Child(i); ch != nil && ch.IsNamed() && hasWord(errorRecoverableTypes, e.typ(ch)) {
			scanGap(cursor, ch.StartByte())
			e.visit(ch, st.curCE, st.curVis, st)
			cursor = max(cursor, ch.EndByte())
		}
	}
	scanGap(cursor, n.EndByte())
	if owns && st.openMethodIdx >= 0 {
		_, _, errEnd := e.span(n)
		closeMethod(errEnd)
	}
}
func stripInlineComment(rawLine string) string {
	if strings.HasPrefix(rawLine, "*") {
		return ""
	}
	for i, inQuote := 0, false; i < len(rawLine); i++ {
		if rawLine[i] == '\'' {
			inQuote = !inQuote
		} else if rawLine[i] == '"' && !inQuote {
			return strings.TrimSpace(rawLine[:i])
		}
	}
	return strings.TrimSpace(rawLine)
}
func (e *extractor) finalize() Result {
	e.flushOpen(e.openDecls, "")
	for _, ce := range e.classByKey {
		e.flushOpen(ce.openDecls, "")
	}
	var srcLines []string
	for i := range e.sections {
		if e.sections[i].Kind != SectionEvent {
			continue
		}
		if srcLines == nil {
			srcLines = strings.Split(string(e.src), "\n")
		}
		sl, el := e.sections[i].Line, min(e.totalLines, len(srcLines))
		for _, s := range e.sections {
			if s.Line > sl && isTopBlockKind(s.Kind) {
				el = min(el, s.Line-1)
			}
		}
		for el > sl && strings.TrimSpace(srcLines[el-1]) == "" {
			el--
		}
		e.sections[i].EndLine = max(el, sl)
		if j := slices.IndexFunc(e.nodes, func(n Node) bool { return n.Kind == KindEvent && n.Name == e.sections[i].Name && n.Line == sl }); j >= 0 {
			e.nodes[j].EndLine = e.sections[i].EndLine
		}
	}
	objType, objName := cmp.Or(e.objType, e.inferredType), cmp.Or(e.objName, e.inferredName)
	if objType == "" && len(e.nodes) > 0 {
		if objType = "INCL"; len(e.classByKey) > 0 {
			objType = "CLAS"
		} else if len(e.intfByKey) > 0 {
			objType = "INTF"
		}
	}
	localOwners := make(map[string]bool, len(e.classByKey)+len(e.intfByKey))
	mark := func(n *Node, isLocal bool) {
		n.IsLocal = isLocal
		for i := range n.Children {
			n.Children[i].IsLocal = isLocal
		}
	}
	for name, ce := range e.classByKey {
		up := strings.ToUpper(ce.node.Name)
		localOwners[name] = (objType != "" && objType != "CLAS") || (objName != "" && !strings.EqualFold(ce.node.Name, objName)) || ce.hasTesting || (objName == "" && !ce.hasPublic && (strings.HasPrefix(up, "LCL_") || strings.HasPrefix(up, "LTC_") || strings.HasPrefix(up, "LTH_")))
		mark(&ce.node, localOwners[name])
		e.syncClass(ce)
	}
	for name, idx := range e.intfByKey {
		localOwners[name] = (objType != "" && objType != "INTF") || (objName != "" && !strings.EqualFold(name, objName)) || (objName == "" && strings.HasPrefix(strings.ToUpper(name), "LIF_"))
		mark(&e.nodes[idx], localOwners[name])
	}
	for i := range e.sections {
		if e.sections[i].Owner != "" && localOwners[strings.ToUpper(e.sections[i].Owner)] {
			e.sections[i].IsLocal = true
		}
	}
	return Result{Engine: EngineName, ObjectType: objType, ObjectName: objName, Nodes: e.nodes, Sections: e.sections}
}
func (e *extractor) headerBeforeBody(parent, body *gotreesitter.Node) string {
	if parent != nil && body != nil && parent.StartByte() < body.StartByte() && body.StartByte() <= uint32(len(e.src)) {
		return trimPunct(string(e.src[parent.StartByte():body.StartByte()]))
	}
	return firstStmtLine(e.text(parent))
}
func firstStmtLine(s string) string {
	for _, l := range strings.Split(s, "\n") {
		if t := strings.TrimSpace(l); t != "" && !strings.HasPrefix(l, "*") && !strings.HasPrefix(t, "\"") {
			return trimPunct(t)
		}
	}
	return ""
}
func compactSig(s string) string {
	if s = strings.TrimSpace(s); s == "" {
		return ""
	}
	return truncateSignature(trimPunct(reWhitespace.ReplaceAllString(s, " ")), maxSignatureLen)
}
func trimPunct(s string) string {
	return strings.TrimSpace(strings.TrimRight(strings.TrimSpace(s), ".,"))
}
