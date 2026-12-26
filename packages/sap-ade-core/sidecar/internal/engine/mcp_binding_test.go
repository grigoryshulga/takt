package engine

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"sap-ade-sidecar/internal/agentmcp"
	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/sappr"
)

func makeTestProfile(id, label, sys, client, url, verification string, envs ...string) ProfileRecord {
	envMap := make(map[string]LandscapeEnvironment, len(envs))
	for _, e := range envs {
		envMap[e] = LandscapeEnvironment{
			Env:           e,
			Enabled:       true,
			System:        sys,
			Client:        client,
			BaseURL:       url,
			CredentialKey: "cred-" + id + "-" + e,
			Verification:  verification,
		}
	}
	defEnv := ""
	if len(envs) > 0 {
		defEnv = envs[0]
	}
	return ProfileRecord{
		ID:            id,
		Label:         label,
		System:        sys,
		Client:        client,
		BaseURL:       url,
		CredentialKey: "cred-" + id,
		Verification:  verification,
		DefaultEnv:    defEnv,
		Environments:  envMap,
	}
}

func TestMCPBinding_TaskContextAndProfileChoiceSanitization(t *testing.T) {
	t.Parallel()
	t.Run("0 profiles -> missing diagnostic, closed ProfileChoice", func(t *testing.T) {
		env := newBindingTestEngine(t, "", "", "T3Code", nil)
		backend := &engineMCPBackend{engine: env.eng}
		scope := &agentmcp.Scope{WorkspaceID: "ws-1", WorktreeRoot: env.wtDir, ThreadID: "th-a"}

		out, err := backend.CallTool(context.Background(), scope, "sap_task_context", map[string]any{})
		if err != nil {
			t.Fatalf("sap_task_context: %v", err)
		}
		if err := agentmcp.ValidateToolOutput("sap_task_context", out); err != nil {
			t.Fatalf("outputSchema: %v", err)
		}
		m := out.(map[string]any)
		if m["bound"] != false {
			t.Fatalf("bound = %v, want false", m["bound"])
		}
		binding := m["binding"].(ThreadBindingView)
		if binding.Mode != bindingModeUnbound || binding.Diagnostic != bindingDiagMissing {
			t.Fatalf("unexpected binding: %+v", binding)
		}
		choices := m["profiles"].([]ProfileChoice)
		if len(choices) != 0 {
			t.Fatalf("expected 0 choices, got %+v", choices)
		}
	})

	t.Run("1 verified among unverified -> auto-select, no defaultEnv/secrets/sapUser", func(t *testing.T) {
		env := newBindingTestEngine(t, "", "", "T3Code", nil)
		seedProfiles(t, env.eng,
			makeTestProfile("p-dev", "Разработка DEV", "DEV", "100", "https://secret-gw.invalid/mcp", "verified", "DEV", "TEST"),
			makeTestProfile("p-unv", "https://internal.invalid/leak?token=secret", "TEST", "200", "https://secret-gw2.invalid/mcp", "unverified", "TEST"),
			makeTestProfile("p-cred-label", "Password=TopSecret123 USER=admin", "TEST", "200", "https://secret-gw4.invalid/mcp", "unverified", "TEST"),
			makeTestProfile("user:pass@bad-id", "Bad ID", "DEV", "100", "https://secret-gw3.invalid/mcp", "unverified", "DEV"),
		)
		backend := &engineMCPBackend{engine: env.eng}
		scope := &agentmcp.Scope{WorkspaceID: "ws-1", WorktreeRoot: env.wtDir, ThreadID: "th-a"}

		out, err := backend.CallTool(context.Background(), scope, "sap_task_context", map[string]any{})
		if err != nil {
			t.Fatalf("sap_task_context: %v", err)
		}
		if err := agentmcp.ValidateToolOutput("sap_task_context", out); err != nil {
			t.Fatalf("outputSchema: %v", err)
		}
		m := out.(map[string]any)
		if m["bound"] != true {
			t.Fatalf("bound = %v, want true", m["bound"])
		}
		if _, leaked := m["sapUser"]; leaked {
			t.Fatalf("sapUser must not be returned in sap_task_context")
		}
		binding := m["binding"].(ThreadBindingView)
		if binding.ProfileID != "p-dev" || binding.Source != bindingSourceAuto || !binding.Mixed || binding.Mode != bindingModeMixed {
			t.Fatalf("unexpected auto binding: %+v", binding)
		}
		choices := m["profiles"].([]ProfileChoice)
		if len(choices) != 3 {
			t.Fatalf("expected 3 safe choices (unsafe id excluded), got %+v", choices)
		}
		rawChoices, _ := json.Marshal(choices)
		s := string(rawChoices)
		for _, forbidden := range []string{"defaultEnv", "baseUrl", "secret-gw", "internal.invalid", "user:pass", "TopSecret123", "USER=admin", "client", "git"} {
			if strings.Contains(s, forbidden) {
				t.Fatalf("ProfileChoice leaked %q: %s", forbidden, s)
			}
		}
		if choices[0].ID != "p-dev" || !choices[0].Verified {
			t.Fatalf("unexpected first choice: %+v", choices[0])
		}
		if choices[1].ID != "p-unv" || choices[1].Verified || choices[1].Label != neutralProfileLabel {
			t.Fatalf("unexpected sanitized unverified choice: %+v", choices[1])
		}
		if choices[2].ID != "p-cred-label" || choices[2].Label != neutralProfileLabel {
			t.Fatalf("expected case-insensitive credential label sanitized to neutral, got %+v", choices[2])
		}
	})

	t.Run("2 verified profiles -> ambiguous unbound", func(t *testing.T) {
		env := newBindingTestEngine(t, "", "", "T3Code", nil)
		seedProfiles(t, env.eng,
			makeTestProfile("p-1", "DEV One", "DEV", "100", "https://gw1.invalid/mcp", "verified", "DEV"),
			makeTestProfile("p-2", "TEST Two", "TEST", "200", "https://gw2.invalid/mcp", "verified", "TEST"),
		)
		backend := &engineMCPBackend{engine: env.eng}
		scope := &agentmcp.Scope{WorkspaceID: "ws-1", WorktreeRoot: env.wtDir, ThreadID: "th-a"}

		out, err := backend.CallTool(context.Background(), scope, "sap_task_context", map[string]any{})
		if err != nil {
			t.Fatalf("sap_task_context: %v", err)
		}
		m := out.(map[string]any)
		if m["bound"] != false {
			t.Fatalf("bound = %v, want false", m["bound"])
		}
		binding := m["binding"].(ThreadBindingView)
		if binding.Mode != bindingModeUnbound || binding.Diagnostic != bindingDiagAmbiguous {
			t.Fatalf("unexpected binding: %+v", binding)
		}
	})
}

func TestMCPBinding_BindSystemValidationIdempotencyAndEvents(t *testing.T) {
	t.Parallel()
	env := newBindingTestEngine(t, "", "", "T3Code", nil)
	seedProfiles(t, env.eng,
		makeTestProfile("p-dev", "DEV", "DEV", "100", "https://gw1.invalid/mcp", "verified", "DEV"),
		makeTestProfile("p-test", "TEST", "TEST", "200", "https://gw2.invalid/mcp", "verified", "TEST"),
		makeTestProfile("p-prd", "PRD", "PRD", "300", "https://gw3.invalid/mcp", "verified", "PRD"),
	)
	backend := &engineMCPBackend{engine: env.eng}
	scope := &agentmcp.Scope{WorkspaceID: "ws-1", WorktreeRoot: env.wtDir, ThreadID: "th-a"}

	// Validation: empty, whitespace, missing, URL, extra fields -> INVALID_BINDING_PARAMS without empty-string hint.
	for _, bad := range []map[string]any{
		{},
		{"profileId": ""},
		{"profileId": "   "},
		{"profileId": "https://gw1.invalid/mcp"},
		{"profileId": "p-dev", "threadId": "th-b"},
		{"profileId": "p-dev", "expectedVersion": 1},
		{"profileId": "p-dev", "confirmed": true},
	} {
		_, err := backend.CallTool(context.Background(), scope, "sap_bind_system", bad)
		if !sappr.IsCode(err, ErrCodeInvalidBindingParams) {
			t.Fatalf("expected INVALID_BINDING_PARAMS for %+v, got %v", bad, err)
		}
		if strings.Contains(err.Error(), "пустую строку") {
			t.Fatalf("MCP INVALID_BINDING_PARAMS must not mention empty string: %v", err)
		}
	}

	// Missing threadId -> THREAD_REQUIRED.
	_, err := backend.CallTool(context.Background(), &agentmcp.Scope{WorkspaceID: "ws-1", WorktreeRoot: env.wtDir}, "sap_bind_system", map[string]any{"profileId": "p-dev"})
	if !sappr.IsCode(err, ErrCodeThreadRequired) {
		t.Fatalf("expected THREAD_REQUIRED, got %v", err)
	}

	env.notifier.Reset()

	// Valid bind p-prd -> succeeds, emits 1 event, no undoUntil.
	res1, err := backend.CallTool(context.Background(), scope, "sap_bind_system", map[string]any{"profileId": "p-prd"})
	if err != nil {
		t.Fatalf("sap_bind_system p-prd: %v", err)
	}
	if err := agentmcp.ValidateToolOutput("sap_bind_system", res1); err != nil {
		t.Fatalf("outputSchema: %v", err)
	}
	raw1, _ := json.Marshal(res1)
	if strings.Contains(string(raw1), "undoUntil") {
		t.Fatalf("sap_bind_system must not expose undoUntil: %s", string(raw1))
	}
	v1 := res1.(ThreadBindingView)
	if v1.ProfileID != "p-prd" || v1.Source != bindingSourceManual {
		t.Fatalf("unexpected v1: %+v", v1)
	}

	// Idempotent repeat -> same version, 0 extra events.
	resRepeat, err := backend.CallTool(context.Background(), scope, "sap_bind_system", map[string]any{"profileId": "p-prd"})
	if err != nil {
		t.Fatalf("idempotent repeat failed: %v", err)
	}
	vRepeat := resRepeat.(ThreadBindingView)
	if vRepeat.Version != v1.Version || vRepeat.ProfileID != "p-prd" {
		t.Fatalf("repeat changed state: v1=%+v repeat=%+v", v1, vRepeat)
	}

	// Switch away from PRD via Dispatcher (verifies workspace policy does not block sap_bind_system).
	disp := agentmcp.NewDispatcher(agentmcp.DispatcherConfig{Backend: backend, DisableSpill: true, RoleProfile: agentmcp.ProfileAbapAuthor})
	defer disp.Close()
	switchRaw, err := disp.HandleRequest(context.Background(), protocol.McpIdentity{WorktreeRoot: env.wtDir, ThreadId: "th-a"}, json.RawMessage(
		`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"sap_bind_system","arguments":{"profileId":"p-test"}}}`,
	))
	if err != nil {
		t.Fatalf("dispatcher switch failed: %v", err)
	}
	if !strings.Contains(string(switchRaw), `"profileId":"p-test"`) {
		t.Fatalf("expected switch to p-test, got %s", string(switchRaw))
	}

	// Role profiles read-only and cts-ops reject sap_bind_system with -32602.
	for _, prof := range []agentmcp.RoleProfile{agentmcp.ProfileReadOnly, agentmcp.ProfileCTSOps} {
		rDisp := agentmcp.NewDispatcher(agentmcp.DispatcherConfig{Backend: backend, DisableSpill: true, RoleProfile: prof})
		raw, _ := rDisp.HandleRequest(context.Background(), protocol.McpIdentity{WorktreeRoot: env.wtDir, ThreadId: "th-a"}, json.RawMessage(
			`{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"sap_bind_system","arguments":{"profileId":"p-dev"}}}`,
		))
		if !strings.Contains(string(raw), `"code":-32602`) {
			t.Fatalf("profile %s must reject sap_bind_system with -32602, got %s", prof, string(raw))
		}
		rDisp.Close()
	}

	evs := env.notifier.EventsOf("sap.binding.changed")
	if len(evs) != 2 {
		t.Fatalf("expected 2 sap.binding.changed events (bind p-prd + switch p-test), got %d: %+v", len(evs), evs)
	}
}

func TestMCPBinding_UIOnlyErrorCodesNeverLeak(t *testing.T) {
	t.Parallel()
	for _, code := range []string{
		ErrCodeBindingUndoExpired,
		ErrCodeBindingWorkNotFound,
		ErrCodeBindingWorkTargetUnk,
		ErrCodeBindingOwnerMismatch,
		ErrCodeBindingOwnerConflict,
	} {
		out := sanitizeMCPError(bindingError(code, "ui-only", nil))
		if sappr.IsCode(out, code) {
			t.Fatalf("UI-only code %s leaked through sanitizeMCPError", code)
		}
	}
}

func TestMCPBinding_SandboxCommitUnsupported(t *testing.T) {
	t.Parallel()
	env := newBindingTestEngine(t, "", "", "T3Code", nil)
	seedProfiles(t, env.eng,
		devProfile("p-dev", "DEV", "100", "https://gw1.invalid/mcp", "verified"),
	)
	if err := env.eng.secrets.Set(context.Background(), "cred-p-dev", `{"user":"TESTUSER","password":"secret"}`); err != nil {
		t.Fatal(err)
	}
	_ = env.eng.CallRPC(context.Background(), "sap.binding.set", json.RawMessage(`{"threadId":"th-a","profileId":"p-dev"}`), &protocol.RpcCaller{WorkspaceId: "ws-1", ThreadId: "th-a"})

	backend := &engineMCPBackend{engine: env.eng}
	scope := &agentmcp.Scope{
		WorkspaceID:  "ws-1",
		WorktreeRoot: env.wtDir,
		ThreadID:     "th-a",
		Profile:      &policy.ProfileInfo{ID: "p-dev", System: "DEV", Client: "100", Env: "DEV"},
	}
	for _, kind := range []string{"abap", "fm"} {
		_, err := backend.CallTool(context.Background(), scope, "sap_sandbox_call", map[string]any{"kind": kind, "commit": true})
		if !sappr.IsCode(err, ErrCodeSandboxCommitUnsupported) {
			t.Fatalf("sap_sandbox_call(%s) with commit=true expected %s, got %v", kind, ErrCodeSandboxCommitUnsupported, err)
		}
	}

	// Verify Dispatcher also returns SANDBOX_COMMIT_UNSUPPORTED even on PRD (before env policy check).
	prdDisp := agentmcp.NewDispatcher(agentmcp.DispatcherConfig{Backend: backend, DisableSpill: true, RoleProfile: agentmcp.ProfileFull})
	defer prdDisp.Close()
	prdScope := &agentmcp.Scope{
		WorkspaceID:  "ws-1",
		WorktreeRoot: env.wtDir,
		ThreadID:     "th-a",
		Profile:      &policy.ProfileInfo{ID: "p-prd", System: "PRD", Client: "300", Env: "PRD"},
	}
	_, prdErr := prdDisp.CallAgent(context.Background(), prdScope, "sap_sandbox_call", map[string]any{"kind": "abap", "commit": true})
	if prdErr == nil || !strings.Contains(prdErr.Error(), ErrCodeSandboxCommitUnsupported) {
		t.Fatalf("PRD sap_sandbox_call with commit=true expected %s, got %v", ErrCodeSandboxCommitUnsupported, prdErr)
	}
}
