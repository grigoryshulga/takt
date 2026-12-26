package sappr

import (
	"cmp"
	"context"
	"errors"
	"maps"
	"strings"

	"sap-ade-sidecar/internal/domain/failure"
)

const (
	ErrCodeScopeMissing                        = "SAP_PR_SCOPE_MISSING"
	ErrCodeScopeMismatch                       = "SAP_PR_SCOPE_MISMATCH"
	ScopeErrorMissingBinding    ScopeErrorKind = "missing_binding"
	ScopeErrorMismatchedBinding ScopeErrorKind = "mismatched_binding"
)

type (
	ScopeErrorKind string
	PRScopeError   struct {
		Kind                    ScopeErrorKind
		Field, Expected, Actual string
		Domain                  *DomainError
	}
	PRExecutionScope struct {
		WorkspaceID      string `json:"workspaceId"`
		OwnerThreadID    string `json:"ownerThreadId"`
		ProfileID        string `json:"profileId"`
		RouteFingerprint string `json:"routeFingerprint,omitempty"`
		System           string `json:"system,omitempty"`
		Client           string `json:"client,omitempty"`
		LegacyFallback   bool   `json:"legacyFallback,omitempty"`
	}
	executionScopeCtxKey struct{}
	ScopeResolverBackend interface {
		ResolveExecutionScope(context.Context, *SapPullRequest) (PRExecutionScope, error)
	}
)

func (e *PRScopeError) Error() string {
	if e == nil || e.Domain == nil {
		return ""
	}
	return e.Domain.Error()
}
func (e *PRScopeError) Unwrap() error {
	if e == nil || e.Domain == nil {
		return nil
	}
	return e.Domain
}
func newScopeError(kind ScopeErrorKind, code, defCode, field, exp, act, msg string, details map[string]any) *PRScopeError {
	m := make(map[string]any, len(details)+4)
	maps.Copy(m, details)
	m["scopeError"] = string(kind)
	for _, kv := range [][2]string{{"field", field}, {"expected", exp}, {"actual", act}} {
		if kv[1] != "" {
			m[kv[0]] = kv[1]
		}
	}
	return &PRScopeError{kind, field, exp, act, NewDomainFailure(cmp.Or(strings.TrimSpace(code), defCode), "scope", failure.EffectNone, failure.RetryAfterUserAction, msg, m)}
}
func NewScopeMissingError(code, field, msg string, details map[string]any) *PRScopeError {
	return newScopeError(ScopeErrorMissingBinding, code, ErrCodeScopeMissing, field, "", "", msg, details)
}
func NewScopeMismatchError(code, field, exp, act, msg string, details map[string]any) *PRScopeError {
	return newScopeError(ScopeErrorMismatchedBinding, code, ErrCodeScopeMismatch, field, exp, act, msg, details)
}
func IsScopeErrorKind(err error, kind ScopeErrorKind) bool {
	var se *PRScopeError
	return errors.As(err, &se) && se != nil && se.Kind == kind
}
func checkScopeField(field, expRaw, actRaw, msg string, fold bool, extra map[string]any) error {
	exp, act := strings.TrimSpace(expRaw), strings.TrimSpace(actRaw)
	if exp != "" && ((fold && !strings.EqualFold(act, exp)) || (!fold && act != exp)) {
		return NewScopeMismatchError(ErrCodeScopeMismatch, field, exp, act, msg, extra)
	}
	return nil
}
func (s PRExecutionScope) ValidateAgainst(a PRExecutionScope) error {
	for _, c := range []struct {
		f, e, a, m string
		fold       bool
		ex         map[string]any
	}{
		{"workspace", s.WorkspaceID, a.WorkspaceID, "Workspace привязки не совпадает с областью выполнения PR.", false, nil},
		{"owner_thread", s.OwnerThreadID, a.OwnerThreadID, "Тред-владелец привязки не совпадает с областью выполнения PR.", false, nil},
		{"profile", s.ProfileID, a.ProfileID, "SAP-профиль привязки не совпадает с профилем выполнения PR.", false, map[string]any{"expectedProfileId": strings.TrimSpace(s.ProfileID), "actualProfileId": strings.TrimSpace(a.ProfileID)}},
		{"route", s.RouteFingerprint, a.RouteFingerprint, "Маршрут SAP-профиля изменился относительно зафиксированной области выполнения PR.", false, map[string]any{"expectedRouteFingerprint": strings.TrimSpace(s.RouteFingerprint), "actualRouteFingerprint": strings.TrimSpace(a.RouteFingerprint)}},
		{"system", s.System, a.System, "SAP-система привязки не совпадает с областью выполнения PR.", true, nil},
		{"client", s.Client, a.Client, "Мандант SAP привязки не совпадает с областью выполнения PR.", false, nil},
	} {
		if err := checkScopeField(c.f, c.e, c.a, c.m, c.fold, c.ex); err != nil {
			return err
		}
	}
	return nil
}
func (s PRExecutionScope) ValidateAgainstPR(ws, owner, prof string) error {
	for _, c := range []struct {
		f, e, a, m string
		ex         map[string]any
	}{
		{"workspace", ws, s.WorkspaceID, "Workspace области выполнения не совпадает с workspace PR.", nil},
		{"owner_thread", owner, s.OwnerThreadID, "Тред области выполнения не совпадает с владельцем PR.", nil},
		{"profile", prof, s.ProfileID, "Профиль области выполнения не совпадает с профилем PR.", map[string]any{"prProfileId": strings.TrimSpace(prof), "scopeProfileId": strings.TrimSpace(s.ProfileID)}},
	} {
		if err := checkScopeField(c.f, c.e, c.a, c.m, false, c.ex); err != nil {
			return err
		}
	}
	return nil
}
func WithExecutionScope(ctx context.Context, scope PRExecutionScope) context.Context {
	return context.WithValue(cmp.Or(ctx, context.Background()), executionScopeCtxKey{}, scope)
}
func ExecutionScopeFromContext(ctx context.Context) (PRExecutionScope, bool) {
	if ctx == nil {
		return PRExecutionScope{}, false
	}
	s, ok := ctx.Value(executionScopeCtxKey{}).(PRExecutionScope)
	return s, ok
}
