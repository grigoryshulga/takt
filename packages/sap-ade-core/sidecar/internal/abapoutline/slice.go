package abapoutline

import (
	"cmp"
	"fmt"
	"slices"
	"strings"
)

const (
	DefaultContextNeighbors, MaxContextNeighbors                                                = 1, 3
	maxCompactSignatureLen, maxHeaderFallbackLines, maxContextDeclLines, maxMissingSymbolHints  = 64, 12, 80, 15
	RoleHeader, RoleDefinition, RoleDeclaration, RoleNeighborPrev, RoleTarget, RoleNeighborNext = "header", "definition", "declaration", "neighbor_prev", "target", "neighbor_next"
)

type CompactNode struct {
	Name                  string        `json:"name"`
	Kind                  string        `json:"kind"`
	Visibility            string        `json:"visibility,omitempty"`
	Line                  int           `json:"line"`
	EndLine               int           `json:"endLine"`
	DefinitionLine        int           `json:"definitionLine,omitempty"`
	DefinitionEndLine     int           `json:"definitionEndLine,omitempty"`
	ImplementationLine    int           `json:"implementationLine,omitempty"`
	ImplementationEndLine int           `json:"implementationEndLine,omitempty"`
	Signature             string        `json:"signature,omitempty"`
	IsLocal               bool          `json:"isLocal,omitempty"`
	Children              []CompactNode `json:"children,omitempty"`
}
type CompactSection struct {
	Kind       string `json:"kind"`
	Name       string `json:"name"`
	Owner      string `json:"owner,omitempty"`
	Visibility string `json:"visibility,omitempty"`
	Line       int    `json:"line"`
	EndLine    int    `json:"endLine"`
	IsLocal    bool   `json:"isLocal,omitempty"`
}
type SliceOptions struct {
	Symbol           string
	IncludeContext   bool
	ContextNeighbors *int
}
type SourceSlice struct {
	Role       string `json:"role"`
	Kind       string `json:"kind"`
	Name       string `json:"name"`
	Owner      string `json:"owner,omitempty"`
	Visibility string `json:"visibility,omitempty"`
	StartLine  int    `json:"startLine"`
	EndLine    int    `json:"endLine"`
	Source     string `json:"source,omitempty"`
}
type SliceResult struct {
	Symbol           string        `json:"symbol,omitempty"`
	ObjectType       string        `json:"objectType"`
	ObjectName       string        `json:"objectName"`
	TotalLines       int           `json:"totalLines"`
	StartLine        int           `json:"startLine"`
	ContextNeighbors *int          `json:"contextNeighbors,omitempty"`
	Slices           []SourceSlice `json:"slices"`
	Source           string        `json:"source"`
	Lines            []string      `json:"lines"`
}
type BatchMethodSliceItem struct {
	Method, Source     string
	StartLine, EndLine int
	Lines              []string
	Err                error
}
type BatchMethodSlicesResult struct {
	TotalLines       int
	ContextNeighbors *int
	Items            []BatchMethodSliceItem
	Slices           []SourceSlice
	Source           string
}
type taggedRange struct {
	s, e int
	v    string
}
type sliceCandidate struct {
	role, kind, name, owner, vis string
	s, e, order                  int
	sec                          *Section
}

var (
	rolePriorities   = map[string]int{RoleTarget: 5, RoleDefinition: 4, RoleHeader: 3, RoleDeclaration: 2, RoleNeighborPrev: 1, RoleNeighborNext: 1}
	visSectionLookup = map[string][2]string{"PUBLIC_SECTION": {SectionPublic, "PUBLIC SECTION"}, "PUBLIC": {SectionPublic, "PUBLIC SECTION"}, "PROTECTED_SECTION": {SectionProtected, "PROTECTED SECTION"}, "PROTECTED": {SectionProtected, "PROTECTED SECTION"}, "PRIVATE_SECTION": {SectionPrivate, "PRIVATE SECTION"}, "PRIVATE": {SectionPrivate, "PRIVATE SECTION"}}
	kindGroupLookup  = map[string]string{"TYPES": KindType, "VARIABLES": KindVariable, "CONSTANTS": KindConstant, "EVENTS": KindEvent, "ALIASES": KindAlias, "INTERFACES": KindInterface}
	ownerDeclKinds   = map[string]bool{KindType: true, KindConstant: true, KindAttribute: true, KindInterface: true, KindAlias: true, KindEvent: true}
	topDeclKinds     = map[string]bool{KindType: true, KindConstant: true, KindVariable: true, KindInclude: true}
)

func CompactNodes(nodes []Node) []CompactNode {
	out := make([]CompactNode, len(nodes))
	for i, n := range nodes {
		sig, up := strings.TrimSpace(n.Signature), strings.ToUpper(n.Name)
		if sig != "" && slices.Contains(map[string][]string{KindForm: {"FORM " + up}, KindFunction: {"FUNCTION " + up}, KindMethod: {"METHOD " + up, "METHODS " + up, "CLASS-METHODS " + up}, KindEvent: {up}, KindProgram: {"REPORT " + up, "PROGRAM " + up}, KindInclude: {"INCLUDE " + up}, KindClass: {"CLASS " + up + " IMPLEMENTATION"}}[n.Kind], strings.ToUpper(sig)) {
			sig = ""
		} else {
			sig = truncateSignature(sig, maxCompactSignatureLen)
		}
		cn := CompactNode{Name: n.Name, Kind: n.Kind, Visibility: n.Visibility, Line: n.Line, EndLine: n.EndLine, Signature: sig, IsLocal: n.IsLocal}
		if n.DefinitionLine > 0 && (n.DefinitionLine != n.Line || n.DefinitionEndLine != n.EndLine) {
			cn.DefinitionLine = n.DefinitionLine
			if n.DefinitionEndLine > n.DefinitionLine {
				cn.DefinitionEndLine = n.DefinitionEndLine
			}
		}
		if n.ImplementationLine > 0 && (n.ImplementationLine != n.Line || n.ImplementationEndLine != n.EndLine) {
			cn.ImplementationLine = n.ImplementationLine
			if n.ImplementationEndLine > n.ImplementationLine {
				cn.ImplementationEndLine = n.ImplementationEndLine
			}
		}
		if len(n.Children) > 0 {
			cn.Children = CompactNodes(n.Children)
		}
		out[i] = cn
	}
	return out
}
func CompactSections(sections []Section) []CompactSection {
	out := make([]CompactSection, 0, len(sections))
	for _, s := range sections {
		if s.Line > 0 && s.EndLine >= s.Line && (s.Kind == SectionClassDefinition || s.Kind == SectionClassImplementation || s.Kind == SectionPublic || s.Kind == SectionProtected || s.Kind == SectionPrivate || s.Kind == SectionInterfaceDefinition) {
			out = append(out, CompactSection{s.Kind, s.Name, s.Owner, s.Visibility, s.Line, s.EndLine, s.IsLocal})
		}
	}
	return out
}
func truncateSignature(s string, maxLen int) string {
	if s = strings.TrimSpace(s); len(s) <= maxLen {
		return s
	}
	cut := 0
	for i := range s {
		if i > maxLen-3 {
			break
		}
		cut = i
	}
	return strings.TrimSpace(s[:cut]) + "..."
}
func SliceRanges(in []SourceSlice) []SourceSlice {
	out := slices.Clone(in)
	for i := range out {
		out[i].Source = ""
	}
	return out
}
func CountLines(source string) int {
	if source == "" {
		return 0
	}
	return strings.Count(source, "\n") + 1
}
func EffectiveContextNeighbors(includeContext bool, raw *int) (bool, int) {
	if !includeContext {
		return false, 0
	}
	if raw != nil {
		return true, max(0, min(*raw, MaxContextNeighbors))
	}
	return true, DefaultContextNeighbors
}
func parseLines(source string, opts Options) (Result, []string) {
	norm := strings.ReplaceAll(strings.ReplaceAll(source, "\r\n", "\n"), "\r", "\n")
	if norm == "" {
		return ParseCached("", opts), []string{}
	}
	return ParseCached(norm, opts), strings.Split(norm, "\n")
}
func BuildSourceSlices(source string, opts Options, req SliceOptions) (SliceResult, error) {
	sym := strings.TrimSpace(req.Symbol)
	if sym == "" {
		return SliceResult{}, fmt.Errorf("symbol is required for outline-based slicing")
	}
	res, lines := parseLines(source, opts)
	targets, err := resolveSymbolTargets(res, sym, len(lines))
	if err != nil {
		return SliceResult{}, err
	}
	includeCtx, nbCount := EffectiveContextNeighbors(req.IncludeContext, req.ContextNeighbors)
	if includeCtx {
		targets = append(targets, buildContextCandidates(res, targets, len(lines), nbCount)...)
	}
	outSlices := finalizeSlices(lines, targets)
	if len(outSlices) == 0 {
		return SliceResult{}, fmt.Errorf("symbol %q resolved to an empty line range in %s %s", sym, res.ObjectType, res.ObjectName)
	}
	combined := formatCombinedSlices(outSlices)
	out := SliceResult{Symbol: strings.ToUpper(sym), ObjectType: res.ObjectType, ObjectName: res.ObjectName, TotalLines: len(lines), StartLine: outSlices[0].StartLine, Slices: outSlices, Source: combined, Lines: strings.Split(combined, "\n")}
	if includeCtx {
		out.ContextNeighbors = &nbCount
	}
	return out, nil
}
func BuildBatchMethodSlices(source string, opts Options, methods []string, includeContext bool, rawNeighbors *int) BatchMethodSlicesResult {
	res, lines := parseLines(source, opts)
	items, includeCtx, nbCount := make([]BatchMethodSliceItem, len(methods)), false, 0
	includeCtx, nbCount = EffectiveContextNeighbors(includeContext, rawNeighbors)
	var combined []sliceCandidate
	for i, raw := range methods {
		meth := strings.ToUpper(strings.TrimSpace(raw))
		targets, err := resolveSymbolTargets(res, meth, len(lines))
		ms := finalizeSlices(lines, targets)
		if err == nil && len(ms) == 0 {
			err = fmt.Errorf("symbol %q resolved to an empty line range", meth)
		}
		if err != nil {
			items[i] = BatchMethodSliceItem{Method: meth, Err: err}
			continue
		}
		src := ms[0].Source
		if len(ms) > 1 {
			src = formatCombinedSlices(ms)
		}
		items[i], combined = BatchMethodSliceItem{meth, src, ms[0].StartLine, ms[len(ms)-1].EndLine, strings.Split(src, "\n"), nil}, append(combined, targets...)
		if includeCtx {
			combined = append(combined, buildContextCandidates(res, targets, len(lines), nbCount)...)
		}
	}
	out := BatchMethodSlicesResult{TotalLines: len(lines), Items: items}
	if includeCtx {
		out.ContextNeighbors = &nbCount
	}
	if len(combined) > 0 {
		out.Slices = finalizeSlices(lines, combined)
		out.Source = formatCombinedSlices(out.Slices)
	}
	return out
}
func candSec(s Section, role string) sliceCandidate {
	return sliceCandidate{role, s.Kind, s.Name, s.Owner, s.Visibility, s.Line, s.EndLine, 0, &s}
}
func collectDecls(nodes []Node, kinds map[string]bool, defEnd, total, maxLines int, prefVis, role, name, owner string) []sliceCandidate {
	merge := func(rs []taggedRange) []taggedRange {
		if len(rs) <= 1 {
			return rs
		}
		slices.SortFunc(rs, func(a, b taggedRange) int { return cmp.Or(cmp.Compare(a.s, b.s), cmp.Compare(a.e, b.e)) })
		out := rs[:1]
		for _, r := range rs[1:] {
			if last := &out[len(out)-1]; r.s <= last.e+1 {
				if last.e = max(last.e, r.e); !strings.EqualFold(last.v, r.v) {
					last.v = ""
				}
			} else {
				out = append(out, r)
			}
		}
		return out
	}
	var pref, rest []taggedRange
	for _, n := range nodes {
		s, e := cmp.Or(n.DefinitionLine, n.Line), n.EndLine
		if n.DefinitionLine > 0 {
			e = max(n.DefinitionEndLine, s)
		}
		if !kinds[n.Kind] || (defEnd > 0 && s > defEnd) {
			continue
		}
		if defEnd > 0 {
			e = min(e, defEnd)
		}
		if cs, ce := max(1, s), min(max(e, s), total); total > 0 && ce >= cs {
			if prefVis != "" && strings.EqualFold(n.Visibility, prefVis) {
				pref = append(pref, taggedRange{cs, ce, n.Visibility})
			} else {
				rest = append(rest, taggedRange{cs, ce, n.Visibility})
			}
		}
	}
	all := append(merge(pref), merge(rest)...)
	if maxLines > 0 {
		var capped []taggedRange
		for _, r := range all {
			if n := r.e - r.s + 1; maxLines >= n {
				capped, maxLines = append(capped, r), maxLines-n
			} else {
				if len(capped) == 0 && maxLines > 0 {
					capped = append(capped, taggedRange{r.s, r.s + maxLines - 1, r.v})
				}
				break
			}
		}
		all = merge(capped)
	}
	out := make([]sliceCandidate, len(all))
	for i, r := range all {
		out[i] = sliceCandidate{role: role, kind: SectionDeclaration, name: name, owner: owner, vis: r.v, s: r.s, e: r.e}
	}
	return out
}
func resolveSymbolTargets(res Result, rawSymbol string, totalLines int) ([]sliceCandidate, error) {
	sym := strings.ToUpper(strings.TrimSpace(rawSymbol))
	symKey := strings.ReplaceAll(sym, " ", "_")
	single := func(owner, name string, kinds ...string) []sliceCandidate {
		for _, k := range kinds {
			if sec, ok := findPreferredSection(res, owner, name, k); ok {
				return []sliceCandidate{candSec(sec, RoleTarget)}
			}
		}
		return nil
	}
	kindGroup := func(kind string) []sliceCandidate {
		owner, nodes, want := "", res.Nodes, strings.ToUpper(strings.TrimSpace(res.ObjectName))
		idx := slices.IndexFunc(res.Nodes, func(n Node) bool {
			return (n.Kind == KindClass || n.Kind == KindInterface) && want != "" && strings.EqualFold(n.Name, want)
		})
		if idx < 0 {
			idx = slices.IndexFunc(res.Nodes, func(n Node) bool { return n.Kind == KindClass || n.Kind == KindInterface })
		}
		if idx >= 0 {
			owner, nodes = res.Nodes[idx].Name, res.Nodes[idx].Children
		}
		return collectDecls(nodes, map[string]bool{kind: true}, 0, totalLines, 0, "", RoleTarget, symKey, owner)
	}
	var cands []sliceCandidate
	switch pair, isVis := visSectionLookup[symKey]; {
	case isVis:
		cands = single("", pair[1], pair[0])
	case kindGroupLookup[symKey] != "":
		cands = kindGroup(kindGroupLookup[symKey])
	case symKey == "DEFINITION" || symKey == "CLASS_DEFINITION" || symKey == "INTERFACE_DEFINITION":
		cands = single("", "", SectionClassDefinition, SectionInterfaceDefinition)
	case symKey == "IMPLEMENTATION" || symKey == "CLASS_IMPLEMENTATION":
		cands = single("", "", SectionClassImplementation)
	case symKey == "ATTRIBUTES":
		if cands = kindGroup(KindAttribute); len(cands) == 0 {
			cands = kindGroup(KindVariable)
		}
	default:
		if cands = single("", sym, SectionMethodImpl, SectionMethodDefinition); len(cands) == 0 {
			for _, sep := range []string{"=>", "->", ".", "~"} {
				if l, r, ok := strings.Cut(sym, sep); ok {
					cands = single(strings.TrimSpace(l), strings.TrimSpace(r), SectionMethodImpl, SectionMethodDefinition, SectionDeclaration)
					break
				}
			}
		}
		if len(cands) == 0 {
			cands = single("", sym, SectionForm, SectionFunction, SectionEvent)
		}
		if len(cands) == 0 {
			if sec, ok := findPreferredSection(res, sym, sym, SectionClassDefinition); ok {
				cands = append(cands, candSec(sec, RoleDefinition))
			}
			if sec, ok := findPreferredSection(res, sym, sym, SectionClassImplementation); ok {
				cands = append(cands, candSec(sec, RoleTarget))
			}
			if len(cands) == 1 {
				cands[0].role = RoleTarget
			}
		}
		if len(cands) == 0 {
			cands = single(sym, sym, SectionInterfaceDefinition)
		}
		if len(cands) == 0 {
			cands = single("", sym, SectionDeclaration)
		}
	}
	if len(cands) > 0 {
		return cands, nil
	}
	var hints []string
	for _, s := range res.Sections {
		name := ""
		if (s.Owner != "" && s.Kind == SectionMethodImpl) || s.Kind == SectionForm || s.Kind == SectionFunction || s.Kind == SectionEvent {
			name = strings.TrimSpace(s.Name)
		} else if s.Kind == SectionPublic || s.Kind == SectionProtected || s.Kind == SectionPrivate {
			name = strings.ReplaceAll(strings.TrimSpace(s.Name), " ", "_")
		}
		if name != "" && !slices.Contains(hints, name) && len(hints) < maxMissingSymbolHints {
			hints = append(hints, name)
		}
	}
	objDesc := cmp.Or(strings.TrimSpace(res.ObjectType+" "+res.ObjectName), "ABAP source")
	if len(hints) > 0 {
		return nil, fmt.Errorf("symbol %q not found in %s; available symbols include: %s", rawSymbol, objDesc, strings.Join(hints, ", "))
	}
	return nil, fmt.Errorf("symbol %q not found in %s", rawSymbol, objDesc)
}
func findPreferredSection(res Result, owner, name string, kinds ...string) (Section, bool) {
	wantOwner, wantName, primary := strings.ToUpper(strings.TrimSpace(owner)), strings.ToUpper(strings.TrimSpace(name)), strings.ToUpper(strings.TrimSpace(res.ObjectName))
	var first *Section
	for i := range res.Sections {
		if s := &res.Sections[i]; (len(kinds) == 0 || slices.Contains(kinds, s.Kind)) && (wantOwner == "" || strings.EqualFold(s.Owner, wantOwner)) && (wantName == "" || strings.EqualFold(s.Name, wantName)) {
			if primary != "" && strings.EqualFold(s.Owner, primary) {
				return *s, true
			}
			if first == nil {
				first = s
			}
		}
	}
	if first != nil {
		return *first, true
	}
	return Section{}, false
}
func buildContextCandidates(res Result, targets []sliceCandidate, totalLines, neighborCount int) []sliceCandidate {
	var out []sliceCandidate
	seen := map[string]bool{}
	for _, t := range targets {
		if t.owner != "" {
			if !seen["h:"+t.owner] {
				seen["h:"+t.owner] = true
				if defSec, ok := findPreferredSection(res, t.owner, t.owner, SectionClassDefinition, SectionInterfaceDefinition); ok {
					endLine := min(defSec.EndLine, defSec.Line+maxHeaderFallbackLines-1)
					for _, s := range res.Sections {
						if strings.EqualFold(s.Owner, t.owner) && s.Line > defSec.Line && s.Line <= defSec.EndLine && (s.Kind == SectionPublic || s.Kind == SectionProtected || s.Kind == SectionPrivate || s.Kind == SectionMethodDefinition || s.Kind == SectionDeclaration) {
							endLine = min(endLine, s.Line-1)
						}
					}
					if cs, ce := max(1, defSec.Line), min(endLine, totalLines); totalLines > 0 && ce >= cs {
						out = append(out, sliceCandidate{role: RoleHeader, kind: defSec.Kind, name: defSec.Name, owner: defSec.Owner, s: cs, e: ce})
					}
				}
			}
			if t.kind == SectionMethodImpl {
				if defSec, ok := findPreferredSection(res, t.owner, t.name, SectionMethodDefinition); ok {
					out = append(out, candSec(defSec, RoleDefinition))
				}
			}
			if (t.kind == SectionMethodImpl || t.kind == SectionMethodDefinition) && !seen["d:"+t.owner+":"+t.vis] {
				seen["d:"+t.owner+":"+t.vis] = true
				if i := slices.IndexFunc(res.Nodes, func(n Node) bool {
					return (n.Kind == KindClass || n.Kind == KindInterface) && strings.EqualFold(n.Name, t.owner)
				}); i >= 0 {
					defEnd := res.Nodes[i].DefinitionEndLine
					if defEnd == 0 {
						if defSec, ok := findPreferredSection(res, t.owner, t.owner, SectionClassDefinition, SectionInterfaceDefinition); ok {
							defEnd = defSec.EndLine
						}
					}
					out = append(out, collectDecls(res.Nodes[i].Children, ownerDeclKinds, defEnd, totalLines, maxContextDeclLines, t.vis, RoleDeclaration, "DECLARATIONS", t.owner)...)
				}
			}
		} else if (t.kind == SectionForm || t.kind == SectionFunction || t.kind == SectionEvent) && !seen["__top__"] {
			seen["__top__"] = true
			for _, n := range res.Nodes {
				if cs, ce := max(1, n.Line), min(n.EndLine, totalLines); n.Kind == KindProgram && totalLines > 0 && ce >= cs {
					out = append(out, sliceCandidate{role: RoleHeader, kind: KindProgram, name: n.Name, s: cs, e: ce})
				}
			}
			out = append(out, collectDecls(res.Nodes, topDeclKinds, 0, totalLines, maxContextDeclLines, "", RoleDeclaration, "DECLARATIONS", "")...)
		}
		for _, role := range []string{RoleNeighborPrev, RoleNeighborNext} {
			for cur, i := t.sec, 0; cur != nil && i < neighborCount; i++ {
				prev, next := res.Neighbors(*cur)
				if cur = next; role == RoleNeighborPrev {
					cur = prev
				}
				if cur != nil {
					out = append(out, candSec(*cur, role))
				}
			}
		}
	}
	return out
}
func finalizeSlices(lines []string, candidates []sliceCandidate) []SourceSlice {
	if len(lines) == 0 || len(candidates) == 0 {
		return nil
	}
	ordered := slices.Clone(candidates)
	for i := range ordered {
		ordered[i].order = i
	}
	slices.SortStableFunc(ordered, func(a, b sliceCandidate) int {
		return cmp.Or(cmp.Compare(rolePriorities[b.role], rolePriorities[a.role]), cmp.Compare(a.s, b.s), cmp.Compare(a.order, b.order))
	})
	used, out := make([]bool, len(lines)+1), []SourceSlice(nil)
	for _, c := range ordered {
		for ln, ce := max(1, c.s), min(c.e, len(lines)); ln <= ce; ln++ {
			if used[ln] {
				continue
			}
			segStart := ln
			for ln <= ce && !used[ln] {
				used[ln] = true
				ln++
			}
			out = append(out, SourceSlice{c.role, c.kind, c.name, c.owner, c.vis, segStart, ln - 1, strings.Join(lines[segStart-1:ln-1], "\n")})
		}
	}
	slices.SortFunc(out, func(a, b SourceSlice) int {
		return cmp.Or(cmp.Compare(a.StartLine, b.StartLine), cmp.Compare(a.EndLine, b.EndLine))
	})
	return out
}
func formatCombinedSlices(in []SourceSlice) string {
	var b strings.Builder
	for i, s := range in {
		if i > 0 {
			b.WriteByte('\n')
		}
		fmt.Fprintf(&b, "* --- lines %d-%d [%s: %s %s] ---\n%s", s.StartLine, s.EndLine, s.Role, s.Kind, s.Name, s.Source)
	}
	return b.String()
}
