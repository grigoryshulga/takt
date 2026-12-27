package plan

import (
	"database/sql"
	"encoding/json"
	"math"
	"reflect"
	"slices"
	"strings"
	"testing"

	_ "modernc.org/sqlite"

	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/domain/publishorder"
	"sap-ade-sidecar/internal/operations/spec"
)

type M = map[string]any

const (
	digA  = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
	digB  = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
	etag1 = `"1111111111111111111111111111111111111111111111111111111111111111"`
	etag2 = `"2222222222222222222222222222222222222222222222222222222222222222"`
)

var expTP = TransportPolicy{Mode: TransportModeExplicit, RequestedTransport: "DEVK900101"}

func baseInput() CompileInput {
	return CompileInput{
		PrID: "pr-101", CommitOID: "commit-001", ContentHash: "content-hash-001", EffectiveTargetDigest: digA, ProfileID: "dev-profile-1", TargetEnv: spec.EnvDEV,
		Transport: TransportPolicy{Mode: TransportModeExplicit, RequestedTransport: "DEVK900101", ResolvedTransport: "DEVK900101", TransportDescription: "Feature batch"},
		BaseETags: map[string]string{"src/zcl_demo.clas.abap": etag1, "DOMA:ZSTATUS": etag2},
		Steps: []StepInput{
			{Operation: "sap_write_source", ObjectType: "CLASS", ObjectName: "ZCL_DEMO", Path: "src/zcl_demo.clas.abap", Arguments: M{"type": "CLASS", "name": "ZCL_DEMO", "source": "CLASS zcl_demo DEFINITION PUBLIC.\n  DATA lv_s TYPE zstatus.\nENDCLASS.", "meta": M{"zeta": 2, "alpha": 1, "tags": []any{"b", "a"}}}},
			{Operation: "sap_write_ddic", ObjectType: "DOMA", ObjectName: "ZSTATUS", Arguments: M{"type": "DOMA", "name": "ZSTATUS", "description": "Status domain"}},
		},
	}
}
func assertErrCode(t *testing.T, err error, code string) {
	t.Helper()
	if err == nil || !IsCode(err, code) {
		t.Fatalf("got %v, want PlanError(%q)", err, code)
	}
}
func mkStep(op, typ, name string, args M) StepInput {
	return StepInput{Operation: op, ObjectType: typ, ObjectName: name, Arguments: args}
}
func modIn(fn func(*CompileInput)) CompileInput { in := baseInput(); fn(&in); return in }
func ci(tp TransportPolicy, st ...StepInput) CompileInput {
	return CompileInput{ProfileID: "d", TargetEnv: spec.EnvDEV, Transport: tp, Steps: st}
}

func TestCompile_DeterminismSensitivityRejectionsAndSpecMetadata(t *testing.T) {
	t.Parallel()
	p1, err := Compile(baseInput())
	p2, err2 := Compile(CompileInput{
		PrID: " pr-101 ", CommitOID: "commit-001", ContentHash: "content-hash-001", EffectiveTargetDigest: " " + digA + " ", ProfileID: " dev-profile-1 ", TargetEnv: " dev ",
		Transport: TransportPolicy{Mode: "EXPLICIT", RequestedTransport: " devk900101 ", ResolvedTransport: "devk900101", TransportDescription: " Feature batch "},
		BaseETags: map[string]string{"doma:zstatus": etag2, "./src/zcl_demo.clas.abap": etag1},
		Steps: []StepInput{
			mkStep(" SAP_WRITE_DDIC ", "doma", " zstatus ", M{"description": "Status domain", "name": "ZSTATUS", "type": "DOMA"}),
			{Operation: "sap_write_source", ObjectType: "CLAS", ObjectName: "zcl_demo", Path: `src\zcl_demo.clas.abap`, Arguments: M{"meta": M{"tags": []any{"b", "a"}, "alpha": 1, "zeta": 2}, "source": "CLASS zcl_demo DEFINITION PUBLIC.\n  DATA lv_s TYPE zstatus.\nENDCLASS.", "name": "ZCL_DEMO", "type": "CLASS"}},
		},
	})
	j1, _ := p1.CanonicalJSON()
	j2, _ := p2.CanonicalJSON()
	pa, _ := Compile(ci(TransportPolicy{Mode: TransportModeCreateNew}, StepInput{Operation: "sap_create_transport"}))
	pb, _ := Compile(ci(TransportPolicy{Mode: TransportModeCreateNew}, StepInput{Operation: "sap_create_transport", Arguments: M{}}))
	if err != nil || err2 != nil || !canonical.IsValidHex64(p1.PlanID()) || p1.VerifyIntegrity() != nil || p1.PlanID() != p2.PlanID() || j1 != j2 || pa.PlanID() != pb.PlanID() {
		t.Fatalf("baseline/norm failed: %v %v", err, err2)
	}
	actStep := mkStep("sap_activate", "CLASS", "ZCL_DEMO", nil)
	for i, fn := range []func(*CompileInput){
		func(in *CompileInput) { in.PrID = "pr-102" }, func(in *CompileInput) { in.CommitOID = "c2" }, func(in *CompileInput) { in.ContentHash = "h2" }, func(in *CompileInput) { in.EffectiveTargetDigest = digB },
		func(in *CompileInput) { in.ProfileID = "dev-2" }, func(in *CompileInput) {
			in.Transport.RequestedTransport, in.Transport.ResolvedTransport = "DEVK900999", "DEVK900999"
		},
		func(in *CompileInput) {
			in.Transport = TransportPolicy{Mode: TransportModeCreateNew, TransportDescription: "Feature batch"}
		}, func(in *CompileInput) { in.Transport.TransportDescription = "Other" }, func(in *CompileInput) { in.Transport.AllowLocalTmp = true },
		func(in *CompileInput) { in.BaseETags["src/zcl_demo.clas.abap"] = etag2 }, func(in *CompileInput) { in.BaseETags["REPORT:ZEXTRA"] = etag1 }, func(in *CompileInput) { in.Steps[0].ExpectedBaseETag = "new" },
		func(in *CompileInput) { in.Steps[0].Operation = "sap_write_class_blocks" }, func(in *CompileInput) { in.Steps[0].ObjectName = "ZCL_V2" }, func(in *CompileInput) { in.Steps[0].Path = "src/alt/zcl_demo.clas.abap" },
		func(in *CompileInput) { in.Steps[0].Arguments["source"] = "CLASS zcl_demo DEFINITION. ENDCLASS." }, func(in *CompileInput) { in.Steps[0].Arguments["meta"].(M)["tags"] = []any{"a", "b"} }, func(in *CompileInput) { in.Steps = append(in.Steps, actStep) },
	} {
		if got, err := Compile(modIn(fn)); err != nil || got.PlanID() == p1.PlanID() {
			t.Fatalf("sensitivity[%d]: %v", i, err)
		}
	}
	cp := p1
	cp.w.TargetEnv = spec.EnvTEST
	pDep1, _ := Compile(ci(expTP, StepInput{Operation: "sap_write_source", ObjectType: "CLASS", ObjectName: "ZCL_A", DependsOn: []string{"CLASS:ZCL_B"}}, mkStep("sap_write_source", "CLASS", "ZCL_B", nil)))
	pDep2, _ := Compile(ci(expTP, mkStep("sap_write_source", "CLASS", "ZCL_A", nil), StepInput{Operation: "sap_write_source", ObjectType: "CLASS", ObjectName: "ZCL_B", DependsOn: []string{"CLASS:ZCL_A"}}))
	if altID, _ := computePlanID(cp); altID == p1.PlanID() || pDep1.PlanID() == pDep2.PlanID() {
		t.Fatal("TargetEnv/DependsOn sensitivity failed")
	}
	for _, tc := range []struct {
		code string
		ops  []string
	}{{ErrCodeUnknownOperation, []string{"", "   ", "sap_does_not_exist"}}, {ErrCodeOperationNotAllowed, []string{"sap_read_source", "sap_table_data", "sap_search", "sap_preview_write", "sap_pr_commit", "sap_code_execute", "sap_run_unit_tests", "sap_atc_check"}}} {
		for _, op := range tc.ops {
			_, err := Compile(modIn(func(in *CompileInput) { in.Steps = []StepInput{mkStep(op, "CLASS", "ZCL_X", nil)} }))
			assertErrCode(t, err, tc.code)
		}
	}
	localTP := TransportPolicy{Mode: TransportModeLocalOnly, AllowLocalTmp: true}
	tooMany := slices.Repeat([]StepInput{mkStep("sap_write_source", "REPORT", "ZREP", nil)}, publishorder.MaxSteps+1)
	cycPair := []StepInput{{Operation: "sap_write_source", ObjectType: "CLASS", ObjectName: "ZCL_A", DependsOnIndices: []int{1}}, {Operation: "sap_write_source", ObjectType: "CLASS", ObjectName: "ZCL_B", DependsOnIndices: []int{0}}}
	badETags, badArgStep, partStep, newTRStep := map[string]string{"CLAS:zcl_demo": etag1, "CLASS:ZCL_DEMO": etag2}, []StepInput{mkStep("sap_write_source", "CLASS", "ZCL_X", M{"bad": math.NaN()})}, mkStep("sap_write_class_part", "CLASS", "ZCL_X", M{"part": "testclasses"}), StepInput{Operation: "sap_create_transport"}
	for _, tc := range []struct {
		code string
		fn   func(*CompileInput)
	}{
		{ErrCodeTargetEnvForbidden, func(in *CompileInput) { in.TargetEnv = spec.EnvDevData }}, {ErrCodeTargetEnvForbidden, func(in *CompileInput) { in.TargetEnv = spec.EnvPRD }}, {ErrCodeTargetEnvForbidden, func(in *CompileInput) { in.TargetEnv = spec.EnvTEST }},
		{ErrCodeInvalidTargetEnv, func(in *CompileInput) { in.TargetEnv = "" }}, {ErrCodeInvalidTargetEnv, func(in *CompileInput) { in.TargetEnv = "STAGE" }}, {ErrCodeInvalidInput, func(in *CompileInput) { in.ProfileID = " " }},
		{ErrCodeInvalidInput, func(in *CompileInput) { in.EffectiveTargetDigest = "bad" }}, {ErrCodeEmptySteps, func(in *CompileInput) { in.Steps = nil }}, {ErrCodeTooManySteps, func(in *CompileInput) { in.Steps = tooMany }},
		{ErrCodeInvalidTransport, func(in *CompileInput) { in.Transport = TransportPolicy{Mode: "magic"} }}, {ErrCodeInvalidTransport, func(in *CompileInput) { in.Transport = TransportPolicy{Mode: TransportModeExplicit} }},
		{ErrCodeInvalidTransport, func(in *CompileInput) {
			in.Transport = TransportPolicy{Mode: TransportModeExplicit, RequestedTransport: "DEVK900101", ResolvedTransport: "DEVK900202"}
		}},
		{ErrCodeInvalidTransport, func(in *CompileInput) {
			in.Transport = TransportPolicy{Mode: TransportModeLocalOnly, RequestedTransport: "DEVK900101"}
		}},
		{ErrCodeTransportRequired, func(in *CompileInput) { in.Transport, in.Steps = localTP, []StepInput{partStep} }}, {ErrCodeTransportRequired, func(in *CompileInput) { in.Transport, in.Steps = localTP, []StepInput{newTRStep} }},
		{ErrCodeConflictingBaseETag, func(in *CompileInput) { in.BaseETags = badETags }}, {ErrCodeInvalidArguments, func(in *CompileInput) { in.Steps = badArgStep }}, {ErrCodeInvalidStep, func(in *CompileInput) { in.Steps = []StepInput{{Operation: "sap_write_source"}} }},
		{ErrCodeInvalidDependency, func(in *CompileInput) { in.Steps[0].DependsOnIndices = []int{99} }}, {ErrCodeDependencyCycle, func(in *CompileInput) { in.Steps[0].DependsOnIndices = []int{0} }},
		{ErrCodeDependencyCycle, func(in *CompileInput) { in.Steps[0].DependsOn = []string{"CLASS:ZCL_DEMO"} }}, {ErrCodeDependencyCycle, func(in *CompileInput) { in.Steps = cycPair }},
	} {
		_, err := Compile(modIn(tc.fn))
		assertErrCode(t, err, tc.code)
	}
	specStep := map[string]StepInput{
		"sap_create_transport": newTRStep, "sap_create_transport_task": mkStep("sap_create_transport_task", "", "", M{"transport": "DEVK900101"}), "sap_update_transport_description": mkStep("sap_update_transport_description", "", "", M{"transport": "DEVK900101", "description": "U"}),
		"sap_create_package": mkStep("sap_create_package", "", "", M{"packageName": "ZPKG_T"}), "sap_create_function_group": mkStep("sap_create_function_group", "", "", M{"functionGroup": "ZFG_T"}), "sap_create_function_module": mkStep("sap_create_function_module", "", "", M{"functionName": "Z_FM_T", "functionGroup": "ZFG_T"}),
		"sap_write_ddic": mkStep("sap_write_ddic", "DOMA", "ZDOM_T", nil), "sap_delete_ddic": mkStep("sap_delete_ddic", "DOMA", "ZDOM_T", nil), "sap_patch_structure": mkStep("sap_patch_structure", "", "", M{"name": "ZSTR_T"}),
		"sap_create_interface_component": mkStep("sap_create_interface_component", "", "", M{"name": "ZIF_T", "component": "DO_WORK"}), "sap_write_class_part": mkStep("sap_write_class_part", "", "", M{"name": "ZCL_T", "part": "locals_def"}),
		"sap_revert_source": mkStep("sap_revert_source", "", "", M{"name": "Z_FM_T"}), "sap_delete_editor_buffer": mkStep("sap_delete_editor_buffer", "", "", M{"name": "Z_FM_T"}), "sap_install_bridge": mkStep("sap_install_bridge", "", "", M{"functionGroup": "ZFG_B"}),
	}
	unverif := 0
	for _, op := range spec.Registry().AllSAPMutations() {
		si, ok := specStep[op.Name]
		if !ok {
			si = mkStep(op.Name, "CLASS", "ZCL_TEST", nil)
		}
		p, err := Compile(ci(expTP, si))
		st, _ := p.StepAt(0)
		wantV, wantR := op.Verifiability == spec.VerifiabilityVerifiable, func() string { r, _ := op.UnverifiableDiagnosticReason(); return r }()
		if err != nil || st.Operation() != op.Name || st.PolicyCategory() != op.PolicyCategory || st.CTSPolicy() != op.CTSPolicy || st.Verifiable() != wantV || st.Verifiability() != op.Verifiability || st.UnverifiableReason() != wantR || p.HasUnverifiableSteps() != !wantV {
			t.Fatalf("spec %s: err=%v", op.Name, err)
		}
		if !wantV {
			unverif++
		}
	}
	if unverif != len(spec.Unverifiable()) {
		t.Fatalf("unverif=%d want %d", unverif, len(spec.Unverifiable()))
	}
}

func TestCompile_OrderingCyclesDeletesETagsIntegrityAndSchema(t *testing.T) {
	t.Parallel()
	p, err := Compile(ci(TransportPolicy{Mode: TransportModeCreateNew},
		mkStep("sap_delete_object", "REPORT", "ZOLD_REP", nil), mkStep("sap_activate", "CLASS", "ZCL_IMPL", nil),
		mkStep("sap_write_class_part", "CLASS", "ZCL_IMPL", M{"name": "ZCL_IMPL", "part": "testclasses"}), mkStep("sap_write_class_part", "CLASS", "ZCL_IMPL", M{"name": "ZCL_IMPL", "part": "locals_def"}),
		mkStep("sap_write_source", "CLASS", "ZCL_IMPL", M{"type": "CLASS", "name": "ZCL_IMPL", "source": "CLASS zcl_impl DEFINITION PUBLIC.\n  INTERFACES zif_api.\n  DATA ls_item TYPE zitem_s.\nENDCLASS."}),
		mkStep("sap_write_source", "INTERFACE", "ZIF_API", M{"type": "INTERFACE", "name": "ZIF_API", "source": "INTERFACE zif_api PUBLIC.\n  TYPES ty_status TYPE zstatus_de.\nENDINTERFACE."}),
		mkStep("sap_write_ddic", "STRUCTURE", "ZITEM_S", M{"type": "STRUCTURE", "name": "ZITEM_S", "components": []any{M{"name": "STATUS", "rollname": "ZSTATUS_DE"}}}),
		mkStep("sap_write_ddic", "DTEL", "ZSTATUS_DE", M{"type": "DTEL", "name": "ZSTATUS_DE", "tables": M{"DD04V": M{"domname": "ZSTATUS_DOM"}}}),
		mkStep("sap_write_ddic", "DOMA", "ZSTATUS_DOM", M{"type": "DOMA", "name": "ZSTATUS_DOM"}), mkStep("sap_create_package", "", "", M{"packageName": "ZPKG_CHILD", "superPackage": "ZPKG_ROOT"}),
		mkStep("sap_create_package", "", "", M{"packageName": "ZPKG_ROOT"}), StepInput{Operation: "sap_create_transport"}))
	want := []string{"sap_create_transport|TRKORR:$NEW_TRANSPORT", "sap_create_package|DEVC:ZPKG_ROOT", "sap_create_package|DEVC:ZPKG_CHILD", "sap_write_ddic|DOMA:ZSTATUS_DOM", "sap_write_ddic|DTEL:ZSTATUS_DE", "sap_write_ddic|STRUCTURE:ZITEM_S", "sap_write_source|INTERFACE:ZIF_API", "sap_write_source|CLASS:ZCL_IMPL", "sap_write_class_part|CLASS:ZCL_IMPL", "sap_write_class_part|CLASS:ZCL_IMPL", "sap_activate|CLASS:ZCL_IMPL", "sap_delete_object|REPORT:ZOLD_REP"}
	if err != nil || len(p.CycleWarnings()) != 0 || p.Steps()[8].Arguments()["part"] != "locals_def" || p.Steps()[9].Arguments()["part"] != "testclasses" {
		t.Fatalf("multi-tier: err=%v cycles=%v", err, p.CycleWarnings())
	}
	for i, w := range want {
		if gs := p.Steps()[i]; gs.Operation()+"|"+gs.ObjectKey() != w {
			t.Fatalf("step[%d]=%s|%s want %s", i, gs.Operation(), gs.ObjectKey(), w)
		}
	}
	if ps, err := Compile(ci(expTP, mkStep("sap_write_source", "CLASS", "ZCL_CONSUMER", M{"source": "METHOD run. DATA(x) = ls-zcustom_barcode. ENDMETHOD."}), mkStep("sap_patch_structure", "", "", M{"name": "ZDOC_ITEM_S", "operations": []any{M{"op": "add", "component": M{"name": "ZCUSTOM_BARCODE", "type": "CHAR20"}}}}))); err != nil || ps.Steps()[0].ObjectKey() != "STRUCTURE:ZDOC_ITEM_S" {
		t.Fatalf("patch structure: %v", err)
	}
	if pc, err := Compile(ci(expTP, mkStep("sap_write_source", "CLASS", "ZCL_BETA", M{"source": "CLASS zcl_beta DEFINITION PUBLIC. DATA lo TYPE REF TO zcl_alpha. ENDCLASS."}), mkStep("sap_write_source", "CLASS", "ZCL_ALPHA", M{"source": "CLASS zcl_alpha DEFINITION PUBLIC. DATA lo TYPE REF TO zcl_beta. ENDCLASS."}))); err != nil || pc.Steps()[0].ObjectName() != "ZCL_ALPHA" || len(pc.CycleWarnings()) != 1 || !slices.Equal(pc.CycleWarnings()[0], []string{"CLASS:ZCL_ALPHA", "CLASS:ZCL_BETA"}) {
		t.Fatalf("cycle tie-break: %v", err)
	}
	pnIn := ci(expTP, mkStep("sap_write_source", "CLAS", "/myns/cl_foo", nil), mkStep("sap_write_source", "CLASS", "/MYNS/CL_FOO", M{"method": "DO_THING"}), StepInput{Operation: "sap_write_class_part", ObjectType: "CLASS", ObjectName: "/MYNS/CL_FOO", Path: "src/#myns#cl_foo.clas.locals_def.abap", Arguments: M{"part": "locals_def"}}, mkStep("sap_write_class_part", "CLASS", "/MYNS/CL_FOO", M{"part": "testclasses"}))
	pnIn.BaseETags = map[string]string{"clas:/myns/cl_foo": etag1, "src/#myns#cl_foo.clas.locals_def.abap": etag2}
	if pn, err := Compile(pnIn); err != nil || pn.Steps()[0].ExpectedBaseETag() != etag1 || pn.Steps()[1].ExpectedBaseETag() != "" || pn.Steps()[2].ExpectedBaseETag() != etag2 || pn.Steps()[3].ExpectedBaseETag() != "" {
		t.Fatalf("namespaced ETags: %v", err)
	}
	in := baseInput()
	bp, _ := Compile(in)
	origID, origJSON := bp.PlanID(), func() string { j, _ := bp.CanonicalJSON(); return j }()
	var zero PublicationPlan
	assertErrCode(t, zero.VerifyIntegrity(), ErrCodeIntegrityFailed)
	raw, _ := json.Marshal(bp)
	loaded, errL := UnmarshalVerified(raw)
	_, errT := UnmarshalVerified([]byte(strings.Replace(string(raw), "DEVK900101", "DEVK900999", 1)))
	_, errE := UnmarshalVerified([]byte(strings.Replace(string(raw), `"schemaVersion":1`, `"schemaVersion":1,"evil":1`, 1)))
	if errL != nil || loaded.PlanID() != origID || !IsCode(errT, ErrCodeIntegrityFailed) || !IsCode(errE, ErrCodeInvalidInput) {
		t.Fatalf("json verify: %v %v %v", errL, errT, errE)
	}
	for _, tamper := range []func(*PublicationPlan){
		func(c *PublicationPlan) { c.w.PlanID = digB }, func(c *PublicationPlan) { c.w.SchemaVersion = 99 }, func(c *PublicationPlan) { c.w.TargetEnv = spec.EnvPRD }, func(c *PublicationPlan) { c.w.Transport.ResolvedTransport = "DEVK999999" },
		func(c *PublicationPlan) { c.steps[0].w.Operation = "sap_delete_object" }, func(c *PublicationPlan) { c.steps[0].w.Verifiable = false }, func(c *PublicationPlan) { c.steps[0], c.steps[1] = c.steps[1], c.steps[0] }, func(c *PublicationPlan) { c.steps[1].w.DependsOnIndices = nil },
	} {
		cp := bp
		cp.steps, cp.w.BaseETags = bp.Steps(), bp.BaseETags()
		tamper(&cp)
		assertErrCode(t, cp.VerifyIntegrity(), ErrCodeIntegrityFailed)
	}
	in.BaseETags["src/zcl_demo.clas.abap"], in.Steps[0].Arguments["meta"].(M)["tags"].([]any)[0] = "mutated", "MUTATED"
	bp.BaseETags()["DOMA:ZSTATUS"] = "hijacked"
	s1, _ := bp.StepAt(1)
	s1.DependsOnIndices()[0], s1.Arguments()["meta"].(M)["tags"].([]any)[0] = 999, "HIJACKED"
	if afterJSON, _ := bp.CanonicalJSON(); bp.MatchesTargetDigest(" "+digA+" ") != nil || !IsCode(bp.MatchesTargetDigest(digB), ErrCodeTargetDigestMismatch) || bp.MatchesPlanID(origID) != nil || !IsCode(bp.MatchesPlanID(digB), ErrCodePlanIDMismatch) || afterJSON != origJSON || !reflect.DeepEqual(s1.Arguments()["meta"].(M)["tags"], []any{"b", "a"}) {
		t.Fatal("Matches* or mutation isolation failed")
	}
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatalf("sql.Open: %v", err)
	}
	defer func() { _ = db.Close() }()
	const ins = `INSERT INTO publication_plans (plan_id, schema_version, pr_id, commit_oid, content_hash, effective_target_digest, profile_id, target_env, transport_mode, requested_transport, resolved_transport, step_count, has_unverifiable_steps, plan_json, created_at) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, '2026-12-25T00:00:00Z')`
	_, eDDL := db.Exec(`PRAGMA foreign_keys = ON;` + PublicationPlansSchemaSQL)
	_, eOK := db.Exec(ins, bp.PlanID(), bp.PrID(), bp.CommitOID(), bp.ContentHash(), bp.EffectiveTargetDigest(), bp.ProfileID(), string(bp.TargetEnv()), string(bp.TransportPolicy().Mode), bp.TransportPolicy().RequestedTransport, bp.TransportPolicy().ResolvedTransport, bp.StepCount(), string(raw))
	_, eBad := db.Exec(ins, "bad", "p", "c", "h", "", "prof", "PRD", "explicit", "DEVK900101", "", 1, "{}")
	if eDDL != nil || eOK != nil || eBad == nil {
		t.Fatalf("SQLite schema: ddl=%v ok=%v bad=%v", eDDL, eOK, eBad)
	}
}

func TestVerifyPRCompleteness_InlineWriteSourceClassParts(t *testing.T) {
	t.Parallel()
	stepRaw, err := json.Marshal(M{
		"tool": "sap_write_source",
		"args": M{
			"type": "CLAS", "name": "ZCL_316", "expectedEtag": "new",
			"source":     "CLASS zcl_316 DEFINITION PUBLIC.\nENDCLASS.\nCLASS zcl_316 IMPLEMENTATION.\nENDCLASS.\n",
			"classParts": M{"testclasses": []string{"CLASS ltc DEFINITION FOR TESTING.", "ENDCLASS."}},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	parsed, err := ParseRawStepChecked(stepRaw, 0)
	if err != nil {
		t.Fatal(err)
	}
	prCovered := PRInput{
		Commits: []CommitInput{{
			OID: "c1",
			AfterFiles: map[string]string{
				"src/zcl_316.clas.abap":             "sha-main",
				"src/zcl_316.clas.testclasses.abap": "sha-ccau",
			},
			Steps: []json.RawMessage{stepRaw},
		}},
	}
	if issues := VerifyPRCompleteness(prCovered, []RawStep{parsed}); len(issues) != 0 {
		t.Fatalf("expected inline classParts.testclasses to satisfy completeness, got %+v", issues)
	}
	prUnlistedPart := PRInput{
		Commits: []CommitInput{{
			OID: "c1",
			AfterFiles: map[string]string{
				"src/zcl_316.clas.abap":             "sha-main",
				"src/zcl_316.clas.testclasses.abap": "sha-ccau",
				"src/zcl_316.clas.locals_def.abap":  "sha-ccdef",
			},
			Steps: []json.RawMessage{stepRaw},
		}},
	}
	issues := VerifyPRCompleteness(prUnlistedPart, []RawStep{parsed})
	if len(issues) != 1 || issues[0].Path != "src/zcl_316.clas.locals_def.abap" || issues[0].Reason != "missing_from_merge_plan" {
		t.Fatalf("expected unlisted locals_def to fail completeness, got %+v", issues)
	}
}
