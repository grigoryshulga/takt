package agentmcp

import (
	"bytes"
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/google/jsonschema-go/jsonschema"
	"maps"
	"math"
	"sap-ade-sidecar/internal/domain/abap"
	"sap-ade-sidecar/internal/domain/publishorder"
	"sap-ade-sidecar/internal/operations/spec"
	"sap-ade-sidecar/internal/protocol"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode"
)

const (
	MaxFrameBytes                 = 1 << 20
	StructuredContentLimitBytes   = 256 * 1024
	DefaultProtocolVersion        = "2025-11-25"
	DefaultServerName             = "sap-ade-worktrees"
	DefaultServerVersion          = "dev"
	DefaultInstructions           = "Read sap_task_context first to inspect bound, binding, profiles, and transports. Bind or switch the thread profile with sap_bind_system only on an unambiguous user request for a verified profile (unbinding is manual-only in the UI). Use sap_pr_commit to create or append SAP Pull Requests, sap_pr_update to update PR metadata/draft state or close an open PR, and sap_pr_status to inspect status; human developers review and merge PRs in the native UI. Sandbox execution supports commit: false only."
	PRCommitMaxSteps              = publishorder.MaxSteps
	PRCommitMaxPaths              = 200
	PRCommitMaxTitleChars         = 200
	PRCommitMaxCommitBodyChars    = 8000
	PRCommitMaxPrBodyChars        = 16000
	PRCommitMaxMessageChars       = 4000
	PRCommitMaxPathChars          = 500
	PRCommitMaxTransportDescChars = 60
	maxSafeInt                    = 9007199254740991
	minSafeInt                    = -9007199254740991
)

var (
	SupportedProtocolVersions = []string{"2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"}
	allowControlKeys          = wordSet("body prBody commitBody message summary stepsToReproduce expected actual errorDetails reason where sql query lineText symbol fields expr value valueTo source lines text description content code")
	toolCatalogOrder          []*toolDefinition
	toolCatalogByKey          map[string]*toolDefinition
	schemaValidatorCache      sync.Map
	toolObjectTypeSpecs       = map[string]struct {
		field     string
		normalize func(string) (string, bool)
	}{
		"sap_definition": {"objectType", abap.NormalizeSourceType}, "sap_run_unit_tests": {"type", abap.NormalizeUnitTestType},
		"sap_atc": {"objectType", abap.NormalizeTADIRType}, "sap_object_status": {"type", abap.NormalizeObjectStatusType},
		"sap_repository_children": {"type", abap.NormalizeRepositoryContainerType}, "sap_read_ddic": {"type", abap.NormalizeDDICType},
		"sap_read_source": {"type", abap.NormalizeSourceType}, "sap_checkout": {"type", abap.NormalizeSourceType},
		"sap_check": {"type", abap.NormalizeSourceType}, "sap_outline": {"type", abap.NormalizeSourceType},
		"sap_list_object_history": {"type", abap.NormalizeSourceType}, "sap_read_history_source": {"type", abap.NormalizeSourceType},
		"sap_search": {"type", abap.NormalizeTADIRType}, "sap_search_objects": {"type", abap.NormalizeTADIRType}, "sap_where_used": {"type", abap.NormalizeTADIRType},
	}
	trkorrToTransportTools = wordSet("sap_bind_transport sap_checkout sap_get_transport sap_workbench_tasks sap_pr_commit sap_pr_update")
	classPartBySuffix      = map[string]string{"CCAU": "TESTCLASSES", "CCDEF": "LOCALS_DEF", "CCIMP": "LOCALS_IMP", "CCMAC": "MACROS"}
	toolArgAliases         = map[string][][2]string{
		"sap_table_definition": {{"table", "name"}}, "sap_table_data": {{"name", "table"}}, "sap_search": {{"maxResults", "limit"}, {"max_results", "limit"}},
		"sap_source_search": {{"limit", "maxResults"}, {"max_results", "maxResults"}}, "sap_where_used": {{"limit", "maxResults"}, {"max_results", "maxResults"}},
		"sap_transports": {{"transport", "trkorr"}, {"transportNumber", "trkorr"}}, "sap_atc": {{"transport", "trkorr"}},
		"sap_object_history": {{"objectType", "type"}, {"objtype", "type"}, {"objectName", "name"}, {"objname", "name"}},
	}
)

type jObj = map[string]any

func wordSet(s string) map[string]struct{} {
	m := map[string]struct{}{}
	for _, w := range strings.Fields(s) {
		m[w] = struct{}{}
	}
	return m
}
func pick[T any](cond bool, a, b T) T {
	if cond {
		return a
	}
	return b
}
func posOr[T ~int | ~int64](v, def T) T { return pick(v > 0, v, def) }
func derefOr[T any](p *T, def T) T {
	if p != nil {
		return *p
	}
	return def
}
func nowUTC(fn func() time.Time) time.Time {
	if fn != nil {
		return fn().UTC()
	}
	return time.Now().UTC()
}
func trim(s string) string                      { return strings.TrimSpace(s) }
func mapOf(v any) jObj                          { m, _ := v.(jObj); return m }
func boolFromMap(m jObj, k string) bool         { b, _ := m[k].(bool); return b }
func stringFromMap(m jObj, k string) string     { s, _ := m[k].(string); return s }
func upperNonEmpty(vals ...string) string       { return strings.ToUpper(trim(cmp.Or(vals...))) }
func sortedKeys[V any](m map[string]V) []string { return slices.Sorted(maps.Keys(m)) }
func nonNilStrs(s []string) []string            { return pick(s == nil, []string{}, s) }
func normalizeNewlines(s string) string {
	return strings.ReplaceAll(strings.ReplaceAll(s, "\r\n", "\n"), "\r", "\n")
}
func countLines(t string) int {
	s := strings.TrimSuffix(normalizeNewlines(t), "\n")
	return pick(s != "", strings.Count(s, "\n")+1, 0)
}
func pickStr(obj, in jObj, keys string) string {
	for _, m := range [2]jObj{obj, in} {
		for _, k := range strings.Split(keys, "|") {
			if s := stringFromMap(m, k); s != "" {
				return s
			}
		}
	}
	return ""
}
func marshalJSON(v any, indent bool) ([]byte, error) {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	if indent {
		enc.SetIndent("", "  ")
	}
	err := enc.Encode(v)
	return pick(indent, b.Bytes(), bytes.TrimSuffix(b.Bytes(), []byte("\n"))), err
}
func decodeJSONObject(raw []byte) (jObj, bool) {
	var out any
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	if dec.Decode(&out) != nil {
		return nil, false
	}
	m, ok := out.(jObj)
	return m, ok && m != nil
}
func toGenericValue(v any) any {
	switch v.(type) {
	case nil, jObj, []any, string, bool, int, int64, float64:
		return v
	}
	if raw, err := marshalJSON(v, false); err == nil {
		var out any
		dec := json.NewDecoder(bytes.NewReader(raw))
		dec.UseNumber()
		if dec.Decode(&out) == nil {
			return out
		}
	}
	return v
}
func paginateSlice[T any](items []T, cursor string, pageSize int) ([]T, string, error) {
	offset := 0
	if c := trim(cursor); c != "" {
		n, err := strconv.Atoi(c)
		if err != nil || n < 0 {
			return nil, "", errors.New("Invalid cursor")
		}
		offset = n
	}
	if offset >= len(items) {
		return []T{}, "", nil
	}
	end := min(offset+pageSize, len(items))
	return slices.Clone(items[offset:end]), pick(end < len(items), strconv.Itoa(end), ""), nil
}

type cachedValidator struct {
	once     sync.Once
	resolved *jsonschema.Resolved
	err      error
}

func validateAgainstJSONSchema(cacheKey string, schema jObj, val any) error {
	v, _ := schemaValidatorCache.LoadOrStore(cacheKey, &cachedValidator{})
	cv := v.(*cachedValidator)
	cv.once.Do(func() {
		var parsed jsonschema.Schema
		if raw, err := marshalJSON(schema, false); err == nil && json.Unmarshal(raw, &parsed) == nil {
			cv.resolved, cv.err = parsed.Resolve(nil)
		} else {
			cv.err = cmp.Or(err, errors.New("invalid schema"))
		}
	})
	if cv.err != nil {
		return cv.err
	}
	var norm any
	raw, err := marshalJSON(val, false)
	if err == nil {
		err = json.Unmarshal(raw, &norm)
	}
	return cmp.Or(err, cv.resolved.Validate(norm))
}
func walkStrings(v any, key string, fn func(key, s string) error) error {
	switch x := v.(type) {
	case string:
		return fn(key, x)
	case jObj:
		for _, k := range sortedKeys(x) {
			if err := cmp.Or(fn(k, ""), walkStrings(x[k], k, fn)); err != nil {
				return err
			}
		}
	default:
		if arr, ok := toAnySlice(x); ok {
			for _, it := range arr {
				if err := walkStrings(it, key, fn); err != nil {
					return err
				}
			}
		}
	}
	return nil
}
func jStr(maxLen int, pat string) jObj {
	m := jObj{"type": "string", "minLength": 1, "maxLength": maxLen}
	if pat != "" {
		m["pattern"] = pat
	}
	return m
}
func jStr0(maxLen int, pat string) jObj { m := jStr(maxLen, pat); m["minLength"] = 0; return m }
func jInt(lo, hi int64) jObj            { return jObj{"type": "integer", "minimum": lo, "maximum": hi} }
func jBool() jObj                       { return jObj{"type": "boolean"} }
func jEnum(v ...string) jObj            { return jObj{"type": "string", "enum": v} }
func jAny(rs ...jObj) jObj              { a, _ := toAnySlice(rs); return jObj{"anyOf": a} }
func jArr(items jObj, lo, hi int) jObj {
	m := jObj{"type": "array", "items": items, "maxItems": hi}
	if lo >= 0 {
		m["minItems"] = lo
	}
	return m
}
func jStrArr(maxLen int, pat string, hi int) jObj { return jArr(jStr(maxLen, pat), 1, hi) }
func jStrict(props jObj, req ...string) jObj {
	return jObj{"type": "object", "properties": pick(props == nil, jObj{}, props), "required": nonNilStrs(slices.Clone(req)), "additionalProperties": false}
}
func mergeProps(sets ...jObj) jObj {
	out := jObj{}
	for _, s := range sets {
		maps.Copy(out, s)
	}
	return out
}

type toolDefinition struct {
	name, title, description, taskSupport string
	inputSchema, outputSchema             jObj
	readOnlyHint, supportsDryRun, eager   bool
	idempotentHint, openWorldHint         *bool
}

func (d *toolDefinition) toDescriptor() protocol.McpToolDescriptor {
	ann := jObj{"readOnlyHint": d.readOnlyHint, "destructiveHint": false}
	if d.idempotentHint != nil {
		ann["idempotentHint"] = *d.idempotentHint
	}
	if d.openWorldHint != nil {
		ann["openWorldHint"] = *d.openWorldHint
	}
	if d.title != "" {
		ann["title"] = d.title
	}
	desc := protocol.McpToolDescriptor{Name: d.name, Description: d.description, InputSchema: cloneSchemaMap(d.inputSchema), OutputSchema: cloneSchemaMap(d.outputSchema), Annotations: ann, Meta: pick(d.eager, jObj{"deferLoading": false}, nil)}
	if d.taskSupport != "" {
		desc.Execution = &protocol.McpToolExecution{TaskSupport: d.taskSupport}
	}
	return desc
}
func makeTool(name, desc string, props jObj, required ...string) *toolDefinition {
	ro, dr, eager, ts := true, false, false, ""
	if op, ok := lookupSpec(name, spec.SurfaceMCPBuiltIn); ok {
		ro, dr, eager, ts = op.MCPReadOnlyHint, op.SupportsDryRun, op.Eager, op.TaskSupport
	}
	return &toolDefinition{name: name, description: desc, inputSchema: jStrict(props, required...), readOnlyHint: ro, supportsDryRun: dr, eager: eager, taskSupport: ts}
}
func withTask(d *toolDefinition) *toolDefinition { d.taskSupport = "optional"; return d }

func init() {
	srcName, readName, dictName := jStr(40, `^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_$<>=]+$`), jStr(40, `^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_]+$`), jStr(30, `^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_$]+$`)
	csvFields := jStr(3100, `^ *(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_]+ *(?:, *(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_]+ *)*$`)
	objType, tadirType, reqNum := jStr(20, `^[A-Za-z_ ]+$`), jStr(20, `^[A-Za-z0-9_ ]+$`), jStr(20, `^[A-Za-z0-9]+$`)
	readEnv := jObj{"targetEnv": jStr(10, `^(?i)(DEV|DEV_DATA|SAND|SANDBOX|SBX|TEST|PRD|PROD|QAS)$`), "profileId": jStr(128, `^[^\s\x00-\x1f\x7f]+$`)}
	objProps, methPat := jObj{"type": objType, "name": readName}, strings.ReplaceAll(`^`+abap.MethodIdentifier+`$`, "A-Z", "A-Za-z")
	ctxRef := jStrict(jObj{"type": jStr(20, `^[A-Za-z_]+$`), "name": jStr(40, `^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_$]+$`)}, "type", "name")
	fFalse, fTrue := false, true
	toolCatalogOrder = []*toolDefinition{
		makeTool("sap_task_context", "Read current Takt thread binding, safe available SAP profiles, transports, policies, and worktree context.", nil),
		makeTool("sap_bind_system", "Bind or switch the current Takt thread to a verified SAP profile ID from sap_task_context.", jObj{"profileId": jStr(128, `^[^\s\x00-\x1f\x7f]+$`)}, "profileId"),
		makeTool("sap_search", "Search the bound SAP repository by name or mask.", mergeProps(readEnv, jObj{"query": jStr(60, ""), "type": tadirType, "limit": jInt(1, 500)}), "query"),
		makeTool("sap_read_source", "Read active SAP source, single/batch class methods, local part, or outline-based symbol slice.", mergeProps(objProps, readEnv, jObj{"method": jStr(61, methPat), "methods": jStrArr(61, methPat, 20), "part": jEnum("LOCALS_DEF", "LOCALS_IMP", "MACROS", "TESTCLASSES"), "startLine": jInt(1, 1_000_000), "symbol": jStr(120, `^[^\x00-\x08\x0a-\x1f\x7f]*$`), "includeContext": jBool(), "contextNeighbors": jInt(0, 3)}), "type", "name"),
		makeTool("sap_checkout", "Check out an existing SAP object and record its Git baseline in this worktree.", mergeProps(objProps, jObj{"transport": reqNum, "refreshBaseline": jBool(), "force": jBool()}), "type", "name"),
		makeTool("sap_check", "Pre-publish check of one checked-out local source (name/type) or batch of local ABAP files (paths[]).", jObj{"type": objType, "name": readName, "paths": jStrArr(1024, "", 20)}),
		makeTool("sap_bind_transport", "Link an existing SAP transport to the worktree and read a page of its objects.", jObj{"transport": reqNum, "offset": jInt(0, 1_000_000)}, "transport"),
		makeTool("sap_operation_read", "Run a read-only SAP catalog operation (e.g. sap_read_ddic, sap_object_status, sap_read_package, sap_list_object_history, sap_get_transport).", mergeProps(readEnv, jObj{"name": jStr(60, `^sap_[a-z0-9_]+$`), "arguments": jObj{"type": "object"}, "args": jObj{"type": "object"}, "argsFile": jStr(2048, "")}), "name"),
		makeTool("sap_run_unit_tests", "Run ABAP Unit tests for a class, report, program, or function group.", jObj{"type": objType, "name": srcName, "runMode": jStr(1, `^[A-Za-z]$`)}, "type", "name"),
		makeTool("sap_table_definition", "Read the fields and keys of a DDIC table or structure.", mergeProps(readEnv, jObj{"name": dictName}), "name"),
		makeTool("sap_table_data", "Read bounded SE16 rows from a table, optionally filtered and projected.", mergeProps(readEnv, jObj{"table": dictName, "maxRows": jInt(1, 500), "fields": jAny(jStrArr(30, `^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_]+$`, 100), csvFields), "where": jStr(2048, `^[^\x00-\x08\x0a-\x1f\x7f]*$`)}), "table"),
		makeTool("sap_where_used", "Find cross-references to an SAP repository object.", mergeProps(readEnv, jObj{"name": srcName, "type": tadirType, "maxResults": jInt(1, 500), "contextLines": jInt(1, 20)}), "name"),
		makeTool("sap_definition", "Resolve an ABAP symbol or source line to its definition.", mergeProps(readEnv, jObj{"objectType": objType, "objectName": srcName, "symbol": jStr(120, `^[^\x00-\x08\x0a-\x1f\x7f]*$`), "lineText": jStr(2048, `^[^\x00-\x08\x0a-\x1f\x7f]*$`)}), "objectType", "objectName", "symbol"),
		makeTool("sap_source_search", "Search ABAP source text within named packages.", mergeProps(readEnv, jObj{"query": jStr(512, `^[^\x00]*$`), "packages": jStrArr(30, `^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_$]+$`, 10), "regex": jBool(), "maxResults": jInt(1, 500)}), "query", "packages"),
		makeTool("sap_outline", "Read a compact outline of a class, interface, report, include, function module, or local worktree ABAP file (via path).", mergeProps(readEnv, jObj{"name": dictName, "type": objType, "path": jStr(1024, "")})),
		makeTool("sap_class_overview", "Read a full class or interface overview including parameter descriptions.", mergeProps(readEnv, jObj{"name": dictName}), "name"),
		makeTool("sap_format", "Format local ABAP 7.02 source files in this worktree deterministically.", jObj{"paths": jStrArr(1024, "", 20), "write": jBool(), "indentSize": jInt(2, 4), "keywordCase": jEnum("preserve", "upper", "lower"), "includeDiff": jBool(), "changedOnly": jBool(), "lineRanges": jArr(jStrict(jObj{"start": jObj{"type": "integer", "minimum": 1}, "end": jObj{"type": "integer", "minimum": 1}}, "start", "end"), -1, 100)}, "paths"),
		makeTool("sap_read_message_class", "Read numbered short texts of an SAP message class (T100 / SE91). Language defaults to R.", mergeProps(readEnv, jObj{"name": jStr(20, `^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_]+$`), "language": jStr(1, `^[A-Za-z0-9]$`)}), "name"),
		makeTool("sap_context_pack", "Fetch a read-only bundle of SAP objects into .sap-ade/refs/ with optional 1-hop dependency expansion.", mergeProps(readEnv, jObj{"objects": jArr(ctxRef, 1, 20), "root": ctxRef, "depth": jInt(0, 1), "maxObjects": jInt(1, 20)})),
		withTask(makeTool("sap_transports", "Inspect SAP CTS transports & STMS status: action=\"search\"|\"inspect\"|\"import_history\".", mergeProps(readEnv, jObj{"action": jEnum("search", "inspect", "import_history"), "trkorr": jStr(20, `^[A-Za-z0-9]{1,20}$`), "trkorrs": jStrArr(20, `^[A-Za-z0-9]{1,20}$`, 50), "owner": jStr(40, `^(?:\*|@?me|[A-Za-z0-9_.@/-]{1,40})$`), "status": jEnum("modifiable", "released", "all", "D", "R", "open", "closed"), "type": jEnum("workbench", "customizing", "transport_of_copies", "all", "K", "W", "T"), "query": jStr(120, `^[^\x00-\x1f\x7f]*$`), "jiraKey": jStr(40, `^[^\x00-\x1f\x7f]*$`), "includeCopyTransports": jBool(), "limit": jInt(1, 100), "cursor": jStr(20, `^[0-9]+$`), "sort": jEnum("asc", "desc"), "refresh": jBool(), "maxObjects": jInt(1, 2000), "targetSystem": jStr(20, `^[A-Za-z0-9_.-]{1,20}$`)}), "action")),
		withTask(makeTool("sap_atc", "Post-publish SAP ATC / Code Inspector checks: action=\"check\" or \"variants\".", mergeProps(readEnv, jObj{"action": jEnum("check", "variants"), "objectType": tadirType, "objectName": jStr(40, `^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_$]+$`), "package": jStr(30, `^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_$]+$`), "trkorr": reqNum, "checkVariant": jStr(60, `^[^\x00-\x1f\x7f]+$`), "priorities": jArr(jEnum("P1", "P2", "P3"), 1, 3), "maxPriority": jAny(jInt(1, 3), jEnum("P1", "P2", "P3"))}), "action")),
	}
	toolCatalogOrder = append(toolCatalogOrder, buildDataEngineToolDefinitions(dictName, csvFields)...)
	bugTool := makeTool("sap_report_bug", "Report a Takt / SAP ADE bug without modifying any SAP system (auto-sanitized).", jObj{"title": jStr(200, ""), "summary": jStr(8000, ""), "stepsToReproduce": jStr(8000, ""), "expected": jStr(8000, ""), "actual": jStr(8000, ""), "severity": jEnum("low", "medium", "high", "critical"), "component": jEnum("ui", "sidecar", "mcp", "publish", "ddic", "other"), "errorDetails": jStr0(16000, "")}, "title", "summary", "stepsToReproduce", "expected", "actual", "severity", "component")
	bugTool.title, bugTool.idempotentHint, bugTool.openWorldHint = "Report Takt bug", &fFalse, &fTrue
	toolCatalogOrder = append(toolCatalogOrder, bugTool,
		makeTool("sap_pr_commit", "Create or append a commit to a SAP Pull Request from local worktree paths[] and/or typed operation steps[]. Never writes to SAP directly (ADR-0003).", jObj{"prId": jStr(80, `^[A-Za-z0-9_-]+$`), "prNumber": jInt(1, 1000000), "createNew": jBool(), "dependsOn": jAny(jStr0(80, `^[A-Za-z0-9_-]*$`), jInt(1, 1000000), jObj{"type": "null"}), "dependsOnNumber": jInt(1, 1000000), "title": jStr(PRCommitMaxTitleChars, ""), "prTitle": jStr(PRCommitMaxTitleChars, ""), "body": jStr(PRCommitMaxPrBodyChars, ""), "prBody": jStr(PRCommitMaxPrBodyChars, ""), "commitTitle": jStr(PRCommitMaxTitleChars, ""), "commitBody": jStr(PRCommitMaxCommitBodyChars, ""), "message": jStr(PRCommitMaxMessageChars, ""), "paths": jArr(jStr(PRCommitMaxPathChars, ""), -1, PRCommitMaxPaths), "steps": jArr(jStrict(jObj{"tool": jStr(80, `^sap_[a-z0-9_]+$`), "args": jObj{"type": "object"}, "sourceFile": jStr(PRCommitMaxPathChars, "")}, "tool", "args"), 1, PRCommitMaxSteps), "transport": jStr(40, `^(?:\$NEW_TRANSPORT|\$INHERIT_PARENT_TRANSPORT|[A-Za-z0-9]{10,20})$`), "createTransport": jBool(), "transportDescription": jStr(PRCommitMaxTransportDescChars, ""), "isDraft": jBool(), "replaceSteps": jBool(), "dryRun": jBool()}),
		makeTool("sap_pr_update", "Update metadata/draft state on an active SAP Pull Request, or close it with state='closed'. Never merges or writes to SAP (ADR-0003).", jObj{"prId": jStr(80, `^[A-Za-z0-9_-]+$`), "prNumber": jInt(1, 1000000), "title": jStr(PRCommitMaxTitleChars, ""), "body": jStr0(PRCommitMaxPrBodyChars, ""), "isDraft": jBool(), "dependsOn": jAny(jStr0(80, `^[A-Za-z0-9_-]*$`), jObj{"type": "null"}), "dependsOnNumber": jInt(1, 1000000), "transport": jAny(jStr0(40, `^(?:|\$NEW_TRANSPORT|\$INHERIT_PARENT_TRANSPORT|[A-Za-z0-9]{10,20})$`), jObj{"type": "null"}), "transportDescription": jStr0(PRCommitMaxTransportDescChars, ""), "state": jEnum("closed"), "reason": jStr(1000, "")}),
		makeTool("sap_pr_status", "Read status, checks, ATC results, blockers, commits, comments, and stack position for SAP Pull Requests.", jObj{"prId": jStr(80, `^[A-Za-z0-9_-]+$`), "prNumber": jInt(1, 1000000), "state": jEnum("open", "merging", "reconciling", "needs_attention", "checkpoint_pending", "merged", "closed", "all")}),
	)
	outputSchemas := buildToolOutputSchemas()
	toolCatalogByKey = make(map[string]*toolDefinition, len(toolCatalogOrder))
	for _, e := range toolCatalogOrder {
		e.outputSchema, toolCatalogByKey[e.name] = outputSchemas[e.name], e
		if e.outputSchema == nil {
			panic(fmt.Sprintf("agentmcp: missing outputSchema for %q", e.name))
		}
	}
	initPassthroughCatalog()
	initProfiles()
}

func lookupSpec(name string, surfaces ...spec.Surface) (spec.OperationSpec, bool) {
	s, ok := spec.Lookup(name)
	return s, ok && s.Name == name && (len(surfaces) == 0 || slices.ContainsFunc(surfaces, s.HasSurface))
}
func toolHints(name string) (ro, dr bool, ts string) {
	if e := toolCatalogByKey[name]; e != nil {
		return e.readOnlyHint, e.supportsDryRun, e.taskSupport
	}
	if e := passthroughCatalogByKey[name]; e != nil {
		return e.readOnlyHint, false, e.taskSupport
	}
	s, ok := lookupSpec(name, spec.SurfaceMCPBuiltIn, spec.SurfaceMCPPassthrough)
	return ok && s.MCPReadOnlyHint, ok && s.HasSurface(spec.SurfaceMCPBuiltIn) && s.SupportsDryRun, s.TaskSupport
}
func IsEagerTool(n string) bool       { return derefOr(toolCatalogByKey[n], toolDefinition{}).eager }
func IsKnownTool(n string) bool       { return toolCatalogByKey[n] != nil || IsPassthroughTool(n) }
func IsReadOnlyTool(n string) bool    { ro, _, _ := toolHints(n); return ro }
func SupportsDryRun(n string) bool    { _, dr, _ := toolHints(n); return n == ToolCodeExecute || dr }
func ToolTaskSupport(n string) string { _, _, ts := toolHints(n); return ts }
func SupportsBackgroundTask(n string) bool {
	s := ToolTaskSupport(n)
	return s == "optional" || s == "required"
}
func AgentToolNames() []string {
	out := make([]string, len(toolCatalogOrder))
	for i, e := range toolCatalogOrder {
		out[i] = e.name
	}
	return out
}
func AllToolDescriptors() []protocol.McpToolDescriptor {
	out := make([]protocol.McpToolDescriptor, len(toolCatalogOrder))
	for i, e := range toolCatalogOrder {
		out[i] = e.toDescriptor()
	}
	return out
}
func NormalizeToolArgs(name string, args jObj) jObj {
	if args == nil {
		return nil
	}
	out := maps.Clone(args)
	rename := func(alias, canon string) {
		has := func(k string) bool {
			v, ok := out[k]
			s, isStr := v.(string)
			return ok && (!isStr || trim(s) != "")
		}
		if !has(canon) && has(alias) {
			out[canon] = out[alias]
			delete(out, alias)
		}
	}
	if _, ok := trkorrToTransportTools[name]; ok {
		rename("trkorr", "transport")
	}
	for _, pair := range toolArgAliases[name] {
		rename(pair[0], pair[1])
	}
	if (name == "sap_check" || name == "sap_format" || name == "sap_pr_commit") && out["paths"] == nil {
		if p := trim(stringFromMap(out, "path")); p != "" {
			out["paths"] = []any{p}
			delete(out, "path")
		}
	}
	if name == "sap_read_source" && strings.Contains(stringFromMap(out, "name"), "=") {
		if p := abap.ParseProgramIncludeName(stringFromMap(out, "name")); p.IsInclude && p.BaseName != "" {
			out["name"], out["type"] = p.BaseName, cmp.Or(map[string]string{"INTF": "INTERFACE", "CLAS": "CLASS"}[p.ObjectType], stringFromMap(out, "type"))
			if out["part"] == nil && classPartBySuffix[p.Suffix] != "" {
				out["part"] = classPartBySuffix[p.Suffix]
			}
		}
	}
	if sp, ok := toolObjectTypeSpecs[name]; ok {
		if s, ok := out[sp.field].(string); ok {
			if canon, valid := sp.normalize(s); valid {
				out[sp.field] = canon
			}
		}
	}
	if op := stringFromMap(out, "name"); name == "sap_operation_read" && op != "" {
		for _, k := range [2]string{"arguments", "args"} {
			if m := mapOf(out[k]); m != nil {
				out[k] = NormalizeToolArgs(op, m)
			}
		}
	}
	return out
}
func ValidateToolArgs(name string, args jObj) error {
	if IsPassthroughTool(name) {
		return validatePassthroughArgs(name, NormalizeToolArgs(name, args))
	}
	e := toolCatalogByKey[name]
	if e == nil {
		return fmt.Errorf("unknown tool: %s", name)
	}
	if args == nil {
		return fmt.Errorf("invalid arguments for %s: expected object", name)
	}
	norm := NormalizeToolArgs(name, args)
	if err := cmp.Or(validateAgainstJSONSchema("in:"+name, e.inputSchema, norm), walkStrings(norm, "", func(k, s string) error {
		if strings.IndexByte(s, 0) >= 0 {
			return fmt.Errorf("property %q: string contains disallowed NUL byte", k)
		}
		if _, allow := allowControlKeys[k]; !allow && strings.IndexFunc(s, func(r rune) bool { return unicode.Is(unicode.Cc, r) }) >= 0 {
			return fmt.Errorf("property %q: string contains disallowed control characters", k)
		}
		return nil
	})); err != nil {
		return fmt.Errorf("invalid arguments for %s: %w", name, err)
	}
	if sp, has := toolObjectTypeSpecs[name]; has {
		if s, ok := norm[sp.field].(string); ok {
			if _, valid := sp.normalize(s); !valid {
				return fmt.Errorf("invalid arguments for %s: property %q: invalid object type %q", name, sp.field, s)
			}
		}
	}
	switch name {
	case "sap_transports":
		if act := stringFromMap(norm, "action"); (act == "inspect" || act == "import_history") && trim(stringFromMap(norm, "trkorr")) == "" {
			return fmt.Errorf("invalid arguments for %s: action=%q requires property \"trkorr\"", name, act)
		}
	case ToolDatasetTransform:
		mode := stringFromMap(norm, "mode")
		if mode == "query" && (trim(stringFromMap(norm, "sql")) == "" || norm["sources"] != nil) {
			return fmt.Errorf("invalid arguments for %s: mode=\"query\" requires \"sql\" and forbids \"sources\"", name)
		}
		if mode == "query" {
			if lim, ok := toSafeInt64(norm["limit"]); ok && lim > 500 {
				return fmt.Errorf("invalid arguments for %s: mode=\"query\" limit %d exceeds maximum 500", name, lim)
			}
		} else if mode == "compose" && (norm["sources"] == nil || norm["sql"] != nil) {
			return fmt.Errorf("invalid arguments for %s: mode=\"compose\" requires \"sources\" and forbids \"sql\"", name)
		}
	}
	return nil
}
func toNum(v any) (float64, bool) {
	switch x := v.(type) {
	case json.Number:
		f, err := x.Float64()
		return f, err == nil && !math.IsNaN(f) && !math.IsInf(f, 0)
	case float64:
		return x, !math.IsNaN(x) && !math.IsInf(x, 0)
	case int:
		return float64(x), true
	case int64:
		return float64(x), true
	}
	return 0, false
}
func toSafeInt64(v any) (int64, bool) {
	if n, ok := v.(json.Number); ok && !strings.ContainsAny(n.String(), ".eE") {
		i, err := n.Int64()
		return i, err == nil && i >= minSafeInt && i <= maxSafeInt
	}
	f, ok := toNum(v)
	return int64(f), ok && math.Trunc(f) == f && f >= float64(minSafeInt) && f <= float64(maxSafeInt)
}
func toAnySlice(v any) ([]any, bool) {
	switch s := v.(type) {
	case []any:
		return s, s != nil
	case []string:
		return sliceToAny(s)
	case []jObj:
		return sliceToAny(s)
	}
	return nil, false
}
func sliceToAny[T any](s []T) ([]any, bool) {
	if s == nil {
		return nil, false
	}
	out := make([]any, len(s))
	for i, it := range s {
		out[i] = it
	}
	return out, true
}
