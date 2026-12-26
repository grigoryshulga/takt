package agentmcp

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

func TestContextSpillSapPrMetadataAndFallbacks(t *testing.T) {
	t.Parallel()
	worktree := initGitWorktree(t)
	hugeBody := strings.Repeat("Detailed synthetic PR description paragraph for DEV testing.\n", 400)
	prRecord := map[string]any{
		"id": "pr-synth-0042", "number": 42, "workspaceId": "ws-synth-1", "profileId": "dev-synthetic",
		"baseEnv": "DEV", "title": "Refactor ZCL_DEMO helper method", "body": hugeBody, "state": "open",
		"isDraft": true, "transport": "$NEW_TRANSPORT", "resolvedTransport": "DEVK900123",
		"additions": 18, "deletions": 5, "changedFiles": 2, "createdAt": "2026-12-21T10:00:00Z", "updatedAt": "2026-12-21T10:05:00Z",
		"commits": []any{map[string]any{"oid": "abc123", "body": hugeBody, "steps": []any{map[string]any{"tool": "sap_edit_class"}}}},
	}
	payload := map[string]any{
		"created": true, "prId": "pr-synth-0042", "prNumber": 42, "profileId": "dev-synthetic", "baseEnv": "DEV",
		"sapUri": "sap://pr/dev-synthetic/42", "pr": prRecord, "pullRequest": prRecord, "linkedToThread": true,
		"commit": map[string]any{"oid": "abc123", "body": hugeBody},
	}
	outcome, err := SpillPayload(context.Background(), SpillOptions{WorktreeRoot: worktree, Tool: "sap_pr_commit", Input: map[string]any{"prTitle": "Refactor ZCL_DEMO helper method"}, Value: payload})
	if err != nil || !outcome.Spilled || !IsSpilledResult(outcome.Value) {
		t.Fatalf("expected spilled result, err=%v outcome=%+v", err, outcome)
	}
	sr := outcome.Value.(*SpilledResult)
	if !regexp.MustCompile(`^\.sap-ade/context/sap_pr_commit-\d+-[a-f0-9]{8}\.json$`).MatchString(sr.FilePath) || sr.Format != "json" || sr.SapURI != "sap://pr/dev-synthetic/42" {
		t.Fatalf("unexpected spilled result: %+v", sr)
	}
	if info, err := os.Stat(filepath.Join(worktree, filepath.FromSlash(sr.FilePath))); err != nil || int(info.Size()) != sr.SizeBytes {
		t.Fatalf("spilled file stat mismatch: %v %+v", err, info)
	}
	if compactJSON, err := json.Marshal(sr); err != nil || len(compactJSON) >= 4*1024 {
		t.Fatalf("compactJSON err=%v len=%d", err, len(compactJSON))
	}
	prMeta := sr.Metadata["pr"].(map[string]any)
	for k, want := range map[string]any{
		"prId": "pr-synth-0042", "prNumber": 42, "profileId": "dev-synthetic", "title": "Refactor ZCL_DEMO helper method",
		"state": "open", "baseEnv": "DEV", "sapUri": "sap://pr/dev-synthetic/42", "transport": "DEVK900123",
		"workspaceId": "ws-synth-1", "isDraft": true, "createdAt": "2026-12-21T10:00:00Z", "updatedAt": "2026-12-21T10:05:00Z",
		"additions": 18, "deletions": 5, "changedFiles": 2, "created": true, "linkedToThread": true,
	} {
		if sr.Metadata[k] != want {
			t.Errorf("metadata[%q]=%#v want %#v", k, sr.Metadata[k], want)
		}
		if k != "prId" && k != "prNumber" && k != "created" && k != "linkedToThread" && prMeta[k] != want {
			t.Errorf("metadata[pr][%q]=%#v want %#v", k, prMeta[k], want)
		}
	}
	if prMeta["id"] != "pr-synth-0042" || prMeta["number"] != 42 {
		t.Errorf("prMeta id/number=%+v", prMeta)
	}
	for _, forb := range []string{"body", "prBody", "diff", "commits", "steps", "comments", "reviewThreads"} {
		if _, ok := sr.Metadata[forb]; ok {
			t.Errorf("metadata leaked %q", forb)
		}
		if _, ok := prMeta[forb]; ok {
			t.Errorf("metadata[pr] leaked %q", forb)
		}
	}
	if err := ValidateToolOutput("sap_pr_commit", FormatResultForTool("sap_pr_commit", sr, false).StructuredContent); err != nil {
		t.Fatalf("spilled sap_pr_commit schema: %v", err)
	}
	if status := strings.TrimSpace(runGit(t, worktree, "status", "--porcelain=v1", "--untracked-files=all")); status != "" {
		t.Errorf("dirty git status after spill:\n%s", status)
	}

	// Typed struct + status fallback + title truncation.
	type wirePR struct {
		ID                string `json:"id"`
		Number            int    `json:"number"`
		ProfileID         string `json:"profileId"`
		BaseEnv           string `json:"baseEnv"`
		Title             string `json:"title"`
		Body              string `json:"body"`
		State             string `json:"state"`
		ResolvedTransport string `json:"resolvedTransport,omitempty"`
		Additions         int    `json:"additions"`
		Deletions         int    `json:"deletions"`
		ChangedFiles      int    `json:"changedFiles"`
	}
	statusPayload := map[string]any{"pullRequest": wirePR{"pr-synth-0099", 99, "dev/synth", "DEV", strings.Repeat("T", 600), hugeBody, "needs_attention", "DEVK900999", 10, 2, 1}, "count": 1}
	if got := BuildSpillSapURI("sap_pr_status", nil, statusPayload); got != "sap://pr/dev%2Fsynth/99" {
		t.Fatalf("BuildSpillSapURI=%q", got)
	}
	meta := ExtractSpillMetadata("sap_pr_status", nil, statusPayload, 800)
	if meta["prId"] != "pr-synth-0099" || meta["prNumber"] != 99 || meta["state"] != "needs_attention" || meta["transport"] != "DEVK900999" ||
		meta["sapUri"] != "sap://pr/dev%2Fsynth/99" || len([]rune(meta["title"].(string))) != 512 || meta["body"] != nil {
		t.Fatalf("unexpected status metadata: %+v", meta)
	}

	// Dry-run and list fallbacks.
	dryRun := map[string]any{"dryRun": true, "created": false, "fileCount": 2, "stepCount": 3}
	if BuildSpillSapURI("sap_pr_commit", nil, dryRun) != "" || ExtractSpillMetadata("sap_pr_commit", nil, dryRun, 10)["pr"] != nil {
		t.Fatal("dryRun must fall back to generic metadata")
	}
	listPayload := map[string]any{"pullRequests": []any{map[string]any{"id": "pr-1", "number": 1}, map[string]any{"id": "pr-2", "number": 2}}, "count": 2}
	listMeta := ExtractSpillMetadata("sap_pr_status", nil, listPayload, 20)
	if BuildSpillSapURI("sap_pr_status", nil, listPayload) != "" || listMeta["pr"] != nil || listMeta["arrayCounts"].(map[string]int)["pullRequests"] != 2 {
		t.Fatalf("unexpected list fallback: %+v", listMeta)
	}
}

func TestContextSpillUsesContentSizeBytesAndNeverSpillsZero(t *testing.T) {
	t.Parallel()
	worktree := initGitWorktree(t)
	makeLines := func(n int, line string) []string {
		out := make([]string, n)
		for i := range out {
			out[i] = line
		}
		return out
	}
	for _, tc := range []struct {
		name      string
		tool      string
		val       map[string]any
		threshold any
		wantSpill bool
	}{
		{"empty_source", "sap_read_source", map[string]any{"type": "CLASS", "name": "ZCL_EMPTY", "etag": `"e"`, "lines": []string{}, "totalLines": 0, "locals": map[string]any{"pad": strings.Repeat("x", 10*1024)}}, nil, false},
		{"empty_tiny_threshold", "sap_read_source", map[string]any{"type": "CLASS", "name": "ZCL_EMPTY", "etag": `"e"`, "lines": []string{}, "totalLines": 0, "locals": map[string]any{"pad": strings.Repeat("x", 10*1024)}}, 128, false},
		{"small_source", "sap_read_source", map[string]any{"type": "REPORT", "name": "ZREP_SMALL", "etag": `"e"`, "lines": makeLines(78, "  DATA lv_item TYPE string VALUE '0123456789ABCDEF'."), "totalLines": 78, "locals": map[string]any{"pad": strings.Repeat("y", 6*1024)}}, nil, false},
		{"explicit_zero", "sap_operation_read", map[string]any{"sizeBytes": 0, "wrapper": strings.Repeat("z", 10*1024)}, nil, false},
		{"explicit_small", "sap_operation_read", map[string]any{"sizeBytes": 3900, "wrapper": strings.Repeat("w", 10*1024)}, nil, false},
		{"large_source", "sap_read_source", map[string]any{"type": "REPORT", "name": "ZREP_LARGE", "etag": `"e"`, "lines": makeLines(200, "  DATA lv_long TYPE string VALUE '0123456789ABCDEF0123456789ABCDEF'."), "totalLines": 200}, nil, true},
	} {
		out, err := SpillPayload(context.Background(), SpillOptions{WorktreeRoot: worktree, Tool: tc.tool, Value: tc.val, ThresholdBytes: tc.threshold})
		if err != nil || out.Spilled != tc.wantSpill {
			t.Fatalf("%s: err=%v spilled=%v want=%v", tc.name, err, out.Spilled, tc.wantSpill)
		}
		if tc.wantSpill {
			if sr := out.Value.(*SpilledResult); sr.Format != "abap" || sr.SizeBytes <= DefaultContextSpillThresholdBytes {
				t.Errorf("large spill mismatch: %+v", sr)
			}
		}
	}
}

func TestCompactSapCheckAndPrCommitOutputSchemas(t *testing.T) {
	t.Parallel()
	valid := []struct {
		tool string
		val  any
	}{
		{"sap_check", map[string]any{
			"args":        map[string]any{"type": "CLASS", "name": "ZCL_COMPACT", "transport": "DEVK900001", "expectedEtag": `"etag-1"`},
			"record":      map[string]any{"baselineSha": strings.Repeat("a", 40), "fileDigest": strings.Repeat("b", 64), "sourceHash": strings.Repeat("c", 64)},
			"syntaxError": false, "syntaxCheck": map[string]any{"subrc": 0, "status": "OK", "checkedSource": "BUFFER", "errors": []any{}, "warnings": []any{}},
		}},
		{"sap_pr_commit", map[string]any{
			"created": true, "prId": "pr-178", "prNumber": 7, "profileId": "dev", "baseEnv": "DEV", "sapUri": "sap://pr/dev/7", "linkedToThread": true,
			"state": "open", "title": "Compact PR", "additions": 12, "deletions": 3, "changedFiles": 1, "commitCount": 1, "checkCount": 0, "commentCount": 0, "reviewThreadCount": 0,
			"pullRequest": map[string]any{"id": "pr-178", "number": 7, "state": "open"}, "commit": map[string]any{"oid": "abc123", "title": "Compact"},
		}},
		{"sap_pr_commit", map[string]any{"dryRun": true, "created": false, "fileCount": 0, "stepCount": 0, "touchedObjects": []any{}}},
		{"sap_pr_commit", map[string]any{"dryRun": true, "created": false, "fileCount": 1, "stepCount": 1, "touchedObjects": []any{map[string]any{"objectType": "CLAS", "objectName": "ZCL_DEMO", "paths": []any{"src/zcl_demo.clas.abap"}, "package": "ZPKG"}}}},
		{"sap_pr_commit", &TruncatedStructuredContent{StructuredContentTruncated: true, Reason: TruncationReasonStructuredContentLimit, Tool: "sap_pr_commit", PayloadBytes: StructuredContentLimitBytes + 1, LimitBytes: StructuredContentLimitBytes, Preview: "{}", Hint: "Read content[0].text"}},
	}
	for i, tc := range valid {
		if err := ValidateToolOutput(tc.tool, tc.val); err != nil {
			t.Fatalf("valid[%d] %s failed: %v", i, tc.tool, err)
		}
	}
	for i, bad := range []map[string]any{
		{"dryRun": true, "created": false, "fileCount": 0, "stepCount": 0, "touchedObjects": nil},
		{"dryRun": true, "created": false, "fileCount": 0, "stepCount": 0, "touchedObjects": []any{}, "prId": "pr-178", "prNumber": 7, "pullRequest": map[string]any{"id": "pr-178", "number": 7, "state": "open"}, "commit": map[string]any{"oid": "abc123", "title": "Hybrid"}},
		{"dryRun": true, "created": true, "fileCount": 0, "stepCount": 0, "touchedObjects": []any{}},
	} {
		if err := ValidateToolOutput("sap_pr_commit", bad); err == nil {
			t.Fatalf("expected invalid[%d] sap_pr_commit to fail outputSchema", i)
		}
	}
}
