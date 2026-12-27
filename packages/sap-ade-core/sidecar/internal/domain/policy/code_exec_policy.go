package policy

import (
	"cmp"
	"fmt"
	"strings"
	"time"
)

const (
	DecisionAsk                 Decision     = "ask"
	DefaultCodeExecAllowanceTTL              = 15 * time.Minute
	CodeExecModeCall            CodeExecMode = "call"
	CodeExecModeSnippet         CodeExecMode = "snippet"
	CodeExecEnvForbidden                     = "CODE_EXEC_ENV_FORBIDDEN"
	CodeExecDisabled                         = "CODE_EXEC_DISABLED"
	CodeExecCommitForbidden                  = "CODE_EXEC_COMMIT_FORBIDDEN"
	CodeExecConfirmRequired                  = "CODE_EXEC_CONFIRM_REQUIRED"
	CodeExecModeUnsupported                  = "CODE_EXEC_MODE_UNSUPPORTED"
	CodeExecRollbackRequired                 = "CODE_EXEC_ROLLBACK_REQUIRED"
	CodeUnitTestEnvForbidden                 = "UNIT_TEST_ENV_FORBIDDEN"
)

type (
	CodeExecMode          string
	CodeExecProfilePolicy struct {
		AllowCodeExecution       *bool `json:"allowCodeExecution,omitempty"`
		AllowCodeExecutionCommit bool  `json:"allowCodeExecutionCommit"`
		AllowSnippetExecution    bool  `json:"allowSnippetExecution"`
		AllowUnitTestsOnTest     bool  `json:"allowUnitTestsOnTest"`
		ReadOnly                 bool  `json:"readOnly,omitempty"`
		AllowWrites              *bool `json:"allowWrites,omitempty"`
	}
	CodeExecEvalInput struct {
		Env                                             Environment
		Profile                                         *ProfileInfo
		Mode                                            CodeExecMode
		Commit, DryRun, HasValidAllowance, HasUnsafeAST bool
		ProfilePolicy                                   CodeExecProfilePolicy
	}
	CodeExecEvaluation struct {
		Env               Environment  `json:"env"`
		Mode              CodeExecMode `json:"mode"`
		Decision          Decision     `json:"decision"`
		EnforceRollback   bool         `json:"enforceRollback"`
		RequireCommitAck  bool         `json:"requireCommitAck"`
		AllowanceEligible bool         `json:"allowanceEligible"`
		AllowanceUsed     bool         `json:"allowanceUsed"`
		Code              string       `json:"code,omitempty"`
		Reason            string       `json:"reason,omitempty"`
	}
	UnitTestPolicyInput struct {
		Env                  Environment
		Profile              *ProfileInfo
		AllowUnitTestsOnTest bool
	}
	UnitTestEvaluation struct {
		Env      Environment `json:"env"`
		Decision Decision    `json:"decision"`
		Code     string      `json:"code,omitempty"`
		Reason   string      `json:"reason,omitempty"`
	}
)

func NormalizeCodeExecEnvironment(raw string) (Environment, bool) {
	if u := strings.ToUpper(strings.TrimSpace(raw)); u == "DEV-DATA" || u == "DEVDATA" {
		return EnvDevData, true
	}
	if env, ok := NormalizeEnvironment(raw); ok {
		return env, true
	}
	return EnvUnknown, false
}
func ResolveCodeExecEnvironment(profile *ProfileInfo) Environment {
	if profile == nil {
		return EnvUnknown
	}
	for _, explicit := range [3]string{profile.Env, profile.Environment, profile.Tier} {
		if trimmed := strings.TrimSpace(explicit); trimmed != "" {
			env, _ := NormalizeCodeExecEnvironment(trimmed)
			return env
		}
	}
	return ResolveSapEnvironment(profile)
}
func IsCodeExecAllowedEnv(env Environment) bool {
	return env == EnvDEV || env == EnvSAND
}
func resolveEffectiveCodeExecEnv(explicit Environment, profile *ProfileInfo) Environment {
	hasExplicit := strings.TrimSpace(string(explicit)) != ""
	explicitEnv, _ := NormalizeCodeExecEnvironment(string(explicit))
	if profile == nil {
		if hasExplicit {
			return explicitEnv
		}
		return EnvUnknown
	}
	if profEnv := ResolveCodeExecEnvironment(profile); !hasExplicit || !IsCodeExecAllowedEnv(profEnv) {
		return profEnv
	}
	return explicitEnv
}
func denyCodeExec(env Environment, mode CodeExecMode, code, reason string) CodeExecEvaluation {
	return CodeExecEvaluation{Env: env, Mode: mode, Decision: DecisionDeny, EnforceRollback: true, Code: code, Reason: reason}
}
func EvaluateCodeExecPolicy(input CodeExecEvalInput) CodeExecEvaluation {
	env, mode, pp := resolveEffectiveCodeExecEnv(input.Env, input.Profile), CodeExecMode(strings.ToLower(strings.TrimSpace(string(input.Mode)))), input.ProfilePolicy
	switch {
	case env == EnvUnknown:
		return denyCodeExec(EnvUnknown, mode, CodeLandscapeEnvUnknown, "Контур SAP не определён (UNKNOWN): исполнение ABAP-кода заблокировано. Укажите контур DEV или SAND явно в настройках профиля.")
	case !IsCodeExecAllowedEnv(env):
		return denyCodeExec(env, mode, CodeExecEnvForbidden, fmt.Sprintf("Исполнение ABAP-кода физически запрещено в контуре %s. Запуск кода разрешён строго в DEV и SAND.", env))
	case pp.ReadOnly || (pp.AllowWrites != nil && !*pp.AllowWrites) || (pp.AllowCodeExecution != nil && !*pp.AllowCodeExecution):
		return denyCodeExec(env, mode, CodeExecDisabled, fmt.Sprintf("Исполнение ABAP-кода отключено в настройках текущего %s-профиля (readOnly / allowCodeExecution=false).", env))
	case mode == CodeExecModeSnippet && !pp.AllowSnippetExecution:
		return denyCodeExec(env, mode, CodeExecModeUnsupported, "Режим mode=\"snippet\" (Фаза 1B) отключён; в Фазе 1A поддерживается только mode=\"call\" с принудительным ROLLBACK WORK.")
	case mode == CodeExecModeSnippet && input.Commit:
		return denyCodeExec(env, mode, CodeExecCommitForbidden, "Режим mode=\"snippet\" всегда выполняется с безусловным ROLLBACK WORK; commit=true запрещён.")
	case mode != CodeExecModeCall && mode != CodeExecModeSnippet:
		return denyCodeExec(env, mode, CodeExecModeUnsupported, fmt.Sprintf("Неподдерживаемый режим исполнения %q. В Фазе 1A допустим mode=\"call\".", input.Mode))
	case input.Commit && !pp.AllowCodeExecutionCommit:
		return denyCodeExec(env, mode, CodeExecCommitForbidden, "Выполнение с commit=true запрещено по умолчанию (allowCodeExecutionCommit=false). Используйте commit=false (принудительный ROLLBACK WORK) или включите opt-in флаг на песочничном профиле.")
	case input.Commit && input.DryRun:
		return CodeExecEvaluation{Env: env, Mode: mode, Decision: DecisionAllow, RequireCommitAck: true}
	case input.Commit:
		return CodeExecEvaluation{Env: env, Mode: mode, Decision: DecisionAsk, RequireCommitAck: true, Code: CodeExecConfirmRequired, Reason: "Исполнение ABAP с commit=true требует одноразового подтверждения человеком и явного согласия с DB COMMIT вне CTS."}
	}
	allowElig := mode == CodeExecModeCall && !input.HasUnsafeAST
	if input.DryRun || (input.HasValidAllowance && allowElig) {
		return CodeExecEvaluation{Env: env, Mode: mode, Decision: DecisionAllow, EnforceRollback: true, AllowanceEligible: allowElig, AllowanceUsed: !input.DryRun}
	}
	return CodeExecEvaluation{Env: env, Mode: mode, Decision: DecisionAsk, EnforceRollback: true, AllowanceEligible: allowElig, Code: CodeExecConfirmRequired, Reason: fmt.Sprintf("Исполнение ABAP-кода в %s требует подтверждения разработчиком (HITL, режим ROLLBACK WORK).", env)}
}
func AssertCodeExecAllowed(eval CodeExecEvaluation, confirmed, commitAcknowledged bool) error {
	switch eval.Decision {
	case DecisionAllow:
		return nil
	case DecisionAsk:
		if !confirmed {
			return &PolicyDeniedError{Message: cmp.Or(eval.Reason, "Исполнение ABAP-кода в DEV требует подтверждения разработчиком."), SAPCode: cmp.Or(eval.Code, CodeExecConfirmRequired), PolicyDecision: DecisionAsk, Env: eval.Env}
		}
		if eval.RequireCommitAck && !commitAcknowledged {
			return &PolicyDeniedError{Message: "Для запуска с commit=true требуется явное подтверждение фиксации изменений БД вне CTS (acknowledgeDbCommit=true).", SAPCode: CodeExecCommitForbidden, PolicyDecision: DecisionAsk, Env: eval.Env}
		}
		return nil
	default:
		return &PolicyDeniedError{Message: cmp.Or(eval.Reason, fmt.Sprintf("Исполнение ABAP-кода запрещено в контуре %s.", eval.Env)), SAPCode: cmp.Or(eval.Code, CodeExecEnvForbidden), PolicyDecision: DecisionDeny, Env: eval.Env}
	}
}
func EvaluateUnitTestPolicy(input UnitTestPolicyInput) UnitTestEvaluation {
	if input.Profile != nil && strings.TrimSpace(string(input.Env)) != "" {
		if profEval := evalUnitTestForEnv(ResolveCodeExecEnvironment(input.Profile), input.AllowUnitTestsOnTest); profEval.Decision != DecisionAllow {
			return profEval
		}
		explicitEnv, _ := NormalizeCodeExecEnvironment(string(input.Env))
		return evalUnitTestForEnv(explicitEnv, input.AllowUnitTestsOnTest)
	}
	return evalUnitTestForEnv(resolveEffectiveCodeExecEnv(input.Env, input.Profile), input.AllowUnitTestsOnTest)
}
func evalUnitTestForEnv(env Environment, allowOnTest bool) UnitTestEvaluation {
	switch {
	case env == EnvDEV || env == EnvSAND || (env == EnvTEST && allowOnTest):
		return UnitTestEvaluation{Env: env, Decision: DecisionAllow}
	case env == EnvTEST:
		return UnitTestEvaluation{EnvTEST, DecisionDeny, CodeUnitTestEnvForbidden, "Запуск ABAP Unit (sap_run_unit_tests) в контуре TEST отключён по умолчанию. Включите явный opt-in флаг allowUnitTestsOnTest или выполните тесты в DEV."}
	case env == EnvPRD:
		return UnitTestEvaluation{EnvPRD, DecisionDeny, CodeUnitTestEnvForbidden, "Запуск ABAP Unit (sap_run_unit_tests) физически запрещён в продуктивном контуре PRD."}
	case env == EnvDevData:
		return UnitTestEvaluation{EnvDevData, DecisionDeny, CodeUnitTestEnvForbidden, "Запуск ABAP Unit (sap_run_unit_tests) запрещён в контуре DEV_DATA. Выполняйте тесты в DEV."}
	}
	return UnitTestEvaluation{EnvUnknown, DecisionDeny, CodeLandscapeEnvUnknown, "Контур SAP не определён (UNKNOWN): запуск ABAP Unit (sap_run_unit_tests) заблокирован. Укажите контур DEV явно в профиле."}
}
func AssertUnitTestAllowed(input UnitTestPolicyInput) error {
	if eval := EvaluateUnitTestPolicy(input); eval.Decision != DecisionAllow {
		return deniedErr(eval.Code, eval.Reason, eval.Env, "")
	}
	return nil
}
