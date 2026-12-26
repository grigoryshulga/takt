package engine

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"sap-ade-sidecar/internal/store"
)

func TestTransportsTrackerRPCsAndEnvPolicyGuard(t *testing.T) {
	t.Parallel()
	var (
		mu          sync.Mutex
		createCalls int
	)
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/api/ide/bridge/status":
			_ = json.NewEncoder(w).Encode(map[string]any{"installed": true})
		case r.Method == http.MethodGet && r.URL.Path == "/api/ide/transports":
			switch r.URL.Query().Get("status") {
			case "R":
				_ = json.NewEncoder(w).Encode([]map[string]any{
					{"trkorr": "D01K900001", "status": "R", "trfunction": "K", "text": "Released order fix", "owner": "DEVUSER", "tarsystem": "T01", "as4date": "20261209", "as4time": "140000", "objectCount": 2},
				})
			default:
				_ = json.NewEncoder(w).Encode([]map[string]any{
					{"trkorr": "D01K900010", "status": "D", "trfunction": "K", "text": "Open workbench request", "owner": "DEVUSER", "tarsystem": "T01", "as4date": "20261210", "as4time": "100000", "objectCount": 3},
					{"trkorr": "D01K900011", "strkorr": "D01K900010", "status": "D", "trfunction": "S", "owner": "DEVUSER"},
					{"trkorr": "D01K900020", "status": "D", "trfunction": "K", "text": "Colleague transport with my task", "owner": "OTHERUSER", "tarsystem": "T01", "as4date": "20261210", "as4time": "090000", "objectCount": 1},
					{"trkorr": "D01K900021", "strkorr": "D01K900020", "status": "D", "trfunction": "S", "owner": "DEVUSER"},
				})
			}
		case r.Method == http.MethodPost && r.URL.Path == "/api/ide/transports":
			mu.Lock()
			createCalls++
			mu.Unlock()
			var body map[string]any
			_ = json.NewDecoder(r.Body).Decode(&body)
			_ = json.NewEncoder(w).Encode(map[string]any{"trkorr": "D01K999001", "strkorr": "", "task": "D01K999002", "status": "D", "text": body["text"]})
		case r.Method == http.MethodGet && r.URL.Path == "/api/ide/transports/D01K999001":
			_ = json.NewEncoder(w).Encode(map[string]any{"trkorr": "D01K999001", "status": "D", "strkorr": "", "text": "Created transport"})
		case r.Method == http.MethodGet && r.URL.Path == "/api/ide/transports/D01K900010":
			_ = json.NewEncoder(w).Encode(map[string]any{
				"trkorr": "D01K900010", "status": "D", "strkorr": "", "trfunction": "K",
				"text": "Open workbench request", "owner": "DEVUSER", "tarsystem": "T01", "as4date": "20261210", "as4time": "100000",
				"tasks": []map[string]any{{"trkorr": "D01K900011", "owner": "DEVUSER", "status": "D", "text": "Dev task"}},
			})
		case r.Method == http.MethodGet && r.URL.Path == "/api/ide/transports/D01K900010/objects":
			_ = json.NewEncoder(w).Encode([]map[string]any{{"pgmid": "R3TR", "object": "CLAS", "objName": "ZCL_ORDER", "description": "Order class"}})
		case strings.HasPrefix(r.URL.Path, "/mcp/"):
			var req struct {
				ID     any            `json:"id"`
				Method string         `json:"method"`
				Params map[string]any `json:"params"`
			}
			_ = json.NewDecoder(r.Body).Decode(&req)
			switch req.Method {
			case "tools/list":
				_ = json.NewEncoder(w).Encode(map[string]any{
					"jsonrpc": "2.0", "id": req.ID,
					"result": map[string]any{"tools": []map[string]any{
						{"name": "transport_import_history", "inputSchema": map[string]any{"type": "object", "properties": map[string]any{"transportNumber": map[string]any{"type": "string"}}, "required": []string{"transportNumber"}}},
					}},
				})
			case "tools/call":
				_ = json.NewEncoder(w).Encode(map[string]any{
					"jsonrpc": "2.0", "id": req.ID,
					"result": map[string]any{"structuredContent": map[string]any{"systems": []map[string]any{
						{"systemId": "D01", "role": "DEV", "maxRc": 0, "steps": []map[string]any{}},
					}}},
				})
			}
		default:
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()

	wt := initTempGitWorktree(t)
	eng, cleanup := setupEngineForSystem(t, srv.URL, wt, "SAP ERP Dev 100", "erp-dev-100", "100", "full")
	defer cleanup()

	for _, extra := range []struct {
		rev                   int
		label, system, client string
	}{
		{1, "SAP ERP TEST 100", "erp-test-100", "100"},
		{2, "SAP ERP PRD 100", "erp-prd-100", "100"},
	} {
		res := callEngineRPC(t, eng, "sap.settingsSaveProfile", map[string]any{
			"revision": extra.rev, "verify": true,
			"profile": map[string]any{
				"label": extra.label, "system": extra.system, "client": extra.client, "baseUrl": srv.URL,
				"credentials": map[string]any{"user": "DEVUSER", "password": "test-password"},
			},
		})
		if !res.OK {
			t.Fatalf("save profile %s failed: %s", extra.system, res.Error)
		}
	}

	scopesRes := decodeRPCData[TransportTrackerScopesResult](t, callEngineRPC(t, eng, "sap.transports.trackerScopes", map[string]any{}))
	if !scopesRes.Configured || len(scopesRes.Scopes) != 3 {
		t.Fatalf("expected 3 configured scopes, got %+v", scopesRes)
	}
	writableBySys := map[string]bool{}
	envBySys := map[string]string{}
	for _, sc := range scopesRes.Scopes {
		writableBySys[sc.System] = sc.Writable
		envBySys[sc.System] = sc.Env
	}
	if !writableBySys["erp-dev-100"] || envBySys["erp-dev-100"] != "DEV" || writableBySys["erp-test-100"] || envBySys["erp-test-100"] != "TEST" || writableBySys["erp-prd-100"] || envBySys["erp-prd-100"] != "PRD" {
		t.Fatalf("unexpected scopes: %+v", scopesRes.Scopes)
	}

	authored := decodeRPCData[TransportTrackerListResult](t, callEngineRPC(t, eng, "sap.transports.trackerList", map[string]any{
		"scope": "erp-dev-100", "state": "open", "involvement": "authored",
	}))
	if authored.Viewer != "DEVUSER" || len(authored.Items) != 1 || authored.Items[0].Key != "D01K900010" || authored.Items[0].TaskCount != 1 {
		t.Fatalf("unexpected authored trackerList: %+v", authored)
	}
	assigned := decodeRPCData[TransportTrackerListResult](t, callEngineRPC(t, eng, "sap.transports.trackerList", map[string]any{
		"scope": "erp-dev-100", "state": "open", "involvement": "assigned",
	}))
	if len(assigned.Items) != 2 {
		t.Fatalf("expected 2 assigned items, got %+v", assigned.Items)
	}
	allPage1 := decodeRPCData[TransportTrackerListResult](t, callEngineRPC(t, eng, "sap.transports.trackerList", map[string]any{
		"scope": "erp-dev-100", "state": "all", "limit": 2,
	}))
	if len(allPage1.Items) != 2 || allPage1.NextCursor == nil || *allPage1.NextCursor != "2" {
		t.Fatalf("unexpected page 1: %+v", allPage1)
	}
	allPage2 := decodeRPCData[TransportTrackerListResult](t, callEngineRPC(t, eng, "sap.transports.trackerList", map[string]any{
		"scope": "erp-dev-100", "state": "all", "limit": 2, "cursor": *allPage1.NextCursor,
	}))
	if len(allPage2.Items) != 1 || allPage2.NextCursor != nil || allPage2.Items[0].Status != "R" {
		t.Fatalf("unexpected page 2: %+v", allPage2)
	}

	got := decodeRPCData[TransportTrackerGetResult](t, callEngineRPC(t, eng, "sap.transports.trackerGet", map[string]any{
		"scope": "erp-dev-100", "key": "D01K900010",
	}))
	if got.Key != "D01K900010" || !got.Writable || len(got.Tasks) != 1 || len(got.Objects) != 1 || got.ImportHistory == nil || !got.ImportHistory.Available {
		t.Fatalf("unexpected trackerGet: %+v", got)
	}

	for _, forbiddenScope := range []string{"erp-test-100", "erp-prd-100"} {
		res := callEngineRPC(t, eng, "sap.transports.trackerCreate", map[string]any{"scope": forbiddenScope, "title": "Should be denied"})
		if res.OK || res.Code != "ENV_POLICY_DENIED" {
			t.Fatalf("expected ENV_POLICY_DENIED on %s, got %+v", forbiddenScope, res)
		}
	}
	mu.Lock()
	if createCalls != 0 {
		t.Fatalf("TEST/PRD trackerCreate must never POST to SAP, got %d", createCalls)
	}
	mu.Unlock()

	created := decodeRPCData[TransportTrackerCreateResult](t, callEngineRPC(t, eng, "sap.transports.trackerCreate", map[string]any{
		"scope": "erp-dev-100", "title": "New feature transport", "packageName": "ZPKG",
	}))
	if created.Key != "D01K999001" || created.Status != "D" || created.Owner != "DEVUSER" {
		t.Fatalf("unexpected trackerCreate result: %+v", created)
	}
	ctsAudit, err := eng.audit.Query(context.Background(), store.AuditQuery{Kind: "cts"})
	if err != nil || len(ctsAudit.Events) < 3 {
		t.Fatalf("expected CTS audit events (2 denied + 1 ok), got (%d, %v)", len(ctsAudit.Events), err)
	}
}
