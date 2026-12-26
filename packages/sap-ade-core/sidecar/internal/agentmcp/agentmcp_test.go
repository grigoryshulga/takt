package agentmcp

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os/exec"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/protocol"
)

func decodeJSONMap(t *testing.T, raw []byte) map[string]any {
	t.Helper()
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("decodeJSONMap: %v (%s)", err, string(raw))
	}
	return out
}

func runGit(t *testing.T, dir string, args ...string) string {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("git %v failed: %v\n%s", args, err, string(out))
	}
	return string(out)
}

func initGitWorktree(t *testing.T) string {
	t.Helper()
	dir := t.TempDir()
	runGit(t, dir, "init", "-q")
	runGit(t, dir, "config", "user.email", "test@example.com")
	runGit(t, dir, "config", "user.name", "Test User")
	return dir
}

type stubBackend struct {
	mu      sync.Mutex
	calls   []string
	scope   *Scope
	dynamic []protocol.McpToolDescriptor
	onCall  func(ctx context.Context, scope *Scope, tool string, args jObj) (any, error)
}

func (s *stubBackend) OpenScope(_ context.Context, id protocol.McpIdentity) (*Scope, error) {
	if s.scope != nil {
		return s.scope, nil
	}
	return &Scope{WorkspaceID: "ws-1", WorktreeRoot: id.WorktreeRoot, ThreadID: id.ThreadId, Profile: &policy.ProfileInfo{ID: "dev", Env: "DEV"}}, nil
}
func (s *stubBackend) CallTool(ctx context.Context, sc *Scope, tool string, args jObj) (any, error) {
	s.mu.Lock()
	s.calls = append(s.calls, tool)
	s.mu.Unlock()
	if s.onCall != nil {
		return s.onCall(ctx, sc, tool, args)
	}
	return jObj{"ok": true, "tool": tool}, nil
}
func (s *stubBackend) ListDynamicTools(_ context.Context, _ *Scope) []protocol.McpToolDescriptor {
	return s.dynamic
}

func TestCatalogSizeProfilesAndMergedValidation(t *testing.T) {
	t.Parallel()
	contract := BuildMCPToolsContract()
	if len(contract.Tools) != 40 {
		t.Fatalf("expected 40 MCP tools, got %d", len(contract.Tools))
	}
	for _, removed := range []string{"sap_request_approval", "sap_review_status", "sap_request_transport", "sap_transport_status", "sap_operation_propose", "sap_operation_status", "sap_withdraw_proposal", "sap_change_package", "sap_ui_dismiss_publish_batch", "sap_ui_confirm_publish_batch", "sap_ui_dataset_page", "sap_ui_dataset_aggregate", "sap_ui_dataset_export", "sap_ui_benchmark_rerun", "sap_ui_context_read", "sap_operations_catalog", "sap_atc_check", "sap_atc_variants", "sap_dataset_query", "sap_dataset_compose", "sap_list_dumps", "sap_read_dump", "sap_call_abap", "sap_execute_function_module"} {
		if IsKnownTool(removed) {
			t.Fatalf("removed tool %q must not be registered", removed)
		}
	}
	for _, kept := range []string{"sap_atc", "sap_transports", "sap_dataset_transform", "sap_dumps", "sap_enhancements", "sap_roles", "sap_long_texts", "sap_object_history", "sap_interface", "sap_sandbox_call", ToolCodeExecute, ToolUIConfirmCodeExecute, ToolUIDismissCodeExecute} {
		if !IsKnownTool(kept) && !IsCodeExecTool(kept) {
			t.Fatalf("expected tool %q to be registered", kept)
		}
	}
	for _, p := range AllRoleProfiles {
		tools, err := ListTools(p)
		if err != nil || len(tools) == 0 {
			t.Fatalf("ListTools(%q): len=%d err=%v", p, len(tools), err)
		}
	}
	if _, err := NormalizeRoleProfile("invalid"); err == nil {
		t.Fatal("expected error on invalid profile")
	}
	if IsToolAllowedInProfile("sap_pr_commit", ProfileReadOnly) || IsToolAllowedInProfile("sap_sandbox_call", ProfileReadOnly) {
		t.Fatal("read-only profile must exclude mutating and sandbox tools")
	}
	if !IsToolAllowedInProfile("sap_transports", ProfileCTSOps) || !IsToolAllowedInProfile("sap_atc", ProfileCTSOps) {
		t.Fatal("cts-ops profile must include sap_transports and sap_atc")
	}
	// Discriminator validation on merged built-in & passthrough tools
	validCases := []struct {
		tool string
		args jObj
	}{
		{"sap_atc", jObj{"action": "variants"}},
		{"sap_atc", jObj{"action": "check", "objectType": "CLAS", "objectName": "ZCL_DEMO"}},
		{"sap_transports", jObj{"action": "search", "owner": "*"}},
		{"sap_transports", jObj{"action": "inspect", "transport": "DEVK900001"}},
		{"sap_transports", jObj{"action": "import_history", "transportNumber": "DEVK900001"}},
		{ToolDatasetTransform, jObj{"mode": "query", "sql": "SELECT 1", "limit": 50}},
		{ToolDatasetTransform, jObj{"mode": "compose", "sources": []any{jObj{"datasetId": "ds_0123456789abcdef", "alias": "a"}}}},
		{"sap_dumps", jObj{"action": "list"}},
		{"sap_enhancements", jObj{"action": "spot", "spotName": "ZSPOT"}},
		{"sap_roles", jObj{"action": "user_roles", "userName": "DEV"}},
		{"sap_long_texts", jObj{"action": "read", "object": "VBBK"}},
		{"sap_object_history", jObj{"mode": "versions", "objectType": "CLASS", "objectName": "ZCL_A"}},
		{"sap_interface", jObj{"kind": "rfc", "functionName": "BAPI_X"}},
		{"sap_sandbox_call", jObj{"kind": "abap", "className": "ZCL_A", "commit": false}},
	}
	for _, tc := range validCases {
		if err := ValidateToolArgs(tc.tool, tc.args); err != nil {
			t.Errorf("ValidateToolArgs(%s, %+v) unexpected err: %v", tc.tool, tc.args, err)
		}
	}
	invalidCases := []struct {
		tool string
		args jObj
	}{
		{"sap_atc", jObj{"action": "bogus"}},
		{"sap_transports", jObj{"action": "inspect"}},
		{"sap_transports", jObj{"action": "import_history"}},
		{ToolDatasetTransform, jObj{"mode": "query", "sources": []any{}}},
		{ToolDatasetTransform, jObj{"mode": "query", "sql": "SELECT 1", "limit": 999}},
		{ToolDatasetTransform, jObj{"mode": "compose", "sql": "SELECT 1"}},
		{"sap_dumps", jObj{"action": "delete"}},
		{"sap_dumps", jObj{"action": "list", "user": "bad\x00nul"}},
		{"sap_sandbox_call", jObj{"kind": "unknown"}},
	}
	for _, tc := range invalidCases {
		if err := ValidateToolArgs(tc.tool, tc.args); err == nil {
			t.Errorf("ValidateToolArgs(%s, %+v) expected error", tc.tool, tc.args)
		}
	}
}

func TestPassthroughRoutingAndDescriptors(t *testing.T) {
	t.Parallel()
	descs := BuildPassthroughDescriptors([]UpstreamToolDescriptor{
		{Name: "list_dumps", InputSchema: jObj{"properties": jObj{"extraFlag": jObj{"type": "boolean"}}}},
		{Name: "call_abap"},
		{Name: "unlisted_tool"},
	})
	if len(descs) != 2 {
		t.Fatalf("expected 2 merged passthrough descriptors, got %d", len(descs))
	}
	up, op, disc, ok := ResolvePassthroughRoute("sap_dumps", jObj{"action": "read"})
	if !ok || up != "read_dump" || op != "sap_read_dump" || disc != "action" {
		t.Fatalf("unexpected route: up=%q op=%q disc=%q ok=%v", up, op, disc, ok)
	}
	if _, _, _, ok := ResolvePassthroughRoute("sap_dumps", jObj{"action": "nope"}); ok {
		t.Fatal("expected invalid discriminator to fail route resolution")
	}
}

func TestDispatcherSecurityRPCAndStdio(t *testing.T) {
	t.Parallel()
	be := &stubBackend{dynamic: BuildPassthroughDescriptors([]UpstreamToolDescriptor{{Name: "call_abap"}, {Name: "list_dumps"}})}
	d := NewDispatcher(DispatcherConfig{Backend: be, DisableSpill: true})
	defer d.Close()

	// Sandbox commit:true and profileId override on write tools are denied before backend
	if _, err := d.CallAgent(context.Background(), &Scope{WorkspaceID: "ws-1", Profile: &policy.ProfileInfo{ID: "dev", Env: "DEV"}}, "sap_sandbox_call", jObj{"kind": "abap", "commit": true}); err == nil || !strings.Contains(err.Error(), "SANDBOX_COMMIT_UNSUPPORTED") {
		t.Fatalf("expected SANDBOX_COMMIT_UNSUPPORTED, got %v", err)
	}
	if _, err := d.CallAgent(context.Background(), &Scope{WorkspaceID: "ws-1", Profile: &policy.ProfileInfo{ID: "dev", Env: "DEV"}}, "sap_pr_commit", jObj{"profileId": "other"}); err == nil || !strings.Contains(err.Error(), "PROFILE_OVERRIDE_FORBIDDEN") {
		t.Fatalf("expected PROFILE_OVERRIDE_FORBIDDEN, got %v", err)
	}
	if _, err := d.CallAgent(context.Background(), &Scope{WorkspaceID: "ws-1", Profile: &policy.ProfileInfo{ID: "prd", Env: "PRD"}}, "sap_sandbox_call", jObj{"kind": "abap", "commit": false}); err == nil {
		t.Fatal("expected PRD sandbox call to be denied")
	}

	// ApprovalTokenManager issue/consume/revoke lifecycle
	now := time.Unix(1700000000, 0).UTC()
	atm := NewApprovalTokenManager(time.Minute, func() time.Time { return now })
	tok, err := atm.Issue("ws-1", "exec-1", "digest-1")
	if err != nil || len(tok) < 32 {
		t.Fatalf("Issue failed: tok=%q err=%v", tok, err)
	}
	var ate *ApprovalTokenError
	if err := atm.ConsumeConfirm("ws-1", "exec-1", "wrong-digest", tok); !errors.As(err, &ate) {
		t.Fatalf("expected *ApprovalTokenError on digest mismatch, got %v", err)
	}
	if err := atm.ConsumeConfirm("ws-1", "exec-1", "digest-1", tok); err != nil {
		t.Fatalf("ConsumeConfirm failed: %v", err)
	}
	if err := atm.ConsumeConfirm("ws-1", "exec-1", "digest-1", tok); !errors.As(err, &ate) {
		t.Fatalf("expected replay rejection, got %v", err)
	}

	// Stdio initialize -> resources/list (0 HTML ui://) -> tools/list -> tools/call
	var in bytes.Buffer
	for _, msg := range []jObj{
		{"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": jObj{"protocolVersion": DefaultProtocolVersion}},
		{"jsonrpc": "2.0", "id": 2, "method": "resources/list"},
		{"jsonrpc": "2.0", "id": 3, "method": "tools/list"},
		{"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": jObj{"name": "sap_search", "arguments": jObj{"query": "ZCL_*"}}},
	} {
		b, _ := json.Marshal(msg)
		in.Write(append(b, '\n'))
	}
	var out bytes.Buffer
	if err := d.ServeStdio(context.Background(), "/tmp/wt", ProfileFull, &in, &out); err != nil {
		t.Fatalf("ServeStdio: %v", err)
	}
	lines := strings.Split(strings.TrimSpace(out.String()), "\n")
	if len(lines) != 4 {
		t.Fatalf("expected 4 RPC responses, got %d: %s", len(lines), out.String())
	}
	if strings.Contains(out.String(), UIURIScheme+"/") {
		t.Fatalf("resources/list or tools/list unexpectedly exposed HTML ui:// URI: %s", out.String())
	}
	// Output schemas accept truncated & spilled envelopes
	for _, tool := range []string{"sap_atc", "sap_transports", ToolDatasetTransform, "sap_dumps"} {
		if err := ValidateToolOutput(tool, &TruncatedStructuredContent{true, TruncationReasonStructuredContentLimit, tool, 300000, StructuredContentLimitBytes, nil, "prev", "hint"}); err != nil {
			t.Fatalf("ValidateToolOutput(%s, truncated): %v", tool, err)
		}
		if err := ValidateToolOutput(tool, &SpilledResult{true, tool, "id-1", ".sap-ade/context/x.json", "", 100, 200, "json", jObj{}, "prev", "hint"}); err != nil {
			t.Fatalf("ValidateToolOutput(%s, spilled): %v", tool, err)
		}
		if !slices.Contains(AgentToolNames(), tool) && !IsPassthroughTool(tool) {
			t.Fatalf("tool %s missing from catalog", tool)
		}
	}
}
