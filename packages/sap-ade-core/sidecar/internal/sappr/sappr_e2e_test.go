package sappr_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"sap-ade-sidecar/internal/domain/failure"
	"sap-ade-sidecar/internal/fakesaptest"
	"sap-ade-sidecar/internal/jobs"
	"sap-ade-sidecar/internal/sap"
	"sap-ade-sidecar/internal/sappr"
	"sap-ade-sidecar/internal/store"
)

func e2eQuotedETag(lines []string) string {
	h := sha256.Sum256([]byte(strings.Join(lines, "\n")))
	return `"` + hex.EncodeToString(h[:]) + `"`
}

func e2eAbapHasCode(line string) bool {
	trimmed := strings.TrimSpace(line)
	return trimmed != "" && !strings.HasPrefix(line, "*") && !strings.HasPrefix(trimmed, "\"")
}

// startRealSAPSession starts a real sap.Server over in-memory MCP transport pointed at baseURL.
func startRealSAPSession(t *testing.T, ctx context.Context, baseURL, user string) *mcp.ClientSession {
	t.Helper()
	sapSrv, closeAPI := sap.NewServerWithCleanup(sap.Config{
		BaseURL:            baseURL,
		System:             "DEV",
		User:               user,
		Password:           "synthetic-secret",
		WriteEnabled:       true,
		Timeout:            5 * time.Second,
		ReadbackRetryDelay: time.Millisecond,
	})
	sTrans, cTrans := mcp.NewInMemoryTransports()
	runCtx, cancel := context.WithCancel(ctx)
	srvDone := make(chan error, 1)
	go func() { srvDone <- sapSrv.Run(runCtx, sTrans) }()
	session, err := mcp.NewClient(&mcp.Implementation{Name: "sappr-e2e", Version: "1.0.0"}, nil).Connect(runCtx, cTrans, nil)
	if err != nil {
		cancel()
		<-srvDone
		closeAPI()
		t.Fatalf("connect real sap.Server: %v", err)
	}
	t.Cleanup(func() {
		_ = session.Close()
		cancel()
		<-srvDone
		closeAPI()
	})
	return session
}

// e2eRealSAPBackend is a single configurable MergeBackend wired to a real sap.Server with strictObject validation.
type e2eRealSAPBackend struct {
	session            *mcp.ClientSession
	mgr                *sappr.Manager
	transport          string
	normalizedReadback bool
	readbackClassPart  bool
	inspectViaReadSrc  bool
	resolveBlobs       bool

	mu                sync.Mutex
	executed          []string
	checkpointResults []sappr.StepWriteResult
	readbackCalls     atomic.Int32
	inspectCalls      atomic.Int32
	checkpointCalls   atomic.Int32
}

func (b *e2eRealSAPBackend) callMCP(ctx context.Context, toolName string, args map[string]any) (map[string]any, error) {
	if err := sap.ValidateToolInput(toolName, args); err != nil {
		return nil, fmt.Errorf("strictObject ValidateToolInput(%s): %w", toolName, err)
	}
	res, err := b.session.CallTool(ctx, &mcp.CallToolParams{Name: toolName, Arguments: args})
	if err != nil {
		return nil, err
	}
	var payload map[string]any
	var text string
	for _, c := range res.Content {
		if tc, ok := c.(*mcp.TextContent); ok && strings.TrimSpace(tc.Text) != "" {
			text = tc.Text
			_ = json.Unmarshal([]byte(text), &payload)
			break
		}
	}
	if res.IsError {
		code, _ := payload["code"].(string)
		msg, _ := payload["message"].(string)
		phase, _ := payload["phase"].(string)
		if code == "" {
			code = "HTTP_409"
			msg = text
		}
		return payload, failure.New(code, phase, failure.EffectUnknown, failure.RetryNone, msg, payload)
	}
	return payload, nil
}

func (b *e2eRealSAPBackend) ReadPRBlob(ctx context.Context, sha string) ([]byte, error) {
	return b.mgr.ReadBlob(ctx, sha)
}
func (b *e2eRealSAPBackend) PreflightStep(_ context.Context, _ *jobs.JobContext, _ *sappr.SapPullRequest, step sappr.MergeStep) (*sappr.StepPreflightResult, error) {
	return &sappr.StepPreflightResult{ObjectKey: step.ObjectKey, CurrentETag: step.ExpectedETag, HTTPCalls: 1, SkipBufferHint: true}, nil
}
func (b *e2eRealSAPBackend) VerifyWorkbenchTasks(_ context.Context, _ *jobs.JobContext, _ *sappr.SapPullRequest, _ string) error {
	return nil
}
func (b *e2eRealSAPBackend) RunSyntaxAndATC(_ context.Context, _ *jobs.JobContext, _ *sappr.SapPullRequest, _ []sappr.MergeStep) error {
	return nil
}
func (b *e2eRealSAPBackend) CreateTransport(_ context.Context, _ *jobs.JobContext, _ *sappr.SapPullRequest, _ string) (string, error) {
	return b.transport, nil
}
func (b *e2eRealSAPBackend) FindRecentTransports(_ context.Context, _ *jobs.JobContext, _ *sappr.SapPullRequest, _ time.Time, _ string) ([]string, error) {
	return []string{b.transport}, nil
}
func (b *e2eRealSAPBackend) ExecuteStep(ctx context.Context, _ *jobs.JobContext, pr *sappr.SapPullRequest, step sappr.MergeStep, transport, expectedETag string, _ bool) (*sappr.StepWriteResult, error) {
	var env struct {
		Tool string         `json:"tool"`
		Args map[string]any `json:"args"`
	}
	if err := json.Unmarshal(step.Raw, &env); err != nil {
		return nil, err
	}
	args := make(map[string]any, len(env.Args)+3)
	for k, v := range env.Args {
		if k != "path" {
			args[k] = v
		}
	}
	args["transport"] = transport
	if expectedETag != "" && !strings.EqualFold(expectedETag, "new") {
		args["expectedEtag"] = expectedETag
	} else {
		delete(args, "expectedEtag")
	}
	if b.resolveBlobs && b.mgr != nil {
		target, err := sappr.ResolveEffectiveTarget(ctx, sappr.EffectiveTargetRequest{
			PR: pr, Path: step.Path, InlineArgs: env.Args, ReadBlob: b.mgr.ReadBlob,
		})
		if err != nil {
			return nil, err
		}
		if target.Found {
			if env.Tool == "sap_write_class_part" {
				args["lines"] = target.Lines
			} else if env.Tool == "sap_write_source" {
				args["source"] = target.Source
			}
		}
	}
	out, err := b.callMCP(ctx, env.Tool, args)
	if err != nil {
		return nil, err
	}
	b.mu.Lock()
	b.executed = append(b.executed, step.ObjectKey)
	b.mu.Unlock()
	etag, _ := out["etag"].(string)
	return &sappr.StepWriteResult{
		StepIndex: step.Index, ObjectKey: step.ObjectKey, Path: step.Path,
		IsClassPart: env.Tool == "sap_write_class_part", ActualETag: etag,
		CTS:                &sappr.CTSEvidence{Outcome: sappr.CTSConfirmed, Transport: transport},
		NormalizedReadback: b.normalizedReadback, HTTPCalls: 2,
	}, nil
}
func (b *e2eRealSAPBackend) ReadbackStep(ctx context.Context, _ *jobs.JobContext, _ *sappr.SapPullRequest, step sappr.MergeStep) (*sappr.StepReadbackResult, error) {
	b.readbackCalls.Add(1)
	if !b.readbackClassPart {
		return &sappr.StepReadbackResult{StepIndex: step.Index, ObjectKey: step.ObjectKey, Path: step.Path, ActualETag: step.ExpectedETag, HTTPCalls: 1}, nil
	}
	var env struct {
		Args map[string]any `json:"args"`
	}
	_ = json.Unmarshal(step.Raw, &env)
	out, err := b.callMCP(ctx, "sap_read_class_part", map[string]any{"name": env.Args["name"], "part": env.Args["part"]})
	if err != nil {
		return nil, err
	}
	var lines []string
	if raw, ok := out["lines"].([]any); ok {
		for _, it := range raw {
			if s, ok := it.(string); ok {
				lines = append(lines, s)
			}
		}
	}
	etag, _ := out["etag"].(string)
	return &sappr.StepReadbackResult{StepIndex: step.Index, ObjectKey: step.ObjectKey, Path: step.Path, ActualETag: etag, ReadbackLines: lines, HTTPCalls: 1}, nil
}
func (b *e2eRealSAPBackend) InspectStepInSAP(ctx context.Context, _ *jobs.JobContext, _ *sappr.SapPullRequest, step sappr.MergeStep, transport string) (*sappr.StepReconcileStatus, error) {
	b.inspectCalls.Add(1)
	if !b.inspectViaReadSrc {
		return &sappr.StepReconcileStatus{StepIndex: step.Index, ObjectKey: step.ObjectKey, Path: step.Path, Outcome: sappr.ReconcileConfirmedNotApplied, State: "remaining"}, nil
	}
	out, err := b.callMCP(ctx, "sap_read_source", map[string]any{"type": step.ObjectType, "name": step.ObjectName})
	if err != nil {
		return nil, err
	}
	actualETag, _ := out["etag"].(string)
	outcome := sappr.ReconcileConfirmedApplied
	if strings.EqualFold(actualETag, step.ExpectedETag) {
		outcome = sappr.ReconcileConfirmedNotApplied
	}
	return &sappr.StepReconcileStatus{
		StepIndex: step.Index, Identity: sappr.IdentityOf(step), ObjectKey: step.ObjectKey, Path: step.Path,
		Outcome: outcome, State: outcome.LegacyState(), ActualETag: actualETag,
		CTS:    &sappr.CTSEvidence{Outcome: sappr.CTSConfirmed, Transport: transport},
		InE071: outcome == sappr.ReconcileConfirmedApplied, HTTPCalls: 1,
	}, nil
}
func (b *e2eRealSAPBackend) UpdateCheckpoints(_ context.Context, _ *sappr.SapPullRequest, results []sappr.StepWriteResult) (map[string]string, error) {
	b.checkpointCalls.Add(1)
	b.mu.Lock()
	b.checkpointResults = append([]sappr.StepWriteResult(nil), results...)
	b.mu.Unlock()
	out := make(map[string]string, len(results))
	for _, r := range results {
		if r.Path != "" && r.ActualETag != "" {
			out[r.Path] = r.ActualETag
		}
	}
	return out, nil
}
func (b *e2eRealSAPBackend) TriggerChildRecheck(_ context.Context, _ *sappr.SapPullRequest) {}
func (b *e2eRealSAPBackend) RecordAudit(_ context.Context, _ sappr.MergeAuditEvent)         {}
func (b *e2eRealSAPBackend) EmitPrChanged(_ *sappr.SapPullRequest)                          {}
func (b *e2eRealSAPBackend) EmitMergeProgress(_ sappr.MergeProgressEvent)                   {}

func newE2EHarness(t *testing.T, backend *e2eRealSAPBackend) (*sappr.Manager, *jobs.BackgroundJobRunner, *sappr.MergeRunner) {
	t.Helper()
	base := time.Date(2026, 12, 26, 1, 0, 0, 0, time.UTC)
	var tick atomic.Int64
	clk := func() time.Time { return base.Add(time.Duration(tick.Add(1)) * time.Second) }
	sq, err := store.OpenMemorySQLiteStore()
	if err != nil {
		t.Fatalf("OpenMemorySQLiteStore: %v", err)
	}
	t.Cleanup(func() { _ = sq.Close() })
	ps := sappr.NewPublicationStore(sq)
	mgr, err := sappr.NewManager(sappr.ManagerOptions{PublicationStore: ps, Blobs: sappr.NewMemoryBlobStore(clk), Clock: clk})
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	backend.mgr = mgr
	jr := jobs.NewRunner(jobs.RunnerOptions{JobStore: ps, Clock: clk})
	t.Cleanup(func() { _ = jr.Shutdown(context.Background()) })
	runner, err := sappr.NewMergeRunner(sappr.MergeRunnerOptions{
		Manager: mgr, Jobs: jr, Backend: backend, Clock: clk, MaxResumeAttempts: 0,
		BackoffSchedule: []time.Duration{0}, JitterFn: func(d time.Duration) time.Duration { return d },
	})
	if err != nil {
		t.Fatalf("NewMergeRunner: %v", err)
	}
	return mgr, jr, runner
}

func e2eWriteTransportMocks(w http.ResponseWriter, r *http.Request, reqNum, taskNum, user string, e071Rows []map[string]any) bool {
	enc := func(v any) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(v)
	}
	switch {
	case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/api/ide/locks/"):
		parts := strings.Split(strings.TrimPrefix(r.URL.Path, "/api/ide/locks/"), "/")
		lType, lName := "CLASS", "ZOBJ"
		if len(parts) >= 2 {
			lType, lName = parts[0], parts[1]
		}
		enc(map[string]any{"type": lType, "name": lName, "locked": false, "owner": nil, "own": false})
		return true
	case r.Method == http.MethodGet && r.URL.Path == "/api/ide/transports/"+reqNum:
		enc(map[string]any{"trkorr": reqNum, "status": "D", "strkorr": "", "user": user})
		return true
	case r.Method == http.MethodGet && r.URL.Path == "/api/ide/transports/"+taskNum:
		enc(map[string]any{"trkorr": taskNum, "status": "D", "strkorr": reqNum, "user": user})
		return true
	case r.Method == http.MethodGet && r.URL.Path == "/api/ide/transports/"+reqNum+"/objects":
		enc(e071Rows)
		return true
	case r.Method == http.MethodGet && r.URL.Path == "/api/ide/tables/E070/data":
		enc(map[string]any{
			"name": "E070",
			"rows": []map[string]any{
				{"TRKORR": reqNum, "TRFUNCTION": "K", "TRSTATUS": "D", "STRKORR": "", "AS4USER": user},
				{"TRKORR": taskNum, "TRFUNCTION": "S", "TRSTATUS": "D", "STRKORR": reqNum, "AS4USER": user},
			},
		})
		return true
	case r.Method == http.MethodGet && r.URL.Path == "/api/ide/tables/E071/data":
		enc(map[string]any{"name": "E071", "rows": e071Rows})
		return true
	case r.Method == http.MethodPost && r.URL.Path == "/api/ide/objects/transport-status":
		var req struct {
			Objects []struct {
				Type string `json:"type"`
				Name string `json:"name"`
			} `json:"objects"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		items := make([]map[string]any, 0, len(req.Objects))
		for _, o := range req.Objects {
			items = append(items, map[string]any{
				"type": o.Type, "name": o.Name, "packageName": "ZTEST_PKG", "supported": true,
				"entries": []map[string]any{{"trkorr": reqNum, "task": taskNum, "owner": user, "modifiable": true, "part": nil}},
			})
		}
		enc(items)
		return true
	}
	return false
}

// #274 E2E: real sap.Server + strictObject for empty/comment-only class_part 404 readback and fail-closed non-empty & gateway 404.
func TestE2E_RealSAPServer_EmptyClassPartReadback404AndFailClosed(t *testing.T) {
	t.Parallel()
	const reqNum, taskNum, user = "DEVK900274", "DEVK900275", "DEVUSER"

	cases := []struct {
		name      string
		partBody  string
		mode      string
		wantState sappr.PrState
		wantCkpt  int32
	}{
		{"comment_only_404_succeeds", "* comment-only testclasses\n\" second comment", "sap_no_code_404", sappr.StateMerged, 1},
		{"non_empty_404_fails_closed", "CLASS ltc_demo DEFINITION FOR TESTING.\nENDCLASS.", "sap_404_after_write", sappr.StateNeedsAttention, 0},
		{"gateway_404_fails_closed", "* comment-only testclasses\n\" second comment", "gateway_404_after_write", sappr.StateNeedsAttention, 0},
	}

	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
			defer cancel()

			var mu sync.Mutex
			var partStored []string
			written, readsAfterWrite := false, 0
			httpSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				mu.Lock()
				defer mu.Unlock()
				if e2eWriteTransportMocks(w, r, reqNum, taskNum, user, []map[string]any{
					{"TRKORR": taskNum, "PGMID": "R3TR", "OBJECT": "CLAS", "OBJ_NAME": "ZCL_274_E2E"},
				}) {
					return
				}
				w.Header().Set("Content-Type", "application/json")
				switch {
				case r.Method == http.MethodPost && strings.HasPrefix(r.URL.Path, "/api/ide/check/"):
					_ = json.NewEncoder(w).Encode(map[string]any{"program": "ZCL_274_E2E", "subrc": 0, "status": "OK", "checkedSource": "BUFFER", "errors": []any{}, "warnings": []any{}})
				case r.Method == http.MethodGet && r.URL.Path == "/api/ide/source/CLASS/ZCL_274_E2E/part/testclasses":
					if !written {
						w.WriteHeader(http.StatusNotFound)
						_ = json.NewEncoder(w).Encode(map[string]any{"status": 404, "title": "Object not found", "detail": "Class part has no code", "rfcKey": "NOT_FOUND"})
						return
					}
					readsAfterWrite++
					switch tc.mode {
					case "sap_no_code_404":
						if !slices.ContainsFunc(partStored, e2eAbapHasCode) {
							w.WriteHeader(http.StatusNotFound)
							_ = json.NewEncoder(w).Encode(map[string]any{"status": 404, "title": "Object not found", "detail": "Class part has no executable code", "rfcKey": "NOT_FOUND"})
							return
						}
					case "sap_404_after_write":
						if readsAfterWrite >= 2 {
							w.WriteHeader(http.StatusNotFound)
							_ = json.NewEncoder(w).Encode(map[string]any{"status": 404, "title": "Object not found", "detail": "Part vanished in SAP", "rfcKey": "NOT_FOUND"})
							return
						}
					case "gateway_404_after_write":
						if readsAfterWrite >= 2 {
							w.Header().Set("Content-Type", "text/plain")
							w.WriteHeader(http.StatusNotFound)
							_, _ = w.Write([]byte("404 proxy not found"))
							return
						}
						w.WriteHeader(http.StatusNotFound)
						_ = json.NewEncoder(w).Encode(map[string]any{"status": 404, "title": "Object not found", "detail": "Class part has no executable code", "rfcKey": "NOT_FOUND"})
						return
					}
					_ = json.NewEncoder(w).Encode(map[string]any{"type": "CLASS", "name": "ZCL_274_E2E", "part": "testclasses", "lines": partStored, "etag": e2eQuotedETag(partStored)})
				case r.Method == http.MethodPut && r.URL.Path == "/api/ide/source/CLASS/ZCL_274_E2E/part/testclasses":
					var body struct {
						Lines []string `json:"lines"`
					}
					_ = json.NewDecoder(r.Body).Decode(&body)
					partStored, written = body.Lines, true
					_ = json.NewEncoder(w).Encode(map[string]any{"name": "ZCL_274_E2E", "part": "testclasses", "status": "TEST_CLASSES_WRITTEN", "etag": e2eQuotedETag(partStored)})
				default:
					w.WriteHeader(http.StatusNotFound)
					_ = json.NewEncoder(w).Encode(map[string]any{"status": 404, "title": "Not Found"})
				}
			}))
			t.Cleanup(httpSrv.Close)

			session := startRealSAPSession(t, ctx, httpSrv.URL, user)
			backend := &e2eRealSAPBackend{session: session, transport: taskNum, readbackClassPart: true, resolveBlobs: true}
			mgr, jr, runner := newE2EHarness(t, backend)

			stepRaw, _ := json.Marshal(map[string]any{
				"tool": "sap_write_class_part", "path": "src/zcl_274_e2e.clas.testclasses.abap",
				"args": map[string]any{"name": "ZCL_274_E2E", "part": "testclasses", "expectedEtag": "new"},
			})
			res, err := mgr.Commit(ctx, sappr.CommitRequest{
				WorkspaceID: "ws-274", ProfileID: "dev", BaseEnv: sappr.BaseEnvDEV, Title: tc.name, RequestedTransport: reqNum,
				Files: map[string][]byte{"src/zcl_274_e2e.clas.testclasses.abap": []byte(tc.partBody)},
				Steps: []json.RawMessage{stepRaw},
			})
			if err != nil {
				t.Fatalf("Commit: %v", err)
			}
			_, job, err := runner.StartMerge(ctx, sappr.MergeStartRequest{PrID: res.PR.ID, ApprovedBy: sappr.SapPrActor{Kind: "user", ID: "dev1"}})
			if err != nil {
				t.Fatalf("StartMerge: %v", err)
			}
			_, _ = jr.Wait(ctx, job.ID)
			got, _ := mgr.Get(ctx, res.PR.ID)
			if got.State != tc.wantState || backend.checkpointCalls.Load() != tc.wantCkpt || backend.readbackCalls.Load() == 0 {
				t.Fatalf("%s: got state=%q ckpt=%d rb=%d job=%+v, want state=%q ckpt=%d", tc.name, got.State, backend.checkpointCalls.Load(), backend.readbackCalls.Load(), got.LastMergeJob, tc.wantState, tc.wantCkpt)
			}
		})
	}
}

// #303 E2E: real sap.Server + strictObject two-phase shell merge for mutually referencing CLASS<->CLASS cycle.
func TestE2E_RealSAPServer_CyclicClassTwoPhaseShell(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	const reqNum, taskNum, user = "DEVK900303", "DEVK900304", "DEVUSER"

	factorySrc := strings.Join([]string{
		"CLASS zcl_factory DEFINITION PUBLIC.",
		"  PUBLIC SECTION.",
		"    METHODS create_product RETURNING VALUE(ro_prod) TYPE REF TO zcl_product.",
		"    METHODS get_factory_id_v2 RETURNING VALUE(rv_id) TYPE string.",
		"ENDCLASS.",
		"CLASS zcl_factory IMPLEMENTATION.",
		"  METHOD create_product.",
		"    ro_prod = NEW zcl_product( io_factory = me ).",
		"    ro_prod->register_v2( ).",
		"  ENDMETHOD.",
		"  METHOD get_factory_id_v2.",
		"    rv_id = 'FAC'.",
		"  ENDMETHOD.",
		"ENDCLASS.",
	}, "\n")
	productSrc := strings.Join([]string{
		"CLASS zcl_product DEFINITION PUBLIC.",
		"  PUBLIC SECTION.",
		"    METHODS constructor IMPORTING io_factory TYPE REF TO zcl_factory.",
		"    METHODS register_v2.",
		"  PRIVATE SECTION.",
		"    DATA mo_factory TYPE REF TO zcl_factory.",
		"ENDCLASS.",
		"CLASS zcl_product IMPLEMENTATION.",
		"  METHOD constructor.",
		"    mo_factory = io_factory.",
		"  ENDMETHOD.",
		"  METHOD register_v2.",
		"    DATA(lv_id) = mo_factory->get_factory_id_v2( ).",
		"  ENDMETHOD.",
		"ENDCLASS.",
	}, "\n")

	checkCycleSyntax := func(stored map[string][]string, name, src string) error {
		if name == "ZCL_FACTORY" && strings.Contains(src, "ro_prod->register_v2") && !strings.Contains(strings.Join(stored["CLASS:ZCL_PRODUCT"], "\n"), "METHODS register_v2") {
			return fmt.Errorf("method REGISTER_V2 unknown on ZCL_PRODUCT")
		}
		if name == "ZCL_PRODUCT" && strings.Contains(src, "mo_factory->get_factory_id_v2") && !strings.Contains(strings.Join(stored["CLASS:ZCL_FACTORY"], "\n"), "METHODS get_factory_id_v2") {
			return fmt.Errorf("method GET_FACTORY_ID_V2 unknown on ZCL_FACTORY")
		}
		return nil
	}

	var mu sync.Mutex
	stored := map[string][]string{
		"CLASS:ZCL_FACTORY": {"CLASS zcl_factory DEFINITION PUBLIC.", "ENDCLASS.", "CLASS zcl_factory IMPLEMENTATION.", "ENDCLASS."},
		"CLASS:ZCL_PRODUCT": {"CLASS zcl_product DEFINITION PUBLIC.", "ENDCLASS.", "CLASS zcl_product IMPLEMENTATION.", "ENDCLASS."},
	}
	var putSeq []string

	httpSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if e2eWriteTransportMocks(w, r, reqNum, taskNum, user, nil) {
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/api/ide/source/CLASS/"):
			name := strings.ToUpper(strings.TrimPrefix(r.URL.Path, "/api/ide/source/CLASS/"))
			lines := stored["CLASS:"+name]
			_ = json.NewEncoder(w).Encode(map[string]any{"type": "CLASS", "name": name, "packageName": "ZTEST_PKG", "lines": lines, "etag": e2eQuotedETag(lines)})
		case r.Method == http.MethodPut && strings.HasPrefix(r.URL.Path, "/api/ide/source/CLASS/"):
			name := strings.ToUpper(strings.TrimPrefix(r.URL.Path, "/api/ide/source/CLASS/"))
			var body struct {
				Lines []string `json:"lines"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			if want := e2eQuotedETag(stored["CLASS:"+name]); strings.TrimSpace(r.Header.Get("If-Match")) != "" && strings.TrimSpace(r.Header.Get("If-Match")) != want {
				w.WriteHeader(http.StatusPreconditionFailed)
				_ = json.NewEncoder(w).Encode(map[string]any{"status": 412, "title": "Precondition Failed"})
				return
			}
			if err := checkCycleSyntax(stored, name, strings.Join(body.Lines, "\n")); err != nil {
				w.WriteHeader(http.StatusConflict)
				_ = json.NewEncoder(w).Encode(map[string]any{"status": 409, "title": "Syntax Error", "detail": err.Error()})
				return
			}
			stored["CLASS:"+name] = body.Lines
			putSeq = append(putSeq, name)
			_ = json.NewEncoder(w).Encode(map[string]any{"type": "CLASS", "name": name, "status": "WRITTEN_ACTIVE", "etag": e2eQuotedETag(body.Lines)})
		case r.Method == http.MethodPost && strings.HasPrefix(r.URL.Path, "/api/ide/check/CLASS/"):
			name := strings.ToUpper(strings.TrimPrefix(r.URL.Path, "/api/ide/check/CLASS/"))
			var body struct {
				Lines []string `json:"lines"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			lines, checked := stored["CLASS:"+name], "REPOSITORY"
			if len(body.Lines) > 0 {
				lines, checked = body.Lines, "BUFFER"
			}
			if err := checkCycleSyntax(stored, name, strings.Join(lines, "\n")); err != nil {
				_ = json.NewEncoder(w).Encode(map[string]any{"program": name, "subrc": 4, "status": "SYNTAX_ERROR", "checkedSource": checked, "errors": []any{map[string]any{"line": 1, "message": err.Error()}}, "warnings": []any{}})
				return
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"program": name, "subrc": 0, "status": "OK", "checkedSource": checked, "errors": []any{}, "warnings": []any{}})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(httpSrv.Close)

	session := startRealSAPSession(t, ctx, httpSrv.URL, user)
	backend := &e2eRealSAPBackend{session: session, transport: taskNum, normalizedReadback: true, resolveBlobs: true}
	mgr, jr, runner := newE2EHarness(t, backend)

	facETag0, prodETag0 := e2eQuotedETag(stored["CLASS:ZCL_FACTORY"]), e2eQuotedETag(stored["CLASS:ZCL_PRODUCT"])
	s1, _ := json.Marshal(map[string]any{"tool": "sap_write_source", "path": "src/zcl_factory.clas.abap", "args": map[string]any{"type": "CLASS", "name": "ZCL_FACTORY", "packageName": "ZTEST_PKG", "expectedEtag": facETag0}})
	s2, _ := json.Marshal(map[string]any{"tool": "sap_write_source", "path": "src/zcl_product.clas.abap", "args": map[string]any{"type": "CLASS", "name": "ZCL_PRODUCT", "packageName": "ZTEST_PKG", "expectedEtag": prodETag0}})
	res, err := mgr.Commit(ctx, sappr.CommitRequest{
		WorkspaceID: "ws-303", ProfileID: "dev", BaseEnv: sappr.BaseEnvDEV, Title: "Cyclic CLASS<->CLASS", RequestedTransport: reqNum,
		Files:         map[string][]byte{"src/zcl_factory.clas.abap": []byte(factorySrc), "src/zcl_product.clas.abap": []byte(productSrc)},
		Steps:         []json.RawMessage{s1, s2},
		StepBaseETags: map[string]string{"CLASS:ZCL_FACTORY": facETag0, "CLASS:ZCL_PRODUCT": prodETag0},
	})
	if err != nil {
		t.Fatalf("Commit: %v", err)
	}
	_, job, err := runner.StartMerge(ctx, sappr.MergeStartRequest{PrID: res.PR.ID, ApprovedBy: sappr.SapPrActor{Kind: "user", ID: "dev1"}})
	if err != nil {
		t.Fatalf("StartMerge: %v", err)
	}
	if _, err := jr.Wait(ctx, job.ID); err != nil {
		t.Fatalf("Wait: %v", err)
	}
	got, _ := mgr.Get(ctx, res.PR.ID)
	mu.Lock()
	defer mu.Unlock()
	if got.State != sappr.StateMerged || !slices.Equal(putSeq, []string{"ZCL_FACTORY", "ZCL_PRODUCT", "ZCL_FACTORY", "ZCL_PRODUCT"}) {
		t.Fatalf("state=%q putSeq=%v job=%+v", got.State, putSeq, got.LastMergeJob)
	}
	if strings.Join(stored["CLASS:ZCL_FACTORY"], "\n") != factorySrc || strings.Join(stored["CLASS:ZCL_PRODUCT"], "\n") != productSrc {
		t.Fatalf("stored sources mismatch after two-phase cycle merge")
	}
}

// #302 + #304a E2E: HTTP 409 rollback -> real sap_read_source Auto-Reconcile -> replaceSteps -> merge,
// and parent class_part merge -> child PR inherits post-merge class_part ETag without STALE_SOURCE.
func TestIssue302And304a_RealSAPServerStrictObjectE2E(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	const reqNum, taskNum, user = "DEVK900399", "DEVK900400", "DEVUSER"

	var mu sync.Mutex
	reportLines := []string{"REPORT zrep_302_e2e.", "WRITE 'v0'."}
	reportETag := e2eQuotedETag(reportLines)
	partLines := []string{"* testclasses v0"}
	partETag := e2eQuotedETag(partLines)
	rejectFirstWrite := true

	httpSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		if e2eWriteTransportMocks(w, r, reqNum, taskNum, user, []map[string]any{
			{"TRKORR": taskNum, "PGMID": "R3TR", "OBJECT": "PROG", "OBJ_NAME": "ZREP_302_E2E"},
			{"TRKORR": taskNum, "PGMID": "R3TR", "OBJECT": "CLAS", "OBJ_NAME": "ZCL_304_E2E"},
		}) {
			return
		}
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodPost && strings.HasPrefix(r.URL.Path, "/api/ide/check/"):
			checked := "REPOSITORY"
			if r.ContentLength > 0 {
				checked = "BUFFER"
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"program": "ZREP_302_E2E", "subrc": 0, "status": "OK", "checkedSource": checked, "errors": []any{}, "warnings": []any{}})
		case r.Method == http.MethodGet && r.URL.Path == "/api/ide/source/REPORT/ZREP_302_E2E":
			_ = json.NewEncoder(w).Encode(map[string]any{"type": "REPORT", "name": "ZREP_302_E2E", "etag": reportETag, "lines": reportLines})
		case r.Method == http.MethodPut && r.URL.Path == "/api/ide/source/REPORT/ZREP_302_E2E":
			var body struct {
				Lines        []string `json:"lines"`
				ExpectedEtag string   `json:"expectedEtag"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			if rejectFirstWrite {
				rejectFirstWrite = false
				w.WriteHeader(http.StatusConflict)
				_ = json.NewEncoder(w).Encode(map[string]any{"code": "HTTP_409", "message": "ABAP activation error, rolled back"})
				return
			}
			if body.ExpectedEtag != "" && body.ExpectedEtag != reportETag {
				w.WriteHeader(http.StatusPreconditionFailed)
				_ = json.NewEncoder(w).Encode(map[string]any{"code": "STALE_SOURCE", "message": "etag mismatch"})
				return
			}
			reportLines, reportETag = body.Lines, e2eQuotedETag(body.Lines)
			_ = json.NewEncoder(w).Encode(map[string]any{"name": "ZREP_302_E2E", "status": "WRITTEN_ACTIVE", "etag": reportETag})
		case r.Method == http.MethodGet && r.URL.Path == "/api/ide/source/CLASS/ZCL_304_E2E/part/testclasses":
			_ = json.NewEncoder(w).Encode(map[string]any{"type": "CLASS", "name": "ZCL_304_E2E", "part": "testclasses", "etag": partETag, "lines": partLines})
		case r.Method == http.MethodPut && r.URL.Path == "/api/ide/source/CLASS/ZCL_304_E2E/part/testclasses":
			var body struct {
				Lines []string `json:"lines"`
			}
			_ = json.NewDecoder(r.Body).Decode(&body)
			if ifMatch := strings.TrimSpace(r.Header.Get("If-Match")); ifMatch != "" && ifMatch != partETag {
				w.WriteHeader(http.StatusPreconditionFailed)
				_ = json.NewEncoder(w).Encode(map[string]any{"code": "STALE_SOURCE", "message": "class_part etag mismatch"})
				return
			}
			partLines, partETag = body.Lines, e2eQuotedETag(body.Lines)
			_ = json.NewEncoder(w).Encode(map[string]any{"name": "ZCL_304_E2E", "part": "testclasses", "status": "TEST_CLASSES_WRITTEN", "etag": partETag, "lines": partLines})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	t.Cleanup(httpSrv.Close)

	session := startRealSAPSession(t, ctx, httpSrv.URL, user)
	backend := &e2eRealSAPBackend{session: session, transport: reqNum, normalizedReadback: true, inspectViaReadSrc: true}
	mgr, jr, runner := newE2EHarness(t, backend)
	actor := sappr.SapPrActor{Kind: "user", ID: "dev1", Name: "Dev One"}

	// #302: HTTP 409 rollback -> Auto-Reconcile -> editable -> replaceSteps -> merge.
	stepBad, _ := json.Marshal(map[string]any{"tool": "sap_write_source", "args": map[string]any{"type": "REPORT", "name": "ZREP_302_E2E", "expectedEtag": reportETag, "source": "REPORT zrep_302_e2e.\nBAD.\n"}})
	pr1, err := mgr.Commit(ctx, sappr.CommitRequest{WorkspaceID: "ws-302", ProfileID: "dev", BaseEnv: sappr.BaseEnvDEV, Title: "E2E #302", RequestedTransport: reqNum, Steps: []json.RawMessage{stepBad}})
	if err != nil {
		t.Fatalf("Commit pr1: %v", err)
	}
	_, j1, err := runner.StartMerge(ctx, sappr.MergeStartRequest{PrID: pr1.PR.ID, ApprovedBy: actor})
	if err != nil {
		t.Fatalf("StartMerge pr1 #1: %v", err)
	}
	_, _ = jr.Wait(ctx, j1.ID)
	afterFail, _ := mgr.Get(ctx, pr1.PR.ID)
	if afterFail.State != sappr.StateNeedsAttention || afterFail.RecoveryBlock != nil || sappr.ActiveRecoveryBlock(afterFail) != nil || backend.inspectCalls.Load() != 1 {
		t.Fatalf("expected auto-reconcile reversible needs_attention, got state=%q block=%+v inspect=%d", afterFail.State, afterFail.RecoveryBlock, backend.inspectCalls.Load())
	}
	stepFixed, _ := json.Marshal(map[string]any{"tool": "sap_write_source", "args": map[string]any{"type": "REPORT", "name": "ZREP_302_E2E", "expectedEtag": reportETag, "source": "REPORT zrep_302_e2e.\nWRITE 'v1'.\n"}})
	if _, err := mgr.Commit(ctx, sappr.CommitRequest{WorkspaceID: "ws-302", ProfileID: "dev", BaseEnv: sappr.BaseEnvDEV, PrID: pr1.PR.ID, ReplaceSteps: true, Steps: []json.RawMessage{stepFixed}}); err != nil {
		t.Fatalf("replaceSteps repair: %v", err)
	}
	_, j2, err := runner.StartMerge(ctx, sappr.MergeStartRequest{PrID: pr1.PR.ID, ApprovedBy: actor})
	if err != nil {
		t.Fatalf("StartMerge pr1 #2: %v", err)
	}
	_, _ = jr.Wait(ctx, j2.ID)
	if got, _ := mgr.Get(ctx, pr1.PR.ID); got.State != sappr.StateMerged {
		t.Fatalf("expected pr1 merged, got %q", got.State)
	}

	// #304a: Parent class_part -> child inherits post-merge class_part ETag and merges cleanly.
	pStep1, _ := json.Marshal(map[string]any{"tool": "sap_write_class_part", "args": map[string]any{"name": "ZCL_304_E2E", "part": "testclasses", "expectedEtag": partETag, "lines": []string{"* testclasses v1"}}})
	pStep2, _ := json.Marshal(map[string]any{"tool": "sap_write_class_part", "args": map[string]any{"name": "ZCL_304_E2E", "part": "testclasses", "expectedEtag": partETag, "lines": []string{"* testclasses v2"}}})
	parentCP, _ := mgr.Commit(ctx, sappr.CommitRequest{WorkspaceID: "ws-304", ProfileID: "dev", BaseEnv: sappr.BaseEnvDEV, Title: "Parent CP", RequestedTransport: reqNum, Steps: []json.RawMessage{pStep1}})
	childCP, _ := mgr.Commit(ctx, sappr.CommitRequest{WorkspaceID: "ws-304", ProfileID: "dev", BaseEnv: sappr.BaseEnvDEV, DependsOn: parentCP.PR.ID, Title: "Child CP", RequestedTransport: sappr.InheritParentTransport, Steps: []json.RawMessage{pStep2}})
	_, jp, _ := runner.StartMerge(ctx, sappr.MergeStartRequest{PrID: parentCP.PR.ID, ApprovedBy: actor})
	_, _ = jr.Wait(ctx, jp.ID)
	_, jc, err := runner.StartMerge(ctx, sappr.MergeStartRequest{PrID: childCP.PR.ID, ApprovedBy: actor})
	if err != nil {
		t.Fatalf("StartMerge childCP: %v", err)
	}
	_, _ = jr.Wait(ctx, jc.ID)
	if got, _ := mgr.Get(ctx, childCP.PR.ID); got.State != sappr.StateMerged {
		t.Fatalf("expected childCP merged with propagated class_part ETag, got %q", got.State)
	}
}

// #277 E2E: sticky non-file step removed in commit 2 never hits real sap.Server / fakesaptest.
func TestMergeRunner_StickyNonFileStepRemoved_RealSapServerStrictObject(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	const tr = "DEVK900100"

	fake := fakesaptest.New()
	t.Cleanup(fake.Close)
	fake.SeedPackage("ZPKG_SRC", "", "Z001")
	fake.SeedPackage("ZPKG_DST", "", "Z001")
	fake.SeedSource("REPORT", "ZREP_MOV_A", "ZPKG_SRC", []string{"REPORT zrep_mov_a."}, true)
	fake.SetCTSState(fakesaptest.CTSInProgress, tr, "DEVK900101", fakesaptest.ObjectRef{Type: "PROG", Name: "ZREP_MOV_A"})

	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPut && strings.HasSuffix(r.URL.Path, "/package") {
			if hdrTR := strings.TrimSpace(r.Header.Get("X-SAP-Transport")); hdrTR != "" {
				if raw, err := io.ReadAll(r.Body); err == nil {
					var m map[string]any
					if json.Unmarshal(raw, &m) == nil && m != nil {
						if _, has := m["transport"]; !has {
							m["transport"] = hdrTR
							if patched, err := json.Marshal(m); err == nil {
								raw = patched
							}
						}
					}
					r = r.Clone(r.Context())
					r.Body = io.NopCloser(bytes.NewReader(raw))
					r.ContentLength = int64(len(raw))
				}
			}
		}
		fake.Server().Config.Handler.ServeHTTP(w, r)
	}))
	t.Cleanup(proxy.Close)

	session := startRealSAPSession(t, ctx, proxy.URL, "TESTUSER")
	backend := &e2eRealSAPBackend{session: session, transport: tr, normalizedReadback: true}
	mgr, jr, runner := newE2EHarness(t, backend)

	moveA, _ := json.Marshal(map[string]any{"tool": "sap_move_object_package", "args": map[string]any{"type": "PROG", "name": "ZREP_MOV_A", "packageName": "ZPKG_DST"}})
	moveBad, _ := json.Marshal(map[string]any{"tool": "sap_move_object_package", "args": map[string]any{"type": "FUGR", "name": "Z_EX_BAD", "packageName": "ZPKG_DST"}})

	c1, err := mgr.Commit(ctx, sappr.CommitRequest{
		WorkspaceID: "ws-277", ProfileID: "dev", BaseEnv: sappr.BaseEnvDEV, Title: "Move PR", RequestedTransport: tr,
		Files: map[string][]byte{"src/zrep_mov_a.prog.abap": []byte(`{"name":"ZREP_MOV_A"}`), "src/z_ex_bad.fugr.abap": []byte(`{"name":"Z_EX_BAD"}`)},
		Steps: []json.RawMessage{moveA, moveBad},
	})
	if err != nil {
		t.Fatalf("Commit 1: %v", err)
	}
	c2, err := mgr.Commit(ctx, sappr.CommitRequest{
		WorkspaceID: "ws-277", ProfileID: "dev", PrID: c1.PR.ID, Message: "Remove invalid FUGR move",
		Files: map[string][]byte{"src/zrep_mov_a.prog.abap": []byte(`{"name":"ZREP_MOV_A"}`)},
		Steps: []json.RawMessage{moveA},
	})
	if err != nil {
		t.Fatalf("Commit 2: %v", err)
	}
	_, job, err := runner.StartMerge(ctx, sappr.MergeStartRequest{PrID: c2.PR.ID, ApprovedBy: sappr.SapPrActor{Kind: "user", ID: "dev1"}})
	if err != nil {
		t.Fatalf("StartMerge: %v", err)
	}
	_, _ = jr.Wait(ctx, job.ID)
	got, _ := mgr.Get(ctx, c2.PR.ID)
	backend.mu.Lock()
	execs := append([]string(nil), backend.executed...)
	backend.mu.Unlock()
	if got.State != sappr.StateMerged || len(execs) != 1 || execs[0] != "REPORT:ZREP_MOV_A" {
		t.Fatalf("state=%q executed=%v", got.State, execs)
	}
	for _, req := range fake.RecordedRequests() {
		if strings.Contains(strings.ToUpper(req.Path), "Z_EX_BAD") {
			t.Fatalf("removed step FUGR Z_EX_BAD hit SAP: %s %s", req.Method, req.Path)
		}
	}
}
