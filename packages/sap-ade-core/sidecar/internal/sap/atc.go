package sap

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"slices"
	"sort"
	"strconv"
	"strings"

	"sap-ade-sidecar/internal/domain/abap"
)

const (
	ATCPriorityP1     = "P1"
	ATCPriorityP2     = "P2"
	ATCPriorityP3     = "P3"
	ATCScopeObject    = "object"
	ATCScopePackage   = "package"
	ATCScopeTransport = "transport"
	DefaultATCVariant = "DEFAULT"
)

type (
	ATCVariant struct {
		Name        string `json:"name"`
		Description string `json:"description,omitempty"`
		IsDefault   bool   `json:"isDefault"`
		Owner       string `json:"owner,omitempty"`
		Global      bool   `json:"global,omitempty"`
	}
	ATCVariantsResult struct {
		Env            string       `json:"env"`
		System         string       `json:"system"`
		Client         string       `json:"client"`
		DefaultVariant string       `json:"defaultVariant"`
		Variants       []ATCVariant `json:"variants"`
		Count          int          `json:"count"`
	}
	ATCScope struct {
		Kind       string `json:"kind"`
		ObjectType string `json:"objectType,omitempty"`
		ObjectName string `json:"objectName,omitempty"`
		Package    string `json:"package,omitempty"`
		Trkorr     string `json:"trkorr,omitempty"`
	}
	ATCSummary struct {
		P1    int `json:"p1"`
		P2    int `json:"p2"`
		P3    int `json:"p3"`
		Total int `json:"total"`
	}
	ATCFinding struct {
		Priority      string `json:"priority"`
		CheckTitle    string `json:"checkTitle"`
		Message       string `json:"message"`
		ObjectType    string `json:"objectType"`
		ObjectName    string `json:"objectName"`
		Include       string `json:"include,omitempty"`
		Line          int    `json:"line"`
		Column        int    `json:"column"`
		SapURI        string `json:"sapUri"`
		Pragma        string `json:"pragma,omitempty"`
		PseudoComment string `json:"pseudoComment,omitempty"`
		Suppressible  bool   `json:"suppressible"`
	}
	ATCCheckResult struct {
		Summary  ATCSummary   `json:"summary"`
		Variant  string       `json:"variant"`
		Scope    ATCScope     `json:"scope"`
		Env      string       `json:"env"`
		System   string       `json:"system,omitempty"`
		Client   string       `json:"client,omitempty"`
		Findings []ATCFinding `json:"findings"`
	}
	ATCPriorityFilter struct{ Allowed map[string]bool }
)

var (
	atcObjectTypeAliases = map[string]string{
		"CLASS": "CLAS", "CLAS": "CLAS", "INTERFACE": "INTF", "INTF": "INTF", "REPORT": "PROG", "PROGRAM": "PROG", "PROG": "PROG", "INCLUDE": "INCL", "INCL": "INCL",
		"FUNCTION_GROUP": "FUGR", "FUGR": "FUGR", "FGRP": "FUGR", "FUNCTION": "FUNC", "FUNC": "FUNC", "FM": "FUNC", "STRUCTURE": "TABL", "STRU": "TABL", "TABLE": "TABL", "TABL": "TABL",
		"PACKAGE": "DEVC", "DEVC": "DEVC", "VIEW": "VIEW", "DOMA": "DOMA", "DOMAIN": "DOMA", "DTEL": "DTEL", "DATA_ELEMENT": "DTEL", "TTYP": "TTYP", "TABLE_TYPE": "TTYP",
		"MSAG": "MSAG", "MESSAGE_CLASS": "MSAG", "DDLS": "DDLS", "CDS": "DDLS", "ENHO": "ENHO", "ENHS": "ENHS",
	}
	priorityRanks  = map[string]int{ATCPriorityP1: 1, ATCPriorityP2: 2, ATCPriorityP3: 3}
	rankPriorities = [4]string{"", ATCPriorityP1, ATCPriorityP2, ATCPriorityP3}
	priorityTokens = map[string]string{
		"1": ATCPriorityP1, "P1": ATCPriorityP1, "E": ATCPriorityP1, "ERR": ATCPriorityP1, "ERROR": ATCPriorityP1, "CRITICAL": ATCPriorityP1, "VERY_HIGH": ATCPriorityP1, "VERY HIGH": ATCPriorityP1, "HIGH": ATCPriorityP1, "PRIO1": ATCPriorityP1,
		"2": ATCPriorityP2, "P2": ATCPriorityP2, "W": ATCPriorityP2, "WARN": ATCPriorityP2, "WARNING": ATCPriorityP2, "MEDIUM": ATCPriorityP2, "NORMAL": ATCPriorityP2, "PRIO2": ATCPriorityP2,
		"3": ATCPriorityP3, "P3": ATCPriorityP3, "I": ATCPriorityP3, "INFO": ATCPriorityP3, "INFORMATION": ATCPriorityP3, "N": ATCPriorityP3, "NOTE": ATCPriorityP3, "LOW": ATCPriorityP3, "PRIO3": ATCPriorityP3,
	}
	atcURIEncoder = strings.NewReplacer("+", "%20", "%21", "!", "%27", "'", "%28", "(", "%29", ")", "%2A", "*", "%7E", "~")
)

func ParseATCPriority(raw any) (string, bool) {
	if s, ok := raw.(string); ok {
		if p, ok := priorityTokens[upperTrim(s)]; ok {
			return p, true
		}
	}
	if n, ok := parseExactInt(raw); ok && n >= 1 && n <= 3 {
		return rankPriorities[n], true
	}
	return "", false
}
func parseExactInt(raw any) (int, bool) {
	switch v := raw.(type) {
	case int:
		return v, true
	case int64:
		return int(v), true
	case float64:
		return int(v), v == float64(int(v))
	case json.Number:
		n, err := v.Int64()
		return int(n), err == nil
	case string:
		n, err := strconv.Atoi(strings.TrimSpace(v))
		return n, err == nil
	}
	return 0, false
}
func ATCPriorityRank(priority string) int        { return cmp.Or(priorityRanks[upperTrim(priority)], 4) }
func (f ATCPriorityFilter) Allows(p string) bool { return f.Allowed[upperTrim(p)] }
func NormalizeATCObjectType(raw string) string {
	up := upperTrim(raw)
	return cmp.Or(atcObjectTypeAliases[up], up)
}
func BuildATCPriorityFilter(priorities []string, maxPriority any) (ATCPriorityFilter, error) {
	allowed := map[string]bool{ATCPriorityP1: true, ATCPriorityP2: true, ATCPriorityP3: true}
	if len(priorities) > 0 {
		explicit := make(map[string]bool, len(priorities))
		for _, raw := range priorities {
			p, ok := ParseATCPriority(raw)
			if !ok {
				return ATCPriorityFilter{}, fmt.Errorf("invalid ATC priority %q (expected P1, P2, or P3)", raw)
			}
			explicit[p] = true
		}
		allowed = explicit
	}
	if s, isStr := maxPriority.(string); maxPriority != nil && (!isStr || strings.TrimSpace(s) != "") {
		p, ok := ParseATCPriority(maxPriority)
		if !ok {
			return ATCPriorityFilter{}, fmt.Errorf("invalid maxPriority %v (expected 1..3 or P1..P3)", maxPriority)
		}
		for k := range allowed {
			if ATCPriorityRank(k) > ATCPriorityRank(p) {
				delete(allowed, k)
			}
		}
	}
	return ATCPriorityFilter{allowed}, nil
}
func BuildATCObjectSapURI(objectType, objectName, include string, line int) string {
	norm := abap.NormalizeObjectTarget(NormalizeATCObjectType(objectType), objectName, include)
	if norm.ObjectName == "" {
		return ""
	}
	enc := func(s string) string { return atcURIEncoder.Replace(url.QueryEscape(s)) }
	return "sap://object/" + enc(cmp.Or(NormalizeATCObjectType(norm.ObjectType), "PROG")) + "/" + enc(norm.ObjectName) + "?view=source" +
		condStr(norm.Include != "" && norm.Include != norm.ObjectName, "&include="+enc(norm.Include), "") + condStr(line > 0, "&line="+strconv.Itoa(line), "")
}
func ComputeATCSummary(findings []ATCFinding) (s ATCSummary) {
	for _, f := range findings {
		switch f.Priority {
		case ATCPriorityP1:
			s.P1++
		case ATCPriorityP2:
			s.P2++
		default:
			s.P3++
		}
	}
	s.Total = s.P1 + s.P2 + s.P3
	return
}
func FilterAndSortATCFindings(findings []ATCFinding, filter ATCPriorityFilter) []ATCFinding {
	out := make([]ATCFinding, 0, len(findings))
	for _, f := range findings {
		if filter.Allows(f.Priority) {
			out = append(out, f)
		}
	}
	sort.SliceStable(out, func(i, j int) bool {
		a, b := out[i], out[j]
		return cmp.Or(cmp.Compare(ATCPriorityRank(a.Priority), ATCPriorityRank(b.Priority)), cmp.Compare(a.ObjectType, b.ObjectType), cmp.Compare(a.ObjectName, b.ObjectName), cmp.Compare(a.Include, b.Include), cmp.Compare(a.Line, b.Line), cmp.Compare(a.Column, b.Column), cmp.Compare(a.CheckTitle, b.CheckTitle), cmp.Compare(a.Message, b.Message)) < 0
	})
	return out
}
func NormalizeATCVariantsResult(raw any, env, system, client, configuredDefault string) ATCVariantsResult {
	variants, seen, defaultVar := []ATCVariant{}, map[string]int{}, strings.TrimSpace(configuredDefault)
	var rawItems []any
	switch v := raw.(type) {
	case []any:
		rawItems = v
	case map[string]any:
		defaultVar = cmp.Or(defaultVar, firstNonEmptyStr(v, "defaultVariant", "defaultCheckVariant", "default"))
		for _, key := range []string{"variants", "checkVariants", "items", "results", "data", "entries"} {
			if arr, ok := v[key].([]any); ok {
				rawItems = arr
				break
			}
		}
	}
	addVariant := func(name, desc, owner string, isDef, global bool) {
		key := strings.ToUpper(name)
		if _, dup := seen[key]; name == "" || dup {
			return
		}
		if isDef && defaultVar == "" {
			defaultVar = name
		}
		seen[key], variants = len(variants), append(variants, ATCVariant{name, desc, isDef, owner, global})
	}
	for _, item := range rawItems {
		switch x := item.(type) {
		case string:
			name := strings.TrimSpace(x)
			addVariant(name, "", "", strings.EqualFold(name, DefaultATCVariant), false)
		case map[string]any:
			owner := strings.ToUpper(firstNonEmptyStr(x, "owner", "author", "user", "ciuser", "CIUSER"))
			addVariant(firstNonEmptyStr(x, "name", "variant", "checkVariant", "chkvname", "CHKVNAME", "id"), firstNonEmptyStr(x, "description", "text", "title", "shortText", "TEXT"), owner, atcBoolField(x, "isDefault", "default", "is_default"), atcBoolField(x, "global", "isGlobal", "is_global") || owner == "" || owner == "SAP")
		}
	}
	if defaultVar == "" {
		if idx := slices.IndexFunc(variants, func(v ATCVariant) bool { return v.IsDefault }); idx >= 0 {
			defaultVar = variants[idx].Name
		} else if idx, ok := seen[DefaultATCVariant]; ok {
			defaultVar = variants[idx].Name
		} else if len(variants) > 0 {
			defaultVar = variants[0].Name
		} else {
			defaultVar = DefaultATCVariant
		}
	}
	for i := range variants {
		if strings.EqualFold(variants[i].Name, defaultVar) {
			variants[i].IsDefault = true
		} else if strings.TrimSpace(configuredDefault) != "" {
			variants[i].IsDefault = false
		}
	}
	sort.SliceStable(variants, func(i, j int) bool {
		if variants[i].IsDefault != variants[j].IsDefault {
			return variants[i].IsDefault
		}
		return strings.ToUpper(variants[i].Name) < strings.ToUpper(variants[j].Name)
	})
	return ATCVariantsResult{env, strings.TrimSpace(system), strings.TrimSpace(client), defaultVar, variants, len(variants)}
}
func NormalizeATCFindings(raw any, fallbackScope ATCScope) ([]ATCFinding, string) {
	findings, detectedVariant := []ATCFinding{}, ""
	var rawItems []any
	switch v := raw.(type) {
	case []any:
		rawItems = v
	case map[string]any:
		detectedVariant, rawItems = firstNonEmptyStr(v, "variant", "checkVariant", "check_variant", "chkvname"), extractRawFindingList(v)
	}
	fn := abap.NormalizeObjectTarget(NormalizeATCObjectType(fallbackScope.ObjectType), fallbackScope.ObjectName, "")
	fbType, fbName := NormalizeATCObjectType(fn.ObjectType), fn.ObjectName
	for _, item := range rawItems {
		if m, ok := item.(map[string]any); ok && m != nil {
			findings = append(findings, normalizeSingleATCFinding(m, fbType, fbName))
		}
	}
	return findings, detectedVariant
}
func extractRawFindingList(m map[string]any) []any {
	for _, key := range []string{"findings", "messages", "results", "items", "entries", "issues", "violations"} {
		if arr, ok := m[key].([]any); ok {
			return arr
		}
	}
	if objects, ok := m["objects"].([]any); ok {
		var combined []any
		for _, rawObj := range objects {
			om, _ := rawObj.(map[string]any)
			objType, objName := firstNonEmptyStr(om, "objectType", "type", "objtype", "OBJTYPE"), firstNonEmptyStr(om, "objectName", "name", "objname", "OBJNAME")
			for _, f := range extractRawFindingList(om) {
				if fm, _ := f.(map[string]any); fm != nil {
					cp := cloneObject(fm)
					setIf(cp, firstNonEmptyStr(cp, "objectType", "type", "objtype", "OBJTYPE") == "" && objType != "", "objectType", objType)
					setIf(cp, firstNonEmptyStr(cp, "objectName", "name", "objname", "OBJNAME") == "" && objName != "", "objectName", objName)
					combined = append(combined, cp)
				}
			}
		}
		if len(combined) > 0 {
			return combined
		}
	}
	if data, ok := m["data"].(map[string]any); ok && data != nil {
		return extractRawFindingList(data)
	}
	dataArr, _ := m["data"].([]any)
	return dataArr
}
func normalizeSingleATCFinding(m map[string]any, fallbackType, fallbackName string) ATCFinding {
	priority := ATCPriorityP3
	for _, key := range []string{"priority", "prio", "severity", "kind", "KIND", "PRIO", "PRIORITY"} {
		if p, ok := ParseATCPriority(m[key]); ok {
			priority = p
			break
		}
	}
	norm := abap.NormalizeObjectTarget(
		cmp.Or(NormalizeATCObjectType(firstNonEmptyStr(m, "objectType", "objType", "objtype", "OBJTYPE", "type", "subObjectType")), fallbackType),
		cmp.Or(strings.ToUpper(firstNonEmptyStr(m, "objectName", "objName", "objname", "OBJNAME", "name")), fallbackName),
		strings.ToUpper(firstNonEmptyStr(m, "include", "includeName", "sobjname", "SOBJNAME", "subObjectName", "program")),
	)
	objType, objName, include := NormalizeATCObjectType(norm.ObjectType), norm.ObjectName, norm.Include
	if objType == "" && objName != "" {
		objType = "PROG"
	}
	line, col := max(0, firstATCInt(m, "line", "lineNumber", "LINE", "row")), max(0, firstATCInt(m, "column", "col", "COLUMN", "COL"))
	checkTitle := cmp.Or(firstNonEmptyStr(m, "checkTitle", "check_title", "checkName", "test", "TEST", "title", "category", "code", "CODE", "checkId", "messageId"), "ATC Finding")
	message := cmp.Or(firstNonEmptyStr(m, "message", "messageTitle", "messageText", "text", "TEXT", "description", "detail"), checkTitle)
	pragma, pseudo := firstNonEmptyStr(m, "pragma", "PRAGMA", "suppressionPragma"), firstNonEmptyStr(m, "pseudoComment", "pseudo_comment", "pcom", "PCOM", "ecCode", "ec")
	if pragma == "" && strings.HasPrefix(strings.TrimSpace(pseudo), "##") {
		pragma, pseudo = strings.TrimSpace(pseudo), ""
	}
	return ATCFinding{priority, checkTitle, message, objType, objName, include, line, col, BuildATCObjectSapURI(objType, objName, include, line), pragma, pseudo, atcBoolField(m, "suppressible", "canSuppress", "exemptible") || pragma != "" || pseudo != ""}
}
func firstATCInt(m map[string]any, keys ...string) int {
	for _, k := range keys {
		if v, ok := m[k].(float64); ok {
			return int(v)
		}
		if n, ok := parseExactInt(m[k]); ok {
			return n
		}
	}
	return 0
}
func atcBoolField(m map[string]any, keys ...string) bool {
	for _, k := range keys {
		if b, ok := m[k].(bool); ok && b {
			return true
		}
		if s, ok := m[k].(string); ok && slices.Contains([]string{"X", "TRUE", "1", "YES"}, upperTrim(s)) {
			return true
		}
	}
	return false
}
func (a *API) ListATCVariants(ctx context.Context) (any, error) {
	if a == nil {
		return nil, errors.New("SAP API client is not configured")
	}
	return a.Request(ctx, "GET", "/api/ide/atc/variants", nil, nil, false)
}
func (a *API) RunATCCheck(ctx context.Context, scope ATCScope, checkVariant string) (any, error) {
	if a == nil {
		return nil, errors.New("SAP API client is not configured")
	}
	payload := Object{"scopeKind": scope.Kind}
	switch scope.Kind {
	case ATCScopeObject:
		payload["objectType"], payload["objectName"] = NormalizeATCObjectType(scope.ObjectType), upperTrim(scope.ObjectName)
	case ATCScopePackage:
		payload["package"] = upperTrim(scope.Package)
	case ATCScopeTransport:
		payload["trkorr"] = upperTrim(scope.Trkorr)
	default:
		return nil, fmt.Errorf("unsupported ATC scope kind %q", scope.Kind)
	}
	setNonEmpty(payload, "checkVariant", strings.TrimSpace(checkVariant))
	return a.Request(ctx, "POST", "/api/ide/atc/check", payload, nil, false)
}
