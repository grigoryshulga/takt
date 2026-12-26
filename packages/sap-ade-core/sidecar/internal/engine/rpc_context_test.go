package engine

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"sap-ade-sidecar/internal/protocol"
)

type ctxReadWorkspaceStub struct {
	workspaces []protocol.WorkspaceRef
	focused    *protocol.FocusedContext
}

func (s *ctxReadWorkspaceStub) ListProjects(context.Context) (protocol.ListProjectsResult, error) {
	return protocol.ListProjectsResult{}, nil
}

func (s *ctxReadWorkspaceStub) ListWorkspaces(context.Context) (protocol.ListWorkspacesResult, error) {
	return protocol.ListWorkspacesResult{Workspaces: s.workspaces}, nil
}

func (s *ctxReadWorkspaceStub) ReadFocusedContext(context.Context) (*protocol.FocusedContext, error) {
	return s.focused, nil
}

func (s *ctxReadWorkspaceStub) CreateWorktree(context.Context, protocol.CreateWorktreeParams) (protocol.CreateWorktreeResult, error) {
	return protocol.CreateWorktreeResult{}, nil
}

func (s *ctxReadWorkspaceStub) OpenWorkspace(context.Context, string) (bool, error) {
	return true, nil
}

func rpcDataToMap(t *testing.T, data any) map[string]any {
	t.Helper()
	raw, err := json.Marshal(data)
	if err != nil {
		t.Fatalf("marshal rpc data: %v", err)
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("unmarshal rpc data: %v", err)
	}
	return out
}

func TestRPCContextRead_ManifestAndBehavior(t *testing.T) {
	t.Parallel()
	// 1. Registered in DefaultRPCManifest as read-only, non-stateful.
	entry, ok := protocol.LookupRPCManifest("sap.context.read")
	if !ok {
		t.Fatal("sap.context.read must be registered in DefaultRPCManifest")
	}
	if entry.Access != protocol.AccessReadOnly || entry.Stateful {
		t.Fatalf("sap.context.read manifest entry = %+v, want read-only non-stateful", entry)
	}

	// 2. Spin up engine with a worktree containing a spilled artifact.
	wt := t.TempDir()
	ctxDir := filepath.Join(wt, ".sap-ade", "context")
	if err := os.MkdirAll(ctxDir, 0o700); err != nil {
		t.Fatalf("mkdir: %v", err)
	}
	artifactName := "sap_atc_check-1700000000000-cafebabe.json"
	artifactRel := ".sap-ade/context/" + artifactName
	if err := os.WriteFile(
		filepath.Join(ctxDir, artifactName),
		[]byte(`{"variant":"DEFAULT","summary":{"p1":1,"p2":2,"p3":0,"total":3}}`),
		0o600,
	); err != nil {
		t.Fatalf("write artifact: %v", err)
	}

	wsProv := &ctxReadWorkspaceStub{
		workspaces: []protocol.WorkspaceRef{
			{ID: "ws-ctx", Name: "wt", Path: wt, Branch: "main", HostId: "local"},
		},
		focused: &protocol.FocusedContext{WorkspaceId: "ws-ctx", HostId: "local"},
	}
	eng, err := New(Options{
		StateDir:  t.TempDir(),
		Workspace: wsProv,
		KVStore:   openTestMemorySQLite(t),
	})
	if err != nil {
		t.Fatalf("engine.New: %v", err)
	}
	defer func() { _ = eng.Close() }()

	// 3. Read via workspaceId.
	res := callEngineRPC(t, eng, "sap.context.read", map[string]any{
		"workspaceId": "ws-ctx",
		"filePath":    artifactRel,
	})
	if !res.OK {
		t.Fatalf("sap.context.read via workspaceId failed: %s", res.Error)
	}
	payload := rpcDataToMap(t, res.Data)
	if found, _ := payload["found"].(bool); !found {
		t.Fatalf("expected found=true, got %+v", payload)
	}
	dataObj, _ := payload["data"].(map[string]any)
	if dataObj == nil || dataObj["variant"] != "DEFAULT" {
		t.Fatalf("unexpected data payload: %+v", payload)
	}

	// 4. Read via workspaceRoot directly (simulating a closed/archived thread whose worktree
	// is no longer in the live workspace catalog).
	closedWT := t.TempDir()
	closedCtxDir := filepath.Join(closedWT, ".sap-ade", "context")
	if err := os.MkdirAll(closedCtxDir, 0o700); err != nil {
		t.Fatalf("mkdir closed: %v", err)
	}
	if err := os.WriteFile(
		filepath.Join(closedCtxDir, "sap_table_data-1700000000000-01020304.json"),
		[]byte(`{"table":"VBAK","rows":[{"VBELN":"0000000001"}]}`),
		0o600,
	); err != nil {
		t.Fatalf("write closed artifact: %v", err)
	}
	closedRes := callEngineRPC(t, eng, "sap.context.read", map[string]any{
		"workspaceRoot": closedWT,
		"filePath":      ".sap-ade/context/sap_table_data-1700000000000-01020304.json",
	})
	if !closedRes.OK {
		t.Fatalf("sap.context.read via workspaceRoot failed: %s", closedRes.Error)
	}
	closedPayload := rpcDataToMap(t, closedRes.Data)
	if found, _ := closedPayload["found"].(bool); !found {
		t.Fatalf("expected found=true for closed worktree, got %+v", closedPayload)
	}

	// 5. Missing/expired artifact returns ok=true, found=false, expired=true.
	expRes := callEngineRPC(t, eng, "sap.context.read", map[string]any{
		"workspaceId": "ws-ctx",
		"filePath":    ".sap-ade/context/sap_where_used-1700000000000-99999999.json",
	})
	if !expRes.OK {
		t.Fatalf("expected ok=true for expired artifact, got error: %s", expRes.Error)
	}
	expPayload := rpcDataToMap(t, expRes.Data)
	if found, _ := expPayload["found"].(bool); found {
		t.Fatalf("expected found=false for expired artifact, got %+v", expPayload)
	}
	if expired, _ := expPayload["expired"].(bool); !expired {
		t.Fatalf("expected expired=true for expired artifact, got %+v", expPayload)
	}

	// 6. Traversal and absolute paths are rejected.
	for _, bad := range []string{"../secret.json", "/etc/passwd", ".sap-ade/context/../outside.json", ""} {
		badRes := callEngineRPC(t, eng, "sap.context.read", map[string]any{
			"workspaceId": "ws-ctx",
			"filePath":    bad,
		})
		if badRes.OK {
			t.Fatalf("expected sap.context.read(%q) to fail, got ok=true", bad)
		}
	}

	// 7. Symlink escape is rejected.
	outside := filepath.Join(t.TempDir(), "escape.json")
	if err := os.WriteFile(outside, []byte(`{"leak":true}`), 0o600); err != nil {
		t.Fatalf("write outside: %v", err)
	}
	if err := os.Symlink(outside, filepath.Join(ctxDir, "escape_link.json")); err != nil {
		t.Fatalf("symlink: %v", err)
	}
	symRes := callEngineRPC(t, eng, "sap.context.read", map[string]any{
		"workspaceId": "ws-ctx",
		"filePath":    ".sap-ade/context/escape_link.json",
	})
	if symRes.OK {
		t.Fatalf("expected symlink escape to be rejected, got ok=true: %+v", symRes.Data)
	}

	_ = context.Background()
}
