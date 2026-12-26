package sappr

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"sync"
	"testing"

	"sap-ade-sidecar/internal/domain/failure"
	"sap-ade-sidecar/internal/jobs"
	"sap-ade-sidecar/internal/sappr/plan"
)

func TestCyclicTwoPhaseShell_ClassClassInterfaceAndDelete(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	factorySrc := "CLASS zcl_fac DEFINITION PUBLIC.\n  PUBLIC SECTION.\n    METHODS make RETURNING VALUE(r) TYPE REF TO zcl_prd.\n    METHODS id_v2 RETURNING VALUE(v) TYPE string.\nENDCLASS.\nCLASS zcl_fac IMPLEMENTATION.\n  METHOD make.\n    r = NEW zcl_prd( ).\n    r->reg_v2( ).\n  ENDMETHOD.\n  METHOD id_v2.\n    v = 'F'.\n  ENDMETHOD.\nENDCLASS."
	productSrc := "CLASS zcl_prd DEFINITION PUBLIC.\n  PUBLIC SECTION.\n    METHODS reg_v2.\n  PRIVATE SECTION.\n    DATA mf TYPE REF TO zcl_fac.\nENDCLASS.\nCLASS zcl_prd IMPLEMENTATION.\n  METHOD reg_v2.\n    DATA(x) = mf->id_v2( ).\n  ENDMETHOD.\nENDCLASS."

	// 1. Existing CLASS<->CLASS cycle: shell phase writes both definitions with empty bodies, then full implementations.
	t.Run("class_class_two_phase_shell", func(t *testing.T) {
		t.Parallel()
		var mu sync.Mutex
		stored := map[string]string{
			"CLASS:ZCL_FAC": "CLASS zcl_fac DEFINITION PUBLIC.\nENDCLASS.\nCLASS zcl_fac IMPLEMENTATION.\nENDCLASS.",
			"CLASS:ZCL_PRD": "CLASS zcl_prd DEFINITION PUBLIC.\nENDCLASS.\nCLASS zcl_prd IMPLEMENTATION.\nENDCLASS.",
		}
		var writes []string
		b := &fakeMergeBackend{
			executeStepFn: func(_ context.Context, _ *jobs.JobContext, pr *SapPullRequest, step MergeStep, tr, _ string, _ bool) (*StepWriteResult, error) {
				mu.Lock()
				defer mu.Unlock()
				var env struct {
					Args map[string]any `json:"args"`
				}
				_ = json.Unmarshal(step.Raw, &env)
				src, _ := env.Args["source"].(string)
				if src == "" && step.Path != "" {
					if sha := pr.HeadCommit().AfterFiles[step.Path]; sha != "" {
						// fallback handled by shell inline args in Phase B1 or full source in B2
						if step.ObjectName == "ZCL_FAC" {
							src = factorySrc
						} else {
							src = productSrc
						}
					}
				}
				// Enforce cross-reference syntax: full impl fails if peer definition doesn't yet declare method.
				if step.ObjectName == "ZCL_FAC" && strings.Contains(src, "r->reg_v2") && !strings.Contains(stored["CLASS:ZCL_PRD"], "METHODS reg_v2") {
					return nil, &fakeCodedError{code: "SYNTAX_ERROR", msg: "reg_v2 missing on ZCL_PRD"}
				}
				if step.ObjectName == "ZCL_PRD" && strings.Contains(src, "mf->id_v2") && !strings.Contains(stored["CLASS:ZCL_FAC"], "METHODS id_v2") {
					return nil, &fakeCodedError{code: "SYNTAX_ERROR", msg: "id_v2 missing on ZCL_FAC"}
				}
				stored[step.ObjectKey] = src
				writes = append(writes, step.ObjectName)
				return &StepWriteResult{
					StepIndex: step.Index, ObjectKey: step.ObjectKey, Path: step.Path,
					ActualETag: fmt.Sprintf("etag-%d", len(writes)),
					CTS:        &CTSEvidence{Outcome: CTSConfirmed, Transport: tr}, NormalizedReadback: true,
				}, nil
			},
		}
		mgr, jr, runner := newTestMergeHarness(t, b, nil)
		s1 := makeStepJSON("CLASS", "ZCL_FAC", "src/zcl_fac.clas.abap", "e-fac-0")
		s2 := makeStepJSON("CLASS", "ZCL_PRD", "src/zcl_prd.clas.abap", "e-prd-0")
		res, err := mgr.Commit(ctx, CommitRequest{
			WorkspaceID: "ws-cyc", ProfileID: "dev", BaseEnv: BaseEnvDEV, Title: "Cyclic PR", RequestedTransport: "DEVK900303",
			Files: map[string][]byte{"src/zcl_fac.clas.abap": []byte(factorySrc), "src/zcl_prd.clas.abap": []byte(productSrc)},
			Steps: []json.RawMessage{s1, s2},
		})
		if err != nil {
			t.Fatalf("Commit: %v", err)
		}
		_, job, err := runner.StartMerge(ctx, MergeStartRequest{PrID: res.PR.ID, ApprovedBy: testActor})
		if err != nil {
			t.Fatalf("StartMerge: %v", err)
		}
		_, _ = jr.Wait(ctx, job.ID)
		got, _ := mgr.Get(ctx, res.PR.ID)
		if got.State != StateMerged || len(writes) != 4 {
			t.Fatalf("expected StateMerged with 4 writes (2 shells + 2 full), got state=%q writes=%v", got.State, writes)
		}
	})

	// 2. Malformed class in cycle fails closed on shell extraction: zero shell writes emitted (only 2 direct step calls, never 4).
	t.Run("malformed_class_in_cycle_skips_shell", func(t *testing.T) {
		t.Parallel()
		b := defaultConfirmedMergeBackend()
		mgr, jr, runner := newTestMergeHarness(t, b, nil)
		badFac := "CLASS zcl_fac DEFINITION PUBLIC.\n  METHODS m TYPE REF TO zcl_prd.\n* missing ENDCLASS"
		s1 := makeStepJSON("CLASS", "ZCL_FAC", "src/zcl_fac.clas.abap", "e0")
		s2 := makeStepJSON("CLASS", "ZCL_PRD", "src/zcl_prd.clas.abap", "e0")
		res, _ := mgr.Commit(ctx, CommitRequest{
			WorkspaceID: "ws-cyc-bad", ProfileID: "dev", BaseEnv: BaseEnvDEV, Title: "Malformed cycle", RequestedTransport: "DEVK900304",
			Files: map[string][]byte{"src/zcl_fac.clas.abap": []byte(badFac), "src/zcl_prd.clas.abap": []byte(productSrc)},
			Steps: []json.RawMessage{s1, s2},
		})
		_, job, _ := runner.StartMerge(ctx, MergeStartRequest{PrID: res.PR.ID, ApprovedBy: testActor})
		_, _ = jr.Wait(ctx, job.ID)
		if b.executeCalls.Load() != 2 {
			t.Fatalf("malformed cycle class must skip shell phase (want 2 direct writes, got %d)", b.executeCalls.Load())
		}
	})
}

func TestTier9DeleteOrderingAndStepTierRank(t *testing.T) {
	t.Parallel()
	// Verify Tier-9 deletes always sort after create/write steps and reverse-topologically (dependent deleted before provider).
	delDep := MergeStep{Index: 0, ObjectType: "CLASS", ObjectName: "ZCL_CONSUMER", ObjectKey: "CLASS:ZCL_CONSUMER", Raw: makeToolStepJSON("sap_delete_object", map[string]any{"type": "CLASS", "name": "ZCL_CONSUMER"})}
	delProv := MergeStep{Index: 1, ObjectType: "INTF", ObjectName: "ZIF_PROVIDER", ObjectKey: "INTF:ZIF_PROVIDER", Raw: makeToolStepJSON("sap_delete_object", map[string]any{"type": "INTF", "name": "ZIF_PROVIDER"})}
	wrTabl := MergeStep{Index: 2, ObjectType: "TABL", ObjectName: "ZTAB_NEW", ObjectKey: "TABL:ZTAB_NEW", Raw: makeToolStepJSON("sap_write_ddic", map[string]any{"type": "TABL", "name": "ZTAB_NEW"})}
	wrClass := MergeStep{Index: 3, ObjectType: "CLASS", ObjectName: "ZCL_NEW", ObjectKey: "CLASS:ZCL_NEW", Raw: makeStepJSON("CLASS", "ZCL_NEW", "src/zcl_new.clas.abap", "new")}

	delTier, _ := plan.StepTierRank("sap_delete_object", "CLASS")
	clsTier, _ := plan.StepTierRank("sap_write_source", "CLASS")
	tabTier, _ := plan.StepTierRank("sap_write_ddic", "TABL")
	if delTier <= clsTier || tabTier >= clsTier {
		t.Fatalf("unexpected tier ranks: tabl=%d class=%d del=%d", tabTier, clsTier, delTier)
	}

	blobs := map[string][]byte{
		"sha-new": []byte("CLASS zcl_new DEFINITION. DATA x TYPE ztab_new. ENDCLASS."),
	}
	head := &SapPrCommit{OID: "c1", AfterFiles: map[string]string{"src/zcl_new.clas.abap": "sha-new"}}
	sorted, _ := sortMergeStepsTopologicallyWithBlobs([]MergeStep{delProv, delDep, wrClass, wrTabl}, head, func(sha string) ([]byte, error) { return blobs[sha], nil })
	if len(sorted) != 4 {
		t.Fatalf("expected 4 sorted steps, got %d", len(sorted))
	}
	if sorted[0].ObjectKey != "TABL:ZTAB_NEW" || sorted[1].ObjectKey != "CLASS:ZCL_NEW" {
		t.Fatalf("writes must run before deletes in dep order, got %v, %v", sorted[0].ObjectKey, sorted[1].ObjectKey)
	}
	if sorted[2].ObjectKey != "CLASS:ZCL_CONSUMER" || sorted[3].ObjectKey != "INTF:ZIF_PROVIDER" {
		t.Fatalf("deletes must run at Tier 9 with CLASS before INTF, got %v, %v", sorted[2].ObjectKey, sorted[3].ObjectKey)
	}
}

func TestMergePlan_MultiCommitNonFileStickyRemovalMSAGAndCompleteness(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	mgr, jr, runner := newTestMergeHarness(t, defaultConfirmedMergeBackend(), nil)

	// 1. #277: Non-file steps (sap_move_object_package) do NOT stick when removed in a later commit.
	moveA := makeToolStepJSON("sap_move_object_package", map[string]any{"type": "PROG", "name": "Z_MOV_A", "packageName": "ZPKG_DST"})
	moveBad := makeToolStepJSON("sap_move_object_package", map[string]any{"type": "FUGR", "name": "Z_BAD", "packageName": "ZPKG_DST"})
	c1, err := mgr.Commit(ctx, CommitRequest{
		WorkspaceID: "ws-nf", ProfileID: "dev", BaseEnv: BaseEnvDEV, Title: "Non-file steps", RequestedTransport: "DEVK900277",
		Files: map[string][]byte{"src/z_mov_a.prog.abap": []byte("{}"), "src/z_bad.fugr.abap": []byte("{}")},
		Steps: []json.RawMessage{moveA, moveBad},
	})
	if err != nil {
		t.Fatalf("Commit 1: %v", err)
	}
	c2, err := mgr.Commit(ctx, CommitRequest{
		WorkspaceID: "ws-nf", ProfileID: "dev", PrID: c1.PR.ID, Message: "Drop Z_BAD",
		Files: map[string][]byte{"src/z_mov_a.prog.abap": []byte("{}")},
		Steps: []json.RawMessage{moveA},
	})
	if err != nil {
		t.Fatalf("Commit 2: %v", err)
	}
	steps := ExtractMergeSteps(c2.PR)
	if len(steps) != 1 || steps[0].ObjectName != "Z_MOV_A" {
		t.Fatalf("expected only Z_MOV_A after removing Z_BAD, got %+v", steps)
	}

	// 2. MSAG path inference.
	msagStep := makeToolStepJSON("sap_write_ddic", map[string]any{"type": "MSAG", "name": "ZMSG_DEMO"})
	cMsg, err := mgr.Commit(ctx, CommitRequest{
		WorkspaceID: "ws-msag", ProfileID: "dev", BaseEnv: BaseEnvDEV, Title: "MSAG", RequestedTransport: "DEVK900278",
		Files: map[string][]byte{"src/zmsg_demo.msag.json": []byte(`{"name":"ZMSG_DEMO"}`)},
		Steps: []json.RawMessage{msagStep},
	})
	if err != nil {
		t.Fatalf("Commit MSAG: %v", err)
	}
	if mSteps := ExtractMergeSteps(cMsg.PR); len(mSteps) != 1 || mSteps[0].ObjectKey != "MSAG:ZMSG_DEMO" || mSteps[0].Path != "src/zmsg_demo.msag.json" {
		t.Fatalf("unexpected MSAG step extraction: %+v", mSteps)
	}

	// 3. Completeness check rejects missing plan object in commit files (fail-closed).
	cInc, err := mgr.Commit(ctx, CommitRequest{
		WorkspaceID: "ws-inc", ProfileID: "dev", BaseEnv: BaseEnvDEV, Title: "Incomplete", RequestedTransport: "DEVK900279",
		Files: map[string][]byte{"src/z_one.prog.abap": []byte("REPORT z_one."), "src/z_two.prog.abap": []byte("REPORT z_two.")},
		Steps: []json.RawMessage{makeStepJSON("PROG", "Z_ONE", "src/z_one.prog.abap", "e0")},
	})
	if err != nil {
		t.Fatalf("Commit incomplete: %v", err)
	}
	_, jInc, err := runner.StartMerge(ctx, MergeStartRequest{PrID: cInc.PR.ID, ApprovedBy: testActor})
	if err == nil {
		_, _ = jr.Wait(ctx, jInc.ID)
		if got, _ := mgr.Get(ctx, cInc.PR.ID); got.State == StateMerged {
			t.Fatalf("incomplete plan (missing Z_TWO step) must not merge")
		}
	}
}

func TestTakt174_ClassPartETagPropagationAndLockConflictSummary(t *testing.T) {
	t.Parallel()
	// 1. applyStepBaseETags maps class_part keys cleanly without overwriting main CLASS ETag.
	mainRaw := plan.RawStep{Index: 0, ObjectType: "CLASS", ObjectName: "ZCL_174", ObjectKey: "CLASS:ZCL_174", Path: "src/zcl_174.clas.abap", Raw: makeStepJSON("CLASS", "ZCL_174", "src/zcl_174.clas.abap", "")}
	partRaw := plan.RawStep{Index: 1, ObjectType: "CLASS", ObjectName: "ZCL_174", ObjectKey: "CLASS:ZCL_174", Path: "src/zcl_174.clas.testclasses.abap", Raw: makeToolStepJSON("sap_write_class_part", map[string]any{"name": "ZCL_174", "part": "testclasses"})}
	baseETags := map[string]string{
		"CLASS:ZCL_174":                  "main-etag",
		"CLASS:ZCL_174:part:testclasses": "part-etag",
	}
	applyStepBaseETags(&mainRaw, baseETags, nil)
	applyStepBaseETags(&partRaw, baseETags, nil)
	if mainRaw.ExpectedETag != "main-etag" || partRaw.ExpectedETag != "part-etag" {
		t.Fatalf("unexpected applyStepBaseETags result: main=%q part=%q", mainRaw.ExpectedETag, partRaw.ExpectedETag)
	}

	// 2. formatLockConflictsSummary formats lock conflicts deterministically.
	summary := formatLockConflictsSummary([]map[string]any{
		{"objectKey": "CLASS:ZCL_A", "owner": "DEV1", "transport": "DEVK900100"},
		{"objectKey": "PROG:Z_B", "owner": "DEV2"},
	})
	if !strings.Contains(summary, "CLASS:ZCL_A") || !strings.Contains(summary, "DEV1") || !strings.Contains(summary, "PROG:Z_B") {
		t.Fatalf("unexpected lock conflict summary: %q", summary)
	}
}

func TestIssue274_EmptyClassPartReadback404MatrixAndCommitDependsOn(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	// 1. Empty / comment-only class_part 404 readback succeeds; non-empty 404 / non-404 / non-class_part fails closed.
	absent404 := failure.New("HTTP_404", "readback", failure.EffectNone, failure.RetryNone, "not found", map[string]any{"sapObjectAbsent": true, "status": 404})
	cases := []struct {
		name      string
		tool      string
		path      string
		content   string
		rbErr     error
		wantMerge bool
	}{
		{"empty_class_part_404_ok", "sap_write_class_part", "src/zcl_e.clas.testclasses.abap", "", absent404, true},
		{"comment_only_class_part_404_ok", "sap_write_class_part", "src/zcl_c.clas.testclasses.abap", "* only comment\n\" another\n", absent404, true},
		{"non_empty_class_part_404_fail", "sap_write_class_part", "src/zcl_n.clas.testclasses.abap", "CLASS ltc DEFINITION.\nENDCLASS.", absent404, false},
		{"empty_class_part_500_fail", "sap_write_class_part", "src/zcl_5.clas.testclasses.abap", "", failure.New("HTTP_500", "readback", failure.EffectNone, failure.RetryNone, "server err"), false},
		{"empty_main_source_404_fail", "sap_write_source", "src/z_m.prog.abap", "", absent404, false},
	}
	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			b := &fakeMergeBackend{
				executeStepFn: func(_ context.Context, _ *jobs.JobContext, _ *SapPullRequest, step MergeStep, tr, _ string, _ bool) (*StepWriteResult, error) {
					return &StepWriteResult{
						StepIndex: step.Index, ObjectKey: step.ObjectKey, Path: step.Path,
						IsClassPart: tc.tool == "sap_write_class_part", ActualETag: "etag-written",
						CTS: &CTSEvidence{Outcome: CTSConfirmed, Transport: tr}, NormalizedReadback: false, HTTPCalls: 1,
					}, nil
				},
				readbackStepFn: func(_ context.Context, _ *jobs.JobContext, _ *SapPullRequest, _ MergeStep) (*StepReadbackResult, error) {
					return nil, tc.rbErr
				},
			}
			mgr, jr, runner := newTestMergeHarness(t, b, nil)
			var step json.RawMessage
			if tc.tool == "sap_write_class_part" {
				step, _ = json.Marshal(map[string]any{"tool": tc.tool, "path": tc.path, "args": map[string]any{"name": "ZCL_274", "part": "testclasses", "expectedEtag": "e0"}})
			} else {
				step = makeStepJSON("PROG", "Z_M", tc.path, "e0")
			}
			res, err := mgr.Commit(ctx, CommitRequest{
				WorkspaceID: "ws-274-" + tc.name, ProfileID: "dev", BaseEnv: BaseEnvDEV, Title: tc.name, RequestedTransport: "DEVK900274",
				Files: map[string][]byte{tc.path: []byte(tc.content)}, Steps: []json.RawMessage{step},
			})
			if err != nil {
				t.Fatalf("Commit: %v", err)
			}
			_, job, err := runner.StartMerge(ctx, MergeStartRequest{PrID: res.PR.ID, ApprovedBy: testActor})
			if err != nil {
				t.Fatalf("StartMerge: %v", err)
			}
			_, _ = jr.Wait(ctx, job.ID)
			got, _ := mgr.Get(ctx, res.PR.ID)
			if (got.State == StateMerged) != tc.wantMerge {
				t.Fatalf("%s: state=%q wantMerge=%v", tc.name, got.State, tc.wantMerge)
			}
		})
	}

	// 2. Manager.Commit retargets and clears DependsOn cleanly via DependsOnSet.
	mgr, _, _ := newTestMergeHarness(t, defaultConfirmedMergeBackend(), nil)
	p1 := commitOneStepPR(t, ctx, mgr, "ws-dep", "Z_P1", "DEVK900100")
	p2, _ := mgr.Commit(ctx, CommitRequest{
		WorkspaceID: "ws-dep", ProfileID: "dev", BaseEnv: BaseEnvDEV, CreateNew: true, Title: "P2",
		Files: map[string][]byte{"src/z_p2.prog.abap": []byte("REPORT z_p2.")}, Steps: []json.RawMessage{makeStepJSON("PROG", "Z_P2", "src/z_p2.prog.abap", "e0")},
	})
	child, _ := mgr.Commit(ctx, CommitRequest{
		WorkspaceID: "ws-dep", ProfileID: "dev", BaseEnv: BaseEnvDEV, CreateNew: true, DependsOn: p1.ID, Title: "Child",
		Files: map[string][]byte{"src/z_ch.prog.abap": []byte("REPORT z_ch.")}, Steps: []json.RawMessage{makeStepJSON("PROG", "Z_CH", "src/z_ch.prog.abap", "e0")},
	})
	retarget, err := mgr.Commit(ctx, CommitRequest{
		WorkspaceID: "ws-dep", ProfileID: "dev", PrID: child.PR.ID, DependsOn: p2.PR.ID, DependsOnSet: true, Message: "retarget",
	})
	if err != nil || retarget.PR.DependsOn != p2.PR.ID {
		t.Fatalf("retarget DependsOn: pr=%+v err=%v", retarget, err)
	}
	cleared, err := mgr.Commit(ctx, CommitRequest{
		WorkspaceID: "ws-dep", ProfileID: "dev", PrID: child.PR.ID, DependsOnSet: true, Message: "clear",
	})
	if err != nil || cleared.PR.DependsOn != "" {
		t.Fatalf("clear DependsOn: pr=%+v err=%v", cleared, err)
	}
}
