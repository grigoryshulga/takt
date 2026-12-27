package policy

import (
	"errors"
	"strings"
	"testing"
)

func assertDeniedCode(t *testing.T, err error, code string, env Environment, cap Capability) {
	t.Helper()
	var pde *PolicyDeniedError
	if !errors.As(err, &pde) || pde.SAPCode != code || (env != "" && pde.Env != env) || (cap != "" && pde.Capability != cap) || pde.MutationMayHaveOccurred {
		t.Fatalf("got err=%v want code=%s env=%s cap=%s", err, code, env, cap)
	}
}

func TestResolveNormalizeAndUnknownFailClosed(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		p    *ProfileInfo
		want Environment
	}{
		{nil, EnvUnknown}, {&ProfileInfo{}, EnvUnknown}, {&ProfileInfo{System: "ERP", Client: "100"}, EnvUnknown},
		{&ProfileInfo{System: "X01", Label: "Main System"}, EnvUnknown},
		{&ProfileInfo{System: "DEV", Env: "STAGING"}, EnvUnknown}, {&ProfileInfo{System: "DEV", Env: "UNKNOWN"}, EnvUnknown},
		{&ProfileInfo{System: "DEV", Environment: "FOO"}, EnvUnknown}, {&ProfileInfo{System: "DEV", Tier: "CUSTOM"}, EnvUnknown},
		{&ProfileInfo{System: "erp-dev-100", Label: "Development"}, EnvDEV}, {&ProfileInfo{System: "S4D"}, EnvDEV}, {&ProfileInfo{System: "D01"}, EnvDEV},
		{&ProfileInfo{System: "S4Q", Label: "QA Stand"}, EnvTEST}, {&ProfileInfo{System: "erp-prd-100", Label: "Production"}, EnvPRD},
		{&ProfileInfo{System: "X01", Env: "PRD"}, EnvPRD}, {&ProfileInfo{System: "X01", Environment: "qas"}, EnvTEST},
		{&ProfileInfo{System: "X01", Env: "TEST"}, EnvTEST}, {&ProfileInfo{System: "X01", Tier: "DEV"}, EnvDEV},
		{&ProfileInfo{System: "S4P", Label: "Боевой SAP"}, EnvPRD}, {&ProfileInfo{System: "S4T", Label: "тест контур"}, EnvTEST},
		{&ProfileInfo{System: "X01", Label: "Контур разработка"}, EnvDEV},
		{&ProfileInfo{System: "X01", Env: "DEV_DATA"}, EnvDevData}, {&ProfileInfo{System: "X01", Environment: "dev_data"}, EnvDevData},
		{&ProfileInfo{System: "X01", Tier: "DEV_DATA"}, EnvDevData}, {&ProfileInfo{System: "X01", Label: "ERP DEV-D"}, EnvDevData},
		{&ProfileInfo{System: "X01", Env: "SAND"}, EnvSAND}, {&ProfileInfo{System: "X01", Environment: "sandbox"}, EnvSAND},
		{&ProfileInfo{System: "X01", Tier: "SBX"}, EnvSAND}, {&ProfileInfo{System: "X01", Label: "ERP Sandbox"}, EnvSAND},
		{&ProfileInfo{System: "X01", Label: "Песочница SAP"}, EnvSAND},
	} {
		if got := ResolveSapEnvironment(tc.p); got != tc.want {
			t.Errorf("Resolve(%+v)=%q want %q", tc.p, got, tc.want)
		}
	}
	for _, tc := range []struct {
		in   string
		want Environment
		ok   bool
	}{
		{"DEV", EnvDEV, true}, {" dev ", EnvDEV, true}, {"TEST", EnvTEST, true}, {"qas", EnvTEST, true},
		{"PRD", EnvPRD, true}, {"prod", EnvPRD, true}, {" dev_data ", EnvDevData, true},
		{"SAND", EnvSAND, true}, {" sandbox ", EnvSAND, true}, {"sbx", EnvSAND, true},
		{"STAGE", "", false}, {"UNKNOWN", "", false}, {"", "", false},
	} {
		if got, ok := NormalizeEnvironment(tc.in); got != tc.want || ok != tc.ok {
			t.Errorf("Normalize(%q)=(%q,%v) want (%q,%v)", tc.in, got, ok, tc.want, tc.ok)
		}
	}
	if IsValidEnvironment(string(EnvUnknown)) || IsWriteAllowedOnEnv(EnvUnknown) || IsWriteAllowedOnEnv("") || AccessModeForEnv(EnvUnknown) != "restricted" {
		t.Fatal("UNKNOWN env invariants failed")
	}
	def := DefaultEnvPolicy()
	for _, inp := range []EvalInput{
		{Operation: "sap_write_source"}, {Operation: "sap_read_source", Profile: &ProfileInfo{System: "ERP"}},
		{Operation: "sap_write_source", Profile: &ProfileInfo{System: "ERP"}, DryRun: true},
		{Env: EnvUnknown, Operation: "sap_read_source", Profile: &ProfileInfo{System: "DEV"}},
		{Env: "STAGING", Operation: "sap_write_source", Profile: &ProfileInfo{System: "DEV"}},
	} {
		ev := EvaluateEnvPolicy(def, inp)
		if ev.Env != EnvUnknown || ev.Decision != DecisionDeny || ev.WriteDecision != DecisionDeny {
			t.Fatalf("expected UNKNOWN deny, got %+v", ev)
		}
		assertDeniedCode(t, AssertEnvPolicyAllowed(ev, AssertOptions{AllowConfirm: true}), CodeLandscapeEnvUnknown, EnvUnknown, "")
	}
	for _, env := range []Environment{"", EnvUnknown, "STAGING"} {
		assertDeniedCode(t, AssertLandscapeWriteAllowed(env, "sap_write_source"), CodeLandscapeEnvUnknown, EnvUnknown, "")
		assertDeniedCode(t, AssertLandscapeReadAllowed(env, FullReadCapabilities(), "sap_list_dumps"), CodeLandscapeEnvUnknown, EnvUnknown, "")
	}
}

func TestCategoriesEvaluateAndSandboxInvariant(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		op      string
		dry, wr bool
		wantCat Category
	}{
		{"sap_write_source", false, false, CategoryWrite}, {"sap_write_source", true, false, CategoryDryRun},
		{"sap_preview_write", false, false, CategoryDryRun}, {"sap_delete_object", false, false, CategoryDestructive},
		{"sap_delete_editor_buffer", false, false, CategoryDestructive}, {"sap_request_transport", false, false, CategoryCTS},
		{"sap_checkout", false, false, CategoryLocal}, {"sap_format", false, true, CategoryLocal},
		{"sap_format", false, false, CategoryRead}, {"sap_read_source", false, false, CategoryRead},
	} {
		if got := OperationPolicyCategory(tc.op, CategoryOptions{tc.dry, tc.wr}); got != tc.wantCat {
			t.Errorf("Category(%s)=%q want %q", tc.op, got, tc.wantCat)
		}
	}
	def := DefaultEnvPolicy()
	for _, tc := range []struct {
		inp  EvalInput
		want Decision
	}{
		{EvalInput{Env: EnvDEV, Operation: "sap_write_source"}, DecisionConfirm},
		{EvalInput{Env: EnvTEST, Operation: "sap_delete_object"}, DecisionDeny},
		{EvalInput{Env: "QAS", Operation: "sap_delete_object"}, DecisionDeny},
		{EvalInput{Env: EnvPRD, Operation: "sap_write_source"}, DecisionDeny},
		{EvalInput{Env: EnvPRD, Operation: "sap_write_source", DryRun: true}, DecisionAllow},
	} {
		if got := EvaluateEnvPolicy(def, tc.inp).Decision; got != tc.want {
			t.Errorf("Eval(%+v)=%q want %q", tc.inp, got, tc.want)
		}
	}
	assertDeniedCode(t, AssertEnvPolicyAllowed(EvaluateEnvPolicy(def, EvalInput{Env: EnvPRD, Operation: "sap_write_source"}), AssertOptions{AllowConfirm: true}), "ENV_POLICY_DENIED", EnvPRD, "")
	devEv := EvaluateEnvPolicy(def, EvalInput{Env: EnvDEV, Operation: "sap_write_source"})
	if err := AssertEnvPolicyAllowed(devEv, AssertOptions{AllowConfirm: true}); err != nil {
		t.Fatalf("DEV confirm allow failed: %v", err)
	}
	assertDeniedCode(t, AssertEnvPolicyAllowed(devEv, AssertOptions{}), "ENV_POLICY_CONFIRM_REQUIRED", EnvDEV, "")

	for _, op := range []string{"sap_execute_function_module", "sap_call_abap"} {
		if !IsSandboxExecuteOperation(op) ||
			EvaluateEnvPolicy(def, EvalInput{Env: EnvDEV, Operation: op}).Decision != DecisionAllow ||
			EvaluateEnvPolicy(def, EvalInput{Env: EnvSAND, Operation: op}).Decision != DecisionAllow ||
			EvaluateEnvPolicy(def, EvalInput{Env: EnvTEST, Operation: op}).Decision != DecisionDeny ||
			EvaluateEnvPolicy(def, EvalInput{Env: EnvPRD, Operation: op}).Decision != DecisionDeny ||
			EvaluateEnvPolicy(def, EvalInput{Env: EnvPRD, Operation: op, DryRun: true}).Decision != DecisionDeny {
			t.Fatalf("sandbox invariant failed for %s", op)
		}
	}
}

func TestLandscapeAndDevDataHardInvariants(t *testing.T) {
	t.Parallel()
	defCaps := DefaultPRDCapabilities()
	if !defCaps.ST22Dumps || !defCaps.STMSStatus || defCaps.SE16Read || defCaps.ReadSource {
		t.Fatalf("DefaultPRDCapabilities=%+v", defCaps)
	}
	if err := AssertLandscapeWriteAllowed(EnvDEV, "sap_write_source"); err != nil {
		t.Fatalf("DEV write denied: %v", err)
	}
	for _, env := range []Environment{EnvTEST, EnvPRD, "QAS", "PROD", EnvDevData} {
		assertDeniedCode(t, AssertLandscapeWriteAllowed(env, "sap_write_source"), CodeLandscapeWriteForbidden, "", "")
	}
	for _, tool := range []string{"sap_list_dumps", "sap_table_data", "sap_read_source", "sap_transport_import_history"} {
		if AssertLandscapeReadAllowed(EnvDEV, EnvCapabilities{}, tool) != nil || AssertLandscapeReadAllowed(EnvTEST, EnvCapabilities{}, tool) != nil {
			t.Fatalf("DEV/TEST read %s failed", tool)
		}
	}
	for _, tool := range []string{"sap_list_dumps", "sap_read_dump", "sap.dumps.list", "sap_transport_import_history", "sap.transport.importHistory"} {
		if err := AssertLandscapeReadAllowed(EnvPRD, defCaps, tool); err != nil {
			t.Fatalf("PRD allowed %s failed: %v", tool, err)
		}
	}
	for _, tc := range []struct {
		tool string
		cap  Capability
	}{
		{"sap_table_data", CapSE16Read}, {"sap.table.data", CapSE16Read}, {"sap_read_source", CapReadSource},
		{"sap.compare", CapReadSource}, {"sap.navigation.resolve", CapReadSource}, {"sap.navigation.typeMetadata", CapReadSource},
		{"sap.locks.status", CapReadSource}, {"sap.compare.envs", CapReadSource}, {"sap.hover.decode", CapReadSource},
		{"sap.unit.run", CapReadSource}, {"sap_run_unit_tests", CapReadSource}, {"sap.descriptions.read", CapReadSource},
	} {
		if CapabilityForTool(tc.tool) != tc.cap {
			t.Fatalf("CapabilityForTool(%s) mismatch", tc.tool)
		}
		assertDeniedCode(t, AssertLandscapeReadAllowed(EnvPRD, defCaps, tc.tool), CodeLandscapeCapDenied, EnvPRD, tc.cap)
	}
	withRS := defCaps
	withRS.ReadSource = true
	if AssertLandscapeReadAllowed(EnvPRD, withRS, "sap.navigation.resolve") != nil || AssertLandscapeReadAllowed(EnvPRD, withRS, "sap_run_unit_tests") != nil {
		t.Fatal("PRD readSource=true failed")
	}
	withSE16 := defCaps
	withSE16.SE16Read = true
	if AssertLandscapeReadAllowed(EnvPRD, withSE16, "sap_table_data") != nil || AssertLandscapeReadAllowed(EnvPRD, withSE16, "sap_read_source") == nil {
		t.Fatal("PRD se16Read=true check failed")
	}
	if missing := NewLandscapeEnvNotConfiguredError("erp", EnvTEST); missing.SAPCode != CodeLandscapeEnvMissing || missing.Env != EnvTEST {
		t.Fatalf("missing=%+v", missing)
	}

	ddCaps := DefaultDevDataCapabilities()
	if !IsValidEnvironment(string(EnvDevData)) || IsWriteAllowedOnEnv(EnvDevData) || AccessModeForEnv(EnvDevData) != "read-only" ||
		IsSTMSEnvironment(EnvDevData) || len(STMSEnvironments) != 3 || !ddCaps.ST22Dumps || !ddCaps.SE16Read || !ddCaps.ReadSource || ddCaps.STMSStatus {
		t.Fatal("DEV_DATA basic invariants failed")
	}
	def := DefaultEnvPolicy()
	for _, op := range strings.Fields("sap_table_data sap_dataset_fetch sap_list_dumps sap_read_dump sap_read_source sap_search sap_table_definition sap_object_status sap_where_used sap_atc_variants sap_atc_check sap_format") {
		if ev := EvaluateEnvPolicy(def, EvalInput{Env: EnvDevData, Operation: op}); ev.Decision != DecisionAllow || AssertLandscapeReadAllowed(EnvDevData, ddCaps, op) != nil {
			t.Errorf("DEV_DATA read %s failed: %+v", op, ev)
		}
	}
	for _, p := range []string{"sap_connection_info", "sap_system_info", "system_info", "sap_bridge_status"} {
		if err := AssertLandscapeReadAllowed(EnvDevData, ddCaps, p); err != nil {
			t.Errorf("DEV_DATA probe %s failed: %v", p, err)
		}
	}
	for _, stms := range []string{"sap_transport_import_history", "transport_import_history", "sap.transport.importHistory", "sap_inspect_transport", "sap_search_transports"} {
		assertDeniedCode(t, AssertLandscapeReadAllowed(EnvDevData, ddCaps, stms), CodeLandscapeCapDenied, EnvDevData, CapSTMSStatus)
	}
	for _, op := range strings.Fields("sap_write_source sap_write_ddic sap_write_class_blocks sap_write_class_part sap_write_class_texts sap_create_object sap_create_class_component sap_create_package sap_create_transport sap_create_transport_task sap_delete_object sap_delete_ddic sap_delete_class_component sap_move_object_package sap_change_package sap_activate sap_revert_source sap_pr_commit sap_pr_merge sap_pr_update sap_pr_close sap_pr_approve sap_atc_exempt sap_release_transport sap_import_transport sap_publish_batch sap_ui_confirm_publish_batch sap_operation_propose sap_checkout sap_bind_transport sap_execute_function_module sap_call_abap sap_code_execute sap_ui_confirm_code_execute") {
		for _, dry := range []bool{false, true} {
			if ev := EvaluateEnvPolicy(def, EvalInput{Env: EnvDevData, Operation: op, DryRun: dry}); ev.Decision != DecisionDeny || ev.WriteDecision != DecisionDeny || AssertEnvPolicyAllowed(ev, AssertOptions{AllowConfirm: true}) == nil {
				t.Errorf("DEV_DATA write %s (dry=%v) not denied", op, dry)
			}
		}
		assertDeniedCode(t, AssertLandscapeWriteAllowed(EnvDevData, op), CodeLandscapeWriteForbidden, EnvDevData, "")
	}
	if EvaluateEnvPolicy(def, EvalInput{Env: EnvDevData, Operation: "sap_format", Write: true}).Decision != DecisionDeny {
		t.Fatal("DEV_DATA sap_format(write=true) must be denied")
	}

	if !IsValidEnvironment(string(EnvSAND)) || !IsWriteAllowedOnEnv(EnvSAND) || AccessModeForEnv(EnvSAND) != "read-write" || IsSTMSEnvironment(EnvSAND) {
		t.Fatal("SAND basic invariants failed")
	}
	if err := AssertLandscapeWriteAllowed(EnvSAND, "sap_write_source"); err != nil {
		t.Fatalf("SAND write denied: %v", err)
	}
	for _, tool := range []string{"sap_list_dumps", "sap_table_data", "sap_read_source", "sap_system_info"} {
		if err := AssertLandscapeReadAllowed(EnvSAND, EnvCapabilities{}, tool); err != nil {
			t.Fatalf("SAND read %s failed: %v", tool, err)
		}
	}
	if ev := EvaluateEnvPolicy(def, EvalInput{Env: EnvSAND, Operation: "sap_read_source"}); ev.Env != EnvSAND || ev.Decision != DecisionAllow {
		t.Fatalf("SAND read eval=%+v", ev)
	}
	if ev := EvaluateEnvPolicy(def, EvalInput{Env: EnvSAND, Operation: "sap_write_source"}); ev.Env != EnvSAND || ev.Decision != DecisionConfirm {
		t.Fatalf("SAND write eval=%+v", ev)
	}
}
