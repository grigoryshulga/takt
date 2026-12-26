package engine

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"sap-ade-sidecar/internal/abapoutline"
	"sap-ade-sidecar/internal/protocol"
)

const testDummyETag = `"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"`

func handleCommonEnrichRoutes(w http.ResponseWriter, r *http.Request) bool {
	if r.Method != http.MethodGet {
		return false
	}
	switch r.URL.Path {
	case "/api/ide/bridge/status":
		_ = json.NewEncoder(w).Encode(map[string]any{"capabilities": map[string]any{"classTexts": false, "parameterTexts": false}})
	case "/api/ide/transports":
		_ = json.NewEncoder(w).Encode([]map[string]any{
			{"trkorr": "DEVK900001", "user": "DEVUSER", "date": "2026-12-09", "status": "D", "text": "Test TR", "strkorr": ""},
			{"trkorr": "DEVK900002", "user": "DEVUSER", "date": "2026-12-09", "status": "D", "text": "Test Task", "strkorr": "DEVK900001"},
		})
	case "/api/ide/transports/DEVK900001":
		_ = json.NewEncoder(w).Encode(map[string]any{"trkorr": "DEVK900001", "user": "DEVUSER", "date": "2026-12-09", "status": "D", "text": "Test TR", "strkorr": ""})
	case "/api/ide/transports/DEVK900001/objects":
		_ = json.NewEncoder(w).Encode([]map[string]any{})
	default:
		return false
	}
	return true
}

func TestExtractABAPClassDeclarations(t *testing.T) {
	t.Parallel()
	lines := []string{
		"CLASS zcl_sample DEFINITION PUBLIC FINAL CREATE PUBLIC.",
		"  PUBLIC SECTION.",
		"* Full line comment with METHODS fake_comment.",
		"    CLASS-METHODS:",
		"      class_constructor,",
		"      describe_by_data \" inline comment with comma, ignored",
		"        IMPORTING p_data TYPE any",
		"        RETURNING VALUE(p_descr_ref) TYPE REF TO cl_abap_typedescr",
		"        RAISING cx_sy_move_cast_error.",
		"    METHODS get_property",
		"      IMPORTING VALUE(iv_name) TYPE string DEFAULT 'a.b,c''d' iv_opt TYPE abap_bool OPTIONAL",
		"      EXPORTING ev_found TYPE abap_bool CHANGING cv_value TYPE any",
		"      RETURNING VALUE(rv_val) TYPE string EXCEPTIONS not_found.",
		"    METHODS is_instantiatable ABSTRACT RETURNING VALUE(rv_ok) TYPE abap_bool.",
		"    METHODS on_close FOR EVENT close OF cl_btn.",
		"    METHODS hook DEFAULT IGNORE.",
		"    METHODS !final_m FINAL RETURNING VALUE(rv_flag) TYPE abap_bool.",
		"    EVENTS: plain_event, value_changed EXPORTING VALUE(ev_new) TYPE string.",
		"    CLASS-EVENTS global_reset EXPORTING VALUE(ev_reason) TYPE string.",
		"ENDCLASS.",
		"CLASS lcl_helper DEFINITION.",
		"  PUBLIC SECTION.",
		"    METHODS class_constructor IMPORTING iv_fake TYPE i.",
		"ENDCLASS.",
		"CLASS zcl_sample IMPLEMENTATION.",
		"  METHOD get_property.",
		"*   METHODS should_not_be_parsed IMPORTING iv_x TYPE i.",
		"  ENDMETHOD.",
		"ENDCLASS.",
	}
	parsed := extractABAPClassDeclarationsFor(lines, "ZCL_SAMPLE")
	for name, want := range map[string]string{
		"CLASS_CONSTRUCTOR": "CLASS-METHODS class_constructor.",
		"DESCRIBE_BY_DATA":  "CLASS-METHODS describe_by_data IMPORTING p_data TYPE any RETURNING VALUE(p_descr_ref) TYPE REF TO cl_abap_typedescr RAISING cx_sy_move_cast_error.",
		"GET_PROPERTY":      "METHODS get_property IMPORTING VALUE(iv_name) TYPE string DEFAULT 'a.b,c''d' iv_opt TYPE abap_bool OPTIONAL EXPORTING ev_found TYPE abap_bool CHANGING cv_value TYPE any RETURNING VALUE(rv_val) TYPE string EXCEPTIONS not_found.",
		"IS_INSTANTIATABLE": "METHODS is_instantiatable ABSTRACT RETURNING VALUE(rv_ok) TYPE abap_bool.",
		"ON_CLOSE":          "METHODS on_close FOR EVENT close OF cl_btn.",
		"HOOK":              "METHODS hook DEFAULT IGNORE.",
		"FINAL_M":           "METHODS !final_m FINAL RETURNING VALUE(rv_flag) TYPE abap_bool.",
	} {
		if got := parsed.methods[name]; got != want {
			t.Errorf("method %s:\n got: %q\nwant: %q", name, got, want)
		}
	}
	for _, leaked := range []string{"FAKE_COMMENT", "SHOULD_NOT_BE_PARSED"} {
		if _, ok := parsed.methods[leaked]; ok {
			t.Errorf("%s leaked into parsed output", leaked)
		}
	}
	for name, want := range map[string]string{
		"PLAIN_EVENT":   "EVENTS plain_event.",
		"VALUE_CHANGED": "EVENTS value_changed EXPORTING VALUE(ev_new) TYPE string.",
		"GLOBAL_RESET":  "CLASS-EVENTS global_reset EXPORTING VALUE(ev_reason) TYPE string.",
	} {
		if got := parsed.events[name]; got != want {
			t.Errorf("event %s: got %q want %q", name, got, want)
		}
	}
	params := parseABAPMethodDeclarationParams(parsed.methods["GET_PROPERTY"])
	if len(params) != 6 || params[0].Name != "IV_NAME" || params[0].Direction != "IMPORTING" || params[0].TypeName != "STRING" ||
		params[4].Name != "RV_VAL" || params[4].Direction != "RETURNING" || params[5].Name != "NOT_FOUND" || params[5].Direction != "EXCEPTION" {
		t.Fatalf("unexpected parsed params: %#v", params)
	}
}

func TestHasABAPMethodParams(t *testing.T) {
	t.Parallel()
	for _, decl := range []string{
		"", "METHODS GET_PROPERTY.", "CLASS-METHODS DESCRIBE_BY_DATA.", "METHODS IS_INSTANTIATABLE ABSTRACT.",
		"CLASS-METHODS CLASS_CONSTRUCTOR .", `METHODS RUN. " IMPORTING iv_x TYPE i`,
		"METHODS !importing.", "METHODS RUN DEFAULT 'IMPORTING'.", "METHODS RUN DEFAULT `EXPORTING`.",
	} {
		if hasABAPMethodParams(decl) {
			t.Errorf("expected bare declaration %q -> false", decl)
		}
	}
	for _, decl := range []string{
		"METHODS RUN IMPORTING iv_x TYPE i.", "METHODS GET EXPORTING ev_y TYPE string.",
		"METHODS UPDATE CHANGING cv_row TYPE any.", "METHODS CHECK RETURNING VALUE(rv_ok) TYPE abap_bool.",
		"METHODS DO_WORK RAISING zcx_error.", "METHODS CALL_OLD EXCEPTIONS not_found.",
		"METHODS RUN \" inline comment\n  IMPORTING iv_x TYPE i.",
	} {
		if !hasABAPMethodParams(decl) {
			t.Errorf("expected declaration with params %q -> true", decl)
		}
	}
}

func TestHasABAPEventParams(t *testing.T) {
	t.Parallel()
	for _, decl := range []string{"", "EVENTS CHANGED.", "CLASS-EVENTS GLOBAL_RESET.", `EVENTS CHANGED. " EXPORTING VALUE(ev_id) TYPE string`, "EVENTS exporting."} {
		if hasABAPEventParams(decl) {
			t.Errorf("expected bare event %q -> false", decl)
		}
	}
	for _, decl := range []string{
		"EVENTS CHANGED EXPORTING VALUE(ev_id) TYPE string.",
		"CLASS-EVENTS GLOBAL_RESET EXPORTING VALUE(ev_reason) TYPE string.",
		"EVENTS CHANGED \" comment\n  EXPORTING VALUE(ev_id) TYPE string.",
	} {
		if !hasABAPEventParams(decl) {
			t.Errorf("expected event with params %q -> true", decl)
		}
	}
}

func TestClassOverviewEnrichesMethodDeclarationsAndGracefulFallback(t *testing.T) {
	t.Parallel()
	var (
		mu             sync.Mutex
		sourceCalls    []string
		tableDataCalls atomic.Int32
		failAllSources atomic.Bool
		failPublicSec  atomic.Bool
	)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if handleCommonEnrichRoutes(w, r) {
			return
		}
		p := r.URL.Path
		switch {
		case r.Method == http.MethodGet && p == "/api/ide/class/ZCL_PARAMS/overview":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"name": "ZCL_PARAMS", "objectType": "CLAS", "final": false, "abstract": true,
				"interfaces": []any{map[string]any{"name": "ZIF_RUNNER"}},
				"methods": []any{
					map[string]any{"name": "DESCRIBE_BY_DATA", "exposure": "PUBLIC", "static": true, "declaration": "CLASS-METHODS DESCRIBE_BY_DATA."},
					map[string]any{"name": "GET_PROPERTY", "exposure": "PROTECTED", "declaration": "METHODS GET_PROPERTY."},
					map[string]any{"name": "IS_INSTANTIATABLE", "exposure": "PUBLIC", "declaration": "METHODS IS_INSTANTIATABLE ABSTRACT."},
					map[string]any{"name": "ON_CLOSE", "exposure": "PUBLIC", "declaration": "METHODS ON_CLOSE."},
					map[string]any{"name": "CLASS_CONSTRUCTOR", "exposure": "PUBLIC", "static": true, "declaration": "CLASS-METHODS CLASS_CONSTRUCTOR ."},
					map[string]any{"name": "REDEF_METHOD", "exposure": "PROTECTED", "redefinition": true, "declaration": "METHODS REDEF_METHOD REDEFINITION."},
					map[string]any{"name": "ZIF_RUNNER~RUN", "exposure": "PUBLIC", "interfaceName": "ZIF_RUNNER", "declaration": "METHODS ZIF_RUNNER~RUN."},
				},
				"attributes": []any{}, "events": []any{map[string]any{"name": "CHANGED", "exposure": "PUBLIC", "declaration": "EVENTS CHANGED."}},
				"types": []any{}, "aliases": []any{}, "inactive": false, "parameters": []any{},
			})
		case r.Method == http.MethodGet && p == "/api/ide/class/ZIF_RUNNER/overview":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"name": "ZIF_RUNNER", "objectType": "INTF", "interfaces": []any{},
				"methods":    []any{map[string]any{"name": "RUN", "exposure": "PUBLIC", "declaration": "METHODS RUN."}},
				"attributes": []any{}, "events": []any{}, "types": []any{}, "aliases": []any{}, "inactive": false, "parameters": []any{},
			})
		case r.Method == http.MethodGet && strings.HasPrefix(p, "/api/ide/source/"):
			mu.Lock()
			sourceCalls = append(sourceCalls, p)
			mu.Unlock()
			if failAllSources.Load() {
				w.WriteHeader(http.StatusInternalServerError)
				_ = json.NewEncoder(w).Encode(map[string]any{"code": "HTTP_500", "message": "boom"})
				return
			}
			switch p {
			case "/api/ide/source/CLASS/ZCL_PARAMS/section/public":
				if failPublicSec.Load() {
					w.WriteHeader(http.StatusNotFound)
					_ = json.NewEncoder(w).Encode(map[string]any{"code": "NOT_FOUND", "message": "no section"})
					return
				}
				_ = json.NewEncoder(w).Encode(map[string]any{
					"type": "CLASS", "name": "ZCL_PARAMS", "section": "public", "etag": testDummyETag,
					"lines": []string{
						"  PUBLIC SECTION.", "    CLASS-METHODS: class_constructor, describe_by_data IMPORTING p_data TYPE any RETURNING VALUE(p_descr_ref) TYPE REF TO cl_abap_typedescr.",
						"    METHODS is_instantiatable ABSTRACT RETURNING VALUE(rv_ok) TYPE abap_bool.",
						"    METHODS on_close FOR EVENT close OF cl_btn.",
						"    EVENTS changed EXPORTING VALUE(ev_id) TYPE string.",
					},
				})
			case "/api/ide/source/CLASS/ZCL_PARAMS/section/protected":
				_ = json.NewEncoder(w).Encode(map[string]any{
					"type": "CLASS", "name": "ZCL_PARAMS", "section": "protected", "etag": testDummyETag,
					"lines": []string{"  PROTECTED SECTION.", "    METHODS get_property IMPORTING VALUE(iv_name) TYPE string DEFAULT 'x' RETURNING VALUE(rv_val) TYPE string RAISING zcx_demo."},
				})
			case "/api/ide/source/CLASS/ZCL_PARAMS":
				_ = json.NewEncoder(w).Encode(map[string]any{
					"type": "CLASS", "name": "ZCL_PARAMS", "etag": testDummyETag,
					"lines": []string{
						"CLASS zcl_params DEFINITION PUBLIC ABSTRACT.", "  PUBLIC SECTION.",
						"    CLASS-METHODS describe_by_data IMPORTING p_data TYPE any RETURNING VALUE(p_descr_ref) TYPE REF TO cl_abap_typedescr.",
						"    METHODS is_instantiatable ABSTRACT RETURNING VALUE(rv_ok) TYPE abap_bool.",
						"    EVENTS changed EXPORTING VALUE(ev_id) TYPE string.", "  PROTECTED SECTION.",
						"    METHODS get_property IMPORTING VALUE(iv_name) TYPE string RETURNING VALUE(rv_val) TYPE string.", "ENDCLASS.",
					},
				})
			case "/api/ide/source/INTERFACE/ZIF_RUNNER":
				_ = json.NewEncoder(w).Encode(map[string]any{
					"type": "INTERFACE", "name": "ZIF_RUNNER", "etag": testDummyETag,
					"lines": []string{"INTERFACE zif_runner PUBLIC.", "  METHODS run IMPORTING iv_mode TYPE char1 OPTIONAL EXPORTING ev_rc TYPE i.", "ENDINTERFACE."},
				})
			default:
				w.WriteHeader(http.StatusNotFound)
			}
		case r.Method == http.MethodGet && strings.HasPrefix(p, "/api/ide/tables/"):
			tableDataCalls.Add(1)
			_ = json.NewEncoder(w).Encode(map[string]any{"fields": []any{"CLSNAME"}, "rows": []any{}})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	eng, _, cleanup := setupBoundEngineForPackageA(t, srv.URL, initTempGitWorktree(t), true)
	defer cleanup()
	ctx := withCallerFocus(context.Background(), &protocol.RpcCaller{WorkspaceId: "ws-1", ThreadId: "thread-pkg-a"})
	rc, err := eng.activeContext(ctx, "ws-1", true)
	if err != nil {
		t.Fatalf("activeContext: %v", err)
	}
	profile := rc.toViewsContext().Profile

	// 1. PRD-mode enrichment (allowTableEnrich=false): 0 SE16 calls, methods/events/interface enriched.
	res, err := eng.readEnrichedClassOverviewWithOpts(ctx, profile, "ZCL_PARAMS", false)
	if err != nil || tableDataCalls.Load() != 0 {
		t.Fatalf("PRD enrichment err=%v tableCalls=%d", err, tableDataCalls.Load())
	}
	methodsByName := map[string]string{}
	for _, raw := range res["methods"].([]any) {
		m := raw.(map[string]any)
		methodsByName[strFromMap(m, "name")] = strFromMap(m, "declaration")
	}
	for name, wantSub := range map[string]string{
		"DESCRIBE_BY_DATA": "IMPORTING p_data TYPE any", "GET_PROPERTY": "RAISING zcx_demo",
		"IS_INSTANTIATABLE": "RETURNING VALUE(rv_ok) TYPE abap_bool", "ZIF_RUNNER~RUN": "IMPORTING iv_mode TYPE char1 OPTIONAL",
	} {
		if !strings.Contains(methodsByName[name], wantSub) {
			t.Fatalf("%s not enriched: %q", name, methodsByName[name])
		}
	}
	if methodsByName["ON_CLOSE"] != "METHODS on_close FOR EVENT close OF cl_btn." ||
		methodsByName["CLASS_CONSTRUCTOR"] != "CLASS-METHODS CLASS_CONSTRUCTOR ." ||
		methodsByName["REDEF_METHOD"] != "METHODS REDEF_METHOD REDEFINITION." {
		t.Fatalf("unexpected special method decls: %#v", methodsByName)
	}
	if evDecl := strFromMap(res["events"].([]any)[0].(map[string]any), "declaration"); !strings.Contains(evDecl, "EXPORTING VALUE(ev_id) TYPE string") {
		t.Fatalf("event CHANGED not enriched: %q", evDecl)
	}
	mu.Lock()
	for _, call := range sourceCalls {
		if strings.HasSuffix(call, "/section/private") {
			t.Errorf("unexpected fetch of private section: %v", sourceCalls)
		}
	}
	sourceCalls = nil
	mu.Unlock()

	// 2. INTERFACE object enrichment.
	intfRes, err := eng.readEnrichedClassOverviewWithOpts(ctx, profile, "ZIF_RUNNER", false)
	if err != nil || !strings.Contains(strFromMap(intfRes["methods"].([]any)[0].(map[string]any), "declaration"), "EXPORTING ev_rc TYPE i") {
		t.Fatalf("interface overview err=%v res=%#v", err, intfRes)
	}

	// 3. Fallback to full class source when a targeted section fails.
	failPublicSec.Store(true)
	mu.Lock()
	sourceCalls = nil
	mu.Unlock()
	fbRes, err := eng.readEnrichedClassOverviewWithOpts(ctx, profile, "ZCL_PARAMS", false)
	if err != nil {
		t.Fatalf("section fallback failed: %v", err)
	}
	if decl := strFromMap(fbRes["methods"].([]any)[0].(map[string]any), "declaration"); !strings.Contains(decl, "IMPORTING p_data TYPE any") {
		t.Fatalf("full-class fallback failed: %q", decl)
	}
	mu.Lock()
	sawFull := strings.Contains(strings.Join(sourceCalls, ","), "/api/ide/source/CLASS/ZCL_PARAMS")
	mu.Unlock()
	if !sawFull {
		t.Fatalf("expected fallback call to full class source, got %v", sourceCalls)
	}
	failPublicSec.Store(false)

	// 4. Graceful fallback when sap_read_source fails completely.
	failAllSources.Store(true)
	errRes, err := eng.readEnrichedClassOverviewWithOpts(ctx, profile, "ZCL_PARAMS", false)
	if err != nil || strFromMap(errRes["methods"].([]any)[0].(map[string]any), "declaration") != "CLASS-METHODS DESCRIBE_BY_DATA." {
		t.Fatalf("graceful fallback failed: err=%v res=%#v", err, errRes)
	}
	failAllSources.Store(false)

	// 5. Fast path: 0 extra sap_read_source calls when overview already contains parameter declarations.
	mu.Lock()
	sourceCalls = nil
	mu.Unlock()
	alreadyFull := map[string]any{
		"name": "ZCL_FULL", "objectType": "CLAS",
		"methods": []any{
			map[string]any{"name": "RUN", "exposure": "PUBLIC", "declaration": "METHODS RUN IMPORTING iv_x TYPE i."},
			map[string]any{"name": "REDEF", "exposure": "PUBLIC", "redefinition": true, "declaration": "METHODS REDEF REDEFINITION."},
		},
		"events": []any{map[string]any{"name": "DONE", "exposure": "PUBLIC", "declaration": "EVENTS DONE EXPORTING VALUE(ev_ok) TYPE abap_bool."}},
	}
	gotFull := eng.enrichClassOverviewDeclarations(ctx, profile, "ZCL_FULL", alreadyFull)
	mu.Lock()
	nCalls := len(sourceCalls)
	mu.Unlock()
	if nCalls != 0 || fmt.Sprintf("%p", gotFull) != fmt.Sprintf("%p", alreadyFull) {
		t.Fatalf("expected fast path (0 calls, same ptr): calls=%d", nCalls)
	}
}

func TestClassInspectorCachesEnrichmentDeduplicatesAndCapsConcurrency(t *testing.T) {
	t.Parallel()
	var (
		sourceCalls, seometarelCalls, seoclasstxCalls, inFlight, maxInFlight atomic.Int32
		concStarted, concRelease                                             = make(chan struct{}), make(chan struct{})
		concOnce                                                             sync.Once
	)
	recordInFlight := func() func() {
		cur := inFlight.Add(1)
		for prev := maxInFlight.Load(); cur > prev && !maxInFlight.CompareAndSwap(prev, cur); prev = maxInFlight.Load() {
		}
		return func() { inFlight.Add(-1) }
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if handleCommonEnrichRoutes(w, r) {
			return
		}
		p := r.URL.Path
		switch {
		case r.Method == http.MethodGet && strings.HasPrefix(p, "/api/ide/class/") && strings.HasSuffix(p, "/overview"):
			cls := strings.TrimSuffix(strings.TrimPrefix(p, "/api/ide/class/"), "/overview")
			methods := []any{map[string]any{"name": "RUN", "exposure": "PUBLIC", "declaration": "METHODS RUN."}}
			if cls == "ZCL_WIDE" {
				for i := 1; i <= 6; i++ {
					intf := fmt.Sprintf("ZIF_W%02d", i)
					methods = append(methods, map[string]any{"name": intf + "~DO_IT", "exposure": "PUBLIC", "interfaceName": intf, "declaration": fmt.Sprintf("METHODS %s~DO_IT.", intf)})
				}
			}
			_ = json.NewEncoder(w).Encode(map[string]any{
				"name": cls, "objectType": "CLAS", "interfaces": []any{}, "methods": methods,
				"attributes": []any{}, "events": []any{}, "types": []any{}, "aliases": []any{}, "inactive": false, "parameters": []any{},
			})
		case r.Method == http.MethodGet && strings.HasPrefix(p, "/api/ide/source/"):
			defer recordInFlight()()
			sourceCalls.Add(1)
			if strings.HasPrefix(p, "/api/ide/source/INTERFACE/") {
				intf := strings.TrimPrefix(p, "/api/ide/source/INTERFACE/")
				_ = json.NewEncoder(w).Encode(map[string]any{"type": "INTERFACE", "name": intf, "etag": testDummyETag, "lines": []string{"INTERFACE " + intf + " PUBLIC.", "  METHODS do_it IMPORTING iv_x TYPE i.", "ENDINTERFACE."}})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"type": "CLASS", "name": "ZCL_FAST", "section": "public", "etag": testDummyETag, "lines": []string{"  PUBLIC SECTION.", "    METHODS run IMPORTING iv_id TYPE string RETURNING VALUE(rv_ok) TYPE abap_bool."}})
		case r.Method == http.MethodGet && p == "/api/ide/tables/SEOMETAREL/data":
			defer recordInFlight()()
			seometarelCalls.Add(1)
			where := r.URL.Query().Get("where")
			if strings.Contains(where, "ZCL_CONC") {
				concOnce.Do(func() { close(concStarted) })
				<-concRelease
			}
			var rows []map[string]string
			if strings.Contains(where, "ZCL_WIDE") {
				for i := 1; i <= 60; i++ {
					rows = append(rows, map[string]string{"CLSNAME": fmt.Sprintf("ZCL_SUB_%03d", i)})
				}
			} else {
				rows = []map[string]string{{"CLSNAME": "ZCL_SUB_A"}, {"CLSNAME": "ZCL_SUB_B"}}
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"name": "SEOMETAREL", "fields": []string{"CLSNAME"}, "rows": rows})
		case r.Method == http.MethodGet && p == "/api/ide/tables/SEOCLASSTX/data":
			defer recordInFlight()()
			seoclasstxCalls.Add(1)
			where := r.URL.Query().Get("where")
			var rows []map[string]string
			if strings.Contains(where, "ZCL_SUB_A") {
				rows = []map[string]string{{"CLSNAME": "ZCL_SUB_A", "LANGU": "R", "DESCRIPT": "Подкласс A"}, {"CLSNAME": "ZCL_SUB_B", "LANGU": "E", "DESCRIPT": "Subclass B"}}
			} else {
				for i := 1; i <= 60; i++ {
					if cls := fmt.Sprintf("ZCL_SUB_%03d", i); strings.Contains(where, cls) {
						rows = append(rows, map[string]string{"CLSNAME": cls, "LANGU": "E", "DESCRIPT": "Desc " + cls})
					}
				}
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"name": "SEOCLASSTX", "fields": []string{"CLSNAME", "LANGU", "DESCRIPT"}, "rows": rows})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	worktree := initTempGitWorktree(t)
	eng, _, cleanup := setupBoundEngineForPackageA(t, srv.URL, worktree, true)
	defer cleanup()
	eng.classInspectorEnrichTimeout = 30 * time.Second
	if _, err := abapoutline.LoadLanguage(); err != nil {
		t.Fatalf("abapoutline.LoadLanguage: %v", err)
	}
	caller := &protocol.RpcCaller{WorkspaceId: "ws-1", ThreadId: "thread-pkg-a"}
	ctx := withCallerFocus(context.Background(), caller)

	// 1. Repeated rpcClassOverview hits cache with 0 extra enrichment calls.
	raw1, err := eng.rpcClassOverview(ctx, json.RawMessage(`{"workspaceId":"ws-1","name":"ZCL_FAST"}`), caller)
	if err != nil {
		t.Fatalf("1st rpcClassOverview: %v", err)
	}
	ov1 := mustDecodeMap(t, raw1)
	if subs, _ := ov1["subClasses"].([]any); len(subs) != 2 || !strings.Contains(strFromMap(ov1["methods"].([]any)[0].(map[string]any), "declaration"), "IMPORTING iv_id TYPE string") {
		t.Fatalf("unexpected 1st overview: %#v", ov1)
	}
	src1, rel1, tx1 := sourceCalls.Load(), seometarelCalls.Load(), seoclasstxCalls.Load()
	if src1 == 0 || rel1 != 1 || tx1 != 1 {
		t.Fatalf("unexpected 1st counts: src=%d rel=%d tx=%d", src1, rel1, tx1)
	}
	raw2, err := eng.rpcClassOverview(ctx, json.RawMessage(`{"workspaceId":"ws-1","name":"ZCL_FAST"}`), caller)
	if err != nil {
		t.Fatalf("2nd rpcClassOverview: %v", err)
	}
	if ov2 := mustDecodeMap(t, raw2); len(ov2["subClasses"].([]any)) != 2 || sourceCalls.Load() != src1 || seometarelCalls.Load() != rel1 || seoclasstxCalls.Load() != tx1 {
		t.Fatalf("expected 0 extra calls on cached reopen")
	}

	// 2. MCP sap_class_overview warms cache for rpcClassOverview.
	_, _ = invokeMCPForTest(t, eng, worktree, "sap_class_overview", map[string]any{"name": "ZCL_MCP_WARM"})
	srcM, relM, txM := sourceCalls.Load(), seometarelCalls.Load(), seoclasstxCalls.Load()
	rawWarm, err := eng.rpcClassOverview(ctx, json.RawMessage(`{"workspaceId":"ws-1","name":"ZCL_MCP_WARM"}`), caller)
	if err != nil || len(mustDecodeMap(t, rawWarm)["subClasses"].([]any)) != 2 || sourceCalls.Load() != srcM || seometarelCalls.Load() != relM || seoclasstxCalls.Load() != txM {
		t.Fatalf("expected 0 extra calls after MCP warmup: err=%v", err)
	}

	// 3. Singleflight deduplication on concurrent rpcClassOverview.
	relBefore := seometarelCalls.Load()
	var concWG sync.WaitGroup
	concErrs := make([]error, 2)
	concSubs := make([]int, 2)
	for i := range 2 {
		concWG.Add(1)
		go func(i int) {
			defer concWG.Done()
			r, err := eng.rpcClassOverview(ctx, json.RawMessage(`{"workspaceId":"ws-1","name":"ZCL_CONC"}`), caller)
			if err != nil {
				concErrs[i] = err
				return
			}
			concSubs[i] = len(mustDecodeMap(t, r)["subClasses"].([]any))
		}(i)
	}
	<-concStarted
	close(concRelease)
	concWG.Wait()
	if concErrs[0] != nil || concErrs[1] != nil || concSubs[0] != 2 || concSubs[1] != 2 || seometarelCalls.Load()-relBefore != 1 {
		t.Fatalf("singleflight failed: errs=%v subs=%v delta=%d", concErrs, concSubs, seometarelCalls.Load()-relBefore)
	}

	// 4. Concurrency cap <= 3 (CPIC #194).
	maxInFlight.Store(0)
	rawWide, err := eng.rpcClassOverview(ctx, json.RawMessage(`{"workspaceId":"ws-1","name":"ZCL_WIDE"}`), caller)
	if err != nil || len(mustDecodeMap(t, rawWide)["subClasses"].([]any)) != 60 || maxInFlight.Load() > maxClassOverviewEnrichConcurrency {
		t.Fatalf("wide class failed: err=%v peak=%d", err, maxInFlight.Load())
	}
}

func TestFetchClassOverviewDeclarationsCompletionSemantics(t *testing.T) {
	t.Parallel()
	var (
		failPublicSec, failFullClass, failInterface, cancelOnSec atomic.Bool
		cancelFnMu                                               sync.Mutex
		activeCancel                                             context.CancelFunc
	)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if handleCommonEnrichRoutes(w, r) {
			return
		}
		switch r.URL.Path {
		case "/api/ide/source/CLASS/ZCL_SEM/section/public":
			if cancelOnSec.Load() {
				cancelFnMu.Lock()
				if activeCancel != nil {
					activeCancel()
				}
				cancelFnMu.Unlock()
				<-r.Context().Done()
				return
			}
			if failPublicSec.Load() {
				w.WriteHeader(http.StatusNotFound)
				_ = json.NewEncoder(w).Encode(map[string]any{"code": "NOT_FOUND", "message": "no section"})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"type": "CLASS", "name": "ZCL_SEM", "section": "public", "etag": testDummyETag, "lines": []string{"  PUBLIC SECTION.", "    METHODS run IMPORTING iv_x TYPE i."}})
		case "/api/ide/source/CLASS/ZCL_SEM":
			if failFullClass.Load() {
				w.WriteHeader(http.StatusInternalServerError)
				_ = json.NewEncoder(w).Encode(map[string]any{"code": "HTTP_500", "message": "boom"})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"type": "CLASS", "name": "ZCL_SEM", "etag": testDummyETag, "lines": []string{"CLASS zcl_sem DEFINITION PUBLIC.", "  PUBLIC SECTION.", "    METHODS run IMPORTING iv_x TYPE i.", "ENDCLASS."}})
		case "/api/ide/source/INTERFACE/ZIF_SEM":
			if failInterface.Load() {
				w.WriteHeader(http.StatusInternalServerError)
				_ = json.NewEncoder(w).Encode(map[string]any{"code": "HTTP_500", "message": "boom"})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"type": "INTERFACE", "name": "ZIF_SEM", "etag": testDummyETag, "lines": []string{"INTERFACE zif_sem PUBLIC.", "  METHODS do_it IMPORTING iv_y TYPE i.", "ENDINTERFACE."}})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	eng, _, cleanup := setupBoundEngineForPackageA(t, srv.URL, initTempGitWorktree(t), true)
	defer cleanup()
	ctx := withCallerFocus(context.Background(), &protocol.RpcCaller{WorkspaceId: "ws-1", ThreadId: "thread-pkg-a"})
	rc, err := eng.activeContext(ctx, "ws-1", true)
	if err != nil {
		t.Fatalf("activeContext: %v", err)
	}
	profile := rc.toViewsContext().Profile
	ownNeed := []classOverviewMemberNeed{{index: 0, name: "RUN", short: "RUN", sec: "public"}}
	ownAndIntfNeed := append(ownNeed, classOverviewMemberNeed{index: 1, name: "ZIF_SEM~DO_IT", intfName: "ZIF_SEM", short: "DO_IT", sec: "public"})

	failPublicSec.Store(true)
	if val, ok := eng.fetchClassOverviewDeclarations(ctx, profile, "ZCL_SEM", true, false, ownNeed, nil, make(chan struct{}, 2)); !ok || !strings.Contains(val.ownDecls.methods["RUN"], "IMPORTING iv_x TYPE i") {
		t.Fatalf("section 404 fallback should be complete: ok=%v", ok)
	}
	failFullClass.Store(true)
	if _, ok := eng.fetchClassOverviewDeclarations(ctx, profile, "ZCL_SEM", true, false, ownNeed, nil, make(chan struct{}, 2)); ok {
		t.Fatalf("failed fallback must return complete=false")
	}
	failPublicSec.Store(false)
	failFullClass.Store(false)
	failInterface.Store(true)
	if _, ok := eng.fetchClassOverviewDeclarations(ctx, profile, "ZCL_SEM", true, false, ownAndIntfNeed, nil, make(chan struct{}, 2)); ok {
		t.Fatalf("partial interface failure must return complete=false")
	}
	failInterface.Store(false)
	canceledCtx, cancelNow := context.WithCancel(ctx)
	cancelNow()
	if _, ok := eng.fetchClassOverviewDeclarations(canceledCtx, profile, "ZCL_SEM", true, false, ownNeed, nil, make(chan struct{}, 2)); ok {
		t.Fatalf("pre-canceled context must return complete=false")
	}
	midCtx, midCancel := context.WithCancel(ctx)
	cancelFnMu.Lock()
	activeCancel = midCancel
	cancelFnMu.Unlock()
	cancelOnSec.Store(true)
	_, ok := eng.fetchClassOverviewDeclarations(midCtx, profile, "ZCL_SEM", true, false, ownNeed, nil, make(chan struct{}, 2))
	cancelOnSec.Store(false)
	midCancel()
	if ok {
		t.Fatalf("mid-request canceled section read must return complete=false")
	}
}

func TestClassEnrichmentCachesAfterContextExpiresPostFetch(t *testing.T) {
	t.Parallel()
	var sourceCalls, seometarelCalls, seoclasstxCalls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if handleCommonEnrichRoutes(w, r) {
			return
		}
		p := r.URL.Path
		switch {
		case r.Method == http.MethodGet && strings.HasPrefix(p, "/api/ide/source/CLASS/"):
			sourceCalls.Add(1)
			cls, sec, hasSec := strings.Cut(strings.TrimPrefix(p, "/api/ide/source/CLASS/"), "/section/")
			lines := []string{"CLASS " + cls + " DEFINITION PUBLIC.", "  PUBLIC SECTION.", "    METHODS run IMPORTING iv_id TYPE string RETURNING VALUE(rv_ok) TYPE abap_bool.", "ENDCLASS."}
			if hasSec && sec == "public" && (cls == "ZCL_SKIP_FALLBACK" || cls == "ZCL_FALLBACK_POST_CANCEL") {
				lines = []string{}
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"type": "CLASS", "name": cls, "section": sec, "etag": testDummyETag, "lines": lines})
		case r.Method == http.MethodGet && p == "/api/ide/tables/SEOMETAREL/data":
			seometarelCalls.Add(1)
			_ = json.NewEncoder(w).Encode(map[string]any{"name": "SEOMETAREL", "fields": []string{"CLSNAME"}, "rows": []map[string]string{{"CLSNAME": "ZCL_SUB_A"}, {"CLSNAME": "ZCL_SUB_B"}}})
		case r.Method == http.MethodGet && p == "/api/ide/tables/SEOCLASSTX/data":
			seoclasstxCalls.Add(1)
			_ = json.NewEncoder(w).Encode(map[string]any{"name": "SEOCLASSTX", "fields": []string{"CLSNAME", "LANGU", "DESCRIPT"}, "rows": []map[string]string{{"CLSNAME": "ZCL_SUB_A", "LANGU": "R", "DESCRIPT": "Подкласс A"}, {"CLSNAME": "ZCL_SUB_B", "LANGU": "E", "DESCRIPT": "Subclass B"}}})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer srv.Close()

	eng, _, cleanup := setupBoundEngineForPackageA(t, srv.URL, initTempGitWorktree(t), true)
	defer cleanup()
	baseCtx := withCallerFocus(context.Background(), &protocol.RpcCaller{WorkspaceId: "ws-1", ThreadId: "thread-pkg-a"})
	rc, err := eng.activeContext(baseCtx, "ws-1", true)
	if err != nil {
		t.Fatalf("activeContext: %v", err)
	}
	profile := rc.toViewsContext().Profile
	bareOverview := func(cls string) map[string]any {
		return map[string]any{"name": cls, "objectType": "CLAS", "methods": []any{map[string]any{"name": "RUN", "exposure": "PUBLIC", "declaration": "METHODS RUN."}}, "events": []any{}}
	}
	firstDecl := func(m map[string]any) string {
		return strFromMap(m["methods"].([]any)[0].(map[string]any), "declaration")
	}

	// 1. Post-fetch cancel caches declarations.
	ctx1, cancel1 := context.WithCancel(baseCtx)
	eng.onEnrichReadDone = func(tool string, _ map[string]any) {
		if tool == "sap_read_source" {
			cancel1()
		}
	}
	got1 := eng.enrichClassOverviewDeclarationsWithOpts(ctx1, profile, "ZCL_POST_FETCH_OK", bareOverview("ZCL_POST_FETCH_OK"), make(chan struct{}, maxClassOverviewEnrichConcurrency), true, true)
	cancel1()
	src1 := sourceCalls.Load()
	if ctx1.Err() == nil || src1 != 1 || !strings.Contains(firstDecl(got1), "IMPORTING iv_id TYPE string") {
		t.Fatalf("case 1 failed: src=%d decl=%q", src1, firstDecl(got1))
	}
	eng.onEnrichReadDone = nil
	if got1c := eng.enrichClassOverviewDeclarationsWithOpts(baseCtx, profile, "ZCL_POST_FETCH_OK", bareOverview("ZCL_POST_FETCH_OK"), make(chan struct{}, maxClassOverviewEnrichConcurrency), true, true); sourceCalls.Load() != src1 || !strings.Contains(firstDecl(got1c), "IMPORTING iv_id TYPE string") {
		t.Fatalf("case 1 cache miss")
	}

	// 2. Skipped fallback does not cache.
	ctx2, cancel2 := context.WithCancel(baseCtx)
	eng.onEnrichReadDone = func(tool string, _ map[string]any) {
		if tool == "sap_read_source" {
			cancel2()
		}
	}
	srcBefore2 := sourceCalls.Load()
	got2 := eng.enrichClassOverviewDeclarationsWithOpts(ctx2, profile, "ZCL_SKIP_FALLBACK", bareOverview("ZCL_SKIP_FALLBACK"), make(chan struct{}, maxClassOverviewEnrichConcurrency), true, true)
	cancel2()
	if sourceCalls.Load()-srcBefore2 != 1 || strings.Contains(firstDecl(got2), "IMPORTING") {
		t.Fatalf("case 2 failed: delta=%d decl=%q", sourceCalls.Load()-srcBefore2, firstDecl(got2))
	}
	eng.onEnrichReadDone = nil
	srcRetry2 := sourceCalls.Load()
	if got2r := eng.enrichClassOverviewDeclarationsWithOpts(baseCtx, profile, "ZCL_SKIP_FALLBACK", bareOverview("ZCL_SKIP_FALLBACK"), make(chan struct{}, maxClassOverviewEnrichConcurrency), true, true); sourceCalls.Load() == srcRetry2 || !strings.Contains(firstDecl(got2r), "IMPORTING iv_id TYPE string") {
		t.Fatalf("case 2 retry failed")
	}

	// 3. Fallback succeeds then ctx expires -> cached.
	ctx3, cancel3 := context.WithCancel(baseCtx)
	eng.onEnrichReadDone = func(tool string, args map[string]any) {
		if tool == "sap_read_source" && strFromMap(args, "section") == "" {
			cancel3()
		}
	}
	got3 := eng.enrichClassOverviewDeclarationsWithOpts(ctx3, profile, "ZCL_FALLBACK_POST_CANCEL", bareOverview("ZCL_FALLBACK_POST_CANCEL"), make(chan struct{}, maxClassOverviewEnrichConcurrency), true, true)
	cancel3()
	src3 := sourceCalls.Load()
	if ctx3.Err() == nil || !strings.Contains(firstDecl(got3), "IMPORTING iv_id TYPE string") {
		t.Fatalf("case 3 failed: decl=%q", firstDecl(got3))
	}
	eng.onEnrichReadDone = nil
	if got3c := eng.enrichClassOverviewDeclarationsWithOpts(baseCtx, profile, "ZCL_FALLBACK_POST_CANCEL", bareOverview("ZCL_FALLBACK_POST_CANCEL"), make(chan struct{}, maxClassOverviewEnrichConcurrency), true, true); sourceCalls.Load() != src3 || !strings.Contains(firstDecl(got3c), "IMPORTING iv_id TYPE string") {
		t.Fatalf("case 3 cache miss")
	}

	// 4. Hierarchy post-fetch expiry caches globalHierarchyCache.
	ctx4, cancel4 := context.WithCancel(baseCtx)
	eng.onEnrichReadDone = func(tool string, args map[string]any) {
		if tool == "sap_table_data" && strFromMap(args, "table") == "SEOCLASSTX" {
			cancel4()
		}
	}
	items4, ok4 := eng.enrichClassHierarchyWithOpts(ctx4, profile, "CLAS", "ZCL_HIER_POST_CANCEL", "2", make(chan struct{}, maxClassOverviewEnrichConcurrency), true, true)
	cancel4()
	rel4, tx4 := seometarelCalls.Load(), seoclasstxCalls.Load()
	if ctx4.Err() == nil || !ok4 || len(items4) != 2 {
		t.Fatalf("case 4 failed: ok=%v items=%#v", ok4, items4)
	}
	eng.onEnrichReadDone = nil
	if items4c, ok4c := eng.enrichClassHierarchyWithOpts(baseCtx, profile, "CLAS", "ZCL_HIER_POST_CANCEL", "2", make(chan struct{}, maxClassOverviewEnrichConcurrency), true, true); !ok4c || len(items4c) != 2 || seometarelCalls.Load() != rel4 || seoclasstxCalls.Load() != tx4 {
		t.Fatalf("case 4 cache miss")
	}
}
