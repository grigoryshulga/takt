package bugreport

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"syscall"
	"testing"
	"time"
	"unicode/utf8"
)

type fakeClock struct{ now time.Time }

func newFakeClock() *fakeClock               { return &fakeClock{time.Date(2026, 12, 14, 12, 0, 0, 0, time.UTC)} }
func (c *fakeClock) Now() time.Time          { return c.now }
func (c *fakeClock) Advance(d time.Duration) { c.now = c.now.Add(d) }

func sampleInput() ReportInput {
	return ReportInput{
		Title: "Publish batch stalls on DDIC activation", Summary: "Submitting a batch with a table and class hangs after preflight.\nSecond line of summary.",
		StepsToReproduce: "1. Stage TABL and CLAS changes\n2. Click Publish batch", Expected: "Batch completes and reports confirmation receipt.",
		Actual: "Batch times out after preflight without clear diagnostic.", Severity: SeverityHigh, Component: ComponentPublish, ErrorDetails: "status=500 phase=activate code=ACT_TIMEOUT",
	}
}

type glabHelperCall struct {
	Args  []string `json:"args"`
	Stdin string   `json:"stdin"`
	Cwd   string   `json:"cwd"`
}

func TestHelperProcessGlab(t *testing.T) {
	if os.Getenv("GO_WANT_GLAB_HELPER_PROCESS") != "1" {
		return
	}
	defer os.Exit(0)
	var args []string
	if i := slices.Index(os.Args, "--"); i >= 0 {
		args = os.Args[i+1:]
	}
	stdinBytes, _ := io.ReadAll(os.Stdin)
	cwd, _ := os.Getwd()
	if logFile := os.Getenv("GLAB_HELPER_LOG"); logFile != "" {
		if b, err := json.Marshal(glabHelperCall{args, string(stdinBytes), cwd}); err == nil {
			if f, err := os.OpenFile(logFile, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600); err == nil {
				_, _ = f.Write(append(b, '\n'))
				_ = f.Close()
			}
		}
	}
	if _, err := os.Stat(filepath.Join(cwd, ".git")); err == nil {
		fmt.Fprintln(os.Stderr, "helper detected .git in working directory")
		os.Exit(99)
	}
	has := func(s string) bool { return slices.Contains(args, s) }
	hasPfx := func(p string) bool {
		return slices.ContainsFunc(args, func(a string) bool { return strings.HasPrefix(a, p) })
	}
	fp := os.Getenv("GLAB_HELPER_FP")
	switch os.Getenv("GLAB_HELPER_SCENARIO") {
	case "sleep":
		sig := make(chan os.Signal, 1)
		signal.Notify(sig, os.Interrupt, syscall.SIGTERM)
		<-sig
	case "auth_401":
		fmt.Fprintln(os.Stderr, "GET https://gitlab.example.com/api/v4/user: 401 {message: 401 Unauthorized} token=glpat-leaked12345678")
		os.Exit(1)
	case "user_403_scope":
		fmt.Fprintln(os.Stderr, "403 Forbidden: insufficient_scope")
		os.Exit(1)
	case "project_403", "project_404":
		if has("user") && !hasPfx("projects/") {
			fmt.Fprintln(os.Stdout, `{"id":10,"username":"dev_alice"}`)
			return
		}
		if os.Getenv("GLAB_HELPER_SCENARIO") == "project_403" {
			fmt.Fprintln(os.Stderr, "403 Forbidden: insufficient_scope")
		} else {
			fmt.Fprintln(os.Stderr, "404 Project Not Found")
		}
		os.Exit(1)
	case "rate_429":
		fmt.Fprintln(os.Stderr, "429 Too Many Requests")
		os.Exit(1)
	case "network_err":
		fmt.Fprintln(os.Stderr, "dial tcp 10.20.30.40:8401: connect: connection refused")
		os.Exit(1)
	case "check_ok":
		if has("user") && !hasPfx("projects/") {
			fmt.Fprintln(os.Stdout, `{"id":10,"username":"dev_alice"}`)
			return
		}
		if hasPfx("projects/") {
			fmt.Fprintln(os.Stdout, `{"id":42,"path_with_namespace":"team/takt-bugs"}`)
			return
		}
	case "submit_new":
		if has("GET") {
			fmt.Fprintln(os.Stdout, `[]`)
			return
		}
		if has("POST") {
			fmt.Fprintln(os.Stdout, `{"id":9001,"iid":77,"web_url":"https://gitlab.example.com/team/takt-bugs/-/issues/77"}`)
			return
		}
	case "dedupe_search_hit":
		if has("GET") && hasPfx("search=") {
			fmt.Fprintf(os.Stdout, `[{"id":8001,"iid":55,"state":"opened","title":"Existing","description":"Body\n\n<!-- takt-fingerprint: %s -->","web_url":"https://gitlab.example.com/team/takt-bugs/-/issues/55"}]`+"\n", fp)
			return
		}
		os.Exit(2)
	case "dedupe_fallback_hit":
		if has("GET") && hasPfx("search=") {
			fmt.Fprintln(os.Stdout, `[]`)
			return
		}
		if has("GET") {
			fmt.Fprintf(os.Stdout, `[{"id":8002,"iid":56,"state":"opened","title":"Other","description":"No marker"},{"id":8003,"iid":57,"state":"opened","title":"Existing","description":"<!-- takt-fingerprint:%s -->","web_url":"https://gitlab.example.com/team/takt-bugs/-/issues/57"}]`+"\n", fp)
			return
		}
		os.Exit(2)
	case "dedupe_closed_ignored":
		if has("GET") {
			fmt.Fprintf(os.Stdout, `[{"id":8004,"iid":58,"state":"closed","title":"Old","description":"<!-- takt-fingerprint: %s -->","web_url":"https://gitlab.example.com/team/takt-bugs/-/issues/58"}]`+"\n", fp)
			return
		}
		if has("POST") {
			fmt.Fprintln(os.Stdout, `{"id":9002,"iid":78,"web_url":"https://gitlab.example.com/team/takt-bugs/-/issues/78"}`)
			return
		}
	case "moved_405_resolve_ok", "moved_405_resolve_fail":
		if has("GET") && has("projects/old-group%2Fold-proj/issues") {
			fmt.Fprintln(os.Stdout, `[]`)
			return
		}
		if has("POST") && has("projects/old-group%2Fold-proj/issues") {
			fmt.Fprintln(os.Stderr, `glab: 405 Method Not Allowed {"message":"Non GET methods are not allowed for moved projects"}`)
			os.Exit(1)
		}
		if has("projects/old-group%2Fold-proj") {
			if os.Getenv("GLAB_HELPER_SCENARIO") == "moved_405_resolve_ok" {
				fmt.Fprintln(os.Stdout, `{"id":42,"path_with_namespace":"new-group/new-proj"}`)
				return
			}
			fmt.Fprintln(os.Stderr, `404 Project Not Found`)
			os.Exit(1)
		}
		if has("POST") && has("projects/new-group%2Fnew-proj/issues") {
			fmt.Fprintln(os.Stdout, `{"id":9005,"iid":88,"web_url":"https://gitlab.example.com/new-group/new-proj/-/issues/88"}`)
			return
		}
	}
	os.Exit(3)
}

func readHelperCalls(t *testing.T, logFile string) []glabHelperCall {
	t.Helper()
	raw, err := os.ReadFile(logFile)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		t.Fatalf("read helper log: %v", err)
	}
	var out []glabHelperCall
	for _, line := range strings.Split(strings.TrimSpace(string(raw)), "\n") {
		if strings.TrimSpace(line) == "" {
			continue
		}
		var c glabHelperCall
		if err := json.Unmarshal([]byte(line), &c); err != nil {
			t.Fatalf("unmarshal helper call %q: %v", line, err)
		}
		out = append(out, c)
	}
	return out
}

func newTestGlabClient(t *testing.T, scenario string, extraEnv ...string) (*GlabClient, string) {
	t.Helper()
	logFile := filepath.Join(t.TempDir(), "glab-calls.jsonl")
	return NewGlabClient(GlabClientOptions{
		Binary: os.Args[0], LookPath: func(string) (string, error) { return os.Args[0], nil },
		ArgsPrefix: []string{"-test.run=^TestHelperProcessGlab$", "--"}, Timeout: 5 * time.Second,
		ExtraEnv: append([]string{"GO_WANT_GLAB_HELPER_PROCESS=1", "GLAB_HELPER_SCENARIO=" + scenario, "GLAB_HELPER_LOG=" + logFile}, extraEnv...),
	}), logFile
}

func TestConfigValidationAndTransportPrecedence(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		cfg  Config
		want Config
		ok   bool
	}{
		{Config{Mode: ""}, Config{Mode: ModeConsent}, true},
		{Config{Mode: " AUTO ", GitlabHost: "https://GITLAB.EXAMPLE.COM/", GitlabProject: "/team/sub/takt-bugs.git/", EndpointURL: "https://takt-bugs.internal.example/v1/bug-reports/"}, Config{Mode: ModeAuto, GitlabHost: "gitlab.example.com", GitlabProject: "team/sub/takt-bugs", EndpointURL: "https://takt-bugs.internal.example/v1/bug-reports"}, true},
		{Config{Mode: "off", GitlabHost: "http://gitlab.example.com:8080/", GitlabProject: "team/takt-bugs"}, Config{Mode: ModeOff, GitlabHost: "gitlab.example.com:8080", GitlabProject: "team/takt-bugs"}, true},
		{Config{Mode: "always"}, Config{}, false},
	} {
		got, err := ValidateConfig(tc.cfg)
		if (err == nil) != tc.ok || (tc.ok && got != tc.want) {
			t.Errorf("ValidateConfig(%+v) = (%+v, %v), want (%+v, ok=%v)", tc.cfg, got, err, tc.want, tc.ok)
		}
	}
	for _, badEP := range []string{"ftp://a.example/v1", "https://u:p@a.example/v1", "https://a.example/v1?t=1", "https://a.example/v1#f", "not-a-url", "http:///x"} {
		if _, err := ValidateConfig(Config{EndpointURL: badEP}); err == nil {
			t.Errorf("expected invalid endpointUrl %q", badEP)
		}
	}
	for _, badHost := range []string{"-foo", "--hostname=evil", "u@gitlab.example.com", "https://u:p@gitlab.example.com", "gitlab.example.com/path", "gitlab.example.com?x=1", "gitlab.example.com#f", "gitlab example.com", "gitlab.example.com\n--x", "ftp://gitlab.example.com", "https://", "gitlab.example.com:", "gitlab.example.com:0", "gitlab.example.com:99999", "gitlab.example.com:bad"} {
		if _, err := ValidateConfig(Config{GitlabHost: badHost}); err == nil {
			t.Errorf("expected invalid gitlabHost %q", badHost)
		}
	}
	for _, badProj := range []string{"single", "-team/bugs", "/-team/bugs", "team/../other", "team/..hidden", "team//bugs", "team/a b", "team/a\nb", "team/bugs?ref=main", "team/bugs#r", "/", ".git", "team/sub/.git"} {
		if _, err := ValidateConfig(Config{GitlabProject: badProj}); err == nil {
			t.Errorf("expected invalid gitlabProject %q", badProj)
		}
	}

	noEnv := func(string) string { return "" }
	// 1. glab wins over proxy; 2. partial/invalid glab does NOT fall back to proxy; 3. env fallback order; 4. proxy fallback; 5. empty = not_configured.
	if r := ResolveTransportReadiness(Config{Mode: ModeAuto, GitlabHost: "https://gitlab.example.com/", GitlabProject: "team/takt-bugs.git", EndpointURL: "https://proxy.example.com/v1"}, noEnv); !r.TransportConfigured || r.TransportKind != TransportGlab || r.EffectiveGitlabHost != "gitlab.example.com" || r.EffectiveGitlabProject != "team/takt-bugs" {
		t.Fatalf("glab precedence failed: %+v", r)
	}
	for _, partial := range []Config{
		{Mode: ModeAuto, GitlabHost: "gitlab.example.com", EndpointURL: "https://proxy.example.com/v1"},
		{Mode: ModeAuto, GitlabProject: "team/takt-bugs", EndpointURL: "https://proxy.example.com/v1"},
	} {
		if r := ResolveTransportReadiness(partial, noEnv); r.TransportConfigured || r.TransportErrorCode != ErrorCodeNotConfigured || !strings.Contains(r.TransportHint, "Settings → SAP ADE → Bug Reporting") {
			t.Fatalf("partial glab must not fall back to proxy: %+v", r)
		}
	}
	if r := ResolveTransportReadiness(Config{EndpointURL: "https://proxy.example.com/v1"}, func(k string) string { return pick(k == EnvGitlabHostPrimary, "-invalid", "") }); r.TransportConfigured || r.TransportErrorCode != ErrorCodeNotConfigured {
		t.Fatalf("invalid env gitlabHost must not fall back to proxy: %+v", r)
	}
	env := map[string]string{EnvGitlabHostPrimary: "gitlab.example.com", EnvGitlabHostLegacy: "legacy.example.com", EnvGitlabProjectPrimary: "team/takt-bugs", EnvGitlabProjectLegacy: "legacy/takt-bugs", EnvEndpointPrimary: "https://p1.example/v1/", EnvEndpointLegacy: "https://p2.example/v1"}
	getenv := func(k string) string { return env[k] }
	if r := ResolveTransportReadiness(Config{}, getenv); r.EffectiveGitlabHost != "gitlab.example.com" || r.EffectiveGitlabProject != "team/takt-bugs" {
		t.Fatalf("primary env fallback: %+v", r)
	}
	delete(env, EnvGitlabHostPrimary)
	delete(env, EnvGitlabProjectPrimary)
	if r := ResolveTransportReadiness(Config{}, getenv); r.EffectiveGitlabHost != "legacy.example.com" || r.EffectiveGitlabProject != "legacy/takt-bugs" {
		t.Fatalf("legacy env fallback: %+v", r)
	}
	delete(env, EnvGitlabHostLegacy)
	delete(env, EnvGitlabProjectLegacy)
	if r, ep, err := resolveTransport(Config{}, getenv); err != nil || r.TransportKind != TransportProxy || ep != "https://p1.example/v1" {
		t.Fatalf("proxy primary env fallback: %+v %q %v", r, ep, err)
	}
	delete(env, EnvEndpointPrimary)
	if _, ep, err := resolveTransport(Config{}, getenv); err != nil || ep != "https://p2.example/v1" {
		t.Fatalf("proxy legacy env fallback: %q %v", ep, err)
	}
	if r := ResolveTransportReadiness(Config{}, noEnv); r.TransportConfigured || r.TransportErrorCode != ErrorCodeNotConfigured {
		t.Fatalf("empty must be not_configured: %+v", r)
	}
}

func TestSanitizeReportSecretClassesLimitsAndNoFalsePositives(t *testing.T) {
	t.Parallel()
	in := ReportInput{
		Title: "Bug on DEV/100 QAS/100 QAS 200 QAS_300 QAS(400) QAS:500 QAS-600 QAS PROD\nwith password=SuperSecret123",
		Summary: strings.Join([]string{
			"L1: passwd=abc123 pwd=xyz987 sap-password=sapSecret1 sap_password=sapSecret2 secret=mySecretValue client_secret=cs_999 api_key=ak_123 apikey=ak_456",
			"L2: access_token=at_111 refresh_token=rt_222 x-csrf-token=csrf_333 session_id=sess_444",
			"L3: glpat-abcDEF12345678 ghp_1234567890abcdef gho_abcdef1234567890 github_pat_1234567890abcdef xoxb-12345678-abcdef sk-proj-abcdefghijklmnopqrstuvwx eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1c2VyMSJ9.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c",
			"L4: DEV 123 TEST 234 PRD 345 DEV_100 TEST_200 PRD_300 DEV(100) S4H/100 ERP_200 XYZ(300) DEVK900123 S4HK912345 SID=XYZ system: X9P система: ERP",
			"L5: mandant='100' MANDT \"200\" sap_client=300 client 456 клиент: 567 мандант 678 мандант=789 client=123 client#234 Клиент 345 МАНДАНТ: 789 манданта №400 манданте #500 клиент: \"600\"",
			"L6: sap_sessionid_DEV_100=sessVal1 MYSAPSSO2=ssoVal2 jsessionid=jsessVal3 sap-usercontext=sap-client=100 2001:db8::1 fe80::1 [::1]:8080 and ::1 \\\\fileserver.example\\share\\dir\\secret.txt ~/work/private.txt",
		}, "\n"),
		StepsToReproduce: strings.Join([]string{
			"1. Authorization: Bearer secretBearerToken123 and Basic dXNlcjpwYXNz Cookie: SAP_SESSIONID=abc123 Set-Cookie: sid=xyz",
			"2. https://alice:hunter2@sap.internal.example:8443/sap/bc https://gitlab.internal.example/org/repo gitlab.example.com api.example.com:8443 service.example.ru localhost localhost:3000 host.corp.example 10.24.55.12:8000",
			"3. dev.user@example.org /home/alice/work/file.abap C:\\Users\\alice\\secret.txt",
			"4. Keep: HTTP 404 504 Gateway Timeout test 500 ms test 300 items port 808 Status 200 OK main.go ports.d.ts view.tsx app.js sap-settings.json README.md ci.yml cfg.yaml zcl_demo.clas.abap manifest.xml notes.txt run.log build.sh takt.exe v1.4.0 1.4.0 io.EOF 12:34:56 2026-12-20T15:04:05Z system: error system: linux system: S4HANA client 5000ms mandant=1000 std::vector code::404",
			"5. End line",
		}, "\n"),
		Expected:     "Clean on TEST/200 without MANDT=100 or sap-client=200 or PRD/300",
		Actual:       "-----BEGIN RSA PRIVATE KEY-----\nMIIEpAIBAAKCAQEAt0secretkeydata\n-----END RSA PRIVATE KEY-----\n| 100 | 0000004200 | CUST_SECRET | 99999.00 |\n100\t0000004200\tCUST_TAB_SECRET\t99999.00",
		Severity:     SeverityCritical,
		Component:    ComponentSidecar,
		ErrorDetails: "CLASS zcl_secret IMPLEMENTATION.\n  METHOD run.\n    DATA lv_x TYPE string.\n  ENDMETHOD.\nENDCLASS.\n--- a/zcl_demo.clas.abap\n+++ b/zcl_demo.clas.abap\n@@ -1,3 +1,3 @@\n-old\n+new secret line",
	}
	draft, cats, cnt := SanitizeReport(in)
	if strings.Contains(draft.Title, "\n") || !strings.Contains(draft.Title, "DEV") || !strings.Contains(draft.Title, "TEST") || !strings.Contains(draft.Title, "PRD") {
		t.Fatalf("unexpected title: %q", draft.Title)
	}
	if strings.Count(draft.Summary, "\n") < 4 || strings.Count(draft.StepsToReproduce, "\n") < 4 {
		t.Fatalf("newlines lost in summary/steps")
	}
	combined := strings.Join([]string{draft.Title, draft.Summary, draft.StepsToReproduce, draft.Expected, draft.Actual, draft.ErrorDetails}, "\n")
	for _, bad := range []string{
		"SuperSecret123", "abc123", "xyz987", "sapSecret1", "sapSecret2", "mySecretValue", "cs_999", "ak_123", "ak_456",
		"at_111", "rt_222", "csrf_333", "sess_444", "glpat-abcDEF12345678", "ghp_1234567890abcdef", "gho_abcdef1234567890",
		"github_pat_1234567890abcdef", "xoxb-12345678-abcdef", "sk-proj-abcdefghijklmnopqrstuvwx", "eyJhbGciOiJIUzI1NiJ9",
		"secretBearerToken123", "dXNlcjpwYXNz", "SAP_SESSIONID", "hunter2", "sap.internal.example", "gitlab.internal.example",
		"gitlab.example.com", "api.example.com:8443", "service.example.ru", "localhost", "host.corp.example", "10.24.55.12",
		"dev.user@example.org", "/home/alice/work/file.abap", `C:\Users\alice\secret.txt`, `\\fileserver.example\share\dir\secret.txt`,
		"~/work/private.txt", "MIIEpAIBAAKCAQEAt0secretkeydata", "BEGIN RSA PRIVATE KEY", "CUST_SECRET", "CUST_TAB_SECRET",
		"zcl_secret", "new secret line", "DEV/100", "TEST/200", "PRD/300", "QAS", "PROD", "DEV 123", "TEST 234", "PRD 345",
		"DEV_100", "S4H/100", "ERP_200", "XYZ(300)", "DEVK900123", "S4HK912345", "SID=XYZ", "system: X9P", "система: ERP",
		"MANDT=100", "sap-client=200", "client 456", "клиент: 567", "мандант 678", "№400", "#500", "\"600\"",
		"sessVal1", "ssoVal2", "jsessVal3", "2001:db8::1", "fe80::1", "[::1]:8080", "::1",
	} {
		if strings.Contains(combined, bad) {
			t.Errorf("leaked %q in:\n%s", bad, combined)
		}
	}
	for _, keep := range []string{
		"HTTP 404", "504 Gateway Timeout", "test 500 ms", "test 300 items", "port 808", "Status 200 OK",
		"main.go", "ports.d.ts", "view.tsx", "app.js", "sap-settings.json", "README.md", "ci.yml", "cfg.yaml",
		"zcl_demo.clas.abap", "manifest.xml", "notes.txt", "run.log", "build.sh", "takt.exe", "v1.4.0", "1.4.0",
		"io.EOF", "12:34:56", "2026-12-20T15:04:05Z", "system: error", "system: linux", "system: S4HANA",
		"client 5000ms", "mandant=1000", "std::vector", "code::404",
	} {
		if !strings.Contains(draft.StepsToReproduce, keep) {
			t.Errorf("false positive removed %q from:\n%s", keep, draft.StepsToReproduce)
		}
	}
	for _, wantCat := range []string{"pem_private_key", "abap_source", "diff", "table_dump", "credentials", "token", "secret", "sap_transport", "sap_system", "sap_client", "email", "local_path", "url", "ipv6", "ipv4"} {
		if !slices.Contains(cats, wantCat) {
			t.Errorf("missing category %q in %v", wantCat, cats)
		}
	}
	if cnt < 15 {
		t.Fatalf("expected redaction count >= 15, got %d", cnt)
	}
	big, _, _ := SanitizeReport(ReportInput{Title: strings.Repeat("T", 500), Summary: strings.Repeat("S", 6000), StepsToReproduce: strings.Repeat("P", 6000), Expected: strings.Repeat("E", 6000), Actual: strings.Repeat("A", 6000), Severity: SeverityLow, Component: ComponentUI, ErrorDetails: strings.Repeat("D", 6000)})
	if utf8.RuneCountInString(big.Title) > 200 || utf8.RuneCountInString(big.Summary) > 4000 || utf8.RuneCountInString(big.ErrorDetails) > 4000 {
		t.Fatalf("max lengths exceeded")
	}
	for _, tc := range [][2]string{{"  1.4.9  ", "1.4.9"}, {"", "unknown"}, {"   ", "unknown"}, {"1.4.9\r\nX: bad", "unknown"}, {"1.4.9\x7f", "unknown"}} {
		if got := NewManager(Options{SidecarVersion: tc[0]}).opts.SidecarVersion; got != tc[1] {
			t.Errorf("SidecarVersion(%q) = %q, want %q", tc[0], got, tc[1])
		}
	}
}

func TestManagerModesConsentAutoDedupeRateLimitAndProxy429(t *testing.T) {
	t.Parallel()
	clk := newFakeClock()
	var hits atomic.Int32
	var lastBody ProxyPayload
	var lastHdr http.Header
	var status429 atomic.Bool
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := hits.Add(1)
		lastHdr = r.Header.Clone()
		raw, _ := io.ReadAll(r.Body)
		_ = json.Unmarshal(raw, &lastBody)
		w.Header().Set("Content-Type", "application/json")
		if status429.Load() {
			w.Header().Set("Retry-After", "45")
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = w.Write([]byte(`{"ok":false,"message":"Slow down","retryAfterSeconds":45}`))
			return
		}
		w.WriteHeader(http.StatusCreated)
		_ = json.NewEncoder(w).Encode(ProxyResponse{OK: true, IssueID: int64(1000 + n), IssueIid: int64(n), IssueURL: fmt.Sprintf("https://gitlab.internal.example/org/takt/-/issues/%d", n)})
	}))
	defer srv.Close()

	mgr := NewManager(Options{Config: Config{Mode: ModeOff, EndpointURL: srv.URL + "/v1"}, SidecarVersion: "1.0.0", TaktVersion: "1.2.2", OS: "linux/amd64", DedupeWindow: 15 * time.Minute, RateLimitWindow: 10 * time.Minute, MaxReportsPerWindow: 2, Now: clk.Now, EnvLookup: func(string) string { return "" }})
	if res, err := mgr.Report(context.Background(), sampleInput(), "DEV", ScopeMeta{"ws-1", "th-1"}); err != nil || res.OK || res.Status != StatusDisabled || hits.Load() != 0 || len(mgr.List().Reports) != 0 {
		t.Fatalf("mode=off failed: %+v %v hits=%d", res, err, hits.Load())
	}

	mgr.UpdateConfig(Config{Mode: ModeConsent, EndpointURL: srv.URL + "/v1"})
	r1, err := mgr.Report(context.Background(), sampleInput(), "DEV", ScopeMeta{"ws-1", "th-1"})
	if err != nil || !r1.OK || r1.Status != StatusPendingConsent || r1.AlreadyPending || hits.Load() != 0 || r1.Metadata.TaktVersion != "1.2.2" {
		t.Fatalf("consent draft failed: %+v %v", r1, err)
	}
	if rDup, err := mgr.Report(context.Background(), sampleInput(), "DEV", ScopeMeta{"ws-1", "th-1"}); err != nil || !rDup.AlreadyPending || rDup.ReportID != r1.ReportID || mgr.List().PendingCount != 1 {
		t.Fatalf("consent dedupe failed: %+v %v", rDup, err)
	}
	edited := "Updated with token glpat-secretValue999999 and DEV/100"
	conf, err := mgr.Confirm(context.Background(), ConfirmParams{ReportID: r1.ReportID, Summary: &edited})
	if err != nil || !conf.OK || conf.Status != StatusSubmitted || conf.IssueIid != 1 || hits.Load() != 1 || !strings.Contains(conf.AgentSignal, "#1") {
		t.Fatalf("confirm failed: %+v %v", conf, err)
	}
	if strings.Contains(lastBody.Summary, "glpat-secretValue999999") || strings.Contains(lastBody.Summary, "DEV/100") || lastHdr.Get("Authorization") != "" || lastHdr.Get("Private-Token") != "" || lastHdr.Get("Cookie") != "" || lastHdr.Get("X-Client-Name") != "takt" || lastHdr.Get("X-Takt-Report-Fingerprint") == "" || !strings.HasPrefix(lastHdr.Get("User-Agent"), "takt-sidecar/1.0.0") {
		t.Fatalf("confirm sanitization/headers failed: summary=%q hdr=%v", lastBody.Summary, lastHdr)
	}
	in2 := sampleInput()
	in2.Title = "Reject me"
	rRejDraft, _ := mgr.Report(context.Background(), in2, "TEST", ScopeMeta{})
	if rej, err := mgr.Reject(RejectParams{ReportID: rRejDraft.ReportID, Reason: "password=TopSecret42"}); err != nil || !rej.OK || rej.Status != StatusRejected || strings.Contains(rej.AgentSignal, "TopSecret42") || hits.Load() != 1 {
		t.Fatalf("reject failed: %+v %v", rej, err)
	}

	// Auto mode dedupe + deterministic rate limit + expiry + proxy 429 + missing endpoint.
	mgr.UpdateConfig(Config{Mode: ModeAuto, EndpointURL: srv.URL + "/v1"})
	clk.Advance(5 * time.Minute)
	if rDup, err := mgr.Report(context.Background(), sampleInput(), "DEV", ScopeMeta{}); err != nil || !rDup.OK || rDup.Status != StatusDeduplicated || hits.Load() != 1 {
		t.Fatalf("auto dedupe failed: %+v %v hits=%d", rDup, err, hits.Load())
	}
	in3, in4 := sampleInput(), sampleInput()
	in3.Title, in4.Title = "Distinct #2", "Distinct #3"
	if r2, err := mgr.Report(context.Background(), in3, "DEV", ScopeMeta{}); err != nil || !r2.OK || hits.Load() != 2 {
		t.Fatalf("auto 2nd failed: %+v %v", r2, err)
	}
	if r3, err := mgr.Report(context.Background(), in4, "DEV", ScopeMeta{}); err != nil || r3.OK || r3.Status != StatusRateLimited || r3.RetryAfterSeconds <= 0 || hits.Load() != 2 {
		t.Fatalf("auto rate limit failed: %+v %v", r3, err)
	}
	clk.Advance(6 * time.Minute)
	if r3ok, err := mgr.Report(context.Background(), in4, "DEV", ScopeMeta{}); err != nil || !r3ok.OK || hits.Load() != 3 {
		t.Fatalf("auto post-window retry failed: %+v %v", r3ok, err)
	}
	clk.Advance(11 * time.Minute)
	if r1Again, err := mgr.Report(context.Background(), sampleInput(), "PRD", ScopeMeta{}); err != nil || !r1Again.OK || hits.Load() != 4 {
		t.Fatalf("auto post-dedupe resubmit failed: %+v %v", r1Again, err)
	}
	clk.Advance(11 * time.Minute)
	status429.Store(true)
	in5 := sampleInput()
	in5.Title = "Hit 429"
	if r429, err := mgr.Report(context.Background(), in5, "DEV", ScopeMeta{}); err != nil || r429.OK || r429.Status != StatusRateLimited || r429.RetryAfterSeconds != 45 {
		t.Fatalf("proxy 429 failed: %+v %v", r429, err)
	}
	mgr.UpdateConfig(Config{Mode: ModeAuto})
	if rNoEP, err := mgr.Report(context.Background(), in5, "DEV", ScopeMeta{}); err != nil || rNoEP.OK || rNoEP.Status != StatusFailed || !strings.Contains(rNoEP.Error, "not configured") {
		t.Fatalf("missing endpoint failed: %+v %v", rNoEP, err)
	}
}

func TestGlabSubmitDedupeMoved405ErrorsAndRetry(t *testing.T) {
	t.Parallel()
	// 1. Submit creates issue with markdown, labels, defense-in-depth sanitization.
	client, logFile := newTestGlabClient(t, "submit_new")
	resp, err := client.Submit(context.Background(), "gitlab.example.com", "team/takt-bugs", ProxyPayload{
		SchemaVersion: 1, Fingerprint: "0123456789abcdef0123456789abcdef",
		ReportInput: ReportInput{Title: "Publish stall on DEV 123", Summary: "Leaked glpat-secret12345678", StepsToReproduce: "1. Run", Expected: "OK", Actual: "Hangs", Severity: SeverityHigh, Component: ComponentPublish, ErrorDetails: "client 456"},
		Metadata:    Metadata{"1.2.6", "1.2.6", "linux/amd64", "DEV"}, RedactionsApplied: []string{"token"}, CreatedAt: "2026-12-16T06:00:00Z",
	})
	if err != nil || !resp.OK || resp.IssueID != 9001 || resp.IssueIid != 77 || resp.Deduplicated {
		t.Fatalf("glab submit failed: %+v %v", resp, err)
	}
	calls := readHelperCalls(t, logFile)
	if len(calls) != 3 || !slices.Contains(calls[2].Args, "projects/team%2Ftakt-bugs/issues") || strings.Contains(strings.Join(calls[2].Args, " "), "glpat-") {
		t.Fatalf("unexpected glab submit calls: %+v", calls)
	}
	var body struct{ Title, Description, Labels string }
	_ = json.Unmarshal([]byte(calls[2].Stdin), &body)
	if body.Labels != "agent-report,severity::high,component::publish" || strings.Contains(body.Title, "DEV 123") || strings.Contains(body.Description, "glpat-secret12345678") || strings.Contains(body.Description, "client 456") || !strings.Contains(body.Description, "<!-- takt-fingerprint: 0123456789abcdef0123456789abcdef -->") {
		t.Fatalf("unexpected markdown payload: %+v", body)
	}

	// 2. Persistent dedupe across restarts (search hit, fallback hit, closed ignored).
	in := sampleInput()
	draft, _, _ := SanitizeReport(in)
	fp := Fingerprint(draft)
	for _, tc := range []struct {
		scen    string
		wantIID int64
		wantDup bool
		wantLen int
	}{{"dedupe_search_hit", 55, true, 1}, {"dedupe_fallback_hit", 57, true, 2}, {"dedupe_closed_ignored", 78, false, 2}} {
		c, lf := newTestGlabClient(t, tc.scen, "GLAB_HELPER_FP="+fp)
		mgr := NewManager(Options{Config: Config{Mode: ModeAuto, GitlabHost: "gitlab.example.com", GitlabProject: "team/takt-bugs"}, GlabClient: c, Now: newFakeClock().Now, EnvLookup: func(string) string { return "" }})
		res, err := mgr.Report(context.Background(), in, "DEV", ScopeMeta{})
		if err != nil || !res.OK || res.IssueIid != tc.wantIID || res.Deduplicated != tc.wantDup || len(readHelperCalls(t, lf)) < tc.wantLen {
			t.Errorf("%s: got (%+v, %v) calls=%d", tc.scen, res, err, len(readHelperCalls(t, lf)))
		}
	}

	// 3. HTTP 405 moved project auto-resolve + failure hint.
	cOK, lfOK := newTestGlabClient(t, "moved_405_resolve_ok")
	mOK := NewManager(Options{Config: Config{Mode: ModeAuto, GitlabHost: "gitlab.example.com", GitlabProject: "old-group/old-proj"}, GlabClient: cOK, Now: newFakeClock().Now, EnvLookup: func(string) string { return "" }})
	if res, err := mOK.Report(context.Background(), in, "DEV", ScopeMeta{}); err != nil || !res.OK || res.IssueIid != 88 || len(readHelperCalls(t, lfOK)) != 5 {
		t.Fatalf("moved_405_resolve_ok failed: %+v %v calls=%d", res, err, len(readHelperCalls(t, lfOK)))
	}
	cFail, lfFail := newTestGlabClient(t, "moved_405_resolve_fail")
	mFail := NewManager(Options{Config: Config{Mode: ModeAuto, GitlabHost: "gitlab.example.com", GitlabProject: "old-group/old-proj"}, GlabClient: cFail, Now: newFakeClock().Now, EnvLookup: func(string) string { return "" }})
	if res, err := mFail.Report(context.Background(), in, "DEV", ScopeMeta{}); err != nil || res.OK || res.ErrorCode != ErrorCodeProjectInaccessible || strings.Contains(strings.ToLower(res.Hint), "vpn") || !strings.Contains(res.Hint, "Settings → SAP ADE → Bug Reporting") || len(readHelperCalls(t, lfFail)) != 4 {
		t.Fatalf("moved_405_resolve_fail failed: %+v %v calls=%d", res, err, len(readHelperCalls(t, lfFail)))
	}

	// 4. Error classification + CheckGlab + Confirm retry after fixing config.
	if chk := NewGlabClient(GlabClientOptions{Binary: "glab", LookPath: func(string) (string, error) { return "", exec.ErrNotFound }}).Check(context.Background(), "gitlab.example.com", "team/takt-bugs"); chk.OK || chk.Status != CheckGlabStatus(ErrorCodeGlabNotInstalled) {
		t.Fatalf("not_installed failed: %+v", chk)
	}
	for _, tc := range []struct {
		scen string
		want ErrorCode
		no   string
	}{{"auth_401", ErrorCodeGlabNotAuthenticated, "glpat-leaked12345678"}, {"user_403_scope", ErrorCodeGlabNotAuthenticated, ""}, {"project_403", ErrorCodeProjectInaccessible, ""}, {"project_404", ErrorCodeProjectInaccessible, ""}, {"rate_429", ErrorCodeRateLimited, ""}, {"network_err", ErrorCodeNetworkError, "10.20.30.40"}} {
		c, _ := newTestGlabClient(t, tc.scen)
		chk := c.Check(context.Background(), "gitlab.example.com", "team/takt-bugs")
		if chk.OK || chk.Status != CheckGlabStatus(tc.want) || (tc.no != "" && strings.Contains(chk.Message, tc.no)) {
			t.Errorf("%s: got %+v, want %s", tc.scen, chk, tc.want)
		}
	}
	cSlow, _ := newTestGlabClient(t, "sleep")
	cSlow.Timeout = 50 * time.Millisecond
	if chk := cSlow.Check(context.Background(), "gitlab.example.com", "team/takt-bugs"); chk.OK || chk.Status != CheckGlabStatus(ErrorCodeTimeout) {
		t.Fatalf("timeout check failed: %+v", chk)
	}
	cCheck, _ := newTestGlabClient(t, "check_ok")
	mChk := NewManager(Options{Config: Config{Mode: ModeConsent}, GlabClient: cCheck, Now: newFakeClock().Now, EnvLookup: func(string) string { return "" }})
	if chk := mChk.CheckGlab(context.Background(), CheckGlabParams{}); chk.OK || chk.Status != CheckGlabStatus(ErrorCodeNotConfigured) {
		t.Fatalf("empty checkGlab failed: %+v", chk)
	}
	if chk := mChk.CheckGlab(context.Background(), CheckGlabParams{"-evil", "team/takt-bugs"}); chk.OK || chk.Status != CheckGlabStatus(ErrorCodeNotConfigured) {
		t.Fatalf("invalid checkGlab failed: %+v", chk)
	}
	if chk := mChk.CheckGlab(context.Background(), CheckGlabParams{"https://gitlab.example.com/", "team/takt-bugs.git"}); !chk.OK || chk.Status != CheckGlabStatusOK || chk.Username != "dev_alice" {
		t.Fatalf("ok checkGlab failed: %+v", chk)
	}
	// Structured error on unconfigured confirm -> UpdateConfig -> retry succeeds & clears error fields.
	cSub, lfSub := newTestGlabClient(t, "submit_new")
	mRetry := NewManager(Options{Config: Config{Mode: ModeConsent}, GlabClient: cSub, Now: newFakeClock().Now, EnvLookup: func(string) string { return "" }})
	rep, _ := mRetry.Report(context.Background(), in, "QAS", ScopeMeta{"ws-1", "th-1"})
	if rep.Metadata.Environment != "TEST" || !strings.Contains(rep.TransportHint, "Settings → SAP ADE → Bug Reporting") {
		t.Fatalf("unexpected pending report: %+v", rep)
	}
	if cf, err := mRetry.Confirm(context.Background(), ConfirmParams{ReportID: rep.ReportID}); err != nil || cf.OK || cf.Status != StatusFailed || cf.ErrorCode != ErrorCodeNotConfigured || len(readHelperCalls(t, lfSub)) != 0 {
		t.Fatalf("unconfigured confirm failed: %+v %v", cf, err)
	}
	mRetry.UpdateConfig(Config{Mode: ModeConsent, GitlabHost: "gitlab.example.com", GitlabProject: "team/takt-bugs"})
	if cf2, err := mRetry.Confirm(context.Background(), ConfirmParams{ReportID: rep.ReportID}); err != nil || !cf2.OK || cf2.Status != StatusSubmitted || cf2.IssueIid != 77 || cf2.ErrorCode != "" || cf2.Hint != "" {
		t.Fatalf("retry confirm failed: %+v %v", cf2, err)
	}
}
