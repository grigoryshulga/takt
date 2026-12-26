package operations

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"

	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/domain/abap"
	"sap-ade-sidecar/internal/domain/diagnostics"
	"sap-ade-sidecar/internal/domain/failure"
	"sap-ade-sidecar/internal/operations/spec"
)

const (
	NewTransportSentinel    = "$NEW_TRANSPORT"
	CodeATCGateBlocked      = "ATC_GATE_BLOCKED"
	CodeOperationUnresolved = "SAP_OPERATION_UNRESOLVED"
	CodeAgentReviewNotFound = "SAP_AGENT_REVIEW_NOT_FOUND"
	ClassTextsWholeReason   = "Class descriptions require whole-class CTS registration (R3TR CLAS)"
)

var (
	Mutations = func() map[string]string {
		items := spec.Registry().Mutations()
		m := make(map[string]string, len(items))
		for _, s := range items {
			m[s.Name] = s.PreviewTool
		}
		return m
	}()
	ClassPartKeys        = map[string]string{"locals_def": "CINC CCDEF", "locals_imp": "CINC CCIMP", "macros": "CINC CCMAC", "testclasses": "CINC CCAU"}
	ctsNumberPattern     = regexp.MustCompile(`^[A-Z0-9]{1,20}$`)
	workbenchUserPattern = regexp.MustCompile(`^[A-Z0-9_.@/-]{1,40}$`)
	whitespacePattern    = regexp.MustCompile(`\s+`)
	visibilityMap        = map[string]string{"2": "PUBLIC", "1": "PROTECTED", "0": "PRIVATE"}
	lifecycleTargetSpecs = map[string][2]string{
		"sap_write_class_texts": {"CLASS", "name"}, "sap_create_class_component": {"CLASS", "name"},
		"sap_move_method_visibility": {"CLASS", "name"}, "sap_write_class_part": {"CLASS", "name"},
		"sap_delete_class_component": {"CLASS", "name"}, "sap_create_interface_component": {"INTERFACE", "name"},
		"sap_create_function_group": {"FUGR", "functionGroup"}, "sap_create_function_module": {"FUNCTION", "functionName"},
		"sap_delete_editor_buffer": {"FUNCTION", "name"}, "sap_patch_structure": {"STRUCTURE", "name"},
	}
)

type SAPError struct {
	Message, SAPCode, ReviewState, Phase, Transport, Number, WorkspaceID, PlanID string
	MutationMayHaveOccur, Responded                                              *bool
	Effect                                                                       failure.Effect
	Retry                                                                        failure.RetryPolicy
	Status                                                                       int
	ObjectAbsent, PreserveMessage                                                bool
	Details, Evidence                                                            map[string]any
	Cause                                                                        error
}

func (e *SAPError) Error() string {
	if e == nil {
		return ""
	}
	return e.Message
}
func (e *SAPError) SAPErrorCode() string {
	if e == nil {
		return ""
	}
	return e.SAPCode
}
func (e *SAPError) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.Cause
}
func (e *SAPError) MutationMayHaveOccurred() *bool {
	if e == nil {
		return nil
	}
	if e.MutationMayHaveOccur != nil {
		return boolPtr(*e.MutationMayHaveOccur)
	}
	if e.Effect.IsValid() {
		return boolPtr(e.Effect.MayHaveMutated())
	}
	return nil
}
func (e *SAPError) CoreFailure() *failure.Failure {
	if e == nil {
		return nil
	}
	var inner *failure.Failure
	var innerCode, innerPhase string
	if e.Cause != nil {
		if inner, _ = failure.As(e.Cause); inner != nil {
			innerCode, innerPhase = inner.Code, inner.Phase
		}
	}
	code, phase, eff, retry := firstNonEmptyOp(e.SAPCode, innerCode, "SAP_ERROR"), firstNonEmptyOp(e.Phase, innerPhase), e.Effect, e.Retry
	if !eff.IsValid() {
		if rawEff := failure.Effect(strField(e.Details, "effect")); rawEff.IsValid() {
			eff = rawEff
		} else if e.MutationMayHaveOccur != nil {
			eff = failure.EffectFromBool(*e.MutationMayHaveOccur)
		} else if inner != nil && inner.Effect.IsValid() {
			eff = inner.Effect
		}
	}
	if !retry.IsValid() {
		if rawRetry := failure.RetryPolicy(strField(e.Details, "retry")); rawRetry.IsValid() {
			retry = rawRetry
		} else if inner != nil && inner.Retry.IsValid() && (strings.EqualFold(code, inner.Code) || strings.TrimSpace(e.SAPCode) == "") {
			retry = inner.Retry
		}
	}
	return (&failure.Failure{Code: code, Phase: phase, Effect: eff, Retry: retry, Message: e.Message, Details: e.Details, Cause: e.Cause}).Normalized()
}
func (e *SAPError) As(target any) bool {
	if t, ok := target.(**failure.Failure); e != nil && ok {
		*t = e.CoreFailure()
		return true
	}
	return false
}
func (e *SAPError) Is(target error) bool { return e != nil && e.CoreFailure().Is(target) }

func boolPtr(v bool) *bool { return &v }
func NewPreMutationError(code, message string) *SAPError {
	return &SAPError{SAPCode: code, Message: message, MutationMayHaveOccur: boolPtr(false)}
}
func AsSAPError(err error) (*SAPError, bool) { var se *SAPError; return se, errors.As(err, &se) }
func EnsurePreMutationError(err error) error {
	if err == nil {
		return nil
	}
	if direct, ok := err.(*SAPError); ok && direct != nil {
		if direct.MutationMayHaveOccur != nil && !*direct.MutationMayHaveOccur {
			return direct
		}
		cp := *direct
		cp.MutationMayHaveOccur = boolPtr(false)
		return &cp
	}
	if se, ok := AsSAPError(err); ok {
		cp := *se
		cp.Message, cp.MutationMayHaveOccur, cp.Cause = err.Error(), boolPtr(false), err
		return &cp
	}
	return &SAPError{Message: err.Error(), MutationMayHaveOccur: boolPtr(false), Cause: err}
}
func SapObjectAbsent(err error) bool {
	se, ok := AsSAPError(err)
	return ok && se.SAPCode == "HTTP_404" && se.Status == 404 && se.ObjectAbsent
}
func IsNewTransportSentinel(value string) bool {
	return strings.EqualFold(strings.TrimSpace(value), NewTransportSentinel)
}
func SapPrincipalDigest(user string) string {
	if n := strings.ToUpper(strings.TrimSpace(user)); n != "" {
		return canonical.Hash(n)
	}
	return ""
}

type ToolCaller func(ctx context.Context, name string, args map[string]any) (any, error)
type ToolDef struct {
	Name        string         `json:"name"`
	Description string         `json:"description,omitempty"`
	InputSchema map[string]any `json:"inputSchema"`
	Annotations map[string]any `json:"annotations,omitempty"`
}
type Session struct {
	Call                  func(ctx context.Context, name string, args map[string]any, boundary ...func(context.Context) error) (any, error)
	List                  func(ctx context.Context) ([]ToolDef, error)
	PrefetchOccupancies   func(ctx context.Context, targets []map[string]any) (context.Context, error)
	CheckOperationSupport func(ctx context.Context, operation, transport string) error
	Principal             string
	RedactText            func(string) string
	HasCredentialText     func(string) bool
}
type SessionOptions struct{ BindPrincipal bool }
type WorkspaceRef struct {
	ID     string `json:"id"`
	Kind   string `json:"kind,omitempty"`
	HostID string `json:"hostId,omitempty"`
	Path   string `json:"path,omitempty"`
}
type ProfileConfig struct {
	ID, System, Client, BaseURL, Env, Environment, Label, Name, Tier, Verification string
	AllowedNamespaces                                                              []string
	Credentials                                                                    diagnostics.Credentials
	UserFile, PasswordFile                                                         string
	ATCGateMode, ATCGateThreshold, ATCGateAction, DefaultCheckVariant              string
}
type BaselineRecord struct {
	SHA    string `json:"sha"`
	System string `json:"system,omitempty"`
	Client string `json:"client,omitempty"`
	ETag   string `json:"etag,omitempty"`
	Hash   string `json:"hash,omitempty"`
}
type SavedWorkspace struct {
	Profile    *ProfileConfig            `json:"profile,omitempty"`
	Transports []string                  `json:"transports,omitempty"`
	Baselines  map[string]BaselineRecord `json:"baselines,omitempty"`
}
type WorkspaceContext struct {
	Workspace  WorkspaceRef    `json:"workspace"`
	ThreadID   string          `json:"threadId,omitempty"`
	Profile    *ProfileConfig  `json:"profile,omitempty"`
	Saved      *SavedWorkspace `json:"saved,omitempty"`
	Executable string          `json:"executable,omitempty"`
}

type CTSEntry struct {
	Trkorr     string  `json:"trkorr"`
	Owner      string  `json:"owner"`
	Modifiable bool    `json:"modifiable"`
	Part       *string `json:"part"`
	Task       *string `json:"task"`
	Text       string  `json:"text,omitempty"`
}
type WorkbenchTaskInfo struct {
	User  string   `json:"user"`
	Tasks []string `json:"tasks"`
}
type ObjectStatusOptions struct {
	RequireLocks, RequireOccupancy *bool
	AllowLocked, RequirePackage    bool
}
type CTSAdmissionInput struct {
	Status, Target                                    map[string]any
	Request                                           *WorkbenchTaskInfo
	RequestTask, Transport, Mode, Method, WholeReason string
	Parts                                             []string
	Admit                                             *bool
	AllowLocked                                       bool
}
type CTSAdmissionResult struct {
	Request              *WorkbenchTaskInfo `json:"request,omitempty"`
	TaskBefore           string             `json:"taskBefore,omitempty"`
	User                 string             `json:"user,omitempty"`
	Tasks                []string           `json:"tasks,omitempty"`
	Task                 string             `json:"task,omitempty"`
	PackageName          string             `json:"packageName,omitempty"`
	Entries              []CTSEntry         `json:"entries"`
	CTSScope             string             `json:"ctsScope,omitempty"`
	CTSParts             []string           `json:"ctsParts,omitempty"`
	ForeignDisjointParts []map[string]any   `json:"foreignDisjointParts,omitempty"`
}
type ClassPartReadResult struct {
	Present bool
	Lines   []string
	ETag    string
}
type ClassPartsReadOptions struct {
	Parts                          []string
	RequireETag, TrustSourceLocals bool
	ExpectedHash                   string
}

func firstNonEmptyOp(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return v
		}
	}
	return ""
}
func asMap(v any) map[string]any { m, _ := v.(map[string]any); return m }
func mapField(m map[string]any, key string) map[string]any {
	if m == nil {
		return nil
	}
	v, _ := m[key].(map[string]any)
	return v
}
func strField(m map[string]any, key string) string {
	if m == nil {
		return ""
	}
	s, _ := m[key].(string)
	return s
}
func boolField(m map[string]any, key string) bool {
	if m == nil {
		return false
	}
	b, _ := m[key].(bool)
	return b
}
func upperTrim(v any) string { s, _ := v.(string); return strings.ToUpper(strings.TrimSpace(s)) }
func toAnySlice(v any) ([]any, bool) {
	if s, ok := v.([]any); ok {
		return s, true
	}
	return nil, false
}
func toStringSlice(v any) ([]string, bool) {
	switch x := v.(type) {
	case []string:
		return x, true
	case []any:
		out := make([]string, len(x))
		for i, item := range x {
			s, ok := item.(string)
			if !ok {
				return nil, false
			}
			out[i] = s
		}
		return out, true
	default:
		return nil, false
	}
}
func intField(m map[string]any, key string) (int, bool) {
	if m == nil {
		return 0, false
	}
	switch v := m[key].(type) {
	case int:
		return v, true
	case int64:
		return int(v), true
	case float64:
		if float64(int(v)) == v {
			return int(v), true
		}
	}
	return 0, false
}
func normalizeCTSPartKey(raw string) string {
	return whitespacePattern.ReplaceAllString(strings.ToUpper(strings.TrimSpace(raw)), " ")
}
func partKeyOf(part *string) string {
	if part == nil {
		return ""
	}
	return normalizeCTSPartKey(*part)
}
func normTargetTransport(transport string) string {
	if t := upperTrim(transport); !IsNewTransportSentinel(t) {
		return t
	}
	return ""
}
func uniqueSortedCTSParts(parts []string) []string {
	seen, out := make(map[string]struct{}, len(parts)), make([]string, 0, len(parts))
	for _, raw := range parts {
		if k := normalizeCTSPartKey(raw); k != "" {
			if _, dup := seen[k]; !dup {
				seen[k] = struct{}{}
				out = append(out, k)
			}
		}
	}
	if len(out) == 0 {
		return nil
	}
	sort.Strings(out)
	return out
}
func SectionCTSParts(section string) []string {
	switch strings.ToUpper(strings.TrimSpace(section)) {
	case "PUBLIC", "2":
		return []string{"CLSD", "CPUB"}
	case "PROTECTED", "1":
		return []string{"CPRO"}
	case "PRIVATE", "0":
		return []string{"CPRI"}
	default:
		return nil
	}
}
func TargetCTSParts(target map[string]any) []string {
	if target == nil || (upperTrim(target["type"]) != "" && upperTrim(target["type"]) != "CLASS") {
		return nil
	}
	if m := upperTrim(target["method"]); m != "" {
		return []string{"METH " + m}
	}
	if s := strField(target, "section"); s != "" {
		return SectionCTSParts(s)
	}
	if k, ok := ClassPartKeys[strings.ToLower(strings.TrimSpace(strField(target, "part")))]; ok {
		return []string{k}
	}
	return nil
}
func visibilityOf(v any) string {
	u := upperTrim(v)
	if mapped, ok := visibilityMap[u]; ok {
		return mapped
	}
	return u
}
func LifecycleTarget(name string, args map[string]any) map[string]any {
	if pair, ok := lifecycleTargetSpecs[name]; ok {
		return map[string]any{"type": pair[0], "name": upperTrim(args[pair[1]])}
	}
	switch name {
	case "sap_delete_ddic":
		typ := upperTrim(args["type"])
		if canon, ok := abap.NormalizeDDICType(typ); ok {
			typ = canon
		}
		return map[string]any{"type": typ, "name": upperTrim(args["name"])}
	case "sap_move_object_package", "sap_delete_object":
		return map[string]any{"type": upperTrim(args["type"]), "name": upperTrim(args["name"])}
	case "sap_install_bridge":
		return map[string]any{"type": "FUGR", "name": "ZMCP_BRIDGE"}
	default:
		return nil
	}
}
func OperationCTSParts(name string, args, summary map[string]any) (string, []string, string) {
	pick := func(keys ...string) string {
		for _, k := range keys {
			if v := firstNonEmptyOp(upperTrim(args[k]), upperTrim(summary[k])); v != "" {
				return v
			}
		}
		return ""
	}
	ret := func(collected []string) (string, []string, string) {
		if parts := uniqueSortedCTSParts(collected); len(parts) > 0 {
			return "granular", parts, ""
		}
		return "whole", nil, ""
	}
	switch name {
	case "sap_write_source", "sap_preview_write":
		target := mapField(summary, "target")
		if target == nil && args != nil {
			target = map[string]any{"type": args["type"], "name": args["name"], "method": args["method"], "section": args["section"], "part": args["part"]}
		}
		return ret(TargetCTSParts(target))
	case "sap_write_class_part":
		if key, ok := ClassPartKeys[strings.ToLower(pick("part"))]; ok {
			return "granular", []string{key}, ""
		}
	case "sap_write_class_blocks", "sap_preview_class_blocks":
		var collected []string
		for _, raw := range func() []any { s, _ := toAnySlice(args["sections"]); return s }() {
			collected = append(collected, SectionCTSParts(strField(asMap(raw), "section"))...)
		}
		for _, raw := range func() []any { s, _ := toAnySlice(args["methods"]); return s }() {
			if meth := upperTrim(asMap(raw)["method"]); meth != "" {
				collected = append(collected, "METH "+meth)
			}
		}
		for _, raw := range func() []any { s, _ := toAnySlice(args["parts"]); return s }() {
			if key, ok := ClassPartKeys[strings.ToLower(strings.TrimSpace(strField(asMap(raw), "part")))]; ok {
				collected = append(collected, key)
			}
		}
		return ret(collected)
	case "sap_create_class_component":
		var collected []string
		if pick("kind") == "METHOD" && pick("component") != "" {
			collected = append(collected, "METH "+pick("component"))
		}
		return ret(append(collected, SectionCTSParts(firstNonEmptyOp(visibilityOf(pick("visibility")), "PUBLIC"))...))
	case "sap_move_method_visibility":
		return ret(append(SectionCTSParts(visibilityOf(pick("oldVisibility", "currentVisibility"))), SectionCTSParts(visibilityOf(pick("visibility")))...))
	case "sap_delete_class_component":
		var collected []string
		if comp := pick("component"); comp != "" {
			collected = append(collected, "METH "+comp)
		}
		return ret(append(collected, SectionCTSParts(visibilityOf(pick("exposure", "currentVisibility")))...))
	case "sap_write_class_texts":
		return "whole", nil, ClassTextsWholeReason
	}
	return "whole", nil, ""
}
func CTSRows(occupancy map[string]any) ([]CTSEntry, error) {
	bad := func() ([]CTSEntry, error) {
		return nil, NewPreMutationError("INVALID_RESPONSE", "SAP did not return complete CTS membership.")
	}
	rowsSlice, ok := toAnySlice(occupancy["entries"])
	if occupancy == nil || !boolField(occupancy, "supported") || occupancy["entries"] == nil || !ok {
		return bad()
	}
	optStrPtr := func(v any, validate func(string) bool) (*string, bool) {
		if v == nil {
			return nil, true
		}
		s, ok := v.(string)
		if !ok || (validate != nil && !validate(s)) {
			return nil, false
		}
		return &s, true
	}
	out := make([]CTSEntry, 0, len(rowsSlice))
	for _, raw := range rowsSlice {
		row := asMap(raw)
		if row == nil || slices.ContainsFunc([]string{"trkorr", "owner", "modifiable", "part", "task"}, func(k string) bool { _, ok := row[k]; return !ok }) {
			return bad()
		}
		trkorr, okTr := row["trkorr"].(string)
		owner, okOwn := row["owner"].(string)
		modifiable, okMod := row["modifiable"].(bool)
		partPtr, okPart := optStrPtr(row["part"], nil)
		taskPtr, okTask := optStrPtr(row["task"], ctsNumberPattern.MatchString)
		if !okTr || !ctsNumberPattern.MatchString(trkorr) || !okOwn || !okMod || !okPart || !okTask {
			return bad()
		}
		out = append(out, CTSEntry{
			Trkorr: trkorr, Owner: owner, Modifiable: modifiable, Part: partPtr, Task: taskPtr,
			Text: firstNonEmptyOp(strField(row, "text"), strField(row, "as4text"), strField(row, "description")),
		})
	}
	return out, nil
}
func CTSPartOverlaps(entryPart *string, scopeParts []string) bool {
	if len(scopeParts) == 0 || entryPart == nil {
		return true
	}
	key := normalizeCTSPartKey(*entryPart)
	return key == "" || slices.ContainsFunc(scopeParts, func(sp string) bool { return normalizeCTSPartKey(sp) == key })
}
func CoversCTSPart(part *string, target map[string]any) bool {
	if part == nil {
		return true
	}
	if target == nil {
		return false
	}
	key := normalizeCTSPartKey(*part)
	if m := upperTrim(target["method"]); m != "" {
		return key == "METH "+m
	}
	if s := strField(target, "section"); s != "" {
		return slices.Contains(SectionCTSParts(s), key)
	}
	if k, ok := ClassPartKeys[strings.ToLower(strings.TrimSpace(strField(target, "part")))]; ok {
		return key == k
	}
	typ := strField(target, "type")
	return ((typ == "REPORT" || typ == "INCLUDE") && key == "REPS") || (typ == "FUNCTION" && (key == "FUNC" || strings.HasPrefix(key, "FUGR ")))
}
func CheckCTSOccupancyConflict(entries []CTSEntry, targetTransport string, ownTasks, scopeParts []string, wholeReason string) *SAPError {
	normScope, targetTr := uniqueSortedCTSParts(scopeParts), normTargetTransport(targetTransport)
	ctsScope := map[bool]string{true: "granular", false: "whole"}[len(normScope) > 0]
	for _, e := range entries {
		partKey := partKeyOf(e.Part)
		if !e.Modifiable || (len(normScope) > 0 && strings.HasPrefix(partKey, "REPT")) || !CTSPartOverlaps(e.Part, normScope) {
			continue
		}
		conflictingPart := partKey
		if conflictingPart == "" {
			conflictingPart = map[bool]string{true: "R3TR CLAS", false: "WHOLE_OBJECT"}[len(normScope) > 0 || wholeReason != ""]
		}
		var partVal any
		if e.Part != nil {
			partVal = *e.Part
		}
		trkorr, owner, text, taskNum := upperTrim(e.Trkorr), strings.TrimSpace(e.Owner), strings.TrimSpace(e.Text), ""
		if e.Task != nil {
			taskNum = upperTrim(*e.Task)
		}
		ownerSfx, textSfx := "", ""
		if owner != "" {
			ownerSfx = fmt.Sprintf(" (owner %s)", owner)
		}
		if text != "" {
			textSfx = ": " + text
		}
		makeErr := func(reason string) *SAPError {
			details := map[string]any{
				"existingTransport": trkorr, "existingOwner": owner, "transport": trkorr, "task": taskNum,
				"owner": owner, "text": text, "conflictingPart": conflictingPart, "part": partVal,
				"ctsScope": ctsScope, "reason": reason,
			}
			if taskNum != "" {
				details["existingTask"] = taskNum
			}
			if targetTr != "" {
				details["requestedTransport"] = targetTr
			}
			return &SAPError{SAPCode: "TRANSPORT_CONFLICT", Message: reason, MutationMayHaveOccur: boolPtr(false), Details: details}
		}
		if targetTr == "" || trkorr != targetTr {
			holder := fmt.Sprintf("open request %s%s", trkorr, ownerSfx)
			reason := fmt.Sprintf("%s holds overlapping part %s", holder, conflictingPart)
			if ctsScope == "whole" {
				reason = fmt.Sprintf("%s; %s holds %s", firstNonEmptyOp(wholeReason, "Write requires whole-object CTS registration"), holder, conflictingPart)
			} else if partKey == "" {
				reason = fmt.Sprintf("%s holds %s, blocking granular edit of %s", holder, conflictingPart, strings.Join(normScope, ", "))
			}
			if taskNum != "" {
				reason += fmt.Sprintf(" [task %s]", taskNum)
			}
			return makeErr(reason + textSfx)
		}
		if ownTasks != nil && taskNum != "" && !slices.Contains(ownTasks, taskNum) {
			return makeErr(fmt.Sprintf("Open task %s in request %s%s holds overlapping part %s%s", taskNum, trkorr, ownerSfx, conflictingPart, textSfx))
		}
	}
	return nil
}
func targetObjectKey(target map[string]any) (string, string, string) {
	t, n := upperTrim(target["type"]), upperTrim(target["name"])
	if t != "" && n != "" {
		return t, n, t + ":" + n
	}
	return t, n, n
}
func newSM12LockError(target, locks map[string]any, baseMsg string) error {
	objType, objName, objKey := targetObjectKey(target)
	owner, own := strings.TrimSpace(strField(locks, "owner")), boolField(locks, "own")
	msg := baseMsg
	if objKey != "" {
		msg = fmt.Sprintf("Объект %s заблокирован в SAP (SM12)%s.", objKey, map[bool]string{true: fmt.Sprintf(" (owner %s)", owner)}[owner != ""])
	}
	conflict := map[string]any{"object": objKey, "type": objType, "name": objName, "transport": "", "task": "", "owner": owner, "text": "SM12 editor lock", "kind": "sm12"}
	return &SAPError{SAPCode: "OBJECT_LOCKED", Message: msg, MutationMayHaveOccur: boolPtr(false), Details: map[string]any{"object": objKey, "type": objType, "name": objName, "owner": owner, "own": own, "lock": conflict, "lockConflicts": []map[string]any{conflict}}}
}
func VerifyWorkbenchTasks(ctx context.Context, call ToolCaller, transport string) (*WorkbenchTaskInfo, error) {
	raw, err := call(ctx, "sap_workbench_tasks", map[string]any{"transport": transport})
	if err != nil {
		return nil, err
	}
	res := asMap(raw)
	const ownTaskMsg = "В CTS не подтверждена собственная изменяемая задача выбранного запроса Workbench."
	user, tasks := strField(res, "user"), func() []string { s, _ := toStringSlice(res["tasks"]); return s }()
	if strField(res, "transport") != transport || !workbenchUserPattern.MatchString(user) || len(tasks) == 0 {
		return nil, NewPreMutationError("OWN_TASK_REQUIRED", ownTaskMsg)
	}
	seen := make(map[string]struct{}, len(tasks))
	for _, t := range tasks {
		if _, dup := seen[t]; dup || !canonical.IsValidTransport(t) || t == transport {
			return nil, NewPreMutationError("OWN_TASK_REQUIRED", ownTaskMsg)
		}
		seen[t] = struct{}{}
	}
	sorted := slices.Clone(tasks)
	sort.Strings(sorted)
	return &WorkbenchTaskInfo{User: user, Tasks: sorted}, nil
}
func ReadObjectStatus(ctx context.Context, call ToolCaller, target map[string]any, opts ObjectStatusOptions) (map[string]any, error) {
	requireLocks, requireOccupancy := opts.RequireLocks == nil || *opts.RequireLocks, opts.RequireOccupancy == nil || *opts.RequireOccupancy
	raw, err := call(ctx, "sap_object_status", target)
	if err != nil {
		return nil, err
	}
	status := asMap(raw)
	locks, occupancy := mapField(status, "locks"), mapField(status, "occupancy")
	if status == nil || (requireOccupancy && occupancy == nil) {
		return nil, errors.New("Не удалось прочитать блокировки SM12 или статус объекта в CTS.")
	}
	if opts.RequirePackage && strField(occupancy, "packageName") == "" {
		return nil, errors.New("Не удалось подтвердить пакет, блокировки или статус объекта в CTS.")
	}
	if requireOccupancy {
		if _, err := CTSRows(occupancy); err != nil {
			return nil, err
		}
	}
	if requireLocks {
		if locked, ok := locks["locked"].(bool); !ok {
			return nil, errors.New("Объект заблокирован в SAP (SM12) или состояние блокировки не подтверждено.")
		} else if !opts.AllowLocked && locked {
			return nil, newSM12LockError(target, locks, "Объект заблокирован в SAP (SM12) или состояние блокировки не подтверждено.")
		}
	}
	return status, nil
}
func CheckCTSAdmission(in CTSAdmissionInput) (*CTSAdmissionResult, error) {
	admit, occ, locks := in.Admit == nil || *in.Admit, mapField(in.Status, "occupancy"), mapField(in.Status, "locks")
	entries, err := CTSRows(occ)
	if err != nil {
		return nil, err
	}
	pkgName, isLocked, effectiveTr := strField(occ, "packageName"), boolField(locks, "locked"), normTargetTransport(in.Transport)
	var u string
	var ts []string
	if in.Request != nil {
		u, ts = in.Request.User, in.Request.Tasks
	}
	scopeParts := uniqueSortedCTSParts(in.Parts)
	if (in.Mode == "source" || in.Mode == "operation") && len(scopeParts) == 0 {
		scopeParts = uniqueSortedCTSParts(TargetCTSParts(in.Target))
	} else if in.Mode == "method" && len(scopeParts) == 0 && strings.TrimSpace(in.Method) != "" {
		scopeParts = []string{"METH " + strings.ToUpper(strings.TrimSpace(in.Method))}
	} else if in.Mode == "ddic" {
		scopeParts = nil
	}
	ctsScope := map[bool]string{true: "granular", false: "whole"}[len(scopeParts) > 0]
	wholeReason := in.WholeReason
	if wholeReason == "" && ctsScope == "whole" && upperTrim(in.Target["type"]) == "CLASS" {
		wholeReason = "Operation requires whole-class CTS registration (R3TR CLAS)"
	}
	res := &CTSAdmissionResult{User: u, Tasks: ts, PackageName: pkgName, Entries: entries, CTSScope: ctsScope, CTSParts: scopeParts}
	enrichConflict := func(conflict *SAPError) *SAPError {
		cp, details := *conflict, maps.Clone(conflict.Details)
		objType, objName, objKey := targetObjectKey(in.Target)
		for k, v := range map[string]string{"object": objKey, "type": objType, "name": objName} {
			if v != "" {
				details[k] = v
			}
		}
		entry := map[string]any{"object": objKey, "type": objType, "name": objName, "transport": details["transport"], "task": details["task"], "owner": details["owner"], "text": details["text"], "kind": "cts"}
		if part := strField(details, "conflictingPart"); part != "" {
			entry["part"] = part
		}
		details["lockConflicts"], cp.Details = []map[string]any{entry}, details
		return &cp
	}
	if admit && !in.AllowLocked && isLocked {
		return nil, newSM12LockError(in.Target, locks, "Объект заблокирован в SAP (SM12).")
	}
	if admit && effectiveTr != "" {
		if conflict := CheckCTSOccupancyConflict(entries, effectiveTr, ts, scopeParts, wholeReason); conflict != nil {
			return nil, enrichConflict(conflict)
		}
	}
	res.Task = in.RequestTask
	return res, nil
}
func IsSyntaxConfirmed(check map[string]any, expectedSource string) bool {
	subrc, ok := intField(check, "subrc")
	errs, errsOK := toAnySlice(check["errors"])
	return check != nil && strField(check, "checkedSource") == expectedSource && strField(check, "status") == "OK" && ok && subrc == 0 && errsOK && len(errs) == 0
}
func ClassifyClassPartResponse(raw any, err error, className, part string, requireETag bool) (ClassPartReadResult, error) {
	if err != nil {
		se, ok := AsSAPError(err)
		if SapObjectAbsent(err) || (ok && strings.EqualFold(strings.TrimSpace(se.SAPCode), "NO_CODE")) {
			return ClassPartReadResult{Lines: []string{}}, nil
		}
		msg := fmt.Sprintf("SAP не подтвердил содержимое части класса %s. Для публикации нужен полный ответ шлюза.", part)
		if ok {
			if se.SAPCode != "HTTP_404" && se.SAPCode != "GATEWAY_404" && strings.TrimSpace(se.Message) != "" {
				msg = se.Message
			}
			return ClassPartReadResult{}, &SAPError{SAPCode: firstNonEmptyOp(se.SAPCode, "CLASS_PART_READ_FAILED"), Status: se.Status, Details: se.Details, Message: msg, MutationMayHaveOccur: boolPtr(false), Cause: err}
		}
		return ClassPartReadResult{}, &SAPError{SAPCode: "CLASS_PART_READ_FAILED", Message: msg, MutationMayHaveOccur: boolPtr(false), Cause: err}
	}
	bad := func() (ClassPartReadResult, error) {
		return ClassPartReadResult{}, NewPreMutationError("INVALID_RESPONSE", fmt.Sprintf("SAP не подтвердил содержимое части класса %s. Для публикации нужен полный ответ шлюза.", part))
	}
	det, cls, prt := asMap(raw), strings.TrimSpace(className), strings.TrimSpace(part)
	if det == nil || cls == "" || prt == "" || strField(det, "type") != "CLASS" ||
		!strings.EqualFold(strings.TrimSpace(strField(det, "name")), cls) || !strings.EqualFold(strings.TrimSpace(strField(det, "part")), prt) {
		return bad()
	}
	if strField(det, "readback") == "NO_CODE" && det["etag"] == nil {
		if rawLines, exists := det["lines"]; exists && rawLines != nil {
			if lines, ok := toStringSlice(rawLines); !ok || len(lines) > 0 {
				return bad()
			}
		}
		return ClassPartReadResult{Lines: []string{}}, nil
	}
	etag := strField(det, "etag")
	if requireETag && !canonical.IsValidEtag(etag) {
		return ClassPartReadResult{}, NewPreMutationError("INVALID_RESPONSE", fmt.Sprintf("SAP не подтвердил ETag части класса %s. Для публикации нужен полный ответ шлюза.", part))
	}
	lines, linesOK := toStringSlice(det["lines"])
	if !linesOK || !abap.LineArray(lines) {
		return bad()
	}
	if lines == nil {
		lines = []string{}
	}
	return ClassPartReadResult{Present: len(lines) > 0, Lines: lines, ETag: etag}, nil
}
func ClassPartLinesMap(parts map[string]ClassPartReadResult) map[string][]string {
	out := make(map[string][]string, len(parts))
	for suffix, res := range parts {
		if res.Lines == nil {
			out[suffix] = []string{}
		} else {
			out[suffix] = res.Lines
		}
	}
	return out
}
func ReadVerifiedClassParts(ctx context.Context, call ToolCaller, className string, classSource map[string]any, opts ClassPartsReadOptions) (map[string]ClassPartReadResult, error) {
	entries := abap.PartNames
	if len(opts.Parts) > 0 {
		bySuffix := make(map[string]abap.ClassPartEntry, len(abap.PartNames))
		for _, ent := range abap.PartNames {
			bySuffix[ent.Suffix] = ent
		}
		entries = make([]abap.ClassPartEntry, 0, len(opts.Parts))
		seen := make(map[string]struct{}, len(opts.Parts))
		for _, rawPart := range opts.Parts {
			suffix := strings.ToLower(strings.TrimSpace(rawPart))
			ent, ok := bySuffix[suffix]
			if !ok {
				return nil, NewPreMutationError("INVALID_ARGUMENTS", fmt.Sprintf("Неизвестная локальная часть класса: %s.", rawPart))
			}
			if _, dup := seen[suffix]; !dup {
				seen[suffix] = struct{}{}
				entries = append(entries, ent)
			}
		}
	}
	results, locals, canReuse := make(map[string]ClassPartReadResult, len(entries)), mapField(classSource, "locals"), !opts.RequireETag || opts.TrustSourceLocals
	var toFetch []abap.ClassPartEntry
	for _, ent := range entries {
		if canReuse && locals != nil {
			if rawVal, exists := locals[ent.Property]; exists && rawVal != nil {
				sl, ok := toStringSlice(rawVal)
				if !ok || !abap.LineArray(sl) {
					return nil, NewPreMutationError("INVALID_RESPONSE", fmt.Sprintf("SAP не подтвердил содержимое части класса %s. Для публикации нужен полный ответ шлюза.", ent.Suffix))
				}
				if sl == nil {
					sl = []string{}
				}
				results[ent.Suffix] = ClassPartReadResult{Present: len(sl) > 0, Lines: sl}
				continue
			}
		}
		toFetch = append(toFetch, ent)
	}
	anyAbsent := false
	if len(toFetch) > 0 {
		fetchCtx, cancel := context.WithCancel(ctx)
		defer cancel()
		partResults, partErrs := make([]ClassPartReadResult, len(toFetch)), make([]error, len(toFetch))
		var wg sync.WaitGroup
		wg.Add(len(toFetch))
		for i, ent := range toFetch {
			go func(idx int, entry abap.ClassPartEntry) {
				defer wg.Done()
				rawDet, callErr := call(fetchCtx, "sap_read_class_part", map[string]any{"name": className, "part": entry.Suffix})
				if partRes, clsErr := ClassifyClassPartResponse(rawDet, callErr, className, entry.Suffix, opts.RequireETag); clsErr != nil {
					partErrs[idx] = clsErr
					cancel()
				} else {
					partResults[idx] = partRes
				}
			}(i, ent)
		}
		wg.Wait()
		for i, entry := range toFetch {
			if partErrs[i] != nil {
				return nil, partErrs[i]
			}
			anyAbsent = anyAbsent || (!partResults[i].Present && partResults[i].ETag == "")
			results[entry.Suffix] = partResults[i]
		}
	}
	if anyAbsent && opts.ExpectedHash != "" {
		if d, err := canonical.Digest(ClassPartLinesMap(results)); err != nil || d != opts.ExpectedHash {
			return nil, NewPreMutationError("INVALID_RESPONSE", "Не удалось сверить отсутствующие части класса с сохранённым снимком.")
		}
	}
	return results, nil
}
