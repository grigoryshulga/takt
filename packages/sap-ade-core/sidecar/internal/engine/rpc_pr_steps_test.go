package engine

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/sappr"
)

func TestRpcPrGet_IncludeStepsAndPlanStepCount_AndListUnchanged(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	eng, wsID, wsDir, profileID, _, _ := setupSapPrTestEngine(t)

	step1, err := json.Marshal(map[string]any{
		"tool": "sap_write_source",
		"path": "src/zrep_step_wire.prog.abap",
		"args": map[string]any{
			"type":         "REPORT",
			"name":         "ZREP_STEP_WIRE",
			"expectedEtag": "new",
			"source":       "REPORT zrep_step_wire.\nWRITE 'SECRET_WIRE_BODY'.\n",
		},
	})
	if err != nil {
		t.Fatalf("marshal step1: %v", err)
	}
	step2, err := json.Marshal(map[string]any{
		"tool": "sap_activate",
		"args": map[string]any{
			"type": "REPORT",
			"name": "ZREP_STEP_WIRE",
		},
	})
	if err != nil {
		t.Fatalf("marshal step2: %v", err)
	}

	created, err := eng.prMgr.Commit(ctx, sappr.CommitRequest{
		WorkspaceID:  wsID,
		WorktreePath: wsDir,
		Branch:       "feat/pr-steps-wire",
		ProfileID:    profileID,
		BaseEnv:      sappr.BaseEnvDEV,
		Title:        "PR steps wire test",
		Message:      "add report and activate",
		Files:        map[string][]byte{"src/zrep_step_wire.prog.abap": []byte("REPORT zrep_step_wire.\nWRITE 'SECRET_WIRE_BODY'.\n")},
		Steps:        []json.RawMessage{step1, step2},
		Author:       sappr.SapPrActor{Kind: "agent", ID: "agent", Name: "Agent"},
	})
	if err != nil {
		t.Fatalf("Commit: %v", err)
	}

	caller := &protocol.RpcCaller{Surface: "pr-ui"}

	// 1. sap.pr.get WITHOUT includeSteps -> no "steps", has planStepCount == 2.
	defaultParams, _ := json.Marshal(map[string]any{"prId": created.PR.ID})
	defaultRes := eng.CallRPC(ctx, "sap.pr.get", defaultParams, caller)
	if !defaultRes.OK {
		t.Fatalf("sap.pr.get (default) failed: %s", defaultRes.Error)
	}
	defaultMap := mustDecodeMap(t, defaultRes.Data)
	if _, hasSteps := defaultMap["steps"]; hasSteps {
		t.Fatalf("sap.pr.get without includeSteps must omit steps, got %+v", defaultMap["steps"])
	}
	if cnt, ok := defaultMap["planStepCount"].(float64); !ok || int(cnt) != 2 {
		t.Fatalf("sap.pr.get top-level planStepCount = %#v, want 2", defaultMap["planStepCount"])
	}
	prObj, ok := defaultMap["pr"].(map[string]any)
	if !ok {
		t.Fatalf("sap.pr.get missing pr object: %+v", defaultMap)
	}
	if cnt, ok := prObj["planStepCount"].(float64); !ok || int(cnt) != 2 {
		t.Fatalf("sap.pr.get pr.planStepCount = %#v, want 2", prObj["planStepCount"])
	}

	// 2. sap.pr.get WITH includeSteps: true -> returns sanitized steps + planStepCount == 2.
	withStepsParams, _ := json.Marshal(map[string]any{"prId": created.PR.ID, "includeSteps": true})
	withStepsRes := eng.CallRPC(ctx, "sap.pr.get", withStepsParams, caller)
	if !withStepsRes.OK {
		t.Fatalf("sap.pr.get (includeSteps=true) failed: %s", withStepsRes.Error)
	}
	withStepsRaw, err := json.Marshal(withStepsRes.Data)
	if err != nil {
		t.Fatalf("marshal withStepsRes.Data: %v", err)
	}
	for _, forbidden := range []string{"SECRET_WIRE_BODY", `"expectedEtag"`, `"args"`, `"arguments"`} {
		if strings.Contains(string(withStepsRaw), forbidden) {
			t.Fatalf("sap.pr.get(includeSteps=true) leaked %q in payload: %s", forbidden, withStepsRaw)
		}
	}

	var parsed struct {
		PR            map[string]any        `json:"pr"`
		PlanStepCount int                   `json:"planStepCount"`
		Steps         *sappr.SapPrStepsView `json:"steps"`
	}
	if err := json.Unmarshal(withStepsRaw, &parsed); err != nil {
		t.Fatalf("unmarshal sap.pr.get response: %v", err)
	}
	if parsed.PlanStepCount != 2 {
		t.Fatalf("planStepCount = %d, want 2", parsed.PlanStepCount)
	}
	if parsed.Steps == nil {
		t.Fatal("expected steps in sap.pr.get(includeSteps=true)")
	}
	if parsed.Steps.Completeness != sappr.StepsCompletenessComplete {
		t.Fatalf("steps.completeness = %q, want complete", parsed.Steps.Completeness)
	}
	if len(parsed.Steps.Plan) != 2 {
		t.Fatalf("steps.plan len = %d, want 2", len(parsed.Steps.Plan))
	}
	if parsed.Steps.Plan[0].Operation != "sap_write_source" || parsed.Steps.Plan[0].Action != sappr.StepActionCreate {
		t.Fatalf("unexpected plan[0]: %+v", parsed.Steps.Plan[0])
	}
	if parsed.Steps.Plan[1].Operation != "sap_activate" || parsed.Steps.Plan[1].Action != sappr.StepActionActivate {
		t.Fatalf("unexpected plan[1]: %+v", parsed.Steps.Plan[1])
	}
	if len(parsed.Steps.History) != 1 || len(parsed.Steps.History[0].Steps) != 2 {
		t.Fatalf("unexpected history: %+v", parsed.Steps.History)
	}

	// 3. sap.pr.list MUST NOT contain steps or planStepCount.
	listRes := eng.CallRPC(ctx, "sap.pr.list", json.RawMessage(`{}`), caller)
	if !listRes.OK {
		t.Fatalf("sap.pr.list failed: %s", listRes.Error)
	}
	listMap := mustDecodeMap(t, listRes.Data)
	if _, hasSteps := listMap["steps"]; hasSteps {
		t.Fatalf("sap.pr.list must not contain steps")
	}
	prs, ok := listMap["prs"].([]any)
	if !ok || len(prs) != 1 {
		t.Fatalf("sap.pr.list prs len = %d, want 1", len(prs))
	}
	item, ok := prs[0].(map[string]any)
	if !ok {
		t.Fatalf("unexpected prs[0] type: %T", prs[0])
	}
	if _, hasSteps := item["steps"]; hasSteps {
		t.Fatalf("sap.pr.list item must not contain steps")
	}
	if _, hasCount := item["planStepCount"]; hasCount {
		t.Fatalf("sap.pr.list item must not contain planStepCount")
	}
}
