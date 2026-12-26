package main

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"testing"

	"sap-ade-sidecar/internal/protocol"
)

func TestRunHostModeEndToEnd(t *testing.T) {
	prevVersion := version
	version = "1.4.9"
	t.Cleanup(func() { version = prevVersion })

	stateDir := filepath.Join(t.TempDir(), "state")

	hostToGoR, hostToGoW := io.Pipe()
	goToHostR, goToHostW := io.Pipe()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	done := make(chan int, 1)
	var stderr bytes.Buffer
	go func() {
		done <- runHostMode(ctx, []string{"--state-dir", stateDir}, hostToGoR, goToHostW, &stderr, nil)
		_ = goToHostW.Close()
	}()

	hostConn := protocol.NewConn(goToHostR, hostToGoW, protocol.WithIDPrefix("h-"))
	defer hostConn.Close()

	hostConn.HandleRequest("host.secrets.protectionStatus", func(_ context.Context, _ string, _ json.RawMessage) (any, error) {
		return protocol.SecretProtectionStatus{Protected: true, Backend: "keychain"}, nil
	})
	hostConn.HandleRequest("host.workspace.listProjects", func(_ context.Context, _ string, _ json.RawMessage) (any, error) {
		return protocol.ListProjectsResult{Projects: []protocol.ProjectRef{}}, nil
	})
	hostConn.HandleRequest("host.workspace.listWorkspaces", func(_ context.Context, _ string, _ json.RawMessage) (any, error) {
		return protocol.ListWorkspacesResult{Workspaces: []protocol.WorkspaceRef{}}, nil
	})

	serveDone := make(chan error, 1)
	go func() { serveDone <- hostConn.Serve(ctx) }()

	var initRes protocol.InitializeResult
	if err := hostConn.Call(ctx, "initialize", protocol.InitializeParams{
		ProtocolVersion: protocol.ProtocolVersion,
		HostName:        "T3Code",
		StateDir:        stateDir,
		Capabilities:    protocol.HostCapabilities{FocusViaCaller: true},
	}, &initRes); err != nil {
		t.Fatalf("initialize failed: %v (stderr=%s)", err, stderr.String())
	}
	if initRes.CoreVersion != "1.4.9" {
		t.Fatalf("expected coreVersion=1.4.9, got %q", initRes.CoreVersion)
	}
	if len(initRes.RpcManifest) != 102 {
		t.Fatalf("expected 102 RPC manifest entries, got %d", len(initRes.RpcManifest))
	}
	if len(initRes.McpTools) != 28 {
		t.Fatalf("expected 28 MCP tools, got %d", len(initRes.McpTools))
	}

	var rpcRes protocol.RpcCallResult
	if err := hostConn.Call(ctx, "rpc.call", protocol.RpcCallParams{
		Method: "sap.bindings.summary",
		Params: json.RawMessage(`{}`),
	}, &rpcRes); err != nil {
		t.Fatalf("rpc.call sap.bindings.summary failed: %v", err)
	}
	if !rpcRes.OK {
		t.Fatalf("expected ok=true, got %+v", rpcRes)
	}

	var shutdownRes protocol.ShutdownResult
	if err := hostConn.Call(ctx, "shutdown", struct{}{}, &shutdownRes); err != nil {
		t.Fatalf("shutdown failed: %v", err)
	}
	if !shutdownRes.OK {
		t.Fatalf("expected shutdown ok=true")
	}
	_ = hostToGoW.Close()
	if code := <-done; code != 0 {
		t.Fatalf("expected exit 0, got %d (stderr=%s)", code, stderr.String())
	}
	<-serveDone
}

func TestRunMCPModeStandalone(t *testing.T) {
	prevVersion := version
	version = "1.4.9"
	t.Cleanup(func() { version = prevVersion })

	worktree := t.TempDir()
	stateDir := filepath.Join(t.TempDir(), "state")

	// Prepare NDJSON MCP initialize + tools/list + resources/list + resources/read requests.
	reqStream := bytes.NewBufferString(
		`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"test","version":"1.0"}}}` + "\n" +
			`{"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}` + "\n" +
			`{"jsonrpc":"2.0","id":3,"method":"resources/list","params":{}}` + "\n" +
			`{"jsonrpc":"2.0","id":4,"method":"resources/read","params":{"uri":"skill://takt/takt-workflow"}}` + "\n",
	)
	var out, errBuf bytes.Buffer
	code := runMCPMode(context.Background(), []string{
		"--worktree", worktree,
		"--state-dir", stateDir,
		"--profile", "read-only",
	}, reqStream, &out, &errBuf, nil)
	if code != 0 {
		t.Fatalf("runMCPMode exit=%d stderr=%s", code, errBuf.String())
	}

	scanner := bufio.NewScanner(&out)
	scanner.Buffer(make([]byte, 0, 64*1024), 1<<20)
	byID := make(map[int]map[string]any)
	for scanner.Scan() {
		var m map[string]any
		if err := json.Unmarshal(scanner.Bytes(), &m); err != nil {
			t.Fatalf("unmarshal response line: %v (%s)", err, scanner.Text())
		}
		if id, ok := m["id"].(float64); ok {
			byID[int(id)] = m
		}
	}
	if len(byID) != 4 {
		t.Fatalf("expected 4 MCP responses, got %d (%s)", len(byID), out.String())
	}
	initResult := byID[1]["result"].(map[string]any)
	if initResult["protocolVersion"] != "2025-11-25" {
		t.Fatalf("expected protocolVersion 2025-11-25, got %v", initResult["protocolVersion"])
	}
	serverInfo, _ := initResult["serverInfo"].(map[string]any)
	if serverInfo["version"] != "1.4.9" {
		t.Fatalf("expected serverInfo.version=1.4.9, got %+v", serverInfo)
	}
	caps := initResult["capabilities"].(map[string]any)
	if _, ok := caps["tasks"].(map[string]any); !ok {
		t.Fatalf("missing capabilities.tasks in standalone mcp initialize: %+v", caps)
	}
	if _, ok := caps["resources"].(map[string]any); !ok {
		t.Fatalf("missing capabilities.resources in standalone mcp initialize: %+v", caps)
	}
	toolsResult, ok := byID[2]["result"].(map[string]any)
	if !ok {
		t.Fatalf("missing tools/list result: %v", byID[2])
	}
	tools, ok := toolsResult["tools"].([]any)
	if !ok || len(tools) == 0 || len(tools) >= 42 {
		t.Fatalf("expected filtered read-only subset of tools, got %d", len(tools))
	}
	resList := byID[3]["result"].(map[string]any)["resources"].([]any)
	if len(resList) != 16 {
		t.Fatalf("expected 16 embedded resources (skills), got %d", len(resList))
	}
	resContents := byID[4]["result"].(map[string]any)["contents"].([]any)
	if len(resContents) != 1 || resContents[0].(map[string]any)["mimeType"] != "text/markdown" {
		t.Fatalf("unexpected resources/read response: %+v", byID[4])
	}
	if _, err := os.Stat(filepath.Join(stateDir, "state.sqlite")); err != nil {
		t.Fatalf("expected standalone SQLite store created: %v", err)
	}
}
