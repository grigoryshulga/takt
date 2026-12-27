package sap

import (
	"context"
	"net/http"
	"strings"
	"sync/atomic"
	"testing"
	"time"
)

func TestToolCatalogValidationAliasesAndAnnotations(t *testing.T) {
	t.Parallel()
	cat := ToolCatalog()
	if len(cat) < 40 || !ToolAcceptsProperty("sap_write_source", "transport") || ToolAcceptsProperty("sap_connection_info", "nope") {
		t.Fatalf("unexpected catalog size=%d", len(cat))
	}
	// Annotations: read-only vs destructive
	for _, td := range cat {
		if td.Name == "sap_read_source" && td.Annotations["readOnlyHint"] != true {
			t.Fatalf("sap_read_source must be readOnly: %#v", td.Annotations)
		}
		if td.Name == "sap_write_source" && td.Annotations["destructiveHint"] != true {
			t.Fatalf("sap_write_source must be destructive: %#v", td.Annotations)
		}
	}
	// ValidateToolInput aliases & rejections
	validCases := []struct {
		tool string
		args map[string]any
	}{
		{"sap_table_definition", map[string]any{"table": "MARA"}},
		{"sap_table_data", map[string]any{"name": "MARA", "fields": "MATNR,MTART"}},
		{"sap_search_objects", map[string]any{"query": "Z*", "type": "class", "maxResults": 10}},
		{"sap_read_source", map[string]any{"type": "CLAS", "name": "ZCL_DEMO======================CU"}},
		{"sap_get_transport", map[string]any{"trkorr": testTransport}},
		{"sap_read_ddic", map[string]any{"type": "STRU", "name": "ZTEST_STRUC"}},
	}
	for _, tc := range validCases {
		if err := ValidateToolInput(tc.tool, tc.args); err != nil {
			t.Fatalf("ValidateToolInput(%s) failed: %v", tc.tool, err)
		}
	}
	if err := ValidateToolInput("sap_unknown_tool", map[string]any{}); err == nil {
		t.Fatal("expected UNKNOWN_TOOL")
	}
	if err := ValidateToolInput("sap_create_transport", map[string]any{"text": strings.Repeat("😀", 31)}); err == nil {
		t.Fatal("expected UTF-16 length > 60 rejection")
	}
}

func TestReadToolsContractsParityAndSlicing(t *testing.T) {
	t.Parallel()
	f := newFakeSAP()
	clsLines := []string{
		"CLASS zcl_slice DEFINITION PUBLIC.",
		"  PUBLIC SECTION.",
		"    METHODS foo.",
		"    METHODS bar.",
		"ENDCLASS.",
		"CLASS zcl_slice IMPLEMENTATION.",
		"  METHOD foo.",
		"    WRITE 'foo'.",
		"  ENDMETHOD.",
		"  METHOD bar.",
		"    WRITE 'bar'.",
		"  ENDMETHOD.",
		"ENDCLASS.",
	}
	f.sources["CLASS/ZCL_SLICE"] = clsLines
	f.sources["CLASS/ZCL_SLICE/section/public"] = []string{"PUBLIC SECTION.", "  METHODS foo."}
	var unitCalls atomic.Int32
	f.onReq = func(w http.ResponseWriter, r *http.Request, body Object) bool {
		switch {
		case r.Method == "GET" && r.URL.Path == "/api/ide/outline/CLASS/ZCL_MISSING":
			writeAbsent(w, "Class not found", "OBJECT_NOT_EXISTING")
			return true
		case r.Method == "GET" && r.URL.Path == "/api/ide/outline/CLASS/ZCL_SLICE":
			writeJSON(w, 200, Object{"objectType": "CLAS", "objectName": "ZCL_SLICE", "exists": true, "status": "OK", "methods": []any{}})
			return true
		case r.Method == "POST" && r.URL.Path == "/api/ide/definition":
			writeJSON(w, 200, Object{"targetType": "CLASS", "targetName": "ZCL_SLICE"})
			return true
		case r.Method == "POST" && r.URL.Path == "/api/ide/search/source":
			writeJSON(w, 200, Object{"matches": []any{Object{"name": "ZCL_SLICE"}}, "skippedObjects": []any{}})
			return true
		case r.Method == "GET" && strings.HasPrefix(r.URL.Path, "/api/ide/where-used/"):
			writeJSON(w, 200, Object{
				"objectName": "ZCL_SLICE",
				"hits": []any{
					Object{
						"objectType": "PROG", "objectName": "ZCL_CALLER====================CM001", "include": "ZCL_CALLER====================CM001",
						"sourceReadError": "auth " + testPassword,
						"snippets":        []any{Object{"snippet": "METHOD run_job.\n  CALL METHOD zcl_slice=>foo.\nENDMETHOD."}},
					},
					Object{"objectType": "PROG", "objectName": "ZCL_CALLER====================CCAU"},
				},
			})
			return true
		case r.Method == "GET" && r.URL.Path == "/api/ide/tables/MARA/definition":
			writeJSON(w, 200, Object{"name": "MARA", "fields": []any{Object{"name": "MATNR"}}})
			return true
		case r.Method == "GET" && r.URL.Path == "/api/ide/tables/MARA/data":
			if strings.Contains(r.URL.Query().Get("where"), "BADWHERE") {
				writeJSON(w, 400, Object{"code": "OPTION_NOT_VALID", "detail": "bad where"})
				return true
			}
			writeJSON(w, 200, Object{"name": "MARA", "fields": []string{"MATNR"}, "rows": []Object{{"MATNR": "M1 " + testPassword}}})
			return true
		case r.Method == "POST" && r.URL.Path == "/api/ide/unit/CLASS/ZCL_ZERO":
			unitCalls.Add(1)
			writeJSON(w, 200, Object{"type": "CLASS", "name": "ZCL_ZERO", "runMode": "A", "testsFound": true, "passed": true, "status": float64(0), "failureCount": float64(0), "executedMethods": float64(0), "details": []any{"0 methods, 0 failures", "CCAU include inactive"}})
			return true
		case r.Method == "GET" && r.URL.Path == "/api/ide/tables/T100/data":
			writeJSON(w, 200, Object{"name": "T100", "rows": []Object{
				{"ARBGB": "ZMSG", "SPRSL": "R", "MSGNR": "002", "TEXT": "Second"},
				{"ARBGB": "ZMSG", "SPRSL": "R", "MSGNR": "001", "TEXT": "First"},
			}})
			return true
		case r.Method == "GET" && r.URL.Path == "/api/ide/history/REPORT/ZREP":
			writeJSON(w, 200, Object{"type": "REPORT", "name": "ZREP", "total": 1, "moments": []Object{{"at": "20260101120000", "trkorr": testTransport, "text": "t", "author": testUser, "parts": []string{"REPS"}, "wholeObject": true}}})
			return true
		case r.Method == "GET" && r.URL.Path == "/api/ide/history/REPORT/ZREP/source":
			writeJSON(w, 200, Object{"type": "REPORT", "name": "ZREP", "lines": []string{"REPORT zrep."}, "etag": ""})
			return true
		case r.Method == "GET" && r.URL.Path == "/api/ide/locks/CLASS/ZCL_SLICE":
			writeJSON(w, 200, Object{"type": "CLASS", "name": "ZCL_SLICE", "locked": true, "owner": "ALICE", "own": false, "tcode": "SE24", "timestamp": "20260101", "object": "E_CLAS"})
			return true
		}
		return false
	}
	origDelay := unitZeroMethodsRetryDelay
	unitZeroMethodsRetryDelay = time.Millisecond
	t.Cleanup(func() { unitZeroMethodsRetryDelay = origDelay })

	wf, _ := newTestWF(t, f, false)

	// Connection info & read source slicing + include alias CU -> section
	info := mustCallOK(t, wf, "sap_connection_info", nil)
	if str(info, "system") != testSystem || boolean(info, "writeEnabled") {
		t.Fatalf("bad connection info: %#v", info)
	}
	sliced := mustCallOK(t, wf, "sap_read_source", map[string]any{"type": "CLASS", "name": "ZCL_SLICE", "symbol": "foo", "includeContext": true, "contextNeighbors": 1})
	if !boolean(sliced, "sliced") || !strings.EqualFold(str(sliced, "symbol"), "foo") || len(list(sliced, "slices")) == 0 {
		t.Fatalf("expected sliced source: %#v", sliced)
	}
	secRes := mustCallOK(t, wf, "sap_read_source", map[string]any{"type": "CLASS", "name": "ZCL_SLICE=====================CU"})
	if str(secRes, "section") != "public" {
		t.Fatalf("expected CU section auto-resolution: %#v", secRes)
	}

	// Outline & ClassOverview exists:false on absent
	if boolean(mustCallOK(t, wf, "sap_outline", map[string]any{"name": "ZCL_MISSING", "type": "CLASS"}), "exists") {
		t.Fatal("expected exists=false on missing outline")
	}
	if boolean(mustCallOK(t, wf, "sap_class_overview", map[string]any{"name": "ZCL_MISSING"}), "exists") {
		t.Fatal("expected exists=false on missing overview")
	}
	mustCallOK(t, wf, "sap_outline", map[string]any{"name": "ZCL_SLICE", "type": "CLASS"})
	mustCallOK(t, wf, "sap_definition", map[string]any{"symbol": "ZCL_SLICE"})
	mustCallOK(t, wf, "sap_source_search", map[string]any{"query": "WRITE", "packages": []string{"zpkg"}})

	// WhereUsed classPart + methodName extraction + redaction
	wu := mustCallOK(t, wf, "sap_where_used", map[string]any{"name": "ZCL_SLICE", "type": "CLASS"})
	hits := list(wu, "hits")
	h0, h1 := hits[0].(Object), hits[1].(Object)
	if str(h0, "classPart") != "method" || str(h0, "methodName") != "RUN_JOB" || strings.Contains(str(h0, "sourceReadError"), testPassword) || str(h1, "classPart") != "testclasses" {
		t.Fatalf("unexpected where-used enrichment: %#v", hits)
	}

	// Table definition, table data redaction, WHERE error
	mustCallOK(t, wf, "sap_table_definition", map[string]any{"table": "MARA"})
	td := mustCallOK(t, wf, "sap_table_data", map[string]any{"table": "MARA", "fields": "MATNR"})
	if row := list(td, "rows")[0].(Object); strings.Contains(str(row, "MATNR"), testPassword) {
		t.Fatalf("table data leaked password: %#v", row)
	}
	wErr := mustCallErr(t, wf, "sap_table_data", map[string]any{"table": "MARA", "where": "MATNR = 'BADWHERE'"}, "HTTP_400")
	if !strings.Contains(str(wErr, "message"), "72 characters") {
		t.Fatalf("expected RFC_READ_TABLE hint, got %#v", wErr)
	}
	mustCallErr(t, wf, "sap_table_data", map[string]any{"table": "MARA", "where": "MATNR = '" + strings.Repeat("X", 80) + "'"}, "")

	// Unit tests: 0 executed methods -> retry -> forced passed=false + CCAU inactive warning
	unitRes := mustCallOK(t, wf, "sap_run_unit_tests", map[string]any{"type": "CLASS", "name": "ZCL_ZERO"})
	if unitCalls.Load() != 2 || boolean(unitRes, "passed") || !strings.Contains(str(unitRes, "warning"), "CCAU") {
		t.Fatalf("unexpected unit test result: calls=%d res=%#v", unitCalls.Load(), unitRes)
	}

	// Message class sorted + History + ReadLockStatus metadata
	msag := mustCallOK(t, wf, "sap_read_message_class", map[string]any{"name": "zmsg"})
	if msgs := list(msag, "messages"); len(msgs) != 2 || str(msgs[0].(Object), "number") != "001" {
		t.Fatalf("unexpected sorted messages: %#v", msag)
	}
	mustCallOK(t, wf, "sap_list_object_history", map[string]any{"type": "REPORT", "name": "ZREP"})
	mustCallOK(t, wf, "sap_read_history_source", map[string]any{"type": "REPORT", "name": "ZREP", "at": "20260101120000"})
	ls, err := wf.API.ReadLockStatus(context.Background(), "CLASS", "ZCL_SLICE")
	if err != nil || !ls.Locked || *ls.Transaction != "SE24" || *ls.Since != "20260101" || *ls.LockObject != "E_CLAS" {
		t.Fatalf("unexpected ReadLockStatus: %+v err=%v", ls, err)
	}
}

func TestRepositoryChildrenEnrichmentFallbackAndCancellation(t *testing.T) {
	t.Parallel()
	f := newFakeSAP()
	var failTables atomic.Bool
	f.onReq = func(w http.ResponseWriter, r *http.Request, _ Object) bool {
		switch r.URL.Path {
		case "/api/ide/packages/ZROOT/children":
			writeJSON(w, 200, []Object{{"name": "ZCL_A", "type": "CLAS", "devclass": "ZROOT", "description": ""}})
			return true
		case "/api/ide/function-groups/modules":
			writeJSON(w, 200, []Object{{"name": "Z_FM1", "type": "FUNC", "devclass": "ZFG", "description": "FM"}})
			return true
		case "/api/ide/tables/TDEVC/data":
			if failTables.Load() {
				writeJSON(w, 500, Object{"detail": "unavailable"})
				return true
			}
			writeJSON(w, 200, Object{"name": "TDEVC", "rows": []Object{{"DEVCLASS": "ZSUB"}}})
			return true
		case "/api/ide/tables/TADIR/data":
			if failTables.Load() {
				writeJSON(w, 500, Object{"detail": "unavailable"})
				return true
			}
			writeJSON(w, 200, Object{"name": "TADIR", "rows": []Object{{"OBJECT": "CLAS", "OBJ_NAME": "ZCL_A"}}})
			return true
		case "/api/ide/tables/SEOCLASSTX/data":
			writeJSON(w, 200, Object{"name": "SEOCLASSTX", "fields": []string{"CLSNAME", "LANGU", "DESCRIPT"}, "rows": []Object{
				{"CLSNAME": "ZCL_A", "LANGU": "E", "DESCRIPT": "English desc"},
				{"CLSNAME": "ZCL_A", "LANGU": "R", "DESCRIPT": "Russian desc"},
			}})
			return true
		case "/api/ide/tables/TDEVCT/data":
			writeJSON(w, 200, Object{"name": "TDEVCT", "fields": []string{"DEVCLASS", "SPRAS", "CTEXT"}, "rows": []Object{{"DEVCLASS": "ZSUB", "SPRAS": "E", "CTEXT": "Sub"}}})
			return true
		}
		return false
	}
	wf, _ := newTestWF(t, f, false)
	// DEVC children with R preferred over E description enrichment
	res := mustCallOK(t, wf, "sap_repository_children", map[string]any{"type": "DEVC", "name": "ZROOT"})
	objs := list(res, "objects")
	if len(objs) != 2 || str(objs[1].(Object), "description") != "Russian desc" {
		t.Fatalf("unexpected enriched children: %#v", objs)
	}
	// FUGR modules
	fg := mustCallOK(t, wf, "sap_repository_children", map[string]any{"type": "FUGR", "name": "ZFG"})
	if len(list(fg, "objects")) != 1 {
		t.Fatalf("unexpected FUGR children: %#v", fg)
	}
	// Fallback to dedicated /children when TDEVC/TADIR unavailable
	failTables.Store(true)
	fb := mustCallOK(t, wf, "sap_repository_children", map[string]any{"type": "DEVC", "name": "ZROOT"})
	if !boolean(fb, "limitReached") || len(list(fb, "objects")) != 1 {
		t.Fatalf("expected dedicated children fallback: %#v", fb)
	}
	// Parent cancellation propagates from enrichRepositoryDescriptions
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if got, err := wf.API.enrichRepositoryDescriptions(ctx, Object{"objects": []any{Object{"name": "ZSUB", "type": "DEVC", "description": ""}}}); err == nil || got != nil {
		t.Fatalf("expected nil, CANCELLED on cancelled parent ctx, got %#v %v", got, err)
	}
}

func TestRunUnitTestsClassLevelAbortSkipsZeroMethodsDiagnostic(t *testing.T) {
	t.Parallel()
	f := newFakeSAP()
	var calls atomic.Int32
	f.onReq = func(w http.ResponseWriter, r *http.Request, _ Object) bool {
		if r.Method == "POST" && r.URL.Path == "/api/ide/unit/CLASS/ZCL_ABORT" {
			calls.Add(1)
			writeJSON(w, 200, Object{
				"type":            "CLASS",
				"name":            "ZCL_ABORT",
				"runMode":         "A",
				"testsFound":      true,
				"passed":          false,
				"status":          float64(4),
				"failureCount":    float64(1),
				"executedMethods": float64(0),
				"details": []any{
					"0 методов, 1 падений",
					"LTC_ORDER_SERVICE=>: ABORT — Runtime Error <ITAB_ILLEGAL_REG>",
				},
			})
			return true
		}
		return false
	}
	wf, _ := newTestWF(t, f, false)
	res := mustCallOK(t, wf, "sap_run_unit_tests", map[string]any{"type": "CLASS", "name": "ZCL_ABORT"})
	if calls.Load() != 1 {
		t.Fatalf("expected 1 unit call without zero-methods retry, got %d", calls.Load())
	}
	if str(res, "warning") != "" || str(res, "message") != "" {
		t.Fatalf("expected no zero-methods warning/message on class-level abort, got warning=%q message=%q", str(res, "warning"), str(res, "message"))
	}
	if res["testClassesStatus"] != nil {
		t.Fatalf("expected nil testClassesStatus on class-level abort, got %#v", res["testClassesStatus"])
	}
}
