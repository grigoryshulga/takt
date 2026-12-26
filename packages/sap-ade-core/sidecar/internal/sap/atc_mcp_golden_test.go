package sap

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"sap-ade-sidecar/internal/domain/failure"
)

func TestATCPrioritiesURINormalizationAndAPI(t *testing.T) {
	t.Parallel()
	// Priority parsing & filtering
	for _, tc := range []struct {
		raw  any
		want string
		ok   bool
	}{
		{1, ATCPriorityP1, true}, {"WARNING", ATCPriorityP2, true}, {"3", ATCPriorityP3, true}, {json.Number("2"), ATCPriorityP2, true}, {9, "", false},
	} {
		if got, ok := ParseATCPriority(tc.raw); ok != tc.ok || got != tc.want {
			t.Fatalf("ParseATCPriority(%v)=(%q,%v) want (%q,%v)", tc.raw, got, ok, tc.want, tc.ok)
		}
	}
	flt, err := BuildATCPriorityFilter([]string{"P1", "P2", "P3"}, "2")
	if err != nil || !flt.Allows("P1") || !flt.Allows("P2") || flt.Allows("P3") {
		t.Fatalf("unexpected filter: %+v err=%v", flt, err)
	}
	if uri := BuildATCObjectSapURI("CLASS", "/CUST/CL_A", "/CUST/CL_A===CCAU", 42); !strings.Contains(uri, "sap://object/CLAS/") || !strings.Contains(uri, "&line=42") {
		t.Fatalf("unexpected SAP URI: %q", uri)
	}

	// NormalizeATCFindings (nested objects + include suffix stripping + pragma promotion + sort + summary)
	rawFindings := Object{
		"checkVariant": "Z_VAR",
		"objects": []any{
			Object{"objectType": "CLASS", "objectName": "ZCL_B=========================CP", "findings": []any{
				Object{"prio": "3", "message": "low", "line": 20, "pcom": "##NEEDED"},
				Object{"priority": 1, "checkTitle": "Sec", "message": "high", "line": 5, "column": 2},
			}},
		},
	}
	findings, variant := NormalizeATCFindings(rawFindings, ATCScope{Kind: ATCScopeObject})
	if variant != "Z_VAR" || len(findings) != 2 || findings[0].ObjectName != "ZCL_B" || findings[0].Pragma != "##NEEDED" || !findings[0].Suppressible {
		t.Fatalf("unexpected normalized findings: var=%q %+v", variant, findings)
	}
	sorted := FilterAndSortATCFindings(findings, flt)
	if len(sorted) != 1 || sorted[0].Priority != ATCPriorityP1 {
		t.Fatalf("unexpected filtered/sorted findings: %+v", sorted)
	}
	sum := ComputeATCSummary(findings)
	if sum.P1 != 1 || sum.P3 != 1 || sum.Total != 2 {
		t.Fatalf("unexpected summary: %+v", sum)
	}

	// NormalizeATCVariantsResult
	vr := NormalizeATCVariantsResult(Object{"variants": []any{"Z_B", Object{"name": "Z_A", "description": "A", "isDefault": true}}}, "DEV", "DEV", "100", "")
	if vr.DefaultVariant != "Z_A" || vr.Count != 2 || vr.Variants[0].Name != "Z_A" {
		t.Fatalf("unexpected variants: %+v", vr)
	}

	// API ListATCVariants & RunATCCheck
	f := newFakeSAP()
	f.onReq = func(w http.ResponseWriter, r *http.Request, body Object) bool {
		if r.URL.Path == "/api/ide/atc/variants" {
			writeJSON(w, 200, Object{"variants": []any{"DEFAULT"}})
			return true
		}
		if r.URL.Path == "/api/ide/atc/check" {
			writeJSON(w, 200, Object{"scopeKind": body["scopeKind"], "findings": []any{}})
			return true
		}
		return false
	}
	wf, _ := newTestWF(t, f, false)
	if _, err := wf.API.ListATCVariants(context.Background()); err != nil {
		t.Fatal(err)
	}
	for _, sc := range []ATCScope{{Kind: ATCScopeObject, ObjectType: "CLASS", ObjectName: "ZCL_A"}, {Kind: ATCScopePackage, Package: "ZPKG"}, {Kind: ATCScopeTransport, Trkorr: testTransport}} {
		if _, err := wf.API.RunATCCheck(context.Background(), sc, "DEFAULT"); err != nil {
			t.Fatalf("RunATCCheck(%+v) failed: %v", sc, err)
		}
	}
	if _, err := wf.API.RunATCCheck(context.Background(), ATCScope{Kind: "bad"}, ""); err == nil {
		t.Fatal("expected unsupported scope error")
	}
}

func TestMCPPassthroughClientJSONSSECacheAndVersionsFallback(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 2, 1, 12, 0, 0, 0, time.UTC)
	var nowMu sync.Mutex
	clock := func() time.Time { nowMu.Lock(); defer nowMu.Unlock(); return now }
	advance := func(d time.Duration) { nowMu.Lock(); now = now.Add(d); nowMu.Unlock() }

	var listCalls, sseMode, negMode, restFallback atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/api/ide/history/CLASS/") {
			if restFallback.Load() == 1 {
				writeJSON(w, 200, Object{"total": 1, "moments": []Object{{"at": "20260102150405", "trkorr": testTransport, "author": testUser, "text": "hist", "parts": []string{"CPUB"}, "wholeObject": false}}})
				return
			}
			writeJSON(w, 404, Object{})
			return
		}
		if r.Header.Get(mcpProtocolVersionHeader) != mcpProtocolVersionValue {
			t.Errorf("missing MCP-Protocol-Version header")
		}
		var req struct {
			ID     int            `json:"id"`
			Method string         `json:"method"`
			Params map[string]any `json:"params"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		if req.Method == "tools/list" {
			listCalls.Add(1)
			if negMode.Load() == 1 {
				writeJSON(w, 503, Object{"error": "down"})
				return
			}
			tools := []MCPPassthroughTool{{
				Name: "get_object_versions",
				InputSchema: Object{"type": "object", "properties": Object{
					"objtype": Object{"type": "string", "enum": []string{"CLAS", "PROG", "CPUB", "CPRO", "CPRI", "CLSD"}},
					"objname": Object{"type": "string"},
				}},
			}}
			if sseMode.Load() == 1 {
				w.Header().Set("Content-Type", "text/event-stream")
				b, _ := json.Marshal(Object{"jsonrpc": "2.0", "id": req.ID, "result": Object{"tools": tools}})
				_, _ = w.Write([]byte("event: message\ndata: " + string(b) + "\n\n"))
				return
			}
			writeJSON(w, 200, Object{"jsonrpc": "2.0", "id": req.ID, "result": Object{"tools": tools}})
			return
		}
		// tools/call -> get_object_versions
		args := obj(req.Params, "arguments")
		ot, on := str(args, "objtype"), str(args, "objname")
		switch {
		case ot == "CLAS":
			writeJSON(w, 200, Object{"jsonrpc": "2.0", "id": req.ID, "result": Object{"isError": true, "content": []Object{{"type": "text", "text": "NO_ENTRY for " + on}}}})
		case ot == "CPUB" && restFallback.Load() == 0:
			txt, _ := json.Marshal(Object{"versions": []Object{{"datum": "20260101", "zeit": "100000", "trkorr": "TR1"}}})
			writeJSON(w, 200, Object{"jsonrpc": "2.0", "id": req.ID, "result": Object{"content": []Object{{"type": "text", "text": string(txt)}}}})
		case ot == "CPRI" && restFallback.Load() == 0:
			txt, _ := json.Marshal(Object{"versions": []Object{{"datum": "20260105", "zeit": "120000", "trkorr": "TR2"}}})
			writeJSON(w, 200, Object{"jsonrpc": "2.0", "id": req.ID, "result": Object{"content": []Object{{"type": "text", "text": string(txt)}}}})
		default:
			writeJSON(w, 200, Object{"jsonrpc": "2.0", "id": req.ID, "result": Object{"isError": true, "content": []Object{{"type": "text", "text": "NO_ENTRY"}}}})
		}
	}))
	defer srv.Close()

	mc := NewMCPPassthroughClient(WithMCPPositiveTTL(time.Minute), WithMCPNegativeTTL(10*time.Second), WithMCPNow(clock))
	defer mc.Close()
	spec := ClientSpec{BaseURL: srv.URL, System: "DEV", User: testUser, Password: testPassword}

	// JSON + cache hit + principal isolation + SSE + negative cache
	if len(mc.ListTools(context.Background(), spec)) != 1 || len(mc.ListTools(context.Background(), spec)) != 1 || listCalls.Load() != 1 {
		t.Fatalf("expected positive cache hit, calls=%d", listCalls.Load())
	}
	spec2 := spec
	spec2.User = "OTHER"
	sseMode.Store(1)
	if len(mc.ListTools(context.Background(), spec2)) != 1 || listCalls.Load() != 2 {
		t.Fatalf("expected SSE + principal isolation, calls=%d", listCalls.Load())
	}
	mc.InvalidateRoute(srv.URL, "DEV")
	negMode.Store(1)
	if mc.ListTools(context.Background(), spec) != nil || mc.ListTools(context.Background(), spec) != nil || listCalls.Load() != 3 {
		t.Fatalf("expected negative backoff cache, calls=%d", listCalls.Load())
	}
	advance(15 * time.Second)
	negMode.Store(0)
	sseMode.Store(0)

	// get_object_versions: alias normalization + CLAS NO_ENTRY -> VRSD parts fallback sorted newest-first
	res, err := mc.CallTool(context.Background(), spec, "get_object_versions", map[string]any{"type": "CLASS", "name": "zcl_ver"})
	if err != nil {
		t.Fatalf("VRSD fallback failed: %v", err)
	}
	rm := res.(map[string]any)
	vers := list(rm, "versions")
	if str(rm, "source") != "vrsd_class_parts" || len(vers) != 2 || str(vers[0].(Object), "trkorr") != "TR2" {
		t.Fatalf("expected newest-first VRSD parts: %#v", rm)
	}

	// When all VRSD parts return NO_ENTRY, falls back to /api/ide/history/CLASS/{name}
	restFallback.Store(1)
	res2, err := mc.CallTool(context.Background(), spec, "get_object_versions", map[string]any{"objectType": "CLAS", "objectName": "ZCL_HIST"})
	if err != nil {
		t.Fatalf("IDE history fallback failed: %v", err)
	}
	if m := res2.(map[string]any); str(m, "source") != "ide_history_fallback" || len(list(m, "versions")) != 1 {
		t.Fatalf("expected ide_history_fallback: %#v", m)
	}

	// Unadvertised tool returns SAP_MCP_TOOL_UNSUPPORTED
	if _, err := mc.CallTool(context.Background(), spec, "unknown_tool", nil); !failure.HasCode(err, "SAP_MCP_TOOL_UNSUPPORTED") {
		t.Fatalf("expected SAP_MCP_TOOL_UNSUPPORTED, got %v", err)
	}
}

func TestGoldenWireSnapshotsAndClassOverviewParametersInvariant(t *testing.T) {
	t.Parallel()
	dir := filepath.Join("testdata", "golden-wire")
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatalf("readdir golden-wire: %v", err)
	}
	var got []string
	for _, e := range entries {
		if !e.IsDir() && filepath.Ext(e.Name()) == ".json" {
			got = append(got, e.Name())
		}
	}
	slices.Sort(got)
	if len(got) != 20 || !slices.Contains(got, "st22-dumps-list.json") || !slices.Contains(got, "st22-dump-read.json") {
		t.Fatalf("expected 20 golden wire files including st22 dumps, got %d: %v", len(got), got)
	}
	type envelope struct {
		RPC      string `json:"_rpc"`
		Status   int    `json:"_status"`
		Response struct {
			OK   bool            `json:"ok"`
			Data json.RawMessage `json:"data"`
		} `json:"response"`
	}
	loadEnv := func(name string) envelope {
		raw, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			t.Fatalf("read %s: %v", name, err)
		}
		var env envelope
		if err := json.Unmarshal(raw, &env); err != nil || env.RPC == "" || env.Status != 200 || !env.Response.OK || len(env.Response.Data) == 0 {
			t.Fatalf("invalid golden wire %s: err=%v", name, err)
		}
		return env
	}
	for _, name := range got {
		env := loadEnv(name)
		var obj map[string]any
		if err := json.Unmarshal(env.Response.Data, &obj); err != nil || len(obj) == 0 {
			t.Fatalf("expected non-empty JSON object in %s: %v", name, err)
		}
	}

	// Regression #146: top-level parameters[] preserved through real API.classOverview
	clsEnv := loadEnv("clas-overview.json")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write(clsEnv.Response.Data)
	}))
	defer srv.Close()
	api := NewAPI(Config{BaseURL: srv.URL, System: "DEV", User: testUser})
	defer api.Close()
	res, err := api.classOverview(context.Background(), Input{Target: Target{Type: "CLASS", Name: "CL_ABAP_TYPEDESCR"}})
	if err != nil {
		t.Fatalf("classOverview failed: %v", err)
	}
	dto := res.(classOverviewResponse)
	if dto.Name != "CL_ABAP_TYPEDESCR" || dto.ObjectType != "CLAS" || len(dto.Methods) == 0 || len(dto.Parameters) == 0 {
		t.Fatalf("unexpected overview DTO: methods=%d params=%d", len(dto.Methods), len(dto.Parameters))
	}
	for _, intfFile := range []string{"intf-overview-marker.json", "intf-overview-methods.json"} {
		var idto classOverviewResponse
		if err := json.Unmarshal(loadEnv(intfFile).Response.Data, &idto); err != nil || idto.ObjectType != "INTF" {
			t.Fatalf("interface overview %s invalid: %+v %v", intfFile, idto, err)
		}
	}
}
