package sap

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"maps"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/google/jsonschema-go/jsonschema"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"sap-ade-sidecar/internal/abapoutline"
	"sap-ade-sidecar/internal/domain/abap"
)

const serverInstructions = "Read and preview before writing. Use sap_read_ddic and sap_preview_ddic for DDIC, and sap_preview_class_blocks for dependent changes in an existing class. Preserve original ETags, including each block's own ETag. FUNCTION writes save INACTIVE drafts; the other writes change ACTIVE objects. Mutations may partially complete: inspect the affected definitions/source and CTS after an uncertain result. Mutation tools are subject to the MCP host authorization policy."

var (
	emptyJSONObject           = json.RawMessage(`{}`)
	registeredResponseSchemas []*compiledSchema
	getToolCatalog            = sync.OnceValue(buildToolCatalog)
	objSKinds                 = map[string]Object{
		"": {"type": "string"}, "s": {"type": "string"}, "s1": {"type": "string", "minLength": 1},
		"b": {"type": "boolean"}, "n": {"type": "number"}, "i": {"type": "integer", "minimum": 0},
		"?s": {"type": []string{"string", "null"}}, "?a": {"type": []string{"array", "null"}}, "?o": {"type": []string{"object", "null"}},
		"a": {"type": "array", "items": Object{}}, "as": {"type": "array", "items": Object{"type": "string"}},
		"as1": {"type": "array", "items": Object{"type": "string"}, "minItems": 1},
		"h64": {"type": "string", "minLength": 64, "maxLength": 64, "pattern": "^[a-fA-F0-9]+$"},
	}
	occupancyEntrySchema     = objS("type:s,name:s,packageName:?s,supported:b,entries:a", Object{"entries": arraySchema(objS("trkorr:s,task:?s,owner:s,modifiable:b,part:?s"))})
	occupancyListResponse    = staticSchema(Object{"type": "array", "items": occupancyEntrySchema, "minItems": 1, "maxItems": 1})
	occupancyBatchResponse   = staticSchema(Object{"type": "array", "items": occupancyEntrySchema, "minItems": 1})
	activationResponse       = staticSchema(objS("status:s1,?errors:?a"))
	classSearchResponse      = staticSchema(arraySchema(objS("name:s1,type=CLAS,devclass:s,description:s")))
	sourceResponse           = staticSchema(objS("lines:as1,etag:s1"))
	sourcePutResponse        = staticSchema(objS("status:s,etag:s"))
	functionInactiveResponse = staticSchema(objS("function:s", Object{"function": objS("state=INACTIVE")}))
	classPartResponse        = staticSchema(objS("lines:as,etag:s1"))
	lockResponse             = staticSchema(objS("type:s,name:s,locked:b,owner:?s,own:b"))
	transportResponse        = staticSchema(objS("trkorr:s1,status:s,strkorr:?s"))
	ownTaskResponse          = staticSchema(objS("requestId:s1,taskId:s1,created:b"))
	syntaxResponse           = staticSchema(objS("subrc:n,status:s,checkedSource:s,errors:a,?warnings:a"))
	draftResponse            = staticSchema(objS("checked:b,?message:?s,errors:a"))
	deleteObjectTypeMap      = map[string]string{"CLASS": "CLASS", "CLAS": "CLASS", "REPORT": "REPORT", "PROG": "REPORT", "INCLUDE": "INCLUDE", "INCL": "INCLUDE", "INTF": "INTF", "INTERFACE": "INTF", "FUGR": "FUGR", "FUNCTION_GROUP": "FUGR", "DEVC": "DEVC", "PACKAGE": "DEVC"}
	sapToolTypeArgRules      = map[string]sapTypeArgRule{
		"sap_read_source": {"type", abap.NormalizeSourceType}, "sap_list_object_history": {"type", abap.NormalizeSourceType},
		"sap_read_history_source": {"type", abap.NormalizeSourceType}, "sap_check_source": {"type", abap.NormalizeSourceType},
		"sap_preview_write": {"type", abap.NormalizeSourceType}, "sap_write_source": {"type", abap.NormalizeSourceType},
		"sap_record_object": {"type", abap.NormalizeSourceType}, "sap_activate": {"type", abap.NormalizeSourceType},
		"sap_delete_object": {"type", func(r string) (string, bool) { v, ok := deleteObjectTypeMap[upperTrim(r)]; return v, ok }}, "sap_revert_source": {"type", abap.NormalizeSourceType},
		"sap_definition": {"objectType", abap.NormalizeSourceType}, "sap_outline": {"type", abap.NormalizeOutlineType},
		"sap_run_unit_tests": {"type", abap.NormalizeUnitTestType}, "sap_read_ddic": {"type", abap.NormalizeDDICType},
		"sap_preview_ddic": {"type", abap.NormalizeDDICType}, "sap_write_ddic": {"type", abap.NormalizeDDICType},
		"sap_delete_ddic": {"type", abap.NormalizeDDICType}, "sap_object_status": {"type", abap.NormalizeObjectStatusType},
		"sap_repository_children": {"type", abap.NormalizeRepositoryContainerType}, "sap_search_objects": {"type", abap.NormalizeTADIRType},
		"sap_where_used": {"type", abap.NormalizeTADIRType}, "sap_move_object_package": {"type", abap.NormalizeTADIRType},
	}
	sapToolArgAliases = map[string][][2]string{
		"sap_table_definition": {{"table", "name"}}, "sap_table_data": {{"name", "table"}},
		"sap_search_objects": {{"maxResults", "limit"}, {"max_results", "limit"}}, "sap_search_classes": {{"maxResults", "limit"}, {"max_results", "limit"}},
		"sap_source_search": {{"limit", "maxResults"}, {"max_results", "maxResults"}}, "sap_where_used": {{"limit", "maxResults"}, {"max_results", "maxResults"}},
	}
)

type (
	utf16Prop struct {
		key      string
		min, max int
	}
	compiledSchema struct {
		once     sync.Once
		raw      Object
		resolved *jsonschema.Resolved
	}
	toolExec         func(ctx context.Context, w *Workflow, in Input) (any, error)
	cachedToolSchema struct {
		parsed     *jsonschema.Schema
		knownProps map[string]struct{}
		utf16Props []utf16Prop
		once       sync.Once
		resolved   *jsonschema.Resolved
	}
	toolSpec struct {
		tool     *mcp.Tool
		schema   *cachedToolSchema
		mutation bool
		exec     toolExec
	}
	sapTypeArgRule struct {
		field     string
		normalize func(string) (string, bool)
	}
)

func stringSchema(min, max int, pattern string) Object {
	s := Object{"type": "string"}
	setIf(s, min > 0, "minLength", min)
	setIf(s, max > 0, "maxLength", max)
	setNonEmpty(s, "pattern", pattern)
	return s
}
func extractUTF16Props(properties Object) (props []utf16Prop) {
	for k, prop := range properties {
		if s, ok := prop.(Object); ok {
			mn, _ := s["minLength"].(int)
			mx, _ := s["maxLength"].(int)
			if mn > 0 || mx > 0 {
				props = append(props, utf16Prop{k, mn, mx})
			}
		}
	}
	return
}
func validateUTF16Lengths(args Object, props []utf16Prop) error {
	for _, p := range props {
		v, ok := args[p.key].(string)
		if !ok || (p.min <= 1 && len(v) >= p.min && (p.max == 0 || len(v) <= p.max)) {
			continue
		}
		if n := utf16CodeUnits(v); n < p.min || (p.max > 0 && n > p.max) {
			return problem("INVALID_ARGUMENTS", "Tool arguments do not match the input schema")
		}
	}
	return nil
}
func enum(values ...string) Object { return Object{"type": "string", "enum": values} }
func objectSchema(props Object, required ...string) Object {
	s := Object{"type": "object", "properties": props}
	setIf(s, len(required) > 0, "required", required)
	return s
}
func strictObject(props Object, required ...string) Object {
	s := objectSchema(props, required...)
	s["additionalProperties"] = false
	return s
}
func arraySchema(items Object) Object { return Object{"type": "array", "items": items} }
func nullable(kind string) Object     { return Object{"type": []string{kind, "null"}} }
func objS(spec string, extra ...Object) Object {
	props, req := Object{}, []string(nil)
	for field := range strings.SplitSeq(spec, ",") {
		if field = strings.TrimSpace(field); field == "" {
			continue
		}
		field, opt := strings.CutPrefix(field, "?")
		if k, val, isEnum := strings.Cut(field, "="); isEnum {
			props[k] = enum(strings.Split(val, "|")...)
		} else {
			k, kind, _ := strings.Cut(field, ":")
			if base, ok := objSKinds[kind]; ok {
				props[k] = base
			}
			field = k
		}
		if !opt {
			k, _, _ := strings.Cut(field, "=")
			req = append(req, k)
		}
	}
	for _, ex := range extra {
		maps.Copy(props, ex)
	}
	return objectSchema(props, req...)
}
func parseSchemaBytes(b []byte) *jsonschema.Schema {
	var s jsonschema.Schema
	if err := json.Unmarshal(b, &s); err != nil {
		panic(err)
	}
	return &s
}
func staticSchema(raw Object) *compiledSchema {
	cs := &compiledSchema{raw: raw}
	registeredResponseSchemas = append(registeredResponseSchemas, cs)
	return cs
}
func (c *compiledSchema) resolve() *jsonschema.Resolved {
	c.once.Do(func() {
		b, err := json.Marshal(c.raw)
		if err != nil {
			panic(err)
		}
		if c.resolved, err = parseSchemaBytes(b).Resolve(nil); err != nil {
			panic(err)
		}
	})
	return c.resolved
}
func (c *compiledSchema) validate(data any) error { return c.resolve().Validate(data) }
func validateResponse(data any, schema *compiledSchema) error {
	if err := schema.validate(data); err != nil {
		return problem("INVALID_RESPONSE", "Backend response does not match the required contract")
	}
	return nil
}
func str(m Object, k string) string   { v, _ := m[k].(string); return v }
func boolean(m Object, k string) bool { v, _ := m[k].(bool); return v }
func obj(m Object, k string) Object   { v, _ := m[k].(map[string]any); return v }
func list(m Object, k string) []any   { v, _ := m[k].([]any); return v }
func lines(m Object) []string {
	a := list(m, "lines")
	r := make([]string, len(a))
	for i, v := range a {
		r[i] = v.(string)
	}
	return r
}
func (cs *cachedToolSchema) validator() *jsonschema.Resolved {
	cs.once.Do(func() {
		var err error
		if cs.resolved, err = cs.parsed.Resolve(nil); err != nil {
			panic(err)
		}
	})
	return cs.resolved
}
func toolSchema(extra Object, required []string, target bool) Object {
	props := Object{}
	if target {
		props["type"], props["name"], props["method"], props["section"] = enum("REPORT", "INCLUDE", "CLASS", "INTERFACE", "FUNCTION"), stringSchema(1, 40, sourceNamePattern), stringSchema(1, 61, methodNamePattern), enum("public", "protected", "private")
		required = append([]string{"type", "name"}, required...)
	}
	maps.Copy(props, extra)
	return objectSchema(props, required...)
}
func withDesc(s Object, desc string) Object { s["description"] = desc; return s }
func enumCI(vals ...string) Object {
	all := make([]string, 0, len(vals)*2)
	for _, v := range vals {
		all = append(all, v, strings.ToLower(v))
	}
	return enum(all...)
}

func buildToolCatalog() []*toolSpec {
	wf := func(fn func(*Workflow, context.Context, Input) (any, error)) toolExec {
		return func(ctx context.Context, w *Workflow, in Input) (any, error) { return fn(w, ctx, in) }
	}
	apiFn := func(fn func(*API, context.Context, Input) (any, error)) toolExec {
		return func(ctx context.Context, w *Workflow, in Input) (any, error) { return fn(w.API, ctx, in) }
	}
	boundedArr := func(items Object, maxItems int) Object {
		return Object{"type": "array", "items": items, "minItems": 1, "maxItems": maxItems}
	}
	intLim := func(fb, maxVal int) Object {
		return Object{"type": "integer", "minimum": 1, "maximum": maxVal, "default": fb}
	}
	blkSchema := func(id string, vals Object, allowNull bool) Object {
		tag := stringSchema(66, 66, `^"[a-fA-F0-9]{64}"$`)
		setIf(tag, allowNull, "type", []string{"string", "null"})
		return arraySchema(strictObject(Object{id: vals, "lines": Object{"type": "array", "items": s0, "minItems": 1}, "expectedEtag": tag}, id, "lines", "expectedEtag"))
	}

	const (
		fieldPattern = `(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_]+`
		linePattern  = `^[^\x00-\x08\x0a-\x1f\x7f]*$`
		fmPattern    = `^[ZzYy][A-Za-z0-9_]*$`
	)
	transport, source := stringSchema(1, 20, `^[A-Za-z0-9]+$`), withDesc(stringSchema(1, 1_000_000, ""), "Complete replacement source, preserving METHOD/ENDMETHOD or FUNCTION/ENDFUNCTION wrappers")
	etag, searchLimit := withDesc(s1, "Exact quoted ETag from sap_read_source; new only for explicit creation"), intLim(defaultClassSearchLimit, maxClassSearchLimit)
	historyType, historyName := enum("REPORT", "INCLUDE", "CLASS", "INTERFACE", "FUNCTION"), stringSchema(1, 40, sourceNamePattern)
	partLines := arraySchema(stringSchema(0, 0, `^[^\r\n\x00]*$`))
	classParts := strictObject(Object{"locals_def": partLines, "locals_imp": partLines, "macros": partLines, "testclasses": partLines})
	writeSchema := toolSchema(Object{"source": source, "expectedEtag": etag, "transport": transport, "packageName": stringSchema(1, 30, ""), "description": stringSchema(0, 60, ""), "classParts": classParts, "syntaxClassParts": classParts}, []string{"source", "expectedEtag"}, true)
	ddicType, ddicName := enum("STRUCTURE", "DOMA", "DTEL", "TTYP", "TABL", "VIEW", "ENQU", "SHLP", "MSAG", "ENHO"), stringSchema(1, 30, `^[A-Za-z0-9_/]+$`)
	msagLang := Object{"type": "string", "minLength": 1, "maxLength": 1, "pattern": `^[A-Za-z0-9]$`, "default": "R", "description": "One-character SAP language key (default R)."}
	statusEnum := Object{"type": "string", "enum": []string{"D", "R", "N", "L"}, "default": "D"}
	ddicCompItem := Object{"kind": enum("dataElement", "builtIn", "structure", "tableType", "reference", "include"), "name": nullable("string"), "type": nullable("string"), "dataType": nullable("string"), "length": nullable("integer"), "decimals": nullable("integer"), "description": nullable("string"), "refTable": nullable("string"), "refField": nullable("string")}
	ddicSchema := strictObject(Object{
		"type": ddicType, "name": ddicName, "expectedEtag": stringSchema(1, 66, ""), "transport": transport, "packageName": stringSchema(1, 30, ""),
		"tables":     withDesc(cloneObject(ddicTablesSchema), "DDIF rows: DOMA={DD01V,DD07V?}, DTEL={DD04V}, TTYP={DD40V,DD42V?}, TABL={DD02V,DD03P,DD09L?}, VIEW={DD25V,DD26V,DD27P}, ENQU={DD25V,DD26E,DD27P}, SHLP={DD30V,DD32P}, MSAG={T100A,T100?}, ENHO={ENHO,ENH_BADI_IMPL_DATA}."),
		"components": withDesc(arraySchema(strictObject(ddicCompItem, "kind")), "INTTAB structure components (required for STRUCTURE)."), "description": stringSchema(0, 60, ""),
		"enhancementCategory": stringSchema(1, 1, "^[0-4]$"),
		"maintenanceDialog":   strictObject(Object{"functionGroup": stringSchema(1, 26, `^[A-Za-z][A-Za-z0-9_]{0,25}$`), "authorizationGroup": stringSchema(1, 4, "")}),
	}, "type", "name", "expectedEtag")
	part := enum("locals_def", "locals_imp", "macros", "testclasses")
	batchSchema := strictObject(Object{"name": stringSchema(1, 30, customerNamePattern), "transport": transport, "sections": blkSchema("section", enum("public", "protected", "private"), false), "methods": blkSchema("method", stringSchema(1, 61, methodNamePattern), false), "parts": blkSchema("part", part, true)}, "name", "transport")
	parityName, packageName, expectedEtag := stringSchema(1, 40, `^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_$<>=]+$`), stringSchema(1, 30, `^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_$]+$`), stringSchema(66, 66, `^"[a-fA-F0-9]{64}"$`)
	functionGroup, nsName, plainMethod, paramName := stringSchema(1, 26, `^[A-Za-z][A-Za-z0-9_]{0,25}$`), stringSchema(1, 30, `^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_]+$`), stringSchema(1, 30, `^[A-Za-z_][A-Za-z0-9_]{0,29}$`), stringSchema(1, 30, `^[A-Za-z][A-Za-z0-9_]{0,29}$`)
	methodParam := strictObject(Object{"name": paramName, "typeSpec": stringSchema(1, 132, `^[^\x00\r\n]*$`), "direction": enum("IMPORTING", "EXPORTING", "CHANGING", "RETURNING", "I", "E", "C", "R", "0", "1", "2", "3"), "description": stringSchema(0, 60, ""), "optional": bType, "byValue": bType, "defaultValue": stringSchema(0, 200, "")}, "name", "typeSpec")
	funcParam := strictObject(Object{"name": paramName, "type": stringSchema(1, 132, `^[A-Za-z0-9_/]+$`), "optional": bType}, "name", "type")
	structurePatch := strictObject(Object{"name": nsName, "expectedEtag": expectedEtag, "transport": transport, "description": stringSchema(0, 60, ""), "enhancementCategory": stringSchema(1, 1, `^[0-4]$`), "operations": arraySchema(strictObject(Object{"op": enumCI("ADD", "MODIFY", "REMOVE"), "name": stringSchema(0, 30, `^[A-Za-z0-9_]*$`), "include": stringSchema(0, 30, `^[A-Za-z0-9_/]*$`), "component": objectSchema(ddicCompItem, "kind"), "after": stringSchema(0, 40, `^[A-Za-z0-9_. /]*$`), "before": stringSchema(0, 40, `^[A-Za-z0-9_. /]*$`)}, "op"))}, "name", "expectedEtag", "operations")
	componentCreate := strictObject(Object{"name": nsName, "kind": enumCI("METHOD", "TYPE"), "component": stringSchema(1, 61, `^[A-Za-z_/][A-Za-z0-9_/~]{0,60}$`), "description": stringSchema(0, 60, ""), "visibility": stringSchema(0, 9, `^(?:PUBLIC|PROTECTED|PRIVATE|public|protected|private|[012])?$`), "typeSpec": stringSchema(0, 132, ""), "lines": partLines, "parameters": arraySchema(methodParam), "exceptions": arraySchema(paramName), "isStatic": bType, "isAbstract": bType, "isFinal": bType, "redefinition": bType, "transport": transport, "expectedEtag": expectedEtag}, "name", "kind", "component", "transport", "expectedEtag")
	fgReq := strictObject(Object{"functionGroup": functionGroup}, "functionGroup")

	defs := []struct {
		name, desc string
		schema     Object
		mutation   bool
		exec       toolExec
	}{
		{"sap_connection_info", "Show configured backend/system and adapter write flag without credentials.", toolSchema(Object{}, nil, false), false, func(_ context.Context, w *Workflow, _ Input) (any, error) { return w.ConnectionInfo(), nil }},
		{"sap_list_transports", "List transport requests/tasks of the authenticated SAP user or optional user filter.", toolSchema(Object{"status": statusEnum, "user": stringSchema(1, 40, `^(?:\*|@?me|[A-Za-z0-9_.@/-]{1,40})$`)}, nil, false), false, execListTransports},
		{"sap_get_transport", "Read a transport/task header and its normalized object inventory.", toolSchema(Object{"transport": transport, "withPackages": bType, "headerOnly": bType}, []string{"transport"}, false), false, func(ctx context.Context, w *Workflow, in Input) (any, error) {
			if in.HeaderOnly && !in.WithPackages {
				return w.GetTransportHeader(ctx, in.Transport)
			}
			return w.GetTransport(ctx, in.Transport, in.WithPackages)
		}},
		{"sap_workbench_tasks", "Read modifiable Workbench request and owned tasks from E070.", strictObject(Object{"transport": transport}, "transport"), false, func(ctx context.Context, w *Workflow, in Input) (any, error) {
			return w.WorkbenchTasks(ctx, in.Transport)
		}},
		{"sap_search_classes", "Find SAP classes by name pattern.", strictObject(Object{"query": s1, "limit": searchLimit}, "query"), false, func(ctx context.Context, w *Workflow, in Input) (any, error) {
			return w.API.SearchClasses(ctx, in.Query, in.Limit)
		}},
		{"sap_search_objects", "Search SAP repository by name/mask and optional 4-char type.", strictObject(Object{"query": stringSchema(1, 60, ""), "type": stringSchema(4, 4, `^[A-Z0-9]{4}$`), "limit": searchLimit}, "query"), false, func(ctx context.Context, w *Workflow, in Input) (any, error) {
			return w.API.SearchObjects(ctx, in.Query, in.Type, in.Limit)
		}},
		{"sap_repository_children", "List top-level packages or immediate children of a DEVC/FUGR.", strictObject(Object{"type": enum("DEVC", "FUGR"), "name": stringSchema(1, 30, `^[A-Z0-9_/$]+$`)}), false, func(ctx context.Context, w *Workflow, in Input) (any, error) {
			return w.API.RepositoryChildren(ctx, in.Type, in.Name)
		}},
		{"sap_read_source", "Read canonical SAP source and ETag.", toolSchema(Object{"state": enum("ACTIVE", "INACTIVE", "LATEST"), "symbol": stringSchema(1, 120, linePattern), "includeContext": bType, "contextNeighbors": Object{"type": "integer", "minimum": 0, "maximum": 3}}, nil, true), false, execReadSource},
		{"sap_list_object_history", "List transport release moments for a source object.", strictObject(Object{"type": historyType, "name": historyName, "offset": Object{"type": "integer", "minimum": 0, "maximum": 2147483647}, "limit": Object{"type": "integer", "minimum": 1, "maximum": 100}}, "type", "name"), false, func(ctx context.Context, w *Workflow, in Input) (any, error) {
			return w.API.ListObjectHistory(ctx, in.Target, in.Offset, in.Limit)
		}},
		{"sap_read_history_source", "Read historic source snapshot at an exact moment.", strictObject(Object{"type": historyType, "name": historyName, "at": stringSchema(14, 14, `^[0-9]{14}$`)}, "type", "name", "at"), false, func(ctx context.Context, w *Workflow, in Input) (any, error) {
			return w.API.ReadHistorySource(ctx, in.Target, in.At)
		}},
		{"sap_object_status", "Read editor locks and CTS occupancy for an object.", objectSchema(Object{"type": enum("REPORT", "INCLUDE", "CLASS", "INTERFACE", "FUNCTION", "STRUCTURE", "DOMA", "DTEL", "TTYP", "TABL", "VIEW", "ENQU", "SHLP", "ENHO", "FUGR", "DEVC", "MSAG"), "name": stringSchema(1, 40, `^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_$<>]+$`)}, "type", "name"), false, func(ctx context.Context, w *Workflow, in Input) (any, error) {
			return w.ObjectStatus(ctx, Target{Type: in.Type, Name: in.Name})
		}},
		{"sap_check_source", "Check a full source buffer or repository syntax.", toolSchema(Object{"source": source, "classParts": classParts}, nil, true), false, func(ctx context.Context, w *Workflow, in Input) (any, error) {
			return w.checkSource(ctx, in.Target, in.Source, in.ClassParts)
		}},
		{"sap_bridge_status", "Read installed SAP bridge capabilities.", toolSchema(Object{}, nil, false), false, func(ctx context.Context, w *Workflow, _ Input) (any, error) {
			return w.API.Request(ctx, "GET", "/api/ide/bridge/status", nil, nil, false)
		}},
		{"sap_preview_write", "Read-only preflight and diff for source write.", writeSchema, false, wf((*Workflow).PreviewWrite)},
		{"sap_write_source", "Write and verify customer ABAP source.", writeSchema, true, wf((*Workflow).WriteSource)},
		{"sap_read_ddic", "Read active DDIC object, MSAG or BADI_IMPL ENHO and ETag.", strictObject(Object{"type": ddicType, "name": ddicName}, "type", "name"), false, wf((*Workflow).ReadDDIC)},
		{"sap_read_message_class", "Read numbered short texts of an SAP message class.", strictObject(Object{"name": stringSchema(1, 20, `^[A-Za-z0-9_/]+$`), "language": msagLang}, "name"), false, func(ctx context.Context, w *Workflow, in Input) (any, error) {
			return w.API.ReadMessageClass(ctx, in.Name, in.Language)
		}},
		{"sap_preview_ddic", "Preview a full DDIC/MSAG/ENHO definition write.", ddicSchema, false, wf((*Workflow).PreviewDDIC)},
		{"sap_write_ddic", "Create or update and activate a customer DDIC/MSAG/ENHO object.", ddicSchema, true, wf((*Workflow).WriteDDIC)},
		{"sap_read_class_part", "Read a class-pool include part and its ETag.", strictObject(Object{"name": stringSchema(1, 30, `^[A-Za-z0-9_/]+$`), "part": part}, "name", "part"), false, func(ctx context.Context, w *Workflow, in Input) (any, error) {
			in.Type = "CLASS"
			return w.ReadClassPart(ctx, in)
		}},
		{"sap_preview_class_blocks", "Preview dependent class block edits.", batchSchema, false, wf((*Workflow).PreviewClassBlocks)},
		{"sap_write_class_blocks", "Write class sections, methods and pool parts atomically.", batchSchema, true, wf((*Workflow).WriteClassBlocks)},
		{"sap_create_transport", "Create a Workbench transport request.", toolSchema(Object{"text": stringSchema(1, 60, ""), "packageName": stringSchema(1, 30, "")}, []string{"text"}, false), true, wf((*Workflow).CreateTransport)},
		{"sap_create_transport_task", "Create an owned development task inside a Workbench request.", strictObject(Object{"transport": transport, "text": stringSchema(1, 60, "")}, "transport"), true, wf((*Workflow).CreateTransportTask)},
		{"sap_update_transport_description", "Update short description of an owned modifiable transport/task.", strictObject(Object{"transport": transport, "text": stringSchema(1, 60, ""), "updateTasks": bType}, "transport", "text"), true, wf((*Workflow).UpdateTransportDescription)},
		{"sap_read_package", "Read SAP package existence, parent and transport layer.", strictObject(Object{"packageName": stringSchema(1, 30, "")}, "packageName"), false, func(ctx context.Context, w *Workflow, in Input) (any, error) {
			return w.ReadPackage(ctx, in.PackageName)
		}},
		{"sap_create_package", "Create a transportable customer SAP package.", strictObject(Object{"packageName": stringSchema(1, 30, customerNamePattern), "description": stringSchema(1, 60, ""), "superPackage": stringSchema(0, 30, ""), "transport": transport, "transportLayer": stringSchema(1, 4, `^[A-Za-z0-9_]+$`)}, "packageName", "description", "transport", "transportLayer"), true, wf((*Workflow).CreatePackage)},
		{"sap_record_object", "Register a customer object in a modifiable Workbench request.", objectSchema(Object{"type": historyType, "name": historyName, "transport": transport}, "type", "name", "transport"), true, func(ctx context.Context, w *Workflow, in Input) (any, error) {
			in.Method, in.Section = "", ""
			return w.RecordObject(ctx, in)
		}},
		{"sap_activate", "Activate an existing customer source object.", objectSchema(Object{"type": historyType, "name": historyName, "expectedEtag": etag, "transport": transport}, "type", "name", "expectedEtag"), true, wf((*Workflow).Activate)},
		{"sap_run_unit_tests", "Run ABAP Unit on a class, report, or function group.", strictObject(Object{"type": enum("CLASS", "REPORT", "PROGRAM", "FUGR", "FUNCTION_GROUP"), "name": parityName, "runMode": stringSchema(1, 1, `^[A-Za-z]$`)}, "type", "name"), false, apiFn((*API).runUnitTests)},
		{"sap_table_definition", "Inspect field metadata for a SAP table or structure.", strictObject(Object{"name": packageName}, "name"), false, func(ctx context.Context, w *Workflow, in Input) (any, error) {
			return w.API.tableDefinition(ctx, in.Name)
		}},
		{"sap_table_data", "Read up to 500 SAP table rows with optional projection and WHERE.", strictObject(Object{"table": packageName, "where": stringSchema(1, 2048, linePattern), "maxRows": intLim(100, 500), "fields": Object{"anyOf": []Object{boundedArr(stringSchema(1, 30, "^"+fieldPattern+"$"), 100), stringSchema(1, 3100, "^ *"+fieldPattern+" *(, *"+fieldPattern+" *)*$")}}}, "table"), false, apiFn((*API).tableData)},
		{"sap_where_used", "Find SAP cross-references for an object name.", strictObject(Object{"name": parityName, "type": stringSchema(1, 30, `^[A-Za-z0-9_]+$`), "maxResults": intLim(50, 500), "contextLines": intLim(1, 20)}, "name"), false, apiFn((*API).whereUsed)},
		{"sap_definition", "Resolve an ABAP symbol or source line to its definition.", strictObject(Object{"objectType": enum("CLASS", "INTERFACE", "FUNCTION", "REPORT", "INCLUDE"), "objectName": parityName, "symbol": stringSchema(1, 120, linePattern), "lineText": stringSchema(1, 2048, linePattern)}), false, func(ctx context.Context, w *Workflow, in Input) (any, error) {
			return w.API.definition(ctx, in.definitionRequest)
		}},
		{"sap_source_search", "Search ABAP sources in specified packages.", strictObject(Object{"query": stringSchema(1, 512, `^[^\x00]*$`), "packages": boundedArr(packageName, 10), "regex": Object{"type": "boolean", "default": false}, "maxResults": intLim(200, 500)}, "query", "packages"), false, apiFn((*API).sourceSearch)},
		{"sap_outline", "Inspect class or interface components.", strictObject(Object{"name": packageName, "type": enum("CLASS", "INTERFACE")}, "name"), false, apiFn((*API).outline)},
		{"sap_class_overview", "Read class or interface properties, inheritance and components.", strictObject(Object{"name": packageName}, "name"), false, apiFn((*API).classOverview)},
		{"sap_read_editor_buffer", "Inspect SE37 recovery buffer of a customer function module.", strictObject(Object{"name": stringSchema(1, 30, fmPattern)}, "name"), false, func(ctx context.Context, w *Workflow, in Input) (any, error) {
			return w.API.readEditorBuffer(ctx, in.Name)
		}},
		{"sap_revert_source", "Discard an inactive draft of a customer function module.", strictObject(Object{"type": enum("FUNCTION"), "name": stringSchema(1, 30, fmPattern), "expectedEtag": expectedEtag}, "type", "name", "expectedEtag"), true, wf((*Workflow).RevertSource)},
		{"sap_read_function_group", "Read a customer function group's short text and package.", fgReq, false, wf((*Workflow).ReadFunctionGroup)},
		{"sap_check_new_fm_request", "Pre-check CTS holders of a function group UXX include.", fgReq, false, wf((*Workflow).CheckNewFMRequest)},
		{"sap_preview_structure_patch", "Preview add/modify/remove operations on an INTTAB structure.", structurePatch, false, wf((*Workflow).PreviewStructurePatch)},
		{"sap_patch_structure", "Apply add/modify/remove operations to an INTTAB structure.", structurePatch, true, wf((*Workflow).PatchStructure)},
		{"sap_write_class_texts", "Write class, interface, component and parameter texts.", strictObject(Object{"name": nsName, "description": stringSchema(0, 60, ""), "transport": transport, "confirmation": stringSchema(1, 60, ""), "components": arraySchema(strictObject(Object{"kind": enumCI("METHOD", "ATTRIBUTE", "TYPE", "EVENT"), "name": plainMethod, "description": stringSchema(1, 60, "")}, "name", "description")), "parameters": arraySchema(strictObject(Object{"method": plainMethod, "name": paramName, "description": stringSchema(1, 60, "")}, "method", "name", "description"))}, "name", "transport", "confirmation"), true, wf((*Workflow).WriteClassTexts)},
		{"sap_create_class_component", "Create a METHOD or TYPE component in a transportable class.", componentCreate, true, wf((*Workflow).CreateClassComponent)},
		{"sap_create_interface_component", "Create a METHOD or TYPE component in a transportable interface.", componentCreate, true, wf((*Workflow).CreateInterfaceComponent)},
		{"sap_move_method_visibility", "Move a class method between PUBLIC, PROTECTED and PRIVATE.", strictObject(Object{"name": nsName, "method": plainMethod, "visibility": stringSchema(1, 9, `^(?:PUBLIC|PROTECTED|PRIVATE|public|protected|private|[012])$`), "transport": transport, "expectedEtag": expectedEtag}, "name", "method", "visibility", "transport", "expectedEtag"), true, wf((*Workflow).MoveMethodVisibility)},
		{"sap_write_class_part", "Write one class-pool include (locals_def/locals_imp/macros/testclasses).", strictObject(Object{"name": nsName, "part": part, "lines": partLines, "transport": transport, "expectedEtag": expectedEtag}, "name", "part", "lines", "transport"), true, wf((*Workflow).WriteClassPart)},
		{"sap_delete_class_component", "Delete a method from a transportable class.", strictObject(Object{"name": nsName, "component": plainMethod, "transport": transport, "expectedEtag": expectedEtag}, "name", "component", "transport", "expectedEtag"), true, wf((*Workflow).DeleteClassComponent)},
		{"sap_create_function_group", "Create a customer function group.", strictObject(Object{"functionGroup": functionGroup, "shortText": stringSchema(1, 40, ""), "packageName": packageName, "transport": transport}, "functionGroup", "shortText", "packageName"), true, wf((*Workflow).CreateFunctionGroup)},
		{"sap_create_function_module", "Create an inactive function module in a customer function group.", strictObject(Object{"functionName": paramName, "functionGroup": functionGroup, "shortText": stringSchema(1, 60, ""), "remoteEnabled": bType, "transport": transport, "importing": arraySchema(funcParam), "exporting": arraySchema(funcParam), "changing": arraySchema(funcParam), "functionTables": arraySchema(funcParam), "exceptions": arraySchema(paramName)}, "functionName", "functionGroup", "shortText"), true, wf((*Workflow).CreateFunctionModule)},
		{"sap_delete_editor_buffer", "Delete the SE37 recovery buffer of a customer function module.", strictObject(Object{"name": paramName, "expectedEtag": expectedEtag}, "name", "expectedEtag"), true, wf((*Workflow).DeleteEditorBuffer)},
		{"sap_move_object_package", "Move a customer R3TR object to another package.", strictObject(Object{"type": stringSchema(4, 4, `^[A-Za-z0-9]{4}$`), "name": stringSchema(1, 40, `^(?:/[A-Za-z0-9_]+/)?[A-Za-z][A-Za-z0-9_/]*(?: +[A-Za-z0-9_/]+)*$`), "packageName": packageName, "transport": transport}, "type", "name", "packageName"), true, wf((*Workflow).MoveObjectPackage)},
		{"sap_install_bridge", "Install missing ZMCP_BRIDGE modules.", strictObject(Object{"transport": transport, "confirmation": stringSchema(1, 60, "")}, "transport", "confirmation"), true, wf((*Workflow).InstallBridge)},
		{"sap_delete_ddic", "Delete an active customer DDIC, MSAG or BADI_IMPL ENHO object.", strictObject(Object{"type": enumCI("STRUCTURE", "DOMA", "DTEL", "TTYP", "TABL", "VIEW", "ENQU", "SHLP", "MSAG", "ENHO"), "name": nsName, "expectedEtag": expectedEtag, "transport": transport}, "type", "name", "expectedEtag"), true, wf((*Workflow).DeleteDDIC)},
		{"sap_delete_object", "Delete a customer CLASS, REPORT, INCLUDE, INTF, FUGR or DEVC.", strictObject(Object{"type": enumCI("CLASS", "REPORT", "INCLUDE", "INTF", "INTERFACE", "FUGR", "FUNCTION_GROUP", "DEVC"), "name": stringSchema(1, 40, `^[A-Za-z][A-Za-z0-9_/]{0,39}$`), "transport": transport}, "type", "name"), true, deleteObjectLifecycle},
	}

	byJSON, specs := make(map[string]*cachedToolSchema, len(defs)), make([]*toolSpec, 0, len(defs))
	for _, d := range defs {
		b, err := json.Marshal(d.schema)
		if err != nil {
			panic(err)
		}
		cs := byJSON[string(b)]
		if cs == nil {
			props, _ := d.schema["properties"].(map[string]any)
			known := make(map[string]struct{}, len(props))
			for k := range props {
				known[k] = struct{}{}
			}
			cs = &cachedToolSchema{parsed: parseSchemaBytes(b), knownProps: known, utf16Props: extractUTF16Props(props)}
			byJSON[string(b)] = cs
		}
		specs = append(specs, &toolSpec{
			tool:   &mcp.Tool{Name: d.name, Description: d.desc, InputSchema: cs.parsed, Annotations: &mcp.ToolAnnotations{ReadOnlyHint: !d.mutation, DestructiveHint: ptr(d.mutation), IdempotentHint: !d.mutation, OpenWorldHint: ptr(true)}},
			schema: cs, mutation: d.mutation, exec: d.exec,
		})
	}
	return specs
}

func execListTransports(ctx context.Context, w *Workflow, in Input) (any, error) {
	q := url.Values{"status": {cmp.Or(in.Status, "D")}}
	if u := strings.TrimSpace(in.User); u != "" {
		if strings.EqualFold(u, "me") || strings.EqualFold(u, "@me") {
			if cur := upperTrim(w.API.Config.User); cur != "" {
				q.Set("user", cur)
			}
		} else {
			q.Set("user", strings.ToUpper(u))
		}
	}
	return w.API.Request(ctx, "GET", "/api/ide/transports?"+q.Encode(), nil, nil, false)
}
func execReadSource(ctx context.Context, w *Workflow, in Input) (any, error) {
	return runChecked(func() (any, error) {
		failIf(in.Symbol != "" && strings.TrimSpace(in.Symbol) == "", "INVALID_ARGUMENTS", "symbol must not be empty or whitespace-only")
		symbol, includeCtx := strings.TrimSpace(in.Symbol), (in.IncludeContext != nil && *in.IncludeContext) || (in.IncludeContext == nil && in.ContextNeighbors != nil && *in.ContextNeighbors > 0)
		if symbol == "" && !includeCtx {
			src := must(w.API.Source(ctx, in.Target, in.State))
			if src != nil {
				if norm, err := normalize(in.Target); err == nil {
					w.cache.rememberSourceETag(w.API.Config.System, norm, str(src, "etag"))
				}
			}
			return src, nil
		}
		normIn := must(normalize(in.Target))
		failIf(normIn.Section != "" || (symbol != "" && normIn.Method != ""), "INVALID_ARGUMENTS", "Do not combine section with symbol/includeContext or pass both symbol and method")
		effectiveSymbol := cmp.Or(symbol, normIn.Method)
		failIf(effectiveSymbol == "", "INVALID_ARGUMENTS", "includeContext requires symbol or method")
		fullTarget := Target{Type: normIn.Type, Name: normIn.Name}
		src := must(w.API.Source(ctx, fullTarget, in.State))
		failIf(src == nil, "INVALID_RESPONSE", "SAP returned an empty source response")
		w.cache.rememberSourceETag(w.API.Config.System, fullTarget, str(src, "etag"))
		lineStrs := extractStringSlice(src["lines"])
		failIf(len(lineStrs) == 0 && src["lines"] == nil, "INVALID_RESPONSE", "SAP returned an unexpected source")
		sliceRes, err := abapoutline.BuildSourceSlices(strings.Join(lineStrs, "\n"), abapoutline.Options{ObjectType: fullTarget.Type, ObjectName: fullTarget.Name}, abapoutline.SliceOptions{Symbol: effectiveSymbol, IncludeContext: includeCtx, ContextNeighbors: in.ContextNeighbors})
		if err != nil {
			return nil, problem("NOT_FOUND", err.Error())
		}
		out := cloneObject(src)
		out["symbol"], out["sliced"], out["startLine"], out["totalLines"], out["nextLine"], out["slices"], out["lines"] = sliceRes.Symbol, true, 1, sliceRes.TotalLines, nil, abapoutline.SliceRanges(sliceRes.Slices), sliceRes.Lines
		if sliceRes.ContextNeighbors != nil {
			out["contextNeighbors"] = *sliceRes.ContextNeighbors
		}
		return out, nil
	})
}

func NewServer(config Config) *mcp.Server { s, _ := NewServerWithCleanup(config); return s }
func NewServerWithCleanup(config Config) (*mcp.Server, func()) {
	api := NewAPI(config)
	w := NewWorkflow(api)
	var callSeq atomic.Uint64
	s := mcp.NewServer(&mcp.Implementation{Name: "sap-ade-sidecar", Version: ClientVersion()}, &mcp.ServerOptions{Instructions: serverInstructions})
	for _, spec := range getToolCatalog() {
		spec := spec
		s.AddTool(spec.tool, func(ctx context.Context, req *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
			return invokeTool(ctx, w, &callSeq, spec, req)
		})
	}
	return s, api.Close
}
func trimCommonToolArgs(toolName string, m map[string]any) (mutated bool) {
	for _, key := range []string{"transport", "text", "query", "user"} {
		if v, ok := m[key].(string); ok && !(key == "query" && toolName == "sap_source_search") {
			if t := strings.TrimSpace(v); t != v {
				m[key], mutated = t, true
			}
		}
	}
	return
}
func invokeTool(ctx context.Context, w *Workflow, callSeq *atomic.Uint64, spec *toolSpec, req *mcp.CallToolRequest) (*mcp.CallToolResult, error) {
	name, serverLog := spec.tool.Name, w.API.serverLog
	if w.API.log.Level() < LevelSilent {
		ctx = withCallSeq(ctx, callSeq.Add(1), name)
	}
	logDebug, logEnd := serverLog.Enabled(ctx, LevelDebug), serverLog.Enabled(ctx, LevelDebug) || serverLog.Enabled(ctx, LevelWarn)
	var started time.Time
	if logEnd {
		started = time.Now()
	}
	if logDebug {
		serverLog.Debug(ctx, "tool call start", "mutation", spec.mutation)
	}
	value, err := func() (any, error) {
		raw := req.Params.Arguments
		if len(raw) == 0 {
			raw = emptyJSONObject
		}
		var args any
		if err := json.Unmarshal(raw, &args); err != nil {
			return nil, markPreWriteRejected(problem("INVALID_ARGUMENTS", "Tool arguments must be a JSON object"))
		}
		mutated := false
		if m, ok := args.(map[string]any); ok {
			mutated = normalizeSapToolArgs(name, m)
			mutated = trimCommonToolArgs(name, m) || mutated
		}
		if err := spec.schema.validator().Validate(args); err != nil {
			return nil, markPreWriteRejected(problem("INVALID_ARGUMENTS", "Tool arguments do not match the input schema"))
		}
		m := args.(map[string]any)
		if err := cmp.Or(validateSapToolTypeArg(name, m), validateUTF16Lengths(m, spec.schema.utf16Props)); err != nil {
			return nil, markPreWriteRejected(err)
		}
		var strippedKeys []string
		for key := range m {
			if _, known := spec.schema.knownProps[key]; !known {
				delete(m, key)
				strippedKeys = append(strippedKeys, key)
			}
		}
		if len(strippedKeys) > 0 && serverLog.Enabled(ctx, LevelTrace) {
			serverLog.Trace(ctx, "stripped unknown arguments", "strippedKeys", strippedKeys)
		}
		decodeRaw := raw
		if len(strippedKeys) > 0 || mutated {
			var err error
			if decodeRaw, err = json.Marshal(m); err != nil {
				return nil, markPreWriteRejected(err)
			}
		}
		var in Input
		if err := json.Unmarshal(decodeRaw, &in); err != nil {
			return nil, markPreWriteRejected(problem("INVALID_ARGUMENTS", "Tool arguments do not match the input schema"))
		}
		if err := notCancelled(ctx); err != nil {
			return nil, markPreWriteRejected(err)
		}
		return spec.exec(ctx, w, in)
	}()
	isError := err != nil
	if isError {
		value = ErrorResult(err)
	}
	b, marshalErr := json.Marshal(value)
	if marshalErr != nil {
		serverLog.Error(ctx, "failed to marshal tool response", "tool", name, "err", marshalErr.Error())
		b, _ = json.Marshal(ErrorResult(marshalErr))
		isError, err = true, marshalErr
	}
	if logEnd {
		ms := time.Since(started).Milliseconds()
		if isError {
			code, phase := "INTERNAL_ERROR", ""
			var te *ToolError
			if errors.As(err, &te) {
				code, phase = te.Code, str(te.Details, "phase")
			}
			serverLog.Warn(ctx, "tool call completed", "durationMs", ms, "respBytes", len(b), "isError", true, "errorCode", code, "phase", phase)
		} else if logDebug {
			serverLog.Debug(ctx, "tool call completed", "durationMs", ms, "respBytes", len(b), "isError", false)
		}
	}
	return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: string(b)}}, IsError: isError}, nil
}

func renameSapArgAlias(m map[string]any, alias, canonical string) bool {
	if cur, hasCanon := m[canonical]; hasCanon {
		if s, isStr := cur.(string); !isStr || strings.TrimSpace(s) != "" {
			return false
		}
	}
	val, hasAlias := m[alias]
	if !hasAlias {
		return false
	}
	if s, isStr := val.(string); isStr && strings.TrimSpace(s) == "" {
		return false
	}
	m[canonical] = val
	delete(m, alias)
	return true
}
func normalizeSapToolArgs(toolName string, m map[string]any) (changed bool) {
	for _, pair := range sapToolArgAliases[toolName] {
		changed = renameSapArgAlias(m, pair[0], pair[1]) || changed
	}
	if ToolAcceptsProperty(toolName, "transport") {
		changed = renameSapArgAlias(m, "trkorr", "transport") || changed
	}
	if toolName == "sap_read_source" {
		if rawName, ok := m["name"].(string); ok && strings.Contains(rawName, "=") {
			if p := abap.ParseProgramIncludeName(rawName); p.IsInclude && p.BaseName != "" {
				if p.Suffix == "CP" || p.Suffix == "IP" || p.Suffix == "IU" {
					m["name"], changed = p.BaseName, true
					setNonEmpty(m, "type", map[string]string{"INTF": "INTERFACE", "CLAS": "CLASS"}[p.ObjectType])
				} else if sec := map[string]string{"CU": "public", "CO": "protected", "CI": "private"}[p.Suffix]; sec != "" && m["section"] == nil {
					m["name"], m["type"], m["section"], changed = p.BaseName, "CLASS", sec, true
				}
			}
		}
	}
	if rule, ok := sapToolTypeArgRules[toolName]; ok {
		if raw, ok := m[rule.field].(string); ok {
			if canon, valid := rule.normalize(raw); valid && canon != raw {
				m[rule.field], changed = canon, true
			}
		}
	}
	return
}
func validateSapToolTypeArg(toolName string, m map[string]any) error {
	if rule, ok := sapToolTypeArgRules[toolName]; ok {
		if raw, ok := m[rule.field].(string); ok {
			if _, valid := rule.normalize(raw); !valid {
				return problem("INVALID_ARGUMENTS", "Tool arguments do not match the input schema")
			}
		}
	}
	return nil
}
func ToolAcceptsProperty(toolName, prop string) bool {
	if spec := getToolIndex()[toolName]; spec != nil && spec.schema != nil {
		_, ok := spec.schema.knownProps[prop]
		return ok
	}
	return false
}
func ValidateToolInput(toolName string, args map[string]any) error {
	spec := getToolIndex()[toolName]
	if spec == nil {
		return problem("UNKNOWN_TOOL", "Unknown SAP tool: "+toolName)
	}
	cloned := cloneObject(args)
	normalizeSapToolArgs(toolName, cloned)
	trimCommonToolArgs(toolName, cloned)
	if err := spec.schema.validator().Validate(cloned); err != nil {
		return problem("INVALID_ARGUMENTS", "Tool arguments do not match the input schema: "+err.Error())
	}
	return cmp.Or(validateSapToolTypeArg(toolName, cloned), validateUTF16Lengths(cloned, spec.schema.utf16Props))
}
