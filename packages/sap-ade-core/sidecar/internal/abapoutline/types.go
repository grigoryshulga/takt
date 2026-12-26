package abapoutline

import (
	"path"
	"regexp"
	"slices"
	"strings"
)

const (
	EngineName                                                                                                                             = "tree-sitter"
	KindClass, KindInterface, KindMethod, KindAttribute, KindConstant, KindType, KindEvent, KindAlias, KindForm, KindVariable, KindInclude = "class", "interface", "method", "attribute", "constant", "type", "event", "alias", "form", "variable", "include"
	KindFunction, KindProgram, KindUnknown, VisibilityPublic, VisibilityProtected, VisibilityPrivate                                       = "function", "program", "unknown", "PUBLIC", "PROTECTED", "PRIVATE"
	SectionClassDefinition, SectionClassImplementation, SectionPublic, SectionProtected, SectionPrivate, SectionInterfaceDefinition        = "class_definition", "class_implementation", "public_section", "protected_section", "private_section", "interface_definition"
	SectionMethodDefinition, SectionMethodImpl, SectionForm, SectionFunction, SectionEvent, SectionDeclaration                             = "method_definition", "method_implementation", "form", "function", "event", "declaration"
)

var (
	reFugrIncludeSuffix = regexp.MustCompile(`^(?:top|uxx|[fudpit][0-9]{2})$`)
	objectTypeAliases   = map[string]string{"CLAS": "CLAS", "CLASS": "CLAS", "INTF": "INTF", "INTERFACE": "INTF", "PROG": "PROG", "PROGRAM": "PROG", "REPORT": "PROG", "REPT": "REPT", "INCL": "INCL", "INCLUDE": "INCL", "FUNC": "FUNC", "FUNCTION": "FUNC", "FM": "FUNC", "FUGR": "FUGR", "FUNCTION_GROUP": "FUGR", "FGRP": "FUGR"}
	filenameTypeMap     = map[string]string{"clas": "CLAS", "intf": "INTF", "prog": "PROG", "incl": "INCL", "func": "FUNC"}
)

type Options struct{ Filename, ObjectType, ObjectName string }

// Node matches the JSON shape of AbaplintOutlineNode in takt 1-to-1.
type Node struct {
	Name                  string `json:"name"`
	Kind                  string `json:"kind"`
	Visibility            string `json:"visibility,omitempty"`
	Line                  int    `json:"line"`
	Col                   int    `json:"col"`
	EndLine               int    `json:"endLine"`
	DefinitionLine        int    `json:"definitionLine,omitempty"`
	DefinitionEndLine     int    `json:"definitionEndLine,omitempty"`
	ImplementationLine    int    `json:"implementationLine,omitempty"`
	ImplementationEndLine int    `json:"implementationEndLine,omitempty"`
	Signature             string `json:"signature,omitempty"`
	IsLocal               bool   `json:"isLocal"`
	Children              []Node `json:"children"`
}
type Section struct {
	ID         string `json:"id"`
	Kind       string `json:"kind"`
	Name       string `json:"name"`
	Owner      string `json:"owner,omitempty"`
	Visibility string `json:"visibility,omitempty"`
	Line       int    `json:"line"`
	EndLine    int    `json:"endLine"`
	IsLocal    bool   `json:"isLocal,omitempty"`
}

// Result is returned by Parse and ParseCached.
type Result struct {
	Engine     string    `json:"engine"`
	ObjectType string    `json:"objectType"`
	ObjectName string    `json:"objectName"`
	ParseMs    float64   `json:"parseMs"`
	Nodes      []Node    `json:"nodes"`
	Sections   []Section `json:"-"`
}

func isTopBlockKind(k string) bool {
	return k == SectionForm || k == SectionFunction || k == SectionEvent || k == SectionClassImplementation || k == SectionClassDefinition || k == SectionInterfaceDefinition
}
func (r Result) Neighbors(target Section) (prev, next *Section) {
	i := slices.IndexFunc(r.Sections, func(s Section) bool { return s.ID == target.ID && s.Line == target.Line && s.EndLine == target.EndLine })
	scan := func(start, step int) *Section {
		for j := start; i >= 0 && j >= 0 && j < len(r.Sections); j += step {
			if a := r.Sections[j]; strings.EqualFold(a.Owner, target.Owner) && (a.Kind == target.Kind || (a.Owner == "" && target.Owner == "" && isTopBlockKind(a.Kind) && isTopBlockKind(target.Kind))) {
				return &a
			}
		}
		return nil
	}
	return scan(i-1, -1), scan(i+1, 1)
}
func NormalizeObjectType(raw string) string {
	return objectTypeAliases[strings.ToUpper(strings.TrimSpace(raw))]
}
func inferFromFilename(filename string) (string, string) {
	base := path.Base(strings.ReplaceAll(strings.TrimSpace(filename), "\\", "/"))
	parts := strings.Split(strings.TrimSuffix(strings.TrimSuffix(base, ".abap"), ".ABAP"), ".")
	if !strings.HasSuffix(strings.ToLower(base), ".abap") || len(parts) < 2 {
		return "", ""
	}
	name, kind := decodeAbapGitName(parts[0]), strings.ToLower(parts[1])
	if t, ok := filenameTypeMap[kind]; ok {
		return t, name
	}
	if kind == "fugr" && len(parts) >= 3 && strings.TrimSpace(parts[2]) != "" {
		p2, fg := strings.ToLower(parts[2]), strings.ToLower(parts[0])
		if p2 == "sapl"+fg {
			return "FUGR", name
		}
		if rest, ok := strings.CutPrefix(p2, "l"+fg); ok && reFugrIncludeSuffix.MatchString(rest) {
			return "INCL", decodeAbapGitName(parts[2])
		}
		return "FUNC", decodeAbapGitName(parts[2])
	}
	if kind == "fugr" {
		return "FUGR", name
	}
	return "", name
}
func decodeAbapGitName(raw string) string {
	s := strings.ToUpper(strings.TrimSpace(raw))
	if strings.HasPrefix(s, "#") {
		if idx := strings.Index(s[1:], "#"); idx > 0 {
			return "/" + s[1:1+idx] + "/" + s[2+idx:]
		}
	}
	return s
}
func cloneResult(r Result) Result {
	return Result{r.Engine, r.ObjectType, r.ObjectName, r.ParseMs, cloneNodes(r.Nodes), slices.Clone(r.Sections)}
}
func cloneNodes(nodes []Node) []Node {
	out := make([]Node, len(nodes))
	for i, n := range nodes {
		n.Children = cloneNodes(n.Children)
		out[i] = n
	}
	return out
}
