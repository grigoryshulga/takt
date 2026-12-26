package engine

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/sappr"
)

func mustLines(prefix string, count int) []byte {
	var b strings.Builder
	for i := 1; i <= count; i++ {
		fmt.Fprintf(&b, "%s_%04d.\n", prefix, i)
	}
	return []byte(b.String())
}

func extractDiffTotals(t *testing.T, m map[string]any, label string) (additions, deletions, changedFiles int) {
	t.Helper()
	getInt := func(key string) int {
		v, ok := m[key].(float64)
		if !ok {
			t.Fatalf("%s: missing numeric field %q in %+v", label, key, m)
		}
		return int(v)
	}
	return getInt("additions"), getInt("deletions"), getInt("changedFiles")
}

func assertPrTotalsMatchDiff(t *testing.T, ctx context.Context, eng *Engine, caller *protocol.RpcCaller, prID string) (int, int, int) {
	t.Helper()
	params, _ := json.Marshal(map[string]any{"prId": prID})

	diffRes := eng.CallRPC(ctx, "sap.pr.diff", params, caller)
	if !diffRes.OK {
		t.Fatalf("sap.pr.diff failed: %s", diffRes.Error)
	}
	diffAdd, diffDel, diffChanged := extractDiffTotals(t, mustDecodeMap(t, diffRes.Data), "sap.pr.diff")

	getRes := eng.CallRPC(ctx, "sap.pr.get", params, caller)
	if !getRes.OK {
		t.Fatalf("sap.pr.get failed: %s", getRes.Error)
	}
	getPR, ok := mustDecodeMap(t, getRes.Data)["pr"].(map[string]any)
	if !ok {
		t.Fatalf("sap.pr.get missing pr object")
	}
	getAdd, getDel, getChanged := extractDiffTotals(t, getPR, "sap.pr.get")
	if getAdd != diffAdd || getDel != diffDel || getChanged != diffChanged {
		t.Fatalf("sap.pr.get totals (%d files +%d/-%d) != sap.pr.diff (%d files +%d/-%d)",
			getChanged, getAdd, getDel, diffChanged, diffAdd, diffDel)
	}

	listRes := eng.CallRPC(ctx, "sap.pr.list", json.RawMessage(`{}`), caller)
	if !listRes.OK {
		t.Fatalf("sap.pr.list failed: %s", listRes.Error)
	}
	prs, ok := mustDecodeMap(t, listRes.Data)["prs"].([]any)
	if !ok {
		t.Fatalf("sap.pr.list missing prs slice")
	}
	var found map[string]any
	for _, raw := range prs {
		item, _ := raw.(map[string]any)
		if item["id"] == prID {
			found = item
			break
		}
	}
	if found == nil {
		t.Fatalf("sap.pr.list did not contain PR %s", prID)
	}
	listAdd, listDel, listChanged := extractDiffTotals(t, found, "sap.pr.list")
	if listAdd != diffAdd || listDel != diffDel || listChanged != diffChanged {
		t.Fatalf("sap.pr.list totals (%d files +%d/-%d) != sap.pr.diff (%d files +%d/-%d)",
			listChanged, listAdd, listDel, diffChanged, diffAdd, diffDel)
	}
	return diffAdd, diffDel, diffChanged
}

func TestRpcPrDiffTotals_MultiCommitReplaceStepsAndBaselineSync(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	eng, wsID, wsDir, profileID, _, _ := setupSapPrTestEngine(t)
	caller := &protocol.RpcCaller{Surface: "pr-ui"}
	actor := sappr.SapPrActor{Kind: "agent", ID: "agent", Name: "Agent"}

	// Case 1: 1-commit PR (fast-path matches sap.pr.diff).
	c1, err := eng.prMgr.Commit(ctx, sappr.CommitRequest{
		WorkspaceID:  wsID,
		WorktreePath: wsDir,
		Branch:       "feat/pr-diff-totals-single",
		ProfileID:    profileID,
		BaseEnv:      sappr.BaseEnvDEV,
		Title:        "Single commit PR",
		Message:      "add 500 lines to file A",
		Files: map[string][]byte{
			"src/zfile_a.prog.abap": mustLines("LINE_A", 500),
		},
		Author: actor,
	})
	if err != nil {
		t.Fatalf("commit 1 failed: %v", err)
	}
	add, del, changed := assertPrTotalsMatchDiff(t, ctx, eng, caller, c1.PR.ID)
	if changed != 1 || add != 500 || del != 0 {
		t.Fatalf("1-commit PR totals = (%d files +%d/-%d), want (1 files +500/-0)", changed, add, del)
	}

	// Case 2: 2-commit additive PR (commit 1: +500/-0 in A, commit 2: +2/-1 in B -> total 2 files +502/-1).
	baseB := []byte("LINE_B_1.\nLINE_B_2.\nLINE_B_3.\n")
	afterB := []byte("LINE_B_1.\nLINE_B_2_MOD.\nLINE_B_2_EXTRA.\nLINE_B_3.\n")
	c2, err := eng.prMgr.Commit(ctx, sappr.CommitRequest{
		PrID:         c1.PR.ID,
		WorkspaceID:  wsID,
		WorktreePath: wsDir,
		Branch:       "feat/pr-diff-totals-single",
		ProfileID:    profileID,
		BaseEnv:      sappr.BaseEnvDEV,
		Message:      "modify file B (+2/-1)",
		BaseFiles:    map[string][]byte{"src/zfile_b.prog.abap": baseB},
		Files:        map[string][]byte{"src/zfile_b.prog.abap": afterB},
		Author:       actor,
	})
	if err != nil {
		t.Fatalf("commit 2 failed: %v", err)
	}
	if c2.Commit.ChangedFiles != 1 || c2.Commit.Additions != 2 || c2.Commit.Deletions != 1 {
		t.Fatalf("commit 2 delta = (%d files +%d/-%d), want (1 files +2/-1)",
			c2.Commit.ChangedFiles, c2.Commit.Additions, c2.Commit.Deletions)
	}
	add, del, changed = assertPrTotalsMatchDiff(t, ctx, eng, caller, c1.PR.ID)
	if changed != 2 || add != 502 || del != 1 {
		t.Fatalf("2-commit additive PR totals = (%d files +%d/-%d), want (2 files +502/-1)", changed, add, del)
	}

	// Case 3: 2-commit PR with ReplaceSteps=true shrinking 5 files down to 2 files.
	r1, err := eng.prMgr.Commit(ctx, sappr.CommitRequest{
		WorkspaceID:  wsID,
		WorktreePath: wsDir,
		Branch:       "feat/pr-diff-totals-replace",
		ProfileID:    profileID,
		BaseEnv:      sappr.BaseEnvDEV,
		CreateNew:    true,
		Title:        "ReplaceSteps shrink PR",
		Message:      "initial 5 files",
		BaseFiles: map[string][]byte{
			"src/zkeep_1.prog.abap": []byte("KEEP1_OLD.\nKEEP1_STAY.\n"),
			"src/zkeep_2.prog.abap": []byte("KEEP2_OLD.\n"),
		},
		Files: map[string][]byte{
			"src/zkeep_1.prog.abap": []byte("KEEP1_NEW_1.\nKEEP1_NEW_2.\nKEEP1_STAY.\n"),
			"src/zkeep_2.prog.abap": []byte("KEEP2_NEW_1.\nKEEP2_NEW_2.\nKEEP2_NEW_3.\n"),
			"src/zdrop_1.prog.abap": mustLines("DROP1", 100),
			"src/zdrop_2.prog.abap": mustLines("DROP2", 100),
			"src/zdrop_3.prog.abap": mustLines("DROP3", 100),
		},
		Author: actor,
	})
	if err != nil {
		t.Fatalf("replace PR commit 1 failed: %v", err)
	}
	r2, err := eng.prMgr.Commit(ctx, sappr.CommitRequest{
		PrID:         r1.PR.ID,
		WorkspaceID:  wsID,
		WorktreePath: wsDir,
		Branch:       "feat/pr-diff-totals-replace",
		ProfileID:    profileID,
		BaseEnv:      sappr.BaseEnvDEV,
		Message:      "shrink PR to 2 core files",
		ReplaceSteps: true,
		Files: map[string][]byte{
			"src/zkeep_1.prog.abap": []byte("KEEP1_NEW_1.\nKEEP1_NEW_2.\nKEEP1_STAY.\n"),
			"src/zkeep_2.prog.abap": []byte("KEEP2_NEW_1.\nKEEP2_NEW_2.\nKEEP2_NEW_3.\n"),
		},
		Author: actor,
	})
	if err != nil {
		t.Fatalf("replace PR commit 2 failed: %v", err)
	}
	if r2.Commit.ChangedFiles != 3 || r2.Commit.Additions != 0 || r2.Commit.Deletions != 300 {
		t.Fatalf("replace commit 2 delta = (%d files +%d/-%d), want (3 files +0/-300)",
			r2.Commit.ChangedFiles, r2.Commit.Additions, r2.Commit.Deletions)
	}
	add, del, changed = assertPrTotalsMatchDiff(t, ctx, eng, caller, r1.PR.ID)
	if changed != 2 || add != 5 || del != 2 {
		t.Fatalf("ReplaceSteps PR totals = (%d files +%d/-%d), want (2 files +5/-2)", changed, add, del)
	}

	// Case 4: After AutoSyncBaseline updates BaseBaseline, cached totals must update immediately.
	if _, err := eng.prMgr.AutoSyncBaseline(ctx, r1.PR.ID, map[string][]byte{
		"src/zkeep_1.prog.abap": []byte("KEEP1_NEW_1.\nKEEP1_NEW_2.\nKEEP1_STAY.\n"),
	}, nil, nil); err != nil {
		t.Fatalf("AutoSyncBaseline failed: %v", err)
	}
	add, del, changed = assertPrTotalsMatchDiff(t, ctx, eng, caller, r1.PR.ID)
	if changed != 1 || add != 3 || del != 1 {
		t.Fatalf("post-AutoSyncBaseline PR totals = (%d files +%d/-%d), want (1 files +3/-1)", changed, add, del)
	}
}
