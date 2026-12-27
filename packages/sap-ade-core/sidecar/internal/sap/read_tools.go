package sap

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"

	"sap-ade-sidecar/internal/domain/abap"
)

const (
	maxTableResponseBytes        = 512 << 10
	defaultWhereUsedContextLines = 3
	repositoryLimit              = 1000
	repositoryTextBudget         = 400 * time.Millisecond
	unitZeroMethodsWarning       = "ABAP Unit reported testsFound=true, but 0 test methods were executed; result forced to passed=false."
	unitZeroMethodsMessage       = "Test classes were found (testsFound=true), but 0 test methods executed, so the run is NOT considered passed (passed=false). Verify that the class and its CCAU testclasses include are active (for example via sap_activate), test methods declare FOR TESTING, and RISK LEVEL / DURATION / runMode allow execution."
	unitCCAUInactiveWarning      = "CCAU (testclasses) include is inactive; unit test results may be incomplete or skipped."
	unitCCAUInactiveMessage      = "The class testclasses include (CCAU) appears inactive. Activate the class/CCAU (for example via sap_activate) before re-running sap_run_unit_tests."
)

var (
	unitZeroMethodsRetryDelay = 250 * time.Millisecond
	reUnitSummaryLine         = regexp.MustCompile(`(?i)^\s*(\d+)\s+(?:метод\p{L}*|methods?(?:\(s\))?)\s*,\s*(\d+)\s+(?:падени\p{L}*|ошиб\p{L}*|failures?(?:\(s\))?|errors?(?:\(s\))?)\s*$`)
	reUnitMethodLine          = regexp.MustCompile(`(?i)^\s*([A-Za-z0-9_/$]+)=>([A-Za-z0-9_~/$]+)\s*:\s*(OK|PASS|PASSED|SUCCESS|FAIL|FAILED|ERROR|ABORT|FATAL|ASSERTION_FAILED|SKIP|SKIPPED|IGNORED)\b(.*)$`)
	reUnitClassLevelLine      = regexp.MustCompile(`(?i)^\s*([A-Za-z0-9_/$]+)=>\s*:\s*(ABORT|FATAL|ERROR|FAIL|FAILED|WARNING)\b(.*)$`)
	tableErrorCode            = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]{0,63}$`)
	whereUsedMethodDeclRe     = regexp.MustCompile(`(?i)^\s*METHOD\s+((?:/[A-Za-z0-9_]+/)?[A-Za-z_][A-Za-z0-9_~]*)\s*\.`)
	whereUsedSuffixPart       = map[string]string{"CCAU": "testclasses", "CCDEF": "locals_def", "CCIMP": "locals_imp", "CCMAC": "macros", "CU": "public", "CO": "protected", "CI": "private", "CP": "main", "IP": "interface", "IU": "interface"}
	repositoryName            = regexp.MustCompile(`^(?:/[A-Z0-9_]+/)?[A-Z0-9_$]+$`)
	repositoryRows            = staticSchema(arraySchema(objS("name:s1,type:s1,description:s,devclass:s")))
	repositoryTDEVCResponse   = staticSchema(objS("name=TDEVC,rows:a", Object{"rows": arraySchema(objS("DEVCLASS:s1"))}))
	repositoryTADIRResponse   = staticSchema(objS("name=TADIR,rows:a", Object{"rows": arraySchema(objS("OBJECT:s1,OBJ_NAME:s1"))}))
	repositoryTextSources     = map[string]repositoryTextSource{
		"DEVC": {"TDEVCT", "DEVCLASS", "SPRAS", "CTEXT", false}, "FUNC": {"TFTIT", "FUNCNAME", "SPRAS", "STEXT", false},
		"FUGR": {"TLIBT", "AREA", "SPRAS", "AREAT", false}, "CLAS": {"SEOCLASSTX", "CLSNAME", "LANGU", "DESCRIPT", false},
		"INTF": {"SEOCLASSTX", "CLSNAME", "LANGU", "DESCRIPT", false}, "TABL": {"DD02T", "TABNAME", "DDLANGUAGE", "DDTEXT", true},
		"VIEW": {"DD25T", "VIEWNAME", "DDLANGUAGE", "DDTEXT", true}, "ENQU": {"DD25T", "VIEWNAME", "DDLANGUAGE", "DDTEXT", true},
		"DTEL": {"DD04T", "ROLLNAME", "DDLANGUAGE", "DDTEXT", true}, "DOMA": {"DD01T", "DOMNAME", "DDLANGUAGE", "DDTEXT", true},
		"TTYP": {"DD40T", "TYPENAME", "DDLANGUAGE", "DDTEXT", true}, "SHLP": {"DD30T", "SHLPNAME", "DDLANGUAGE", "DDTEXT", true},
		"TRAN": {"TSTCT", "TCODE", "SPRSL", "TTEXT", false}, "MSAG": {"T100T", "ARBGB", "SPRSL", "STEXT", false},
	}
)

type (
	repositoryTextSource struct {
		table, name, language, text string
		activeDDIC                  bool
	}
	tableFields       []string
	definitionRequest struct {
		ObjectType string `json:"objectType,omitempty"`
		ObjectName string `json:"objectName,omitempty"`
		Symbol     string `json:"symbol,omitempty"`
		LineText   string `json:"lineText,omitempty"`
	}
	tableDataResponse struct {
		Name   string              `json:"name"`
		Fields []string            `json:"fields"`
		Rows   []map[string]string `json:"rows"`
	}
	overviewMember struct {
		Name          string  `json:"name"`
		Exposure      *string `json:"exposure,omitempty"`
		Kind          string  `json:"kind"`
		Static        bool    `json:"static"`
		Redefinition  bool    `json:"redefinition"`
		InterfaceName *string `json:"interfaceName,omitempty"`
		Description   *string `json:"description,omitempty"`
		Declaration   *string `json:"declaration,omitempty"`
	}
	overviewInterface struct {
		Name        string  `json:"name"`
		Description *string `json:"description,omitempty"`
	}
	overviewAlias struct {
		overviewInterface
		Target *string `json:"target,omitempty"`
	}
	overviewParameter struct {
		Method      string `json:"method"`
		Name        string `json:"name"`
		Description string `json:"description"`
	}
	classOverviewResponse struct {
		Name           string              `json:"name"`
		ObjectType     string              `json:"objectType"`
		Exists         *bool               `json:"exists,omitempty"`
		HasTestClasses *bool               `json:"hasTestClasses,omitempty"`
		Description    *string             `json:"description,omitempty"`
		PackageName    *string             `json:"packageName,omitempty"`
		Author         *string             `json:"author,omitempty"`
		CreatedOn      *string             `json:"createdOn,omitempty"`
		Category       *string             `json:"category,omitempty"`
		Exposure       *string             `json:"exposure,omitempty"`
		Final          bool                `json:"final"`
		Abstract       bool                `json:"abstract"`
		SuperClass     *string             `json:"superClass,omitempty"`
		Interfaces     []overviewInterface `json:"interfaces"`
		Methods        []overviewMember    `json:"methods"`
		Attributes     []overviewMember    `json:"attributes"`
		Events         []overviewMember    `json:"events"`
		Types          []overviewMember    `json:"types"`
		Aliases        []overviewAlias     `json:"aliases"`
		Inactive       bool                `json:"inactive"`
		Parameters     []overviewParameter `json:"parameters"`
	}
)

func defaultLimit(value, fallback int) int { return cmp.Or(value, fallback) }
func (f *tableFields) UnmarshalJSON(data []byte) error {
	if len(data) > 0 && data[0] == '"' {
		var csv string
		if err := json.Unmarshal(data, &csv); err != nil {
			return err
		}
		*f = strings.Split(csv, ",")
		return nil
	}
	return json.Unmarshal(data, (*[]string)(f))
}

func (a *API) outline(ctx context.Context, in Input) (any, error) {
	name := strings.ToUpper(in.Name)
	raw, err := a.Request(ctx, "GET", "/api/ide/outline/CLASS/"+url.PathEscape(name), nil, nil, false)
	if err != nil {
		if sapObjectAbsent(err) {
			objType, _ := abap.NormalizeTADIRType(in.Type)
			return Object{"objectType": cmp.Or(objType, "CLAS"), "objectName": name, "exists": false, "status": "NOT_FOUND", "message": nil, "info": nil, "methods": []any{}, "attributes": []any{}, "events": []any{}, "types": []any{}, "interfaces": []any{}, "aliases": []any{}, "methodCount": nil, "attributeCount": nil, "eventCount": nil, "typeCount": nil, "interfaceCount": nil, "aliasCount": nil}, nil
		}
		return nil, err
	}
	res, ok := raw.(Object)
	if !ok || str(res, "objectName") != name || str(res, "status") == "" || boolean(res, "exists") && ((in.Type == "CLASS" && str(res, "objectType") != "CLAS") || (in.Type == "INTERFACE" && str(res, "objectType") != "INTF")) {
		return nil, problem("INVALID_RESPONSE", "Outline response does not match the requested object")
	}
	return res, nil
}
func (a *API) classOverview(ctx context.Context, in Input) (any, error) {
	name := strings.ToUpper(in.Name)
	res, err := requestDTO[classOverviewResponse](ctx, a, "GET", "/api/ide/class/"+url.PathEscape(name)+"/overview", nil, false, maxResponseBytes)
	if err != nil {
		if sapObjectAbsent(err) {
			return classOverviewResponse{Name: name, Exists: ptr(false), Interfaces: []overviewInterface{}, Methods: []overviewMember{}, Attributes: []overviewMember{}, Events: []overviewMember{}, Types: []overviewMember{}, Aliases: []overviewAlias{}, Parameters: []overviewParameter{}}, nil
		}
		return nil, err
	}
	if res.Name != name || res.ObjectType == "" {
		return nil, problem("INVALID_RESPONSE", "Class overview response does not match the requested object")
	}
	if res.Exists == nil {
		res.Exists = ptr(true)
	}
	return res, nil
}
func (a *API) definition(ctx context.Context, in definitionRequest) (any, error) {
	if strings.TrimSpace(in.Symbol) == "" && strings.TrimSpace(in.LineText) == "" {
		return nil, problem("INVALID_ARGUMENTS", "Supply a symbol or source line")
	}
	raw, err := a.Request(ctx, "POST", "/api/ide/definition", in, nil, false)
	if err != nil {
		return nil, err
	}
	if res, ok := raw.(Object); ok && str(res, "targetType") != "" && str(res, "targetName") != "" {
		return res, nil
	}
	return nil, problem("INVALID_RESPONSE", "Definition response is missing the target")
}
func (a *API) sourceSearch(ctx context.Context, in Input) (any, error) {
	if strings.TrimSpace(in.Query) == "" {
		return nil, problem("INVALID_ARGUMENTS", "Supply a nonblank source query")
	}
	for i, name := range in.Packages {
		in.Packages[i] = strings.ToUpper(name)
	}
	limit := defaultLimit(in.MaxResults, 200)
	raw, err := a.Request(ctx, "POST", "/api/ide/search/source", Object{"query": in.Query, "packages": in.Packages, "regex": in.Regex, "maxResults": limit}, nil, false)
	if err != nil {
		return nil, err
	}
	res, ok := raw.(Object)
	matches, okM := res["matches"].([]any)
	_, okS := res["skippedObjects"].([]any)
	if !ok || !okM || !okS || len(matches) > limit {
		return nil, problem("INVALID_RESPONSE", "Source search response is incomplete or exceeds the requested result limit")
	}
	return res, nil
}
func (a *API) whereUsed(ctx context.Context, in Input) (any, error) {
	name, limit, ctxLines := strings.ToUpper(in.Name), defaultLimit(in.MaxResults, 50), defaultLimit(in.ContextLines, defaultWhereUsedContextLines)
	q := url.Values{"max": {strconv.Itoa(limit)}, "context": {strconv.Itoa(ctxLines)}}
	if t := strings.TrimSpace(in.Type); t != "" {
		norm, ok := abap.NormalizeTADIRType(t)
		q.Set("type", condStr(ok, norm, strings.ToUpper(t)))
	}
	raw, err := a.Request(ctx, "GET", "/api/ide/where-used/"+url.PathEscape(name)+"?"+q.Encode(), nil, nil, false)
	if err != nil {
		return nil, err
	}
	res, ok := raw.(Object)
	hits, okH := res["hits"].([]any)
	if !ok || !okH || str(res, "objectName") != name || len(hits) > limit {
		return nil, problem("INVALID_RESPONSE", "Where-used response does not match the requested object or result limit")
	}
	for _, item := range hits {
		hit, ok := item.(Object)
		if !ok {
			continue
		}
		cand := cmp.Or(strings.TrimSpace(str(hit, "objectName")), strings.TrimSpace(str(hit, "include")))
		norm := abap.NormalizeObjectTarget(str(hit, "objectType"), cand, str(hit, "include"))
		setNonEmpty(hit, "objectName", cmp.Or(norm.ObjectName, str(hit, "objectName")))
		setNonEmpty(hit, "objectType", cmp.Or(norm.ObjectType, str(hit, "objectType")))
		setIf(hit, strings.TrimSpace(str(hit, "include")) == "" && norm.Include != "", "include", norm.Include)
		if sErr := str(hit, "sourceReadError"); sErr != "" {
			hit["sourceReadError"] = a.sanitize(sErr)
		}
		parsed := abap.ParseProgramIncludeName(str(hit, "include"))
		if !parsed.IsInclude {
			parsed = abap.ParseProgramIncludeName(cand)
		}
		if !parsed.IsInclude || parsed.Suffix == "" {
			continue
		}
		if part, ok := whereUsedSuffixPart[parsed.Suffix]; ok {
			hit["classPart"] = part
		} else if strings.HasPrefix(parsed.Suffix, "CM") {
			hit["classPart"] = "method"
			meth := ""
			for _, snRaw := range list(hit, "snippets") {
				sn, _ := snRaw.(Object)
				for line := range strings.SplitSeq(str(sn, "snippet")+"\n"+str(sn, "matchLine"), "\n") {
					if m := whereUsedMethodDeclRe.FindStringSubmatch(line); len(m) == 2 {
						meth = strings.ToUpper(m[1])
						break
					}
				}
				if meth != "" {
					break
				}
			}
			hit["methodName"] = cmp.Or(meth, parsed.Suffix)
		}
	}
	return res, nil
}
func (a *API) tableDefinition(ctx context.Context, name string) (any, error) {
	name = strings.ToUpper(name)
	raw, err := a.Request(ctx, "GET", "/api/ide/tables/"+url.PathEscape(name)+"/definition", nil, nil, false)
	if err != nil {
		return nil, err
	}
	if res, ok := raw.(Object); ok && str(res, "name") == name && res["fields"] != nil {
		return res, nil
	}
	return nil, problem("INVALID_RESPONSE", "Table definition response does not match the requested table")
}
func (a *API) tableData(ctx context.Context, in Input) (any, error) {
	table, limit := strings.ToUpper(in.Table), defaultLimit(in.MaxRows, 100)
	q := url.Values{"max": {strconv.Itoa(limit)}}
	if len(in.Fields) > 0 {
		if len(in.Fields) > 100 {
			return nil, problem("INVALID_ARGUMENTS", "Select at most 100 table fields")
		}
		for i := range in.Fields {
			in.Fields[i] = upperTrim(in.Fields[i])
			if len(in.Fields[i]) > 30 {
				return nil, problem("INVALID_ARGUMENTS", "SAP table field names are limited to 30 characters")
			}
		}
		q.Set("fields", strings.Join(in.Fields, ","))
	}
	if in.Where != "" {
		prepared, _, err := abap.PrepareRFCWhere(in.Where)
		if err != nil {
			var we *abap.RFCWhereError
			if errors.As(err, &we) {
				d := Object{"mutationMayHaveOccurred": false}
				setIf(d, we.TokenBytes > 0, "tokenBytes", we.TokenBytes)
				setIf(d, we.LimitBytes > 0, "limitBytes", we.LimitBytes)
				return nil, problem(we.Code, we.Message, d)
			}
			return nil, problem("INVALID_WHERE", err.Error(), Object{"mutationMayHaveOccurred": false})
		}
		if prepared != "" {
			q.Set("where", prepared)
		}
	}
	res, err := requestDTO[tableDataResponse](ctx, a, "GET", "/api/ide/tables/"+url.PathEscape(table)+"/data?"+q.Encode(), nil, false, maxTableResponseBytes)
	if err != nil {
		return nil, err
	}
	if res.Name != table || res.Fields == nil || res.Rows == nil || len(res.Rows) > limit {
		return nil, problem("INVALID_RESPONSE", "Table data response does not match the requested table or row limit")
	}
	cols := make(map[string]bool, len(res.Fields))
	for _, f := range res.Fields {
		if len(in.Fields) > 0 && !slices.Contains(in.Fields, f) {
			return nil, problem("INVALID_RESPONSE", "Table data response contains an unrequested field")
		}
		cols[f] = true
	}
	for _, f := range in.Fields {
		if !cols[f] {
			return nil, problem("INVALID_RESPONSE", "Table data response is missing a requested field")
		}
	}
	for _, row := range res.Rows {
		for f, v := range row {
			if !cols[f] {
				return nil, problem("INVALID_RESPONSE", "Table data row contains an undeclared field")
			}
			row[f] = a.redactCredentials(v)
		}
	}
	return res, nil
}
func (a *API) tableReadHTTPError(status int, body Object) error {
	details := Object{"status": status, "mutationMayHaveOccurred": false}
	for _, pair := range [][2]string{{"code", "backendCode"}, {"rfcKey", "rfcKey"}} {
		if code := str(body, pair[0]); tableErrorCode.MatchString(code) && a.redactCredentials(code) == code {
			details[pair[1]] = code
		}
	}
	isWhereErr := status == http.StatusBadRequest && (slices.ContainsFunc([]string{"backendCode", "rfcKey"}, func(k string) bool {
		return slices.Contains([]string{"DATA_BUFFER_EXCEEDED", "OPTION_NOT_VALID", "INVALID_FILTER", "INVALID_WHERE", "WHERE_SYNTAX_ERROR"}, strings.ToUpper(str(details, k)))
	}) || slices.ContainsFunc([]string{"detail", "message", "error"}, func(f string) bool {
		low := strings.ToLower(str(body, f))
		return slices.ContainsFunc([]string{"data_buffer_exceeded", "option_not_valid", "where clause", "where syntax"}, func(tok string) bool { return strings.Contains(low, tok) })
	}))
	st := httpStatus(status)
	if isWhereErr {
		return problem("HTTP_"+st, "SAP table read returned HTTP "+st+". Check the field names and WHERE clause. Each RFC_READ_TABLE token or literal must fit within 72 characters", details)
	}
	if detail := firstNonEmptyStr(body, "detail", "message", "error"); detail != "" {
		safe := a.sanitize(detail)
		details["detail"] = safe
		return problem("HTTP_"+st, "SAP table read returned HTTP "+st+": "+safe, details)
	}
	return problem("HTTP_"+st, "SAP table read returned HTTP "+st+". Check the table name and SAP read permissions", details)
}
func (a *API) runUnitTests(ctx context.Context, in Input) (any, error) {
	kind, ok := abap.NormalizeUnitTestType(in.Type)
	if !ok {
		return nil, problem("INVALID_TARGET", "Unsupported ABAP Unit target type")
	}
	name, mode := strings.ToUpper(in.Name), cmp.Or(strings.ToUpper(in.RunMode), "A")
	var body any
	if in.RunMode != "" {
		body = Object{"runMode": mode}
	}
	path := "/api/ide/unit/" + url.PathEscape(kind) + "/" + url.PathEscape(name)
	isIntField := func(v any, nonNeg bool) bool {
		if v == nil {
			return true
		}
		f, ok := v.(float64)
		return ok && f == float64(int(f)) && (!nonNeg || f >= 0)
	}
	fetch := func() (Object, *bool, int, error) {
		raw, err := a.Request(ctx, "POST", path, body, nil, false)
		if err != nil {
			return nil, nil, 0, err
		}
		res, ok := raw.(Object)
		_, okTF := res["testsFound"].(bool)
		fc, okFC := res["failureCount"].(float64)
		det, okD := res["details"].([]any)
		_, hasPassed := res["passed"]
		_, hasStatus := res["status"]
		var passed *bool
		if p, okP := res["passed"].(bool); okP {
			passed = &p
		} else if res["passed"] != nil {
			ok = false
		}
		if !ok || !okTF || !okFC || !okD || !hasPassed || !hasStatus || !isIntField(fc, true) || !isIntField(res["status"], false) || !isIntField(res["executedMethods"], true) || str(res, "type") != kind || str(res, "name") != name || str(res, "runMode") != mode || det == nil {
			return nil, nil, 0, problem("INVALID_RESPONSE", "ABAP Unit response does not match the requested object or verdict contract")
		}
		return res, passed, int(fc), nil
	}
	zeroExec := func(res Object) bool {
		hasSummary, summaryTotal := false, 0
		for _, s := range extractStringSlice(res["details"]) {
			line := strings.TrimSpace(s)
			if line == "" {
				continue
			}
			if reUnitMethodLine.MatchString(line) {
				return false
			}
			if sm := reUnitSummaryLine.FindStringSubmatch(line); len(sm) == 3 {
				if total, err := strconv.Atoi(sm[1]); err == nil {
					summaryTotal, hasSummary = total, true
				}
			}
		}
		if em, ok := res["executedMethods"].(float64); ok {
			return int(em) == 0
		}
		return hasSummary && summaryTotal == 0
	}
	appendDiag := func(res Object, key, diag string) {
		if cur := strings.TrimSpace(str(res, key)); cur == "" {
			res[key] = diag
		} else if !strings.Contains(cur, diag) {
			res[key] = cur + " " + diag
		}
	}
	hasAbortOrFailure := func(res Object, failureCount int) bool {
		if failureCount > 0 {
			return true
		}
		for _, s := range extractStringSlice(res["details"]) {
			line := strings.TrimSpace(s)
			if line == "" {
				continue
			}
			if reUnitClassLevelLine.MatchString(line) {
				return true
			}
			if sm := reUnitSummaryLine.FindStringSubmatch(line); len(sm) == 3 {
				if failed, err := strconv.Atoi(sm[2]); err == nil && failed > 0 {
					return true
				}
			}
		}
		return false
	}
	res, passed, fc, err := fetch()
	if err != nil {
		return nil, err
	}
	if boolean(res, "testsFound") && passed != nil && *passed && fc == 0 && !hasAbortOrFailure(res, fc) && zeroExec(res) {
		if err := waitRetry(ctx, unitZeroMethodsRetryDelay); err != nil {
			return nil, err
		}
		if res, _, fc, err = fetch(); err != nil {
			return nil, err
		}
	}
	if boolean(res, "testsFound") && !hasAbortOrFailure(res, fc) && zeroExec(res) {
		res["passed"] = false
		appendDiag(res, "warning", unitZeroMethodsWarning)
		appendDiag(res, "message", unitZeroMethodsMessage)
		setIf(res, res["testClassesStatus"] == nil, "testClassesStatus", "INACTIVE_OR_UNEXECUTABLE")
	}
	if kind == "CLASS" {
		tcAct, hasAct := res["testClassesActive"].(bool)
		inactive := (hasAct && !tcAct) || strings.EqualFold(strings.TrimSpace(str(res, "testClassesStatus")), "INACTIVE") ||
			slices.ContainsFunc(extractStringSlice(res["details"]), func(raw string) bool {
				low := lowerTrim(raw)
				return (strings.Contains(low, "ccau") || strings.Contains(low, "testclass")) &&
					(strings.Contains(low, "inactive") || strings.Contains(low, "not active") || strings.Contains(low, "неактив") || strings.Contains(low, "не актив"))
			})
		if inactive {
			setIf(res, res["testClassesActive"] == nil, "testClassesActive", false)
			setIf(res, res["testClassesStatus"] == nil, "testClassesStatus", "INACTIVE")
			appendDiag(res, "warning", unitCCAUInactiveWarning)
			appendDiag(res, "message", unitCCAUInactiveMessage)
		}
	}
	return res, nil
}

func (a *API) SearchObjects(ctx context.Context, query, kind string, limit int) (Object, error) {
	if query == "" || strings.IndexFunc(query, unicode.IsControl) >= 0 {
		return nil, problem("INVALID_ARGUMENTS", "Enter an SAP object name or mask")
	}
	return a.searchObjects(ctx, query, kind, defaultLimit(limit, defaultClassSearchLimit), repositoryRows)
}
func boundedRepository(items []any) Object {
	count := min(len(items), repositoryLimit)
	return Object{"objects": items[:count], "count": count, "limitReached": len(items) > count}
}
func (a *API) repositoryTable(ctx context.Context, table, where, fields string, schema *compiledSchema) ([]any, error) {
	res, err := a.tableQuery(ctx, table, fields, where, repositoryLimit+1, schema)
	if err != nil {
		return nil, err
	}
	return list(res, "rows"), nil
}
func (a *API) RepositoryChildren(ctx context.Context, kind, name string) (Object, error) {
	if (name == "" && kind != "") || (name != "" && !repositoryName.MatchString(name)) {
		return nil, problem("INVALID_ARGUMENTS", "Select a package or function group")
	}
	if kind == "FUGR" {
		path := "/api/ide/function-groups/modules?" + url.Values{"name": {name}}.Encode()
		data, err := a.Request(ctx, "GET", path, nil, nil, false)
		if err = cmp.Or(err, a.validateResponse(ctx, "GET", path, data, repositoryRows)); err != nil {
			return nil, err
		}
		return boundedRepository(data.([]any)), nil
	}
	var children []any
	inventoryCtx := ctx
	if name != "" {
		budgetCtx, cancel := context.WithTimeout(ctx, 2*a.Config.Timeout)
		defer cancel()
		children = a.packageChildren(budgetCtx, name)
		if err := notCancelled(ctx); err != nil {
			return nil, err
		}
		inventoryCtx = budgetCtx
		if children != nil {
			budget := a.Config.Timeout
			if deadline, ok := ctx.Deadline(); ok {
				budget = min(budget, time.Until(deadline)/2)
			}
			var stop context.CancelFunc
			inventoryCtx, stop = context.WithTimeout(budgetCtx, budget)
			defer stop()
		}
	}
	items, err := a.repositoryInventory(inventoryCtx, name, name != "" && children == nil)
	if cancelled := notCancelled(ctx); cancelled != nil {
		return nil, cancelled
	}
	if err != nil {
		if children == nil {
			if inventoryCtx.Err() == context.DeadlineExceeded {
				return nil, problem("NETWORK_ERROR", "SAP package inventory exceeded its HTTP time budget")
			}
			return nil, err
		}
		page := boundedRepository(children)
		page["limitReached"] = true
		return a.enrichRepositoryDescriptions(ctx, page)
	}
	page := boundedRepository(items)
	if children != nil {
		preferred := children[:min(len(children), repositoryLimit)]
		if slices.EqualFunc(preferred, list(page, "objects"), func(x, y any) bool {
			l, r := x.(Object), y.(Object)
			return l["type"] == r["type"] && l["name"] == r["name"]
		}) {
			page["objects"] = preferred
		}
	}
	return a.enrichRepositoryDescriptions(ctx, page)
}
func (a *API) packageChildren(ctx context.Context, name string) []any {
	path := "/api/ide/packages/" + url.PathEscape(name) + "/children"
	data, err := a.Request(ctx, "GET", path, nil, nil, false)
	if err != nil || a.validateResponse(ctx, "GET", path, data, repositoryRows) != nil {
		return nil
	}
	children := data.([]any)
	for _, item := range children {
		child := item.(Object)
		if str(child, "devclass") != name {
			return nil
		}
		child["description"] = a.redactCredentials(str(child, "description"))
	}
	return children
}
func (a *API) repositoryInventory(ctx context.Context, name string, parallelObjects bool) ([]any, error) {
	var objects []any
	var objectsErr error
	readObjects := func() {
		objects, objectsErr = a.repositoryTable(ctx, "TADIR", "PGMID = 'R3TR' AND DEVCLASS = '"+name+"' AND DELFLAG = '' AND OBJECT <> 'DEVC'", "OBJECT,OBJ_NAME", repositoryTADIRResponse)
	}
	var wg sync.WaitGroup
	if parallelObjects {
		var cancel context.CancelFunc
		ctx, cancel = context.WithCancel(ctx)
		wg.Go(readObjects)
		defer func() { cancel(); wg.Wait() }()
	}
	packages, err := a.repositoryTable(ctx, "TDEVC", "PARENTCL = '"+name+"'", "DEVCLASS", repositoryTDEVCResponse)
	if err != nil {
		return nil, err
	}
	items := make([]any, 0, len(packages))
	for _, row := range packages {
		items = append(items, Object{"name": str(row.(map[string]any), "DEVCLASS"), "type": "DEVC", "devclass": name, "description": ""})
	}
	if name != "" && len(items) <= repositoryLimit {
		if parallelObjects {
			wg.Wait()
		} else {
			readObjects()
		}
		if objectsErr != nil {
			return nil, objectsErr
		}
		for _, value := range objects {
			row := value.(map[string]any)
			items = append(items, Object{"name": str(row, "OBJ_NAME"), "type": str(row, "OBJECT"), "devclass": name, "description": ""})
		}
	}
	return items, nil
}
func (a *API) enrichRepositoryDescriptions(ctx context.Context, page Object) (Object, error) {
	groups, sources := map[repositoryTextSource]map[string][]Object{}, []repositoryTextSource(nil)
	for _, item := range list(page, "objects") {
		o := item.(Object)
		name, src := str(o, "name"), repositoryTextSources[str(o, "type")]
		if src.table == "" || str(o, "description") != "" || !repositoryName.MatchString(name) {
			continue
		}
		if groups[src] == nil {
			groups[src], sources = map[string][]Object{}, append(sources, src)
		}
		groups[src][name] = append(groups[src][name], o)
	}
	if len(sources) == 0 {
		return page, nil
	}
	budget := cmp.Or(max(0, a.Config.RepositoryTextBudget), repositoryTextBudget)
	if deadline, ok := ctx.Deadline(); ok {
		budget = min(budget, time.Until(deadline)/4)
	}
	textCtx, cancel := context.WithTimeout(ctx, budget)
	defer cancel()
	runBounded(textCtx, len(sources), max(1, cap(a.slots)), func(i int) {
		src, objects := sources[i], groups[sources[i]]
		names := make([]string, 0, len(objects))
		for name := range objects {
			names = append(names, name)
		}
		slices.Sort(names)
		for batch := range slices.Chunk(names, 25) {
			if textCtx.Err() != nil {
				return
			}
			where := condStr(src.activeDDIC, "AS4LOCAL = 'A' AND ", "") + src.language + " IN ('R', 'E') AND " + src.name + " IN ('" + strings.Join(batch, "', '") + "')"
			q := url.Values{"where": {where}, "fields": {src.name + "," + src.language + "," + src.text}, "max": {"100"}}
			res, err := requestDTO[tableDataResponse](textCtx, a, "GET", "/api/ide/tables/"+src.table+"/data?"+q.Encode(), nil, false, maxTableResponseBytes)
			if err != nil || res.Name != src.table || res.Rows == nil {
				return
			}
			preferred := map[string]string{}
			for _, row := range res.Rows {
				name, lang, desc := row[src.name], row[src.language], row[src.text]
				if slices.Contains(batch, name) && (lang == "R" || lang == "E") && strings.TrimSpace(desc) != "" && preferred[name] != "R" {
					preferred[name] = lang
					for _, o := range objects[name] {
						o["description"] = a.redactCredentials(desc)
					}
				}
			}
		}
	})
	if err := notCancelled(ctx); err != nil {
		return nil, err
	}
	return page, nil
}
