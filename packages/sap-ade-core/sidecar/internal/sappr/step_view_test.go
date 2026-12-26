package sappr

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"
)

func mustMarshalStep(t *testing.T, v any) json.RawMessage {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatalf("marshal step: %v", err)
	}
	return b
}

func TestBuildPRStepsView_AllOperationsAndDetails(t *testing.T) {
	t.Parallel()

	etagExisting := `"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"`
	steps := []json.RawMessage{
		// tool + args: create DDIC (DOMA via expectedEtag="new")
		mustMarshalStep(t, map[string]any{
			"tool": "sap_write_ddic",
			"path": "src/zdom_new.doma.xml",
			"args": map[string]any{
				"type":         "DOMA",
				"name":         "ZDOM_NEW",
				"expectedEtag": "new",
				"packageName":  "ZPKG_CORE",
				"tables":       map[string]any{"DD01V": []any{map[string]any{"DOMNAME": "ZDOM_NEW"}}},
			},
		}),
		// operation + arguments: update DDIC (DTEL via existing etag)
		mustMarshalStep(t, map[string]any{
			"operation": "sap_write_ddic",
			"path":      "src/zdtel_upd.dtel.xml",
			"arguments": map[string]any{
				"type":         "DTEL",
				"name":         "ZDTEL_UPD",
				"expectedEtag": etagExisting,
				"tables":       map[string]any{"DD04V": []any{map[string]any{"ROLLNAME": "ZDTEL_UPD"}}},
			},
		}),
		// DDIC create via absence from baseline (no expectedEtag, in AfterFiles only)
		mustMarshalStep(t, map[string]any{
			"tool": "sap_write_ddic",
			"path": "src/zstr_new.tabl.xml",
			"args": map[string]any{
				"type": "STRUCTURE",
				"name": "ZSTR_NEW",
			},
		}),
		// DDIC neutral write (no etag, no baseline/afterFiles match)
		mustMarshalStep(t, map[string]any{
			"tool": "sap_write_ddic",
			"args": map[string]any{
				"type": "TABL",
				"name": "ZTAB_NEUTRAL",
			},
		}),
		// sap_patch_structure with add / modify / remove fields
		mustMarshalStep(t, map[string]any{
			"tool": "sap_patch_structure",
			"args": map[string]any{
				"name":         "ZSTR_PATCH",
				"expectedEtag": etagExisting,
				"operations": []any{
					map[string]any{"op": "ADD", "component": map[string]any{"kind": "dataElement", "name": "NEW_COL", "type": "CHAR10"}},
					map[string]any{"op": "MODIFY", "name": "UPD_COL", "component": map[string]any{"kind": "dataElement", "name": "UPD_COL", "type": "CHAR20"}},
					map[string]any{"op": "REMOVE", "name": "OLD_COL"},
				},
			},
		}),
		// sap_write_source for class method
		mustMarshalStep(t, map[string]any{
			"tool": "sap_write_source",
			"path": "src/zcl_demo.clas.abap",
			"args": map[string]any{
				"type":         "CLASS",
				"name":         "ZCL_DEMO",
				"method":       "RUN_JOB",
				"expectedEtag": etagExisting,
				"source":       "METHOD run_job.\n  SECRET_TOKEN = 'super-secret'.\nENDMETHOD.",
			},
		}),
		// sap_move_method_visibility (numeric "2" -> PUBLIC)
		mustMarshalStep(t, map[string]any{
			"operation": "sap_move_method_visibility",
			"arguments": map[string]any{
				"name":         "ZCL_DEMO",
				"method":       "HELPER",
				"visibility":   "2",
				"expectedEtag": etagExisting,
			},
		}),
		// sap_write_class_part
		mustMarshalStep(t, map[string]any{
			"tool": "sap_write_class_part",
			"path": "src/zcl_demo.clas.locals_imp.abap",
			"args": map[string]any{
				"name":         "ZCL_DEMO",
				"part":         "locals_imp",
				"expectedEtag": etagExisting,
				"lines":        []string{"CLASS lcl_helper IMPLEMENTATION.", "ENDCLASS."},
			},
		}),
		// sap_create_class_component
		mustMarshalStep(t, map[string]any{
			"tool": "sap_create_class_component",
			"args": map[string]any{
				"name":         "ZCL_DEMO",
				"kind":         "METHOD",
				"component":    "BUILD_RESULT",
				"expectedEtag": etagExisting,
			},
		}),
		// sap_create_interface_component
		mustMarshalStep(t, map[string]any{
			"tool": "sap_create_interface_component",
			"args": map[string]any{
				"name":         "ZIF_DEMO",
				"kind":         "METHOD",
				"component":    "EXECUTE",
				"expectedEtag": etagExisting,
			},
		}),
		// sap_delete_class_component
		mustMarshalStep(t, map[string]any{
			"tool": "sap_delete_class_component",
			"args": map[string]any{
				"name":         "ZCL_DEMO",
				"component":    "OBSOLETE_M",
				"expectedEtag": etagExisting,
			},
		}),
		// sap_activate
		mustMarshalStep(t, map[string]any{
			"tool": "sap_activate",
			"args": map[string]any{
				"type":         "CLASS",
				"name":         "ZCL_DEMO",
				"expectedEtag": etagExisting,
			},
		}),
		// sap_move_object_package
		mustMarshalStep(t, map[string]any{
			"tool": "sap_move_object_package",
			"args": map[string]any{
				"type":        "PROG",
				"name":        "ZREP_MOVE",
				"packageName": "ZPKG_TARGET",
			},
		}),
		// sap_record_object
		mustMarshalStep(t, map[string]any{
			"tool": "sap_record_object",
			"args": map[string]any{
				"type": "REPORT",
				"name": "ZREP_REC",
			},
		}),
		// sap_revert_source
		mustMarshalStep(t, map[string]any{
			"tool": "sap_revert_source",
			"args": map[string]any{
				"type":         "FUNCTION",
				"name":         "Z_FM_REVERT",
				"expectedEtag": etagExisting,
			},
		}),
		// sap_delete_object (CLAS)
		mustMarshalStep(t, map[string]any{
			"tool": "sap_delete_object",
			"args": map[string]any{
				"type": "CLAS",
				"name": "ZCL_OLD",
			},
		}),
		// sap_delete_object (PROG)
		mustMarshalStep(t, map[string]any{
			"tool": "sap_delete_object",
			"args": map[string]any{
				"type": "PROG",
				"name": "ZREP_OLD",
			},
		}),
		// sap_delete_ddic
		mustMarshalStep(t, map[string]any{
			"tool": "sap_delete_ddic",
			"args": map[string]any{
				"type":         "DTEL",
				"name":         "ZDTEL_OLD",
				"expectedEtag": etagExisting,
			},
		}),
		// sap_delete_editor_buffer
		mustMarshalStep(t, map[string]any{
			"tool": "sap_delete_editor_buffer",
			"args": map[string]any{
				"name":         "Z_FM_BUF",
				"expectedEtag": etagExisting,
			},
		}),
		// sap_create_package
		mustMarshalStep(t, map[string]any{
			"tool": "sap_create_package",
			"args": map[string]any{
				"packageName": "ZPKG_NEW",
				"description": "New package",
			},
		}),
		// sap_write_class_blocks
		mustMarshalStep(t, map[string]any{
			"tool": "sap_write_class_blocks",
			"args": map[string]any{
				"name": "ZCL_BLK",
				"methods": []any{
					map[string]any{"method": "DO_WORK", "lines": []string{"METHOD do_work.", "ENDMETHOD."}, "expectedEtag": etagExisting},
				},
			},
		}),
		// unknown operation
		mustMarshalStep(t, map[string]any{
			"tool": "sap_future_custom_op",
			"args": map[string]any{
				"type": "REPORT",
				"name": "ZREP_FUTURE",
			},
		}),
	}

	pr := &SapPullRequest{
		ID:            "pr-all-ops",
		Number:        101,
		ProfileID:     "prof-1",
		BaseEnv:       BaseEnvDEV,
		HeadCommitOID: "c1",
		BaseBaseline: map[string]string{
			"src/zdtel_upd.dtel.xml":            "sha-dtel-old",
			"src/zcl_demo.clas.abap":            "sha-cls-old",
			"src/zcl_demo.clas.locals_imp.abap": "sha-part-old",
		},
		Commits: []SapPrCommit{
			{
				OID: "c1",
				AfterFiles: map[string]string{
					"src/zdom_new.doma.xml":             "sha-dom-new",
					"src/zdtel_upd.dtel.xml":            "sha-dtel-new",
					"src/zstr_new.tabl.xml":             "sha-str-new",
					"src/zcl_demo.clas.abap":            "sha-cls-new",
					"src/zcl_demo.clas.locals_imp.abap": "sha-part-new",
				},
				Steps: steps,
			},
		},
	}

	view := BuildPRStepsView(pr)
	if view.Completeness != StepsCompletenessComplete {
		t.Fatalf("completeness = %q, want complete (reason=%q)", view.Completeness, view.Reason)
	}
	if view.HeadCommitOID != "c1" {
		t.Fatalf("headCommitOid = %q, want c1", view.HeadCommitOID)
	}
	if len(view.History) != 1 || len(view.History[0].Steps) != len(steps) {
		t.Fatalf("history steps len = %d, want %d", len(view.History[0].Steps), len(steps))
	}
	if got := CountPRPlanSteps(pr); got != len(view.Plan) {
		t.Fatalf("CountPRPlanSteps = %d, want len(view.Plan)=%d", got, len(view.Plan))
	}

	byOpAndObj := map[string]SapPrStepView{}
	for _, s := range view.Plan {
		key := s.Operation + "|" + s.ObjectType + ":" + s.ObjectName
		byOpAndObj[key] = s
	}

	assertStep := func(key string, wantAction SapPrStepAction) SapPrStepView {
		t.Helper()
		s, ok := byOpAndObj[key]
		if !ok {
			t.Fatalf("missing step %q in plan (have %d steps): %+v", key, len(view.Plan), view.Plan)
		}
		if s.Action != wantAction {
			t.Fatalf("step %q action = %q, want %q", key, s.Action, wantAction)
		}
		if s.CommitOID != "c1" || s.SourceIndex == nil {
			t.Fatalf("step %q missing commit provenance: commitOid=%q sourceIndex=%v", key, s.CommitOID, s.SourceIndex)
		}
		return s
	}

	doma := assertStep("sap_write_ddic|DOMA:ZDOM_NEW", StepActionCreate)
	if doma.PackageName != "ZPKG_CORE" {
		t.Fatalf("DOMA packageName = %q, want ZPKG_CORE", doma.PackageName)
	}
	assertStep("sap_write_ddic|DTEL:ZDTEL_UPD", StepActionUpdate)
	assertStep("sap_write_ddic|STRUCTURE:ZSTR_NEW", StepActionCreate)
	assertStep("sap_write_ddic|TABL:ZTAB_NEUTRAL", StepActionWrite)

	patch := assertStep("sap_patch_structure|STRUCTURE:ZSTR_PATCH", StepActionUpdate)
	if len(patch.Details) != 3 {
		t.Fatalf("sap_patch_structure details = %+v, want 3 fields", patch.Details)
	}
	if patch.Details[0] != (SapPrStepDetail{Kind: StepDetailKindField, Action: StepDetailActionAdd, Name: "NEW_COL"}) ||
		patch.Details[1] != (SapPrStepDetail{Kind: StepDetailKindField, Action: StepDetailActionModify, Name: "UPD_COL"}) ||
		patch.Details[2] != (SapPrStepDetail{Kind: StepDetailKindField, Action: StepDetailActionRemove, Name: "OLD_COL"}) {
		t.Fatalf("unexpected sap_patch_structure details: %+v", patch.Details)
	}

	meth := assertStep("sap_write_source|CLASS:ZCL_DEMO", StepActionUpdate)
	if meth.Method != "RUN_JOB" || len(meth.Details) != 1 || meth.Details[0].Kind != StepDetailKindMethod || meth.Details[0].Name != "RUN_JOB" {
		t.Fatalf("unexpected method step: %+v", meth)
	}

	vis := assertStep("sap_move_method_visibility|CLASS:ZCL_DEMO", StepActionMove)
	if vis.Method != "HELPER" || len(vis.Details) != 1 || vis.Details[0].Kind != StepDetailKindVisibility || vis.Details[0].Name != "HELPER -> PUBLIC" {
		t.Fatalf("unexpected visibility step: %+v", vis)
	}

	part := assertStep("sap_write_class_part|CLASS:ZCL_DEMO", StepActionUpdate)
	if part.Part != "locals_imp" || len(part.Details) != 1 || part.Details[0].Kind != StepDetailKindPart || part.Details[0].Name != "locals_imp" {
		t.Fatalf("unexpected class part step: %+v", part)
	}

	cc := assertStep("sap_create_class_component|CLASS:ZCL_DEMO", StepActionCreate)
	if cc.Component != "BUILD_RESULT" || len(cc.Details) != 1 || cc.Details[0].Kind != StepDetailKindComponent || cc.Details[0].Action != StepDetailActionAdd || cc.Details[0].Name != "BUILD_RESULT" {
		t.Fatalf("unexpected create class component step: %+v", cc)
	}

	ic := assertStep("sap_create_interface_component|INTERFACE:ZIF_DEMO", StepActionCreate)
	if ic.Component != "EXECUTE" || len(ic.Details) != 1 || ic.Details[0].Kind != StepDetailKindComponent {
		t.Fatalf("unexpected create interface component step: %+v", ic)
	}

	dc := assertStep("sap_delete_class_component|CLASS:ZCL_DEMO", StepActionDelete)
	if dc.Component != "OBSOLETE_M" || len(dc.Details) != 1 || dc.Details[0].Kind != StepDetailKindComponent || dc.Details[0].Action != StepDetailActionRemove {
		t.Fatalf("unexpected delete class component step: %+v", dc)
	}

	assertStep("sap_activate|CLASS:ZCL_DEMO", StepActionActivate)

	mv := assertStep("sap_move_object_package|REPORT:ZREP_MOVE", StepActionMove)
	if mv.PackageName != "ZPKG_TARGET" || len(mv.Details) != 1 || mv.Details[0].Kind != StepDetailKindPackage || mv.Details[0].Name != "ZPKG_TARGET" {
		t.Fatalf("unexpected move package step: %+v", mv)
	}

	assertStep("sap_record_object|REPORT:ZREP_REC", StepActionRecord)
	assertStep("sap_revert_source|FUNCTION:Z_FM_REVERT", StepActionRevert)
	assertStep("sap_delete_object|CLASS:ZCL_OLD", StepActionDelete)
	assertStep("sap_delete_object|REPORT:ZREP_OLD", StepActionDelete)
	assertStep("sap_delete_ddic|DTEL:ZDTEL_OLD", StepActionDelete)
	assertStep("sap_delete_editor_buffer|FUNCTION:Z_FM_BUF", StepActionDelete)
	assertStep("sap_create_package|DEVC:ZPKG_NEW", StepActionCreate)

	blk := assertStep("sap_write_class_blocks|CLASS:ZCL_BLK", StepActionUpdate)
	if len(blk.Details) != 1 || blk.Details[0].Kind != StepDetailKindMethod || blk.Details[0].Name != "DO_WORK" {
		t.Fatalf("unexpected class blocks details: %+v", blk)
	}

	assertStep("sap_future_custom_op|REPORT:ZREP_FUTURE", StepActionOther)
}

func TestBuildPRStepsView_PlanOrderMatchesRealMergePlanner(t *testing.T) {
	t.Parallel()

	// Intentionally supply steps in reverse dependency order.
	pr := &SapPullRequest{
		ID:            "pr-order",
		Number:        102,
		ProfileID:     "prof-1",
		BaseEnv:       BaseEnvDEV,
		HeadCommitOID: "c1",
		Commits: []SapPrCommit{
			{
				OID: "c1",
				AfterFiles: map[string]string{
					"src/zcl_a.clas.abap":            "sha-cls",
					"src/zcl_a.clas.locals_imp.abap": "sha-part",
					"src/zif_a.intf.abap":            "sha-intf",
					"src/zdom_a.doma.xml":            "sha-dom",
					"src/zdtel_a.dtel.xml":           "sha-dtel",
				},
				Steps: []json.RawMessage{
					mustMarshalStep(t, map[string]any{"tool": "sap_delete_object", "args": map[string]any{"type": "REPORT", "name": "ZREP_DEL"}}),
					mustMarshalStep(t, map[string]any{"tool": "sap_activate", "args": map[string]any{"type": "CLASS", "name": "ZCL_A"}}),
					mustMarshalStep(t, map[string]any{"tool": "sap_write_class_part", "path": "src/zcl_a.clas.locals_imp.abap", "args": map[string]any{"name": "ZCL_A", "part": "locals_imp"}}),
					mustMarshalStep(t, map[string]any{"tool": "sap_write_source", "path": "src/zcl_a.clas.abap", "args": map[string]any{"type": "CLASS", "name": "ZCL_A", "expectedEtag": "new", "source": "CLASS zcl_a DEFINITION PUBLIC.\n  INTERFACES zif_a.\nENDCLASS."}}),
					mustMarshalStep(t, map[string]any{"tool": "sap_write_source", "path": "src/zif_a.intf.abap", "args": map[string]any{"type": "INTERFACE", "name": "ZIF_A", "expectedEtag": "new", "source": "INTERFACE zif_a PUBLIC.\n  DATA x TYPE zdtel_a.\nENDINTERFACE."}}),
					mustMarshalStep(t, map[string]any{"tool": "sap_write_ddic", "path": "src/zdtel_a.dtel.xml", "args": map[string]any{"type": "DTEL", "name": "ZDTEL_A", "expectedEtag": "new", "tables": map[string]any{"DD04V": []any{map[string]any{"ROLLNAME": "ZDTEL_A", "DOMNAME": "ZDOM_A"}}}}}),
					mustMarshalStep(t, map[string]any{"tool": "sap_write_ddic", "path": "src/zdom_a.doma.xml", "args": map[string]any{"type": "DOMA", "name": "ZDOM_A", "expectedEtag": "new"}}),
					mustMarshalStep(t, map[string]any{"tool": "sap_create_package", "args": map[string]any{"packageName": "ZPKG_TOP", "description": "Top"}}),
				},
			},
		},
	}

	realPlan := ExtractMergePlanWithBlobs(pr, nil)
	if realPlan.Err != nil {
		t.Fatalf("ExtractMergePlanWithBlobs failed: %v", realPlan.Err)
	}
	view := BuildPRStepsView(pr)
	if len(view.Plan) != len(realPlan.Steps) {
		t.Fatalf("view.Plan len = %d, want realPlan.Steps len = %d", len(view.Plan), len(realPlan.Steps))
	}
	for i, rs := range realPlan.Steps {
		got := view.Plan[i]
		if got.Index != i {
			t.Fatalf("plan[%d].Index = %d, want %d", i, got.Index, i)
		}
		if got.ObjectType != rs.ObjectType || got.ObjectName != rs.ObjectName {
			t.Fatalf("plan[%d] = %s:%s (%s), want real planner %s:%s", i, got.ObjectType, got.ObjectName, got.Operation, rs.ObjectType, rs.ObjectName)
		}
	}
	if view.Plan[0].Operation != "sap_create_package" {
		t.Fatalf("expected DEVC first, got %+v", view.Plan[0])
	}
	if view.Plan[len(view.Plan)-1].Operation != "sap_delete_object" {
		t.Fatalf("expected delete last, got %+v", view.Plan[len(view.Plan)-1])
	}
}

func TestBuildPRStepsView_ReplaceStepsPreservesHistoryAndExcludesPlan(t *testing.T) {
	t.Parallel()

	pr := &SapPullRequest{
		ID:            "pr-replace",
		Number:        103,
		ProfileID:     "prof-1",
		BaseEnv:       BaseEnvDEV,
		HeadCommitOID: "c2",
		Commits: []SapPrCommit{
			{
				OID:        "c1",
				AfterFiles: map[string]string{"src/zrep_old.prog.abap": "sha-1"},
				Steps: []json.RawMessage{
					mustMarshalStep(t, map[string]any{"tool": "sap_write_source", "path": "src/zrep_old.prog.abap", "args": map[string]any{"type": "REPORT", "name": "ZREP_OLD", "expectedEtag": "new", "source": "REPORT zrep_old."}}),
				},
			},
			{
				OID:          "c2",
				ParentOID:    "c1",
				ReplaceSteps: true,
				AfterFiles:   map[string]string{"src/zrep_new.prog.abap": "sha-2"},
				Steps: []json.RawMessage{
					mustMarshalStep(t, map[string]any{"tool": "sap_write_source", "path": "src/zrep_new.prog.abap", "args": map[string]any{"type": "REPORT", "name": "ZREP_NEW", "expectedEtag": "new", "source": "REPORT zrep_new."}}),
				},
			},
		},
	}

	view := BuildPRStepsView(pr)
	if view.Completeness != StepsCompletenessComplete {
		t.Fatalf("completeness = %q, want complete", view.Completeness)
	}
	if len(view.Plan) != 1 || view.Plan[0].ObjectName != "ZREP_NEW" || view.Plan[0].CommitOID != "c2" {
		t.Fatalf("expected only ZREP_NEW in plan, got %+v", view.Plan)
	}
	if CountPRPlanSteps(pr) != 1 {
		t.Fatalf("CountPRPlanSteps = %d, want 1", CountPRPlanSteps(pr))
	}
	if len(view.History) != 2 {
		t.Fatalf("history commits len = %d, want 2", len(view.History))
	}
	if view.History[0].CommitOID != "c1" || len(view.History[0].Steps) != 1 || view.History[0].Steps[0].ObjectName != "ZREP_OLD" {
		t.Fatalf("replaced commit c1 must remain in history, got %+v", view.History[0])
	}
	if view.History[1].CommitOID != "c2" || len(view.History[1].Steps) != 1 || view.History[1].Steps[0].ObjectName != "ZREP_NEW" {
		t.Fatalf("head commit c2 mismatch in history: %+v", view.History[1])
	}
}

func TestBuildPRStepsView_DedupKeepsStandaloneActivate(t *testing.T) {
	t.Parallel()

	pr := &SapPullRequest{
		ID:            "pr-activate-dedup",
		Number:        104,
		ProfileID:     "prof-1",
		BaseEnv:       BaseEnvDEV,
		HeadCommitOID: "c2",
		Commits: []SapPrCommit{
			{
				OID:        "c1",
				AfterFiles: map[string]string{"src/zcl_act.clas.abap": "sha-1"},
				Steps: []json.RawMessage{
					mustMarshalStep(t, map[string]any{"tool": "sap_write_source", "path": "src/zcl_act.clas.abap", "args": map[string]any{"type": "CLASS", "name": "ZCL_ACT", "expectedEtag": "new", "source": "CLASS zcl_act DEFINITION. ENDCLASS."}}),
					mustMarshalStep(t, map[string]any{"tool": "sap_activate", "args": map[string]any{"type": "CLASS", "name": "ZCL_ACT"}}),
				},
			},
			{
				OID:         "c2",
				ParentOID:   "c1",
				BeforeFiles: map[string]string{"src/zcl_act.clas.abap": "sha-1"},
				AfterFiles:  map[string]string{"src/zcl_act.clas.abap": "sha-2"},
				Steps: []json.RawMessage{
					mustMarshalStep(t, map[string]any{"tool": "sap_write_source", "path": "src/zcl_act.clas.abap", "args": map[string]any{"type": "CLASS", "name": "ZCL_ACT", "source": "CLASS zcl_act DEFINITION PUBLIC. ENDCLASS."}}),
				},
			},
		},
	}

	view := BuildPRStepsView(pr)
	if len(view.Plan) != 2 {
		t.Fatalf("expected write + standalone activate in plan, got %+v", view.Plan)
	}
	if view.Plan[0].Operation != "sap_write_source" || view.Plan[0].CommitOID != "c2" {
		t.Fatalf("plan[0] = %+v, want deduped write from c2", view.Plan[0])
	}
	if view.Plan[1].Operation != "sap_activate" || view.Plan[1].Action != StepActionActivate || view.Plan[1].CommitOID != "c1" {
		t.Fatalf("plan[1] = %+v, want surviving sap_activate from c1", view.Plan[1])
	}
}

func TestBuildPRStepsView_MalformedLegacyAndUnavailableStates(t *testing.T) {
	t.Parallel()

	t.Run("malformed step marks partial and preserves valid steps", func(t *testing.T) {
		pr := &SapPullRequest{
			ID:            "pr-malformed",
			HeadCommitOID: "c1",
			Commits: []SapPrCommit{
				{
					OID:        "c1",
					AfterFiles: map[string]string{"src/zrep_ok.prog.abap": "sha-1"},
					Steps: []json.RawMessage{
						json.RawMessage(`{not valid json`),
						mustMarshalStep(t, map[string]any{"tool": "sap_write_source", "path": "src/zrep_ok.prog.abap", "args": map[string]any{"type": "REPORT", "name": "ZREP_OK", "expectedEtag": "new"}}),
					},
				},
			},
		}
		view := BuildPRStepsView(pr)
		if view.Completeness != StepsCompletenessPartial || view.Reason == "" {
			t.Fatalf("completeness=%q reason=%q, want partial with reason", view.Completeness, view.Reason)
		}
		if len(view.Plan) != 1 || view.Plan[0].ObjectName != "ZREP_OK" {
			t.Fatalf("expected valid step preserved in plan, got %+v", view.Plan)
		}
		if CountPRPlanSteps(pr) != 1 {
			t.Fatalf("CountPRPlanSteps = %d, want 1", CountPRPlanSteps(pr))
		}
		if len(view.History) != 1 || len(view.History[0].Steps) != 2 || view.History[0].Steps[0].Action != StepActionOther {
			t.Fatalf("expected malformed step placeholder in history, got %+v", view.History)
		}
	})

	t.Run("legacy PR without raw steps is unavailable", func(t *testing.T) {
		pr := &SapPullRequest{
			ID:            "pr-legacy",
			HeadCommitOID: "c1",
			Commits: []SapPrCommit{
				{
					OID: "c1",
					TouchedObjects: []SapPrObjectRef{
						{ObjectType: "CLASS", ObjectName: "ZCL_LEGACY", Paths: []string{"src/zcl_legacy.clas.abap"}},
					},
				},
			},
		}
		view := BuildPRStepsView(pr)
		if view.Completeness != StepsCompletenessUnavailable || view.Reason == "" {
			t.Fatalf("completeness=%q reason=%q, want unavailable with reason", view.Completeness, view.Reason)
		}
		if len(view.Plan) != 0 {
			t.Fatalf("legacy unavailable PR must not fabricate plan steps, got %+v", view.Plan)
		}
		if CountPRPlanSteps(pr) != 0 {
			t.Fatalf("CountPRPlanSteps(legacy) = %d, want 0", CountPRPlanSteps(pr))
		}
	})

	t.Run("mixed commits with and without raw steps are partial", func(t *testing.T) {
		pr := &SapPullRequest{
			ID:            "pr-mixed",
			HeadCommitOID: "c2",
			Commits: []SapPrCommit{
				{
					OID:            "c1",
					TouchedObjects: []SapPrObjectRef{{ObjectType: "REPORT", ObjectName: "ZREP_LEGACY"}},
				},
				{
					OID:          "c2",
					ParentOID:    "c1",
					ReplaceSteps: true,
					AfterFiles:   map[string]string{"src/zrep_new.prog.abap": "sha-2"},
					Steps: []json.RawMessage{
						mustMarshalStep(t, map[string]any{"tool": "sap_write_source", "path": "src/zrep_new.prog.abap", "args": map[string]any{"type": "REPORT", "name": "ZREP_NEW", "expectedEtag": "new"}}),
					},
				},
			},
		}
		view := BuildPRStepsView(pr)
		if view.Completeness != StepsCompletenessPartial || view.Reason == "" {
			t.Fatalf("completeness=%q reason=%q, want partial", view.Completeness, view.Reason)
		}
		if len(view.Plan) != 1 {
			t.Fatalf("plan len = %d, want 1", len(view.Plan))
		}
	})

	t.Run("empty and nil PR", func(t *testing.T) {
		emptyView := BuildPRStepsView(&SapPullRequest{ID: "pr-empty"})
		if emptyView.Completeness != StepsCompletenessComplete || len(emptyView.Plan) != 0 || len(emptyView.History) != 0 {
			t.Fatalf("unexpected empty PR view: %+v", emptyView)
		}
		if CountPRPlanSteps(&SapPullRequest{ID: "pr-empty"}) != 0 || CountPRPlanSteps(nil) != 0 {
			t.Fatal("CountPRPlanSteps must be 0 for empty/nil PR")
		}
		nilView := BuildPRStepsView(nil)
		if nilView.Completeness != StepsCompletenessUnavailable {
			t.Fatalf("nil PR completeness = %q, want unavailable", nilView.Completeness)
		}
	})
}

func TestBuildPRStepsView_SanitizationAndDeterminism(t *testing.T) {
	t.Parallel()

	secretETag := `"deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef"`
	pr := &SapPullRequest{
		ID:            "pr-sanitize",
		HeadCommitOID: "c1",
		Commits: []SapPrCommit{
			{
				OID: "c1",
				Steps: []json.RawMessage{
					mustMarshalStep(t, map[string]any{
						"tool": "sap_write_source",
						"path": "/home/dev/secret-repo/src/zrep_sec.prog.abap",
						"args": map[string]any{
							"type":         "REPORT",
							"name":         "ZREP_SEC",
							"expectedEtag": secretETag,
							"source":       "REPORT zrep_sec.\nWRITE 'TOP_SECRET_ABAP_BODY'.",
							"password":     "hunter2-secret",
						},
					}),
					mustMarshalStep(t, map[string]any{
						"tool": "sap_write_ddic",
						"path": `C:\Users\dev\secret\ztab_sec.tabl.xml`,
						"args": map[string]any{
							"type":         "TABL",
							"name":         "ZTAB_SEC",
							"expectedEtag": secretETag,
							"tables":       map[string]any{"DD02V": []any{map[string]any{"TABNAME": "ZTAB_SEC", "RAW_DUMP": "INTERNAL_DDIC_PAYLOAD"}}},
						},
					}),
					mustMarshalStep(t, map[string]any{
						"tool": "sap_write_class_part",
						"path": "../../etc/passwd",
						"args": map[string]any{
							"name":         "ZCL_SEC",
							"part":         "locals_def",
							"expectedEtag": secretETag,
							"lines":        []string{"* SECRET_CLASS_PART_LINE"},
						},
					}),
				},
			},
		},
	}

	view1 := BuildPRStepsView(pr)
	view2 := BuildPRStepsView(pr)

	b1, err := json.Marshal(view1)
	if err != nil {
		t.Fatalf("marshal view1: %v", err)
	}
	b2, err := json.Marshal(view2)
	if err != nil {
		t.Fatalf("marshal view2: %v", err)
	}
	if !bytes.Equal(b1, b2) {
		t.Fatalf("BuildPRStepsView is not deterministic:\n1: %s\n2: %s", b1, b2)
	}

	rawJSON := string(b1)
	for _, forbidden := range []string{
		"TOP_SECRET_ABAP_BODY",
		"hunter2-secret",
		"deadbeefdeadbeef",
		"INTERNAL_DDIC_PAYLOAD",
		"SECRET_CLASS_PART_LINE",
		"/home/dev/secret-repo",
		`C:\Users\dev\secret`,
		"etc/passwd",
		`"args"`,
		`"arguments"`,
		`"expectedEtag"`,
		`"tables"`,
	} {
		if strings.Contains(rawJSON, forbidden) {
			t.Fatalf("sanitized steps view leaked forbidden token %q in JSON:\n%s", forbidden, rawJSON)
		}
	}
	for _, s := range view1.Plan {
		if s.Path != "" {
			t.Fatalf("expected absolute/traversal path stripped, got %q", s.Path)
		}
	}
}

func TestBuildPRStepsView_ExecutionOnlyFromAddressedStatuses(t *testing.T) {
	t.Parallel()

	makePR := func() *SapPullRequest {
		return &SapPullRequest{
			ID:            "pr-exec",
			HeadCommitOID: "c1",
			LastMergeJob: &SapPrMergeJob{
				JobID:          "job-1",
				State:          "running",
				CompletedSteps: 1,
				TotalSteps:     2,
			},
			Commits: []SapPrCommit{
				{
					OID:        "c1",
					AfterFiles: map[string]string{"src/zrep_a.prog.abap": "sha-a", "src/zrep_b.prog.abap": "sha-b"},
					Steps: []json.RawMessage{
						mustMarshalStep(t, map[string]any{"tool": "sap_write_source", "path": "src/zrep_a.prog.abap", "args": map[string]any{"type": "REPORT", "name": "ZREP_A", "expectedEtag": "new"}}),
						mustMarshalStep(t, map[string]any{"tool": "sap_write_source", "path": "src/zrep_b.prog.abap", "args": map[string]any{"type": "REPORT", "name": "ZREP_B", "expectedEtag": "new"}}),
					},
				},
			},
		}
	}

	// Counter-only LastMergeJob MUST NOT paint execution on any step.
	prNoStatuses := makePR()
	v0 := BuildPRStepsView(prNoStatuses)
	for _, s := range v0.Plan {
		if s.Execution != nil {
			t.Fatalf("counter-only mergeJob must not populate execution, got %+v on step %d", s.Execution, s.Index)
		}
	}

	// Stale reconcileReport (different commitOid) MUST be ignored.
	prStale := makePR()
	prStale.LastReconcile = &ReconcileReport{
		CommitOID: "old-commit",
		StepStatuses: []ReconcileStepStatus{
			{StepIndex: 0, ObjectKey: "REPORT:ZREP_A", Outcome: ReconcileConfirmedApplied},
		},
	}
	vStale := BuildPRStepsView(prStale)
	if vStale.Plan[0].Execution != nil {
		t.Fatalf("stale reconcileReport must be ignored, got %+v", vStale.Plan[0].Execution)
	}

	// Addressed reconcileReport for current HeadCommitOID populates matching steps accurately.
	prAddressed := makePR()
	prAddressed.LastReconcile = &ReconcileReport{
		CommitOID: "c1",
		StepStatuses: []ReconcileStepStatus{
			{
				StepIndex: 0,
				Identity:  &StepIdentity{Index: 0, Operation: "sap_write_source", ObjectKey: "REPORT:ZREP_A", Path: "src/zrep_a.prog.abap"},
				ObjectKey: "REPORT:ZREP_A",
				Outcome:   ReconcileConfirmedApplied,
			},
			{
				StepIndex: 1,
				Identity:  &StepIdentity{Index: 1, Operation: "sap_write_source", ObjectKey: "REPORT:ZREP_B", Path: "src/zrep_b.prog.abap"},
				ObjectKey: "REPORT:ZREP_B",
				Outcome:   ReconcileConflict,
				Reason:    "stale_source",
			},
		},
	}
	vAddr := BuildPRStepsView(prAddressed)
	if vAddr.Plan[0].Execution == nil || vAddr.Plan[0].Execution.State != StepExecutionApplied {
		t.Fatalf("plan[0].Execution = %+v, want applied", vAddr.Plan[0].Execution)
	}
	if vAddr.Plan[1].Execution == nil || vAddr.Plan[1].Execution.State != StepExecutionFailed || vAddr.Plan[1].Execution.Reason != "stale_source" {
		t.Fatalf("plan[1].Execution = %+v, want failed/stale_source", vAddr.Plan[1].Execution)
	}
	// History steps must never carry execution state.
	for _, hs := range vAddr.History[0].Steps {
		if hs.Execution != nil {
			t.Fatalf("history step must not carry execution state: %+v", hs)
		}
	}
}
