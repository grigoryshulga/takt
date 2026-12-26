package failure

import (
	"cmp"
	"context"
	"errors"
	"io"
	"maps"
	"net"
	"strings"
)

type (
	Effect      string
	RetryPolicy string
	Provider    interface{ CoreFailure() *Failure }
	Failure     struct {
		Code    string         `json:"code"`
		Phase   string         `json:"phase,omitempty"`
		Effect  Effect         `json:"effect"`
		Retry   RetryPolicy    `json:"retry"`
		Message string         `json:"message,omitempty"`
		Details map[string]any `json:"details,omitempty"`
		Cause   error          `json:"-"`
	}
)

const (
	EffectNone           Effect      = "none"
	EffectUnknown        Effect      = "unknown"
	EffectPartial        Effect      = "partial"
	EffectConfirmed      Effect      = "confirmed"
	RetryNone            RetryPolicy = "none"
	RetrySafe            RetryPolicy = "safe"
	RetryAfterReconcile  RetryPolicy = "after_reconcile"
	RetryAfterUserAction RetryPolicy = "after_user_action"
)

func cond[T any](ok bool, a, b T) T {
	if ok {
		return a
	}
	return b
}
func (e Effect) IsValid() bool {
	return e == EffectNone || e == EffectUnknown || e == EffectPartial || e == EffectConfirmed
}
func (e Effect) MayHaveMutated() bool {
	return e == EffectUnknown || e == EffectPartial || e == EffectConfirmed
}
func (r RetryPolicy) IsValid() bool {
	return r == RetryNone || r == RetrySafe || r == RetryAfterReconcile || r == RetryAfterUserAction
}
func (r RetryPolicy) IsAutoRetryable() bool { return r == RetrySafe || r == RetryAfterReconcile }
func (r RetryPolicy) NeedsReconcile() bool  { return r == RetryAfterReconcile }
func (f *Failure) CoreFailure() *Failure    { return f.Normalized() }
func (f *Failure) Error() string {
	if f == nil {
		return ""
	}
	return cmp.Or(f.Message, f.Code)
}
func (f *Failure) Unwrap() error {
	if f == nil {
		return nil
	}
	return f.Cause
}
func (f *Failure) SAPErrorCode() string {
	if f == nil {
		return ""
	}
	return strings.TrimSpace(f.Code)
}
func CodeMatcher(code string) error       { return &Failure{Code: strings.TrimSpace(code)} }
func EffectFromBool(mayOccur bool) Effect { return cond(mayOccur, EffectUnknown, EffectNone) }

func (f *Failure) MutationMayHaveOccurred() *bool {
	if f == nil || !f.Effect.IsValid() {
		return nil
	}
	v := f.Effect.MayHaveMutated()
	return &v
}
func (f *Failure) Is(target error) bool {
	t, ok := target.(*Failure)
	if f == nil || !ok || t == nil || (t.Code == "" && t.Phase == "" && t.Effect == "" && t.Retry == "") {
		return false
	}
	nf := f.Normalized()
	return (t.Code == "" || strings.EqualFold(strings.TrimSpace(nf.Code), strings.TrimSpace(t.Code))) &&
		(t.Phase == "" || strings.EqualFold(strings.TrimSpace(nf.Phase), strings.TrimSpace(t.Phase))) &&
		(t.Effect == "" || nf.Effect == t.Effect) && (t.Retry == "" || nf.Retry == t.Retry)
}
func (f *Failure) Normalized() *Failure {
	if f == nil {
		return nil
	}
	cp := *f
	cp.Code, cp.Phase = strings.TrimSpace(cp.Code), strings.TrimSpace(cp.Phase)
	if !cp.Effect.IsValid() || !cp.Retry.IsValid() {
		defE, defR := ClassifyCode(cp.Code, cp.Effect, cp.Phase)
		cp.Effect, cp.Retry = cond(cp.Effect.IsValid(), cp.Effect, defE), cond(cp.Retry.IsValid(), cp.Retry, defR)
	}
	if len(f.Details) > 0 {
		cp.Details = maps.Clone(f.Details)
	}
	return &cp
}
func (f *Failure) Wire(redact func(string) string) *Failure {
	if f == nil {
		return nil
	}
	cp := f.Normalized()
	cp.Cause = nil
	if redact != nil {
		cp.Message = cond(cp.Message != "", redact(cp.Message), "")
		if len(cp.Details) > 0 {
			cp.Details = redactAny(cp.Details, redact).(map[string]any)
		}
	}
	return cp
}
func New(code, phase string, effect Effect, retry RetryPolicy, message string, details ...map[string]any) *Failure {
	var d map[string]any
	if len(details) > 0 && len(details[0]) > 0 {
		d = maps.Clone(details[0])
	}
	return (&Failure{code, phase, effect, retry, message, d, nil}).Normalized()
}
func Wrap(cause error, code, phase string, effect Effect, retry RetryPolicy, message string, details ...map[string]any) *Failure {
	if message == "" && cause != nil {
		message = cause.Error()
	}
	f := New(code, phase, effect, retry, message, details...)
	f.Cause = cause
	return f
}
func As(err error) (*Failure, bool) {
	if err == nil {
		return nil, false
	}
	var f *Failure
	if errors.As(err, &f) && f != nil {
		return f.Normalized(), true
	}
	var p Provider
	if errors.As(err, &p) && p != nil {
		if pf := p.CoreFailure(); pf != nil {
			return pf.Normalized(), true
		}
	}
	return nil, false
}
func From(err error) *Failure {
	if err == nil {
		return nil
	}
	if f, ok := As(err); ok {
		return f
	}
	var netErr net.Error
	switch {
	case errors.Is(err, context.Canceled):
		return Wrap(err, "CANCELLED", "", EffectUnknown, RetryNone, err.Error())
	case errors.Is(err, context.DeadlineExceeded) || errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || errors.As(err, &netErr):
		return Wrap(err, "TRANSIENT_NETWORK", "", EffectUnknown, RetryAfterReconcile, err.Error())
	}
	return Wrap(err, "INTERNAL_ERROR", "", EffectUnknown, RetryNone, err.Error())
}
func HasCode(err error, code string) bool {
	f, ok := As(err)
	return ok && strings.TrimSpace(code) != "" && strings.EqualFold(strings.TrimSpace(f.Code), strings.TrimSpace(code))
}
func EffectFromBoolPtr(mayOccur *bool) Effect {
	if mayOccur == nil {
		return ""
	}
	return EffectFromBool(*mayOccur)
}

func wordSet(words string) map[string]struct{} {
	f := strings.Fields(words)
	m := make(map[string]struct{}, len(f))
	for _, w := range f {
		m[w] = struct{}{}
	}
	return m
}
func inSet(m map[string]struct{}, s string) bool {
	_, ok := m[strings.ToUpper(strings.TrimSpace(s))]
	return ok
}

var (
	fatalPreMutationSet     = wordSet(`OPERATION_UNSUPPORTED CREATION_UNSUPPORTED ACTIVATION_UNSUPPORTED BUFFER_CHECK_UNSUPPORTED LANDSCAPE_WRITE_FORBIDDEN CLASS_NOT_TRANSPORTABLE INVALID_ARGUMENTS INVALID_TARGET INVALID_SOURCE INVALID_DDIC_DEFINITION INVALID_DDIC_KIND INVALID_PATH INVALID_ETAG`)
	transientCodeSet        = wordSet(`HTTP_408 HTTP_429 HTTP_502 HTTP_503 HTTP_504 NETWORK_ERROR TRANSIENT_NETWORK TRANSIENT_GATEWAY OPERATION_UNRESOLVED SIDECAR_RESTARTED_DURING_MERGE TIMEOUT`)
	foreignLockSet          = wordSet(`LOCKED_BY_OTHER_TRANSPORT FOREIGN_TRANSPORT SM12_LOCKED OBJECT_LOCKED HTTP_423 TRANSPORT_CONFLICT`)
	notFoundSet             = wordSet(`HTTP_404 NOT_FOUND OBJECT_NOT_FOUND OBJECT_NOT_EXISTING FUNCTION_NOT_FOUND FUNCTION_NOT_EXIST FUNCTION_NOT_EXISTS PROGRAM_NOT_EXISTS TABLE_NOT_AVAILABLE COMPONENT_NOT_FOUND PACKAGE_NOT_FOUND NO_ENTRY VERSION_NOT_FOUND`)
	unsupportedSet          = wordSet(`OPERATION_UNSUPPORTED CREATION_UNSUPPORTED ACTIVATION_UNSUPPORTED BUFFER_CHECK_UNSUPPORTED SAP_MCP_TOOL_UNSUPPORTED`)
	readPhaseSet            = wordSet(`READ PREFLIGHT INSPECT SCOPE VALIDATE MCP_PASSTHROUGH CHECK`)
	effectConfirmedSet      = wordSet(`SAP_PR_CHECKPOINT_PENDING CHECKPOINT_UPDATE_FAILED`)
	effectPartialSet        = wordSet(`PARTIAL_OPERATION MERGE_INCOMPLETE CTS_MISSING READBACK_MISMATCH TRANSPORT_READBACK_MISMATCH`)
	effectUnknownSet        = wordSet(`RECONCILE_UNKNOWN CTS_UNKNOWN OPERATION_UNRESOLVED READBACK_UNVERIFIABLE SAP_PR_PENDING_PUBLICATION TRANSPORT_CREATE_OUTCOME_UNKNOWN AMBIGUOUS_CREATED_TRANSPORT TRANSPORT_LOOKUP_FAILED TRANSPORT_ADOPT_FAILED SUBMISSION_INTERRUPTED UNVERIFIED_RESULT WRITE_NOT_CONFIRMED PACKAGE_NOT_CONFIRMED TRANSPORT_NOT_CONFIRMED SIDECAR_RESTARTED_DURING_MERGE`)
	effectNoneSet           = wordSet(`HTTP_429 HTTP_400 HTTP_401 HTTP_403 HTTP_404 HTTP_412 HTTP_423 STALE_SOURCE SM12_LOCKED FOREIGN_TRANSPORT LOCKED_BY_OTHER_TRANSPORT OBJECT_LOCKED TRANSPORT_CONFLICT TRANSPORT_NOT_MODIFIABLE OWN_TASK_REQUIRED WORKBENCH_REQUEST_REQUIRED TRANSPORT_REQUIRED TRANSPORT_NOT_OWNED TRANSPORT_TASK_NOT_OWNED PACKAGE_REQUIRED PACKAGE_NOT_FOUND OBJECT_NOT_FOUND OBJECT_EXISTS SYNTAX_CHECK_FAILED ABAP_SYNTAX_ERROR ABAP_ACTIVATION_ERROR ATC_GATE_BLOCKED ATC_ACTION_REQUIRED ARCHITECTURE_VIOLATION ARCHITECTURE_CONFIG_ERROR AUTH_FORBIDDEN FORBIDDEN WRITES_DISABLED WRITE_DISABLED CONFIRMATION_REQUIRED UNCHANGED CANCELLED SAP_PR_SCOPE_MISSING SAP_PR_SCOPE_MISMATCH SAP_PR_GRANT_INVALID SAP_PR_INVALID_STATE SAP_PR_HEAD_SHA_MISMATCH SAP_PR_PARENT_NOT_MERGED SAP_PR_PARENT_CLOSED SAP_PR_PARENT_NOT_FOUND SAP_PR_NOT_FOUND SAP_PR_BLOB_NOT_FOUND SAP_PR_INVALID_BASE_ENV SAP_PR_TARGET_AMBIGUOUS SAP_PR_DEPENDENCY_CYCLE SAP_PR_CROSS_PROFILE_DEPENDENCY SAP_PR_MERGE_IN_PROGRESS SAP_PR_STALE_EXECUTION SAP_PR_EXECUTION_CONFLICT SAP_PR_TRANSPORT_CHANGE_BLOCKED SAP_PR_POST_ATC_STALE THREAD_REQUIRED THREAD_SCOPE_MISMATCH INVALID_BINDING_PARAMS PROFILE_NOT_FOUND PROFILE_UNVERIFIED PROFILE_ROUTE_CHANGED TEST_READ_ONLY PRD_READ_ONLY LANDSCAPE_ENV_NOT_CONFIGURED LANDSCAPE_ENV_UNKNOWN LANDSCAPE_CAPABILITY_DENIED ENV_POLICY_DENIED ENV_POLICY_CONFIRM_REQUIRED SANDBOX_COMMIT_UNSUPPORTED PROFILE_OVERRIDE_FORBIDDEN APPROVAL_TOKEN_INVALID NO_ENTRY VERSION_NOT_FOUND SAP_MCP_TOOL_UNSUPPORTED RESPONSE_TOO_LARGE`)
	retryAfterUserActionSet = wordSet(`SAP_PR_CHECKPOINT_PENDING CHECKPOINT_UPDATE_FAILED STALE_SOURCE HTTP_412 HTTP_409 SM12_LOCKED FOREIGN_TRANSPORT LOCKED_BY_OTHER_TRANSPORT OBJECT_LOCKED HTTP_423 TRANSPORT_CONFLICT ABAP_SYNTAX_ERROR ABAP_ACTIVATION_ERROR SYNTAX_CHECK_FAILED ACTIVATION_FAILED POST_WRITE_CHECK_FAILED POST_ACTIVATION_CHECK_FAILED ATC_GATE_BLOCKED ATC_ACTION_REQUIRED ARCHITECTURE_VIOLATION ARCHITECTURE_CONFIG_ERROR CTS_MISSING CTS_UNKNOWN CTS_PRECHECK_FAILED OWN_TASK_REQUIRED WORKBENCH_REQUEST_REQUIRED TRANSPORT_REQUIRED TRANSPORT_NOT_MODIFIABLE TRANSPORT_NOT_OWNED TRANSPORT_TASK_NOT_OWNED SAP_PR_SCOPE_MISSING SAP_PR_SCOPE_MISMATCH SAP_PR_GRANT_INVALID SAP_PR_PARENT_NOT_MERGED SAP_PR_HEAD_SHA_MISMATCH SAP_PR_TRANSPORT_CHANGE_BLOCKED SAP_PR_PENDING_PUBLICATION RECONCILE_UNKNOWN TRANSPORT_CREATE_OUTCOME_UNKNOWN AMBIGUOUS_CREATED_TRANSPORT TRANSPORT_LOOKUP_FAILED TRANSPORT_ADOPT_FAILED READBACK_MISMATCH READBACK_UNVERIFIABLE TRANSPORT_READBACK_MISMATCH CONFIRMATION_REQUIRED THREAD_REQUIRED PROFILE_NOT_FOUND PROFILE_UNVERIFIED PROFILE_ROUTE_CHANGED`)
	retryNoneSet            = wordSet(`CANCELLED AUTH_FORBIDDEN FORBIDDEN HTTP_401 HTTP_403 MERGE_INCOMPLETE SAP_PR_BLOB_NOT_FOUND SAP_PR_INVALID_STATE SAP_PR_STALE_EXECUTION SAP_PR_EXECUTION_CONFLICT SAP_PR_MERGE_IN_PROGRESS SAP_PR_POST_ATC_STALE SAP_PR_PARENT_CLOSED SAP_PR_NOT_FOUND`)
)

func IsFatalPreMutationCode(code string) bool { return inSet(fatalPreMutationSet, code) }
func IsForeignLockCode(code string) bool      { return inSet(foreignLockSet, code) }
func IsNotFoundCode(code string) bool         { return inSet(notFoundSet, code) }
func IsUnsupportedCode(code string) bool      { return inSet(unsupportedSet, code) }
func IsStaleSourceCode(code string) bool {
	u := strings.ToUpper(strings.TrimSpace(code))
	return u == "STALE_SOURCE" || u == "HTTP_412"
}
func IsTransientCode(code string) bool {
	u := strings.ToUpper(strings.TrimSpace(code))
	return inSet(transientCodeSet, u) || strings.HasPrefix(u, "GATEWAY_")
}

func ClassifyCode(code string, knownEffect Effect, phase string) (Effect, RetryPolicy) {
	u, eff := strings.ToUpper(strings.TrimSpace(code)), knownEffect
	if !eff.IsValid() {
		switch {
		case inSet(effectConfirmedSet, u):
			eff = EffectConfirmed
		case inSet(effectPartialSet, u):
			eff = EffectPartial
		case inSet(effectUnknownSet, u):
			eff = EffectUnknown
		case inSet(effectNoneSet, u) || IsFatalPreMutationCode(u) || strings.HasPrefix(u, "LANDSCAPE_") || strings.HasPrefix(u, "ENV_POLICY_") || strings.HasPrefix(u, "BINDING_") || (IsTransientCode(u) && inSet(readPhaseSet, phase)):
			eff = EffectNone
		default:
			eff = EffectUnknown
		}
	}
	switch {
	case u == "HTTP_429":
		return eff, cond(eff == EffectNone, RetrySafe, RetryAfterReconcile)
	case inSet(retryAfterUserActionSet, u):
		return eff, RetryAfterUserAction
	case u == "INVALID_RESPONSE" || u == "RESPONSE_TOO_LARGE":
		return eff, cond(eff.MayHaveMutated(), RetryAfterReconcile, RetryNone)
	case IsFatalPreMutationCode(u) || strings.HasPrefix(u, "LANDSCAPE_") || strings.HasPrefix(u, "ENV_POLICY_") || inSet(retryNoneSet, u):
		return eff, RetryNone
	case IsTransientCode(u):
		return eff, cond(eff == EffectNone && inSet(readPhaseSet, phase), RetrySafe, RetryAfterReconcile)
	case strings.Contains(u, "SYNTAX") || strings.Contains(u, "ACTIVATION"):
		return eff, RetryAfterUserAction
	}
	return eff, RetryNone
}
func mapSlice[T any](in []T, fn func(T) T) []T {
	out := make([]T, len(in))
	for i, x := range in {
		out[i] = fn(x)
	}
	return out
}
func redactAny(v any, redact func(string) string) any {
	switch x := v.(type) {
	case string:
		return redact(x)
	case map[string]any:
		out := make(map[string]any, len(x))
		for k, val := range x {
			out[k] = redactAny(val, redact)
		}
		return out
	case []any:
		return mapSlice(x, func(i any) any { return redactAny(i, redact) })
	case []string:
		return mapSlice(x, redact)
	case []map[string]any:
		return mapSlice(x, func(m map[string]any) map[string]any { return redactAny(m, redact).(map[string]any) })
	}
	return v
}
