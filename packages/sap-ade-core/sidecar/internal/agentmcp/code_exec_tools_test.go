package agentmcp

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"sap-ade-sidecar/internal/codeexec"
	"sap-ade-sidecar/internal/domain/diagnostics"
	"sap-ade-sidecar/internal/domain/failure"
	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/protocol"
)

type testCodeExecClock struct {
	mu  sync.Mutex
	now time.Time
}

func newTestCodeExecClock() *testCodeExecClock {
	return &testCodeExecClock{now: time.Date(2026, 12, 25, 14, 0, 0, 0, time.UTC)}
}
func (c *testCodeExecClock) Now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.now }
func (c *testCodeExecClock) Advance(d time.Duration) {
	c.mu.Lock()
	c.now = c.now.Add(d)
	c.mu.Unlock()
}

type testCodeExecExecutor struct {
	mu       sync.Mutex
	requests []codeexec.BridgeCallRequest
	fn       func(ctx context.Context, req codeexec.BridgeCallRequest) (*codeexec.BridgeCallResponse, error)
}

func (e *testCodeExecExecutor) ExecuteCall(ctx context.Context, req codeexec.BridgeCallRequest) (*codeexec.BridgeCallResponse, error) {
	e.mu.Lock()
	e.requests = append(e.requests, req)
	fn := e.fn
	e.mu.Unlock()
	if fn != nil {
		return fn(ctx, req)
	}
	return &codeexec.BridgeCallResponse{
		Subrc: 0, RollbackVerified: req.ForceRollback, DurationMs: 25,
		StdoutLines: []string{"Host sapdev01.internal:3300 IP 10.10.20.30 Bearer super-secret-bearer-token", "Password leak: SecretDevPass!42"},
		Exporting:   map[string]any{"VBELN": "0080009999", "SMTP_ADDR": "alice@example.org", "TEL_NUMBER": "+7 900 111-22-33"},
	}, nil
}

type scopedMockBackend struct {
	scope    *Scope
	callFunc func(ctx context.Context, scope *Scope, tool string, args map[string]any) (any, error)
}

func (b *scopedMockBackend) OpenScope(_ context.Context, _ protocol.McpIdentity) (*Scope, error) {
	return b.scope, nil
}
func (b *scopedMockBackend) CallTool(ctx context.Context, scope *Scope, tool string, args map[string]any) (any, error) {
	if b.callFunc != nil {
		return b.callFunc(ctx, scope, tool, args)
	}
	return map[string]any{"ok": true}, nil
}

type readProfileMockBackend struct {
	scopedMockBackend
	resolved *policy.ProfileInfo
}

func (b *readProfileMockBackend) ResolveReadProfile(_ context.Context, _ *Scope, _, _ string) (*policy.ProfileInfo, diagnostics.Credentials, error) {
	return b.resolved, diagnostics.Credentials{}, nil
}

func boolPtrTest(v bool) *bool { return &v }
func callToolRPC(t *testing.T, disp *Dispatcher, id protocol.McpIdentity, name string, args map[string]any) map[string]any {
	t.Helper()
	rawReq, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": map[string]any{"name": name, "arguments": args}})
	raw, err := disp.HandleRequest(context.Background(), id, rawReq)
	if err != nil {
		t.Fatalf("tools/call %s: %v", name, err)
	}
	return decodeJSONMap(t, raw)["result"].(map[string]any)
}

func TestDispatcher_CodeExecute_HITLTokenAllowanceRedactionAndExpiry(t *testing.T) {
	t.Parallel()
	clk, exec := newTestCodeExecClock(), &testCodeExecExecutor{}
	devScope := &Scope{WorkspaceID: "ws-dev", WorktreeRoot: t.TempDir(), ThreadID: "thread-dev", Profile: &policy.ProfileInfo{ID: "dev-prof", Env: "DEV", System: "D01", Label: "DEV D01"}, Credentials: diagnostics.Credentials{User: "DEVUSER", Password: "SecretDevPass!42"}}
	disp := NewDispatcher(DispatcherConfig{
		Backend: &scopedMockBackend{scope: devScope}, CodeExec: codeexec.NewManager(codeexec.ManagerOptions{Clock: clk, Executor: exec}),
		Now: clk.Now, DisableSpill: true,
		CodeExecPolicyFunc: func(context.Context, *Scope) policy.CodeExecProfilePolicy {
			return policy.CodeExecProfilePolicy{AllowCodeExecution: boolPtrTest(true)}
		},
	})
	defer disp.Close()
	id := protocol.McpIdentity{WorktreeRoot: devScope.WorktreeRoot, ThreadId: devScope.ThreadID}

	if full, err := disp.handleRequestWithProfile(context.Background(), id, json.RawMessage(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`), ProfileFull); err != nil || !strings.Contains(string(full), ToolCodeExecute) {
		t.Fatalf("expected %s in full tools/list: err=%v", ToolCodeExecute, err)
	}
	if ro, err := disp.handleRequestWithProfile(context.Background(), id, json.RawMessage(`{"jsonrpc":"2.0","id":2,"method":"tools/list"}`), ProfileReadOnly); err != nil || strings.Contains(string(ro), ToolCodeExecute) {
		t.Fatalf("%s must not appear in read-only tools/list: err=%v", ToolCodeExecute, err)
	}

	prop := callToolRPC(t, disp, id, ToolCodeExecute, map[string]any{"mode": "call", "purpose": "Verify pricing FM in DEV with rollback", "functionName": "Z_CALC_PRICING", "parameters": map[string]any{"IV_ORDER": "100"}})
	sc := prop["structuredContent"].(map[string]any)
	if prop["isError"] == true || sc["state"] != "pending_approval" || sc["enforceRollback"] != true || sc["commit"] != false {
		t.Fatalf("unexpected propose result: %+v", prop)
	}
	execID, digest := sc["executionId"].(string), sc["effectiveCodeDigest"].(string)
	token := prop["_meta"].(map[string]any)["ui"].(map[string]any)["confirmationToken"].(string)
	if len(token) < 32 || strings.Contains(prop["content"].([]any)[0].(map[string]any)["text"].(string), token) || sc["confirmationToken"] != nil {
		t.Fatalf("invalid or leaked confirmationToken")
	}
	if bad := callToolRPC(t, disp, id, ToolUIConfirmCodeExecute, map[string]any{"executionId": execID, "effectiveCodeDigest": digest, "confirmationToken": "00000000000000000000000000000000"}); bad["isError"] != true {
		t.Fatal("expected invalid token failure")
	}

	conf := callToolRPC(t, disp, id, ToolUIConfirmCodeExecute, map[string]any{"executionId": execID, "effectiveCodeDigest": digest, "confirmationToken": token, "grantObjectAllowance": true})
	confSC := conf["structuredContent"].(map[string]any)
	if conf["isError"] == true || confSC["rollbackVerified"] != true || confSC["allowanceGranted"] != true {
		t.Fatalf("unexpected confirm result: %+v", conf)
	}
	confText := conf["content"].([]any)[0].(map[string]any)["text"].(string)
	for _, secret := range []string{"SecretDevPass!42", "super-secret-bearer-token", "sapdev01.internal", "10.10.20.30", "alice@example.org", "+7 900 111-22-33"} {
		if strings.Contains(confText, secret) {
			t.Fatalf("leaked %q in %s", secret, confText)
		}
	}
	if !strings.Contains(confText, "0080009999") {
		t.Fatalf("missing technical VBELN=0080009999 in %s", confText)
	}
	if replay := callToolRPC(t, disp, id, ToolUIConfirmCodeExecute, map[string]any{"executionId": execID, "effectiveCodeDigest": digest, "confirmationToken": token}); replay["isError"] != true {
		t.Fatal("replayed token must fail")
	}

	clk.Advance(10 * time.Minute)
	fast := callToolRPC(t, disp, id, ToolCodeExecute, map[string]any{"mode": "call", "purpose": "Repeat pricing check within 15m window", "functionName": "Z_CALC_PRICING"})["structuredContent"].(map[string]any)
	if fast["allowanceUsed"] != true || fast["rollbackVerified"] != true {
		t.Fatalf("expected fast-path allowance: %+v", fast)
	}
	clk.Advance(6 * time.Minute)
	after := callToolRPC(t, disp, id, ToolCodeExecute, map[string]any{"mode": "call", "purpose": "Run after 15m allowance expiry", "functionName": "Z_CALC_PRICING"})["structuredContent"].(map[string]any)
	if after["state"] != "pending_approval" {
		t.Fatalf("expected pending_approval after expiry: %+v", after)
	}
}

func TestDispatcher_UnitTestsPolicyGuard_RFCQ4(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name             string
		profile          *policy.ProfileInfo
		allowTestsOnTest bool
		wantAllowed      bool
		wantCode         string
	}{
		{"DEV allowed", &policy.ProfileInfo{ID: "p-dev", Env: "DEV", System: "D01"}, false, true, ""},
		{"TEST denied default", &policy.ProfileInfo{ID: "p-test", Env: "TEST", System: "T01"}, false, false, policy.CodeUnitTestEnvForbidden},
		{"TEST opt-in allowed", &policy.ProfileInfo{ID: "p-test", Env: "TEST", System: "T01"}, true, true, ""},
		{"PRD denied", &policy.ProfileInfo{ID: "p-prd", Env: "PRD", System: "P01"}, true, false, policy.CodeUnitTestEnvForbidden},
		{"DEV_DATA denied", &policy.ProfileInfo{ID: "p-dd", Env: "DEV_DATA", System: "D02"}, true, false, policy.CodeUnitTestEnvForbidden},
		{"UNKNOWN denied", &policy.ProfileInfo{ID: "p-unk", System: "XYZ"}, true, false, policy.CodeLandscapeEnvUnknown},
		{"nil profile denied", nil, true, false, policy.CodeLandscapeEnvUnknown},
	} {
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			called := false
			scope := &Scope{WorkspaceID: "ws-unit", WorktreeRoot: t.TempDir(), Profile: tc.profile}
			disp := NewDispatcher(DispatcherConfig{
				Backend: &scopedMockBackend{scope: scope, callFunc: func(context.Context, *Scope, string, map[string]any) (any, error) {
					called = true
					return map[string]any{"passed": true}, nil
				}},
				DisableSpill: true,
				CodeExecPolicyFunc: func(context.Context, *Scope) policy.CodeExecProfilePolicy {
					return policy.CodeExecProfilePolicy{AllowUnitTestsOnTest: tc.allowTestsOnTest}
				},
			})
			defer disp.Close()
			_, err := disp.CallAgent(context.Background(), scope, "sap_run_unit_tests", map[string]any{"type": "CLASS", "name": "ZCL_UNIT_GUARD"})
			if tc.wantAllowed {
				if err != nil || !called {
					t.Fatalf("expected allowed+called, err=%v called=%v", err, called)
				}
				return
			}
			var f *failure.Failure
			if err == nil || called || !errors.As(err, &f) || f.Code != tc.wantCode {
				t.Fatalf("expected denial %s without backend call, err=%v called=%v", tc.wantCode, err, called)
			}
		})
	}
}

func TestDispatcher_CodeExecute_NonDEVMissingBridgeAndBypassGuards(t *testing.T) {
	t.Parallel()
	for _, env := range []string{"TEST", "PRD", "DEV_DATA", "UNKNOWN"} {
		scope := &Scope{WorkspaceID: "ws-" + env, WorktreeRoot: t.TempDir(), Profile: &policy.ProfileInfo{ID: "p-" + env, Env: env}}
		disp := NewDispatcher(DispatcherConfig{Backend: &scopedMockBackend{scope: scope}, DisableSpill: true})
		_, err := disp.CallAgent(context.Background(), scope, ToolCodeExecute, map[string]any{"mode": "call", "purpose": "Attempt non-DEV execution", "functionName": "Z_DEMO"})
		wantCode := policy.CodeExecEnvForbidden
		if env == "UNKNOWN" {
			wantCode = policy.CodeLandscapeEnvUnknown
		}
		var f *failure.Failure
		if err == nil || !errors.As(err, &f) || f.Code != wantCode {
			t.Fatalf("env=%s: got %v want %s", env, err, wantCode)
		}
		if _, err := disp.CallAgent(context.Background(), scope, ToolCodeExecute, map[string]any{"mode": "call", "purpose": "Attempt targetEnv=DEV elevation", "targetEnv": "DEV", "functionName": "Z_DEMO"}); err == nil {
			t.Fatalf("env=%s: targetEnv=DEV bypassed sap_code_execute", env)
		}
		if _, err := disp.CallAgent(context.Background(), scope, "sap_run_unit_tests", map[string]any{"type": "CLASS", "name": "ZCL_DEMO", "targetEnv": "DEV"}); err == nil {
			t.Fatalf("env=%s: targetEnv=DEV bypassed sap_run_unit_tests", env)
		}
		disp.Close()
	}

	devScope := &Scope{WorkspaceID: "ws-nobridge", WorktreeRoot: t.TempDir(), Profile: &policy.ProfileInfo{ID: "p-dev", Env: "DEV"}}
	disp := NewDispatcher(DispatcherConfig{Backend: &scopedMockBackend{scope: devScope}, DisableSpill: true})
	defer disp.Close()
	id := protocol.McpIdentity{WorktreeRoot: devScope.WorktreeRoot}
	prop := callToolRPC(t, disp, id, ToolCodeExecute, map[string]any{"mode": "call", "purpose": "Verify missing Z-bridge typed error", "functionName": "Z_DEMO"})
	sc := prop["structuredContent"].(map[string]any)
	tok := prop["_meta"].(map[string]any)["ui"].(map[string]any)["confirmationToken"].(string)
	conf := callToolRPC(t, disp, id, ToolUIConfirmCodeExecute, map[string]any{"executionId": sc["executionId"], "effectiveCodeDigest": sc["effectiveCodeDigest"], "confirmationToken": tok})
	if conf["isError"] != true || conf["_meta"].(map[string]any)["failure"].(map[string]any)["code"] != codeexec.CodeBridgeUnavailable {
		t.Fatalf("expected %s, got %+v", codeexec.CodeBridgeUnavailable, conf)
	}

	called := false
	crossScope := &Scope{WorkspaceID: "ws-dev-cross", WorktreeRoot: t.TempDir(), Profile: &policy.ProfileInfo{ID: "p-dev", Env: "DEV", System: "D01"}}
	crossDisp := NewDispatcher(DispatcherConfig{
		Backend: &readProfileMockBackend{
			scopedMockBackend: scopedMockBackend{scope: crossScope, callFunc: func(context.Context, *Scope, string, map[string]any) (any, error) {
				called = true
				return map[string]any{"passed": true}, nil
			}},
			resolved: &policy.ProfileInfo{ID: "p-prd", Env: "PRD", System: "P01"},
		},
		DisableSpill: true,
	})
	defer crossDisp.Close()
	_, err := crossDisp.CallAgent(context.Background(), crossScope, "sap_operation_read", map[string]any{"name": "sap_run_unit_tests", "profileId": "p-prd", "args": map[string]any{"type": "CLASS", "name": "ZCL_PRD_UNIT"}})
	var f *failure.Failure
	if err == nil || called || !errors.As(err, &f) || f.Code != policy.CodeUnitTestEnvForbidden {
		t.Fatalf("expected %s without backend call, err=%v called=%v", policy.CodeUnitTestEnvForbidden, err, called)
	}
}
