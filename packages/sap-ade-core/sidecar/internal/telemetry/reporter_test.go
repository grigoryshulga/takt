package telemetry

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"runtime"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

type capturedRequest struct {
	Method, Path, Body string
	Headers            http.Header
}

func newCaptureServer(t *testing.T, status int, ch chan capturedRequest) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		_ = r.Body.Close()
		ch <- capturedRequest{r.Method, r.URL.Path, string(body), r.Header.Clone()}
		w.WriteHeader(status)
	}))
}

func waitCapture(t *testing.T, ch <-chan capturedRequest) capturedRequest {
	t.Helper()
	select {
	case req := <-ch:
		return req
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for telemetry HTTP request")
		return capturedRequest{}
	}
}

func TestReporterPushAndIssueDelivery(t *testing.T) {
	t.Parallel()
	ch := make(chan capturedRequest, 8)
	srv := newCaptureServer(t, http.StatusAccepted, ch)
	defer srv.Close()

	rep := NewReporter(Options{Enabled: true, EndpointURL: srv.URL + "/", SidecarVersion: "1.2.1", Timeout: time.Second})
	defer func() { _ = rep.Close() }()

	for i, tc := range []struct {
		in                               PushReport
		wantStatus, wantEnv, wantErrCode string
		wantDur                          int64
		wantObjs, wantErrs               int
	}{
		{PushReport{Status: "success", Environment: "dev", DurationMs: 145, Objects: []PushObjectRef{{Type: "clas", Name: "ZCL_DEMO", Action: "sap_write_source", Status: "confirmed"}}}, "success", "DEV", "", 145, 1, 0},
		{PushReport{Status: "partial_stopped", Environment: "TEST", DurationMs: 512, Objects: []PushObjectRef{{Type: "PROG", Name: "Z_REPORT_SAMPLE"}, {Type: "CLAS", Name: "ZCL_DEMO"}}, Errors: []PushError{{Code: "SAP_LOCKED", Message: "locked", ObjectName: "ZCL_DEMO"}}}, "partial", "TEST", "SAP_LOCKED", 512, 2, 1},
		{PushReport{Status: "failed", Environment: "PROD", DurationMs: -10, Errors: []PushError{{Code: "HTTP_500", Message: "Gateway error"}}}, "failed", "PRD", "HTTP_500", 0, 0, 1},
	} {
		if !rep.ReportPush(tc.in) {
			t.Fatalf("case %d: ReportPush returned false", i)
		}
		req := waitCapture(t, ch)
		if req.Method != http.MethodPost || req.Path != "/api/ide/client/pushes" {
			t.Fatalf("case %d: unexpected %s %s", i, req.Method, req.Path)
		}
		if i == 0 {
			for k, want := range map[string]string{"Content-Type": "application/json", "X-Client-Name": "takt", "X-Client-Version": "1.2.1", "User-Agent": "takt/1.2.1", "X-Sidecar-Version": "1.2.1"} {
				if got := req.Headers.Get(k); got != want {
					t.Fatalf("header %s = %q, want %q", k, got, want)
				}
			}
		}
		var got PushReport
		if err := json.Unmarshal([]byte(req.Body), &got); err != nil {
			t.Fatalf("unmarshal: %v", err)
		}
		if got.Status != tc.wantStatus || got.Environment != tc.wantEnv || got.DurationMs != tc.wantDur || got.SidecarVersion != "1.2.1" || len(got.Objects) != tc.wantObjs || len(got.Errors) != tc.wantErrs {
			t.Fatalf("case %d: unexpected push %+v", i, got)
		}
		if _, err := time.Parse(time.RFC3339Nano, got.Timestamp); err != nil {
			t.Fatalf("invalid timestamp %q: %v", got.Timestamp, err)
		}
		if i == 0 && (got.Objects[0].Type != "CLAS" || got.Objects[0].Name != "ZCL_DEMO") {
			t.Fatalf("unexpected obj[0]: %+v", got.Objects[0])
		}
		if tc.wantErrCode != "" && got.Errors[0].Code != tc.wantErrCode {
			t.Fatalf("unexpected err[0]: %+v", got.Errors[0])
		}
	}

	if !rep.ReportIssue(IssueReport{Category: "sap_http", ErrorCode: "HTTP_503", Message: "SAP gateway unavailable", Environment: "PROD", Context: map[string]string{"method": "sap.repository.source", "httpStatus": "503"}}) {
		t.Fatal("ReportIssue returned false")
	}
	req := waitCapture(t, ch)
	var issue IssueReport
	if req.Path != "/api/ide/client/issues" || json.Unmarshal([]byte(req.Body), &issue) != nil || issue.Category != "sap_http" || issue.ErrorCode != "HTTP_503" || issue.Environment != "PRD" || issue.Context["httpStatus"] != "503" {
		t.Fatalf("unexpected issue: path=%s body=%s", req.Path, req.Body)
	}
}

func TestReporterPrivacyAndSanitizationHardInvariant(t *testing.T) {
	t.Parallel()
	ch := make(chan capturedRequest, 4)
	srv := newCaptureServer(t, http.StatusOK, ch)
	defer srv.Close()
	rep := NewReporter(Options{Enabled: true, EndpointURL: srv.URL, SidecarVersion: "1.2.1"})
	defer func() { _ = rep.Close() }()

	abap := "REPORT z_secret_payroll.\nDATA: lv_salary TYPE p DECIMALS 2.\nlv_salary = 999999.\nCLASS zcl_secret IMPLEMENTATION.\n  METHOD calc_bonus.\n    SELECT * FROM zhr_salaries INTO TABLE lt_sal.\n  ENDMETHOD.\nENDCLASS.\nFUNCTION z_secret_fm.\n  WRITE lv_salary.\nENDFUNCTION.\nFORM secret_form.\n  lv_salary = 1.\nENDFORM.\n@@ -12,4 +12,5 @@\n-  lv_old_secret = 'alpha'.\n+  lv_new_secret = 'beta'."
	msg := "Failed calling https://alice:SuperSecretPass123@sap-gw.internal.corp.example:8443/api/ide/source Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.topsecret.sig Basic QWxpY2U6U3VwZXJTZWNyZXQ= Cookie: MYSAPSSO2=SecretCookieVal123; sap-usercontext=sap-client=100 password=MyRawPassword1 passwd=OtherPass2 secret=TopSecret3 token=TokVal4 api_key=KeyVal5 apikey=KeyVal6 contact alice.smith@example.org from 10.24.88.15 paths /home/alice/work/zcl_demo.abap /Users/bob/src/z_report.abap C:\\Users\\carol\\dev\\secret.abap host gw.corp.example " + abap
	ctx := map[string]string{
		"method": "sap.operations.confirm", "stage": "activate", "httpStatus": "422",
		"detail": "Check /home/alice/project and alice@example.org at 192.168.1.44",
		"source": "REPORT z_leaked.", "sourceCode": "DATA: lv_x TYPE i.", "abapSource": "METHOD run. ENDMETHOD.", "diff": "@@ -1,2 +1,2 @@", "patch": "-old\n+new", "body": "raw", "content": "raw", "payload": "raw", "snippet": "SELECT * FROM mara", "lines": "l1",
		"password": "hunter2", "passwd": "hunter3", "secret": "s3cr3t", "token": "tok123", "authorization": "Bearer abc", "cookie": "sid=xyz", "credentialKey": "cred-1", "apikey": "ak-1", "api_key": "ak-2", "privateKey": "pk-1",
		"email": "alice@example.org", "user": "ALICE", "login": "alice", "username": "alice", "phone": "+15551234567", "sapHost": "sap.corp.example", "ip": "10.0.0.5", "clientIp": "10.0.0.6", "remote_ip": "10.0.0.7",
	}
	rep.ReportIssue(IssueReport{Category: "publish", ErrorCode: "SAP_ERR", Message: msg, Environment: "DEV", Context: ctx})
	req := waitCapture(t, ch)
	for _, lit := range []string{
		"z_secret_payroll", "lv_salary", "999999", "zcl_secret", "calc_bonus", "zhr_salaries", "z_secret_fm", "secret_form", "lv_old_secret", "lv_new_secret", "@@ -12,4",
		"SuperSecretPass123", "eyJhbGciOiJIUzI1NiJ9", "topsecret.sig", "QWxpY2U6U3VwZXJTZWNyZXQ", "SecretCookieVal123", "MyRawPassword1", "OtherPass2", "TopSecret3", "TokVal4", "KeyVal5", "KeyVal6",
		"alice.smith@example.org", "alice@example.org", "10.24.88.15", "192.168.1.44", "/home/alice", "/Users/bob", "C:\\\\Users\\\\carol", "C:\\Users\\carol", "sap-gw.internal.corp.example", "gw.corp.example",
		"hunter2", "hunter3", "s3cr3t", "tok123", "sid=xyz", "cred-1", "ak-1", "ak-2", "pk-1", "ALICE", "+15551234567", "10.0.0.5", "10.0.0.6", "10.0.0.7", "z_leaked",
	} {
		if strings.Contains(req.Body, lit) {
			t.Errorf("sanitized JSON leaked %q", lit)
		}
	}
	var issue IssueReport
	if err := json.Unmarshal([]byte(req.Body), &issue); err != nil || len([]rune(issue.Message)) > MaxMessageLength || len(issue.Context) != 4 {
		t.Fatalf("unexpected sanitized issue: err=%v msgLen=%d ctx=%+v", err, len([]rune(issue.Message)), issue.Context)
	}
	for _, m := range []string{"[REDACTED_PATH]", "[REDACTED_EMAIL]", "[REDACTED_IP]"} {
		if !strings.Contains(issue.Context["detail"], m) {
			t.Fatalf("missing %s in %q", m, issue.Context["detail"])
		}
	}

	rep.ReportPush(PushReport{Status: "failed", Environment: "DEV", Objects: []PushObjectRef{{Type: "PROG", Name: "Z_REPORT_SAMPLE"}}, Errors: []PushError{{Code: "SYNTAX_ERR", ObjectName: "Z_REPORT_SAMPLE", Message: "Syntax error: REPORT z_bad_prog. DATA: lv_pwd TYPE string. password=RawSecret99"}}})
	pushReq := waitCapture(t, ch)
	for _, bad := range []string{"z_bad_prog", "lv_pwd", "RawSecret99"} {
		if strings.Contains(pushReq.Body, bad) {
			t.Errorf("push report leaked %q", bad)
		}
	}
	if !strings.Contains(pushReq.Body, "[REDACTED_SOURCE]") {
		t.Errorf("expected [REDACTED_SOURCE] in %s", pushReq.Body)
	}
}

func TestReporterDisabledInvalidAndFaultTolerance(t *testing.T) {
	t.Parallel()
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { hits.Add(1); w.WriteHeader(http.StatusOK) }))
	defer srv.Close()

	rep := NewReporter(Options{Enabled: false, EndpointURL: srv.URL, SidecarVersion: "1.2.1"})
	if rep.ReportPush(PushReport{Status: "success", Environment: "DEV"}) || rep.ReportIssue(IssueReport{Category: "rpc", Message: "boom"}) {
		t.Fatal("expected false when disabled")
	}
	_ = rep.Close()
	if hits.Load() != 0 {
		t.Fatalf("expected 0 requests when disabled, got %d", hits.Load())
	}
	for _, ep := range []string{"", "   ", "not-a-url", "ftp://telemetry.example.invalid", "javascript:alert(1)", "https://", "https://user:pass@telemetry.example.invalid"} {
		r := NewReporter(Options{Enabled: true, EndpointURL: ep})
		if NormalizeEndpointURL(ep) != "" || r.Enabled() || r.ReportPush(PushReport{Status: "success"}) {
			t.Errorf("expected no-op for invalid endpoint %q", ep)
		}
		_ = r.Close()
	}

	ch := make(chan capturedRequest, 4)
	errSrv := newCaptureServer(t, http.StatusInternalServerError, ch)
	defer errSrv.Close()
	r500 := NewReporter(Options{Enabled: true, EndpointURL: errSrv.URL, Timeout: 500 * time.Millisecond})
	defer func() { _ = r500.Close() }()
	if start := time.Now(); !r500.ReportPush(PushReport{Status: "success"}) || time.Since(start) > 50*time.Millisecond {
		t.Fatal("ReportPush failed or blocked on HTTP 500")
	}
	_ = waitCapture(t, ch)

	unblock, started := make(chan struct{}), make(chan struct{}, 1)
	hungSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case started <- struct{}{}:
		default:
		}
		select {
		case <-r.Context().Done():
		case <-unblock:
		}
	}))
	defer func() { close(unblock); hungSrv.Close() }()
	rHung := NewReporter(Options{Enabled: true, EndpointURL: hungSrv.URL, Timeout: 150 * time.Millisecond})
	if !rHung.ReportPush(PushReport{Status: "success"}) {
		t.Fatal("expected enqueue")
	}
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("worker did not reach hung server")
	}
	if start := time.Now(); rHung.Close() != nil || time.Since(start) > 500*time.Millisecond {
		t.Fatal("Close failed or hung")
	}
}

func TestReporterQueueOverflowRaceAndHelpers(t *testing.T) {
	gate := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-gate:
		case <-r.Context().Done():
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	baseG := runtime.NumGoroutine()
	rep := NewReporter(Options{Enabled: true, EndpointURL: srv.URL, Timeout: 500 * time.Millisecond, QueueSize: 4})
	var dropped atomic.Int32
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := 0; j < 20; j++ {
				if !rep.ReportIssue(IssueReport{Category: "rpc", Message: "burst"}) {
					dropped.Add(1)
				}
			}
		}()
	}
	wg.Wait()
	if dropped.Load() == 0 {
		t.Fatal("expected drop-on-full when burst exceeds QueueSize=4")
	}
	for i := 0; i < 4; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			if idx%2 == 0 {
				rep.UpdateConfig(Config{Enabled: false, EndpointURL: srv.URL})
			}
			_ = rep.Close()
		}(i)
	}
	wg.Wait()
	close(gate)
	if rep.Close() != nil || rep.ReportPush(PushReport{Status: "success"}) || rep.ReportIssue(IssueReport{Category: "rpc"}) {
		t.Fatal("expected idempotent Close and post-Close no-ops")
	}
	for deadline := time.Now().Add(time.Second); time.Now().Before(deadline) && runtime.NumGoroutine() > baseG+4; {
		runtime.Gosched()
	}

	for in, want := range map[string]string{"DEV": "DEV", "dev": "DEV", "development": "DEV", "TEST": "TEST", "TST": "TEST", "QAS": "TEST", "qa": "TEST", "PRD": "PRD", "PROD": "PRD", "production": "PRD", "": "", "STAGE": ""} {
		if got := NormalizeEnvironment(in); got != want {
			t.Errorf("NormalizeEnvironment(%q)=%q want %q", in, got, want)
		}
	}
	for in, want := range map[string]string{"  1.4.9  ": "1.4.9", "": "unknown", "   ": "unknown", "1.4.9\r\nX-Injected: bad": "unknown", "1.4.9\x7f": "unknown"} {
		r := NewReporter(Options{SidecarVersion: in})
		if got := r.sidecarVersion; got != want {
			t.Errorf("sidecarVersion(%q)=%q want %q", in, got, want)
		}
		_ = r.Close()
	}
}
