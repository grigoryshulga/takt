package sap

import (
	"context"
	"encoding/base64"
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

	"sap-ade-sidecar/internal/codeexec"
	"sap-ade-sidecar/internal/domain/failure"
	"sap-ade-sidecar/internal/domain/policy"
)

func TestLoadConfigValidationAndCredentialFiles(t *testing.T) {
	t.Parallel()
	dir := t.TempDir()
	uFile, pFile := filepath.Join(dir, "u"), filepath.Join(dir, "p")
	_ = os.WriteFile(uFile, []byte("FILEUSER\r\n"), 0o600)
	_ = os.WriteFile(pFile, []byte("file-pass\n"), 0o600)
	base := func(over map[string]string) func(string) (string, bool) {
		m := map[string]string{"SAP_BASE_URL": "https://sap.example.test", "SAP_SYSTEM": "DEV", "SAP_USER": testUser, "SAP_PASSWORD": testPassword}
		for k, v := range over {
			if v == "<DEL>" {
				delete(m, k)
			} else {
				m[k] = v
			}
		}
		return func(k string) (string, bool) { v, ok := m[k]; return v, ok }
	}
	cases := []struct {
		name    string
		over    map[string]string
		wantErr string
	}{
		{"https_ok", map[string]string{"SAP_WRITE_ENABLED": "true", "SAP_TIMEOUT_MS": "5000", "SAP_ALLOWED_NAMESPACES": "/CUST/, /ns2/"}, ""},
		{"loopback_http_ok", map[string]string{"SAP_BASE_URL": "http://127.0.0.1:8080/"}, ""},
		{"cred_files_ok", map[string]string{"SAP_USER": "<DEL>", "SAP_PASSWORD": "<DEL>", "SAP_USER_FILE": uFile, "SAP_PASSWORD_FILE": pFile}, ""},
		{"non_loopback_http", map[string]string{"SAP_BASE_URL": "http://sap.example.test"}, "HTTPS"},
		{"url_query_fragment", map[string]string{"SAP_BASE_URL": "https://sap.example.test?a=1"}, "query"},
		{"bad_system", map[string]string{"SAP_SYSTEM": "DEV/100"}, "SAP_SYSTEM"},
		{"bad_write_flag", map[string]string{"SAP_WRITE_ENABLED": "yes"}, "SAP_WRITE_ENABLED"},
		{"bad_timeout_range", map[string]string{"SAP_TIMEOUT_MS": "50"}, "SAP_TIMEOUT_MS"},
		{"bad_namespace", map[string]string{"SAP_ALLOWED_NAMESPACES": "CUST"}, "SAP_ALLOWED_NAMESPACES"},
		{"user_and_file", map[string]string{"SAP_USER_FILE": uFile}, "either SAP_USER"},
		{"user_colon", map[string]string{"SAP_USER": "BAD:USER"}, "colon"},
		{"missing_file", map[string]string{"SAP_PASSWORD": "<DEL>", "SAP_PASSWORD_FILE": filepath.Join(dir, "missing")}, "Cannot read"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			cfg, err := LoadConfigFrom(base(tc.over))
			if tc.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), tc.wantErr) {
					t.Fatalf("expected error containing %q, got %v", tc.wantErr, err)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if tc.name == "cred_files_ok" && (cfg.User != "FILEUSER" || cfg.Password != "file-pass") {
				t.Fatalf("unexpected file creds: %+v", cfg)
			}
			if tc.name == "https_ok" && (!cfg.AllowedNamespaces["/CUST/"] || !cfg.AllowedNamespaces["/NS2/"] || !cfg.WriteEnabled) {
				t.Fatalf("unexpected parsed config: %+v", cfg)
			}
		})
	}
}

func TestClientHeadersAndVersionPropagation(t *testing.T) {
	t.Cleanup(func() { SetClientVersion("dev") })
	if got := clientUserAgent(" 1.2.3 "); got != "takt/1.2.3" {
		t.Fatalf("got %q", got)
	}
	if got := clientUserAgent("bad\nver"); got != "takt/dev" {
		t.Fatalf("control char should fallback, got %q", got)
	}
	SetClientVersion("2.0.1")
	if ClientVersion() != "2.0.1" {
		t.Fatalf("version mismatch: %q", ClientVersion())
	}
	var seen []http.Header
	var mu sync.Mutex
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		seen = append(seen, r.Header.Clone())
		mu.Unlock()
		switch r.URL.Path {
		case "/system/systems":
			writeJSON(w, 200, []CatalogSystem{{ID: "DEV", Client: "100", Label: "Dev"}})
		case "/mcp/DEV":
			writeJSON(w, 200, Object{"jsonrpc": "2.0", "id": 1, "result": Object{"tools": []any{}}})
		case PushOutcomeAPIPath:
			writeJSON(w, 200, Object{"id": "push-1"})
		default:
			writeJSON(w, 200, Object{"ok": true})
		}
	}))
	defer srv.Close()

	api := NewAPI(Config{BaseURL: srv.URL, System: "DEV", User: testUser, Password: testPassword, Timeout: 2 * time.Second})
	defer api.Close()
	if _, err := api.Request(context.Background(), "GET", "/api/ide/bridge/status", nil, nil, false); err != nil {
		t.Fatal(err)
	}
	cc := NewCatalogCache()
	if _, err := cc.Lookup(context.Background(), srv.URL, true); err != nil {
		t.Fatal(err)
	}
	mc := NewMCPPassthroughClient()
	defer mc.Close()
	_ = mc.ListTools(context.Background(), ClientSpec{BaseURL: srv.URL, System: "DEV", User: testUser, Password: testPassword})
	if _, err := SendPushOutcomeReport(context.Background(), PushReportTarget{BaseURL: srv.URL, System: "DEV", User: testUser, Password: testPassword}, PushOutcomeRequest{Result: "completed"}); err != nil {
		t.Fatal(err)
	}
	if len(seen) != 4 {
		t.Fatalf("expected 4 calls, got %d", len(seen))
	}
	for i, h := range seen {
		if h.Get("X-Client-Name") != "takt" || h.Get("X-Client-Version") != "2.0.1" || h.Get("User-Agent") != "takt/2.0.1" {
			t.Fatalf("call %d bad headers: %v", i, h)
		}
	}
}

func TestAPIRedirectsResponseLimitAndAuthRedaction(t *testing.T) {
	t.Parallel()
	var mode atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch mode.Load() {
		case 0:
			http.Redirect(w, r, "/other", http.StatusFound)
		case 1:
			w.WriteHeader(200)
			_, _ = w.Write([]byte(`"` + strings.Repeat("a", 1024) + `"`))
		case 2:
			if r.Header.Get("Authorization") != "Basic "+base64.StdEncoding.EncodeToString([]byte(testUser+":"+testPassword)) {
				t.Errorf("unexpected auth header: %q", r.Header.Get("Authorization"))
			}
			writeJSON(w, 500, Object{"title": "Err", "detail": "failed with " + testPassword})
		}
	}))
	defer srv.Close()

	api := NewAPI(Config{BaseURL: srv.URL, System: "DEV", User: testUser, Password: testPassword, Timeout: 2 * time.Second})
	defer api.Close()

	if _, err := api.Request(context.Background(), "GET", "/api/ide/bridge/status", nil, nil, false); err == nil {
		t.Fatal("expected redirect rejection")
	}
	mode.Store(1)
	var out any
	if err := api.request(context.Background(), "GET", "/api/ide/bridge/status", nil, nil, false, 64, &out); err == nil || !failure.HasCode(err, "RESPONSE_TOO_LARGE") {
		t.Fatalf("expected RESPONSE_TOO_LARGE, got %v", err)
	}
	mode.Store(2)
	_, err := api.Request(context.Background(), "GET", "/api/ide/bridge/status", nil, nil, false)
	if err == nil || strings.Contains(err.Error(), testPassword) {
		t.Fatalf("expected redacted HTTP_500 error, got %v", err)
	}
	if _, err := api.Request(context.Background(), "GET", "https://evil.test/api/ide/x", nil, nil, false); err == nil || !failure.HasCode(err, "INVALID_PATH") {
		t.Fatalf("expected INVALID_PATH, got %v", err)
	}
}

func TestAPIRetry429And503AndConcurrencyCap(t *testing.T) {
	t.Parallel()
	t.Run("429_retries_read_and_mutation_with_RetryAfter", func(t *testing.T) {
		for _, tc := range []struct {
			name, header string
			mutation     bool
			wantDelay    time.Duration
		}{
			{"delta_read", "2", false, 2 * time.Second},
			{"capped_mutation", "120", true, maxRetry429Delay},
			{"missing_default", "", false, defaultRetry429Seconds * time.Second},
			{"http_date", time.Now().UTC().Add(4 * time.Second).Format(http.TimeFormat), false, 3 * time.Second},
		} {
			t.Run(tc.name, func(t *testing.T) {
				var calls atomic.Int32
				srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					if calls.Add(1) == 1 {
						if tc.header != "" {
							w.Header().Set("Retry-After", tc.header)
						}
						writeJSON(w, http.StatusTooManyRequests, Object{"detail": "throttled"})
						return
					}
					writeJSON(w, 200, Object{"ok": true})
				}))
				defer srv.Close()
				api := NewAPI(Config{BaseURL: srv.URL, System: "DEV", User: testUser, Password: testPassword, Timeout: 2 * time.Second})
				defer api.Close()
				var delays []time.Duration
				api.waitRetry = func(_ context.Context, d time.Duration) error { delays = append(delays, d); return nil }
				if _, err := api.Request(context.Background(), condStr(tc.mutation, "PUT", "GET"), "/api/ide/bridge/status", nil, nil, tc.mutation); err != nil {
					t.Fatalf("unexpected error: %v", err)
				}
				if calls.Load() != 2 || len(delays) != 1 {
					t.Fatalf("calls=%d delays=%v", calls.Load(), delays)
				}
				if tc.name == "http_date" {
					if delays[0] < time.Second || delays[0] > 6*time.Second {
						t.Fatalf("unexpected http-date delay: %v", delays[0])
					}
				} else if delays[0] != tc.wantDelay {
					t.Fatalf("delay got %v want %v", delays[0], tc.wantDelay)
				}
			})
		}
	})

	t.Run("503_retries_get_not_mutation_and_honors_cancel", func(t *testing.T) {
		var calls atomic.Int32
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if calls.Add(1) <= 2 {
				writeJSON(w, http.StatusServiceUnavailable, Object{"detail": "busy"})
				return
			}
			writeJSON(w, 200, Object{"ok": true})
		}))
		defer srv.Close()
		api := NewAPI(Config{BaseURL: srv.URL, System: "DEV", User: testUser, Password: testPassword, Timeout: 2 * time.Second, Retry503BaseDelay: 50 * time.Millisecond})
		defer api.Close()
		var delays []time.Duration
		api.waitRetry = func(_ context.Context, d time.Duration) error { delays = append(delays, d); return nil }
		if _, err := api.Request(context.Background(), "GET", "/api/ide/bridge/status", nil, nil, false); err != nil {
			t.Fatalf("expected 503 GET recovery: %v", err)
		}
		if !slices.Equal(delays, []time.Duration{50 * time.Millisecond, 100 * time.Millisecond}) {
			t.Fatalf("unexpected backoff delays: %v", delays)
		}
		// Mutations must NOT retry 503.
		calls.Store(0)
		_, err := api.Request(context.Background(), "PUT", "/api/ide/bridge/status", Object{"a": 1}, nil, true)
		if err == nil || !failure.HasCode(err, "HTTP_503") || calls.Load() != 1 {
			t.Fatalf("expected single 503 on mutation, calls=%d err=%v", calls.Load(), err)
		}
		// Cancelled context during sleepRetry aborts immediately.
		calls.Store(0)
		ctx, cancel := context.WithCancel(context.Background())
		api.waitRetry = func(_ context.Context, _ time.Duration) error { cancel(); return nil }
		if _, err := api.Request(ctx, "GET", "/api/ide/bridge/status", nil, nil, false); err == nil || !failure.HasCode(err, "CANCELLED") {
			t.Fatalf("expected CANCELLED, got %v", err)
		}
	})

	t.Run("concurrency_capped_at_2", func(t *testing.T) {
		var inFlight, maxSeen atomic.Int32
		entered := make(chan struct{}, 4)
		release := make(chan struct{})
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			cur := inFlight.Add(1)
			for {
				prev := maxSeen.Load()
				if cur <= prev || maxSeen.CompareAndSwap(prev, cur) {
					break
				}
			}
			entered <- struct{}{}
			<-release
			inFlight.Add(-1)
			writeJSON(w, 200, Object{"ok": true})
		}))
		defer srv.Close()
		api := NewAPI(Config{BaseURL: srv.URL, System: "DEV", User: testUser, Password: testPassword, Timeout: 5 * time.Second})
		defer api.Close()
		var wg sync.WaitGroup
		for range 4 {
			wg.Add(1)
			go func() {
				defer wg.Done()
				_, _ = api.Request(context.Background(), "GET", "/api/ide/bridge/status", nil, nil, false)
			}()
		}
		<-entered
		<-entered
		select {
		case <-entered:
			t.Fatal("more than 2 concurrent requests entered server")
		case <-time.After(30 * time.Millisecond):
		}
		close(release)
		wg.Wait()
		if maxSeen.Load() > maxSAPRequestConcurrency {
			t.Fatalf("max in-flight %d > %d", maxSeen.Load(), maxSAPRequestConcurrency)
		}
	})
}

func TestEndpointSupportOptionsMatrixAnd405AutoResolve(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name      string
		status    int
		allow     string
		absent    bool
		wantErr   bool
		wantCache endpointSupportState
	}{
		{"200_allow_post", 200, "GET, POST, OPTIONS", false, false, endpointSupportYes},
		{"204_allow_get_only", 204, "GET, OPTIONS", false, true, endpointSupportNo},
		{"405_allow_get", 405, "GET", false, true, endpointSupportNo},
		{"404_missing_route", 404, "", false, true, endpointSupportNo},
		{"404_object_absent_unknown", 404, "", true, false, endpointSupportUnknown},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			f := newFakeSAP()
			f.onReq = func(w http.ResponseWriter, r *http.Request, _ Object) bool {
				if r.Method != http.MethodOptions {
					return false
				}
				if tc.allow != "" {
					w.Header().Set("Allow", tc.allow)
				}
				if tc.absent {
					writeAbsent(w, "transport missing", "NOT_FOUND")
				} else {
					writeJSON(w, tc.status, Object{"title": "options"})
				}
				return true
			}
			wf, _ := newTestWF(t, f, true)
			err := wf.CheckOperationSupport(context.Background(), "sap_create_transport_task", testTransport)
			if tc.wantErr {
				if err == nil || !failure.HasCode(err, "OPERATION_UNSUPPORTED") {
					t.Fatalf("expected OPERATION_UNSUPPORTED, got %v", err)
				}
			} else if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			st, ok := wf.cache.getEndpointSupport(wf.API.Config.BaseURL, testSystem, "POST", transportTasksEndpointTemplate)
			if (tc.wantCache != endpointSupportUnknown) != ok || (ok && st != tc.wantCache) {
				t.Fatalf("cache state got (%v,%v) want %v", st, ok, tc.wantCache)
			}
		})
	}

	// Shared negative cache across Read/Write workflows in ClientPool when POST returns 501.
	t.Run("501_shared_negative_cache", func(t *testing.T) {
		var postCalls, optCalls atomic.Int32
		f := newFakeSAP()
		f.e070Rows = []Object{{"TRKORR": testTransport, "TRFUNCTION": "K", "TRSTATUS": "D", "STRKORR": "", "AS4USER": testUser}}
		f.onReq = func(w http.ResponseWriter, r *http.Request, _ Object) bool {
			if strings.HasSuffix(r.URL.Path, "/tasks") {
				if r.Method == http.MethodPost {
					postCalls.Add(1)
					writeJSON(w, http.StatusNotImplemented, Object{"detail": "not implemented"})
					return true
				}
				if r.Method == http.MethodOptions {
					optCalls.Add(1)
					w.Header().Set("Allow", "GET")
					w.WriteHeader(http.StatusMethodNotAllowed)
					return true
				}
			}
			return false
		}
		srv := httptest.NewServer(f)
		defer srv.Close()
		pool := NewClientPool()
		defer pool.Close()
		spec := ClientSpec{BaseURL: srv.URL, System: testSystem, Env: "DEV", User: testUser, Password: testPassword}
		wWf, err := pool.AcquireWrite(spec)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := wWf.CreateTransportTask(context.Background(), Input{Transport: testTransport}); err == nil || !failure.HasCode(err, "OPERATION_UNSUPPORTED") {
			t.Fatalf("expected OPERATION_UNSUPPORTED on 501, got %v", err)
		}
		rWf, err := pool.AcquireRead(spec)
		if err != nil {
			t.Fatal(err)
		}
		if err := rWf.CheckOperationSupport(context.Background(), "sap_create_transport_task", testTransport); err == nil || !failure.HasCode(err, "OPERATION_UNSUPPORTED") {
			t.Fatalf("expected cached OPERATION_UNSUPPORTED on read wf, got %v", err)
		}
		if postCalls.Load() != 1 || optCalls.Load() != 0 {
			t.Fatalf("expected 1 POST and 0 OPTIONS due to shared negative cache, got post=%d opt=%d", postCalls.Load(), optCalls.Load())
		}
	})
}

func TestCodeExecAndProbe(t *testing.T) {
	t.Parallel()
	var mode atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != codeexec.BridgeHTTPPath {
			writeJSON(w, 404, Object{})
			return
		}
		if r.Method == http.MethodOptions {
			if mode.Load() == 10 {
				writeJSON(w, 404, Object{})
				return
			}
			w.Header().Set("Allow", "POST, OPTIONS")
			w.WriteHeader(200)
			return
		}
		var req codeexec.BridgeCallRequest
		_ = json.NewDecoder(r.Body).Decode(&req)
		if !req.Commit && !req.ForceRollback {
			t.Errorf("forceRollback must default to true when commit=false")
		}
		switch mode.Load() {
		case 0:
			writeJSON(w, 200, codeexec.BridgeCallResponse{Subrc: 0, RollbackVerified: true})
		case 1:
			writeJSON(w, 404, Object{"detail": "Z_MCP_EXEC_CALL not found"})
		case 2:
			writeJSON(w, 200, codeexec.BridgeCallResponse{Subrc: codeexec.SubrcClientForbidden, RollbackVerified: true})
		case 3:
			writeJSON(w, 200, codeexec.BridgeCallResponse{Subrc: codeexec.SubrcAuthDenied, RollbackVerified: true})
		case 4:
			writeJSON(w, 200, codeexec.BridgeCallResponse{Subrc: 0, RollbackVerified: false})
		}
	}))
	defer srv.Close()
	api := NewAPI(Config{BaseURL: srv.URL, System: "DEV", User: testUser, Password: testPassword, Timeout: 2 * time.Second})
	defer api.Close()
	baseReq := codeexec.BridgeCallRequest{Mode: policy.CodeExecModeCall, FunctionName: "Z_FM"}

	if ok, err := api.ProbeCodeExecBridge(context.Background()); err != nil || !ok {
		t.Fatalf("probe expected true, got (%v,%v)", ok, err)
	}
	mode.Store(10)
	if ok, err := api.ProbeCodeExecBridge(context.Background()); err != nil || ok {
		t.Fatalf("probe 404 expected false, got (%v,%v)", ok, err)
	}
	mode.Store(0)
	if resp, err := api.ExecuteCall(context.Background(), baseReq); err != nil || !resp.RollbackVerified {
		t.Fatalf("expected ok call, got %+v %v", resp, err)
	}
	// Validation errors before HTTP
	if _, err := api.ExecuteCodeCall(context.Background(), codeexec.BridgeCallRequest{Mode: "snippet"}); !failure.HasCode(err, policy.CodeExecModeUnsupported) {
		t.Fatalf("expected mode unsupported, got %v", err)
	}
	if _, err := api.ExecuteCodeCall(context.Background(), codeexec.BridgeCallRequest{Mode: policy.CodeExecModeCall, Commit: true, ForceRollback: true}); !failure.HasCode(err, codeexec.CodeInvalidArguments) {
		t.Fatalf("expected invalid args, got %v", err)
	}
	if _, err := api.ExecuteCodeCall(context.Background(), codeexec.BridgeCallRequest{Mode: policy.CodeExecModeCall, TimeoutMs: 100}); !failure.HasCode(err, codeexec.CodeInvalidArguments) {
		t.Fatalf("expected timeout invalid args, got %v", err)
	}
	// Bridge absent, subrc guards, unverified rollback
	for _, tc := range []struct {
		m    int32
		code string
	}{
		{1, codeexec.CodeBridgeUnavailable},
		{2, policy.CodeExecEnvForbidden},
		{3, "CODE_EXEC_AUTH_DENIED"},
		{4, codeexec.CodeRollbackUnverified},
	} {
		mode.Store(tc.m)
		if _, err := api.ExecuteCodeCall(context.Background(), baseReq); !failure.HasCode(err, tc.code) {
			t.Fatalf("mode %d expected %s, got %v", tc.m, tc.code, err)
		}
	}
	var nilAPI *API
	if _, err := nilAPI.ExecuteCodeCall(context.Background(), baseReq); err == nil || !failure.HasCode(err, codeexec.CodeBridgeUnavailable) {
		t.Fatalf("nil api expected bridge unavailable, got %v", err)
	}
}
