package sap

import (
	"cmp"
	"context"
	"errors"
	"maps"
	"net/http"
	"slices"
	"strings"

	"sap-ade-sidecar/internal/domain/diagnostics"
	"sap-ade-sidecar/internal/domain/failure"
)

type (
	Object             = map[string]any
	VerificationStatus string
	ToolError          struct {
		Code, Message, Phase           string
		Effect                         failure.Effect
		Retry                          failure.RetryPolicy
		Details                        Object
		objectAbsent, preWriteRejected bool
		cause                          error
	}
	VerificationResult struct {
		Status                  VerificationStatus `json:"status"`
		Phase                   string             `json:"phase"`
		MutationMayHaveOccurred bool               `json:"mutationMayHaveOccurred"`
		Expected                any                `json:"expected,omitempty"`
		Actual                  any                `json:"actual,omitempty"`
		Reason                  string             `json:"reason,omitempty"`
		ErrorCode               string             `json:"errorCode,omitempty"`
		Details                 Object             `json:"-"`
		Err                     error              `json:"-"`
	}
)

const (
	VerificationVerified     VerificationStatus = "VERIFIED"
	VerificationMismatch     VerificationStatus = "MISMATCH"
	VerificationUnverifiable VerificationStatus = "UNVERIFIABLE"
)

var absenceRFCKeys = []string{"NOT_FOUND", "OBJECT_NOT_EXISTING", "FUNCTION_NOT_FOUND", "FUNCTION_NOT_EXIST", "FUNCTION_NOT_EXISTS", "PROGRAM_NOT_EXISTS", "TABLE_NOT_AVAILABLE"}

func (e *ToolError) Error() string {
	if e == nil {
		return ""
	}
	return e.Message
}
func (e *ToolError) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.cause
}
func (e *ToolError) SAPErrorCode() string {
	if e == nil {
		return ""
	}
	return e.Code
}
func (e *ToolError) MutationMayHaveOccurred() *bool {
	if e == nil {
		return nil
	}
	if e.Effect.IsValid() {
		return ptr(e.Effect.MayHaveMutated())
	}
	if v, ok := e.Details["mutationMayHaveOccurred"].(bool); ok {
		return &v
	}
	if e.preWriteRejected {
		return ptr(false)
	}
	return nil
}
func (e *ToolError) CoreFailure() *failure.Failure {
	if e == nil {
		return nil
	}
	phase, eff, retry := cmp.Or(strings.TrimSpace(e.Phase), strings.TrimSpace(str(e.Details, "phase"))), e.Effect, e.Retry
	if !eff.IsValid() {
		if raw := failure.Effect(str(e.Details, "effect")); raw.IsValid() {
			eff = raw
		} else if mut, ok := e.Details["mutationMayHaveOccurred"].(bool); ok {
			eff = failure.EffectFromBool(mut)
		} else if e.preWriteRejected {
			eff = failure.EffectNone
		}
	}
	if !retry.IsValid() {
		if raw := failure.RetryPolicy(str(e.Details, "retry")); raw.IsValid() {
			retry = raw
		}
	}
	return (&failure.Failure{Code: e.Code, Phase: phase, Effect: eff, Retry: retry, Message: e.Message, Details: e.Details, Cause: e.cause}).Normalized()
}
func (e *ToolError) As(target any) bool {
	if t, ok := target.(**failure.Failure); ok && e != nil {
		*t = e.CoreFailure()
		return true
	}
	return false
}
func (e *ToolError) Is(target error) bool { return e != nil && e.CoreFailure().Is(target) }

func problem(code, message string, details ...Object) error {
	d := Object{}
	if len(details) > 0 && details[0] != nil {
		d = details[0]
	}
	phase, eff, retry := strings.TrimSpace(str(d, "phase")), failure.Effect(str(d, "effect")), failure.RetryPolicy(str(d, "retry"))
	if !eff.IsValid() {
		if mut, ok := d["mutationMayHaveOccurred"].(bool); ok {
			eff = failure.EffectFromBool(mut)
		}
	}
	defEff, defRetry := failure.ClassifyCode(code, eff, phase)
	if !eff.IsValid() {
		eff = defEff
	}
	if !retry.IsValid() {
		retry = defRetry
	}
	return &ToolError{Code: code, Message: message, Phase: phase, Effect: eff, Retry: retry, Details: d}
}
func markPreWriteRejected(err error) error {
	if err == nil {
		return nil
	}
	var e *ToolError
	if errors.As(err, &e) {
		d := cloneObject(e.Details)
		d["mutationMayHaveOccurred"] = false
		phase := cmp.Or(e.Phase, strings.TrimSpace(str(d, "phase")))
		_, retry := failure.ClassifyCode(e.Code, failure.EffectNone, phase)
		if e.Retry.IsValid() && e.Retry != failure.RetryAfterReconcile {
			retry = e.Retry
		}
		return &ToolError{e.Code, e.Message, phase, failure.EffectNone, retry, d, e.objectAbsent, true, e.cause}
	}
	return &ToolError{"INTERNAL_ERROR", "Unexpected adapter error; inspect the local implementation", "", failure.EffectNone, failure.RetryNone, Object{"mutationMayHaveOccurred": false}, false, true, nil}
}
func sapObjectAbsent(err error) bool {
	var e *ToolError
	return errors.As(err, &e) && e.objectAbsent
}
func sapAbsenceStatus(status int, body Object) bool {
	if status != http.StatusNotFound || body["status"] != float64(status) || str(body, "title") != "Object not found" || str(body, "detail") == "" {
		return false
	}
	if key, present := body["rfcKey"]; present {
		s, _ := key.(string)
		return slices.Contains(absenceRFCKeys, s)
	}
	return true
}
func ErrorResult(err error) Object {
	var e *ToolError
	if !errors.As(err, &e) {
		return Object{"code": "INTERNAL_ERROR", "message": "Unexpected adapter error; inspect the local implementation", "effect": string(failure.EffectUnknown), "retry": string(failure.RetryNone)}
	}
	f, r := e.CoreFailure(), cloneObject(e.Details)
	r["code"], r["message"] = e.Code, e.Message
	if f != nil {
		setIf(r, f.Phase != "" && str(r, "phase") == "", "phase", f.Phase)
		r["effect"], r["retry"] = string(f.Effect), string(f.Retry)
	}
	setIf(r, e.Code != "HTTP_400" && diagnostics.IsValidationDetailCode(e.Code) && e.Message != "" && str(r, "detail") == "", "detail", e.Message)
	if next := diagnostics.ContextualNextAction(e.Code, r, e.Message); next != "" && str(r, "nextAction") == "" {
		r["nextAction"] = next
	}
	setIf(r, e.objectAbsent, "sapObjectAbsent", true)
	setIf(r, e.preWriteRejected && r["mutationMayHaveOccurred"] == nil, "mutationMayHaveOccurred", false)
	return r
}
func partial(err error, phase string, write any) error {
	var e *ToolError
	if errors.As(err, &e) {
		d, preWrite := cloneObject(e.Details), write == nil && e.preWriteRejected
		d["phase"], d["mutationMayHaveOccurred"] = phase, !preWrite
		setIf(d, write != nil, "write", write)
		eff := map[bool]failure.Effect{true: failure.EffectNone, false: map[bool]failure.Effect{true: failure.EffectPartial, false: failure.EffectUnknown}[write != nil]}[preWrite]
		_, retry := failure.ClassifyCode(e.Code, eff, phase)
		return &ToolError{e.Code, e.Message, phase, eff, retry, d, e.objectAbsent, preWrite, e.cause}
	}
	return &ToolError{"PARTIAL_OPERATION", "Operation may have changed SAP; reread source and CTS before retrying", phase, map[bool]failure.Effect{true: failure.EffectPartial, false: failure.EffectUnknown}[write != nil], failure.RetryAfterUserAction, Object{"phase": phase, "mutationMayHaveOccurred": true}, false, false, err}
}
func notCancelled(ctx context.Context) error {
	if ctx.Err() != nil {
		return &ToolError{"CANCELLED", "MCP request was cancelled before the next backend operation", "preflight", failure.EffectNone, failure.RetryNone, Object{"mutationMayHaveOccurred": false}, false, false, ctx.Err()}
	}
	return nil
}

func (r VerificationResult) Verified() bool { return r.Status == VerificationVerified }
func NewVerifiedResult(phase string, expected, actual any) VerificationResult {
	return VerificationResult{Status: VerificationVerified, Phase: phase, Expected: expected, Actual: actual}
}
func NewMismatchResult(phase, code, reason string, expected, actual any, details ...Object) VerificationResult {
	return VerificationResult{VerificationMismatch, phase, true, expected, actual, cmp.Or(reason, "Readback state did not match expected write result"), cmp.Or(code, "READBACK_MISMATCH"), optClone(details), nil}
}
func NewUnverifiableResult(phase string, err error, expected any, details ...Object) VerificationResult {
	code, reason := "READBACK_UNVERIFIABLE", "Readback verification could not confirm post-write state"
	if err != nil {
		reason = cmp.Or(err.Error(), reason)
		var te *ToolError
		if errors.As(err, &te) && te.Code != "" {
			code = te.Code
		} else if errors.Is(err, context.Canceled) || errors.Is(err, context.DeadlineExceeded) {
			code = "CANCELLED"
		}
	}
	return VerificationResult{VerificationUnverifiable, phase, true, expected, nil, reason, code, optClone(details), err}
}
func (r VerificationResult) ToObject() Object {
	out := Object{"status": string(r.Status), "phase": r.Phase, "mutationMayHaveOccurred": r.MutationMayHaveOccurred}
	setIf(out, r.Expected != nil, "expected", r.Expected)
	setIf(out, r.Actual != nil, "actual", r.Actual)
	setNonEmpty(out, "reason", r.Reason)
	setNonEmpty(out, "errorCode", r.ErrorCode)
	return out
}
func (r VerificationResult) ToError(write any) error {
	if r.Verified() {
		return nil
	}
	norm := r
	if norm.Status != VerificationMismatch && norm.Status != VerificationUnverifiable {
		norm.Status = VerificationUnverifiable
	}
	norm.MutationMayHaveOccurred = true
	var te *ToolError
	hasTE := norm.Err != nil && errors.As(norm.Err, &te)
	if hasTE && te.Code != "" {
		norm.ErrorCode, norm.Reason = te.Code, cmp.Or(norm.Reason, te.Message)
	}
	isMis := norm.Status == VerificationMismatch
	norm.ErrorCode, norm.Reason = cmp.Or(norm.ErrorCode, condStr(isMis, "READBACK_MISMATCH", "READBACK_UNVERIFIABLE")), cmp.Or(norm.Reason, condStr(isMis, "Readback state did not match expected write result", "Readback verification could not confirm post-write state"))
	d := Object{}
	if hasTE {
		d = cloneObject(te.Details)
	}
	maps.Copy(d, norm.Details)
	for _, k := range []string{"sourceVerified", "definitionVerified", "textsVerified", "transportVerified"} {
		delete(d, k)
	}
	d["phase"], d["mutationMayHaveOccurred"], d["verification"] = norm.Phase, true, norm
	setIf(d, write != nil, "write", write)
	eff := map[bool]failure.Effect{true: failure.EffectPartial, false: failure.EffectUnknown}[isMis]
	_, retry := failure.ClassifyCode(norm.ErrorCode, eff, norm.Phase)
	out := &ToolError{Code: norm.ErrorCode, Message: norm.Reason, Phase: norm.Phase, Effect: eff, Retry: retry, Details: d, cause: norm.Err}
	if hasTE {
		out.Message, out.objectAbsent, out.cause = cmp.Or(te.Message, out.Message), te.objectAbsent, te.cause
	}
	return out
}
func VerificationFromError(err error) (VerificationResult, bool) {
	var te *ToolError
	if !errors.As(err, &te) || te.Details == nil {
		return VerificationResult{}, false
	}
	vr, ok := te.Details["verification"].(VerificationResult)
	return vr, ok
}
func optClone(details []Object) Object {
	if len(details) > 0 && details[0] != nil {
		return cloneObject(details[0])
	}
	return nil
}
func cloneObject(src Object) Object {
	if len(src) == 0 {
		return Object{}
	}
	return maps.Clone(src)
}
func verifyDDICSnapshot(phase string, target Target, expectedETag, expectedPkg string, allowInactive bool, mismatchReason string, actual Object, actualErr error) VerificationResult {
	expected := Object{"type": target.Type, "name": target.Name, "etag": expectedETag, "allowInactive": allowInactive}
	setNonEmpty(expected, "packageName", expectedPkg)
	if actualErr != nil {
		return NewUnverifiableResult(phase, actualErr, expected)
	}
	if actual == nil || str(actual, "etag") == "" {
		return NewUnverifiableResult(phase, problem("INVALID_RESPONSE", "DDIC readback returned an empty or incomplete response"), expected)
	}
	actualETag, actualPkg, actualInactive := str(actual, "etag"), str(actual, "packageName"), boolean(actual, "inactiveVersion")
	actualSummary := Object{"etag": actualETag, "packageName": actualPkg, "inactiveVersion": actualInactive}
	if !strings.EqualFold(actualETag, expectedETag) || (expectedPkg != "" && actualPkg != expectedPkg) || (!allowInactive && actualInactive) {
		return NewMismatchResult(phase, "READBACK_MISMATCH", mismatchReason, expected, actualSummary, Object{"actualEtag": actualETag})
	}
	return NewVerifiedResult(phase, expected, actualSummary)
}
func (w *Workflow) retryDDICReadback(ctx context.Context, phase string, target Target, expectedETag, expectedPkg string, allowInactive bool, mismatchReason string, actual Object, actualErr error) (Object, VerificationResult) {
	vr := verifyDDICSnapshot(phase, target, expectedETag, expectedPkg, allowInactive, mismatchReason, actual, actualErr)
	if !vr.Verified() {
		if err := w.retryReadback(ctx, func(_ int) bool {
			actual, actualErr = w.readDDIC(ctx, target)
			vr = verifyDDICSnapshot(phase, target, expectedETag, expectedPkg, allowInactive, mismatchReason, actual, actualErr)
			return vr.Verified()
		}); err != nil {
			return actual, NewUnverifiableResult(phase, err, vr.Expected)
		}
	}
	return actual, vr
}
func (w *Workflow) retryCTSReadback(ctx context.Context, target Target, parent string, fetchTasks, uncachedTasks bool, occ *Object, occErr *error, tasks *[]string, tasksErr *error, check func() bool) error {
	return w.retryReadback(ctx, func(_ int) bool {
		var steps []func()
		occF := goFetch(&steps, func() (Object, error) { return w.occupancy(ctx, target) })
		var tF *future[[]string]
		if fetchTasks {
			tF = goFetch(&steps, func() ([]string, error) { return w.fetchEligibleTasks(ctx, parent, uncachedTasks) })
		}
		runParallel(steps...)
		*occ, *occErr = occF.v, occF.err
		if tF != nil {
			*tasks, *tasksErr = tF.v, tF.err
		}
		return check()
	})
}
func (w *Workflow) verifyLifecycleMembershipWithPkg(ctx context.Context, target Target, selected selectedTransport, expectedPkg string, covers func(any) bool, rb *ctsReadback) (Object, error) {
	if selected.number == "" && expectedPkg == "" {
		return nil, nil
	}
	occ, occErr, tasks, tasksErr, needTasks := rb.occ, rb.occErr, rb.tasks, rb.tasksErr, selected.number != ""
	ok := func() bool {
		return occErr == nil && (!needTasks || tasksErr == nil) && boolean(occ, "supported") && (expectedPkg == "" || str(occ, "packageName") == expectedPkg) && (!needTasks || w.hasMembership(occ, selected.parent, selected.task, tasks, covers))
	}
	if !ok() {
		if err := w.retryCTSReadback(ctx, target, selected.parent, needTasks, false, &occ, &occErr, &tasks, &tasksErr, ok); err != nil {
			return occ, err
		}
	}
	if err := cmp.Or(occErr, map[bool]error{true: tasksErr}[needTasks]); err != nil {
		return nil, err
	}
	if !ok() {
		return occ, problem("TRANSPORT_READBACK_MISMATCH", "CTS membership was not confirmed", Object{"occupancy": occ})
	}
	return occ, nil
}
func (w *Workflow) verifyLifecycleMembershipResult(ctx context.Context, target Target, selected selectedTransport, covers func(any) bool, rb *ctsReadback) (Object, VerificationResult) {
	if selected.number == "" {
		return nil, NewVerifiedResult("transport_readback", Object{"transport": ""}, Object{"skipped": true})
	}
	expected := Object{"type": target.Type, "name": target.Name, "transport": selected.parent}
	setNonEmpty(expected, "task", selected.task)
	occ, err := w.verifyLifecycleMembershipWithPkg(ctx, target, selected, "", covers, rb)
	if err != nil {
		return occ, classifyTransportVerificationError("transport_readback", err, expected, occ)
	}
	return occ, NewVerifiedResult("transport_readback", expected, Object{"supported": true, "packageName": str(occ, "packageName")})
}
func (w *Workflow) verifyAllLifecycleMembershipResult(ctx context.Context, target Target, selected selectedTransport, keys []string, rb *ctsReadback) (Object, VerificationResult) {
	if selected.number == "" {
		return nil, NewVerifiedResult("transport_readback", Object{"transport": ""}, Object{"skipped": true})
	}
	expected := Object{"type": target.Type, "name": target.Name, "transport": selected.parent, "parts": keys}
	setNonEmpty(expected, "task", selected.task)
	if err := cmp.Or(rb.occErr, rb.tasksErr); err != nil {
		return rb.occ, classifyTransportVerificationError("transport_readback", err, expected, rb.occ)
	}
	if !boolean(rb.occ, "supported") {
		return rb.occ, classifyTransportVerificationError("transport_readback", problem("TRANSPORT_READBACK_MISMATCH", "Backend could not establish CTS occupancy during readback", Object{"occupancy": rb.occ}), expected, rb.occ)
	}
	for _, key := range keys {
		if !w.hasMembership(rb.occ, selected.parent, selected.task, rb.tasks, func(part any) bool {
			return part == nil || ctsPartKey(part) == key || ctsPartCoversTarget(target, part)
		}) {
			return rb.occ, classifyTransportVerificationError("transport_readback", problem("TRANSPORT_READBACK_MISMATCH", "CTS membership for a required class section was not confirmed", Object{"block": key, "part": key, "occupancy": rb.occ}), expected, rb.occ)
		}
	}
	return rb.occ, NewVerifiedResult("transport_readback", expected, Object{"supported": true, "packageName": str(rb.occ, "packageName")})
}
func classifyTransportVerificationError(phase string, err error, expected Object, occ Object) VerificationResult {
	var te *ToolError
	if errors.As(err, &te) && te.Code == "TRANSPORT_READBACK_MISMATCH" {
		if occ == nil || !boolean(occ, "supported") {
			return NewUnverifiableResult(phase, err, expected, te.Details)
		}
		return NewMismatchResult(phase, te.Code, te.Message, expected, Object{"occupancy": occ}, te.Details)
	}
	return NewUnverifiableResult(phase, err, expected)
}
