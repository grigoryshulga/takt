package engine

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"sap-ade-sidecar/internal/agentmcp"
	"sap-ade-sidecar/internal/protocol"
)

func sendRawMCP(t *testing.T, eng *Engine, worktree, threadID string, payload map[string]any) map[string]any {
	t.Helper()
	raw, err := json.Marshal(payload)
	if err != nil {
		t.Fatalf("marshal MCP request: %v", err)
	}
	respRaw, err := eng.MCPDispatcher().HandleRequest(context.Background(), protocol.McpIdentity{
		WorktreeRoot: worktree,
		ThreadId:     threadID,
	}, raw)
	if err != nil {
		t.Fatalf("HandleRequest: %v", err)
	}
	var out map[string]any
	if err := json.Unmarshal(respRaw, &out); err != nil {
		t.Fatalf("unmarshal MCP response: %v (raw=%s)", err, string(respRaw))
	}
	return out
}

func TestMCPApps_ZeroHTMLResourcesAndCodeExecPreserved(t *testing.T) {
	t.Parallel()
	worktree := initTempGitWorktree(t)
	stateDir := t.TempDir()
	eng, err := New(Options{
		StateDir:  stateDir,
		HostName:  "T3Code",
		Secrets:   newFileSecretStore(stateDir),
		Workspace: newStandaloneWorkspaceProvider(worktree),
		Notifier:  noopNotifier{},
		KVStore:   openTestMemorySQLite(t),
	})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	defer eng.Close()

	resp := sendRawMCP(t, eng, worktree, "th-no-html", map[string]any{"jsonrpc": "2.0", "id": 1, "method": "resources/list"})
	res, _ := resp["result"].(map[string]any)
	for _, raw := range res["resources"].([]any) {
		rm, _ := raw.(map[string]any)
		if uri, _ := rm["uri"].(string); strings.HasPrefix(uri, agentmcp.UIURIScheme) {
			t.Fatalf("expected zero HTML ui:// resources, got %s", uri)
		}
	}
	if len(agentmcp.CodeExecToolDescriptors()) != 3 {
		t.Fatalf("expected 3 preserved #136 codeexec tools, got %d", len(agentmcp.CodeExecToolDescriptors()))
	}
}
