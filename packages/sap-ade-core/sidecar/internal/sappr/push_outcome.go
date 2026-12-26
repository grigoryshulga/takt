package sappr

import (
	"cmp"
	"context"
	"encoding/json"
	"maps"
	"strings"
	"time"
)

const (
	PushOutcomeCompleted   = "completed"
	PushOutcomePartial     = "partial"
	PushOutcomeFailed      = "failed"
	PushOutcomeNotSent     = "not_sent"
	PushOutcomeCancelled   = "cancelled"
	maxReportedPushObjects = 30
	pushReportPersistLimit = 5 * time.Second
)

type (
	PushOutcomeObject struct{ Kind, Name, Part, Status, Write, Syntax, Activation, Message string }
	PushOutcomeEvent  struct {
		PrID, WorkspaceID, ProfileID, CommitOID, Transport, ApprovalGrantID, JobID, Result, Reason, RequestID string
		PrNumber                                                                                              int
		Objects                                                                                               []PushOutcomeObject
	}
	PushOutcomeReporter interface {
		ReportPushOutcome(context.Context, PushOutcomeEvent) (string, error)
	}
)

func (r *MergeRunner) isJobExplicitlyCancelled(jobID string) bool {
	if r == nil || r.jobs == nil || strings.TrimSpace(jobID) == "" {
		return false
	}
	j, ok, err := r.jobs.Get(context.Background(), jobID)
	return err == nil && ok && j != nil && j.ErrorCode == "JOB_CANCELLED"
}
func (r *MergeRunner) reportMergeOutcome(ctx context.Context, pr *SapPullRequest, jobID, grantID, transport, result, reason string, objects []PushOutcomeObject) string {
	if r == nil || pr == nil || r.backend == nil {
		return ""
	}
	rep, ok := r.backend.(PushOutcomeReporter)
	if !ok {
		return ""
	}
	if len(objects) > maxReportedPushObjects {
		objects = objects[:maxReportedPushObjects]
	}
	rCtx := cmp.Or(ctx, context.Background())
	if rCtx.Err() != nil {
		var cancel context.CancelFunc
		rCtx, cancel = context.WithTimeout(context.WithoutCancel(rCtx), pushReportPersistLimit)
		defer cancel()
	}
	id, err := rep.ReportPushOutcome(rCtx, PushOutcomeEvent{pr.ID, pr.WorkspaceID, pr.ProfileID, pr.HeadCommitOID, firstNonEmpty(transport, pr.ResolvedTransport), strings.TrimSpace(grantID), strings.TrimSpace(jobID), result, strings.TrimSpace(reason), strings.TrimSpace(pr.ID), pr.Number, objects})
	if id = strings.TrimSpace(id); err != nil || id == "" {
		return ""
	}
	targetJob := firstNonEmpty(jobIDOf(pr.LastMergeJob), jobID)
	if r.mgr != nil && targetJob != "" {
		pCtx, cancel := context.WithTimeout(context.WithoutCancel(rCtx), pushReportPersistLimit)
		if upd, sErr := r.mgr.SetMergeJobPushReportID(pCtx, pr.ID, targetJob, id); sErr == nil && upd != nil {
			*pr = *upd
		}
		cancel()
	}
	return id
}
func auditMetadataWithReportID(meta map[string]any, reportID string) map[string]any {
	if strings.TrimSpace(reportID) == "" {
		return meta
	}
	out := make(map[string]any, len(meta)+1)
	maps.Copy(out, meta)
	out["reportId"] = reportID
	return out
}
func extractMergeStepPart(step MergeStep) string {
	if len(step.Raw) > 0 {
		var parsed map[string]any
		if json.Unmarshal(step.Raw, &parsed) == nil {
			for _, k := range []string{"arguments", "args"} {
				if sub, ok := parsed[k].(map[string]any); ok {
					if p := strFromAnyMap(sub, "part"); p != "" {
						return p
					}
				}
			}
			if p := strFromAnyMap(parsed, "part"); p != "" {
				return p
			}
		}
	}
	if lower := strings.ToLower(strings.TrimSpace(step.Path)); strings.Contains(lower, ".clas.") {
		if rest := lower[strings.Index(lower, ".clas.")+6:]; strings.HasSuffix(rest, ".abap") {
			if p := strings.TrimSuffix(rest, ".abap"); p != "" && p != "main" {
				return p
			}
		}
	}
	return ""
}
func buildMergePushOutcomeObjects(steps []MergeStep, stepStates []string, errMsg string) []PushOutcomeObject {
	if len(steps) == 0 {
		return nil
	}
	trimErr, assigned, n := strings.TrimSpace(errMsg), false, min(len(steps), maxReportedPushObjects)
	out := make([]PushOutcomeObject, n)
	for i := range n {
		st, obj := "", PushOutcomeObject{Kind: strings.ToUpper(strings.TrimSpace(steps[i].ObjectType)), Name: strings.TrimSpace(steps[i].ObjectName), Part: extractMergeStepPart(steps[i])}
		if i < len(stepStates) {
			st = strings.ToLower(strings.TrimSpace(stepStates[i]))
		}
		switch st {
		case "succeeded", "recorded", "confirmed", "completed":
			obj.Status, obj.Write = "completed", "completed"
		case "failed", "conflict", "unknown":
			obj.Status, obj.Write = "failed", "failed"
			if trimErr != "" {
				obj.Message, assigned = trimErr, true
			}
		default:
			obj.Status = "skipped"
		}
		out[i] = obj
	}
	if !assigned && trimErr != "" {
		for i := range out {
			if out[i].Status != "completed" {
				out[i].Status, out[i].Message = "failed", trimErr
				break
			}
		}
	}
	return out
}
func buildReconcilePushOutcomeObjects(statuses []ReconcileStepStatus) []PushOutcomeObject {
	if len(statuses) == 0 {
		return nil
	}
	n := min(len(statuses), maxReportedPushObjects)
	out := make([]PushOutcomeObject, n)
	for i := range n {
		st := statuses[i]
		ok, p := strings.TrimSpace(st.ObjectKey), strings.TrimSpace(st.Path)
		if st.Identity != nil {
			ok, p = firstNonEmpty(ok, st.Identity.ObjectKey), firstNonEmpty(p, st.Identity.Path)
		}
		kind, name, hasC := strings.Cut(ok, ":")
		if hasC {
			kind, name = strings.ToUpper(strings.TrimSpace(kind)), strings.TrimSpace(name)
		} else {
			kind, name = "", ok
		}
		obj := PushOutcomeObject{Kind: kind, Name: name, Part: extractMergeStepPart(MergeStep{Path: p}), Message: strings.TrimSpace(st.Reason)}
		switch st.EffectiveOutcome() {
		case ReconcileConfirmedApplied:
			obj.Status, obj.Write = "completed", "completed"
		case ReconcileConflict, ReconcileUnknown:
			obj.Status, obj.Write = "failed", "failed"
		default:
			obj.Status = "skipped"
		}
		out[i] = obj
	}
	return out
}
