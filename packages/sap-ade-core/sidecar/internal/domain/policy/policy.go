package policy

import (
	"cmp"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"strings"

	"sap-ade-sidecar/internal/domain/failure"
	"sap-ade-sidecar/internal/operations/spec"
)

const (
	SchemaVersion               = 1
	CodeEnvPolicyDenied         = "ENV_POLICY_DENIED"
	CodeLandscapeWriteForbidden = "LANDSCAPE_WRITE_FORBIDDEN"
	CodeLandscapeCapDenied      = "LANDSCAPE_CAPABILITY_DENIED"
	CodeLandscapeEnvMissing     = "LANDSCAPE_ENV_NOT_CONFIGURED"
	CodeLandscapeEnvUnknown     = "LANDSCAPE_ENV_UNKNOWN"
	EnvDEV                      = Environment("DEV")
	EnvDevData                  = Environment("DEV_DATA")
	EnvSAND                     = Environment("SAND")
	EnvTEST                     = Environment("TEST")
	EnvPRD                      = Environment("PRD")
	EnvUnknown                  = Environment("UNKNOWN")
	DecisionAllow               = Decision("allow")
	DecisionConfirm             = Decision("confirm")
	DecisionDeny                = Decision("deny")
	CategoryRead                = Category("read")
	CategoryDryRun              = Category("dryRun")
	CategoryLocal               = Category("local")
	CategoryWrite               = Category("write")
	CategoryCTS                 = Category("cts")
	CategoryDestructive         = Category("destructive")
	CapST22Dumps                = Capability("st22Dumps")
	CapSTMSStatus               = Capability("stmsStatus")
	CapSE16Read                 = Capability("se16Read")
	CapReadSource               = Capability("readSource")
)

type (
	Environment string
	Decision    string
	Category    string
	Capability  string
	EnvRules    struct {
		Read        Decision            `json:"read"`
		DryRun      Decision            `json:"dryRun"`
		Local       Decision            `json:"local"`
		Write       Decision            `json:"write"`
		CTS         Decision            `json:"cts"`
		Destructive Decision            `json:"destructive"`
		Operations  map[string]Decision `json:"operations"`
	}
	Policy struct {
		SchemaVersion int                      `json:"schemaVersion"`
		Environments  map[Environment]EnvRules `json:"environments"`
	}
	ProfileInfo struct {
		ID          string `json:"id,omitempty"`
		Env         string `json:"env,omitempty"`
		Environment string `json:"environment,omitempty"`
		Label       string `json:"label,omitempty"`
		Name        string `json:"name,omitempty"`
		System      string `json:"system,omitempty"`
		Client      string `json:"client,omitempty"`
		Tier        string `json:"tier,omitempty"`
	}
	CategoryOptions struct{ DryRun, Write bool }
	AssertOptions   struct {
		AllowConfirm bool
		Reason       string
	}
	EvalInput struct {
		Env           Environment
		Profile       *ProfileInfo
		Operation     string
		Category      Category
		DryRun, Write bool
	}
	Evaluation struct {
		Env           Environment `json:"env"`
		Category      Category    `json:"category"`
		Decision      Decision    `json:"decision"`
		WriteDecision Decision    `json:"writeDecision"`
		Operation     string      `json:"operation,omitempty"`
	}
	PolicyDeniedError struct {
		Message, SAPCode        string
		MutationMayHaveOccurred bool
		PolicyDecision          Decision
		Env                     Environment
		Capability              Capability
	}
	EnvCapabilities struct {
		ST22Dumps  bool `json:"st22Dumps"`
		STMSStatus bool `json:"stmsStatus"`
		SE16Read   bool `json:"se16Read"`
		ReadSource bool `json:"readSource"`
	}
)

var (
	AllEnvironments  = []Environment{EnvDEV, EnvDevData, EnvSAND, EnvTEST, EnvPRD}
	STMSEnvironments = []Environment{EnvDEV, EnvTEST, EnvPRD}
	AllDecisions     = []Decision{DecisionAllow, DecisionConfirm, DecisionDeny}
	AllCategories    = []Category{CategoryRead, CategoryDryRun, CategoryLocal, CategoryWrite, CategoryCTS, CategoryDestructive}
	normEnvMap       = map[string]Environment{"DEV": EnvDEV, "DEV_DATA": EnvDevData, "SAND": EnvSAND, "SANDBOX": EnvSAND, "SBX": EnvSAND, "TEST": EnvTEST, "QAS": EnvTEST, "PRD": EnvPRD, "PROD": EnvPRD}
	accessModes      = map[Environment]string{EnvDEV: "read-write", EnvDevData: "read-only", EnvSAND: "read-write", EnvTEST: "read-only"}
	mutationOpNames  = wordSet(`sap_manage_transport sap_publish_batch sap_ui_confirm_publish_batch sap_pr_commit sap_pr_merge sap_pr_update sap_pr_close sap_pr_approve sap_atc_exempt sap_release_transport sap_import_transport sap_transport_release`)
	mutationOpPref   = strings.Fields(`sap_write_ sap_create_ sap_delete_ sap_revert_ sap_move_ sap_patch_ sap_install_ sap_manage_ sap_execute_ sap_propose_ sap_request_`)
	toolCapMap       = map[string]Capability{"list_dumps": CapST22Dumps, "read_dump": CapST22Dumps, "sap.dumps.list": CapST22Dumps, "sap.dumps.read": CapST22Dumps, "transport_import_history": CapSTMSStatus, "sap.transport.importHistory": CapSTMSStatus, "system_info": CapSTMSStatus, "sap.transports.trackerList": CapSTMSStatus, "sap.transports.trackerGet": CapSTMSStatus, "sap.transports.search": CapSTMSStatus, "sap.transports.inspect": CapSTMSStatus, "sap.transport": CapSTMSStatus, "sap.transportOptions": CapSTMSStatus, "sap.transportPackages": CapSTMSStatus, "read_table_data": CapSE16Read, "sap.table.data": CapSE16Read, "sap.view.openTable": CapSE16Read, "sap.view.queryTable": CapSE16Read}
	prdEnvPattern    = regexp.MustCompile(`(?i)(?:^|[\s\-_./])(prd|prod|production|прод)(?:$|[\s\-_./])`)
	prdHintPattern   = regexp.MustCompile(`(?i)(?:prod|production|прод|live|боевой)`)
	testEnvPattern   = regexp.MustCompile(`(?i)(?:^|[\s\-_./])(qas|qa|qual|test|tst|stg|staging|uat|preprod|тест)(?:$|[\s\-_./])`)
	devDataEnvPat    = regexp.MustCompile(`(?i)(?:^|[\s\-_./])(?:dev[\s\-_]?data|dev-d)(?:$|[\s\-_./])`)
	sandEnvPattern   = regexp.MustCompile(`(?i)(?:^|[\s\-_./])(sand|sandbox|sbx|песочниц[аеуы]?)(?:$|[\s\-_./])`)
	devEnvPattern    = regexp.MustCompile(`(?i)(?:^|[\s\-_./])(dev|development|разраб|разработка)(?:$|[\s\-_./])`)
	prdSystemRe      = regexp.MustCompile(`(?i)^[A-Z0-9]{2}P$`)
	prdDigitSidRe    = regexp.MustCompile(`(?i)^(?:[A-Z][0-9]P|[A-Z]P[0-9]|P[0-9]{2})$`)
	testDigitSidRe   = regexp.MustCompile(`(?i)^(?:[A-Z][0-9][QT]|[A-Z][QT][0-9]|[QT][0-9]{2})$`)
	devDigitSidRe    = regexp.MustCompile(`(?i)^(?:[A-Z][0-9]D|[A-Z]D[0-9]|D[0-9]{2})$`)
	opNamePattern    = regexp.MustCompile(`^sap_[a-z0-9_]+$`)
	legacyWriteOps   = wordSet(`sap_propose_local_changes sap_propose_publish_batch sap_ui_confirm_publish_batch`)
)

func wordSet(s string) map[string]struct{} {
	f := strings.Fields(s)
	m := make(map[string]struct{}, len(f))
	for _, w := range f {
		m[w] = struct{}{}
	}
	return m
}
func IsSTMSEnvironment(env Environment) bool   { return env == EnvDEV || env == EnvTEST || env == EnvPRD }
func IsValidEnvironment(env string) bool       { return slices.Contains(AllEnvironments, Environment(env)) }
func IsValidDecision(d string) bool            { return slices.Contains(AllDecisions, Decision(d)) }
func IsValidCategory(c string) bool            { return slices.Contains(AllCategories, Category(c)) }
func IsWriteAllowedOnEnv(env Environment) bool { return env == EnvDEV || env == EnvSAND }
func DefaultPRDCapabilities() EnvCapabilities {
	return EnvCapabilities{ST22Dumps: true, STMSStatus: true}
}
func DefaultDevDataCapabilities() EnvCapabilities {
	return EnvCapabilities{ST22Dumps: true, SE16Read: true, ReadSource: true}
}
func FullReadCapabilities() EnvCapabilities   { return EnvCapabilities{true, true, true, true} }
func AccessModeForEnv(env Environment) string { return cmp.Or(accessModes[env], "restricted") }
func NormalizeEnvironment(raw string) (Environment, bool) {
	e, ok := normEnvMap[strings.ToUpper(strings.TrimSpace(raw))]
	return e, ok
}
func isHardReadOnlyCategoryOnDevData(cat Category) bool {
	return cat == CategoryLocal || cat == CategoryWrite || cat == CategoryCTS || cat == CategoryDestructive
}
func isHardDeniedOp(env Environment, op string) bool {
	return (env != EnvDEV && env != EnvSAND && IsSandboxExecuteOperation(op)) || (env == EnvDevData && IsMutationOrWriteOperation(op))
}
func (c EnvCapabilities) Allows(cap Capability) bool {
	return (cap == CapST22Dumps && c.ST22Dumps) || (cap == CapSTMSStatus && c.STMSStatus) || (cap == CapSE16Read && c.SE16Read) || (cap == CapReadSource && c.ReadSource)
}
func (r *EnvRules) categoryPtr(c Category) *Decision {
	return map[Category]*Decision{CategoryRead: &r.Read, CategoryDryRun: &r.DryRun, CategoryLocal: &r.Local, CategoryWrite: &r.Write, CategoryCTS: &r.CTS, CategoryDestructive: &r.Destructive}[c]
}
func (r EnvRules) CategoryDecision(c Category) Decision {
	if p := r.categoryPtr(c); p != nil {
		return *p
	}
	return DecisionDeny
}
func (r *EnvRules) SetCategoryDecision(c Category, d Decision) {
	if p := r.categoryPtr(c); p != nil {
		*p = d
	}
}
func (e *PolicyDeniedError) Error() string        { return e.Message }
func (e *PolicyDeniedError) Is(target error) bool { return e != nil && e.CoreFailure().Is(target) }
func (e *PolicyDeniedError) SAPErrorCode() string {
	if e == nil {
		return ""
	}
	return e.SAPCode
}
func (e *PolicyDeniedError) CoreFailure() *failure.Failure {
	if e == nil {
		return nil
	}
	retry, details := failure.RetryNone, map[string]any{}
	if e.SAPCode == "ENV_POLICY_CONFIRM_REQUIRED" {
		retry = failure.RetryAfterUserAction
	}
	for k, v := range map[string]string{"env": string(e.Env), "policyDecision": string(e.PolicyDecision), "capability": string(e.Capability)} {
		if v != "" {
			details[k] = v
		}
	}
	return (&failure.Failure{Code: e.SAPCode, Phase: "policy", Effect: failure.EffectFromBool(e.MutationMayHaveOccurred), Retry: retry, Message: e.Message, Details: details}).Normalized()
}
func (e *PolicyDeniedError) As(target any) bool {
	if t, ok := target.(**failure.Failure); e != nil && ok {
		*t = e.CoreFailure()
		return true
	}
	return false
}
func IsMutationOrWriteOperation(op string) bool {
	name := strings.TrimSpace(op)
	if name == "" {
		return false
	}
	if s, ok := spec.Lookup(name); ok && s.Name == name && (s.MutatesSAP || s.SandboxExecute || s.CodeExec || isHardReadOnlyCategoryOnDevData(Category(s.PolicyCategory))) {
		return true
	}
	_, isMut := mutationOpNames[name]
	return isMut || slices.ContainsFunc(mutationOpPref, func(p string) bool { return strings.HasPrefix(name, p) })
}
func CapabilityForTool(tool string) Capability {
	name := strings.TrimSpace(tool)
	if s, ok := spec.Lookup(name); ok && s.Name == name && s.PRDCapability != spec.CapNone {
		return Capability(s.PRDCapability)
	}
	return cmp.Or(toolCapMap[name], CapReadSource)
}
func parenLabel(s string) string {
	if t := strings.TrimSpace(s); t != "" {
		return " (" + t + ")"
	}
	return ""
}
func deniedErr(code, msg string, env Environment, cap Capability) *PolicyDeniedError {
	return &PolicyDeniedError{Message: msg, SAPCode: code, PolicyDecision: DecisionDeny, Env: env, Capability: cap}
}
func NewLandscapeEnvUnknownError(profileID, operation string) *PolicyDeniedError {
	prof := ""
	if p := strings.TrimSpace(profileID); p != "" {
		prof = fmt.Sprintf(" для профиля «%s»", p)
	}
	return deniedErr(CodeLandscapeEnvUnknown, fmt.Sprintf("Контур SAP не определён%s (UNKNOWN): операция%s заблокирована. Укажите контур DEV, DEV_DATA, SAND, TEST или PRD явно в настройках профиля или через targetEnv. [%s]", prof, parenLabel(operation), CodeLandscapeEnvUnknown), EnvUnknown, "")
}
func AssertLandscapeWriteAllowed(env Environment, operation string) error {
	normEnv, ok := NormalizeEnvironment(string(env))
	if !ok {
		return NewLandscapeEnvUnknownError("", operation)
	}
	if IsWriteAllowedOnEnv(normEnv) {
		return nil
	}
	return deniedErr(CodeLandscapeWriteForbidden, fmt.Sprintf("Запись и мутации%s физически запрещены в контуре %s. Разработка и публикация доступны только в DEV или SAND. [%s]", parenLabel(operation), normEnv, CodeLandscapeWriteForbidden), normEnv, "")
}
func AssertLandscapeReadAllowed(env Environment, caps EnvCapabilities, tool string) error {
	normEnv, ok := NormalizeEnvironment(string(env))
	if !ok {
		return NewLandscapeEnvUnknownError("", tool)
	}
	name := strings.TrimSpace(tool)
	s, hasSpec := spec.Lookup(name)
	if normEnv == EnvDEV || normEnv == EnvSAND || normEnv == EnvTEST || (normEnv == EnvDevData && (name == "system_info" || (hasSpec && s.Name == name && s.PRDCapability == spec.CapSTMSStatus && s.SupportsEnv(spec.EnvDevData)))) {
		return nil
	}
	if cap := CapabilityForTool(tool); !caps.Allows(cap) {
		return deniedErr(CodeLandscapeCapDenied, fmt.Sprintf("Операция чтения%s запрещена в контуре %s: право «%s» выключено в настройках профиля. [%s]", parenLabel(tool), normEnv, cap, CodeLandscapeCapDenied), normEnv, cap)
	}
	return nil
}
func NewLandscapeEnvNotConfiguredError(profileID string, env Environment) *PolicyDeniedError {
	env, prof := cmp.Or(env, EnvUnknown), ""
	if p := strings.TrimSpace(profileID); p != "" {
		prof = fmt.Sprintf(" профиля «%s»", p)
	}
	return deniedErr(CodeLandscapeEnvMissing, fmt.Sprintf("Контур %s не настроен или выключен в настройках%s. [%s]", env, prof, CodeLandscapeEnvMissing), env, "")
}
func sandboxExecuteDenyOperations() map[string]Decision {
	ops := spec.Registry().SandboxExecute()
	out := make(map[string]Decision, len(ops))
	for _, s := range ops {
		out[s.Name] = DecisionDeny
	}
	return out
}
func IsSandboxExecuteOperation(op string) bool {
	s, ok := spec.Lookup(op)
	return ok && s.Name == op && s.SandboxExecute
}
func DefaultEnvPolicy() Policy {
	return Policy{SchemaVersion, map[Environment]EnvRules{
		EnvDEV:     {DecisionAllow, DecisionAllow, DecisionAllow, DecisionConfirm, DecisionConfirm, DecisionConfirm, map[string]Decision{}},
		EnvDevData: {DecisionAllow, DecisionAllow, DecisionDeny, DecisionDeny, DecisionDeny, DecisionDeny, sandboxExecuteDenyOperations()},
		EnvSAND:    {DecisionAllow, DecisionAllow, DecisionAllow, DecisionConfirm, DecisionConfirm, DecisionConfirm, map[string]Decision{}},
		EnvTEST:    {DecisionAllow, DecisionAllow, DecisionAllow, DecisionConfirm, DecisionConfirm, DecisionDeny, sandboxExecuteDenyOperations()},
		EnvPRD:     {DecisionAllow, DecisionAllow, DecisionConfirm, DecisionDeny, DecisionDeny, DecisionDeny, sandboxExecuteDenyOperations()},
	}}
}
func ResolveSapEnvironment(profile *ProfileInfo) Environment {
	if profile == nil {
		return EnvUnknown
	}
	for _, explicit := range [3]string{profile.Env, profile.Environment, profile.Tier} {
		if trimmed := strings.TrimSpace(explicit); trimmed != "" {
			if normEnv, ok := NormalizeEnvironment(trimmed); ok {
				return normEnv
			}
			return EnvUnknown
		}
	}
	system, combined := strings.TrimSpace(profile.System), strings.TrimSpace(strings.Join([]string{profile.Label, profile.Name, strings.TrimSpace(profile.System)}, " "))
	switch {
	case prdEnvPattern.MatchString(combined) || prdDigitSidRe.MatchString(system) || (prdSystemRe.MatchString(system) && prdHintPattern.MatchString(combined)):
		return EnvPRD
	case testEnvPattern.MatchString(combined) || testDigitSidRe.MatchString(system):
		return EnvTEST
	case devDataEnvPat.MatchString(combined):
		return EnvDevData
	case sandEnvPattern.MatchString(combined):
		return EnvSAND
	case devEnvPattern.MatchString(combined) || devDigitSidRe.MatchString(system):
		return EnvDEV
	}
	return EnvUnknown
}
func OperationPolicyCategory(name string, opts CategoryOptions) Category {
	if opts.DryRun {
		return CategoryDryRun
	}
	if s, ok := spec.Lookup(name); ok && s.Name == name {
		return Category(s.EffectivePolicyCategory(false, opts.Write))
	}
	if _, ok := legacyWriteOps[name]; ok {
		return CategoryWrite
	}
	return CategoryRead
}
func lookupEnvRules(envs map[Environment]EnvRules, env Environment) (EnvRules, bool) {
	if r, ok := envs[env]; ok {
		return r, true
	}
	if env == EnvTEST {
		r, ok := envs[Environment("QAS")]
		return r, ok
	}
	return EnvRules{}, false
}
func CloneEnvPolicy(p Policy) Policy {
	defaults, out := DefaultEnvPolicy(), Policy{SchemaVersion, make(map[Environment]EnvRules, len(AllEnvironments))}
	for _, env := range AllEnvironments {
		def := defaults.Environments[env]
		src, ok := lookupEnvRules(p.Environments, env)
		if !ok {
			if env == EnvDevData {
				continue
			}
			src = def
		}
		entry := EnvRules{Operations: map[string]Decision{}}
		for _, cat := range AllCategories {
			dec := src.CategoryDecision(cat)
			if !IsValidDecision(string(dec)) {
				dec = def.CategoryDecision(cat)
			}
			if env == EnvDevData && isHardReadOnlyCategoryOnDevData(cat) {
				dec = DecisionDeny
			}
			entry.SetCategoryDecision(cat, dec)
		}
		for _, k := range slices.Sorted(maps.Keys(src.Operations)) {
			if dec := src.Operations[k]; opNamePattern.MatchString(k) && IsValidDecision(string(dec)) {
				if isHardDeniedOp(env, k) {
					dec = DecisionDeny
				}
				entry.Operations[k] = dec
			}
		}
		if env == EnvDevData {
			maps.Copy(entry.Operations, sandboxExecuteDenyOperations())
		}
		out.Environments[env] = entry
	}
	return out
}
func EvaluateEnvPolicy(p Policy, input EvalInput) Evaluation {
	resolvedEnv := EnvUnknown
	if rawEnv := strings.TrimSpace(string(input.Env)); rawEnv != "" {
		if norm, ok := NormalizeEnvironment(rawEnv); ok {
			resolvedEnv = norm
		}
	} else {
		resolvedEnv = ResolveSapEnvironment(input.Profile)
	}
	resolvedCategory := cmp.Or(input.Category, OperationPolicyCategory(input.Operation, CategoryOptions{input.DryRun, input.Write}))
	if !IsValidEnvironment(string(resolvedEnv)) {
		return Evaluation{EnvUnknown, resolvedCategory, DecisionDeny, DecisionDeny, input.Operation}
	}
	defaults := DefaultEnvPolicy()
	envRules, ok := lookupEnvRules(p.Environments, resolvedEnv)
	if !ok {
		if envRules, ok = defaults.Environments[resolvedEnv]; !ok {
			envRules = defaults.Environments[EnvPRD]
		}
	}
	validOrDeny := func(d Decision) Decision {
		if IsValidDecision(string(d)) {
			return d
		}
		return DecisionDeny
	}
	opDec, hasOp := envRules.Operations[input.Operation]
	hasOp = input.Operation != "" && hasOp
	decision := envRules.CategoryDecision(resolvedCategory)
	if input.DryRun {
		decision = envRules.DryRun
		if s, ok := spec.Lookup(input.Operation); hasOp && ok && s.Name == input.Operation && s.Kind == spec.KindSAPPreview {
			decision = opDec
		}
	} else if hasOp {
		decision = opDec
	}
	writeCat := OperationPolicyCategory(input.Operation, CategoryOptions{Write: input.Write})
	writeDecision := envRules.CategoryDecision(writeCat)
	if hasOp {
		writeDecision = opDec
	}
	decision, writeDecision = validOrDeny(decision), validOrDeny(writeDecision)
	if isHardDeniedOp(resolvedEnv, input.Operation) || (resolvedEnv == EnvDevData && (input.Write || isHardReadOnlyCategoryOnDevData(resolvedCategory) || isHardReadOnlyCategoryOnDevData(writeCat))) {
		decision, writeDecision = DecisionDeny, DecisionDeny
	}
	return Evaluation{resolvedEnv, resolvedCategory, decision, writeDecision, input.Operation}
}
func NewPolicyDeniedError(eval Evaluation, reason string) *PolicyDeniedError {
	requireConfirm, sapCode, opLabel, envLabel := eval.Decision == DecisionConfirm, CodeEnvPolicyDenied, parenLabel(eval.Operation), eval.Env
	if requireConfirm {
		sapCode = "ENV_POLICY_CONFIRM_REQUIRED"
	}
	if !IsValidEnvironment(string(envLabel)) {
		envLabel = EnvUnknown
		if !requireConfirm {
			sapCode = CodeLandscapeEnvUnknown
		}
	}
	msg := reason
	if msg == "" {
		switch {
		case envLabel == EnvUnknown && !requireConfirm:
			msg = fmt.Sprintf("Контур SAP не определён (UNKNOWN): операция%s заблокирована. Укажите контур DEV, DEV_DATA, SAND, TEST или PRD явно. [%s]", opLabel, CodeLandscapeEnvUnknown)
		case requireConfirm:
			msg = fmt.Sprintf("Политика среды %s требует явного подтверждения для операции%s.", envLabel, opLabel)
		default:
			msg = fmt.Sprintf("Операция%s запрещена политикой среды %s.", opLabel, envLabel)
		}
	}
	return &PolicyDeniedError{Message: msg, SAPCode: sapCode, PolicyDecision: cmp.Or(eval.Decision, DecisionDeny), Env: envLabel}
}
func AssertEnvPolicyAllowed(eval Evaluation, opts AssertOptions) error {
	if eval.Decision == DecisionAllow || (opts.AllowConfirm && eval.Decision == DecisionConfirm) {
		return nil
	}
	return NewPolicyDeniedError(eval, opts.Reason)
}
