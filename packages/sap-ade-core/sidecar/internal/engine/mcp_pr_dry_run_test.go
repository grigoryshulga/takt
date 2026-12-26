package engine

import (
	"context"
	"encoding/json"
	"testing"

	"sap-ade-sidecar/internal/agentmcp"
	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/sappr"
	"sap-ade-sidecar/internal/store"
)

func TestSapPrCommitDryRunEndToEnd(t *testing.T) {
	t.Parallel()
	eng, wsID, wsDir, _, _, _ := setupSapPrTestEngine(t)
	ctx := context.Background()
	scope := &agentmcp.Scope{
		WorktreeRoot: wsDir,
		WorkspaceID:  wsID,
		ThreadID:     "thread-pr-e2e",
		Profile:      &policy.ProfileInfo{ID: "dev", System: "DEV", Client: "100", Env: "DEV"},
	}
	backend := &engineMCPBackend{engine: eng}
	audit := store.NewAuditLogger(store.AuditLoggerOptions{Storage: eng.kv})
	disp := agentmcp.NewDispatcher(agentmcp.DispatcherConfig{
		Backend: backend,
		Audit:   audit,
	})
	identity := protocol.McpIdentity{WorktreeRoot: wsDir, ThreadId: scope.ThreadID}

	callTool := func(id int, args map[string]any) agentmcp.ToolCallResult {
		t.Helper()
		reqRaw, err := json.Marshal(map[string]any{
			"jsonrpc": "2.0",
			"id":      id,
			"method":  "tools/call",
			"params": map[string]any{
				"name":      "sap_pr_commit",
				"arguments": args,
			},
		})
		if err != nil {
			t.Fatal(err)
		}
		respRaw, err := disp.HandleRequest(ctx, identity, reqRaw)
		if err != nil {
			t.Fatal(err)
		}
		var env struct {
			Result agentmcp.ToolCallResult `json:"result"`
			Error  *protocol.RPCError      `json:"error"`
		}
		if err := json.Unmarshal(respRaw, &env); err != nil {
			t.Fatalf("unmarshal response: %v (%s)", err, string(respRaw))
		}
		if env.Error != nil {
			t.Fatalf("unexpected RPC error: %+v", env.Error)
		}
		if env.Result.IsError {
			t.Fatalf("unexpected tool error: %+v", env.Result)
		}
		return env.Result
	}

	// 1. Empty dryRun preview must return touchedObjects as JSON array [] (never null),
	// satisfy sap_pr_commit outputSchema, create no PR, and audit kind/outcome as dry_run.
	emptyRes := callTool(1, map[string]any{"dryRun": true})
	if err := agentmcp.ValidateToolOutput("sap_pr_commit", emptyRes.StructuredContent); err != nil {
		t.Fatalf("empty dryRun outputSchema failed: %v", err)
	}
	var emptyDecoded map[string]any
	if err := json.Unmarshal([]byte(emptyRes.Content[0].Text), &emptyDecoded); err != nil {
		t.Fatalf("decode dryRun JSON: %v", err)
	}
	touchedEmpty, ok := emptyDecoded["touchedObjects"].([]any)
	if !ok || len(touchedEmpty) != 0 {
		t.Fatalf("expected touchedObjects to be [], got %#v", emptyDecoded["touchedObjects"])
	}
	if emptyDecoded["dryRun"] != true || emptyDecoded["created"] != false {
		t.Fatalf("unexpected dryRun flags: %+v", emptyDecoded)
	}

	// 2. Preview with steps[] must populate touchedObjects without creating any PR.
	stepsRes := callTool(2, map[string]any{
		"dryRun":  true,
		"prTitle": "Preview only",
		"steps": []any{
			map[string]any{
				"tool": "sap_write_source",
				"args": map[string]any{
					"type":         "REPORT",
					"name":         "ZREP_PREVIEW",
					"expectedEtag": "new",
					"packageName":  "ZPKG_DEMO",
					"source":       "REPORT zrep_preview.\nWRITE 'preview'.\n",
				},
			},
		},
	})
	if err := agentmcp.ValidateToolOutput("sap_pr_commit", stepsRes.StructuredContent); err != nil {
		t.Fatalf("steps dryRun outputSchema failed: %v", err)
	}
	var stepsDecoded map[string]any
	if err := json.Unmarshal([]byte(stepsRes.Content[0].Text), &stepsDecoded); err != nil {
		t.Fatalf("decode steps dryRun JSON: %v", err)
	}
	touchedSteps, ok := stepsDecoded["touchedObjects"].([]any)
	if !ok || len(touchedSteps) != 1 {
		t.Fatalf("expected 1 touchedObject in steps dryRun, got %#v", stepsDecoded["touchedObjects"])
	}

	prsAfterDry, err := eng.prMgr.List(ctx, sappr.ListFilter{WorkspaceID: wsID})
	if err != nil {
		t.Fatalf("prMgr.List: %v", err)
	}
	if len(prsAfterDry) != 0 {
		t.Fatalf("expected zero PRs after dryRun previews, got %d", len(prsAfterDry))
	}

	// 3. Real commit creates 1 PR and validates against the committed oneOf branch.
	commitRes := callTool(3, map[string]any{
		"prTitle":     "Real commit",
		"commitTitle": "Add ZREP_PREVIEW",
		"steps": []any{
			map[string]any{
				"tool": "sap_write_source",
				"args": map[string]any{
					"type":         "REPORT",
					"name":         "ZREP_PREVIEW",
					"expectedEtag": "new",
					"packageName":  "ZPKG_DEMO",
					"source":       "REPORT zrep_preview.\nWRITE 'real'.\n",
				},
			},
		},
	})
	if err := agentmcp.ValidateToolOutput("sap_pr_commit", commitRes.StructuredContent); err != nil {
		t.Fatalf("commit outputSchema failed: %v", err)
	}
	prsAfterCommit, err := eng.prMgr.List(ctx, sappr.ListFilter{WorkspaceID: wsID})
	if err != nil {
		t.Fatalf("prMgr.List after commit: %v", err)
	}
	if len(prsAfterCommit) != 1 {
		t.Fatalf("expected 1 PR after real commit, got %d", len(prsAfterCommit))
	}

	queried, err := audit.Query(ctx, store.AuditQuery{Tool: "sap_pr_commit", Limit: 10})
	if err != nil {
		t.Fatalf("audit.Query: %v", err)
	}
	dryRunEvents := 0
	okEvents := 0
	for _, ev := range queried.Events {
		if ev.DryRun && ev.Kind == "dry_run" && ev.Outcome == "dry_run" && (ev.ProposalID == nil || *ev.ProposalID == "") {
			dryRunEvents++
		} else if !ev.DryRun && ev.Kind != "dry_run" && ev.Outcome == "ok" {
			okEvents++
		}
	}
	if dryRunEvents != 2 || okEvents != 1 {
		t.Fatalf("expected 2 dry_run and 1 ok audit events, got dry_run=%d ok=%d (events=%+v)", dryRunEvents, okEvents, queried.Events)
	}
}
