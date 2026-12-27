package policy

import (
	"errors"
	"testing"

	"sap-ade-sidecar/internal/domain/failure"
)

func boolPtrVal(v bool) *bool { return &v }

func TestEvaluateCodeExecPolicyAndCommitAck(t *testing.T) {
	t.Parallel()
	cases := []struct {
		name     string
		in       CodeExecEvalInput
		dec      Decision
		env      Environment
		code     string
		rollback bool
	}{
		{"DEV default ask", CodeExecEvalInput{Env: EnvDEV, Mode: CodeExecModeCall}, DecisionAsk, EnvDEV, CodeExecConfirmRequired, true},
		{"DEV profile ask", CodeExecEvalInput{Profile: &ProfileInfo{ID: "dev-1", Env: "DEV", System: "D01"}, Mode: CodeExecModeCall}, DecisionAsk, EnvDEV, CodeExecConfirmRequired, true},
		{"SAND default ask", CodeExecEvalInput{Env: EnvSAND, Mode: CodeExecModeCall}, DecisionAsk, EnvSAND, CodeExecConfirmRequired, true},
		{"SAND profile ask", CodeExecEvalInput{Profile: &ProfileInfo{ID: "sand-1", Env: "sandbox", System: "S01"}, Mode: CodeExecModeCall}, DecisionAsk, EnvSAND, CodeExecConfirmRequired, true},
		{"SAND allowance allow", CodeExecEvalInput{Env: EnvSAND, Mode: CodeExecModeCall, HasValidAllowance: true}, DecisionAllow, EnvSAND, "", true},
		{"SAND dryRun allow", CodeExecEvalInput{Env: EnvSAND, Mode: CodeExecModeCall, DryRun: true}, DecisionAllow, EnvSAND, "", true},
		{"SAND readOnly deny", CodeExecEvalInput{Env: EnvSAND, Mode: CodeExecModeCall, ProfilePolicy: CodeExecProfilePolicy{ReadOnly: true}}, DecisionDeny, EnvSAND, CodeExecDisabled, true},
		{"SAND commit opt-in ask", CodeExecEvalInput{Env: EnvSAND, Mode: CodeExecModeCall, Commit: true, ProfilePolicy: CodeExecProfilePolicy{AllowCodeExecutionCommit: true}}, DecisionAsk, EnvSAND, CodeExecConfirmRequired, false},
		{"TEST deny", CodeExecEvalInput{Env: EnvTEST, Mode: CodeExecModeCall, HasValidAllowance: true, ProfilePolicy: CodeExecProfilePolicy{AllowCodeExecution: boolPtrVal(true), AllowCodeExecutionCommit: true}}, DecisionDeny, EnvTEST, CodeExecEnvForbidden, true},
		{"PRD deny", CodeExecEvalInput{Env: EnvPRD, Mode: CodeExecModeCall, HasValidAllowance: true, ProfilePolicy: CodeExecProfilePolicy{AllowCodeExecution: boolPtrVal(true), AllowCodeExecutionCommit: true}}, DecisionDeny, EnvPRD, CodeExecEnvForbidden, true},
		{"DEV_DATA deny", CodeExecEvalInput{Env: EnvDevData, Mode: CodeExecModeCall, HasValidAllowance: true, ProfilePolicy: CodeExecProfilePolicy{AllowCodeExecution: boolPtrVal(true)}}, DecisionDeny, EnvDevData, CodeExecEnvForbidden, true},
		{"DEV_DATA profile deny", CodeExecEvalInput{Profile: &ProfileInfo{ID: "dd-1", Env: "dev_data"}, Mode: CodeExecModeCall}, DecisionDeny, EnvDevData, CodeExecEnvForbidden, true},
		{"UNKNOWN deny", CodeExecEvalInput{Env: EnvUnknown, Mode: CodeExecModeCall, HasValidAllowance: true}, DecisionDeny, EnvUnknown, CodeLandscapeEnvUnknown, true},
		{"empty fail-closed", CodeExecEvalInput{Mode: CodeExecModeCall}, DecisionDeny, EnvUnknown, CodeLandscapeEnvUnknown, true},
		{"DEV readOnly", CodeExecEvalInput{Env: EnvDEV, Mode: CodeExecModeCall, ProfilePolicy: CodeExecProfilePolicy{ReadOnly: true}}, DecisionDeny, EnvDEV, CodeExecDisabled, true},
		{"DEV disabled", CodeExecEvalInput{Env: EnvDEV, Mode: CodeExecModeCall, ProfilePolicy: CodeExecProfilePolicy{AllowCodeExecution: boolPtrVal(false)}}, DecisionDeny, EnvDEV, CodeExecDisabled, true},
		{"snippet disabled", CodeExecEvalInput{Env: EnvDEV, Mode: CodeExecModeSnippet}, DecisionDeny, EnvDEV, CodeExecModeUnsupported, true},
		{"commit default deny", CodeExecEvalInput{Env: EnvDEV, Mode: CodeExecModeCall, Commit: true}, DecisionDeny, EnvDEV, CodeExecCommitForbidden, true},
		{"commit opt-in ask", CodeExecEvalInput{Env: EnvDEV, Mode: CodeExecModeCall, Commit: true, HasValidAllowance: true, ProfilePolicy: CodeExecProfilePolicy{AllowCodeExecutionCommit: true}}, DecisionAsk, EnvDEV, CodeExecConfirmRequired, false},
		{"allowance allow", CodeExecEvalInput{Env: EnvDEV, Mode: CodeExecModeCall, HasValidAllowance: true}, DecisionAllow, EnvDEV, "", true},
		{"unsafe AST ignores allowance", CodeExecEvalInput{Env: EnvDEV, Mode: CodeExecModeCall, HasValidAllowance: true, HasUnsafeAST: true}, DecisionAsk, EnvDEV, CodeExecConfirmRequired, true},
		{"dryRun allow", CodeExecEvalInput{Env: EnvDEV, Mode: CodeExecModeCall, DryRun: true}, DecisionAllow, EnvDEV, "", true},
	}
	for _, tc := range cases {
		if got := EvaluateCodeExecPolicy(tc.in); got.Decision != tc.dec || got.Env != tc.env || got.Code != tc.code || got.EnforceRollback != tc.rollback {
			t.Errorf("%s: got %+v", tc.name, got)
		}
	}
	ev := EvaluateCodeExecPolicy(CodeExecEvalInput{Env: EnvDEV, Mode: CodeExecModeCall, Commit: true, ProfilePolicy: CodeExecProfilePolicy{AllowCodeExecutionCommit: true}})
	if !ev.RequireCommitAck || ev.AllowanceEligible || AssertCodeExecAllowed(ev, false, false) == nil || AssertCodeExecAllowed(ev, true, true) != nil {
		t.Fatalf("commit ack check failed: %+v", ev)
	}
	var f *failure.Failure
	if err := AssertCodeExecAllowed(ev, true, false); !errors.As(err, &f) || f.Code != CodeExecCommitForbidden {
		t.Fatalf("expected %s, got %v", CodeExecCommitForbidden, err)
	}
}

func TestEvaluateUnitTestPolicyMatrix(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		in   UnitTestPolicyInput
		dec  Decision
		env  Environment
		code string
	}{
		{UnitTestPolicyInput{Env: EnvDEV}, DecisionAllow, EnvDEV, ""},
		{UnitTestPolicyInput{Env: EnvSAND}, DecisionAllow, EnvSAND, ""},
		{UnitTestPolicyInput{Env: EnvTEST}, DecisionDeny, EnvTEST, CodeUnitTestEnvForbidden},
		{UnitTestPolicyInput{Env: EnvTEST, AllowUnitTestsOnTest: true}, DecisionAllow, EnvTEST, ""},
		{UnitTestPolicyInput{Env: EnvPRD, AllowUnitTestsOnTest: true}, DecisionDeny, EnvPRD, CodeUnitTestEnvForbidden},
		{UnitTestPolicyInput{Env: EnvDevData, AllowUnitTestsOnTest: true}, DecisionDeny, EnvDevData, CodeUnitTestEnvForbidden},
		{UnitTestPolicyInput{Env: EnvUnknown, AllowUnitTestsOnTest: true}, DecisionDeny, EnvUnknown, CodeLandscapeEnvUnknown},
		{UnitTestPolicyInput{}, DecisionDeny, EnvUnknown, CodeLandscapeEnvUnknown},
	} {
		got := EvaluateUnitTestPolicy(tc.in)
		if got.Decision != tc.dec || got.Env != tc.env || got.Code != tc.code {
			t.Errorf("UnitTest(%+v)=%+v", tc.in, got)
		}
		err := AssertUnitTestAllowed(tc.in)
		if tc.dec == DecisionAllow {
			if err != nil {
				t.Errorf("unexpected err: %v", err)
			}
			continue
		}
		var pde *PolicyDeniedError
		var f *failure.Failure
		if !errors.As(err, &pde) || pde.SAPCode != tc.code || !errors.As(err, &f) || f.Code != tc.code || f.Effect != failure.EffectNone {
			t.Errorf("AssertUnitTestAllowed(%+v)=%v", tc.in, err)
		}
	}
}
