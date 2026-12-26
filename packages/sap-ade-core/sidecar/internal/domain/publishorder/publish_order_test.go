package publishorder

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"testing"
)

func makeStep(name, typ, object string, args map[string]any, deps ...string) Step {
	return Step{Name: name, Summary: &StepSummary{Target: &Target{typ, object}}, Args: args, DependsOn: deps}
}
func stepNames(steps []Step) []string {
	out := make([]string, len(steps))
	for i, s := range steps {
		out[i] = s.Summary.Target.Name
	}
	return out
}
func assertBatchCode(t *testing.T, err error, code string) {
	t.Helper()
	var be *BatchError
	if !errors.As(err, &be) || be.Code != code {
		t.Fatalf("err=%v want BatchError(%q)", err, code)
	}
}

func TestClassifyTiersAndDeleteTier9SubTiers(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		step           Step
		tier           int
		sub, typ, wire string
		act            bool
	}{
		{makeStep("sap_write_ddic", "DOMA", "ZSTATUS", nil), 1, "1", "DOMA", "DOMA", false},
		{makeStep("sap_write_ddic", "STRU", "ZORDER", nil), 3, "3a", "STRUCTURE", "STRU", false},
		{makeStep("sap_write_source", "PROG", "ZREPORT", nil), 7, "7b", "REPORT", "PROG", false},
		{makeStep("sap_write_source", "INTF", "ZIF_ORDER", nil), 5, "5", "INTERFACE", "INTF", false},
		{makeStep("sap_write_source", "CLAS", "ZCL_ORDER", nil), 6, "6", "CLASS", "CLAS", false},
		{makeStep("sap_write_source", "FUNC", "Z_FUNCTION", nil), 7, "7c", "FUNCTION", "FUNC", false},
		{makeStep("sap_activate", "FUNCTION", "Z_FUNCTION", nil), 8, "8", "ACTIVATE", "FUNCTION", true},
	} {
		got, err := ClassifyStep(tc.step)
		if err != nil || got.Tier != tc.tier || got.SubTier != tc.sub || got.Type != tc.typ || got.WireType != tc.wire || got.Activate != tc.act {
			t.Errorf("ClassifyStep=%+v err=%v want tier=%d sub=%s typ=%s wire=%s act=%v", got, err, tc.tier, tc.sub, tc.typ, tc.wire, tc.act)
		}
	}
	if pt := StepTarget(Step{Name: "sap_create_package", Summary: &StepSummary{PackageName: "zorders"}}); pt == nil || pt.Type != "DEVC" || pt.Name != "ZORDERS" {
		t.Fatalf("pkgTarget=%+v", pt)
	}
	if ti, ok := TierFor("STRU"); !ok || ti.Tier != 3 {
		t.Fatalf("TierFor(STRU)=%+v,%v", ti, ok)
	}
	for _, tc := range []struct{ op, typ, sub string }{
		{"sap_delete_object", "PROG", "9a"}, {"sap_delete_object", "INCL", "9a"}, {"sap_delete_object", "FUNC", "9a"},
		{"sap_delete_object", "CDS", "9a"}, {"sap_delete_object", "BDEF", "9a"}, {"sap_delete_object", "SRVD", "9a"},
		{"sap_delete_ddic", "ENHO", "9a"}, {"sap_delete_object", "CLAS", "9b"}, {"sap_delete_class_component", "CLASS", "9b"},
		{"sap_delete_object", "INTF", "9c"}, {"sap_delete_object", "FUGR", "9c"}, {"sap_delete_ddic", "ENQU", "9d"},
		{"sap_delete_ddic", "SHLP", "9d"}, {"sap_delete_ddic", "TTYP", "9d"}, {"sap_delete_ddic", "VIEW", "9d"},
		{"sap_delete_ddic", "TABL", "9e"}, {"sap_delete_ddic", "STRU", "9f"}, {"sap_delete_ddic", "DTEL", "9g"},
		{"sap_delete_ddic", "DOMA", "9h"}, {"sap_delete_ddic", "MSAG", "9i"}, {"sap_delete_ddic", "TOBJ", "9i"},
		{"sap_delete_ddic", "XSLT", "9i"}, {"sap_delete_object", "DEVC", "9j"},
	} {
		got, err := ClassifyStep(Step{Name: tc.op, Args: map[string]any{"type": tc.typ, "name": "ZOBJ_OLD"}})
		if err != nil || got.Tier != DeleteTier || got.SubTier != tc.sub || got.SubTierRank <= SubTierRank("8") {
			t.Errorf("Delete(%s,%s)=%+v err=%v want 9/%s", tc.op, tc.typ, got, err, tc.sub)
		}
	}
}

func TestCanonicalTierOrderLifecycleAndRefs(t *testing.T) {
	t.Parallel()
	// End-to-end reverse canonical order from TRKORR to ACTIVATE.
	full := []Step{
		makeStep("sap_activate", "FUNCTION", "Z_FM_ACT", nil),
		makeStep("sap_record_object", "CLASS", "ZCL_REC", nil),
		makeStep("sap_move_object_package", "CLAS", "ZCL_MOVE", map[string]any{"type": "CLAS", "name": "ZCL_MOVE", "packageName": "ZPARENT_SUB"}),
		makeStep("sap_create_function_module", "FUNCTION", "Z_FM_NEW", map[string]any{"functionName": "Z_FM_NEW", "functionGroup": "ZFG_ORD"}),
		makeStep("sap_write_source", "PROG", "ZREP_ORD", nil),
		makeStep("sap_write_source", "INCL", "ZINC_ORD", nil),
		makeStep("sap_write_ddic", "ENHO", "ZENHO_ORD", map[string]any{"tables": map[string]any{
			"ENHO":               []any{map[string]any{"TOOL": "BADI_IMPL", "SPOT_NAME": "ZES_ORD"}},
			"ENH_BADI_IMPL_DATA": []any{map[string]any{"BADI_NAME": "ZBADI_ORD", "IMPL_CLASS": "ZCL_ORD"}},
		}}),
		makeStep("sap_write_class_texts", "CLASS", "ZCL_ORD", map[string]any{"name": "ZCL_ORD"}),
		makeStep("sap_write_class_part", "CLASS", "ZCL_ORD", map[string]any{"name": "ZCL_ORD", "part": "TESTCLASSES"}),
		makeStep("sap_write_class_part", "CLASS", "ZCL_ORD", map[string]any{"name": "ZCL_ORD", "part": "LOCALS_IMP"}),
		makeStep("sap_write_class_part", "CLASS", "ZCL_ORD", map[string]any{"name": "ZCL_ORD", "part": "LOCALS_DEF"}),
		makeStep("sap_write_class_part", "CLASS", "ZCL_ORD", map[string]any{"name": "ZCL_ORD", "part": "MACROS"}),
		makeStep("sap_create_class_component", "CLASS", "ZCL_ORD", map[string]any{"name": "ZCL_ORD", "component": "HANDLE"}),
		makeStep("sap_write_source", "CLAS", "ZCL_ORD", nil),
		makeStep("sap_write_source", "INTF", "ZIF_ORD", nil),
		makeStep("sap_write_ddic", "MSAG", "ZMSG_ORD", nil),
		makeStep("sap_create_function_group", "FUGR", "ZFG_ORD", map[string]any{"functionGroup": "ZFG_ORD", "packageName": "ZPARENT_SUB"}),
		makeStep("sap_write_ddic", "SHLP", "ZSHLP_ORD", nil),
		makeStep("sap_write_ddic", "ENQU", "EZENQ_ORD", nil),
		makeStep("sap_write_ddic", "TTYP", "ZTTYP_ORD", nil),
		makeStep("sap_write_ddic", "VIEW", "ZVIEW_ORD", nil),
		makeStep("sap_write_ddic", "TABL", "ZTABL_ORD", nil),
		makeStep("sap_write_ddic", "STRU", "ZSTRU_ORD", nil),
		makeStep("sap_write_ddic", "DTEL", "ZDTEL_ORD", nil),
		makeStep("sap_write_ddic", "DOMA", "ZDOMA_ORD", nil),
		{Name: "sap_create_package", Summary: &StepSummary{PackageName: "ZPARENT_SUB", SuperPackage: "ZPARENT"}, Args: map[string]any{"packageName": "ZPARENT_SUB", "superPackage": "ZPARENT"}},
		{Name: "sap_create_package", Summary: &StepSummary{PackageName: "ZPARENT"}, Args: map[string]any{"packageName": "ZPARENT"}},
		{Name: "sap_create_transport", Args: map[string]any{"text": "Full order"}},
	}
	res, err := OrderBatch(full)
	if err != nil {
		t.Fatal(err)
	}
	got := make([]string, len(res.Entries))
	for i, e := range res.Entries {
		if e.Step.Name == "sap_write_class_part" {
			got[i] = "PART:" + fmt.Sprint(e.Step.Args["part"])
		} else {
			got[i] = e.Tier.Type + ":" + e.Target.Name
		}
	}
	want := []string{
		"TRKORR:$NEW_TRANSPORT", "DEVC:ZPARENT", "DEVC:ZPARENT_SUB", "DOMA:ZDOMA_ORD", "DTEL:ZDTEL_ORD",
		"STRUCTURE:ZSTRU_ORD", "TABL:ZTABL_ORD", "TTYP:ZTTYP_ORD", "VIEW:ZVIEW_ORD", "ENQU:EZENQ_ORD", "SHLP:ZSHLP_ORD",
		"FUGR:ZFG_ORD", "MSAG:ZMSG_ORD", "INTERFACE:ZIF_ORD", "CLASS:ZCL_ORD", "CLASS:ZCL_ORD",
		"PART:MACROS", "PART:LOCALS_DEF", "PART:LOCALS_IMP", "PART:TESTCLASSES", "CLASS:ZCL_ORD",
		"ENHO:ZENHO_ORD", "INCLUDE:ZINC_ORD", "REPORT:ZREP_ORD", "FUNCTION:Z_FM_NEW",
		"MOVE_PACKAGE:ZCL_MOVE", "RECORD:ZCL_REC", "ACTIVATE:Z_FM_ACT",
	}
	if !slices.Equal(got, want) {
		t.Fatalf("canonical order mismatch:\n got=%v\nwant=%v", got, want)
	}
	enhoRefs := ExtractReferences(full[6])
	for _, r := range []string{"ZCL_ORD", "ZBADI_ORD", "ZES_ORD"} {
		if _, ok := enhoRefs[r]; !ok {
			t.Fatalf("ENHO refs missing %s: %v", r, enhoRefs)
		}
	}

	// DDIC static refs, ABAP inheritance/interface/include, namespaced identifiers, comments/literals ignored.
	ddicRes, err := OrderBatch([]Step{
		makeStep("sap_write_ddic", "TABL", "ZDATA", map[string]any{"tables": map[string]any{"DD03P": []map[string]any{{"ROLLNAME": "ZSTATUS"}, {"ROLLNAME": "ZCONTAINER_T"}}}}),
		makeStep("sap_write_ddic", "STRUCTURE", "ZHEADER", map[string]any{"components": []map[string]any{{"rollname": "ZCONTAINER_T"}}}),
		makeStep("sap_write_ddic", "TTYP", "ZCONTAINER_T", nil),
		makeStep("sap_write_ddic", "DTEL", "ZSTATUS", map[string]any{"tables": map[string]any{"DD04V": []map[string]any{{"DOMNAME": "ZDOMAIN"}}}}),
		makeStep("sap_write_ddic", "DOMA", "ZDOMAIN", nil),
	})
	if err != nil {
		t.Fatal(err)
	}
	dn := stepNames(ddicRes.Steps)
	if slices.Index(dn, "ZDOMAIN") >= slices.Index(dn, "ZSTATUS") || slices.Index(dn, "ZCONTAINER_T") >= slices.Index(dn, "ZHEADER") || slices.Index(dn, "ZCONTAINER_T") >= slices.Index(dn, "ZDATA") {
		t.Fatalf("DDIC ref order=%v", dn)
	}

	abapRes, err := OrderBatch([]Step{
		makeStep("sap_write_source", "CLASS", "/DMO/ZCL_CHILD", map[string]any{"source": "* INHERITING FROM zcl_skip.\n\" zcl_skip2\nWRITE 'zcl_skip3' && `zcl_skip4` && |zcl_skip5|.\nCLASS /dmo/zcl_child DEFINITION INHERITING FROM /dmo/zcl_base."}),
		makeStep("sap_write_source", "CLASS", "/DMO/ZCL_BASE", map[string]any{"source": "CLASS /dmo/zcl_base DEFINITION."}),
		makeStep("sap_write_source", "CLASS", "ZCL_SKIP", nil),
		makeStep("sap_write_source", "INTERFACE", "ZIF_EXT", map[string]any{"source": "INTERFACE zif_ext. INTERFACES zif_base."}),
		makeStep("sap_write_source", "INTERFACE", "ZIF_BASE", nil),
		makeStep("sap_write_source", "REPORT", "ZREPORT", map[string]any{"source": "REPORT zreport. INCLUDE zinclude."}),
		makeStep("sap_write_source", "INCLUDE", "ZINCLUDE", nil),
	})
	if err != nil {
		t.Fatal(err)
	}
	an := stepNames(abapRes.Steps)
	if slices.Index(an, "/DMO/ZCL_BASE") >= slices.Index(an, "/DMO/ZCL_CHILD") || slices.Index(an, "/DMO/ZCL_CHILD") >= slices.Index(an, "ZCL_SKIP") ||
		slices.Index(an, "ZIF_BASE") >= slices.Index(an, "ZIF_EXT") || slices.Index(an, "ZINCLUDE") >= slices.Index(an, "ZREPORT") {
		t.Fatalf("ABAP ref order=%v", an)
	}
	if !strings.Contains(StripAbapCommentsAndLiterals("WRITE 'a''b'. \" note\nWRITE zreal."), "WRITE zreal") {
		t.Fatal("StripAbapCommentsAndLiterals failed")
	}
}

func TestCyclesDependsOnAndBatchValidation(t *testing.T) {
	t.Parallel()
	// Source SCC broken before dependent SCC, deterministic under reversal.
	sccSteps := []Step{
		makeStep("sap_write_source", "CLASS", "ZCL_A", map[string]any{"source": "DATA b TYPE REF TO zcl_b. DATA y TYPE REF TO zcl_y."}),
		makeStep("sap_write_source", "CLASS", "ZCL_B", map[string]any{"source": "DATA a TYPE REF TO zcl_a."}),
		makeStep("sap_write_source", "CLASS", "ZCL_Y", map[string]any{"source": "DATA z TYPE REF TO zcl_z."}),
		makeStep("sap_write_source", "CLASS", "ZCL_Z", map[string]any{"source": "DATA y TYPE REF TO zcl_y."}),
	}
	r1, err := OrderBatch(sccSteps)
	if err != nil || !slices.Equal(stepNames(r1.Steps), []string{"ZCL_Y", "ZCL_Z", "ZCL_A", "ZCL_B"}) || len(r1.CycleWarnings) != 2 {
		t.Fatalf("SCC order=%v warnings=%v err=%v", stepNames(r1.Steps), r1.CycleWarnings, err)
	}
	rev := slices.Clone(sccSteps)
	slices.Reverse(rev)
	if r2, err := OrderBatch(rev); err != nil || !slices.Equal(stepNames(r2.Steps), stepNames(r1.Steps)) {
		t.Fatalf("non-deterministic SCC: %v vs %v", stepNames(r2.Steps), stepNames(r1.Steps))
	}

	// 3-node cycle, self-loop, package cycle + self-cycle, primary/secondary without false self-loop.
	for _, tc := range []struct {
		steps []Step
		want  [][]string
	}{
		{[]Step{
			makeStep("sap_write_source", "CLASS", "ZCL_A", nil, "CLASS:ZCL_B"),
			makeStep("sap_write_source", "CLASS", "ZCL_B", nil, "CLASS:ZCL_C"),
			makeStep("sap_write_source", "CLASS", "ZCL_C", nil, "CLASS:ZCL_A"),
		}, [][]string{{"CLASS:ZCL_A", "CLASS:ZCL_B", "CLASS:ZCL_C"}}},
		{[]Step{makeStep("sap_write_source", "CLASS", "ZCL_SELF", nil, "clas:zcl_self")}, [][]string{{"CLASS:ZCL_SELF"}}},
		{[]Step{
			{Name: "sap_create_package", Summary: &StepSummary{PackageName: "ZPKG_A", SuperPackage: "ZPKG_B"}},
			{Name: "sap_create_package", Summary: &StepSummary{PackageName: "ZPKG_B", SuperPackage: "ZPKG_A"}},
		}, [][]string{{"DEVC:ZPKG_A", "DEVC:ZPKG_B"}}},
		{[]Step{{Name: "sap_create_package", Summary: &StepSummary{PackageName: "ZPKG_SELF", SuperPackage: "ZPKG_SELF"}}}, [][]string{{"DEVC:ZPKG_SELF"}}},
	} {
		if r, err := OrderBatch(tc.steps); err != nil || len(r.CycleWarnings) != len(tc.want) || !slices.Equal(r.CycleWarnings[0], tc.want[0]) {
			t.Errorf("cycle=%v want=%v err=%v", r.CycleWarnings, tc.want, err)
		}
	}

	// Valid DAG chain, diamond, dependsOn alias normalization, primary+secondary without false cycle.
	if !ExplicitDependsOnMatches(" clas : zcl_zeta_base ", Target{"class", " zcl_zeta_base "}) || !ExplicitDependsOnMatches("function_group:zfg_s", Target{"fugr", "ZFG_S"}) {
		t.Fatal("ExplicitDependsOnMatches failed")
	}
	dag, err := OrderBatch([]Step{
		makeStep("sap_write_source", "CLASS", "ZCL_A", nil, "clas:zcl_b", "ZCL_C"),
		makeStep("sap_write_source", "CLASS", "ZCL_B", nil, "CLASS:ZCL_D"),
		makeStep("sap_write_source", "CLASS", "ZCL_C", nil, "CLASS:ZCL_D"),
		makeStep("sap_write_class_part", "CLASS", "ZCL_D", map[string]any{"name": "ZCL_D", "part": "LOCALS_DEF"}, "CLASS:ZCL_D"),
		makeStep("sap_write_source", "CLASS", "ZCL_D", nil),
	})
	if err != nil || len(dag.CycleWarnings) != 0 || dag.Steps[0].Name != "sap_write_source" || dag.Steps[0].Summary.Target.Name != "ZCL_D" || dag.Steps[4].Summary.Target.Name != "ZCL_A" {
		t.Fatalf("DAG=%v warn=%v err=%v", stepNames(dag.Steps), dag.CycleWarnings, err)
	}

	// Validation errors: empty, duplicate, duplicate class part, duplicate transport, function+activate, MaxSteps.
	assertBatchCode(t, func() error { _, e := OrderBatch(nil); return e }(), "EMPTY_BATCH")
	assertBatchCode(t, func() error {
		_, e := OrderBatch([]Step{makeStep("sap_write_ddic", "DOMA", "Z", nil), makeStep("sap_write_ddic", "DOMA", "Z", nil)})
		return e
	}(), "DUPLICATE_BATCH_TARGET")
	assertBatchCode(t, func() error {
		_, e := OrderBatch([]Step{makeStep("sap_activate", "FUNCTION", "ZF", nil), makeStep("sap_write_source", "FUNCTION", "ZF", nil)})
		return e
	}(), "FUNCTION_ACTIVATION_PAIR")
	assertBatchCode(t, func() error {
		_, e := OrderBatch([]Step{makeStep("sap_write_class_part", "CLASS", "ZC", map[string]any{"part": "TESTCLASSES"}), makeStep("sap_write_class_part", "CLASS", "ZC", map[string]any{"part": "testclasses"})})
		return e
	}(), "DUPLICATE_BATCH_TARGET")
	assertBatchCode(t, func() error {
		_, e := OrderBatch([]Step{{Name: "sap_create_transport"}, {Name: "sap_create_transport"}})
		return e
	}(), "DUPLICATE_BATCH_TARGET")
	many := make([]Step, MaxSteps+1)
	for i := range many {
		many[i] = makeStep("sap_write_ddic", "DOMA", fmt.Sprintf("ZD_%03d", i), nil)
	}
	assertBatchCode(t, func() error { _, e := OrderBatch(many); return e }(), "BATCH_TOO_LARGE")
	if okRes, err := OrderBatch(many[:MaxSteps]); err != nil || len(okRes.Steps) != MaxSteps {
		t.Fatalf("MaxSteps=%d err=%v", len(okRes.Steps), err)
	}
}

func TestTier9ReverseDeletesSymbolsAndProposalLabels(t *testing.T) {
	t.Parallel()
	mixed := []Step{
		makeStep("sap_delete_object", "DEVC", "ZPKG_OLD", map[string]any{"type": "DEVC", "name": "ZPKG_OLD"}),
		makeStep("sap_delete_object", "DEVC", "ZPKG_CHILD", map[string]any{"type": "DEVC", "name": "ZPKG_CHILD", "superPackage": "ZPKG_OLD"}),
		makeStep("sap_delete_ddic", "DOMA", "ZDOM_OLD", nil), makeStep("sap_delete_ddic", "DTEL", "ZDTEL_OLD", nil),
		makeStep("sap_delete_ddic", "STRUCTURE", "ZSTR_OLD", nil), makeStep("sap_delete_ddic", "TABL", "ZTAB_OLD", nil),
		makeStep("sap_delete_ddic", "TTYP", "ZTT_OLD", nil), makeStep("sap_delete_object", "INTF", "ZIF_OLD", nil),
		makeStep("sap_delete_object", "CLAS", "ZCL_OLD", nil), makeStep("sap_delete_object", "PROG", "ZREP_OLD", nil),
		{Name: "sap_delete_class_component", Summary: &StepSummary{Target: &Target{"CLASS", "ZCL_TGT"}}, Args: map[string]any{"name": "ZCL_TGT", "component": "OLD_M"}},
		makeStep("sap_write_source", "CLASS", "ZCL_TGT", map[string]any{"source": "CLASS zcl_tgt DEFINITION PUBLIC. INTERFACES zif_new. ENDCLASS."}),
		makeStep("sap_write_source", "INTF", "ZIF_NEW", nil),
		makeStep("sap_activate", "CLASS", "ZCL_ACT", nil),
	}
	want := []string{"ZIF_NEW", "ZCL_TGT", "ZCL_ACT", "ZREP_OLD", "ZCL_OLD", "ZCL_TGT", "ZIF_OLD", "ZTT_OLD", "ZTAB_OLD", "ZSTR_OLD", "ZDTEL_OLD", "ZDOM_OLD", "ZPKG_CHILD", "ZPKG_OLD"}
	res, err := OrderBatch(mixed)
	if err != nil || len(res.CycleWarnings) != 0 || !slices.Equal(stepNames(res.Steps), want) {
		t.Fatalf("mixed=%v want=%v warn=%v err=%v", stepNames(res.Steps), want, res.CycleWarnings, err)
	}
	rev := slices.Clone(mixed)
	slices.Reverse(rev)
	if r2, err := OrderBatch(rev); err != nil || !slices.Equal(stepNames(r2.Steps), want) {
		t.Fatalf("mixed reversed=%v want=%v", stepNames(r2.Steps), want)
	}

	// ExtractIntroducedSymbols (structure patch, DDIC table ignoring MANDT, ABAP method).
	if s := ExtractIntroducedSymbols(Step{Name: "sap_patch_structure", Args: map[string]any{"operations": []any{map[string]any{"component": map[string]any{"name": "BARCODES"}}}}}); !hasKey(s, "BARCODES") {
		t.Fatalf("patch_structure syms=%v", s)
	}
	if s := ExtractIntroducedSymbols(makeStep("sap_write_ddic", "TABL", "ZCFG", map[string]any{"tables": map[string]any{"DD03P": []map[string]any{{"FIELDNAME": "MANDT"}, {"FIELDNAME": "EXTRA_FLAG"}}}})); !hasKey(s, "EXTRA_FLAG") || hasKey(s, "MANDT") {
		t.Fatalf("ddic syms=%v", s)
	}
	if s := ExtractIntroducedSymbols(makeStep("sap_write_source", "CLASS", "ZCL_REPO", map[string]any{"source": "METHODS get_material_barcodes IMPORTING iv_matnr TYPE matnr."})); !hasKey(s, "GET_MATERIAL_BARCODES") {
		t.Fatalf("abap syms=%v", s)
	}

	// ProposalLabel, StoredLabel, DiffStatsFor, CleanDiffStats.
	if lbl, err := ProposalLabel(LabelInput{"  Add\t\nnew\x07method  ", "  Impl\r\nval  "}, nil); err != nil || lbl.Title != "Add new method" || lbl.Description != "Impl val" {
		t.Fatalf("ProposalLabel=%+v err=%v", lbl, err)
	}
	if _, err := ProposalLabel(LabelInput{Title: 123}, nil); err == nil {
		t.Fatal("non-string title accepted")
	}
	if _, err := ProposalLabel(LabelInput{Title: strings.Repeat("a", TitleMax+1)}, nil); err == nil {
		t.Fatal("overlong title accepted")
	}
	if _, err := ProposalLabel(LabelInput{Title: "Use SECRET123"}, func(s string) bool { return strings.Contains(s, "SECRET123") }); err == nil {
		t.Fatal("credential guard missed")
	}
	if st := StoredLabel(map[string]any{"title": "OK", "description": strings.Repeat("x", DescriptionMax+1)}); st.Title != "OK" || st.Description != "" {
		t.Fatalf("StoredLabel=%+v", st)
	}
	patch := "--- a/z.abap\n+++ b/z.abap\n@@ -1,2 +1,3 @@\n L1\n-OLD\n+NEW1\n+NEW2\n"
	if DiffStatsFor("sap_write_source", &DiffPreview{Diff: patch}) != (DiffStats{2, 1, "modified"}) ||
		DiffStatsFor("sap_create_class", &DiffPreview{Diff: patch}).Status != "added" ||
		DiffStatsFor("sap_delete_class", &DiffPreview{Diff: patch}).Status != "deleted" ||
		DiffStatsFor("sap_write_source", &DiffPreview{Creation: true, Blocks: []PreviewBlock{{patch}, {patch}}}) != (DiffStats{4, 2, "added"}) {
		t.Fatal("DiffStatsFor mismatch")
	}
	if _, ok := CleanDiffStats(&DiffStats{-1, 0, "modified"}); ok {
		t.Fatal("negative stats accepted")
	}
	if _, ok := CleanDiffStats(&DiffStats{1, 0, "unknown"}); ok {
		t.Fatal("unknown status accepted")
	}
}
