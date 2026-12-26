package views

import (
	"context"
	"encoding/json"
	"errors"
	"math"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/domain/abap"
	"sap-ade-sidecar/internal/domain/failure"
	"sap-ade-sidecar/internal/sap"
)

var (
	ErrSnapshotNotOpen   = errors.New("The SAP ADE snapshot is no longer open.")
	sourceObjectRe       = regexp.MustCompile(`(?i)^` + abap.ObjectIdentifier + `$`)
	canonicalTypeAliases = map[string]string{
		"CLASS": "CLAS", "CLAS": "CLAS", "INTERFACE": "INTF", "INTF": "INTF", "PROGRAM": "PROG", "REPORT": "PROG", "PROG": "PROG",
		"INCLUDE": "INCL", "INCL": "INCL", "FUNCTION_GROUP": "FUGR", "FUGR": "FUGR", "FUNCTION": "FUNC", "FUNC": "FUNC",
		"PACKAGE": "DEVC", "DEVC": "DEVC", "STRUCTURE": "TABL", "STRU": "TABL", "TABLE": "TABL", "TABL": "TABL",
		"DATA_ELEMENT": "DTEL", "DTEL": "DTEL", "DOMAIN": "DOMA", "DOMA": "DOMA", "TABLE_TYPE": "TTYP", "TTYP": "TTYP",
		"MESSAGE_CLASS": "MSAG", "MSAG": "MSAG", "LOCK_OBJECT": "ENQU", "ENQU": "ENQU", "SEARCH_HELP": "SHLP", "SHLP": "SHLP",
		"ENHO": "ENHO", "VIEW": "VIEW", "TRANSPORT": "TRKORR", "TRKORR": "TRKORR",
	}
)

func CanonicalObjectType(raw string) string {
	t := strings.ToUpper(strings.TrimSpace(raw))
	return firstNonEmptyStr(canonicalTypeAliases[t], t)
}

type (
	Profile struct {
		ID, Name, Label, System, Client, BaseURL, Env, Tier string
		ReadOnly                                            bool
		AllowWrites                                         *bool
		User, Password                                      string
		AllowedNamespaces                                   map[string]bool
		Timeout                                             time.Duration
	}
	Workspace struct {
		ID, Name, Path, Branch, Project, Kind, HostID string
	}
	BaselineRecord struct {
		SHA, Etag, Hash, Transport, PackageName string
		Paths                                   []string
		Repository                              bool
	}
	SavedBinding struct {
		Profile    Profile
		Transports []string
		Baselines  map[string]BaselineRecord
		ForkCommit string
		Detached   bool
	}
	BoundContext struct {
		Workspace Workspace
		Profile   Profile
		Saved     SavedBinding
		Timeout   time.Duration
	}
	SAPError struct {
		SAPCode, Message, Phase string
		Effect                  failure.Effect
		Retry                   failure.RetryPolicy
		Cause                   error
	}
	SourceTarget struct {
		Type string `json:"type"`
		Name string `json:"name"`
	}
	SapReadFunc  func(ctx context.Context, profile Profile, tool string, args map[string]any) (map[string]any, error)
	FocusChecker func(ctx context.Context, workspaceID string) error
)

func SameRoute(a, b Profile) bool {
	if strings.TrimSpace(a.System) != strings.TrimSpace(b.System) || strings.TrimSpace(a.Client) != strings.TrimSpace(b.Client) {
		return false
	}
	if ua, errA := canonical.GatewayURL(a.BaseURL, false); errA == nil {
		if ub, errB := canonical.GatewayURL(b.BaseURL, false); errB == nil {
			return ua == ub
		}
	}
	return strings.TrimRight(strings.TrimSpace(a.BaseURL), "/") == strings.TrimRight(strings.TrimSpace(b.BaseURL), "/")
}

func (e *SAPError) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.Cause
}
func (e *SAPError) SAPErrorCode() string {
	if e == nil {
		return ""
	}
	return e.SAPCode
}
func (e *SAPError) Error() string {
	if e == nil {
		return ""
	}
	return firstNonEmptyStr(e.Message, e.SAPCode)
}
func (e *SAPError) CoreFailure() *failure.Failure {
	if e == nil {
		return nil
	}
	var inner *failure.Failure
	var innerCode, innerPhase string
	var details map[string]any
	if e.Cause != nil {
		if inner, _ = failure.As(e.Cause); inner != nil {
			innerCode, innerPhase, details = inner.Code, inner.Phase, inner.Details
		}
	}
	code, phase, eff, retry := firstNonEmptyStr(e.SAPCode, innerCode, "SAP_ERROR"), firstNonEmptyStr(e.Phase, innerPhase, "read"), e.Effect, e.Retry
	if !eff.IsValid() && inner != nil && inner.Effect.IsValid() {
		eff = inner.Effect
	}
	if !eff.IsValid() {
		eff = failure.EffectNone
	}
	if !retry.IsValid() && inner != nil && inner.Retry.IsValid() && (strings.EqualFold(code, inner.Code) || strings.TrimSpace(e.SAPCode) == "") {
		retry = inner.Retry
	}
	return (&failure.Failure{Code: code, Phase: phase, Effect: eff, Retry: retry, Message: e.Message, Details: details, Cause: e.Cause}).Normalized()
}
func (e *SAPError) As(target any) bool {
	if t, ok := target.(**failure.Failure); ok && e != nil {
		*t = e.CoreFailure()
		return true
	}
	return false
}
func (e *SAPError) Is(target error) bool { return e != nil && e.CoreFailure().Is(target) }
func SAPErrorCode(err error) string {
	var se *SAPError
	if errors.As(err, &se) {
		return se.SAPCode
	}
	var te *sap.ToolError
	if errors.As(err, &te) {
		return te.Code
	}
	return ""
}
func checkFocus(ctx context.Context, requireFocus FocusChecker, workspaceID string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if requireFocus != nil {
		if err := requireFocus(ctx, workspaceID); err != nil {
			return err
		}
	}
	return ctx.Err()
}
func ParseSourceTarget(objType, name string) (SourceTarget, bool) {
	kind, ok := abap.NormalizeSourceType(objType)
	normName := strings.TrimSpace(name)
	if !ok || normName == "" || !sourceObjectRe.MatchString(normName) {
		return SourceTarget{}, false
	}
	return SourceTarget{Type: kind, Name: strings.ToUpper(normName)}, true
}
func SourceText(lines []string) string {
	if len(lines) == 0 {
		return ""
	}
	return strings.Join(lines, "\n") + "\n"
}

func typedField[T any](m map[string]any, key string) (T, bool) {
	var zero T
	if m == nil {
		return zero, false
	}
	v, ok := m[key].(T)
	return v, ok
}
func strField(m map[string]any, key string) (string, bool) { return typedField[string](m, key) }
func boolField(m map[string]any, key string) (bool, bool)  { return typedField[bool](m, key) }
func mapField(m map[string]any, key string) (map[string]any, bool) {
	return typedField[map[string]any](m, key)
}
func sliceField(m map[string]any, key string) ([]any, bool) { return typedField[[]any](m, key) }
func strVal(m map[string]any, key string) string            { s, _ := strField(m, key); return s }
func boolVal(m map[string]any, key string) bool             { b, _ := boolField(m, key); return b }
func mapVal(m map[string]any, key string) map[string]any    { v, _ := mapField(m, key); return v }
func sliceVal(m map[string]any, key string) []any           { v, _ := sliceField(m, key); return v }

func parseExactInt(val any, allowStr bool) (int, bool) {
	switch n := val.(type) {
	case int:
		return n, true
	case int64:
		return int(n), n >= math.MinInt && n <= math.MaxInt
	case float64:
		return int(n), !math.IsNaN(n) && !math.IsInf(n, 0) && math.Trunc(n) == n && float64(int(n)) == n
	case json.Number:
		i, err := n.Int64()
		return int(i), err == nil && i >= math.MinInt && i <= math.MaxInt
	case string:
		if allowStr {
			i, err := strconv.Atoi(strings.TrimSpace(n))
			return i, err == nil
		}
	}
	return 0, false
}
func parseDdicInt(val any) *int {
	if f, ok := val.(float64); ok && f > float64(math.MaxInt32) {
		return nil
	}
	if i, ok := parseExactInt(val, true); ok && i >= 0 {
		return &i
	}
	return nil
}
func parseStringSlice(v any) ([]string, bool) {
	arr, ok := v.([]any)
	if !ok {
		return nil, false
	}
	out := make([]string, len(arr))
	for i, item := range arr {
		s, ok := item.(string)
		if !ok {
			return nil, false
		}
		out[i] = s
	}
	return out, true
}
func parseTimestampRFC3339(raw string) (time.Time, bool) {
	trimmed := strings.TrimSpace(raw)
	for _, layout := range []string{time.RFC3339Nano, time.RFC3339} {
		if parsed, err := time.Parse(layout, trimmed); err == nil {
			return parsed, true
		}
	}
	return time.Time{}, false
}
func firstNonEmptyStr(vals ...string) string {
	for _, v := range vals {
		if t := strings.TrimSpace(v); t != "" {
			return t
		}
	}
	return ""
}
func sortedMapKeys[V any](m map[string]V) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return keys
}
func shallowCopyMap(src map[string]any, extraCap int) map[string]any {
	out := make(map[string]any, len(src)+extraCap)
	for k, v := range src {
		out[k] = v
	}
	return out
}
