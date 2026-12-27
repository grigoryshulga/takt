package codeexec

import (
	"context"
	"encoding/base64"
	"errors"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"sap-ade-sidecar/internal/domain/diagnostics"
	"sap-ade-sidecar/internal/domain/failure"
	"sap-ade-sidecar/internal/domain/policy"
)

type fakeClock struct {
	mu  sync.Mutex
	now time.Time
}

func newFakeClock(h int) *fakeClock {
	return &fakeClock{now: time.Date(2026, 12, 25, h, 0, 0, 0, time.UTC)}
}
func (c *fakeClock) Now() time.Time          { c.mu.Lock(); defer c.mu.Unlock(); return c.now }
func (c *fakeClock) Advance(d time.Duration) { c.mu.Lock(); c.now = c.now.Add(d); c.mu.Unlock() }

type fakeExecutor struct {
	mu       sync.Mutex
	requests []BridgeCallRequest
	fn       func(context.Context, BridgeCallRequest) (*BridgeCallResponse, error)
}

func (e *fakeExecutor) ExecuteCall(ctx context.Context, req BridgeCallRequest) (*BridgeCallResponse, error) {
	e.mu.Lock()
	e.requests = append(e.requests, req)
	fn := e.fn
	e.mu.Unlock()
	if fn != nil {
		return fn(ctx, req)
	}
	return &BridgeCallResponse{Subrc: 0, RollbackVerified: req.ForceRollback, DurationMs: 42, Exporting: map[string]any{"EV_OK": "X"}}, nil
}

type fakeETagResolver struct {
	mu    sync.Mutex
	etags map[string]string
}

func (r *fakeETagResolver) ResolveTargetETags(_ context.Context, _ Request) (map[string]string, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make(map[string]string, len(r.etags))
	for k, v := range r.etags {
		out[k] = v
	}
	return out, nil
}

func devReq(fn, purpose string) Request {
	return Request{
		WorkspaceID: "ws-1", ThreadID: "th-1", ProfileID: "prof-dev", Principal: "DEVUSER",
		Env: policy.EnvDEV, Mode: policy.CodeExecModeCall, Purpose: purpose, FunctionName: fn,
	}
}

func wantFailureCode(t *testing.T, err error, code string) {
	t.Helper()
	var f *failure.Failure
	if !errors.As(err, &f) || f.Code != code {
		t.Fatalf("expected failure code %s, got %v", code, err)
	}
}

func TestManager_PolicyRollbackAllowanceAndTTL(t *testing.T) {
	t.Parallel()
	clk, exec, ctx := newFakeClock(10), &fakeExecutor{}, context.Background()
	mgr := NewManager(ManagerOptions{Clock: clk, Executor: exec})

	for _, tc := range []struct {
		env      policy.Environment
		wantCode string
	}{
		{policy.EnvTEST, policy.CodeExecEnvForbidden},
		{policy.EnvPRD, policy.CodeExecEnvForbidden},
		{policy.EnvDevData, policy.CodeExecEnvForbidden},
		{policy.EnvUnknown, policy.CodeLandscapeEnvUnknown},
	} {
		r := devReq("Z_CALC_DISCOUNT", "Verify discount logic")
		r.Env = tc.env
		_, err := mgr.Propose(ctx, r)
		wantFailureCode(t, err, tc.wantCode)
	}
	cr := devReq("Z_CALC_DISCOUNT", "Attempt commit without opt-in")
	cr.Commit = true
	_, err := mgr.Propose(ctx, cr)
	wantFailureCode(t, err, policy.CodeExecCommitForbidden)

	base := devReq("Z_PRICE_CHECK", "Run read-only pricing check")
	base.Parameters = map[string]any{"IV_MATNR": "000000000000100001"}
	prop, err := mgr.Propose(ctx, base)
	if err != nil || prop.State != string(PlanStatePendingApproval) || prop.Plan == nil || !prop.Plan.EnforceRollback || prop.Plan.Commit || !prop.Plan.AllowanceEligible {
		t.Fatalf("Propose DEV: (%+v, %v)", prop, err)
	}
	sandReq := devReq("Z_SAND_CHECK", "Run sandbox check in SAND")
	sandReq.Env = policy.EnvSAND
	sandReq.Profile = &policy.ProfileInfo{ID: "prof-sand", Env: "sandbox", System: "S01"}
	sandProp, err := mgr.Propose(ctx, sandReq)
	if err != nil || sandProp.State != string(PlanStatePendingApproval) || sandProp.Plan == nil || sandProp.Plan.Env != policy.EnvSAND || !sandProp.Plan.EnforceRollback {
		t.Fatalf("Propose SAND: (%+v, %v)", sandProp, err)
	}
	sandRes, err := mgr.Confirm(ctx, ConfirmOptions{ExecutionID: sandProp.Plan.ExecutionID, EffectiveCodeDigest: sandProp.Plan.EffectiveCodeDigest})
	if err != nil || sandRes.Env != string(policy.EnvSAND) || !sandRes.RollbackVerified || sandRes.State != PlanStateSucceeded {
		t.Fatalf("Confirm SAND: (%+v, %v)", sandRes, err)
	}
	exec.requests = nil
	res, err := mgr.Confirm(ctx, ConfirmOptions{ExecutionID: prop.Plan.ExecutionID, EffectiveCodeDigest: prop.Plan.EffectiveCodeDigest, GrantObjectAllowance: true})
	if err != nil || !res.RollbackVerified || res.Commit || res.State != PlanStateSucceeded || !res.AllowanceGranted || res.AllowanceExpiresAt == "" {
		t.Fatalf("Confirm DEV: (%+v, %v)", res, err)
	}
	if len(exec.requests) != 1 || !exec.requests[0].ForceRollback || exec.requests[0].Commit || !strings.Contains(res.UntrustedDataNotice, "UNTRUSTED_SAP_RUNTIME_DATA") {
		t.Fatalf("bridge req/notice mismatch: %+v", exec.requests)
	}

	clk.Advance(14*time.Minute + 59*time.Second)
	if p2, err := mgr.Propose(ctx, base); err != nil || p2.State != "executed" || p2.ExecutedResult == nil || !p2.ExecutedResult.AllowanceUsed || !p2.ExecutedResult.RollbackVerified {
		t.Fatalf("expected allowance fast-path: (%+v, %v)", p2, err)
	}
	other := base
	other.FunctionName = "Z_OTHER_FM"
	if pO, err := mgr.Propose(ctx, other); err != nil || pO.State != string(PlanStatePendingApproval) {
		t.Fatalf("different object must require HITL: (%+v, %v)", pO, err)
	}
	commitReq := base
	commitReq.Commit, commitReq.ProfilePolicy.AllowCodeExecutionCommit = true, true
	if pC, err := mgr.Propose(ctx, commitReq); err != nil || pC.State != string(PlanStatePendingApproval) || !pC.Plan.RequireCommitAck {
		t.Fatalf("commit=true must never reuse ROLLBACK allowance: (%+v, %v)", pC, err)
	}
	clk.Advance(time.Second)
	if mgr.Allowances().Len() != 0 {
		t.Fatalf("expected 0 allowances at 15m, got %d", mgr.Allowances().Len())
	}
	if p3, err := mgr.Propose(ctx, base); err != nil || p3.State != string(PlanStatePendingApproval) {
		t.Fatalf("expected pending_approval after 15m TTL: (%+v, %v)", p3, err)
	}

	// Fail-closed rollback unverified must fail and never grant allowance.
	mgrBad := NewManager(ManagerOptions{Clock: clk, Executor: &fakeExecutor{fn: func(context.Context, BridgeCallRequest) (*BridgeCallResponse, error) {
		return &BridgeCallResponse{Subrc: 0, RollbackVerified: false}, nil
	}}})
	pb, _ := mgrBad.Propose(ctx, devReq("Z_FAIL_ROLLBACK", "Check fail-closed rollback"))
	_, err = mgrBad.Confirm(ctx, ConfirmOptions{ExecutionID: pb.Plan.ExecutionID, EffectiveCodeDigest: pb.Plan.EffectiveCodeDigest, GrantObjectAllowance: true})
	wantFailureCode(t, err, CodeRollbackUnverified)
	if mgrBad.Allowances().Len() != 0 {
		t.Fatalf("allowance must not be granted on rollback failure")
	}
}

func TestManager_ETagDriftExpiryRaceConcurrencyAndMissingBridge(t *testing.T) {
	t.Parallel()
	clk, ctx := newFakeClock(12), context.Background()
	etags := &fakeETagResolver{etags: map[string]string{"CLAS:ZCL_PRICING": `"etag-v1"`}}
	mgr := NewManager(ManagerOptions{Clock: clk, Executor: &fakeExecutor{}, ETagResolver: etags})
	req := Request{
		WorkspaceID: "ws-1", ThreadID: "th-1", ProfileID: "prof-dev", Principal: "DEVUSER",
		Env: policy.EnvDEV, Mode: policy.CodeExecModeCall, Purpose: "Check class method execution",
		Steps: []CallStep{{Kind: "method", TargetType: "CLAS", TargetName: "ZCL_PRICING", MethodName: "CALCULATE"}},
	}

	// ETag drift -> EXEC_DIGEST_DRIFT
	p1, err := mgr.Propose(ctx, req)
	if err != nil {
		t.Fatalf("Propose 1: %v", err)
	}
	etags.mu.Lock()
	etags.etags["CLAS:ZCL_PRICING"] = `"etag-v2-modified"`
	etags.mu.Unlock()
	_, err = mgr.Confirm(ctx, ConfirmOptions{ExecutionID: p1.Plan.ExecutionID, EffectiveCodeDigest: p1.Plan.EffectiveCodeDigest})
	wantFailureCode(t, err, CodeDigestDrift)

	// 15m TTL expiry -> CODE_EXEC_PLAN_EXPIRED
	p2, _ := mgr.Propose(ctx, req)
	clk.Advance(15 * time.Minute)
	_, err = mgr.Confirm(ctx, ConfirmOptions{ExecutionID: p2.Plan.ExecutionID, EffectiveCodeDigest: p2.Plan.EffectiveCodeDigest})
	wantFailureCode(t, err, CodePlanExpired)

	// 4x concurrent Confirm race -> 1 ok, 3 EXEC_ALREADY_CONSUMED
	p3, _ := mgr.Propose(ctx, req)
	gate := make(chan struct{})
	var okCnt, consumedCnt atomic.Int32
	var wg sync.WaitGroup
	for range 4 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-gate
			if _, cErr := mgr.Confirm(ctx, ConfirmOptions{ExecutionID: p3.Plan.ExecutionID, EffectiveCodeDigest: p3.Plan.EffectiveCodeDigest}); cErr == nil {
				okCnt.Add(1)
			} else if f := (*failure.Failure)(nil); errors.As(cErr, &f) && f.Code == CodeAlreadyConsumed {
				consumedCnt.Add(1)
			}
		}()
	}
	close(gate)
	wg.Wait()
	if okCnt.Load() != 1 || consumedCnt.Load() != 3 {
		t.Fatalf("want 1 ok & 3 consumed, got ok=%d consumed=%d", okCnt.Load(), consumedCnt.Load())
	}

	// Missing bridge -> CODE_EXEC_BRIDGE_UNAVAILABLE
	mgrNB := NewManager(ManagerOptions{Clock: clk})
	pNB, _ := mgrNB.Propose(ctx, devReq("Z_DEMO_FM", "Verify missing bridge"))
	_, err = mgrNB.Confirm(ctx, ConfirmOptions{ExecutionID: pNB.Plan.ExecutionID, EffectiveCodeDigest: pNB.Plan.EffectiveCodeDigest})
	wantFailureCode(t, err, CodeBridgeUnavailable)

	// Concurrency cap: max 1 per (workspace, principal)
	inFlight, release := make(chan struct{}), make(chan struct{})
	mgrCap := NewManager(ManagerOptions{Clock: clk, Executor: &fakeExecutor{fn: func(context.Context, BridgeCallRequest) (*BridgeCallResponse, error) {
		close(inFlight)
		<-release
		return &BridgeCallResponse{Subrc: 0, RollbackVerified: true}, nil
	}}})
	capReq := devReq("Z_SLOW_FM", "Verify concurrency cap")
	capReq.WorkspaceID = "ws-cap"
	c1, _ := mgrCap.Propose(ctx, capReq)
	c2, _ := mgrCap.Propose(ctx, capReq)
	done1 := make(chan error, 1)
	go func() {
		_, cErr := mgrCap.Confirm(ctx, ConfirmOptions{ExecutionID: c1.Plan.ExecutionID})
		done1 <- cErr
	}()
	<-inFlight
	_, err = mgrCap.Confirm(ctx, ConfirmOptions{ExecutionID: c2.Plan.ExecutionID})
	wantFailureCode(t, err, CodeConcurrencyLimit)
	close(release)
	if err := <-done1; err != nil {
		t.Fatalf("first run failed: %v", err)
	}
}

func TestSanitizeOutput_DeniedTargetsAndBridgeContract(t *testing.T) {
	t.Parallel()
	creds := diagnostics.Credentials{User: "DEVUSER", Password: "SuperSecretPassword!99"}
	basic := "Basic " + base64.StdEncoding.EncodeToString([]byte(creds.User+":"+creds.Password))
	jwt := "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"
	raw := map[string]any{
		"stdoutLines": []string{
			"Auth=" + basic + " Bearer my-secret-bearer-token-12345",
			"JWT=" + jwt + " MYSAPSSO2=AjExMDAgAA1wb3J0YWw6ZGV2dXNlcg==",
			"Password leak: SuperSecretPassword!99 and EXTRA_API_SECRET_XYZ",
			"SAP host app01.sap.internal:3300 IP 10.24.8.15 router /H/192.168.10.5/S/3299",
			"Contact user.name@example.com card 4111-1111-1111-1111",
			"Injected\u202E\u200B\U000E0041text",
		},
		"exporting": map[string]any{
			"VBELN": "0080001234", "MATNR": "000000000000555666",
			"SMTP_ADDR": "ivan.petrov@sample.org", "TEL_NUMBER": "+7 999 123-45-67",
			"NAME_FIRST": "Ivan", "API_TOKEN": "tok-should-never-leak", "ASHOST": "sapdev01.example.local",
		},
	}
	outAny, stats := SanitizeOutput(raw, SanitizeOptions{Credentials: creds, ExtraSecrets: []string{"EXTRA_API_SECRET_XYZ"}})
	out := outAny.(map[string]any)
	joined := strings.Join(out["stdoutLines"].([]string), "\n")
	for _, leak := range []string{"SuperSecretPassword!99", "EXTRA_API_SECRET_XYZ", "my-secret-bearer-token-12345", jwt, "AjExMDAgAA1wb3J0YWw6ZGV2dXNlcg==", "app01.sap.internal", "10.24.8.15", "192.168.10.5", "user.name@example.com", "4111-1111-1111-1111", "\u202E", "\u200B", "\U000E0041"} {
		if strings.Contains(joined, leak) {
			t.Fatalf("leaked %q in %s", leak, joined)
		}
	}
	if !strings.Contains(joined, "Injectedtext") {
		t.Fatalf("invisible rune strip failed: %s", joined)
	}
	exp := out["exporting"].(map[string]any)
	if exp["VBELN"] != "0080001234" || exp["MATNR"] != "000000000000555666" || exp["API_TOKEN"] != redactedSecret || exp["ASHOST"] != redactedHost ||
		exp["SMTP_ADDR"] != redactedPII || exp["TEL_NUMBER"] != redactedPII || exp["NAME_FIRST"] != redactedPII ||
		stats.SecretsRedacted == 0 || stats.HostsRedacted == 0 || stats.PIIRedacted == 0 || stats.ControlCharsStripped < 3 {
		t.Fatalf("unexpected exporting/stats: %+v %+v", exp, stats)
	}

	text, cyrStats := SanitizeText("", "телефон: +7 999 000-11-22; фио=Иванов Иван; паспорт: 4501 123456", SanitizeOptions{})
	for _, leak := range []string{"+7 999 000-11-22", "Иванов Иван", "4501 123456"} {
		if strings.Contains(text, leak) {
			t.Fatalf("Cyrillic PII leaked %q in %q", leak, text)
		}
	}
	if cyrStats.PIIRedacted < 3 {
		t.Fatalf("expected >=3 Cyrillic PII redactions, got %+v", cyrStats)
	}

	var deep any = "LEAKED_DEEP_SECRET_VALUE"
	for range maxSanitizeDepth + 3 {
		deep = map[string]any{"nested": deep}
	}
	cur, deepStats := SanitizeOutput(deep, SanitizeOptions{})
	for range maxSanitizeDepth + 1 {
		m, ok := cur.(map[string]any)
		if !ok {
			break
		}
		cur = m["nested"]
	}
	if deepStats.SecretsRedacted == 0 || cur != redactedSecret {
		t.Fatalf("expected fail-closed depth redaction, got %#v (%+v)", cur, deepStats)
	}

	for _, bad := range []string{"RFC_ABAP_INSTALL_AND_RUN", "SXPG_COMMAND_EXECUTE", "TR_OBJECTS_CHECK", "BAPI_TRANSACTION_COMMIT", "Z_MCP_EXEC_CALL", "Z_MCP_EXEC_SNIPPET", "Z_MCP_CALL"} {
		wantFailureCode(t, ValidateCallRequest(Request{Mode: policy.CodeExecModeCall, Purpose: "Should reject denied target", FunctionName: bad}), CodeDeniedTarget)
	}
	if denied, _ := IsDeniedTarget("BAPI_TRANSACTION_COMMIT", false); !denied {
		t.Fatal("BAPI_TRANSACTION_COMMIT must be denied when commit=false")
	}
	c := Phase1ABridgeContract()
	if c.FunctionName != "Z_MCP_EXEC_CALL" || c.PackageName != "$TMP" || c.Transportable ||
		!strings.Contains(BridgeABAPTemplate, "ROLLBACK WORK.") || !strings.Contains(BridgeABAPTemplate, "t000") || strings.Contains(BridgeABAPTemplate, "DATA(") {
		t.Fatalf("invalid bridge contract/template: %+v", c)
	}
	for _, line := range strings.Split(BridgeABAPTemplate, "\n") {
		if len(line) > 72 {
			t.Fatalf("BridgeABAPTemplate line exceeds 72 chars (%d): %q", len(line), line)
		}
	}
}
