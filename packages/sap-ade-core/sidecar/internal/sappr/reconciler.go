package sappr

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"io"
	"maps"
	"net"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"sap-ade-sidecar/internal/domain/diagnostics"
	"sap-ade-sidecar/internal/domain/failure"
	"sap-ade-sidecar/internal/jobs"
	"sap-ade-sidecar/internal/sappr/fsm"
)

type (
	ErrorClassification struct {
		Transient, Fatal    bool
		Code, Phase, Reason string
		Effect              failure.Effect
		Retry               failure.RetryPolicy
	}
	codedError               interface{ SAPErrorCode() string }
	mutationUncertaintyError interface{ MutationMayHaveOccurred() *bool }
	mergeFailureContext      struct {
		autoReconciledNotApplied bool
		stepStatuses             []ReconcileStepStatus
		confirmedETags           map[string]string
	}
	reconcileStartExtras struct {
		PredecessorPhaseStats  []jobs.JobPhaseMetric
		MarkOrphansForRecovery bool
		OrphanReason           string
	}
)

const reconcilePersistTimeout = 5 * time.Second

func ClassifyMergeError(err error) ErrorClassification {
	if err == nil {
		return ErrorClassification{}
	}
	if f, ok := failure.As(err); ok && f != nil {
		code, reason := strings.ToUpper(strings.TrimSpace(f.Code)), firstNonEmpty(f.Message, err.Error())
		if diagnostics.IsFatalPreMutationCode(code) {
			return ErrorClassification{Fatal: true, Code: code, Phase: f.Phase, Effect: f.Effect, Retry: failure.RetryNone, Reason: reason}
		}
		if code == ErrCodeMergeIncomplete || code == ErrCodeBlobNotFound || code == ErrCodeReconcileUnknown {
			return ErrorClassification{Fatal: true, Code: code, Phase: f.Phase, Effect: f.Effect, Retry: f.Retry, Reason: reason}
		}
		if f.Retry.IsAutoRetryable() {
			return ErrorClassification{Transient: true, Code: code, Phase: f.Phase, Effect: f.Effect, Retry: f.Retry, Reason: reason}
		}
		return ErrorClassification{Fatal: f.Effect.MayHaveMutated() && f.Effect != failure.EffectConfirmed && f.Retry == failure.RetryNone, Code: code, Phase: f.Phase, Effect: f.Effect, Retry: f.Retry, Reason: reason}
	}
	var ce codedError
	if errors.As(err, &ce) {
		code := strings.ToUpper(strings.TrimSpace(ce.SAPErrorCode()))
		var eff failure.Effect
		var muErr mutationUncertaintyError
		if errors.As(err, &muErr) {
			eff = failure.EffectFromBoolPtr(muErr.MutationMayHaveOccurred())
		}
		resolvedEff, retry := failure.ClassifyCode(code, eff, "")
		if diagnostics.IsFatalPreMutationCode(code) {
			return ErrorClassification{Fatal: true, Code: code, Effect: resolvedEff, Retry: failure.RetryNone, Reason: err.Error()}
		}
		switch {
		case code == "STALE_SOURCE" || code == "SM12_LOCKED" || code == "FOREIGN_TRANSPORT" || code == ErrCodeLockedByOtherTransport ||
			code == "ATC_GATE_BLOCKED" || code == "AUTH_FORBIDDEN" || code == "HTTP_401" || code == "HTTP_403" || code == "HTTP_412" ||
			strings.HasPrefix(code, "LANDSCAPE_") || strings.HasPrefix(code, "ENV_POLICY_") ||
			strings.Contains(code, "ACTIVATION") || strings.Contains(code, "SYNTAX"):
			return ErrorClassification{Code: code, Effect: resolvedEff, Retry: retry, Reason: err.Error()}
		case retry.IsAutoRetryable():
			return ErrorClassification{Transient: true, Code: code, Effect: resolvedEff, Retry: retry, Reason: err.Error()}
		case eff.MayHaveMutated():
			return ErrorClassification{Fatal: true, Code: code, Effect: resolvedEff, Retry: failure.RetryNone, Reason: err.Error()}
		}
		return ErrorClassification{Code: code, Effect: resolvedEff, Retry: retry, Reason: err.Error()}
	}
	var muErr mutationUncertaintyError
	if errors.As(err, &muErr) && muErr.MutationMayHaveOccurred() != nil && *muErr.MutationMayHaveOccurred() {
		return ErrorClassification{Transient: true, Code: "OPERATION_UNRESOLVED", Effect: failure.EffectUnknown, Retry: failure.RetryAfterReconcile, Reason: err.Error()}
	}
	var netErr net.Error
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) || errors.As(err, &netErr) {
		return ErrorClassification{Transient: true, Code: "TRANSIENT_NETWORK", Effect: failure.EffectUnknown, Retry: failure.RetryAfterReconcile, Reason: err.Error()}
	}
	return ErrorClassification{Code: "MERGE_FAILED", Effect: failure.EffectNone, Retry: failure.RetryNone, Reason: err.Error()}
}

func (r *MergeRunner) handleMergeFailure(ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, guard ExecutionGuard, grantID string, approvedBy SapPrActor, err error, mutationsRecorded, totalSteps int, stepStates []string, resumeAttempt, maxResumeAttempts int) error {
	return r.handleMergeFailureWithContext(ctx, jc, pr, guard, grantID, approvedBy, err, mutationsRecorded, totalSteps, stepStates, resumeAttempt, maxResumeAttempts, mergeFailureContext{})
}

func (r *MergeRunner) handleMergeFailureWithContext(
	ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, guard ExecutionGuard, grantID string,
	approvedBy SapPrActor, err error, mutationsRecorded, totalSteps int, stepStates []string, resumeAttempt, maxResumeAttempts int, fc mergeFailureContext,
) error {
	if errors.Is(err, context.Canceled) || ctx.Err() == context.Canceled {
		return context.Canceled
	}
	if IsStaleExecutionError(err) {
		return jobs.NewJobError(ErrCodeStaleExecution, err.Error(), err)
	}
	cls, now := ClassifyMergeError(err), r.clock().UTC().Format(time.RFC3339Nano)
	if cls.Transient {
		failedMergeJob := newPRMergeJob(pr, jc.JobID(), jobs.StateFailed, "reconciling", "Проверяем фактическое состояние объектов и CTS", mutationsRecorded, totalSteps, 0, resumeAttempt, maxResumeAttempts, pr.ResolvedTransport, "", now, cls.Code, err.Error(), "")
		var predStats []jobs.JobPhaseMetric
		if jc != nil && jc.Stats() != nil {
			predStats = jc.Stats().Snapshot()
		}
		if _, _, rErr := r.startReconcileInternal(ctx, pr.ID, cls.Code, approvedBy, resumeAttempt, maxResumeAttempts, &guard, grantID, failedMergeJob, reconcileStartExtras{PredecessorPhaseStats: predStats}); rErr != nil {
			if IsStaleExecutionError(rErr) {
				return jobs.NewJobError(ErrCodeStaleExecution, rErr.Error(), rErr)
			}
			if !IsCode(rErr, ErrCodeMergeInProgress) {
				fallbackPR, _, fbErr := r.transitionStateCompletingJob(ctx, jc, pr.ID, StateNeedsAttention, TransitionOptions{
					Guard: &guard, ClearActiveJob: true, RevokeGrantIfID: grantID, SkipGrantRevoke: grantID == "",
					RevokeGrantReason: "reconcile_start_failed", Reconcile: buildReconcileFallbackReport(pr, now, "reconcile_start_failed", rErr.Error()),
					StepBaseETagUpdates: fc.confirmedETags,
				}, jobs.JobOutcome{State: jobs.StateFailed, Phase: "failed", Label: err.Error(), ErrorCode: cls.Code, ErrorMessage: err.Error()})
				if fbErr == nil && fallbackPR != nil {
					r.reportMergeOutcome(ctx, fallbackPR, jc.JobID(), grantID, fallbackPR.ResolvedTransport, PushOutcomePartial, rErr.Error(), buildMergePushOutcomeObjects(ExtractMergeSteps(pr), stepStates, err.Error()))
					r.backend.EmitPrChanged(fallbackPR)
				} else if fbErr != nil && !IsStaleExecutionError(fbErr) {
					return jobs.NewJobError(cls.Code, fmt.Sprintf("%s; reconcile start failed: %v; fallback failed: %v", err.Error(), rErr, fbErr), errors.Join(err, rErr, fbErr))
				}
			}
		}
		return jobs.NewJobFailure(cls.Code, firstNonEmpty(cls.Phase, "merge"), effectOrDefault(cls.Effect, mutationsRecorded), cls.Retry, err.Error(), err)
	}

	unknownSteps := 0
	if !fc.autoReconciledNotApplied {
		var muErr mutationUncertaintyError
		if cls.Effect == failure.EffectUnknown || cls.Effect == failure.EffectPartial || cls.Code == ErrCodeReconcileUnknown || (errors.As(err, &muErr) && muErr.MutationMayHaveOccurred() != nil && *muErr.MutationMayHaveOccurred()) {
			unknownSteps = 1
		}
	}
	if prior := ActiveRecoveryBlock(pr); prior != nil && prior.UnknownSteps > unknownSteps && commitMatchesHead(pr, prior.CommitOID) {
		unknownSteps = prior.UnknownSteps
	}
	confirmedZeroApplied, uncertainTR := (fc.autoReconciledNotApplied || cls.Effect == failure.EffectNone) && mutationsRecorded == 0 && unknownSteps == 0 && CanAutoClearRecoveryOnPreMutationFailure(pr), hasUncertainTransportCreate(pr)
	var activeBlock *RecoveryBlock
	if !CanAutoClearRecoveryOnPreMutationFailure(pr) {
		if activeBlock = ActiveRecoveryBlock(pr); activeBlock == nil {
			activeBlock = &RecoveryBlock{Active: true, Reason: RecoveryReasonPendingPublication}
		}
	}
	stepCount := max(1, totalSteps, mutationsRecorded+1)
	fsmSteps := make([]fsm.StepSnapshot, stepCount)
	for i := range fsmSteps {
		fsmSteps[i] = fsm.StepSnapshot{Index: i, Operation: "sap_write_source", Verifiable: true, DispatchState: fsm.DispatchPending}
		if i < mutationsRecorded {
			fsmSteps[i].DispatchState, fsmSteps[i].ReconcileOutcome = fsm.DispatchCompleted, fsm.ReconcileConfirmedApplied
		}
	}
	failSnap := pr.fsmSnapshot("", false, activeBlock, 0, 0)
	failSnap.State, failSnap.ExecutionEpoch, failSnap.ActiveJobID, failSnap.HasPendingTransportCreate, failSnap.Steps = fsm.StateMerging, guard.Epoch, firstNonEmpty(guard.JobID, pr.ActiveJobID, "merge-job"), uncertainTR, fsmSteps
	if uncertainTR {
		failSnap.ResolvedTransport = ""
	}
	failEv := fsm.StepExecutionEvent{ExecutionEpoch: failSnap.ExecutionEpoch, JobID: failSnap.ActiveJobID, StepIndex: min(mutationsRecorded, stepCount-1), ErrorCode: cls.Code, ErrorMessage: err.Error(), At: r.clock().UTC()}
	switch {
	case unknownSteps > 0 || uncertainTR:
		failEv.Kind = fsm.StepEventUncertain
	case confirmedZeroApplied:
		failEv.Kind = fsm.StepEventFailedPreDispatch
	case cls.Fatal:
		failEv.Kind = fsm.StepEventConflict
	default:
		failEv.Kind = fsm.StepEventFailedPreDispatch
	}
	targetState, clearBlock := StateNeedsAttention, false
	var failEffects []fsm.OutboxEffect
	if dec, dErr := fsm.Decide(failSnap, failEv); dErr == nil {
		targetState, clearBlock, failEffects = PrState(dec.NextState), dec.ClearRecoveryBlock, dec.Effects
	}
	outcome := "needs_attention"
	if targetState == StateOpen {
		outcome = "reverted_to_open"
	}
	summary, conflictReason := err.Error(), cls.Code
	var driftedObjects []string
	var reportDetails map[string]any
	var de *DomainError
	if errors.As(err, &de) && de != nil && len(de.Details) > 0 {
		reportDetails = maps.Clone(de.Details)
		if rawDrifted, ok := de.Details["driftedObjects"].([]string); ok {
			driftedObjects = slices.Clone(rawDrifted)
		}
	}
	setDetail := func(k string, v any) {
		if reportDetails == nil {
			reportDetails = make(map[string]any, 4)
		}
		reportDetails[k] = v
	}
	if fc.autoReconciledNotApplied {
		setDetail("autoReconciled", true)
		setDetail("autoReconcileOutcome", "confirmed_not_applied")
	}
	if next := diagnostics.ContextualNextAction(cls.Code, reportDetails, summary); next != "" && !strings.Contains(summary, next) {
		summary = strings.TrimSpace(summary + " " + next)
	}
	if uncertainTR {
		targetState, outcome, unknownSteps, clearBlock, conflictReason = StateNeedsAttention, "needs_attention", max(1, unknownSteps), false, conflictReasonTransportCreateOutcomeUnk
		setDetail("pendingTransportCreate", true)
		setDetail("errorCode", cls.Code)
		setDetail("reason", conflictReasonTransportCreateOutcomeUnk)
		if pr.TransportCreateAttemptedAt != "" {
			setDetail("transportCreateAttemptedAt", pr.TransportCreateAttemptedAt)
		}
	}
	report := &ReconcileReport{
		Outcome: outcome, CheckedAt: now, CommitOID: pr.HeadCommitOID, RecordedSteps: mutationsRecorded,
		RemainingSteps: max(0, totalSteps-mutationsRecorded), UnknownSteps: unknownSteps, ConflictReason: conflictReason,
		DriftedObjects: driftedObjects, StepStatuses: fc.stepStatuses, Summary: summary, Details: reportDetails,
	}
	var failureBlock *RecoveryBlock
	if targetState == StateNeedsAttention && !clearBlock {
		failureBlock = PreserveRecoveryBlockForFailure(pr, report, jc.JobID(), cls.Code, now)
	}
	updatedPR, _, tErr := r.transitionStateCompletingJob(ctx, jc, pr.ID, targetState, TransitionOptions{
		Guard: &guard, ClearActiveJob: true, RevokeGrantIfID: grantID, SkipGrantRevoke: grantID == "",
		RevokeGrantReason: "non_transient_merge_error:" + cls.Code, Reconcile: report,
		RecoveryBlock: failureBlock, ClearRecoveryBlock: clearBlock, Checks: buildFailurePreflightChecks(err, cls.Code, summary, reportDetails, pr.HeadCommitOID, now),
		StepBaseETagUpdates: fc.confirmedETags, OutboxEffects: failEffects,
		MergeJob: newPRMergeJob(pr, jc.JobID(), jobs.StateFailed, "failed", err.Error(), mutationsRecorded, totalSteps, 0, resumeAttempt, maxResumeAttempts, pr.ResolvedTransport, "", now, cls.Code, err.Error(), ""),
	}, jobs.JobOutcome{State: jobs.StateFailed, Phase: "failed", Label: err.Error(), ErrorCode: cls.Code, ErrorMessage: err.Error()})
	if tErr != nil {
		return transitionJobError(tErr, err, fmt.Sprintf("%s; failed to transition PR to %s: %v", err.Error(), targetState, tErr))
	}
	var reportID string
	if updatedPR != nil {
		pushResult := PushOutcomePartial
		if targetState == StateOpen {
			pushResult = PushOutcomeFailed
		}
		reportID = r.reportMergeOutcome(ctx, updatedPR, jc.JobID(), grantID, updatedPR.ResolvedTransport, pushResult, err.Error(), buildMergePushOutcomeObjects(ExtractMergeSteps(pr), stepStates, err.Error()))
		r.backend.EmitPrChanged(updatedPR)
	}
	r.recordAudit(ctx, pr, "sap_pr_merge", pr.ResolvedTransport, grantID, approvedBy, "failed", cls.Code, err.Error(), auditMetadataWithReportID(map[string]any{"jobId": jc.JobID(), "mutationsRecorded": mutationsRecorded, "targetState": string(targetState), "stepStates": stepStates}, reportID))
	eff := effectOrDefault(cls.Effect, mutationsRecorded)
	if fc.autoReconciledNotApplied && mutationsRecorded == 0 {
		eff = failure.EffectNone
	}
	return jobs.NewJobFailure(cls.Code, firstNonEmpty(cls.Phase, "merge"), eff, cls.Retry, err.Error(), err)
}

func buildFailurePreflightChecks(err error, clsCode, summary string, reportDetails map[string]any, commitOID, now string) []SapPrCheck {
	cloneDetails := func() map[string]any {
		out := make(map[string]any, len(reportDetails)+3)
		maps.Copy(out, reportDetails)
		return out
	}
	if IsForeignLockError(err) || failure.IsForeignLockCode(clsCode) {
		cd, cs := cloneDetails(), summary
		cd["foreignLock"], cd["lockedByOtherTransport"], cd["blockedReason"] = true, true, CheckReasonForeignLock
		if rawList, ok := cd["lockConflicts"].([]map[string]any); ok && len(rawList) > 0 {
			cs = formatLockConflictsSummary(rawList)
		} else if objKey, _ := cd["objectKey"].(string); objKey != "" {
			if ftr, _ := cd["foreignTransport"].(string); ftr != "" {
				cs = formatSingleLockConflictSummary(objKey, ftr, strFromAnyMap(cd, "foreignTask"), strFromAnyMap(cd, "foreignOwner"), strFromAnyMap(cd, "foreignText"))
			} else {
				cs = fmt.Sprintf("Объект %s заблокирован другим пользователем/запросом в SAP. Синхронизация и публикация заблокированы до освобождения чужой блокировки.", objKey)
			}
		}
		return []SapPrCheck{{Kind: CheckKindPreflightEtag, Status: CheckStatusFailure, Reason: CheckReasonForeignLock, Summary: cs, Blocking: true, CommitOID: commitOID, Details: cd, UpdatedAt: now}}
	}
	if IsStaleSourceError(err) || failure.IsStaleSourceCode(clsCode) {
		cd, cs := cloneDetails(), summary
		cd["stale"], cd["reason"] = true, CheckReasonStaleSource
		if isConflict, _ := cd["conflict"].(bool); !isConflict {
			if objKey, _ := cd["objectKey"].(string); objKey != "" {
				expETag, actETag := strFromAnyMap(cd, "expectedEtag"), strFromAnyMap(cd, "actualEtag")
				if expETag != "" && actETag != "" {
					cs = fmt.Sprintf("Объект %s изменён в SAP: ожидался ETag %s, фактический %s. Выполните синхронизацию baseline (sap.pr.syncBaseline).", objKey, expETag, actETag)
				} else if expETag != "" {
					cs = fmt.Sprintf("Объект %s изменён в SAP (ожидался ETag %s). Выполните синхронизацию baseline (sap.pr.syncBaseline).", objKey, expETag)
				}
			}
		}
		if !strings.Contains(cs, "sap.pr.syncBaseline") {
			cs = strings.TrimSpace(cs) + " Выполните синхронизацию baseline (sap.pr.syncBaseline)."
		}
		return []SapPrCheck{{Kind: CheckKindPreflightEtag, Status: CheckStatusFailure, Reason: CheckReasonStaleSource, Summary: cs, Blocking: true, CommitOID: commitOID, Details: cd, UpdatedAt: now}}
	}
	return nil
}

func effectOrDefault(eff failure.Effect, mutationsRecorded int) failure.Effect {
	if eff.IsValid() {
		if eff == failure.EffectNone && mutationsRecorded > 0 {
			return failure.EffectPartial
		}
		return eff
	}
	if mutationsRecorded > 0 {
		return failure.EffectPartial
	}
	return failure.EffectNone
}

func transitionJobError(tErr, ctxErr error, msg string) error {
	if IsStaleExecutionError(tErr) {
		return jobs.NewJobError(ErrCodeStaleExecution, tErr.Error(), tErr)
	}
	if ctxErr != nil {
		return jobs.NewJobError("STATE_TRANSITION_FAILED", msg, errors.Join(ctxErr, tErr))
	}
	return jobs.NewJobError("STATE_TRANSITION_FAILED", tErr.Error(), tErr)
}

func clampMaxResume(n, fallback int) int { return min(cmp.Or(n, fallback), HardMaxResumeAttempts) }

func (r *MergeRunner) resolveScope(ctx context.Context, pr *SapPullRequest) (context.Context, error) {
	if sb, ok := r.backend.(ScopeResolverBackend); ok {
		resolved, err := sb.ResolveExecutionScope(ctx, pr)
		if err != nil {
			return ctx, err
		}
		return WithExecutionScope(ctx, resolved), nil
	}
	return ctx, nil
}

func (r *MergeRunner) StartReconcile(ctx context.Context, prID, reason string, actor SapPrActor, resumeAttempt, maxResumeAttempts int) (*SapPullRequest, *jobs.BackgroundJob, error) {
	return r.startReconcileInternal(ctx, prID, reason, actor, resumeAttempt, maxResumeAttempts, nil, "", nil, reconcileStartExtras{})
}

func (r *MergeRunner) startReconcileInternal(ctx context.Context, prID, reason string, actor SapPrActor, resumeAttempt, maxResumeAttempts int, parentGuard *ExecutionGuard, expectedGrantID string, failedMergeJob *SapPrMergeJob, extras reconcileStartExtras) (*SapPullRequest, *jobs.BackgroundJob, error) {
	unlockPR := r.lockPR(prID)
	defer unlockPR()
	return r.startReconcileLocked(ctx, prID, reason, actor, resumeAttempt, maxResumeAttempts, parentGuard, expectedGrantID, failedMergeJob, extras)
}

func (r *MergeRunner) startReconcileLocked(ctx context.Context, prID, reason string, actor SapPrActor, resumeAttempt, maxResumeAttempts int, parentGuard *ExecutionGuard, expectedGrantID string, failedMergeJob *SapPrMergeJob, extras reconcileStartExtras) (*SapPullRequest, *jobs.BackgroundJob, error) {
	pr, err := r.mgr.Get(ctx, prID)
	if err != nil {
		return nil, nil, err
	}
	if parentGuard != nil {
		if gErr := parentGuard.Validate(pr); gErr != nil {
			return nil, nil, gErr
		}
	}
	if pr.State.IsTerminal() {
		return nil, nil, NewDomainError(ErrCodeInvalidState, fmt.Sprintf("cannot reconcile PR#%d in terminal state %q", pr.Number, pr.State), map[string]any{"prId": pr.ID, "state": pr.State})
	}
	ignoreJobID := ""
	if parentGuard != nil {
		ignoreJobID = parentGuard.JobID
	}
	if extras.MarkOrphansForRecovery {
		if pr.ActiveJobID != "" && r.jobs.IsActive(pr.ActiveJobID) {
			return nil, nil, NewDomainError(ErrCodeMergeInProgress, fmt.Sprintf("PR#%d already has a live active publication job %s", pr.Number, pr.ActiveJobID), map[string]any{"prId": pr.ID, "jobId": pr.ActiveJobID})
		}
	} else if err := r.ensureNoActivePRJob(ctx, pr, ignoreJobID, "is already reconciling in job"); err != nil {
		return nil, nil, err
	}
	boundGrantID := strings.TrimSpace(expectedGrantID)
	if boundGrantID == "" && pr.ApprovalGrant != nil && !pr.ApprovalGrant.Revoked {
		boundGrantID = strings.TrimSpace(pr.ApprovalGrant.ID)
	}
	maxResumeAttempts = clampMaxResume(maxResumeAttempts, r.maxResumeAttempts)
	steps := r.extractSteps(ctx, pr)
	isPendingCheckpoint := pr.PendingCheckpoint != nil && commitMatchesHead(pr, pr.PendingCheckpoint.CommitOID)
	phaseName, label, totalSteps := "reconciling", "Проверяем фактическое состояние объектов и CTS", len(steps)
	if isPendingCheckpoint {
		phaseName, label = "syncing_checkpoints", fmt.Sprintf("Завершение локальной контрольной точки PR#%d", pr.Number)
		if pr.PendingCheckpoint.TotalSteps > 0 {
			totalSteps = pr.PendingCheckpoint.TotalSteps
		}
	}
	jobID, nowStr := "job-"+uuid.NewString(), r.clock().UTC().Format(time.RFC3339Nano)
	startedAt := nowStr
	if failedMergeJob != nil && failedMergeJob.StartedAt != "" {
		startedAt = failedMergeJob.StartedAt
	} else if pr.LastMergeJob != nil && pr.LastMergeJob.StartedAt != "" {
		startedAt = pr.LastMergeJob.StartedAt
	}
	completedSteps, errCode, errMsg, pendingCreate, attemptedAt := 0, "", "", pr.PendingTransportCreate, pr.TransportCreateAttemptedAt
	if isPendingCheckpoint {
		completedSteps, pendingCreate = pr.PendingCheckpoint.CompletedSteps, false
	} else if failedMergeJob != nil {
		completedSteps, errCode, errMsg = failedMergeJob.CompletedSteps, failedMergeJob.ErrorCode, failedMergeJob.ErrorMessage
		pendingCreate, attemptedAt = pendingCreate || failedMergeJob.PendingTransportCreate, firstNonEmpty(failedMergeJob.TransportCreateAttemptedAt, attemptedAt)
	} else if pr.LastMergeJob != nil && commitMatchesHead(pr, pr.LastMergeJob.CommitOID) {
		completedSteps = pr.LastMergeJob.CompletedSteps
		pendingCreate = pendingCreate || (strings.TrimSpace(pr.ResolvedTransport) == "" && pr.LastMergeJob.PendingTransportCreate)
		attemptedAt = firstNonEmpty(attemptedAt, pr.LastMergeJob.TransportCreateAttemptedAt)
	}
	createdTR := ""
	if isTransportCreatedByPublication(pr, pr.ResolvedTransport) {
		createdTR = pr.ResolvedTransport
	}
	transOpts := TransitionOptions{
		Guard: parentGuard, AcquireExecutionEpoch: true, ActiveJobID: jobID,
		RecoveryBlock: BuildRecoveryBlockForReconcileStart(pr, reason, completedSteps, startedAt),
		MergeJob: &SapPrMergeJob{
			JobID: jobID, CommitOID: pr.HeadCommitOID, State: jobs.StateQueued, Phase: phaseName, Label: label,
			CompletedSteps: completedSteps, TotalSteps: totalSteps, ResumeAttempt: resumeAttempt, MaxResumeAttempts: maxResumeAttempts,
			Transport: pr.ResolvedTransport, CreatedTransport: createdTR, PendingTransportCreate: pendingCreate,
			TransportCreateAttemptedAt: attemptedAt, StartedAt: startedAt, ErrorCode: errCode, ErrorMessage: errMsg,
		},
	}
	recPrID := pr.ID
	pinnedScope, hasPinnedScope := ExecutionScopeFromContext(ctx)
	effectiveOwnerThreadID, fallbackCallerThreadID := resolveOwnerThreadID(pr, CallerThreadIDFromContext(ctx))
	var committedPR *SapPullRequest
	var markedOrphans []jobs.BackgroundJob
	var recGuard ExecutionGuard
	handedOffIDs := r.handedOffJobIDsLocked(recPrID)
	var predComp *jobs.PredecessorCompletion
	if parentGuard != nil && r.jobs.IsActive(parentGuard.JobID) {
		predState, predPhase := jobs.StateFailed, "failed"
		if errCode == "" && errMsg == "" {
			predState, predPhase = jobs.StateSucceeded, "completed"
		}
		predComp = &jobs.PredecessorCompletion{JobID: parentGuard.JobID, State: predState, Phase: predPhase, ErrorCode: errCode, ErrorMessage: errMsg, PhaseStats: extras.PredecessorPhaseStats}
	}
	committedPR, job, err := r.submitPRJobAtomic(ctx, pr, jobs.KindPrReconcile, jobID, phaseName, label, totalSteps, maxResumeAttempts, effectiveOwnerThreadID, parentGuard, predComp,
		func(txCtx context.Context, jobsToSave []jobs.BackgroundJob, activeIDs []string) error {
			var txErr error
			committedPR, markedOrphans, txErr = r.mgr.StartReconcileAtomic(txCtx, AtomicReconcileStartParams{
				PrID: recPrID, ParentGuard: parentGuard, Transition: transOpts, JobsToSave: jobsToSave, ActiveJobIDs: activeIDs,
				IgnoreActiveJobID: ignoreJobID, IgnoreActiveJobIDs: handedOffIDs, MarkOrphansForRecovery: extras.MarkOrphansForRecovery, OrphanReason: extras.OrphanReason,
			})
			if txErr == nil {
				recGuard = NewExecutionGuard(committedPR.ID, committedPR.ExecutionEpoch, jobID)
			}
			return txErr
		},
		func(jc *jobs.JobContext) error {
			return r.executeReconcileJobGuarded(jc, recPrID, recGuard, boundGrantID, reason, actor, fallbackCallerThreadID, pinnedScope, hasPinnedScope, resumeAttempt, maxResumeAttempts)
		}, pr.HeadCommitOID, func() *SapPullRequest { return committedPR })
	if err != nil {
		return nil, nil, err
	}
	if len(markedOrphans) > 0 {
		r.jobs.RecordExternalTerminalJobs(markedOrphans)
	}
	r.backend.EmitPrChanged(committedPR)
	return committedPR, job, nil
}

func (r *MergeRunner) executeReconcileJobGuarded(jc *jobs.JobContext, prID string, guard ExecutionGuard, expectedGrantID, reason string, actor SapPrActor, fallbackCallerThreadID string, pinnedScope PRExecutionScope, hasPinnedScope bool, resumeAttempt, maxResumeAttempts int) error {
	ctx := jc.Context()
	if hasPinnedScope {
		ctx = WithExecutionScope(ctx, pinnedScope)
	}
	return r.executeReconcileJobWithContextGuarded(ctx, jc, prID, guard, expectedGrantID, reason, actor, fallbackCallerThreadID, resumeAttempt, maxResumeAttempts)
}

func (r *MergeRunner) failReconcileToNeedsAttention(ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, guard ExecutionGuard, boundGrantID, errCode, revokeReason, summaryMsg string, report *ReconcileReport, cause error, pushObjects []PushOutcomeObject, failPhase string, failEff failure.Effect, failRetry failure.RetryPolicy) error {
	updated, _, tErr := r.transitionStateCompletingJob(ctx, jc, pr.ID, StateNeedsAttention, TransitionOptions{
		Guard: &guard, ClearActiveJob: true, RevokeGrantIfID: boundGrantID, SkipGrantRevoke: boundGrantID == "", RevokeGrantReason: revokeReason, Reconcile: report,
	}, jobs.JobOutcome{State: jobs.StateFailed, Phase: "failed", Label: summaryMsg, ErrorCode: errCode, ErrorMessage: summaryMsg})
	if tErr != nil {
		return transitionJobError(tErr, cause, fmt.Sprintf("%s; failed to transition PR to %s: %v", summaryMsg, StateNeedsAttention, tErr))
	}
	if updated != nil {
		r.reportMergeOutcome(ctx, updated, guard.JobID, boundGrantID, updated.ResolvedTransport, PushOutcomePartial, summaryMsg, pushObjects)
		r.backend.EmitPrChanged(updated)
	}
	if failPhase != "" {
		return jobs.NewJobFailure(errCode, failPhase, failEff, failRetry, summaryMsg, cause)
	}
	return jobs.NewJobError(errCode, summaryMsg, cause)
}

func (r *MergeRunner) executeReconcileJobWithContextGuarded(ctx context.Context, jc *jobs.JobContext, prID string, guard ExecutionGuard, expectedGrantID, reason string, actor SapPrActor, fallbackCallerThreadID string, resumeAttempt, maxResumeAttempts int) (retErr error) {
	defer func() {
		if rec := recover(); rec != nil {
			retErr = r.recoverJobPanic(ctx, jc, prID, guard, strings.TrimSpace(expectedGrantID), rec)
		}
	}()
	if strings.TrimSpace(fallbackCallerThreadID) != "" {
		ctx = WithCallerThreadID(ctx, fallbackCallerThreadID)
	}
	phase := jc.Stats().StartPhase("reconciling")
	defer phase.End()
	pr, err := r.mgr.Get(ctx, prID)
	if err != nil {
		return jobs.NewJobError(ErrCodeNotFound, err.Error(), err)
	}
	defer func() {
		r.reportCancelIfExplicit(ctx, jc, prID, pr, expectedGrantID, "reconcile job cancelled", nil, nil, true)
	}()
	if gErr := guard.Validate(pr); gErr != nil {
		return jobs.NewJobError(ErrCodeStaleExecution, gErr.Error(), gErr)
	}
	boundGrantID, now := strings.TrimSpace(expectedGrantID), r.clock().UTC()
	nowStr := now.Format(time.RFC3339Nano)
	if pr.PendingCheckpoint != nil && commitMatchesHead(pr, pr.PendingCheckpoint.CommitOID) {
		_, cpErr := r.completePendingCheckpointCommon(ctx, jc, pr, guard, boundGrantID, actor, false)
		return cpErr
	}
	failReconcileNonStale := func(errCode, conflictReason string, cause error) error {
		if errors.Is(cause, context.Canceled) || ctx.Err() == context.Canceled {
			return context.Canceled
		}
		if IsStaleExecutionError(cause) {
			return jobs.NewJobError(ErrCodeStaleExecution, cause.Error(), cause)
		}
		unk := 0
		if hasUncertainTransportCreate(pr) {
			unk = 1
		}
		return r.failReconcileToNeedsAttention(ctx, jc, pr, guard, boundGrantID, errCode, conflictReason, cause.Error(),
			&ReconcileReport{Outcome: "needs_attention", CheckedAt: nowStr, CommitOID: pr.HeadCommitOID, UnknownSteps: unk, ConflictReason: conflictReason, Summary: cause.Error()},
			cause, buildMergePushOutcomeObjects(ExtractMergeSteps(pr), nil, cause.Error()), "", "", "")
	}
	if resolvedCtx, sErr := r.resolveScope(ctx, pr); sErr != nil {
		errCode := domainErrCode(sErr, "RECONCILE_SCOPE_INVALID")
		return r.failReconcileToNeedsAttention(ctx, jc, pr, guard, boundGrantID, errCode, "reconcile_scope_invalid:"+errCode, sErr.Error(),
			buildReconcileFallbackReport(pr, nowStr, errCode, sErr.Error()), sErr, buildMergePushOutcomeObjects(ExtractMergeSteps(pr), nil, sErr.Error()), "", "", "")
	} else {
		ctx = resolvedCtx
	}
	// Step 0 idempotent transport reconciliation when $NEW_TRANSPORT creation outcome is uncertain.
	if strings.TrimSpace(pr.RequestedTransport) == NewTransportSentinel && strings.TrimSpace(pr.ResolvedTransport) == "" && hasUncertainTransportCreate(pr) {
		since, desc := transportCreateAttemptSince(pr, now), firstNonEmpty(pr.TransportDescription, pr.Title, fmt.Sprintf("SAP PR #%d", pr.Number))
		baseDetails := map[string]any{"pendingTransportCreate": true, "description": desc}
		if attemptedAt := transportAttemptedAt(pr); attemptedAt != "" {
			baseDetails["transportCreateAttemptedAt"] = attemptedAt
		}
		phase.AddHTTPCalls(1)
		rawMatches, fErr := r.backend.FindRecentTransports(ctx, jc, pr, since, desc)
		failTR := func(code, confReason, msg string, cause error) error {
			return r.failReconcileToNeedsAttention(ctx, jc, pr, guard, boundGrantID, code, confReason, msg,
				&ReconcileReport{Outcome: "needs_attention", CheckedAt: nowStr, CommitOID: pr.HeadCommitOID, UnknownSteps: 1, ConflictReason: confReason, Summary: msg, Details: baseDetails},
				cause, buildMergePushOutcomeObjects(ExtractMergeSteps(pr), nil, msg), "create_transport", failure.EffectUnknown, failure.RetryAfterUserAction)
		}
		if fErr != nil {
			return failTR(jobErrorCodeTransportLookupFailed, conflictReasonTransportLookupFailed, fErr.Error(), fErr)
		}
		switch matches := normalizeUniqueTransports(rawMatches); len(matches) {
		case 1:
			if updatedPR, sErr := r.persistResolvedTransportAtomic(ctx, jc, pr.ID, guard, matches[0]); sErr != nil {
				return failReconcileNonStale(jobErrorCodeTransportAdoptFailed, conflictReasonTransportAdoptFailed, sErr)
			} else if updatedPR != nil {
				pr = updatedPR
			}
		case 0:
			baseDetails["matchCount"] = 0
			return failTR(jobErrorCodeTransportCreateOutcomeUnknown, conflictReasonTransportCreateOutcomeUnk, fmt.Sprintf("Не удалось подтвердить, был ли создан транспорт SAP для PR#%d после предыдущей попытки (%s). Автоматическое повторное создание запрещено — проверьте запросы в SAP (SE09/SE10) и явно выберите транспорт при возобновлении.", pr.Number, desc), nil)
		default:
			baseDetails["candidateTransports"], baseDetails["matchCount"] = matches, len(matches)
			return failTR(jobErrorCodeAmbiguousCreatedTransport, conflictReasonAmbiguousCreatedTransport, fmt.Sprintf("Найдено несколько (%d) подходящих Workbench-запросов: %s. Выберите транспорт вручную.", len(matches), strings.Join(matches, ", ")), nil)
		}
	}

	extracted := r.extractMergePlan(ctx, pr)
	if extracted.Err != nil {
		ps := SummarizeReconcileEvidence(ReconcileEvidenceInput{ExpectedSteps: len(extracted.Steps), PlanErr: extracted.Err})
		return r.failReconcileToNeedsAttention(ctx, jc, pr, guard, boundGrantID, domainErrCode(extracted.Err, "RECONCILE_PLAN_EXTRACTION_FAILED"), domainErrCode(extracted.Err, "reconcile_plan_extraction_failed"), extracted.Err.Error(),
			&ReconcileReport{Outcome: "needs_attention", CheckedAt: nowStr, CommitOID: pr.HeadCommitOID, UnknownSteps: ps.UnknownSteps, ConflictReason: domainErrCode(extracted.Err, "reconcile_plan_extraction_failed"), Summary: extracted.Err.Error()},
			extracted.Err, nil, "reconcile", failure.EffectUnknown, failure.RetryNone)
	}
	steps := extracted.Steps
	statuses, inspectErr := r.inspectAllSteps(ctx, jc, pr, steps, phase)
	persistCtx := ctx
	if inspectErr != nil {
		if errors.Is(inspectErr, context.Canceled) || ctx.Err() == context.Canceled {
			return context.Canceled
		}
		if ctx.Err() != nil {
			var cancelPersist context.CancelFunc
			persistCtx, cancelPersist = context.WithTimeout(context.WithoutCancel(ctx), reconcilePersistTimeout)
			defer cancelPersist()
		}
	}
	expectedTR := r.resolveExistingTransportCandidate(ctx, pr)
	summary := SummarizeReconcileEvidence(ReconcileEvidenceInput{ExpectedSteps: len(steps), ExpectedTransport: expectedTR, VerifiedNoOp: extracted.VerifiedNoOp, PlanErr: extracted.Err, InspectErr: inspectErr, Statuses: statuses})
	stepByIdx := make(map[int]ReconcileStepStatus, len(summary.StepStatuses))
	for _, st := range summary.StepStatuses {
		stepByIdx[st.StepIndex] = st
	}
	fsmSteps, evSteps := make([]fsm.StepSnapshot, len(steps)), make([]fsm.ReconcileStepEvidence, 0, len(summary.StepStatuses))
	for i, st := range steps {
		id, ds := IdentityOf(st), fsm.DispatchUncertain
		if obs, ok := stepByIdx[st.Index]; ok && obs.EffectiveOutcome() == ReconcileConfirmedApplied {
			ds = fsm.DispatchCompleted
		}
		fsmSteps[i] = fsm.StepSnapshot{Index: st.Index, Operation: id.Operation, ObjectKey: st.ObjectKey, Path: normalizePRPath(st.Path), Verifiable: !IsUnverifiableMutation(id.Operation), DispatchState: ds}
	}
	for _, st := range summary.StepStatuses {
		cts := st.EffectiveCTS()
		evSteps = append(evSteps, fsm.ReconcileStepEvidence{StepIndex: st.StepIndex, Outcome: fsm.ReconcileOutcome(st.EffectiveOutcome()), CTSOutcome: fsm.CTSOutcome(cts.Outcome), CTSTransport: cts.Transport, CTSPackage: cts.Package, ActualETag: st.ActualETag, Reason: st.Reason})
	}
	recJobID := firstNonEmpty(guard.JobID, pr.ActiveJobID, "reconcile-job")
	recSnap := pr.fsmSnapshot(boundGrantID, boundGrantID != "", nil, resumeAttempt, maxResumeAttempts)
	recSnap.State, recSnap.ExecutionEpoch, recSnap.ActiveJobID, recSnap.HasPendingTransportCreate, recSnap.Steps = fsm.StateReconciling, guard.Epoch, recJobID, false, fsmSteps
	if expectedTR != "" && strings.TrimSpace(recSnap.ResolvedTransport) == "" {
		recSnap.ResolvedTransport = expectedTR
	}
	recEv := fsm.ReconcileEvidenceEvent{ExecutionEpoch: recSnap.ExecutionEpoch, JobID: recJobID, Steps: evSteps, VerifiedNoOp: summary.VerifiedNoOp, ResolvedTransport: expectedTR, At: now}
	if inspectErr != nil {
		recEv.InspectErrorCode, recEv.InspectErrorMessage = "RECONCILE_INSPECT_TIMEOUT", inspectErr.Error()
	}
	if !pr.IsDraft && boundGrantID != "" && resumeAttempt < maxResumeAttempts {
		recEv.AutoResumeJobID = "auto-resume-pending"
	}
	recDec, recDecErr := fsm.Decide(recSnap, recEv)
	if recDecErr != nil {
		return failReconcileNonStale("RECONCILE_FSM_REJECTED", "reconcile_fsm_rejected", recDecErr)
	}

	// OUTCOME 1: 100% steps confirmed applied -> merged
	if recDec.NextState == fsm.StateMerged {
		if issues := VerifyMergePlanCompleteness(pr, steps); len(issues) > 0 {
			incErr := newMergeIncompleteError(issues)
			drifted, _ := incErr.Details["driftedObjects"].([]string)
			return r.failReconcileToNeedsAttention(ctx, jc, pr, guard, boundGrantID, ErrCodeMergeIncomplete, "merge_incomplete", incErr.Message,
				&ReconcileReport{Outcome: "needs_attention", CheckedAt: nowStr, CommitOID: pr.HeadCommitOID, RecordedSteps: summary.RecordedSteps, RemainingSteps: summary.RemainingSteps, UnknownSteps: summary.UnknownSteps, ConflictReason: ErrCodeMergeIncomplete, DriftedObjects: drifted, StepStatuses: summary.StepStatuses, Summary: incErr.Message, Details: incErr.Details},
				incErr, buildReconcilePushOutcomeObjects(summary.StepStatuses), "", "", "")
		}
		if latestPR, vErr := r.mgr.VerifyExecutionGuard(ctx, guard); vErr != nil {
			return failReconcileNonStale("RECONCILE_GUARD_VERIFY_FAILED", "reconcile_guard_verify_failed", vErr)
		} else {
			pr = latestPR
		}
		stepStates := filledStrings(len(steps), "succeeded")
		if boundGrantID != "" && actor.ID == "" && actor.Name == "" {
			if g, gErr := r.mgr.GetApprovalGrant(ctx, pr.ID); gErr == nil && g != nil && g.ID == boundGrantID {
				actor = g.ApprovedBy
			}
		}
		updatedETags, errCode, cpErr, _ := r.updateCheckpointsHandlingScope(ctx, pr, summary.WriteResults, pr.ResolvedTransport, boundGrantID, actor)
		if cpErr != nil {
			if errors.Is(cpErr, context.Canceled) {
				return context.Canceled
			}
			return r.enterCheckpointPending(ctx, jc, pr, guard, expectedTR, boundGrantID, actor, summary.WriteResults, updatedETags, summary.RecordedSteps, len(steps), stepStates, steps, extracted.VerifiedNoOp, summary.RecordedCTS, summary.StepStatuses, errCode, cpErr)
		}
		return r.finalizeMergedPR(ctx, jc, pr, guard, expectedTR, boundGrantID, actor, mergeETagMaps(extractETagsFromWriteResultsWithSteps(summary.WriteResults, steps), updatedETags), summary.RecordedSteps, len(steps), stepStates, steps, extracted.VerifiedNoOp, summary.RecordedCTS, &ReconcileReport{
			Outcome: "merged", CheckedAt: nowStr, CommitOID: pr.HeadCommitOID, InSync: true, RecordedSteps: summary.RecordedSteps, StepStatuses: summary.StepStatuses, Summary: fmt.Sprintf("Все %d шагов подтверждены в SAP и CTS/E071.", len(steps)),
		})
	}

	// OUTCOME 2: Auto-Resume
	if recDec.NextState == fsm.StateMerging && recDec.AttemptOutcome == fsm.AttemptOutcomeAutoResuming {
		failAutoResume := func(reasonCode, revokeReason, msg string) error {
			return r.failReconcileToNeedsAttention(persistCtx, jc, pr, guard, boundGrantID, reasonCode, revokeReason, msg,
				&ReconcileReport{Outcome: "needs_attention", CheckedAt: nowStr, CommitOID: pr.HeadCommitOID, InSync: summary.InSync, RecordedSteps: summary.RecordedSteps, RemainingSteps: summary.RemainingSteps, UnknownSteps: summary.UnknownSteps, ConflictReason: reasonCode, DriftedObjects: summary.DriftedObjects, StepStatuses: summary.StepStatuses, Summary: msg},
				nil, buildReconcilePushOutcomeObjects(summary.StepStatuses), "", "", "")
		}
		checkGrant := func(when string) (*MergeApprovalGrant, error, bool) {
			g, curPR, gErr := r.mgr.ValidateApprovalGrant(ctx, pr.ID)
			if errors.Is(gErr, context.Canceled) || ctx.Err() == context.Canceled {
				return nil, context.Canceled, true
			}
			if gErr != nil && IsCode(gErr, ErrCodeGrantInvalid) {
				return nil, failAutoResume(ErrCodeGrantInvalid, "auto_resume_grant_changed", gErr.Error()), true
			}
			if gErr != nil || g == nil {
				return nil, nil, false
			}
			if curPR != nil && curPR.IsDraft {
				return nil, failAutoResume(ErrCodeInvalidState, "auto_resume_rejected:"+ErrCodeInvalidState, NewDraftMergeError(curPR, MergeStartAutoResume).Message), true
			}
			if g.ID != boundGrantID {
				return nil, failAutoResume(ErrCodeGrantInvalid, "auto_resume_grant_changed", fmt.Sprintf("Авто-возобновление отклонено%s: approval grant изменился (ожидался %s, обнаружен %s).", when, boundGrantID, g.ID)), true
			}
			if strings.TrimSpace(g.EffectiveTargetDigest) == "" {
				return nil, failAutoResume(ErrCodeGrantInvalid, "auto_resume_grant_changed", fmt.Sprintf("Авто-возобновление отклонено%s: approval grant %s не содержит effectiveTargetDigest.", when, g.ID)), true
			}
			return g, nil, false
		}
		if g, earlyErr, stop := checkGrant(""); stop {
			return earlyErr
		} else if g != nil {
			nextAttempt, delay := resumeAttempt+1, r.computeBackoff(resumeAttempt)
			jc.SetRetry(nextAttempt, maxResumeAttempts, r.clock().UTC().Add(delay).Format(time.RFC3339Nano))
			jc.UpdateProgress(jobs.ProgressUpdate{Phase: "resuming", Label: fmt.Sprintf("Авто-возобновление записи PR#%d (попытка %d из %d)", pr.Number, nextAttempt, maxResumeAttempts)})
			if delay > 0 {
				timer := time.NewTimer(delay)
				select {
				case <-ctx.Done():
					timer.Stop()
					return ctx.Err()
				case <-timer.C:
				}
			}
			if postGrant, earlyErr, stop := checkGrant(" после ожидания"); stop {
				return earlyErr
			} else if postGrant != nil {
				if _, vErr := r.mgr.VerifyExecutionGuard(ctx, guard); vErr != nil {
					return failReconcileNonStale("RECONCILE_GUARD_VERIFY_FAILED", "reconcile_guard_verify_failed", vErr)
				}
				_, _, startErr := r.startMergeInternal(ctx, MergeStartRequest{PrID: pr.ID, ApprovedBy: postGrant.ApprovedBy, CallerThreadID: CallerThreadIDFromContext(ctx), MaxResumeAttempts: maxResumeAttempts}, MergeStartAutoResume, summary.RecordedIndices, summary.RecordedCTS, nextAttempt, &guard, boundGrantID)
				if startErr == nil {
					r.recordAudit(ctx, pr, "sap_pr_auto_resume", pr.ResolvedTransport, boundGrantID, postGrant.ApprovedBy, "resuming", "", "", map[string]any{"mode": string(MergeStartAutoResume), "reason": reason, "resumeAttempt": nextAttempt, "maxResumeAttempts": maxResumeAttempts, "recordedSteps": summary.RecordedSteps, "remainingSteps": summary.RemainingSteps, "unknownSteps": summary.UnknownSteps})
					return nil
				}
				if errors.Is(startErr, context.Canceled) || ctx.Err() == context.Canceled {
					return context.Canceled
				}
				if IsStaleExecutionError(startErr) {
					return jobs.NewJobError(ErrCodeStaleExecution, startErr.Error(), startErr)
				}
				errCode := domainErrCode(startErr, "AUTO_RESUME_START_FAILED")
				return failAutoResume(errCode, "auto_resume_rejected:"+errCode, startErr.Error())
			}
		}
	}

	// OUTCOME 3a: All steps confirmed not applied -> revert to open
	if recDec.NextState == fsm.StateOpen && recDec.AttemptOutcome == fsm.AttemptOutcomeRevertedToOpen {
		report := &ReconcileReport{Outcome: "reverted_to_open", CheckedAt: nowStr, CommitOID: pr.HeadCommitOID, InSync: summary.InSync, RecordedSteps: summary.RecordedSteps, RemainingSteps: summary.RemainingSteps, StepStatuses: summary.StepStatuses, Summary: fmt.Sprintf("Изменения в SAP не записаны (%s). PR возвращён в open и готов к повторному Merge.", reason)}
		recordedSteps := summary.RecordedSteps
		updated, _, tErr := r.transitionStateCompletingJob(ctx, jc, pr.ID, StateOpen, TransitionOptions{
			Guard: &guard, ClearActiveJob: true, RevokeGrantIfID: boundGrantID, SkipGrantRevoke: boundGrantID == "",
			RevokeGrantReason: "reconcile_reverted_to_open", Reconcile: report, ClearRecoveryBlock: true, OutboxEffects: recDec.Effects,
		}, jobs.JobOutcome{State: jobs.StateSucceeded, Phase: "completed", Label: report.Summary, CompletedSteps: &recordedSteps})
		if tErr != nil {
			return transitionJobError(tErr, nil, tErr.Error())
		}
		if updated != nil {
			r.reportMergeOutcome(ctx, updated, guard.JobID, boundGrantID, updated.ResolvedTransport, PushOutcomeFailed, reason, buildReconcilePushOutcomeObjects(summary.StepStatuses))
			r.backend.EmitPrChanged(updated)
		}
		return nil
	}

	// OUTCOME 3b: needs_attention (promoting ActualETags of confirmed applied steps #302)
	allReasons := append(slices.Clone(summary.ConflictReasons), summary.UnknownReasons...)
	if inspectErr != nil {
		allReasons = append(allReasons, inspectErr.Error())
	}
	if summary.PlanIncomplete && len(steps) == 0 && len(allReasons) == 0 {
		allReasons = append(allReasons, "empty_merge_plan_unverified")
	}
	conflictReason := firstNonEmpty(strings.Join(allReasons, "; "), "resume_attempts_exhausted")
	reportSummary := fmt.Sprintf("Требуется внимание: записано %d из %d шагов (%s).", summary.RecordedSteps, len(steps), conflictReason)
	if summary.UnknownSteps > 0 {
		reportSummary = fmt.Sprintf("Требуется внимание: записано %d, осталось %d, неизвестно %d из %d шагов (%s).", summary.RecordedSteps, summary.RemainingSteps, summary.UnknownSteps, len(steps), conflictReason)
	}
	report := &ReconcileReport{Outcome: "needs_attention", CheckedAt: nowStr, CommitOID: pr.HeadCommitOID, InSync: summary.InSync, RecordedSteps: summary.RecordedSteps, RemainingSteps: summary.RemainingSteps, UnknownSteps: summary.UnknownSteps, ConflictReason: conflictReason, DriftedObjects: summary.DriftedObjects, StepStatuses: summary.StepStatuses, Summary: reportSummary}
	if summary.ExplicitCTSBlocked || summary.CTSMissingSteps > 0 || summary.CTSUnknownSteps > 0 {
		report.Details = map[string]any{"transport": strings.TrimSpace(expectedTR), "ctsMissing": summary.CTSMissingSteps, "ctsUnknown": summary.CTSUnknownSteps, "driftedObjects": summary.DriftedObjects, "conflictReason": conflictReason}
	}
	recordedSteps := summary.RecordedSteps
	recOutcome := jobs.JobOutcome{State: jobs.StateSucceeded, Phase: "completed", Label: reportSummary, CompletedSteps: &recordedSteps}
	if inspectErr != nil {
		recOutcome = jobs.JobOutcome{State: jobs.StateFailed, Phase: "failed", Label: reportSummary, CompletedSteps: &recordedSteps, ErrorCode: "RECONCILE_INSPECT_TIMEOUT", ErrorMessage: inspectErr.Error()}
	}
	updated, _, tErr := r.transitionStateCompletingJob(persistCtx, jc, pr.ID, StateNeedsAttention, TransitionOptions{
		Guard: &guard, ClearActiveJob: true, RevokeGrantIfID: boundGrantID, SkipGrantRevoke: boundGrantID == "",
		RevokeGrantReason: "reconcile_needs_attention", Reconcile: report, StepBaseETagUpdates: collectConfirmedStepETags(statuses, steps), OutboxEffects: recDec.Effects,
	}, recOutcome)
	if tErr != nil {
		return transitionJobError(tErr, inspectErr, tErr.Error())
	}
	if updated != nil {
		r.reportMergeOutcome(persistCtx, updated, guard.JobID, boundGrantID, updated.ResolvedTransport, PushOutcomePartial, reportSummary, buildReconcilePushOutcomeObjects(summary.StepStatuses))
		r.backend.EmitPrChanged(updated)
	}
	if inspectErr != nil {
		return jobs.NewJobFailure("RECONCILE_INSPECT_TIMEOUT", "reconcile", failure.EffectUnknown, failure.RetryAfterReconcile, inspectErr.Error(), inspectErr)
	}
	return nil
}

func recordReconcileStatusETag(dst map[string]string, st StepReconcileStatus, stepByIdx map[int]MergeStep) {
	etag := strings.TrimSpace(st.ActualETag)
	if etag == "" || isPlaceholderETag(etag) {
		return
	}
	if method := strings.ToUpper(strings.TrimSpace(st.Identity.Method)); method != "" {
		if st.EffectiveOutcome() != ReconcileConfirmedApplied {
			return
		}
		if found, ok := stepByIdx[st.StepIndex]; ok && isClassMethodMergeStep(found) {
			recordStepETagEntries(dst, found, etag)
			return
		}
		objKey := firstNonEmpty(st.ObjectKey, st.Identity.ObjectKey)
		if cls, ok := strings.CutPrefix(strings.TrimSpace(objKey), "CLASS:"); ok && cls != "" {
			dst[CanonicalObjectKey("CLASS", cls)+":method:"+method] = etag
		}
		return
	}
	ms := MergeStep{ObjectKey: st.ObjectKey, Path: st.Path}
	if found, ok := stepByIdx[st.StepIndex]; ok {
		found.Path, found.ObjectKey = firstNonEmpty(found.Path, st.Path), firstNonEmpty(found.ObjectKey, st.ObjectKey)
		ms = found
	}
	recordStepETagEntries(dst, ms, etag)
}

func collectConfirmedStepETags(statuses []StepReconcileStatus, steps []MergeStep) map[string]string {
	stepByIdx := make(map[int]MergeStep, len(steps))
	for _, st := range steps {
		stepByIdx[st.Index] = st
	}
	var out map[string]string
	for _, st := range statuses {
		if st.EffectiveOutcome() == ReconcileConfirmedApplied && strings.TrimSpace(st.ActualETag) != "" {
			if out == nil {
				out = make(map[string]string, len(statuses)*2)
			}
			recordReconcileStatusETag(out, st, stepByIdx)
		}
	}
	return out
}

func inspectResultMatchesIdentity(res *StepReconcileStatus, exp StepIdentity) bool {
	return res != nil &&
		(res.ObjectKey == "" || exp.ObjectKey == "" || strings.EqualFold(res.ObjectKey, exp.ObjectKey)) &&
		(res.Path == "" || exp.Path == "" || normalizePRPath(res.Path) == exp.Path) &&
		(res.Identity.ObjectKey == "" || exp.ObjectKey == "" || strings.EqualFold(res.Identity.ObjectKey, exp.ObjectKey)) &&
		(res.Identity.Path == "" || exp.Path == "" || normalizePRPath(res.Identity.Path) == exp.Path) &&
		(res.Identity.Operation == "" || exp.Operation == "" || strings.EqualFold(res.Identity.Operation, exp.Operation)) &&
		((res.Identity.Method == "" && !(exp.Method != "" && res.Identity.Operation != "")) || strings.EqualFold(strings.TrimSpace(res.Identity.Method), strings.TrimSpace(exp.Method)))
}

func (r *MergeRunner) runParallelInspect(ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, steps []MergeStep, fn func(idx int, st MergeStep, expectedTR string, acqErr error)) {
	expectedTR := r.resolveExistingTransportCandidate(ctx, pr)
	r.runParallelReads(ctx, jc, pr.ProfileID, len(steps), func(idx int, acqErr error) {
		if acqErr != nil && jc == nil {
			return
		}
		fn(idx, steps[idx], expectedTR, acqErr)
	})
}

func (r *MergeRunner) inspectAllSteps(ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, steps []MergeStep, phase *jobs.PhaseHandle) ([]StepReconcileStatus, error) {
	if len(steps) == 0 {
		return nil, nil
	}
	out, ids := make([]StepReconcileStatus, len(steps)), make([]StepIdentity, len(steps))
	makeUnknown := func(idx int, id StepIdentity, reason string) StepReconcileStatus {
		return StepReconcileStatus{StepIndex: idx, Identity: id, ObjectKey: id.ObjectKey, Path: id.Path, Outcome: ReconcileUnknown, State: ReconcileUnknown.LegacyState(), Reason: reason}
	}
	for i, step := range steps {
		id := IdentityOf(step)
		id.Index = i
		ids[i], out[i] = id, makeUnknown(i, id, "inspect_not_completed")
	}
	var mu sync.Mutex
	r.runParallelInspect(ctx, jc, pr, steps, func(idx int, st MergeStep, expectedTR string, acqErr error) {
		expectedID := ids[idx]
		var final StepReconcileStatus
		if acqErr != nil {
			final = makeUnknown(idx, expectedID, fmt.Sprintf("inspect_acquire_failed: %v", acqErr))
		} else {
			res, err := r.backend.InspectStepInSAP(ctx, jc, pr, st, expectedTR)
			switch {
			case err != nil:
				final = makeUnknown(idx, expectedID, fmt.Sprintf("inspect_error: %v", err))
			case res == nil:
				final = makeUnknown(idx, expectedID, "inspect_empty_result")
			case !inspectResultMatchesIdentity(res, expectedID):
				final = makeUnknown(idx, expectedID, "step_identity_mismatch")
			default:
				if phase != nil && res.HTTPCalls > 0 {
					phase.AddHTTPCalls(res.HTTPCalls)
				}
				final = *res
				final.StepIndex, final.Identity, final.ObjectKey, final.Path, final.Outcome = idx, expectedID, firstNonEmpty(final.ObjectKey, expectedID.ObjectKey), normalizePRPath(firstNonEmpty(final.Path, expectedID.Path)), final.EffectiveOutcome()
				final.State = final.Outcome.LegacyState()
				if final.CTS != nil {
					normCTS := final.CTS.Normalized()
					final.CTS = &normCTS
				}
			}
		}
		mu.Lock()
		out[idx] = final
		mu.Unlock()
	})
	return out, ctx.Err()
}

func (r *MergeRunner) computeBackoff(attempt int) time.Duration {
	if len(r.backoffSchedule) == 0 {
		return 0
	}
	base := r.backoffSchedule[min(max(0, attempt), len(r.backoffSchedule)-1)]
	if r.jitterFn != nil {
		return r.jitterFn(base)
	}
	return base
}

func (r *MergeRunner) ResumeMerge(ctx context.Context, req MergeStartRequest) (*SapPullRequest, *jobs.BackgroundJob, error) {
	unlockPR := r.lockPR(req.PrID)
	defer unlockPR()
	pr, err := r.mgr.Get(ctx, req.PrID)
	if err != nil {
		return nil, nil, err
	}
	parentGuard := NewExecutionGuard(pr.ID, pr.ExecutionEpoch, pr.ActiveJobID)
	if pr.State == StateCheckpointPending && pr.PendingCheckpoint != nil {
		if exp := strings.TrimSpace(req.ExpectedHeadSha); exp != "" && exp != pr.HeadCommitOID {
			return nil, nil, NewDomainError(ErrCodeHeadShaMismatch, fmt.Sprintf("PR#%d head commit %q does not match expectedHeadSha %q", pr.Number, pr.HeadCommitOID, exp), map[string]any{"prId": pr.ID, "headCommitOid": pr.HeadCommitOID, "expectedHeadSha": exp, "mode": string(MergeStartManualResume)})
		}
		override, ovErr := normalizeAndValidateTransportOverride(pr, MergeStartManualResume, req.TransportOverride)
		if ovErr != nil {
			return nil, nil, ovErr
		}
		if isTransportOverrideChange(pr, override) {
			return nil, nil, newTransportChangeBlockedError(pr, override, "sap_publication_already_confirmed", nil)
		}
		if strings.TrimSpace(pr.OwnerThreadID) == "" && strings.TrimSpace(req.CallerThreadID) != "" {
			ctx = WithCallerThreadID(ctx, req.CallerThreadID)
		}
		return r.startReconcileLocked(ctx, pr.ID, "checkpoint_pending_resume", req.ApprovedBy, 0, r.maxResumeAttempts, &parentGuard, "", nil, reconcileStartExtras{})
	}
	if err := validatePublicationEligibility(pr, req, MergeStartManualResume, &parentGuard, "", 0); err != nil {
		return nil, nil, err
	}
	if err := r.ensureNoActivePRJob(ctx, pr, "", "already has an active job"); err != nil {
		return nil, nil, err
	}
	override, ovErr := normalizeAndValidateTransportOverride(pr, MergeStartManualResume, req.TransportOverride)
	if ovErr != nil {
		return nil, nil, ovErr
	}
	transportChanged := isTransportOverrideChange(pr, override)
	controlledPendingCreateExit := transportChanged && override != "" && canResolvePendingTransportCreateWithOverride(pr, override)
	if block := ActiveRecoveryBlock(pr); block != nil && !controlledPendingCreateExit {
		if block.Reason == RecoveryReasonTransportUnresolved {
			return nil, nil, NewPendingPublicationError(pr, block, "resume_merge")
		}
		if block.UnknownSteps > 0 || block.Reason == RecoveryReasonUnknownMutation {
			if transportChanged {
				return nil, nil, NewPendingPublicationError(pr, block, "transport_override")
			}
			unknownReasons := make(map[int]string)
			if pr.LastReconcile != nil && commitMatchesHead(pr, pr.LastReconcile.CommitOID) {
				for _, st := range pr.LastReconcile.StepStatuses {
					if st.EffectiveOutcome() == ReconcileUnknown {
						reason := firstNonEmpty(st.Reason, "reconcile_outcome_unknown")
						if st.Identity != nil && st.Identity.Method != "" {
							reason = fmt.Sprintf("method=%s: %s", strings.ToUpper(strings.TrimSpace(st.Identity.Method)), reason)
						}
						unknownReasons[st.StepIndex] = reason
					}
				}
			}
			return nil, nil, newResumeUnknownError(pr.Number, pr.ID, unknownReasons)
		}
	}
	if override == "" && hasUncertainTransportCreate(pr) {
		return nil, nil, newTransportCreateUnknownError(pr, fmt.Sprintf("Нельзя возобновить публикацию PR#%d: исход предыдущего создания транспорта не подтверждён. Проверьте запросы в SAP (SE09/SE10) и явно укажите существующий транспорт.", pr.Number))
	}
	if transportChanged {
		if _, tvErr := validateTransportOverridePrecheck(pr, MergeStartManualResume, override); tvErr != nil {
			return nil, nil, tvErr
		}
	}
	if strings.TrimSpace(pr.OwnerThreadID) == "" && strings.TrimSpace(req.CallerThreadID) != "" {
		ctx = WithCallerThreadID(ctx, req.CallerThreadID)
	}
	skip, skipCTS, unknownInReport, knownNotApplied := make(map[int]bool), make(map[int]CTSEvidence), make(map[int]string), make(map[int]bool)
	reportHasGlobalUnknown, hasUnmatchedStatus := false, false
	extracted := r.extractMergePlan(ctx, pr)
	if extracted.Err != nil {
		return nil, nil, extracted.Err
	}
	steps := extracted.Steps
	if transportChanged {
		for _, st := range steps {
			if unvReason, unverifiable := UnverifiableMutationReason(IdentityOf(st).Operation); unverifiable {
				return nil, nil, newTransportChangeBlockedError(pr, override, "unverifiable_mutation_step", map[string]any{"stepIndex": st.Index, "operation": IdentityOf(st).Operation, "detail": unvReason})
			}
		}
		if len(steps) == 0 && !extracted.VerifiedNoOp {
			return nil, nil, newTransportChangeBlockedError(pr, override, "empty_merge_plan_unverified", nil)
		}
		if r.backend == nil {
			return nil, nil, newTransportChangeBlockedError(pr, override, "backend_unavailable_for_verification", nil)
		}
	}
	expectedTR := r.resolveExistingTransportCandidate(ctx, pr)
	if rec := pr.LastReconcile; rec != nil && commitMatchesHead(pr, rec.CommitOID) {
		isOnlyTRUnknown := controlledPendingCreateExit && isTransportCreateOnlyUnknownReport(rec)
		if !isOnlyTRUnknown && rec.UnknownSteps > 0 && len(rec.StepStatuses) == 0 {
			reportHasGlobalUnknown = true
		}
		for _, st := range rec.StepStatuses {
			eff := st.EffectiveOutcome()
			idx, matched := matchStepStatusIndex(st, steps)
			if eff == ReconcileConfirmedApplied {
				if rec.CommitOID != "" {
					stOp := ""
					if st.Identity != nil {
						stOp = strings.TrimSpace(st.Identity.Operation)
					}
					if cts := st.EffectiveCTS(); cts.IsSatisfiedForStep(stOp, expectedTR) {
						if matched {
							skip[idx], skipCTS[idx] = true, cts
						} else {
							hasUnmatchedStatus = true
						}
					}
				}
				continue
			}
			if !matched {
				if eff == ReconcileUnknown {
					reportHasGlobalUnknown = true
				} else {
					hasUnmatchedStatus = true
				}
				continue
			}
			if eff == ReconcileUnknown {
				delete(skip, idx)
				delete(skipCTS, idx)
				unknownInReport[idx] = firstNonEmpty(st.Reason, "reconcile_outcome_unknown")
			} else if !skip[idx] && eff == ReconcileConfirmedNotApplied {
				if cur, ok := findStepByIndex(steps, idx); ok {
					if unvReason, unverifiable := UnverifiableMutationReason(IdentityOf(cur).Operation); unverifiable {
						unknownInReport[idx] = unvReason
					} else {
						knownNotApplied[idx] = true
					}
				}
			}
		}
		if !isOnlyTRUnknown && rec.HasUnknownOutcomes() && len(unknownInReport) == 0 {
			reportHasGlobalUnknown = true
		}
	}
	if reportHasGlobalUnknown {
		return nil, nil, newResumeUnknownError(pr.Number, pr.ID, unknownInReport)
	}
	pendingUnverifiable, hasUnverifiedSteps := make(map[int]string), hasUnmatchedStatus || len(skip) == 0
	for _, st := range steps {
		if skip[st.Index] {
			continue
		}
		if unvReason, unverifiable := UnverifiableMutationReason(IdentityOf(st).Operation); unverifiable {
			pendingUnverifiable[st.Index] = unvReason
		} else if !knownNotApplied[st.Index] {
			hasUnverifiedSteps = true
		}
	}
	needInspect := len(unknownInReport) > 0 || len(pendingUnverifiable) > 0 || hasUnverifiedSteps
	if !transportChanged && (len(unknownInReport) > 0 || (len(pendingUnverifiable) > 0 && pr.State != StateOpen)) && (r.backend == nil || len(steps) == 0) {
		for idx, reason := range pendingUnverifiable {
			if _, exists := unknownInReport[idx]; !exists {
				unknownInReport[idx] = reason
			}
		}
		return nil, nil, newResumeUnknownError(pr.Number, pr.ID, unknownInReport)
	}
	if resolvedCtx, sErr := r.resolveScope(ctx, pr); sErr != nil {
		return nil, nil, sErr
	} else {
		ctx = resolvedCtx
	}
	var liveEvidence *transportOverrideEvidence
	if transportChanged {
		statuses, inspectErr := r.inspectAllSteps(ctx, nil, pr, steps, nil)
		if inspectErr != nil {
			if errors.Is(inspectErr, context.Canceled) {
				return nil, nil, inspectErr
			}
			return nil, nil, newTransportChangeBlockedError(pr, override, "transport_verification_failed", map[string]any{"detail": inspectErr.Error()})
		}
		liveEvidence = &transportOverrideEvidence{Steps: steps, VerifiedNoOp: extracted.VerifiedNoOp, HasUnverifiableStep: len(pendingUnverifiable) > 0, HasSkippedSteps: len(skip) > 0, PlanErr: extracted.Err, InspectErr: inspectErr, Summary: SummarizeReconcileEvidence(ReconcileEvidenceInput{ExpectedSteps: len(steps), ExpectedTransport: expectedTR, VerifiedNoOp: extracted.VerifiedNoOp, PlanErr: extracted.Err, InspectErr: inspectErr, Statuses: statuses})}
		if _, tvErr := validateTransportOverride(pr, req, MergeStartManualResume, liveEvidence); tvErr != nil {
			return nil, nil, tvErr
		}
	} else if r.backend != nil && len(steps) > 0 && needInspect {
		unknownFound, err := r.inspectPendingStepsForResume(ctx, pr, steps, skip, skipCTS, unknownInReport)
		if err != nil {
			return nil, nil, err
		}
		if len(unknownFound) > 0 {
			return nil, nil, newResumeUnknownError(pr.Number, pr.ID, unknownFound)
		}
	}
	if strings.TrimSpace(req.ExpectedHeadSha) == "" && pr.HeadCommitOID != "" {
		req.ExpectedHeadSha = pr.HeadCommitOID
	}
	return r.startMergeLocked(ctx, req, MergeStartManualResume, skip, skipCTS, 0, &parentGuard, "", liveEvidence)
}

func findStepByIndex(steps []MergeStep, idx int) (MergeStep, bool) {
	for _, st := range steps {
		if st.Index == idx {
			return st, true
		}
	}
	return MergeStep{}, false
}

func newResumeUnknownError(prNumber int, prID string, unknown map[int]string) *DomainError {
	indices := slices.Sorted(maps.Keys(unknown))
	reasons := make([]string, 0, len(indices)+1)
	for _, idx := range indices {
		if r := strings.TrimSpace(unknown[idx]); r != "" {
			reasons = append(reasons, fmt.Sprintf("step %d: %s", idx, r))
		}
	}
	if len(reasons) == 0 {
		reasons = append(reasons, "reconcile_outcome_unknown")
	}
	return NewDomainFailure(ErrCodeReconcileUnknown, "reconcile", failure.EffectUnknown, failure.RetryAfterUserAction,
		fmt.Sprintf("Нельзя повторить публикацию PR#%d: эффект предыдущей мутации не подтверждён (%s).", prNumber, strings.Join(reasons, "; ")),
		map[string]any{"prId": prID, "unknownStepIndices": indices, "unknownReasons": reasons})
}

func matchStepStatusIndex(st ReconcileStepStatus, steps []MergeStep) (int, bool) {
	stPath, stObjKey, stOp, stMethod := normalizePRPath(st.Path), strings.TrimSpace(st.ObjectKey), "", ""
	if st.Identity != nil {
		stPath, stObjKey, stOp, stMethod = firstNonEmpty(stPath, normalizePRPath(st.Identity.Path)), firstNonEmpty(stObjKey, st.Identity.ObjectKey), strings.TrimSpace(st.Identity.Operation), strings.ToUpper(strings.TrimSpace(st.Identity.Method))
	}
	compat := func(curID StepIdentity, reqPath, reqObj bool) bool {
		return (!reqPath || curID.Path == stPath) && (!reqObj || strings.EqualFold(curID.ObjectKey, stObjKey)) &&
			(stObjKey == "" || curID.ObjectKey == "" || strings.EqualFold(curID.ObjectKey, stObjKey)) &&
			(stOp == "" || curID.Operation == "" || strings.EqualFold(curID.Operation, stOp)) &&
			((stMethod == "" && curID.Method == "") || strings.EqualFold(stMethod, strings.TrimSpace(curID.Method)))
	}
	if stPath != "" || stObjKey != "" {
		reqPath, reqObj := stPath != "", stPath == "" && stObjKey != ""
		var matches []int
		for _, cur := range steps {
			if compat(IdentityOf(cur), reqPath, reqObj) {
				matches = append(matches, cur.Index)
			}
		}
		if len(matches) == 1 {
			return matches[0], true
		}
		if len(matches) > 1 && st.StepIndex >= 0 && st.StepIndex < len(steps) && compat(IdentityOf(steps[st.StepIndex]), reqPath, reqObj) {
			return steps[st.StepIndex].Index, true
		}
		return 0, false
	}
	if st.StepIndex >= 0 && st.StepIndex < len(steps) && compat(IdentityOf(steps[st.StepIndex]), false, false) {
		return steps[st.StepIndex].Index, true
	}
	return 0, false
}

func (r *MergeRunner) inspectPendingStepsForResume(ctx context.Context, pr *SapPullRequest, steps []MergeStep, skip map[int]bool, skipCTS map[int]CTSEvidence, unknownInReport map[int]string) (map[int]string, error) {
	pending := make([]MergeStep, 0, len(steps))
	for _, step := range steps {
		if !skip[step.Index] {
			pending = append(pending, step)
		}
	}
	var mu sync.Mutex
	var scopeErr error
	unknownOut := make(map[int]string)
	r.runParallelInspect(ctx, nil, pr, pending, func(_ int, st MergeStep, expectedTR string, _ error) {
		stepIdx := st.Index
		priorUnknown, hadPrior := unknownInReport[stepIdx]
		unvReason, unverifiable := UnverifiableMutationReason(IdentityOf(st).Operation)
		res, err := r.backend.InspectStepInSAP(ctx, nil, pr, st, expectedTR)
		recUnk := func(fb string) { mu.Lock(); unknownOut[stepIdx] = fb; mu.Unlock() }
		if err != nil {
			var se *PRScopeError
			if errors.As(err, &se) {
				mu.Lock()
				scopeErr = cmp.Or(scopeErr, err)
				mu.Unlock()
				return
			}
			if unverifiable {
				recUnk(unvReason)
			} else if hadPrior {
				recUnk(firstNonEmpty(err.Error(), priorUnknown))
			}
			return
		}
		if res == nil {
			if unverifiable {
				recUnk(unvReason)
			} else if hadPrior {
				recUnk("inspect_empty_result")
			}
			return
		}
		switch res.EffectiveOutcome() {
		case ReconcileConfirmedApplied:
			if cts := res.EffectiveCTS(); cts.IsSatisfiedForStep(IdentityOf(st).Operation, expectedTR) {
				mu.Lock()
				skip[stepIdx] = true
				if skipCTS != nil {
					skipCTS[stepIdx] = cts
				}
				mu.Unlock()
			}
		case ReconcileUnknown:
			recUnk(firstNonEmpty(res.Reason, "reconcile_outcome_unknown"))
		case ReconcileConfirmedNotApplied:
			if unverifiable {
				recUnk(firstNonEmpty(res.Reason, unvReason))
			}
		}
	})
	if scopeErr != nil {
		return nil, scopeErr
	}
	return unknownOut, ctx.Err()
}

func (r *MergeRunner) failAcceptToNeedsAttention(ctx context.Context, pr *SapPullRequest, guard ExecutionGuard, actor SapPrActor, now, errCode, conflictReason, revokeReason, summaryMsg string, details map[string]any, recorded, remaining, unknown int, statuses []ReconcileStepStatus, returnErr error) (*SapPullRequest, error) {
	drifted, _ := details["driftedObjects"].([]string)
	failedPR, _, tErr := r.mgr.TransitionState(ctx, pr.ID, StateNeedsAttention, TransitionOptions{
		Guard: &guard, AcquireExecutionEpoch: true, ClearActiveJob: true, RevokeGrantReason: revokeReason,
		AttemptMode: AttemptModeAcceptSapState, AttemptOutcome: AttemptOutcomeNeedsAttention, AttemptActor: actor,
		Reconcile: &ReconcileReport{Outcome: "needs_attention", CheckedAt: now, CommitOID: pr.HeadCommitOID, RecordedSteps: recorded, RemainingSteps: remaining, UnknownSteps: unknown, ConflictReason: conflictReason, DriftedObjects: drifted, StepStatuses: statuses, Summary: summaryMsg, Details: details},
	})
	if tErr != nil {
		return nil, tErr
	}
	if failedPR != nil {
		reportID := r.reportMergeOutcome(ctx, failedPR, "", "", failedPR.ResolvedTransport, PushOutcomePartial, summaryMsg, buildReconcilePushOutcomeObjects(statuses))
		r.recordAudit(ctx, failedPR, "sap_pr_accept_sap_state", failedPR.ResolvedTransport, "", actor, "needs_attention", errCode, summaryMsg, auditMetadataWithReportID(details, reportID))
		r.backend.EmitPrChanged(failedPR)
	}
	if returnErr != nil {
		return failedPR, returnErr
	}
	return failedPR, NewDomainError(errCode, summaryMsg, details)
}

func (r *MergeRunner) finalizeSyncAcceptMerged(ctx context.Context, pr *SapPullRequest, guard ExecutionGuard, transport string, actor SapPrActor, sapConfirmedAt, now, summaryMsg, priorPushID string, alreadyPushReported bool, mergedETags map[string]string, recordedSteps int, statuses []ReconcileStepStatus) (*SapPullRequest, error) {
	mergedPR, affectedChildren, err := r.mgr.TransitionState(ctx, pr.ID, StateMerged, TransitionOptions{
		Guard: &guard, AcquireExecutionEpoch: true, ResolvedTransport: transport, MergedBy: &actor, SapConfirmedAt: sapConfirmedAt,
		ClearPendingCheckpoint: true, ClearActiveJob: true, RevokeGrantReason: "accepted_sap_state_merged",
		UpdatedChildETags: mergedETags, AttemptMode: AttemptModeAcceptSapState, AttemptOutcome: AttemptOutcomeMerged, AttemptActor: actor,
		Reconcile: &ReconcileReport{Outcome: "merged", CheckedAt: now, CommitOID: pr.HeadCommitOID, InSync: true, RecordedSteps: recordedSteps, StepStatuses: statuses, Summary: summaryMsg},
	})
	if err != nil {
		return nil, err
	}
	r.notifyMergedPR(ctx, mergedPR, affectedChildren, "", "", actor, "sap_pr_accept_sap_state", priorPushID, alreadyPushReported, buildReconcilePushOutcomeObjects(statuses), nil)
	return mergedPR, nil
}

func (r *MergeRunner) AcceptSapState(ctx context.Context, prID string, actor SapPrActor) (*SapPullRequest, error) {
	unlockPR := r.lockPR(prID)
	defer unlockPR()
	pr, err := r.mgr.Get(ctx, prID)
	if err != nil {
		return nil, err
	}
	if pr.State.IsTerminal() || pr.State == StateMerging || pr.State == StateReconciling {
		return nil, NewDomainError(ErrCodeInvalidState, fmt.Sprintf("cannot accept SAP state for PR#%d in state %q", pr.Number, pr.State), map[string]any{"state": pr.State})
	}
	if err := r.ensureNoActivePRJob(ctx, pr, "", "already has an active job"); err != nil {
		return nil, err
	}
	guard := NewExecutionGuard(pr.ID, pr.ExecutionEpoch, pr.ActiveJobID)
	if pr.State == StateCheckpointPending && pr.PendingCheckpoint != nil {
		return r.completePendingCheckpointCommon(ctx, nil, pr, guard, "", actor, true)
	}
	if resolvedCtx, sErr := r.resolveScope(ctx, pr); sErr != nil {
		return nil, sErr
	} else {
		ctx = resolvedCtx
	}
	if isTransportUnresolvedPR(pr) {
		return pr, NewPendingPublicationError(pr, ActiveRecoveryBlock(pr), "accept_sap_state")
	}
	extracted := r.extractMergePlan(ctx, pr)
	if extracted.Err != nil {
		return nil, extracted.Err
	}
	if len(extracted.Steps) == 0 && !extracted.VerifiedNoOp {
		return nil, NewDomainError(ErrCodeMergeIncomplete, fmt.Sprintf("cannot accept empty merge plan for PR#%d without verified no-op", pr.Number), map[string]any{"prId": pr.ID})
	}
	steps := extracted.Steps
	statuses, err := r.inspectAllSteps(ctx, nil, pr, steps, nil)
	if err != nil {
		return nil, err
	}
	now, expectedTR := r.clock().UTC().Format(time.RFC3339Nano), r.resolveExistingTransportCandidate(ctx, pr)
	summary := SummarizeReconcileEvidence(ReconcileEvidenceInput{ExpectedSteps: len(steps), ExpectedTransport: expectedTR, VerifiedNoOp: extracted.VerifiedNoOp, PlanErr: extracted.Err, InspectErr: err, Statuses: statuses})
	if summary.UnknownSteps > 0 || summary.PlanIncomplete || summary.ExplicitCTSBlocked {
		conflictReason := firstNonEmpty(strings.Join(append(slices.Clone(summary.ConflictReasons), summary.UnknownReasons...), "; "), "reconcile_outcome_unknown")
		errCode, revokeReason := "RECONCILE_UNKNOWN", "accept_sap_state_unknown"
		if summary.ExplicitCTSBlocked && summary.UnknownSteps == 0 && !summary.PlanIncomplete {
			errCode, revokeReason = ErrCodeCTSUnknown, "accept_sap_state_cts_unknown"
			if summary.CTSMissingSteps > 0 {
				errCode, revokeReason = ErrCodeCTSMissing, "accept_sap_state_cts_missing"
			}
		}
		details := map[string]any{"recordedSteps": summary.RecordedSteps, "remainingSteps": summary.RemainingSteps, "unknownSteps": summary.UnknownSteps, "ctsMissing": summary.CTSMissingSteps, "ctsUnknown": summary.CTSUnknownSteps, "transport": strings.TrimSpace(expectedTR), "conflictReason": conflictReason, "driftedObjects": summary.DriftedObjects}
		return r.failAcceptToNeedsAttention(ctx, pr, guard, actor, now, errCode, conflictReason, revokeReason, fmt.Sprintf("Нельзя принять состояние SAP: записано %d, осталось %d, неизвестно %d из %d шагов (%s).", summary.RecordedSteps, summary.RemainingSteps, summary.UnknownSteps, len(steps), conflictReason), details, summary.RecordedSteps, summary.RemainingSteps, summary.UnknownSteps, summary.StepStatuses, nil)
	}
	stepByIdx := make(map[int]MergeStep, len(steps))
	for _, st := range steps {
		stepByIdx[st.Index] = st
	}
	newBaseFiles, newBaseETags := make(map[string][]byte), make(map[string]string)
	for _, st := range statuses {
		if st.Identity.Method != "" {
			recordReconcileStatusETag(newBaseETags, st, stepByIdx)
			continue
		}
		if st.EffectiveOutcome() == ReconcileConfirmedApplied && st.Path != "" {
			if len(st.RawContent) > 0 {
				newBaseFiles[st.Path] = st.RawContent
			} else if len(st.ReadbackLines) > 0 {
				newBaseFiles[st.Path] = []byte(strings.Join(st.ReadbackLines, "\n"))
			}
		}
		recordReconcileStatusETag(newBaseETags, st, stepByIdx)
	}
	if summary.CanFinalizeMerged {
		if issues := VerifyMergePlanCompleteness(pr, steps); len(issues) > 0 {
			incErr := newMergeIncompleteError(issues)
			return r.failAcceptToNeedsAttention(ctx, pr, guard, actor, now, ErrCodeMergeIncomplete, ErrCodeMergeIncomplete, "merge_incomplete", incErr.Message, incErr.Details, summary.RecordedSteps, summary.RemainingSteps, summary.UnknownSteps, summary.StepStatuses, incErr)
		}
		if ctsErrCode, ctsReasons, ctsDrifted, ctsStatuses, ctsMissing := verifyStepsCTSEvidence(steps, extracted.VerifiedNoOp, expectedTR, summary.RecordedCTS); ctsErrCode != "" {
			conflictReason := strings.Join(ctsReasons, "; ")
			details := map[string]any{"transport": strings.TrimSpace(expectedTR), "ctsMissing": ctsMissing, "ctsUnknown": max(0, len(ctsReasons)-ctsMissing), "conflictReason": conflictReason, "driftedObjects": ctsDrifted}
			return r.failAcceptToNeedsAttention(ctx, pr, guard, actor, now, ctsErrCode, conflictReason, "accept_sap_state_cts_failed", fmt.Sprintf("Нельзя принять состояние SAP: нет подтверждения включения в транспорт CTS/E071 (%s).", conflictReason), details, summary.RecordedSteps, 0, max(0, len(ctsReasons)-ctsMissing), ctsStatuses, nil)
		}
		if _, vErr := r.mgr.VerifyExecutionGuard(ctx, guard); vErr != nil {
			return nil, vErr
		}
		updatedETags, errCode, cpErr, _ := r.updateCheckpointsHandlingScope(ctx, pr, summary.WriteResults, pr.ResolvedTransport, "", actor)
		mergeTrimmedMap(&newBaseETags, extractETagsFromWriteResultsWithSteps(summary.WriteResults, steps))
		mergeTrimmedMap(&newBaseETags, updatedETags)
		if cpErr != nil {
			return r.enterCheckpointPendingCommon(ctx, nil, pr, guard, expectedTR, "", actor, summary.WriteResults, newBaseETags, summary.RecordedSteps, len(steps), filledStrings(len(steps), "succeeded"), steps, extracted.VerifiedNoOp, summary.RecordedCTS, summary.StepStatuses, errCode, cpErr, true)
		}
		return r.finalizeSyncAcceptMerged(ctx, pr, guard, expectedTR, actor, now, now, "Фактическое состояние SAP принято: все шаги записаны, PR переведён в merged.", "", false, newBaseETags, summary.RecordedSteps, summary.StepStatuses)
	}
	var acceptEffects []fsm.OutboxEffect
	if pr.State == StateNeedsAttention {
		dec, fErr := fsm.Decide(pr.fsmSnapshot("", false, ActiveRecoveryBlock(pr), 0, 0), fsm.AcceptPartialSapStateCmd{ExecutionEpoch: guard.Epoch, Actor: fsm.Actor{Kind: actor.Kind, ID: actor.ID, Name: actor.Name}, At: r.clock().UTC()})
		if fErr != nil {
			if errors.Is(fErr, fsm.ErrRecoveryBlocked) {
				return pr, NewPendingPublicationError(pr, ActiveRecoveryBlock(pr), "accept_sap_state")
			}
			return nil, NewDomainError(ErrCodeInvalidState, fErr.Error(), map[string]any{"prId": pr.ID, "state": pr.State})
		}
		acceptEffects = dec.Effects
	}
	if _, vErr := r.mgr.VerifyExecutionGuard(ctx, guard); vErr != nil {
		return nil, vErr
	}
	updatedETags, _, cpErr, _ := r.updateCheckpointsHandlingScope(ctx, pr, summary.WriteResults, pr.ResolvedTransport, "", actor)
	if cpErr != nil {
		return nil, NewDomainFailure(ErrCodeCheckpointUpdateFailed, "checkpoint", failure.EffectConfirmed, failure.RetryAfterUserAction, cpErr.Error(), nil, cpErr)
	}
	mergeTrimmedMap(&newBaseETags, updatedETags)
	partialRemaining, conflictReason := summary.RemainingSteps+summary.ConflictSteps, strings.Join(summary.ConflictReasons, "; ")
	acceptSummary := fmt.Sprintf("Оставлено записанным в SAP: %d, открыто для правки: %d.", summary.RecordedSteps, partialRemaining)
	if summary.RecordedSteps == 0 {
		acceptSummary = fmt.Sprintf("В SAP ничего не записано (%d осталось). PR возвращён в правку.", partialRemaining)
	}
	reopenedPR, err := r.mgr.AcceptPartialSapStateAtomic(ctx, pr.ID, guard, newBaseFiles, newBaseETags, TransitionOptions{
		AcquireExecutionEpoch: true, ClearActiveJob: true, RevokeGrantReason: "accepted_sap_state_partial", ClearRecoveryBlock: true,
		AttemptMode: AttemptModeAcceptSapState, AttemptOutcome: AttemptOutcomeAcceptedPartial, AttemptActor: actor, OutboxEffects: acceptEffects,
		Reconcile: &ReconcileReport{Outcome: "reverted_to_open", CheckedAt: now, CommitOID: pr.HeadCommitOID, RecordedSteps: summary.RecordedSteps, RemainingSteps: partialRemaining, UnknownSteps: summary.UnknownSteps, ConflictReason: conflictReason, DriftedObjects: summary.DriftedObjects, StepStatuses: summary.StepStatuses, Summary: acceptSummary},
	})
	if err != nil {
		return nil, err
	}
	if reopenedPR != nil {
		reportID := r.reportMergeOutcome(ctx, reopenedPR, "", "", reopenedPR.ResolvedTransport, PushOutcomePartial, conflictReason, buildReconcilePushOutcomeObjects(summary.StepStatuses))
		r.recordAudit(ctx, reopenedPR, "sap_pr_accept_sap_state", reopenedPR.ResolvedTransport, "", actor, "reopened_partial", "", "", auditMetadataWithReportID(map[string]any{"recordedSteps": summary.RecordedSteps, "remainingSteps": partialRemaining, "unknownSteps": summary.UnknownSteps}, reportID))
		r.backend.EmitPrChanged(reopenedPR)
	}
	return reopenedPR, nil
}

func (r *MergeRunner) RecoverOnStartup(ctx context.Context) (int, error) {
	stuck, err := r.mgr.ListByStates(ctx, StateMerging, StateReconciling, StateCheckpointPending)
	if err != nil {
		return 0, err
	}
	recovered, actor := 0, SapPrActor{Kind: "system", ID: "startup-recovery", Name: "Startup Recovery"}
	for _, pr := range stuck {
		reason := "sidecar_restarted_during_merge"
		if pr.State == StateCheckpointPending {
			reason = "sidecar_restarted_checkpoint_pending"
		}
		if _, _, rErr := r.startReconcileInternal(ctx, pr.ID, reason, actor, 0, r.maxResumeAttempts, nil, "", nil, reconcileStartExtras{MarkOrphansForRecovery: true, OrphanReason: reason}); rErr != nil {
			if IsCode(rErr, ErrCodeMergeInProgress) {
				continue
			}
			return recovered, rErr
		}
		recovered++
	}
	if _, err := r.jobs.MarkOrphanedRunningJobs(ctx, "sidecar_restarted_during_merge"); err != nil {
		return recovered, err
	}
	return recovered, nil
}

func (r *MergeRunner) completePendingCheckpointCommon(ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, guard ExecutionGuard, boundGrantID string, actor SapPrActor, syncMode bool) (*SapPullRequest, error) {
	pending := clonePendingCheckpoint(pr.PendingCheckpoint)
	if pending == nil {
		if syncMode {
			return nil, NewDomainError(ErrCodeInvalidState, "pending checkpoint metadata is missing", map[string]any{"prId": pr.ID})
		}
		return nil, jobs.NewJobError(ErrCodeInvalidState, "pending checkpoint metadata is missing", nil)
	}
	mergedBy := actor
	if pending.MergedBy != nil && (pending.MergedBy.ID != "" || pending.MergedBy.Name != "") {
		mergedBy = *pending.MergedBy
	}
	transport, extracted := firstNonEmpty(pending.Transport, pr.ResolvedTransport), r.extractMergePlan(ctx, pr)
	steps, totalSteps, completedSteps, stepStates := extracted.Steps, cmp.Or(pending.TotalSteps, len(extracted.Steps)), pending.CompletedSteps, pending.StepStates
	if completedSteps <= 0 && totalSteps > 0 {
		completedSteps = totalSteps
	}
	if len(stepStates) == 0 && totalSteps > 0 {
		stepStates = filledStrings(totalSteps, "succeeded")
	}
	reenter := func(etags map[string]string, errCode string, cause error) (*SapPullRequest, error) {
		return r.enterCheckpointPendingCommon(ctx, jc, pr, guard, transport, boundGrantID, mergedBy, pending.WriteResults, etags, completedSteps, totalSteps, stepStates, steps, pending.VerifiedNoOp, pending.StepCTS, pending.StepStatuses, errCode, cause, syncMode)
	}
	if extracted.Err != nil {
		if !syncMode && (errors.Is(extracted.Err, context.Canceled) || ctx.Err() == context.Canceled) {
			return nil, context.Canceled
		}
		errCode, _ := isCheckpointScopeMismatch(extracted.Err)
		return reenter(pending.UpdatedETags, errCode, extracted.Err)
	}
	if !syncMode && jc != nil {
		jc.UpdateProgress(jobs.ProgressUpdate{Phase: "syncing_checkpoints", Label: fmt.Sprintf("Завершение локальной контрольной точки PR#%d", pr.Number)})
	}
	skipCheckpointUpdate := false
	if sb, ok := r.backend.(ScopeResolverBackend); ok {
		if resolvedScope, sErr := sb.ResolveExecutionScope(ctx, pr); sErr != nil {
			if !syncMode && (errors.Is(sErr, context.Canceled) || ctx.Err() == context.Canceled) {
				return nil, context.Canceled
			}
			if errCode, isScope := isCheckpointScopeMismatch(sErr); isScope {
				skipCheckpointUpdate = true
				r.recordAudit(ctx, pr, "sap_pr_checkpoint_update_failed", transport, "", mergedBy, "skipped", errCode, sErr.Error(), nil)
			} else {
				return reenter(pending.UpdatedETags, errCode, sErr)
			}
		} else {
			ctx = WithExecutionScope(ctx, resolvedScope)
		}
	}
	if latestPR, vErr := r.mgr.VerifyExecutionGuard(ctx, guard); vErr != nil {
		if syncMode {
			return nil, vErr
		}
		if IsStaleExecutionError(vErr) {
			return nil, jobs.NewJobError(ErrCodeStaleExecution, vErr.Error(), vErr)
		}
		return reenter(pending.UpdatedETags, ErrCodeCheckpointUpdateFailed, vErr)
	} else if !syncMode {
		pr = latestPR
	}
	if ctsErrCode, ctsReasons, ctsDrifted, ctsStatuses, ctsMissing := verifyStepsCTSEvidence(steps, pending.VerifiedNoOp, transport, pending.StepCTS); ctsErrCode != "" {
		if !syncMode {
			return nil, r.failCTSConfirmation(ctx, jc, pr, guard, transport, boundGrantID, mergedBy, completedSteps, totalSteps, stepStates, ctsErrCode, ctsReasons, ctsDrifted, ctsStatuses, ctsMissing)
		}
		conflictReason, ctsEff := strings.Join(ctsReasons, "; "), failure.EffectUnknown
		if ctsErrCode == ErrCodeCTSMissing {
			ctsEff = failure.EffectPartial
		}
		return nil, NewDomainFailure(ctsErrCode, "cts", ctsEff, failure.RetryAfterUserAction, fmt.Sprintf("Нельзя завершить публикацию PR#%d: нет подтверждения включения в транспорт CTS/E071 (%s).", pr.Number, conflictReason), map[string]any{"transport": strings.TrimSpace(transport), "ctsMissing": ctsMissing, "ctsUnknown": max(0, len(ctsReasons)-ctsMissing), "conflictReason": conflictReason, "driftedObjects": ctsDrifted})
	}
	var updatedETags map[string]string
	if !skipCheckpointUpdate {
		var errCode string
		var cpErr error
		if updatedETags, errCode, cpErr, _ = r.updateCheckpointsHandlingScope(ctx, pr, pending.WriteResults, transport, "", mergedBy); cpErr != nil {
			if !syncMode && errors.Is(cpErr, context.Canceled) {
				return nil, context.Canceled
			}
			return reenter(updatedETags, errCode, cpErr)
		}
	}
	nowStr := r.clock().UTC().Format(time.RFC3339Nano)
	mergedETags := mergeETagMaps(mergeETagMaps(pending.UpdatedETags, extractETagsFromWriteResultsWithSteps(pending.WriteResults, steps)), updatedETags)
	if !syncMode {
		return nil, r.finalizeMergedPR(ctx, jc, pr, guard, transport, boundGrantID, mergedBy, mergedETags, completedSteps, totalSteps, stepStates, steps, pending.VerifiedNoOp, pending.StepCTS, &ReconcileReport{Outcome: "merged", CheckedAt: nowStr, CommitOID: pr.HeadCommitOID, InSync: true, RecordedSteps: completedSteps, StepStatuses: pending.StepStatuses, Summary: fmt.Sprintf("Локальная контрольная точка PR#%d успешно завершена (SAP-публикация подтверждена ранее).", pr.Number)})
	}
	return r.finalizeSyncAcceptMerged(ctx, pr, guard, transport, mergedBy, firstNonEmpty(pr.SapConfirmedAt, pending.ConfirmedAt, nowStr), nowStr, "Локальная контрольная точка успешно завершена; PR переведён в merged.", pending.PushReportID, pending.PushReported, mergedETags, completedSteps, pending.StepStatuses)
}

func isCheckpointScopeMismatch(err error) (string, bool) {
	errCode := domainErrCode(err, ErrCodeCheckpointUpdateFailed)
	var se *PRScopeError
	return errCode, errCode == ErrCodeScopeMismatch || (errors.As(err, &se) && se != nil && se.Kind == ScopeErrorMismatchedBinding)
}
