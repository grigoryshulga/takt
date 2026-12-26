package sappr

import (
	"bytes"
	"cmp"
	"encoding/json"
	"fmt"
	"path"
	"slices"
	"strings"

	"sap-ade-sidecar/internal/operations/spec"
	"sap-ade-sidecar/internal/sappr/plan"
)

type (
	SapPrStepAction         string
	SapPrStepDetailKind     string
	SapPrStepDetailAction   string
	SapPrStepExecutionState string
	SapPrStepsCompleteness  string
)

const (
	StepActionCreate   SapPrStepAction = "create"
	StepActionUpdate   SapPrStepAction = "update"
	StepActionWrite    SapPrStepAction = "write"
	StepActionDelete   SapPrStepAction = "delete"
	StepActionActivate SapPrStepAction = "activate"
	StepActionMove     SapPrStepAction = "move"
	StepActionRecord   SapPrStepAction = "record"
	StepActionRevert   SapPrStepAction = "revert"
	StepActionOther    SapPrStepAction = "other"

	StepDetailKindField      SapPrStepDetailKind = "field"
	StepDetailKindComponent  SapPrStepDetailKind = "component"
	StepDetailKindMethod     SapPrStepDetailKind = "method"
	StepDetailKindPart       SapPrStepDetailKind = "part"
	StepDetailKindPackage    SapPrStepDetailKind = "package"
	StepDetailKindVisibility SapPrStepDetailKind = "visibility"

	StepDetailActionAdd    SapPrStepDetailAction = "add"
	StepDetailActionModify SapPrStepDetailAction = "modify"
	StepDetailActionRemove SapPrStepDetailAction = "remove"

	StepExecutionPending SapPrStepExecutionState = "pending"
	StepExecutionRunning SapPrStepExecutionState = "running"
	StepExecutionApplied SapPrStepExecutionState = "applied"
	StepExecutionFailed  SapPrStepExecutionState = "failed"
	StepExecutionUnknown SapPrStepExecutionState = "unknown"
	StepExecutionSkipped SapPrStepExecutionState = "skipped"

	StepsCompletenessComplete    SapPrStepsCompleteness = "complete"
	StepsCompletenessPartial     SapPrStepsCompleteness = "partial"
	StepsCompletenessUnavailable SapPrStepsCompleteness = "unavailable"
)

type SapPrStepDetail struct {
	Kind   SapPrStepDetailKind   `json:"kind"`
	Action SapPrStepDetailAction `json:"action,omitempty"`
	Name   string                `json:"name"`
}

type SapPrStepExecution struct {
	State  SapPrStepExecutionState `json:"state"`
	Reason string                  `json:"reason,omitempty"`
}

type SapPrStepView struct {
	Index       int                 `json:"index"`
	Operation   string              `json:"operation"`
	Action      SapPrStepAction     `json:"action"`
	ObjectType  string              `json:"objectType,omitempty"`
	ObjectName  string              `json:"objectName,omitempty"`
	Method      string              `json:"method,omitempty"`
	Component   string              `json:"component,omitempty"`
	Part        string              `json:"part,omitempty"`
	Path        string              `json:"path,omitempty"`
	CommitOID   string              `json:"commitOid,omitempty"`
	SourceIndex *int                `json:"sourceIndex,omitempty"`
	PackageName string              `json:"packageName,omitempty"`
	Details     []SapPrStepDetail   `json:"details,omitempty"`
	Execution   *SapPrStepExecution `json:"execution,omitempty"`
}

type SapPrCommitStepsView struct {
	CommitOID string          `json:"commitOid"`
	Steps     []SapPrStepView `json:"steps"`
}

type SapPrStepsView struct {
	HeadCommitOID string                 `json:"headCommitOid"`
	Completeness  SapPrStepsCompleteness `json:"completeness"`
	Plan          []SapPrStepView        `json:"plan"`
	History       []SapPrCommitStepsView `json:"history"`
	Reason        string                 `json:"reason,omitempty"`
}

type stepOrigin struct {
	commitOID   string
	sourceIndex int
}

type preparedStepsInput struct {
	planInput                plan.PRInput
	anyRawSteps              bool
	anyTouchedObjects        bool
	anyCommitWithoutRawSteps bool
	malformedSteps           int
	commitValidRawSteps      [][]plan.RawStep
	commitValidIndices       [][]int
}

var stepVisibilityMap = map[string]string{
	"PUBLIC":    "PUBLIC",
	"2":         "PUBLIC",
	"PROTECTED": "PROTECTED",
	"1":         "PROTECTED",
	"PRIVATE":   "PRIVATE",
	"0":         "PRIVATE",
}

func intPtr(v int) *int {
	return &v
}

func prepareStepsInput(pr *SapPullRequest) preparedStepsInput {
	res := preparedStepsInput{
		planInput:           prToPlanInput(pr),
		commitValidRawSteps: make([][]plan.RawStep, len(pr.Commits)),
		commitValidIndices:  make([][]int, len(pr.Commits)),
	}
	for ci, c := range pr.Commits {
		if len(c.TouchedObjects) > 0 {
			res.anyTouchedObjects = true
		}
		if len(c.Steps) == 0 {
			if len(c.TouchedObjects) > 0 {
				res.anyCommitWithoutRawSteps = true
			}
			continue
		}
		res.anyRawSteps = true
		validRaw := make([]json.RawMessage, 0, len(c.Steps))
		validSteps := make([]plan.RawStep, 0, len(c.Steps))
		validIdx := make([]int, 0, len(c.Steps))
		for si, raw := range c.Steps {
			st, err := plan.ParseRawStepChecked(raw, si)
			if err != nil {
				res.malformedSteps++
				continue
			}
			validRaw = append(validRaw, raw)
			validSteps = append(validSteps, st)
			validIdx = append(validIdx, si)
		}
		res.planInput.Commits[ci].Steps = validRaw
		// If every step in this commit was malformed, clear TouchedObjects on the
		// sanitized plan input so AggregatePRSteps does not fabricate synthetic steps.
		if len(validRaw) == 0 {
			res.planInput.Commits[ci].TouchedObjects = nil
		}
		res.commitValidRawSteps[ci] = validSteps
		res.commitValidIndices[ci] = validIdx
	}
	return res
}

// CountPRPlanSteps returns the number of effective publication plan steps for pr
// without running full topological compilation or detail projection.
func CountPRPlanSteps(pr *SapPullRequest) int {
	if pr == nil || len(pr.Commits) == 0 {
		return 0
	}
	prep := prepareStepsInput(pr)
	if !prep.anyRawSteps {
		return 0
	}
	rawSteps, _, _, err := plan.AggregatePRSteps(prep.planInput)
	if err != nil {
		return 0
	}
	return len(rawSteps)
}

// BuildPRStepsView builds a deterministic, sanitized read-only projection of a
// pull request's compiled merge plan and raw commit history.
func BuildPRStepsView(pr *SapPullRequest) SapPrStepsView {
	if pr == nil {
		return SapPrStepsView{
			Completeness: StepsCompletenessUnavailable,
			Plan:         []SapPrStepView{},
			History:      []SapPrCommitStepsView{},
			Reason:       "Pull Request не найден.",
		}
	}
	headOID := strings.TrimSpace(pr.HeadCommitOID)
	if len(pr.Commits) == 0 {
		return SapPrStepsView{
			HeadCommitOID: headOID,
			Completeness:  StepsCompletenessComplete,
			Plan:          []SapPrStepView{},
			History:       []SapPrCommitStepsView{},
		}
	}

	prep := prepareStepsInput(pr)
	baseNorm := normalizeStepFileMap(pr.BaseBaseline)

	// Build raw commit history in original commit order, regardless of replaceSteps.
	history := make([]SapPrCommitStepsView, len(pr.Commits))
	for ci, c := range pr.Commits {
		cBefore := normalizeStepFileMap(c.BeforeFiles)
		cAfter := normalizeStepFileMap(c.AfterFiles)
		stepsOut := make([]SapPrStepView, 0, len(c.Steps))
		for si, raw := range c.Steps {
			st, err := plan.ParseRawStepChecked(raw, si)
			if err != nil {
				stepsOut = append(stepsOut, SapPrStepView{
					Index:       si,
					Operation:   "unknown",
					Action:      StepActionOther,
					CommitOID:   strings.TrimSpace(c.OID),
					SourceIndex: intPtr(si),
				})
				continue
			}
			sv := projectStepView(st, si, strings.TrimSpace(c.OID), intPtr(si), pr, baseNorm, cBefore, cAfter)
			stepsOut = append(stepsOut, sv)
		}
		history[ci] = SapPrCommitStepsView{
			CommitOID: strings.TrimSpace(c.OID),
			Steps:     stepsOut,
		}
	}

	if !prep.anyRawSteps {
		if prep.anyTouchedObjects {
			return SapPrStepsView{
				HeadCommitOID: headOID,
				Completeness:  StepsCompletenessUnavailable,
				Plan:          []SapPrStepView{},
				History:       history,
				Reason:        "Коммиты PR не содержат сохранённых шагов публикации (legacy PR).",
			}
		}
		return SapPrStepsView{
			HeadCommitOID: headOID,
			Completeness:  StepsCompletenessComplete,
			Plan:          []SapPrStepView{},
			History:       history,
		}
	}

	// Build effective plan via the exact same pipeline as the real merge planner.
	rawSteps, headIn, _, aggErr := plan.AggregatePRSteps(prep.planInput)
	var orderedRaw []plan.RawStep
	if aggErr == nil && len(rawSteps) > 0 {
		var compiled *plan.PublicationPlan
		orderedRaw, _, compiled, _ = plan.CompileAndOrderRawSteps(&prep.planInput, rawSteps, headIn, pr.SyncedTargetFiles, nil)
		// Fallback tier sort if CompileAndOrderRawSteps could not compile (e.g. unknown op)
		// and its fallback path returned zero-value steps.
		if compiled == nil && len(rawSteps) > 1 && isZeroRawSteps(orderedRaw) {
			orderedRaw = fallbackOrderRawSteps(rawSteps)
		}
	}

	originByDedup, originByRaw := buildStepOriginLookup(pr, prep)
	var headAfter map[string]string
	if headIn != nil {
		headAfter = normalizeStepFileMap(headIn.AfterFiles)
	} else if hc := pr.HeadCommit(); hc != nil {
		headAfter = normalizeStepFileMap(hc.AfterFiles)
	}

	execStatuses := resolveAddressedExecStatuses(pr)
	planViews := make([]SapPrStepView, len(orderedRaw))
	for i, st := range orderedRaw {
		commitOID, srcIdx := lookupStepOrigin(st, originByDedup, originByRaw)
		sv := projectStepView(st, i, commitOID, srcIdx, pr, baseNorm, nil, headAfter)
		if exec := matchStepExecution(st, i, execStatuses); exec != nil {
			sv.Execution = exec
		}
		planViews[i] = sv
	}

	completeness := StepsCompletenessComplete
	reason := ""
	switch {
	case aggErr != nil:
		completeness = StepsCompletenessPartial
		reason = "Не удалось полностью собрать план публикации из истории коммитов."
	case prep.malformedSteps > 0 && prep.anyCommitWithoutRawSteps:
		completeness = StepsCompletenessPartial
		reason = fmt.Sprintf("Часть коммитов не содержит raw steps и %d шаг(ов) не удалось разобрать.", prep.malformedSteps)
	case prep.malformedSteps > 0:
		completeness = StepsCompletenessPartial
		reason = fmt.Sprintf("Не удалось разобрать %d повреждённых шаг(ов) из истории PR.", prep.malformedSteps)
	case prep.anyCommitWithoutRawSteps:
		completeness = StepsCompletenessPartial
		reason = "Часть коммитов PR не содержит сохранённых шагов публикации."
	}

	return SapPrStepsView{
		HeadCommitOID: headOID,
		Completeness:  completeness,
		Plan:          planViews,
		History:       history,
		Reason:        reason,
	}
}

func buildStepOriginLookup(pr *SapPullRequest, prep preparedStepsInput) (map[string]stepOrigin, map[string]stepOrigin) {
	byDedup := map[string]stepOrigin{}
	byRaw := map[string]stepOrigin{}
	effIdxs := plan.EffectiveCommitIndices(prep.planInput.Commits, pr.HeadCommitOID)
	for effPos, ci := range effIdxs {
		c := pr.Commits[ci]
		oid := strings.TrimSpace(c.OID)
		steps := prep.commitValidRawSteps[ci]
		origIndices := prep.commitValidIndices[ci]
		for k, st := range steps {
			srcIdx := origIndices[k]
			orig := stepOrigin{commitOID: oid, sourceIndex: srcIdx}
			op, am := plan.ParseStepOpAndArgs(st.Raw)
			if dk := plan.StepDedupKey(st, op, am, effPos, k); dk != "" && !strings.HasPrefix(dk, "op|") {
				byDedup[dk] = orig
			}
			if trimmed := string(bytes.TrimSpace(st.Raw)); trimmed != "" {
				byRaw[trimmed] = orig
			}
		}
	}
	return byDedup, byRaw
}

func lookupStepOrigin(st plan.RawStep, byDedup, byRaw map[string]stepOrigin) (string, *int) {
	if trimmed := string(bytes.TrimSpace(st.Raw)); trimmed != "" {
		if orig, ok := byRaw[trimmed]; ok {
			return orig.commitOID, intPtr(orig.sourceIndex)
		}
	}
	op, am := plan.ParseStepOpAndArgs(st.Raw)
	if dk := plan.StepDedupKey(st, op, am, 0, 0); dk != "" && !strings.HasPrefix(dk, "op|") {
		if orig, ok := byDedup[dk]; ok {
			return orig.commitOID, intPtr(orig.sourceIndex)
		}
	}
	return "", nil
}

func projectStepView(
	st plan.RawStep,
	index int,
	commitOID string,
	sourceIndex *int,
	pr *SapPullRequest,
	baseNorm, beforeNorm, afterNorm map[string]string,
) SapPrStepView {
	rawOp, am := plan.ParseStepOpAndArgs(st.Raw)
	op := strings.ToLower(strings.TrimSpace(rawOp))
	if op == "" {
		if defOp := plan.DefaultOpForType(st.ObjectType); defOp != "" {
			op = defOp
		} else {
			op = "unknown"
		}
	}

	objType := resolveStepViewObjectType(op, st.ObjectType, am)
	objName := sanitizeIdentifier(strings.ToUpper(strings.TrimSpace(st.ObjectName)), 64)
	if objType == "" {
		if opSpec, ok := spec.Registry().Lookup(op); ok && len(opSpec.ObjectTypes) == 1 {
			objType = opSpec.ObjectTypes[0]
		}
	}
	if objName == "" && (op == "sap_create_transport_task" || op == "sap_update_transport_description") {
		objName = sanitizeIdentifier(strings.ToUpper(stepArgString(am, "transport")), 32)
	}

	relPath := sanitizeRelativePath(st.Path)
	method := extractStepMethod(op, st.Raw, am)
	component := extractStepComponent(op, am)
	part := extractStepPart(op, relPath, am)
	pkgName := extractStepPackage(op, am)
	action := classifyStepAction(op, st, am, pr, relPath, baseNorm, beforeNorm, afterNorm)
	details := extractStepDetails(op, am, method, component, part, pkgName)

	return SapPrStepView{
		Index:       index,
		Operation:   sanitizeIdentifier(op, 64),
		Action:      action,
		ObjectType:  sanitizeIdentifier(objType, 32),
		ObjectName:  objName,
		Method:      method,
		Component:   component,
		Part:        part,
		Path:        relPath,
		CommitOID:   commitOID,
		SourceIndex: sourceIndex,
		PackageName: pkgName,
		Details:     details,
	}
}

func classifyStepAction(
	op string,
	st plan.RawStep,
	am map[string]any,
	pr *SapPullRequest,
	relPath string,
	baseNorm, beforeNorm, afterNorm map[string]string,
) SapPrStepAction {
	switch op {
	case "sap_delete_object", "sap_delete_ddic", "sap_delete_class_component", "sap_delete_editor_buffer":
		return StepActionDelete
	case "sap_activate":
		return StepActionActivate
	case "sap_move_object_package", "sap_move_method_visibility":
		return StepActionMove
	case "sap_record_object":
		return StepActionRecord
	case "sap_revert_source":
		return StepActionRevert
	case "sap_patch_structure", "sap_write_class_blocks", "sap_write_class_part", "sap_write_class_texts",
		"sap_write_class_method", "sap_update_transport_description":
		return StepActionUpdate
	case "sap_write_source", "sap_write_ddic":
		return classifyWriteAction(st, am, pr, relPath, baseNorm, beforeNorm, afterNorm)
	default:
		if strings.HasPrefix(op, "sap_create_") {
			return StepActionCreate
		}
		return StepActionOther
	}
}

func classifyWriteAction(
	st plan.RawStep,
	am map[string]any,
	pr *SapPullRequest,
	relPath string,
	baseNorm, beforeNorm, afterNorm map[string]string,
) SapPrStepAction {
	etag := firstNonEmpty(st.ExpectedETag, stepArgString(am, "expectedEtag"))
	if etag == "" && pr != nil && len(pr.StepBaseETags) > 0 {
		etag = plan.LookupStepETag(st, pr.StepBaseETags)
	}
	if strings.EqualFold(etag, "new") {
		return StepActionCreate
	}
	if etag != "" {
		return StepActionUpdate
	}
	if relPath != "" && plan.StepMethod(st) == "" && plan.StepFieldFromRaw(st.Raw, am, "section") == "" {
		if baseNorm[relPath] != "" || beforeNorm[relPath] != "" {
			return StepActionUpdate
		}
		if afterNorm[relPath] != "" {
			return StepActionCreate
		}
	} else if relPath != "" && (baseNorm[relPath] != "" || beforeNorm[relPath] != "") {
		return StepActionUpdate
	}
	return StepActionWrite
}

func extractStepMethod(op string, raw json.RawMessage, am map[string]any) string {
	switch op {
	case "sap_write_source", "sap_write_class_method", "sap_move_method_visibility":
		return sanitizeIdentifier(plan.StepFieldFromRaw(raw, am, "method"), 64)
	default:
		return ""
	}
}

func extractStepComponent(op string, am map[string]any) string {
	switch op {
	case "sap_create_class_component", "sap_create_interface_component", "sap_delete_class_component":
		return sanitizeIdentifier(strings.ToUpper(stepArgString(am, "component")), 64)
	default:
		return ""
	}
}

func extractStepPart(op, relPath string, am map[string]any) string {
	if op != "sap_write_class_part" {
		return ""
	}
	p := strings.ToLower(stepArgString(am, "part"))
	if p == "" && relPath != "" {
		if _, inferred, ok := plan.ParseClassPartSuffix(relPath); ok {
			p = inferred
		}
	}
	return sanitizeIdentifier(p, 32)
}

func extractStepPackage(op string, am map[string]any) string {
	switch op {
	case "sap_move_object_package", "sap_create_package", "sap_create_function_group", "sap_write_source", "sap_write_ddic":
		return sanitizeIdentifier(strings.ToUpper(firstNonEmpty(stepArgString(am, "packageName"), stepArgString(am, "package"))), 32)
	default:
		return ""
	}
}

func extractStepDetails(op string, am map[string]any, method, component, part, pkgName string) []SapPrStepDetail {
	switch op {
	case "sap_patch_structure":
		return extractStructurePatchDetails(am)
	case "sap_create_class_component", "sap_create_interface_component":
		if component == "" {
			return nil
		}
		return []SapPrStepDetail{{Kind: StepDetailKindComponent, Action: StepDetailActionAdd, Name: component}}
	case "sap_delete_class_component":
		if component == "" {
			return nil
		}
		return []SapPrStepDetail{{Kind: StepDetailKindComponent, Action: StepDetailActionRemove, Name: component}}
	case "sap_move_method_visibility":
		vis := normalizeStepVisibility(stepArgString(am, "visibility"))
		if vis == "" && method == "" {
			return nil
		}
		label := vis
		if method != "" && vis != "" {
			label = method + " -> " + vis
		} else if method != "" {
			label = method
		}
		return []SapPrStepDetail{{Kind: StepDetailKindVisibility, Action: StepDetailActionModify, Name: label}}
	case "sap_move_object_package":
		if pkgName == "" {
			return nil
		}
		return []SapPrStepDetail{{Kind: StepDetailKindPackage, Action: StepDetailActionModify, Name: pkgName}}
	case "sap_write_class_part":
		if part == "" {
			return nil
		}
		return []SapPrStepDetail{{Kind: StepDetailKindPart, Action: StepDetailActionModify, Name: part}}
	case "sap_write_source", "sap_write_class_method":
		if method == "" {
			return nil
		}
		return []SapPrStepDetail{{Kind: StepDetailKindMethod, Name: method}}
	case "sap_write_class_blocks":
		return extractClassBlocksDetails(am)
	default:
		return nil
	}
}

func extractStructurePatchDetails(am map[string]any) []SapPrStepDetail {
	rawOps, ok := am["operations"].([]any)
	if !ok || len(rawOps) == 0 {
		return nil
	}
	out := make([]SapPrStepDetail, 0, len(rawOps))
	for _, entry := range rawOps {
		opMap, ok := entry.(map[string]any)
		if !ok {
			continue
		}
		var act SapPrStepDetailAction
		switch strings.ToLower(stepArgString(opMap, "op")) {
		case "add":
			act = StepDetailActionAdd
		case "modify":
			act = StepDetailActionModify
		case "remove":
			act = StepDetailActionRemove
		}
		name := stepArgString(opMap, "name")
		if name == "" {
			if comp, ok := opMap["component"].(map[string]any); ok {
				name = firstNonEmpty(stepArgString(comp, "name"), stepArgString(comp, "type"))
			}
		}
		if name == "" {
			name = stepArgString(opMap, "include")
		}
		name = sanitizeIdentifier(strings.ToUpper(name), 64)
		if name == "" {
			continue
		}
		out = append(out, SapPrStepDetail{
			Kind:   StepDetailKindField,
			Action: act,
			Name:   name,
		})
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func extractClassBlocksDetails(am map[string]any) []SapPrStepDetail {
	if am == nil {
		return nil
	}
	var out []SapPrStepDetail
	if methods, ok := am["methods"].([]any); ok {
		for _, item := range methods {
			m, ok := item.(map[string]any)
			if !ok {
				continue
			}
			if name := sanitizeIdentifier(strings.ToUpper(stepArgString(m, "method")), 64); name != "" {
				out = append(out, SapPrStepDetail{Kind: StepDetailKindMethod, Action: StepDetailActionModify, Name: name})
			}
		}
	}
	if parts, ok := am["parts"].([]any); ok {
		for _, item := range parts {
			p, ok := item.(map[string]any)
			if !ok {
				continue
			}
			if name := sanitizeIdentifier(strings.ToLower(stepArgString(p, "part")), 32); name != "" {
				out = append(out, SapPrStepDetail{Kind: StepDetailKindPart, Action: StepDetailActionModify, Name: name})
			}
		}
	}
	if len(out) == 0 {
		return nil
	}
	return out
}

func resolveAddressedExecStatuses(pr *SapPullRequest) []ReconcileStepStatus {
	if pr == nil {
		return nil
	}
	headOID := strings.TrimSpace(pr.HeadCommitOID)
	if r := pr.LastReconcile; r != nil && len(r.StepStatuses) > 0 {
		if r.CommitOID == "" || headOID == "" || strings.TrimSpace(r.CommitOID) == headOID {
			return r.StepStatuses
		}
	}
	if pc := pr.PendingCheckpoint; pc != nil && len(pc.StepStatuses) > 0 {
		if pc.CommitOID == "" || headOID == "" || strings.TrimSpace(pc.CommitOID) == headOID {
			return pc.StepStatuses
		}
	}
	return nil
}

func matchStepExecution(st plan.RawStep, idx int, statuses []ReconcileStepStatus) *SapPrStepExecution {
	if len(statuses) == 0 {
		return nil
	}
	stepID := IdentityOf(st)
	stepID.Index = idx
	for _, rs := range statuses {
		if rs.StepIndex != idx {
			continue
		}
		if rs.Identity != nil {
			if !rs.Identity.Matches(stepID) {
				continue
			}
		} else if rs.ObjectKey != "" && st.ObjectKey != "" && !strings.EqualFold(rs.ObjectKey, st.ObjectKey) {
			continue
		}
		var state SapPrStepExecutionState
		switch rs.EffectiveOutcome() {
		case ReconcileConfirmedApplied:
			state = StepExecutionApplied
		case ReconcileConfirmedNotApplied:
			state = StepExecutionPending
		case ReconcileConflict:
			state = StepExecutionFailed
		default:
			state = StepExecutionUnknown
		}
		return &SapPrStepExecution{
			State:  state,
			Reason: sanitizeReason(rs.Reason),
		}
	}
	return nil
}

func normalizeStepVisibility(raw string) string {
	return stepVisibilityMap[strings.ToUpper(strings.TrimSpace(raw))]
}

func normalizeStepFileMap(in map[string]string) map[string]string {
	if len(in) == 0 {
		return nil
	}
	out := make(map[string]string, len(in))
	for k, v := range in {
		if p := sanitizeRelativePath(k); p != "" {
			out[p] = v
		}
	}
	return out
}

func sanitizeRelativePath(raw string) string {
	t := strings.ReplaceAll(strings.TrimSpace(raw), "\\", "/")
	if t == "" {
		return ""
	}
	// Reject absolute POSIX paths, home-relative paths, UNC paths, and Windows drive paths.
	if strings.HasPrefix(t, "/") || strings.HasPrefix(t, "~") {
		return ""
	}
	if len(t) >= 2 && ((t[0] >= 'A' && t[0] <= 'Z') || (t[0] >= 'a' && t[0] <= 'z')) && t[1] == ':' {
		return ""
	}
	cleaned := path.Clean(t)
	if cleaned == "." || cleaned == ".." || strings.HasPrefix(cleaned, "../") || strings.HasPrefix(cleaned, "/") {
		return ""
	}
	if strings.ContainsAny(cleaned, "\r\n\x00") {
		return ""
	}
	return cleaned
}

func sanitizeIdentifier(raw string, maxLen int) string {
	s := strings.TrimSpace(raw)
	if s == "" || strings.ContainsAny(s, "\r\n\x00") {
		return ""
	}
	if maxLen > 0 && len(s) > maxLen {
		return s[:maxLen]
	}
	return s
}

func sanitizeReason(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	s = strings.NewReplacer("\r", " ", "\n", " ", "\t", " ").Replace(s)
	if len(s) > 240 {
		s = s[:240]
	}
	return strings.TrimSpace(s)
}

func stepArgString(am map[string]any, key string) string {
	if am == nil {
		return ""
	}
	v, _ := am[key].(string)
	return strings.TrimSpace(cmp.Or(v, ""))
}

func resolveStepViewObjectType(op, rawObjType string, am map[string]any) string {
	if op == "sap_patch_structure" {
		return "STRUCTURE"
	}
	if explicit := strings.ToUpper(firstNonEmpty(stepArgString(am, "objectType"), stepArgString(am, "type"))); explicit == "STRUCTURE" || explicit == "STRU" {
		return "STRUCTURE"
	}
	return strings.ToUpper(strings.TrimSpace(rawObjType))
}

func isZeroRawSteps(steps []plan.RawStep) bool {
	if len(steps) == 0 {
		return false
	}
	for _, st := range steps {
		if len(st.Raw) > 0 || st.ObjectKey != "" || st.ObjectName != "" || st.Path != "" {
			return false
		}
	}
	return true
}

func fallbackOrderRawSteps(steps []plan.RawStep) []plan.RawStep {
	order := make([]int, len(steps))
	tr := make([]int, len(steps))
	sr := make([]int, len(steps))
	for i, st := range steps {
		op, _ := plan.ParseStepOpAndArgs(st.Raw)
		order[i] = i
		tr[i], sr[i] = plan.StepTierRank(op, st.ObjectType)
	}
	slices.SortFunc(order, func(a, b int) int {
		return cmp.Or(tr[a]-tr[b], sr[a]-sr[b], a-b)
	})
	out := make([]plan.RawStep, len(steps))
	for i, srcIdx := range order {
		st := steps[srcIdx]
		st.Index = i
		out[i] = st
	}
	return out
}
