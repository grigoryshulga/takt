package engine

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"sap-ade-sidecar/internal/abapoutline"
	"sap-ade-sidecar/internal/domain/policy"
)

type navLocksMockState struct {
	mu                        sync.Mutex
	defCalls                  []map[string]any
	ddicCalls, lockCalls      []string
	classCalls                map[string]int
	forceDefErr, forceDdicErr int
}

func newNavLocksMockSAPServer(t *testing.T) (*httptest.Server, *navLocksMockState) {
	t.Helper()
	st := &navLocksMockState{classCalls: make(map[string]int)}
	writeNF := func(w http.ResponseWriter, detail string) {
		w.WriteHeader(http.StatusNotFound)
		_ = json.NewEncoder(w).Encode(map[string]any{"status": 404, "title": "Object not found", "detail": detail, "rfcKey": "NOT_FOUND"})
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		sys, p := strings.ToUpper(strings.TrimSpace(r.Header.Get("X-SAP-System"))), r.URL.Path
		switch {
		case r.Method == http.MethodGet && p == "/api/ide/transports":
			_ = json.NewEncoder(w).Encode([]map[string]any{{"trkorr": "DEVK900100", "as4text": "Demo transport", "status": "D", "owner": "ALICE"}})
		case r.Method == http.MethodGet && p == "/api/ide/bridge/status":
			_ = json.NewEncoder(w).Encode(map[string]any{"installed": true})
		case r.Method == http.MethodPost && p == "/api/ide/definition":
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			st.mu.Lock()
			st.defCalls = append(st.defCalls, body)
			forced := st.forceDefErr
			st.mu.Unlock()
			if forced > 0 {
				w.WriteHeader(forced)
				_ = json.NewEncoder(w).Encode(map[string]any{"status": forced, "detail": "Simulated definition error"})
				return
			}
			sym, line := strings.ToUpper(strFromMap(body, "symbol")), strings.ToUpper(strFromMap(body, "lineText"))
			objType, objName := strings.ToUpper(strFromMap(body, "objectType")), strings.ToUpper(strFromMap(body, "objectName"))
			switch {
			case strings.Contains(line, "INCLUDE ZDEMO_TOP"):
				_ = json.NewEncoder(w).Encode(map[string]any{"targetType": "INCLUDE", "targetName": "ZDEMO_TOP"})
			case strings.Contains(line, "CALL FUNCTION 'Z_CALC_TOTAL'"):
				_ = json.NewEncoder(w).Encode(map[string]any{"targetType": "FUNCTION", "targetName": "Z_CALC_TOTAL"})
			case strings.Contains(line, "PERFORM CALC_TOTALS") && objType == "REPORT" && objName == "ZREP_DEMO":
				_ = json.NewEncoder(w).Encode(map[string]any{"targetType": "REPORT", "targetName": "ZREP_DEMO", "line": 42})
			case sym == "ZCL_ORDER_VALIDATOR=>VALIDATE":
				_ = json.NewEncoder(w).Encode(map[string]any{"targetType": "CLASS", "targetName": "ZCL_ORDER_VALIDATOR", "method": "VALIDATE"})
			case sym == "ZIF_PROCESSOR~PROCESS":
				_ = json.NewEncoder(w).Encode(map[string]any{"targetType": "INTERFACE", "targetName": "ZIF_PROCESSOR", "method": "PROCESS"})
			case sym == "ZCL_ORDER_VALIDATOR" || sym == "ZCL_DEMO":
				_ = json.NewEncoder(w).Encode(map[string]any{"targetType": "CLASS", "targetName": sym})
			default:
				writeNF(w, "Symbol not found on "+sys)
			}
		case r.Method == http.MethodGet && strings.HasPrefix(p, "/api/ide/ddic/"):
			st.mu.Lock()
			st.ddicCalls = append(st.ddicCalls, p)
			forced := st.forceDdicErr
			st.mu.Unlock()
			if forced > 0 {
				w.WriteHeader(forced)
				_ = json.NewEncoder(w).Encode(map[string]any{"status": forced, "detail": "Simulated DDIC error"})
				return
			}
			kind, name, _ := strings.Cut(strings.TrimPrefix(p, "/api/ide/ddic/"), "/")
			switch kind + "/" + name {
			case "TABL/MARA":
				_ = json.NewEncoder(w).Encode(map[string]any{"type": "TABL", "name": "MARA", "packageName": "MGA", "hash": strings.Repeat("a", 64), "tables": map[string]any{"DD02V": []map[string]any{{"TABNAME": "MARA", "TABCLASS": "TRANSP", "DDTEXT": "General Material Data"}}, "DD03P": []map[string]any{{"FIELDNAME": "MATNR", "ROLLNAME": "MATNR", "DDTEXT": "Material Number"}}}})
			case "TABL/ZST_ITEM":
				_ = json.NewEncoder(w).Encode(map[string]any{"type": "TABL", "name": "ZST_ITEM", "packageName": "ZPKG", "hash": strings.Repeat("b", 64), "tables": map[string]any{"DD02V": []map[string]any{{"TABNAME": "ZST_ITEM", "TABCLASS": "INTTAB", "DDTEXT": "Order item structure"}}}})
			case "DTEL/ZDE_STATUS":
				_ = json.NewEncoder(w).Encode(map[string]any{"type": "DTEL", "name": "ZDE_STATUS", "packageName": "ZPKG", "hash": strings.Repeat("c", 64), "tables": map[string]any{"DD04V": []map[string]any{{"ROLLNAME": "ZDE_STATUS", "DDTEXT": "Order processing status"}}}})
			case "DOMA/ZDO_FLAG":
				_ = json.NewEncoder(w).Encode(map[string]any{"type": "DOMA", "name": "ZDO_FLAG", "packageName": "ZPKG", "hash": strings.Repeat("d", 64), "tables": map[string]any{"DD01V": []map[string]any{{"DOMNAME": "ZDO_FLAG", "DDTEXT": "Boolean flag domain"}}}})
			default:
				writeNF(w, "DDIC object not found")
			}
		case r.Method == http.MethodGet && strings.HasPrefix(p, "/api/ide/structures/"):
			st.mu.Lock()
			st.ddicCalls = append(st.ddicCalls, p)
			forced := st.forceDdicErr
			st.mu.Unlock()
			if forced > 0 {
				w.WriteHeader(forced)
				_ = json.NewEncoder(w).Encode(map[string]any{"status": forced, "detail": "Simulated structure error"})
				return
			}
			if strings.TrimPrefix(p, "/api/ide/structures/") == "ZST_ITEM" {
				_ = json.NewEncoder(w).Encode(map[string]any{"name": "ZST_ITEM", "packageName": "ZPKG", "hash": strings.Repeat("e", 64), "tableClass": "INTTAB", "inactiveVersion": false, "description": "Order item structure", "components": []map[string]any{{"name": "AMOUNT", "type": "CURR", "description": "Item amount"}}})
				return
			}
			writeNF(w, "Structure not found")
		case r.Method == http.MethodGet && strings.HasPrefix(p, "/api/ide/tables/") && strings.HasSuffix(p, "/definition"):
			if strings.TrimSuffix(strings.TrimPrefix(p, "/api/ide/tables/"), "/definition") == "ZTAB_POOL" {
				_ = json.NewEncoder(w).Encode(map[string]any{"name": "ZTAB_POOL", "fields": []map[string]any{{"position": "0001", "fieldname": "KEY_FIELD", "datatype": "CHAR", "leng": "000010", "description": "Pooled key field"}}})
				return
			}
			writeNF(w, "Table definition not found")
		case r.Method == http.MethodGet && strings.HasPrefix(p, "/api/ide/class/") && strings.HasSuffix(p, "/overview"):
			name := strings.TrimSuffix(strings.TrimPrefix(p, "/api/ide/class/"), "/overview")
			st.mu.Lock()
			st.classCalls[name]++
			st.mu.Unlock()
			switch name {
			case "ZCL_DEMO":
				_ = json.NewEncoder(w).Encode(map[string]any{"name": "ZCL_DEMO", "objectType": "CLAS", "superClass": "ZCL_BASE", "interfaces": []map[string]any{{"name": "ZIF_PROCESSOR"}}, "methods": []any{}, "attributes": []any{}, "events": []any{}, "types": []any{}, "aliases": []any{}, "parameters": []any{}})
			case "ZCL_ORDER_VALIDATOR":
				_ = json.NewEncoder(w).Encode(map[string]any{"name": "ZCL_ORDER_VALIDATOR", "objectType": "CLAS", "interfaces": []map[string]any{{"name": "ZIF_PROCESSOR"}}, "methods": []any{}, "attributes": []any{}, "events": []any{}, "types": []any{}, "aliases": []any{}, "parameters": []any{}})
			case "ZCL_BROKEN":
				w.WriteHeader(http.StatusInternalServerError)
				_ = json.NewEncoder(w).Encode(map[string]any{"status": 500, "detail": "Backend RFC failure while reading ZCL_BROKEN"})
			default:
				writeNF(w, "Class not found")
			}
		case r.Method == http.MethodGet && strings.HasPrefix(p, "/api/ide/outline/CLASS/"):
			switch strings.TrimPrefix(p, "/api/ide/outline/CLASS/") {
			case "ZIF_PROCESSOR":
				_ = json.NewEncoder(w).Encode(map[string]any{"objectType": "INTF", "objectName": "ZIF_PROCESSOR", "exists": true, "status": "OK", "interfaces": []map[string]any{{"name": "ZIF_BASE", "exposure": "PUBLIC", "kind": "INTERFACE", "declaration": "INTERFACES zif_base."}}, "methods": []map[string]any{{"name": "PROCESS", "exposure": "PUBLIC", "kind": "METHOD", "declaration": "METHODS process."}}, "attributes": []any{}, "events": []any{}, "types": []any{}, "aliases": []any{}})
			case "ZIF_ABSENT":
				_ = json.NewEncoder(w).Encode(map[string]any{"objectType": "INTF", "objectName": "ZIF_ABSENT", "exists": false, "status": "NOT_FOUND", "interfaces": []any{}, "methods": []any{}, "attributes": []any{}, "events": []any{}, "types": []any{}, "aliases": []any{}})
			default:
				writeNF(w, "Outline not found")
			}
		case r.Method == http.MethodGet && strings.HasPrefix(p, "/api/ide/source/"):
			switch strings.TrimPrefix(p, "/api/ide/source/") {
			case "CLASS/ZCL_DEMO/section/public":
				_ = json.NewEncoder(w).Encode(map[string]any{"etag": `"` + strings.Repeat("1", 64) + `"`, "lines": []string{"CLASS zcl_demo DEFINITION PUBLIC INHERITING FROM zcl_base.", "  PUBLIC SECTION.", "    METHODS run."}})
			case "CLASS/ZCL_DEMO/section/protected":
				_ = json.NewEncoder(w).Encode(map[string]any{"etag": `"` + strings.Repeat("2", 64) + `"`, "lines": []string{"  PROTECTED SECTION.", "    DATA mv_flag TYPE abap_bool."}})
			case "CLASS/ZCL_DEMO/section/private":
				_ = json.NewEncoder(w).Encode(map[string]any{"etag": `"` + strings.Repeat("3", 64) + `"`, "lines": []string{"  PRIVATE SECTION.", "ENDCLASS."}})
			case "INTERFACE/ZIF_PROCESSOR":
				_ = json.NewEncoder(w).Encode(map[string]any{"etag": `"` + strings.Repeat("4", 64) + `"`, "lines": []string{"INTERFACE zif_processor PUBLIC.", "  INTERFACES zif_base.", "  METHODS process.", "ENDINTERFACE."}})
			default:
				writeNF(w, "Source not found")
			}
		case r.Method == http.MethodGet && strings.HasPrefix(p, "/api/ide/locks/"):
			st.mu.Lock()
			st.lockCalls = append(st.lockCalls, p)
			st.mu.Unlock()
			objType, objName, _ := strings.Cut(strings.TrimPrefix(p, "/api/ide/locks/"), "/")
			switch objType + "/" + objName {
			case "CLASS/ZCL_ORDER_VALIDATOR":
				_ = json.NewEncoder(w).Encode(map[string]any{"type": "CLASS", "name": "ZCL_ORDER_VALIDATOR", "locked": true, "owner": "ALICE", "own": true, "transaction": "SE24", "since": "2026-12-13T09:30:00Z", "lockObject": "E_ABAP_CLASS"})
			case "INTERFACE/ZIF_PROCESSOR":
				_ = json.NewEncoder(w).Encode(map[string]any{"type": "INTERFACE", "name": "ZIF_PROCESSOR", "locked": true, "owner": "BOB", "own": false, "tcode": "SE80", "timestamp": "20261213094500", "object": "E_ABAP_INTF"})
			default:
				_ = json.NewEncoder(w).Encode(map[string]any{"type": objType, "name": objName, "locked": false, "owner": nil, "own": false})
			}
		default:
			writeNF(w, "Unhandled path "+p)
		}
	}))
	t.Cleanup(srv.Close)
	return srv, st
}

func savePRDReadSource(t *testing.T, h *landscapeHarness, rev int, profID, srvURL string, readSource bool) SettingsSnapshot {
	t.Helper()
	return decodeRPCData[SettingsSnapshot](t, callEngineRPC(t, h.eng, "sap.settingsSaveEnvironment", map[string]any{
		"revision": rev, "profileId": profID, "env": "PRD", "verify": true,
		"environment": map[string]any{
			"system": "S4P", "client": "300", "baseUrl": srvURL,
			"credentials":  map[string]any{"user": "ALICE", "password": "AlicePassword!3"},
			"capabilities": map[string]any{"st22Dumps": true, "stmsStatus": true, "se16Read": false, "readSource": readSource},
		},
	}))
}

func setupNavLocksLandscape(t *testing.T, h *landscapeHarness, srvURL string, prdReadSource bool) string {
	t.Helper()
	snap := decodeRPCData[SettingsSnapshot](t, callEngineRPC(t, h.eng, "sap.settingsSaveProfile", map[string]any{
		"revision": 0, "verify": true,
		"profile": map[string]any{"label": "Demo Landscape", "system": "S4D", "client": "100", "baseUrl": srvURL, "credentials": map[string]any{"user": "ALICE", "password": "AlicePassword!1"}},
	}))
	profID := snap.Profiles[0].ID
	snap = decodeRPCData[SettingsSnapshot](t, callEngineRPC(t, h.eng, "sap.settingsSaveEnvironment", map[string]any{
		"revision": snap.Revision, "profileId": profID, "env": "TEST", "verify": true,
		"environment": map[string]any{"system": "S4T", "client": "200", "baseUrl": srvURL, "credentials": map[string]any{"user": "ALICE", "password": "AlicePassword!2"}},
	}))
	savePRDReadSource(t, h, snap.Revision, profID, srvURL, prdReadSource)
	decodeRPCData[map[string]any](t, callEngineRPC(t, h.eng, "sap.attach", map[string]any{"workspaceId": "ws-1", "profileId": profID}))
	return profID
}

func enablePRDReadSource(t *testing.T, h *landscapeHarness, profID, srvURL string) {
	t.Helper()
	snap := decodeRPCData[SettingsSnapshot](t, callEngineRPC(t, h.eng, "sap.settings", map[string]any{}))
	savePRDReadSource(t, h, snap.Revision, profID, srvURL, true)
}

func TestSapNavigationResolveRPC(t *testing.T) {
	t.Parallel()
	srv, st := newNavLocksMockSAPServer(t)
	h := newLandscapeHarness(t)
	defer h.stop()
	profID := setupNavLocksLandscape(t, h, srv.URL, false)

	if callEngineRPC(t, h.eng, "sap.navigation.resolve", map[string]any{"workspaceId": "ws-1", "symbol": "   ", "lineText": ""}).OK {
		t.Fatalf("expected validation error for empty symbol and lineText")
	}

	// Table of happy-path and fallback resolution scenarios.
	for _, tc := range []struct {
		name                                           string
		params                                         map[string]any
		wantSrc, wantType, wantName, wantMeth, wantFld string
		wantDesc                                       string
		wantLine                                       int
		wantNoDef, wantNoDdic, wantDefInc              bool
	}{
		{"INCLUDE", map[string]any{"workspaceId": "ws-1", "objectType": "PROG", "objectName": "ZREP_DEMO", "lineText": "INCLUDE zdemo_top."}, "definition", "INCLUDE", "ZDEMO_TOP", "", "", "", 0, false, false, false},
		{"CALL FUNCTION", map[string]any{"workspaceId": "ws-1", "lineText": "CALL FUNCTION 'Z_CALC_TOTAL'"}, "definition", "FUNCTION", "Z_CALC_TOTAL", "", "", "", 0, false, false, false},
		{"PERFORM", map[string]any{"workspaceId": "ws-1", "objectType": "PROG", "objectName": "ZREP_DEMO", "lineText": "PERFORM calc_totals."}, "definition", "REPORT", "ZREP_DEMO", "", "", "", 42, false, false, false},
		{"ZCL=>METH", map[string]any{"workspaceId": "ws-1", "symbol": "zcl_order_validator=>validate"}, "definition", "CLASS", "ZCL_ORDER_VALIDATOR", "VALIDATE", "", "", 0, false, false, false},
		{"ZIF~METH", map[string]any{"workspaceId": "ws-1", "symbol": "zif_processor~process"}, "definition", "INTERFACE", "ZIF_PROCESSOR", "PROCESS", "", "", 0, false, false, false},
		{"DDIC TABL-FIELD", map[string]any{"workspaceId": "ws-1", "lineText": "DATA lv_matnr TYPE mara-matnr."}, "ddic", "TABL", "MARA", "", "MATNR", "General Material Data", 0, true, false, false},
		{"DDIC STRU fallback", map[string]any{"workspaceId": "ws-1", "symbol": "zst_item-amount"}, "ddic", "STRU", "ZST_ITEM", "", "AMOUNT", "Order item structure", 0, false, false, false},
		{"preferDdic DTEL", map[string]any{"workspaceId": "ws-1", "symbol": "zde_status", "preferDdic": true}, "ddic", "DTEL", "ZDE_STATUS", "", "", "Order processing status", 0, true, false, false},
		{"TYPE REF TO", map[string]any{"workspaceId": "ws-1", "symbol": "zcl_order_validator", "lineText": "DATA lo_val TYPE REF TO zcl_order_validator."}, "definition", "CLASS", "ZCL_ORDER_VALIDATOR", "", "", "", 0, false, true, false},
		{"404 def->DDIC", map[string]any{"workspaceId": "ws-1", "symbol": "ZDE_STATUS"}, "ddic", "DTEL", "ZDE_STATUS", "", "", "", 0, false, false, true},
		{"table_definition fallback", map[string]any{"workspaceId": "ws-1", "symbol": "ZTAB_POOL-KEY_FIELD"}, "ddic", "TABL", "ZTAB_POOL", "", "KEY_FIELD", "Pooled key field", 0, false, false, false},
	} {
		st.mu.Lock()
		defBefore, ddicBefore := len(st.defCalls), len(st.ddicCalls)
		st.mu.Unlock()
		res := decodeRPCData[SapNavigationResolveResult](t, callEngineRPC(t, h.eng, "sap.navigation.resolve", tc.params))
		if !res.Found || res.Source != tc.wantSrc || res.TargetType != tc.wantType || res.TargetName != tc.wantName || res.Method != tc.wantMeth || res.Field != tc.wantFld || (tc.wantDesc != "" && res.Description != tc.wantDesc) || (tc.wantLine > 0 && (res.Line == nil || *res.Line != tc.wantLine)) {
			t.Fatalf("%s: unexpected result: %+v", tc.name, res)
		}
		st.mu.Lock()
		defAfter, ddicAfter := len(st.defCalls), len(st.ddicCalls)
		lastDef := map[string]any(nil)
		if defAfter > 0 {
			lastDef = st.defCalls[defAfter-1]
		}
		st.mu.Unlock()
		if tc.name == "INCLUDE" && (lastDef["objectType"] != "REPORT" || hasKey(lastDef, "symbol")) {
			t.Fatalf("INCLUDE def args mismatch: %+v", lastDef)
		}
		if tc.wantNoDef && defAfter != defBefore {
			t.Fatalf("%s: expected 0 def calls, got %d", tc.name, defAfter-defBefore)
		}
		if tc.wantNoDdic && ddicAfter != ddicBefore {
			t.Fatalf("%s: expected 0 ddic calls, got %d", tc.name, ddicAfter-ddicBefore)
		}
		if tc.wantDefInc && defAfter != defBefore+1 {
			t.Fatalf("%s: expected def call before DDIC fallback", tc.name)
		}
	}

	if isDDICContext(false, "lo_ref->field", "lo_ref->field = 1.") {
		t.Fatalf("lo_ref->field must not be DDIC context")
	}
	if resNone := decodeRPCData[SapNavigationResolveResult](t, callEngineRPC(t, h.eng, "sap.navigation.resolve", map[string]any{"workspaceId": "ws-1", "symbol": "ZUNKNOWN_SYMBOL_999"})); resNone.Found || resNone.Source != "none" || resNone.Env != "DEV" || resNone.Reason == "" {
		t.Fatalf("unexpected not-found result: %+v", resNone)
	}
	// Real backend errors propagate.
	st.mu.Lock()
	st.forceDefErr = http.StatusInternalServerError
	st.mu.Unlock()
	if callEngineRPC(t, h.eng, "sap.navigation.resolve", map[string]any{"workspaceId": "ws-1", "symbol": "ZCL_DEMO"}).OK {
		t.Fatalf("expected 500 from sap_definition to fail RPC")
	}
	st.mu.Lock()
	st.forceDefErr, st.forceDdicErr = 0, http.StatusUnauthorized
	st.mu.Unlock()
	if callEngineRPC(t, h.eng, "sap.navigation.resolve", map[string]any{"workspaceId": "ws-1", "symbol": "ZDE_STATUS", "preferDdic": true}).OK {
		t.Fatalf("expected 401 from DDIC to fail RPC")
	}
	st.mu.Lock()
	st.forceDdicErr = 0
	st.mu.Unlock()

	// Landscape env policy: TEST allowed, PRD gated by readSource.
	if resTest := decodeRPCData[SapNavigationResolveResult](t, callEngineRPC(t, h.eng, "sap.navigation.resolve", map[string]any{"workspaceId": "ws-1", "targetEnv": "TEST", "symbol": "ZCL_DEMO"})); !resTest.Found || resTest.Env != "TEST" || resTest.System != "S4T" || resTest.Client != "200" {
		t.Fatalf("unexpected TEST result: %+v", resTest)
	}
	if prdDenied := callEngineRPC(t, h.eng, "sap.navigation.resolve", map[string]any{"workspaceId": "ws-1", "targetEnv": "PRD", "symbol": "ZCL_DEMO"}); prdDenied.OK || prdDenied.Code != policy.CodeLandscapeCapDenied {
		t.Fatalf("expected LANDSCAPE_CAPABILITY_DENIED on PRD, got %+v", prdDenied)
	}
	enablePRDReadSource(t, h, profID, srv.URL)
	if resPRD := decodeRPCData[SapNavigationResolveResult](t, callEngineRPC(t, h.eng, "sap.navigation.resolve", map[string]any{"workspaceId": "ws-1", "targetEnv": "PRD", "symbol": "ZCL_DEMO"})); !resPRD.Found || resPRD.Env != "PRD" || resPRD.System != "S4P" || resPRD.Client != "300" {
		t.Fatalf("unexpected PRD result: %+v", resPRD)
	}
}

func TestSapNavigationTypeMetadataRPC(t *testing.T) {
	t.Parallel()
	srv, st := newNavLocksMockSAPServer(t)
	h := newLandscapeHarness(t)
	defer h.stop()
	profID := setupNavLocksLandscape(t, h, srv.URL, false)

	res := decodeRPCData[SapNavigationTypeMetadataResult](t, callEngineRPC(t, h.eng, "sap.navigation.typeMetadata", map[string]any{
		"workspaceId": "ws-1", "includeSource": true,
		"targets": []map[string]any{
			{"objectType": "CLAS", "objectName": "zcl_demo"}, {"objectType": "CLASS", "objectName": "ZCL_DEMO"},
			{"objectType": "INTF", "objectName": "zif_processor"}, {"objectType": "CLASS", "objectName": "ZCL_MISSING"},
			{"objectType": "CLASS", "objectName": "ZCL_BROKEN"}, {"objectType": "INTERFACE", "objectName": "ZIF_ABSENT"},
		},
	}))
	st.mu.Lock()
	demoCalls := st.classCalls["ZCL_DEMO"]
	st.mu.Unlock()
	if res.Env != "DEV" || res.System != "S4D" || res.Client != "100" || len(res.Items) != 5 || demoCalls != 1 {
		t.Fatalf("unexpected batch envelope/dedup: res=%+v demoCalls=%d", res, demoCalls)
	}
	it0, it1, it2, it3, it4 := res.Items[0], res.Items[1], res.Items[2], res.Items[3], res.Items[4]
	if !it0.Found || it0.Superclass != "ZCL_BASE" || len(it0.Interfaces) != 1 || it0.Interfaces[0] != "ZIF_PROCESSOR" || !strings.Contains(it0.Source, "PUBLIC SECTION.") || !strings.Contains(it0.Source, "PROTECTED SECTION.") || !strings.Contains(it0.Source, "PRIVATE SECTION.") {
		t.Fatalf("unexpected ZCL_DEMO: %+v", it0)
	}
	if !it1.Found || it1.ObjectType != "INTERFACE" || len(it1.Interfaces) != 1 || it1.Interfaces[0] != "ZIF_BASE" || !strings.Contains(it1.Source, "INTERFACE zif_processor PUBLIC.") {
		t.Fatalf("unexpected ZIF_PROCESSOR: %+v", it1)
	}
	if it2.Found || it2.Error != "" || it2.Interfaces == nil || !(!it3.Found && it3.Error != "" && it3.Interfaces != nil) || it4.Found || it4.Error != "" || it4.Interfaces == nil {
		t.Fatalf("unexpected missing/broken/absent items: %+v %+v %+v", it2, it3, it4)
	}

	tooMany := make([]map[string]any, 11)
	for i := range tooMany {
		tooMany[i] = map[string]any{"objectType": "CLASS", "objectName": "ZCL_DEMO"}
	}
	if callEngineRPC(t, h.eng, "sap.navigation.typeMetadata", map[string]any{"workspaceId": "ws-1", "targets": tooMany}).OK {
		t.Fatalf("expected >10 targets rejected")
	}
	if callEngineRPC(t, h.eng, "sap.navigation.typeMetadata", map[string]any{"workspaceId": "ws-1", "targets": []map[string]any{{"objectType": "TABL", "objectName": "MARA"}}}).OK {
		t.Fatalf("expected unsupported TABL rejected")
	}
	if prd := callEngineRPC(t, h.eng, "sap.navigation.typeMetadata", map[string]any{"workspaceId": "ws-1", "targetEnv": "PRD", "targets": []map[string]any{{"objectType": "CLASS", "objectName": "ZCL_DEMO"}}}); prd.OK || prd.Code != policy.CodeLandscapeCapDenied {
		t.Fatalf("expected PRD denied: %+v", prd)
	}
	enablePRDReadSource(t, h, profID, srv.URL)
	if prdOK := decodeRPCData[SapNavigationTypeMetadataResult](t, callEngineRPC(t, h.eng, "sap.navigation.typeMetadata", map[string]any{"workspaceId": "ws-1", "targetEnv": "PRD", "targets": []map[string]any{{"objectType": "CLASS", "objectName": "ZCL_DEMO"}}})); prdOK.Env != "PRD" || len(prdOK.Items) != 1 || !prdOK.Items[0].Found {
		t.Fatalf("unexpected PRD result: %+v", prdOK)
	}
}

func TestSapLocksStatusRPC(t *testing.T) {
	t.Parallel()
	srv, st := newNavLocksMockSAPServer(t)
	h := newLandscapeHarness(t)
	defer h.stop()
	profID := setupNavLocksLandscape(t, h, srv.URL, false)

	resFree := decodeRPCData[SapLocksStatusResult](t, callEngineRPC(t, h.eng, "sap.locks.status", map[string]any{"workspaceId": "ws-1", "objectType": "CLAS", "objectName": "zcl_demo"}))
	if !resFree.Supported || resFree.Locked || resFree.Ownership != "none" || resFree.Owner != nil || resFree.ObjectType != "CLASS" || resFree.ObjectName != "ZCL_DEMO" || resFree.Env != "DEV" {
		t.Fatalf("unexpected unlocked status: %+v", resFree)
	}
	resOwn := decodeRPCData[SapLocksStatusResult](t, callEngineRPC(t, h.eng, "sap.locks.status", map[string]any{"workspaceId": "ws-1", "objectType": "CLASS", "objectName": "ZCL_ORDER_VALIDATOR"}))
	if !resOwn.Supported || !resOwn.Locked || resOwn.Ownership != "own_sap_gui" || !resOwn.OwnLock || resOwn.ForeignLock || resOwn.Owner == nil || *resOwn.Owner != "ALICE" || resOwn.Transaction == nil || *resOwn.Transaction != "SE24" || resOwn.Since == nil || *resOwn.Since != "2026-12-13T09:30:00Z" || resOwn.LockObject == nil || *resOwn.LockObject != "E_ABAP_CLASS" {
		t.Fatalf("unexpected own lock: %+v", resOwn)
	}
	resForeign := decodeRPCData[SapLocksStatusResult](t, callEngineRPC(t, h.eng, "sap.locks.status", map[string]any{"workspaceId": "ws-1", "objectType": "INTF", "objectName": "ZIF_PROCESSOR"}))
	if !resForeign.Supported || !resForeign.Locked || resForeign.Ownership != "foreign" || !resForeign.ForeignLock || resForeign.Owner == nil || *resForeign.Owner != "BOB" || resForeign.Transaction == nil || *resForeign.Transaction != "SE80" || resForeign.Since == nil || *resForeign.Since != "20261213094500" || resForeign.LockObject == nil || *resForeign.LockObject != "E_ABAP_INTF" {
		t.Fatalf("unexpected foreign lock: %+v", resForeign)
	}
	for _, tc := range [][3]string{{"PROG", "REPORT", "ZREP_DEMO"}, {"INCL", "INCLUDE", "ZDEMO_TOP"}, {"FUNC", "FUNCTION", "Z_CALC_TOTAL"}} {
		if r := decodeRPCData[SapLocksStatusResult](t, callEngineRPC(t, h.eng, "sap.locks.status", map[string]any{"workspaceId": "ws-1", "objectType": tc[0], "objectName": tc[2]})); !r.Supported || r.ObjectType != tc[1] || r.ObjectName != tc[2] {
			t.Fatalf("alias %s -> %+v", tc[0], r)
		}
	}
	st.mu.Lock()
	locksBefore := len(st.lockCalls)
	st.mu.Unlock()
	for _, tc := range [][2]string{{"TABL", "MARA"}, {"STRU", "ZST_ITEM"}, {"STRUCTURE", "ZST_ITEM"}, {"DTEL", "ZDE_STATUS"}, {"DOMA", "ZDO_FLAG"}, {"DEVC", "ZPKG"}, {"FUGR", "ZFG_DEMO"}} {
		if r := decodeRPCData[SapLocksStatusResult](t, callEngineRPC(t, h.eng, "sap.locks.status", map[string]any{"workspaceId": "ws-1", "objectType": tc[0], "objectName": tc[1]})); r.Supported || r.Locked || r.Ownership != "none" || r.Owner != nil {
			t.Fatalf("unsupported %s/%s: %+v", tc[0], tc[1], r)
		}
	}
	st.mu.Lock()
	locksAfter := len(st.lockCalls)
	st.mu.Unlock()
	if locksAfter != locksBefore {
		t.Fatalf("DDIC types must make 0 lock calls, got %d", locksAfter-locksBefore)
	}
	if r := decodeRPCData[SapLocksStatusResult](t, callEngineRPC(t, h.eng, "sap.locks.status", map[string]any{"workspaceId": "ws-1", "targetEnv": "TEST", "objectType": "CLAS", "objectName": "ZCL_DEMO"})); r.Env != "TEST" || r.System != "S4T" || !r.Supported {
		t.Fatalf("unexpected TEST locks: %+v", r)
	}
	if prd := callEngineRPC(t, h.eng, "sap.locks.status", map[string]any{"workspaceId": "ws-1", "targetEnv": "PRD", "objectType": "CLAS", "objectName": "ZCL_DEMO"}); prd.OK || prd.Code != policy.CodeLandscapeCapDenied {
		t.Fatalf("expected PRD denied: %+v", prd)
	}
	enablePRDReadSource(t, h, profID, srv.URL)
	if r := decodeRPCData[SapLocksStatusResult](t, callEngineRPC(t, h.eng, "sap.locks.status", map[string]any{"workspaceId": "ws-1", "targetEnv": "PRD", "objectType": "CLAS", "objectName": "ZCL_DEMO"})); r.Env != "PRD" || r.System != "S4P" || !r.Supported {
		t.Fatalf("unexpected PRD locks: %+v", r)
	}
}

func TestSapNavigationOutlineRPC(t *testing.T) {
	t.Parallel()
	h := newLandscapeHarness(t)
	defer h.stop()

	srcDir := filepath.Join(h.wt, "src")
	classSrc := "CLASS zcl_outline_demo DEFINITION PUBLIC.\n  PUBLIC SECTION.\n    METHODS run IMPORTING iv_name TYPE string.\nENDCLASS.\nCLASS zcl_outline_demo IMPLEMENTATION.\n  METHOD run.\n    RETURN.\n  ENDMETHOD.\nENDCLASS."
	writeWorktreeFile(t, h.wt, "src/zcl_outline_demo.clas.abap", classSrc)
	outsideFile := filepath.Join(t.TempDir(), "secret.abap")
	if err := os.WriteFile(outsideFile, []byte("REPORT zsecret.\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outsideFile, filepath.Join(srcDir, "escape.abap")); err != nil {
		t.Fatal(err)
	}

	memRes := decodeRPCData[abapoutline.Result](t, callEngineRPC(t, h.eng, "sap.navigation.outline", map[string]any{"source": classSrc, "filename": "zcl_outline_demo.clas.abap", "objectType": "CLASS", "objectName": "zcl_outline_demo"}))
	if memRes.Engine != "tree-sitter" || memRes.ObjectType != "CLAS" || memRes.ObjectName != "ZCL_OUTLINE_DEMO" || len(memRes.Nodes) != 1 || len(memRes.Nodes[0].Children) != 1 || memRes.Nodes[0].Children[0].DefinitionLine != 3 || memRes.Nodes[0].Children[0].ImplementationLine != 6 {
		t.Fatalf("unexpected outline: %+v", memRes)
	}
	if rawMap := decodeRPCData[map[string]any](t, callEngineRPC(t, h.eng, "sap.navigation.outline", map[string]any{"source": classSrc})); hasKey(rawMap, "sections") {
		t.Fatalf("must not expose sections: %+v", rawMap)
	}
	if fileRes := decodeRPCData[abapoutline.Result](t, callEngineRPC(t, h.eng, "sap.navigation.outline", map[string]any{"workspaceId": "ws-1", "filename": "src/zcl_outline_demo.clas.abap"})); fileRes.ObjectType != "CLAS" || len(fileRes.Nodes) != 1 {
		t.Fatalf("unexpected file outline: %+v", fileRes)
	}
	if emptyRes := decodeRPCData[abapoutline.Result](t, callEngineRPC(t, h.eng, "sap.navigation.outline", map[string]any{"source": "", "filename": "zcl_empty_buf.clas.abap", "objectType": "PROG"})); emptyRes.Engine != "tree-sitter" || emptyRes.ObjectType != "PROG" || emptyRes.Nodes == nil || len(emptyRes.Nodes) != 0 {
		t.Fatalf("unexpected empty source result: %+v", emptyRes)
	}
	if fbRes := decodeRPCData[abapoutline.Result](t, callEngineRPC(t, h.eng, "sap.navigation.outline", map[string]any{"source": "", "workspaceId": "ws-1", "filename": "src/zcl_outline_demo.clas.abap"})); fbRes.ObjectType != "CLAS" || len(fbRes.Nodes) != 1 {
		t.Fatalf("unexpected empty-source file fallback: %+v", fbRes)
	}
	for _, params := range []map[string]any{
		{}, {"filename": "src/zcl_outline_demo.clas.abap"}, {"workspaceId": "ws-1", "filename": "../secret.abap"},
		{"workspaceId": "ws-1", "filename": outsideFile}, {"workspaceId": "ws-1", "filename": `src\..\..\secret.abap`}, {"workspaceId": "ws-1", "filename": "src/escape.abap"},
	} {
		if r := callEngineRPC(t, h.eng, "sap.navigation.outline", params); r.OK {
			t.Fatalf("expected error for %+v, got OK", params)
		}
	}
}
