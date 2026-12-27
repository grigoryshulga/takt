package sappr

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"math/rand/v2"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/domain/abap"
	"sap-ade-sidecar/internal/domain/failure"
	"sap-ade-sidecar/internal/jobs"
	"sap-ade-sidecar/internal/sappr/fsm"
	"sap-ade-sidecar/internal/sappr/plan"
)

const (
	DefaultFreshChecksTTL    = 30 * time.Second
	DefaultMaxResumeAttempts = 3
	HardMaxResumeAttempts    = 5
)

var DefaultAutoResumeBackoff = []time.Duration{2 * time.Second, 6 * time.Second, 18 * time.Second}

type (
	MergeStep              = plan.RawStep
	MergeCompletenessIssue = plan.CompletenessIssue
	MergeStartMode         string
	StepPreflightResult    struct {
		ObjectKey, Method, CurrentETag, SyncedETag                         string
		Locked                                                             bool
		ForeignTRKORR, ForeignTask, ForeignOwner, ForeignText, ForeignPart string
		HTTPCalls                                                          int
		CacheHit, SkipBufferHint                                           bool
	}
	StepWriteResult struct {
		StepIndex          int                 `json:"stepIndex"`
		ObjectKey          string              `json:"objectKey,omitempty"`
		Path               string              `json:"path,omitempty"`
		Method             string              `json:"method,omitempty"`
		IsClassPart        bool                `json:"isClassPart,omitempty"`
		ActualETag         string              `json:"actualEtag,omitempty"`
		Task               string              `json:"task,omitempty"`
		CTS                *CTSEvidence        `json:"cts,omitempty"`
		NormalizedReadback bool                `json:"normalizedReadback,omitempty"`
		ReadbackLines      []string            `json:"readbackLines,omitempty"`
		ReadbackLocals     map[string][]string `json:"readbackLocals,omitempty"`
		HTTPCalls          int                 `json:"httpCalls,omitempty"`
	}
	StepReadbackResult struct {
		StepIndex, HTTPCalls        int
		ObjectKey, Path, ActualETag string
		ReadbackLines               []string
		ReadbackLocals              map[string][]string
	}
	StepReconcileStatus struct {
		StepIndex, HTTPCalls                       int
		Identity                                   StepIdentity
		ObjectKey, Path, State, ActualETag, Reason string
		Outcome                                    ReconcileOutcome
		CTS                                        *CTSEvidence
		InE071                                     bool
		ReadbackLines                              []string
		ReadbackLocals                             map[string][]string
		RawContent                                 []byte
	}
	MergeProgressEvent struct {
		Repository     string   `json:"repository"`
		ProfileID      string   `json:"profileId"`
		WorkspaceID    string   `json:"workspaceId"`
		PrID           string   `json:"prId"`
		PrNumber       int      `json:"prNumber"`
		JobID          string   `json:"jobId"`
		Phase          string   `json:"phase"`
		CompletedSteps int      `json:"completedSteps"`
		TotalSteps     int      `json:"totalSteps"`
		Label          string   `json:"label"`
		Pct            int      `json:"pct"`
		StepStates     []string `json:"stepStates,omitempty"`
	}
	MergeAuditEvent struct {
		Action, PrID, WorkspaceID, ProfileID, CommitOID, Transport, ApprovalGrantID string
		PrNumber                                                                    int
		Actor                                                                       SapPrActor
		Outcome, ErrorCode, ErrorMessage                                            string
		Metadata                                                                    map[string]any
	}
	MergeBackend interface {
		PreflightStep(ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, step MergeStep) (*StepPreflightResult, error)
		VerifyWorkbenchTasks(ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, transport string) error
		RunSyntaxAndATC(ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, steps []MergeStep) error
		CreateTransport(ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, description string) (string, error)
		FindRecentTransports(ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, since time.Time, description string) ([]string, error)
		ExecuteStep(ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, step MergeStep, transport, expectedETag string, skipBufferCheck bool) (*StepWriteResult, error)
		ReadbackStep(ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, step MergeStep) (*StepReadbackResult, error)
		InspectStepInSAP(ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, step MergeStep, transport string) (*StepReconcileStatus, error)
		UpdateCheckpoints(ctx context.Context, pr *SapPullRequest, results []StepWriteResult) (map[string]string, error)
		TriggerChildRecheck(ctx context.Context, childPR *SapPullRequest)
		RecordAudit(ctx context.Context, ev MergeAuditEvent)
		EmitPrChanged(pr *SapPullRequest)
		EmitMergeProgress(ev MergeProgressEvent)
	}
	MergeRunnerOptions struct {
		Manager                  *Manager
		Jobs                     *jobs.BackgroundJobRunner
		Backend                  MergeBackend
		FreshChecksTTL, GrantTTL time.Duration
		MaxResumeAttempts        int
		BackoffSchedule          []time.Duration
		JitterFn                 func(time.Duration) time.Duration
		Clock                    func() time.Time
	}
	MergeStartRequest struct {
		PrID, ExpectedHeadSha, TransportOverride, CallerThreadID string
		ApprovedBy                                               SapPrActor
		GrantTTL                                                 time.Duration
		MaxResumeAttempts                                        int
	}
	PostPublishATCBackend interface {
		TriggerPostPublishATC(ctx context.Context, pr *SapPullRequest)
	}
	PostAtcBlockerBackend interface {
		PostAtcBlockerForPR(ctx context.Context, pr *SapPullRequest) (*SapPrPostAtcBlocker, error)
	}
	CycleShellBackend interface {
		ReadPRBlob(ctx context.Context, sha string) ([]byte, error)
	}
	StepETagRefreshBackend interface {
		RefreshStepETag(ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, step MergeStep) (string, error)
	}

	transportOverrideEvidence struct {
		Steps                                              []MergeStep
		VerifiedNoOp, HasUnverifiableStep, HasSkippedSteps bool
		PlanErr, InspectErr                                error
		Summary                                            ReconcileSummary
	}
	transportOverrideDecision struct {
		Changed, ClearResolved, ClearPendingCreate, ClearRecoveryBlock bool
		Requested, Resolved                                            string
	}
	callerThreadIDCtxKey struct{}
	prLockState          struct {
		mu        sync.Mutex
		handedOff map[string]struct{}
	}
	MergeRunner struct {
		mgr                      *Manager
		jobs                     *jobs.BackgroundJobRunner
		backend                  MergeBackend
		freshChecksTTL, grantTTL time.Duration
		maxResumeAttempts        int
		backoffSchedule          []time.Duration
		jitterFn                 func(time.Duration) time.Duration
		clock                    func() time.Time
		writeLocks, prLocks      sync.Map
	}
	cyclicShellMember struct {
		stepIdx                                     int
		step                                        MergeStep
		canonType, currentETag, emptyStub, defShell string
		isNew                                       bool
	}
	objectPathInfo struct{ objType, objName, objKey, part string }
)

const (
	MergeStartInitial      MergeStartMode = "initial"
	MergeStartManualResume MergeStartMode = "manual_resume"
	MergeStartAutoResume   MergeStartMode = "auto_resume"
)

func (m MergeStartMode) IsValid() bool {
	return m == MergeStartInitial || m == MergeStartManualResume || m == MergeStartAutoResume
}
func (m MergeStartMode) IsResume() bool {
	return m == MergeStartManualResume || m == MergeStartAutoResume
}

func newStaleSourceError(phase string, eff failure.Effect, step MergeStep, expected, actual, msg string, cause ...error) *DomainError {
	details := map[string]any{"stale": true, "reason": CheckReasonStaleSource, "objectKey": step.ObjectKey, "objectType": step.ObjectType, "objectName": step.ObjectName, "expectedEtag": expected}
	if actual != "" {
		details["actualEtag"] = actual
		if step.Path != "" && phase == "execute" {
			details["path"] = step.Path
		}
	}
	return NewDomainFailure("STALE_SOURCE", phase, eff, failure.RetryAfterUserAction, msg, details, cause...)
}

func buildCheckpointPendingReconcile(pr *SapPullRequest, pending *PendingCheckpoint, errCode, errMsg, summary, now string, includeAttempts bool) *ReconcileReport {
	details := map[string]any{"sapConfirmed": true, "checkpointPending": true, "checkpointErrorCode": errCode, "checkpointError": errMsg}
	if includeAttempts {
		details["attempts"] = pending.Attempts
	}
	return &ReconcileReport{Outcome: "checkpoint_pending", CheckedAt: now, CommitOID: pr.HeadCommitOID, InSync: true, RecordedSteps: pending.CompletedSteps, StepStatuses: cloneReconcileStepStatuses(pending.StepStatuses), Summary: summary, Details: details}
}

func filledStrings(n int, val string) []string {
	if n <= 0 {
		return nil
	}
	out := make([]string, n)
	for i := range out {
		out[i] = val
	}
	return out
}

func domainErrCode(err error, fallback string) string {
	var de *DomainError
	if errors.As(err, &de) && de != nil && de.Code != "" {
		return de.Code
	}
	return fallback
}

func newPRMergeJob(pr *SapPullRequest, jobID, state, phase, label string, completed, total, pct, resumeAttempt, maxResume int, transport, startedAt, finishedAt, errCode, errMsg, pushReportID string) *SapPrMergeJob {
	createdTR := ""
	if isTransportCreatedByPublication(pr, transport) {
		createdTR = transport
	}
	if startedAt == "" && pr != nil && pr.LastMergeJob != nil {
		startedAt = pr.LastMergeJob.StartedAt
	}
	return &SapPrMergeJob{
		JobID: jobID, CommitOID: pr.HeadCommitOID, State: state, Phase: phase, Label: label,
		CompletedSteps: completed, TotalSteps: total, Pct: pct, ResumeAttempt: resumeAttempt, MaxResumeAttempts: maxResume,
		Transport: transport, CreatedTransport: createdTR, PendingTransportCreate: pr.PendingTransportCreate,
		TransportCreateAttemptedAt: pr.TransportCreateAttemptedAt, StartedAt: startedAt, FinishedAt: finishedAt,
		ErrorCode: errCode, ErrorMessage: errMsg, PushReportID: pushReportID,
	}
}

func resolveOwnerThreadID(pr *SapPullRequest, callerThreadID string) (string, string) {
	if tid := strings.TrimSpace(pr.OwnerThreadID); tid != "" {
		return tid, ""
	}
	if tid := strings.TrimSpace(callerThreadID); tid != "" {
		return tid, tid
	}
	return "", ""
}

func NewDraftMergeError(pr *SapPullRequest, mode MergeStartMode) *DomainError {
	prID, prNum, state := "", 0, PrState("")
	if pr != nil {
		prID, prNum, state = pr.ID, pr.Number, pr.State
	}
	return NewDomainFailure(ErrCodeInvalidState, "merge", failure.EffectNone, failure.RetryAfterUserAction,
		fmt.Sprintf("PR#%d находится в статусе черновика (draft): публикация в SAP запрещена до снятия статуса draft.", prNum),
		map[string]any{"prId": prID, "prNumber": prNum, "state": state, "isDraft": true, "reason": "pr_is_draft", "mode": string(mode)})
}

func currentEffectiveTransport(pr *SapPullRequest) string {
	if pr == nil {
		return ""
	}
	return strings.ToUpper(firstNonEmpty(pr.ResolvedTransport, pr.RequestedTransport))
}

func isTransportOverrideChange(pr *SapPullRequest, override string) bool {
	ov := strings.ToUpper(strings.TrimSpace(override))
	return ov != "" && ov != currentEffectiveTransport(pr)
}

func newTransportChangeBlockedError(pr *SapPullRequest, override, reason string, extra map[string]any) *DomainError {
	details := map[string]any{"reason": strings.TrimSpace(reason), "requestedTransportOverride": strings.ToUpper(strings.TrimSpace(override))}
	prNum := 0
	if pr != nil {
		prNum = pr.Number
		details["prId"], details["prNumber"], details["state"] = pr.ID, pr.Number, pr.State
		details["currentRequestedTransport"], details["currentResolvedTransport"] = strings.TrimSpace(pr.RequestedTransport), strings.TrimSpace(pr.ResolvedTransport)
	}
	maps.Copy(details, extra)
	return NewDomainFailure(ErrCodeTransportChangeBlocked, "transport_override", failure.EffectNone, failure.RetryAfterUserAction,
		fmt.Sprintf("Нельзя сменить транспорт для PR#%d на %q (%s).", prNum, strings.TrimSpace(override), strings.TrimSpace(reason)), details)
}

func validatePublicationEligibility(pr *SapPullRequest, req MergeStartRequest, mode MergeStartMode, parentGuard *ExecutionGuard, expectedGrantID string, resumeAttempt int) error {
	if pr == nil {
		return NewDomainError(ErrCodeNotFound, "pull request is nil", nil)
	}
	if !mode.IsValid() {
		return NewExecutionConflictError(pr, fmt.Sprintf("invalid merge start mode %q", mode), map[string]any{"mode": string(mode)})
	}
	if parentGuard != nil {
		if err := parentGuard.Validate(pr); err != nil {
			return err
		}
	}
	if mode == MergeStartAutoResume {
		if parentGuard == nil || strings.TrimSpace(expectedGrantID) == "" {
			return NewExecutionConflictError(pr, "auto-resume requires an execution guard and expected grant ID", map[string]any{"mode": string(mode)})
		}
		if resumeAttempt <= 0 {
			return NewExecutionConflictError(pr, "auto-resume must start with resumeAttempt > 0", map[string]any{"mode": string(mode), "resumeAttempt": resumeAttempt})
		}
	} else if resumeAttempt != 0 {
		return NewExecutionConflictError(pr, fmt.Sprintf("%s must start with resumeAttempt=0", mode), map[string]any{"mode": string(mode), "resumeAttempt": resumeAttempt})
	}
	if pr.State == StateCheckpointPending {
		return NewDomainError(ErrCodeInvalidState, fmt.Sprintf("cannot merge PR#%d in state %q", pr.Number, pr.State), map[string]any{"prId": pr.ID, "state": pr.State, "mode": string(mode)})
	}
	snap := pr.fsmSnapshot(firstNonEmpty(expectedGrantID, "precheck-grant"), true, nil, 0, max(1, resumeAttempt+1))
	snap.HasPendingTransportCreate = false
	cmd := fsm.StartMergeCmd{ExecutionEpoch: pr.ExecutionEpoch, NewJobID: "precheck-job", Mode: fsm.MergeStartMode(mode), ExpectedGrantID: strings.TrimSpace(expectedGrantID), Actor: fsm.Actor{Kind: req.ApprovedBy.Kind, ID: req.ApprovedBy.ID, Name: req.ApprovedBy.Name}}
	if mode == MergeStartAutoResume && parentGuard != nil {
		cmd.JobID = parentGuard.JobID
	}
	if _, err := fsm.Decide(snap, cmd); err != nil {
		return mapFSMStartMergeError(err, pr, mode, req)
	}
	head := pr.HeadCommit()
	if head == nil {
		return NewDomainError(ErrCodeInvalidState, fmt.Sprintf("PR#%d has no commits to merge", pr.Number), map[string]any{"prId": pr.ID, "mode": string(mode)})
	}
	if exp := strings.TrimSpace(req.ExpectedHeadSha); exp != "" && exp != head.OID {
		return NewDomainError(ErrCodeHeadShaMismatch, fmt.Sprintf("PR#%d head commit %q does not match expectedHeadSha %q", pr.Number, head.OID, exp), map[string]any{"prId": pr.ID, "headCommitOid": head.OID, "expectedHeadSha": exp, "mode": string(mode)})
	}
	return nil
}

func normalizeAndValidateTransportOverride(pr *SapPullRequest, mode MergeStartMode, raw string) (string, error) {
	ov := strings.TrimSpace(raw)
	if ov == "" {
		return "", nil
	}
	if mode == MergeStartAutoResume {
		return "", newTransportChangeBlockedError(pr, ov, "auto_resume_override_forbidden", map[string]any{"mode": string(mode)})
	}
	ov = strings.ToUpper(ov)
	if strings.HasPrefix(ov, "$") {
		if ov != NewTransportSentinel && ov != InheritParentTransport {
			return "", newTransportChangeBlockedError(pr, ov, "invalid_transport_override", map[string]any{"detail": "unknown transport sentinel"})
		}
	} else if !canonical.IsValidTransport(ov) {
		return "", newTransportChangeBlockedError(pr, ov, "invalid_transport_override", map[string]any{"detail": "invalid TRKORR format"})
	}
	return ov, nil
}

func validateTransportOverridePrecheck(pr *SapPullRequest, mode MergeStartMode, override string) (transportOverrideDecision, error) {
	ov, err := normalizeAndValidateTransportOverride(pr, mode, override)
	if err != nil || ov == "" || !isTransportOverrideChange(pr, ov) {
		return transportOverrideDecision{}, err
	}
	blk := func(r string, ex map[string]any) (transportOverrideDecision, error) {
		return transportOverrideDecision{}, newTransportChangeBlockedError(pr, ov, r, ex)
	}
	if strings.TrimSpace(pr.RequestedTransport) == NewTransportSentinel && strings.TrimSpace(pr.ResolvedTransport) != "" {
		return blk("created_transport_already_resolved", nil)
	}
	if hasUncertainTransportCreate(pr) {
		if mode == MergeStartManualResume && canResolvePendingTransportCreateWithOverride(pr, ov) {
			return transportOverrideDecision{Changed: true, Requested: ov, Resolved: ov, ClearPendingCreate: true, ClearRecoveryBlock: true}, nil
		}
		return blk(conflictReasonTransportCreateOutcomeUnk, map[string]any{"pendingTransportCreate": true})
	}
	if rec := pr.LastReconcile; rec != nil && commitMatchesHead(pr, rec.CommitOID) {
		if rec.RecordedSteps > 0 {
			return blk("recorded_steps_present", map[string]any{"recordedSteps": rec.RecordedSteps})
		}
		if rec.HasUnknownOutcomes() {
			return blk("reconcile_outcome_unknown", map[string]any{"unknownSteps": rec.UnknownSteps})
		}
		for _, st := range rec.StepStatuses {
			if r := map[ReconcileOutcome]string{ReconcileConfirmedApplied: "step_confirmed_applied", ReconcileConflict: "step_conflict", ReconcileUnknown: "reconcile_outcome_unknown"}[st.EffectiveOutcome()]; r != "" {
				return blk(r, map[string]any{"stepIndex": st.StepIndex})
			}
		}
	}
	if mj := pr.LastMergeJob; mj != nil && commitMatchesHead(pr, mj.CommitOID) && mj.CompletedSteps > 0 {
		return blk("completed_steps_present", map[string]any{"completedSteps": mj.CompletedSteps})
	}
	return transportOverrideDecision{Changed: true, Requested: ov, ClearResolved: true, ClearPendingCreate: true}, nil
}

func validateTransportOverride(pr *SapPullRequest, req MergeStartRequest, mode MergeStartMode, ev *transportOverrideEvidence) (transportOverrideDecision, error) {
	dec, err := validateTransportOverridePrecheck(pr, mode, req.TransportOverride)
	if err != nil || !dec.Changed {
		return dec, err
	}
	blk := func(r string, ex map[string]any) (transportOverrideDecision, error) {
		return transportOverrideDecision{}, newTransportChangeBlockedError(pr, dec.Requested, r, ex)
	}
	switch mode {
	case MergeStartInitial:
		hasRec, hasJob := pr.LastReconcile != nil && commitMatchesHead(pr, pr.LastReconcile.CommitOID), pr.LastMergeJob != nil && commitMatchesHead(pr, pr.LastMergeJob.CommitOID)
		if (!hasRec && !hasJob) || (hasRec && pr.LastReconcile.Outcome == "reverted_to_open") {
			return dec, nil
		}
		return blk("prior_attempt_not_proven_unapplied", map[string]any{"mode": string(mode)})
	case MergeStartManualResume:
		switch {
		case ev == nil:
			return blk("live_verification_missing", map[string]any{"mode": string(mode)})
		case ev.HasSkippedSteps:
			return blk("recorded_steps_present", nil)
		case ev.HasUnverifiableStep:
			return blk("unverifiable_mutation_step", nil)
		case ev.PlanErr != nil:
			return blk("plan_extraction_failed", map[string]any{"detail": ev.PlanErr.Error()})
		case ev.InspectErr != nil:
			return blk("transport_verification_failed", map[string]any{"detail": ev.InspectErr.Error()})
		case ev.Summary.RecordedSteps > 0:
			return blk("recorded_steps_present", map[string]any{"recordedSteps": ev.Summary.RecordedSteps})
		case ev.Summary.ConflictSteps > 0:
			return blk("step_conflict", map[string]any{"conflictSteps": ev.Summary.ConflictSteps})
		case ev.Summary.UnknownSteps > 0:
			return blk("reconcile_outcome_unknown", map[string]any{"unknownSteps": ev.Summary.UnknownSteps})
		case ev.Summary.PlanIncomplete:
			return blk("plan_incomplete", nil)
		case len(ev.Steps) == 0:
			if ev.VerifiedNoOp {
				return dec, nil
			}
			return blk("empty_merge_plan_unverified", nil)
		case ev.Summary.RemainingSteps != len(ev.Steps):
			return blk("prior_attempt_not_proven_unapplied", map[string]any{"remainingSteps": ev.Summary.RemainingSteps, "expectedSteps": len(ev.Steps)})
		}
		return dec, nil
	default:
		return blk("auto_resume_override_forbidden", map[string]any{"mode": string(mode)})
	}
}

func WithCallerThreadID(ctx context.Context, threadID string) context.Context {
	ctx = cmp.Or(ctx, context.Background())
	if tid := strings.TrimSpace(threadID); tid != "" {
		return context.WithValue(ctx, callerThreadIDCtxKey{}, tid)
	}
	return ctx
}

func CallerThreadIDFromContext(ctx context.Context) string {
	if ctx == nil {
		return ""
	}
	tid, _ := ctx.Value(callerThreadIDCtxKey{}).(string)
	return strings.TrimSpace(tid)
}

func NewMergeRunner(opts MergeRunnerOptions) (*MergeRunner, error) {
	if opts.Manager == nil {
		return nil, errors.New("sappr.Manager is required")
	}
	if opts.Jobs == nil {
		return nil, errors.New("jobs.BackgroundJobRunner is required")
	}
	if opts.Backend == nil {
		return nil, errors.New("sappr.MergeBackend is required")
	}
	backoff := opts.BackoffSchedule
	if len(backoff) == 0 {
		backoff = slices.Clone(DefaultAutoResumeBackoff)
	}
	jitter := opts.JitterFn
	if jitter == nil {
		jitter = func(d time.Duration) time.Duration {
			if d <= 0 {
				return 0
			}
			return time.Duration(float64(d) * (0.8 + rand.Float64()*0.4))
		}
	}
	clk := opts.Clock
	if clk == nil {
		clk = time.Now
	}
	r := &MergeRunner{
		mgr: opts.Manager, jobs: opts.Jobs, backend: opts.Backend,
		freshChecksTTL:    cmp.Or(opts.FreshChecksTTL, DefaultFreshChecksTTL),
		grantTTL:          cmp.Or(opts.GrantTTL, DefaultGrantTTL),
		maxResumeAttempts: clampMaxResume(opts.MaxResumeAttempts, DefaultMaxResumeAttempts),
		backoffSchedule:   backoff, jitterFn: jitter, clock: clk,
	}
	r.jobs.SetCancelPersistHook(func(ctx context.Context, cancelledJob jobs.BackgroundJob, activeIDs []string) error {
		updatedPR, err := r.mgr.CancelPublicationJobAtomic(ctx, cancelledJob, activeIDs)
		if err == nil && updatedPR != nil {
			r.backend.EmitPrChanged(updatedPR)
		}
		return err
	})
	return r, nil
}

// --- Shared Pipeline Helpers ---

func (r *MergeRunner) recordAudit(ctx context.Context, pr *SapPullRequest, action, transport, grantID string, actor SapPrActor, outcome, errCode, errMsg string, meta map[string]any) {
	if r != nil && r.backend != nil && pr != nil {
		r.backend.RecordAudit(ctx, MergeAuditEvent{action, pr.ID, pr.WorkspaceID, pr.ProfileID, pr.HeadCommitOID, transport, grantID, pr.Number, actor, outcome, errCode, errMsg, meta})
	}
}

func (r *MergeRunner) reportCancelIfExplicit(ctx context.Context, jc *jobs.JobContext, prID string, pr *SapPullRequest, grantID, msg string, steps []MergeStep, stepStates []string, skipIfPendingCheckpoint bool) {
	if ctx.Err() != context.Canceled || !r.isJobExplicitlyCancelled(jc.JobID()) {
		return
	}
	detachCtx := context.WithoutCancel(ctx)
	if latest, err := r.mgr.Get(detachCtx, prID); err == nil && latest != nil {
		if latest.State.IsTerminal() || (skipIfPendingCheckpoint && latest.PendingCheckpoint != nil) {
			return
		}
		if latest.ActiveJobID != jc.JobID() && !(latest.LastMergeJob != nil && latest.LastMergeJob.JobID == jc.JobID() && latest.LastMergeJob.ErrorCode == "JOB_CANCELLED") {
			return
		}
	}
	if len(steps) == 0 {
		steps = ExtractMergeSteps(pr)
	}
	r.reportMergeOutcome(detachCtx, pr, jc.JobID(), grantID, pr.ResolvedTransport, PushOutcomeCancelled, msg, buildMergePushOutcomeObjects(steps, stepStates, msg))
}

func (r *MergeRunner) verifyPreWriteGuards(ctx context.Context, pr *SapPullRequest, guard ExecutionGuard, grantID string, mode MergeStartMode, phaseLabel string, hasScopeBackend bool, scopeBackend ScopeResolverBackend) (*SapPullRequest, error) {
	_, latestPR, gErr := r.validateExecutionGrant(ctx, pr.ID, guard, grantID, phaseLabel)
	if latestPR != nil {
		pr = latestPR
	}
	if gErr != nil {
		return pr, gErr
	}
	if pr.IsDraft {
		return pr, NewDraftMergeError(pr, mode)
	}
	if hasScopeBackend {
		if _, sErr := scopeBackend.ResolveExecutionScope(ctx, pr); sErr != nil {
			return pr, sErr
		}
	}
	return pr, nil
}

func (r *MergeRunner) updateCheckpointsHandlingScope(ctx context.Context, pr *SapPullRequest, results []StepWriteResult, transport, grantID string, actor SapPrActor) (map[string]string, string, error, bool) {
	etags, cpErr := r.backend.UpdateCheckpoints(ctx, pr, results)
	if cpErr == nil {
		return etags, "", nil, false
	}
	if errors.Is(cpErr, context.Canceled) || ctx.Err() == context.Canceled {
		return etags, "", context.Canceled, false
	}
	if errCode, isScope := isCheckpointScopeMismatch(cpErr); isScope {
		r.recordAudit(ctx, pr, "sap_pr_checkpoint_update_failed", transport, grantID, actor, "skipped", errCode, cpErr.Error(), nil)
		return etags, errCode, nil, true
	} else {
		return etags, errCode, cpErr, false
	}
}

func (r *MergeRunner) notifyMergedPR(ctx context.Context, mergedPR *SapPullRequest, affectedChildren []string, jobID, grantID string, actor SapPrActor, auditAction, priorPushReportID string, alreadyPushReported bool, objects []PushOutcomeObject, meta map[string]any) {
	if mergedPR == nil {
		return
	}
	reportID := strings.TrimSpace(priorPushReportID)
	if !alreadyPushReported {
		reportID = r.reportMergeOutcome(ctx, mergedPR, jobID, grantID, mergedPR.ResolvedTransport, PushOutcomeCompleted, "", objects)
	}
	outcome := "succeeded"
	if auditAction == "sap_pr_accept_sap_state" {
		outcome = "merged"
	}
	r.recordAudit(ctx, mergedPR, auditAction, mergedPR.ResolvedTransport, grantID, actor, outcome, "", "", auditMetadataWithReportID(meta, reportID))
	r.backend.EmitPrChanged(mergedPR)
	r.triggerPostPublishATC(ctx, mergedPR)
	for _, childID := range affectedChildren {
		if childPR, err := r.mgr.Get(ctx, childID); err == nil && childPR != nil {
			r.backend.EmitPrChanged(childPR)
			r.backend.TriggerChildRecheck(ctx, childPR)
		}
	}
}

func (r *MergeRunner) runParallelReads(ctx context.Context, jc *jobs.JobContext, profileID string, count int, fn func(idx int, acquireErr error)) {
	if count <= 0 {
		return
	}
	var wg sync.WaitGroup
	var localSem chan struct{}
	if jc == nil {
		localSem = make(chan struct{}, 2)
	}
	for i := range count {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			if jc != nil {
				release, err := jc.AcquireRead(ctx, profileID)
				if err != nil {
					fn(idx, err)
					return
				}
				defer release()
			} else {
				select {
				case localSem <- struct{}{}:
					defer func() { <-localSem }()
				case <-ctx.Done():
					fn(idx, ctx.Err())
					return
				}
			}
			fn(idx, nil)
		}(i)
	}
	wg.Wait()
}

func (r *MergeRunner) submitPRJobAtomic(ctx context.Context, pr *SapPullRequest, kind, jobID, phase, label string, totalSteps, maxResume int, ownerThreadID string, parentGuard *ExecutionGuard, predComp *jobs.PredecessorCompletion, persistInTx func(context.Context, []jobs.BackgroundJob, []string) error, runFn jobs.JobFunc, commitOID string, getCommitted func() *SapPullRequest) (*SapPullRequest, *jobs.BackgroundJob, error) {
	submitOpts := jobs.AtomicSubmitOptions{PersistInTx: persistInTx, CompletePredecessor: predComp}
	job, err := r.jobs.SubmitAtomic(ctx, jobs.SubmitRequest{
		ID: jobID, Kind: kind, WorkspaceID: pr.WorkspaceID, ProfileID: pr.ProfileID,
		OwnerThreadID: ownerThreadID, PrID: pr.ID, PrNumber: pr.Number, CommitOID: commitOID,
		Phase: phase, Label: label, TotalSteps: totalSteps, MaxResumeAttempts: maxResume,
	}, submitOpts, runFn)
	if err != nil {
		return nil, nil, err
	}
	committedPR := getCommitted()
	if parentGuard != nil && committedPR != nil {
		r.recordHandoffLocked(committedPR.ID, parentGuard.JobID)
	}
	return committedPR, job, nil
}

func (r *MergeRunner) lockState(prID string) *prLockState {
	actual, _ := r.prLocks.LoadOrStore(firstNonEmpty(prID, "__default__"), &prLockState{})
	return actual.(*prLockState)
}
func (r *MergeRunner) lockPR(prID string) func() {
	st := r.lockState(prID)
	st.mu.Lock()
	return st.mu.Unlock
}
func (r *MergeRunner) recordHandoffLocked(prID, prevJobID string) {
	if prev := strings.TrimSpace(prevJobID); prev != "" {
		st := r.lockState(prID)
		if st.handedOff == nil {
			st.handedOff = make(map[string]struct{})
		}
		st.handedOff[prev] = struct{}{}
	}
}
func (r *MergeRunner) handedOffJobIDsLocked(prID string) []string {
	if st := r.lockState(prID); len(st.handedOff) > 0 {
		return slices.Sorted(maps.Keys(st.handedOff))
	}
	return nil
}

func (r *MergeRunner) transitionStateCompletingJob(ctx context.Context, jc *jobs.JobContext, prID string, targetState PrState, opts TransitionOptions, outcome jobs.JobOutcome) (*SapPullRequest, []string, error) {
	jobID := ""
	if jc != nil {
		jobID = strings.TrimSpace(jc.JobID())
		if outcome.PhaseStats == nil && jc.Stats() != nil {
			outcome.PhaseStats = jc.Stats().Snapshot()
		}
	}
	unlockPR := r.lockPR(prID)
	defer unlockPR()
	fallback := func() (*SapPullRequest, []string, error) {
		u, aff, err := r.mgr.TransitionState(ctx, prID, targetState, opts)
		if err == nil && opts.ClearActiveJob {
			r.recordHandoffLocked(prID, jobID)
		}
		return u, aff, err
	}
	if jobID == "" || r.jobs == nil {
		return fallback()
	}
	var updated *SapPullRequest
	var affected []string
	_, err := r.jobs.CompleteJobAtomic(ctx, jobID, outcome, func(txCtx context.Context, finalJob jobs.BackgroundJob, activeIDs []string) error {
		var txErr error
		updated, affected, txErr = r.mgr.TransitionStateWithJobs(txCtx, prID, targetState, opts, []jobs.BackgroundJob{finalJob}, activeIDs)
		return txErr
	})
	if err != nil {
		if errors.Is(err, jobs.ErrJobAlreadyTerminal) {
			return fallback()
		}
		var de *DomainError
		if opts.Guard != nil && strings.TrimSpace(opts.Guard.JobID) == jobID && !errors.As(err, &de) {
			return nil, nil, &jobs.AtomicPersistError{Op: "persist_terminal_atomic", Err: err}
		}
		return nil, nil, err
	}
	if opts.ClearActiveJob {
		r.recordHandoffLocked(prID, jobID)
	}
	return updated, affected, nil
}

func (r *MergeRunner) persistResolvedTransportAtomic(ctx context.Context, jc *jobs.JobContext, prID string, guard ExecutionGuard, trkorr string) (*SapPullRequest, error) {
	tr := strings.TrimSpace(trkorr)
	if jc == nil || strings.TrimSpace(jc.JobID()) == "" || r.jobs == nil {
		return r.mgr.setResolvedTransport(ctx, prID, &guard, tr, nil)
	}
	var resolvedPR *SapPullRequest
	_, err := r.jobs.UpdateJobAtomic(ctx, jc.JobID(), func(j *jobs.BackgroundJob) bool { j.CreatedTRKORR = tr; return true }, func(txCtx context.Context, updatedJob jobs.BackgroundJob) error {
		var txErr error
		resolvedPR, txErr = r.mgr.setResolvedTransport(txCtx, prID, &guard, tr, &updatedJob)
		return txErr
	})
	if errors.Is(err, jobs.ErrJobAlreadyTerminal) {
		return r.mgr.setResolvedTransport(ctx, prID, &guard, tr, nil)
	}
	return resolvedPR, err
}

func (r *MergeRunner) recoverJobPanic(ctx context.Context, jc *jobs.JobContext, prID string, guard ExecutionGuard, grantID string, recovered any) error {
	panicMsg := fmt.Sprintf("panic: %v", recovered)
	if jc == nil || strings.TrimSpace(jc.JobID()) == "" || strings.TrimSpace(guard.JobID) != strings.TrimSpace(jc.JobID()) {
		return jobs.NewJobError("JOB_PANIC", panicMsg, nil)
	}
	persistCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), reconcilePersistTimeout)
	defer cancel()
	now, targetState, jobPhase := r.clock().UTC().Format(time.RFC3339Nano), StateNeedsAttention, "failed"
	opts := TransitionOptions{
		Guard: &guard, ClearActiveJob: true, RevokeGrantIfID: grantID, SkipGrantRevoke: grantID == "", RevokeGrantReason: "job_panic",
		Reconcile: &ReconcileReport{Outcome: "needs_attention", CheckedAt: now, UnknownSteps: 1, ConflictReason: "JOB_PANIC", Summary: panicMsg},
	}
	if latest, err := r.mgr.Get(persistCtx, prID); err == nil && latest != nil && latest.PendingCheckpoint != nil {
		pending := clonePendingCheckpoint(latest.PendingCheckpoint)
		pending.Attempts++
		pending.LastAttemptAt, pending.LastErrorCode, pending.LastError, pending.ConfirmedAt = now, "JOB_PANIC", panicMsg, firstNonEmpty(pending.ConfirmedAt, latest.SapConfirmedAt, now)
		targetState, jobPhase, opts.ClearRecoveryBlock, opts.SapConfirmedAt, opts.PendingCheckpoint = StateCheckpointPending, "checkpoint_pending", true, pending.ConfirmedAt, pending
		opts.Reconcile = buildCheckpointPendingReconcile(latest, pending, "JOB_PANIC", panicMsg, fmt.Sprintf("Запись PR#%d подтверждена в SAP, но произошла внутренняя ошибка при обновлении локальной контрольной точки (%s).", latest.Number, panicMsg), now, true)
	}
	updated, _, tErr := r.transitionStateCompletingJob(persistCtx, jc, prID, targetState, opts, jobs.JobOutcome{State: jobs.StateFailed, Phase: jobPhase, Label: panicMsg, ErrorCode: "JOB_PANIC", ErrorMessage: panicMsg})
	if tErr != nil {
		return transitionJobError(tErr, nil, fmt.Sprintf("%s; failed to transition PR on panic: %v", panicMsg, tErr))
	}
	if updated != nil {
		r.backend.EmitPrChanged(updated)
	}
	return jobs.NewJobError("JOB_PANIC", panicMsg, nil)
}

func (r *MergeRunner) lockDestinationWrite(profileID string) func() {
	actual, _ := r.writeLocks.LoadOrStore(firstNonEmpty(profileID, "__default__"), &sync.Mutex{})
	mu := actual.(*sync.Mutex)
	mu.Lock()
	return mu.Unlock
}

func (r *MergeRunner) findActivePRJob(ctx context.Context, prID, ignoreJobID string) (*jobs.BackgroundJob, error) {
	activeJobs, err := r.jobs.ListActive(ctx)
	if err != nil {
		return nil, err
	}
	targetPR, ignored, st := strings.TrimSpace(prID), strings.TrimSpace(ignoreJobID), r.lockState(strings.TrimSpace(prID))
	if len(st.handedOff) > 0 {
		activeIDs := make(map[string]struct{}, len(activeJobs))
		for _, aj := range activeJobs {
			if aj.PrID == targetPR {
				activeIDs[aj.ID] = struct{}{}
			}
		}
		for id := range st.handedOff {
			if _, ok := activeIDs[id]; !ok {
				delete(st.handedOff, id)
			}
		}
	}
	for _, aj := range activeJobs {
		if aj.PrID == targetPR && (aj.Kind == jobs.KindPrMerge || aj.Kind == jobs.KindPrReconcile) && (ignored == "" || aj.ID != ignored) {
			if _, handedOff := st.handedOff[aj.ID]; !handedOff {
				cp := aj
				return &cp, nil
			}
		}
	}
	return nil, nil
}

func (r *MergeRunner) ensureNoActivePRJob(ctx context.Context, pr *SapPullRequest, ignoreJobID, reconcileVerb string) error {
	activeJob, err := r.findActivePRJob(ctx, pr.ID, ignoreJobID)
	if err != nil || activeJob == nil {
		return err
	}
	msg := fmt.Sprintf("PR#%d already has an active merge job %s", pr.Number, activeJob.ID)
	if activeJob.Kind == jobs.KindPrReconcile {
		msg = fmt.Sprintf("PR#%d %s %s", pr.Number, reconcileVerb, activeJob.ID)
	}
	return NewDomainError(ErrCodeMergeInProgress, msg, map[string]any{"prId": pr.ID, "jobId": activeJob.ID, "jobKind": string(activeJob.Kind)})
}

func (r *MergeRunner) StartMerge(ctx context.Context, req MergeStartRequest) (*SapPullRequest, *jobs.BackgroundJob, error) {
	return r.startMergeInternal(ctx, req, MergeStartInitial, nil, nil, 0, nil, "")
}

func (r *MergeRunner) startMergeInternal(ctx context.Context, req MergeStartRequest, mode MergeStartMode, skipSteps map[int]bool, skipCTS map[int]CTSEvidence, resumeAttempt int, parentGuard *ExecutionGuard, expectedGrantID string) (*SapPullRequest, *jobs.BackgroundJob, error) {
	unlockPR := r.lockPR(req.PrID)
	defer unlockPR()
	return r.startMergeLocked(ctx, req, mode, skipSteps, skipCTS, resumeAttempt, parentGuard, expectedGrantID, nil)
}

func (r *MergeRunner) startMergeLocked(ctx context.Context, req MergeStartRequest, mode MergeStartMode, skipSteps map[int]bool, skipCTS map[int]CTSEvidence, resumeAttempt int, parentGuard *ExecutionGuard, expectedGrantID string, liveEvidence *transportOverrideEvidence) (*SapPullRequest, *jobs.BackgroundJob, error) {
	pr, err := r.mgr.Get(ctx, req.PrID)
	if err != nil {
		return nil, nil, err
	}
	if err := validatePublicationEligibility(pr, req, mode, parentGuard, expectedGrantID, resumeAttempt); err != nil {
		return nil, nil, err
	}
	overrideDec, err := validateTransportOverride(pr, req, mode, liveEvidence)
	if err != nil {
		return nil, nil, err
	}
	head, checkPR := pr.HeadCommit(), pr
	if overrideDec.Changed {
		cp := *pr
		cp.RequestedTransport = overrideDec.Requested
		if overrideDec.ClearResolved {
			cp.ResolvedTransport = ""
		} else if overrideDec.Resolved != "" {
			cp.ResolvedTransport = overrideDec.Resolved
		}
		checkPR = &cp
	}
	if blocker, blockerErr := r.postAtcBlocker(ctx, checkPR); blockerErr != nil {
		return nil, nil, blockerErr
	} else if blocker != nil {
		return nil, nil, NewPostAtcActionRequiredError(blocker)
	}
	if strings.TrimSpace(pr.DependsOn) != "" {
		parent, pErr := r.mgr.Get(ctx, pr.DependsOn)
		if pErr != nil && !IsCode(pErr, ErrCodeNotFound) {
			return nil, nil, pErr
		}
		if blockErr := IsMergeBlockedByStack(pr, parent); blockErr != nil {
			return nil, nil, blockErr
		}
	}
	steps := r.extractSteps(ctx, pr)
	if mode != MergeStartManualResume && hasUncertainTransportCreate(pr) {
		return nil, nil, newTransportCreateUnknownError(pr, fmt.Sprintf("cannot start merge for PR#%d while previous transport creation outcome is unknown (verify transports in SAP SE09/SE10 first)", pr.Number))
	}
	if mode == MergeStartInitial {
		if block := ActiveRecoveryBlock(pr); block != nil {
			if block.UnknownSteps > 0 || block.Reason == RecoveryReasonUnknownMutation {
				return nil, nil, NewDomainError(ErrCodeReconcileUnknown, fmt.Sprintf("cannot retry merge for PR#%d while reconciliation outcome is unknown (verify SAP state first)", pr.Number), map[string]any{"prId": pr.ID, "unknownSteps": max(1, block.UnknownSteps), "recoveryBlock": block})
			}
			return nil, nil, NewPendingPublicationError(pr, block, "start_merge")
		}
		if rec := pr.LastReconcile; rec != nil && (rec.CommitOID == "" || rec.CommitOID == head.OID) {
			hasUnknown := rec.HasUnknownOutcomes() || slices.ContainsFunc(rec.StepStatuses, func(st ReconcileStepStatus) bool {
				if st.EffectiveOutcome() != ReconcileConfirmedNotApplied {
					return false
				}
				idx, matched := matchStepStatusIndex(st, steps)
				cur, ok := findStepByIndex(steps, idx)
				return matched && ok && IsUnverifiableMutation(IdentityOf(cur).Operation)
			})
			if hasUnknown {
				return nil, nil, NewDomainError(ErrCodeReconcileUnknown, fmt.Sprintf("cannot retry merge for PR#%d while reconciliation outcome is unknown (verify SAP state first)", pr.Number), map[string]any{"prId": pr.ID, "unknownSteps": rec.UnknownSteps})
			}
		}
	}

	ignoreJobID := ""
	if mode == MergeStartAutoResume && parentGuard != nil {
		ignoreJobID = parentGuard.JobID
	}
	if err := r.ensureNoActivePRJob(ctx, pr, ignoreJobID, "is currently reconciling in job"); err != nil {
		return nil, nil, err
	}
	ttl, maxResume := cmp.Or(req.GrantTTL, r.grantTTL), clampMaxResume(req.MaxResumeAttempts, r.maxResumeAttempts)
	jobID, startedAt := "job-"+uuid.NewString(), r.clock().UTC().Format(time.RFC3339Nano)
	phase, label := "preflight", fmt.Sprintf("Подготовка к записи PR#%d", pr.Number)
	if mode.IsResume() {
		phase, label = "resuming", fmt.Sprintf("Возобновление записи PR#%d", pr.Number)
	}
	mergeJobTR, mergeJobPend, mergeJobAtt := pr.ResolvedTransport, pr.PendingTransportCreate, pr.TransportCreateAttemptedAt
	transOpts := TransitionOptions{Guard: parentGuard, AcquireExecutionEpoch: true, ActiveJobID: jobID}
	if overrideDec.Changed {
		reqTR := overrideDec.Requested
		transOpts.RequestedTransport, transOpts.ClearResolvedTransport, transOpts.ResolvedTransport, transOpts.ClearRecoveryBlock = &reqTR, overrideDec.ClearResolved, overrideDec.Resolved, overrideDec.ClearRecoveryBlock
		if overrideDec.ClearPendingCreate {
			f := false
			transOpts.PendingTransportCreate, mergeJobPend = &f, false
		}
		if overrideDec.ClearResolved {
			mergeJobTR = ""
			if overrideDec.ClearPendingCreate {
				mergeJobAtt = ""
			}
		} else if overrideDec.Resolved != "" {
			mergeJobTR = overrideDec.Resolved
		}
	}
	createdTR := ""
	if isTransportCreatedByPublication(checkPR, mergeJobTR) {
		createdTR = mergeJobTR
	}
	transOpts.MergeJob = &SapPrMergeJob{
		JobID: jobID, CommitOID: head.OID, State: jobs.StateQueued, Phase: phase, Label: label,
		TotalSteps: len(steps), ResumeAttempt: resumeAttempt, MaxResumeAttempts: maxResume,
		Transport: mergeJobTR, CreatedTransport: createdTR, PendingTransportCreate: mergeJobPend, TransportCreateAttemptedAt: mergeJobAtt, StartedAt: startedAt,
	}

	if mode == MergeStartInitial && len(skipSteps) == 0 && !overrideDec.Changed {
		if rec := pr.LastReconcile; rec != nil && strings.EqualFold(strings.TrimSpace(rec.Outcome), "reverted_to_open") &&
			rec.CommitOID != "" && rec.CommitOID == head.OID && rec.UnknownSteps == 0 && !rec.HasUnknownOutcomes() &&
			!hasCTSBlockEvidence(rec) && !isTransportUnresolvedReport(rec) && len(rec.StepStatuses) > 0 {
			expectedTR := r.resolveExistingTransportCandidate(ctx, pr)
			for _, st := range rec.StepStatuses {
				if st.EffectiveOutcome() != ReconcileConfirmedApplied {
					continue
				}
				idx, matched := matchStepStatusIndex(st, steps)
				if !matched {
					continue
				}
				stOp := ""
				if st.Identity != nil {
					stOp = strings.TrimSpace(st.Identity.Operation)
				}
				if stOp == "" {
					if cur, ok := findStepByIndex(steps, idx); ok {
						stOp = IdentityOf(cur).Operation
					}
				}
				if cts := st.EffectiveCTS(); cts.IsSatisfiedForStep(stOp, expectedTR) {
					if skipSteps == nil {
						skipSteps = make(map[int]bool)
					}
					if skipCTS == nil {
						skipCTS = make(map[int]CTSEvidence)
					}
					skipSteps[idx], skipCTS[idx] = true, cts
				}
			}
		}
	}

	skipCopy, skipCTSCopy := make(map[int]bool, len(skipSteps)), make(map[int]CTSEvidence, len(skipCTS))
	for k, v := range skipSteps {
		if v {
			skipCopy[k] = true
		}
	}
	for k, v := range skipCTS {
		if skipCopy[k] {
			skipCTSCopy[k] = v.Normalized()
		}
	}

	prID, approvedBy, expectedGrant := pr.ID, req.ApprovedBy, strings.TrimSpace(expectedGrantID)
	pinnedScope, hasPinnedScope := ExecutionScopeFromContext(ctx)
	effectiveOwnerThreadID, fallbackCallerThreadID := resolveOwnerThreadID(pr, req.CallerThreadID)
	var (
		committedPR *SapPullRequest
		mergeGuard  ExecutionGuard
		grantID     string
	)
	handedOffIDs := r.handedOffJobIDsLocked(prID)
	var predComp *jobs.PredecessorCompletion
	if mode == MergeStartAutoResume && parentGuard != nil && r.jobs.IsActive(parentGuard.JobID) {
		predComp = &jobs.PredecessorCompletion{JobID: parentGuard.JobID, State: jobs.StateSucceeded}
	}
	var handoffParent *ExecutionGuard
	if mode == MergeStartAutoResume {
		handoffParent = parentGuard
	}
	committedPR, job, err := r.submitPRJobAtomic(ctx, pr, jobs.KindPrMerge, jobID, phase, label, len(steps), maxResume, effectiveOwnerThreadID, handoffParent, predComp,
		func(txCtx context.Context, jobsToSave []jobs.BackgroundJob, activeIDs []string) error {
			var committedGrant *MergeApprovalGrant
			var txErr error
			committedPR, committedGrant, txErr = r.mgr.StartMergeAtomic(txCtx, AtomicMergeStartParams{
				PrID: prID, Mode: mode, Request: req, ParentGuard: parentGuard, ExpectedGrantID: expectedGrant,
				GrantTTL: ttl, ResumeAttempt: resumeAttempt, Transition: transOpts,
				JobsToSave: jobsToSave, ActiveJobIDs: activeIDs, IgnoreActiveJobID: ignoreJobID, IgnoreActiveJobIDs: handedOffIDs,
			})
			if txErr == nil {
				mergeGuard = NewExecutionGuard(committedPR.ID, committedPR.ExecutionEpoch, jobID)
				if committedGrant != nil {
					grantID = committedGrant.ID
				}
			}
			return txErr
		},
		func(jc *jobs.JobContext) error {
			return r.executeMergeJob(jc, prID, mode, mergeGuard, grantID, approvedBy, fallbackCallerThreadID, pinnedScope, hasPinnedScope, skipCopy, skipCTSCopy, resumeAttempt, maxResume)
		}, head.OID, func() *SapPullRequest { return committedPR })
	if err != nil {
		return nil, nil, err
	}
	r.backend.EmitPrChanged(committedPR)
	return committedPR, job, nil
}

func (r *MergeRunner) tryAutoReconcileUncertainStep(ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, step MergeStep, transport, grantID string, approvedBy SapPrActor, failCls ErrorClassification, wErr error, mutationsRecorded int) (bool, ReconcileStepStatus) {
	if r.backend == nil || ctx.Err() != nil || hasUncertainTransportCreate(pr) {
		return false, ReconcileStepStatus{}
	}
	if stepOp, _ := parseStepOpAndArgs(step.Raw); IsUnverifiableMutation(stepOp) {
		return false, ReconcileStepStatus{}
	}
	expectedID := IdentityOf(step)
	insp, iErr := r.backend.InspectStepInSAP(ctx, jc, pr, step, transport)
	meta := map[string]any{"jobId": jc.JobID(), "stepIndex": step.Index, "objectKey": step.ObjectKey, "mutationsRecorded": mutationsRecorded}
	if iErr == nil && insp != nil && inspectResultMatchesIdentity(insp, expectedID) && insp.EffectiveOutcome() == ReconcileConfirmedNotApplied {
		meta["autoReconciled"] = true
		r.recordAudit(ctx, pr, "sap_pr_auto_reconcile", transport, grantID, approvedBy, "confirmed_not_applied", failCls.Code, wErr.Error(), meta)
		idCopy := expectedID
		return true, ReconcileStepStatus{StepIndex: step.Index, Identity: &idCopy, ObjectKey: firstNonEmpty(insp.ObjectKey, expectedID.ObjectKey), Path: firstNonEmpty(normalizePRPath(insp.Path), expectedID.Path), Outcome: ReconcileConfirmedNotApplied, State: ReconcileConfirmedNotApplied.LegacyState(), ActualETag: insp.ActualETag, Reason: insp.Reason}
	}
	failReason := "auto_reconcile_inconclusive"
	switch {
	case iErr != nil:
		failReason = iErr.Error()
	case insp == nil:
		failReason = "inspect_empty_result"
	case !inspectResultMatchesIdentity(insp, expectedID):
		failReason = "step_identity_mismatch"
	default:
		failReason = fmt.Sprintf("observed_%s", insp.EffectiveOutcome())
	}
	meta["autoReconciled"], meta["inspectOutcome"] = false, failReason
	r.recordAudit(ctx, pr, "sap_pr_auto_reconcile", transport, grantID, approvedBy, "fail_closed", failCls.Code, failReason, meta)
	return false, ReconcileStepStatus{}
}

func (r *MergeRunner) resolveStepWriteETag(ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, step MergeStep, pf *StepPreflightResult, isPart bool, stepMethod string, latestETag, preMainETag, mainWrittenETag, lastSelfETag map[string]string) (string, bool, error) {
	expectedETag, skipBuf := step.ExpectedETag, false
	if pf != nil {
		if pf.SyncedETag != "" {
			expectedETag = pf.SyncedETag
		} else if expectedETag == "" {
			expectedETag = pf.CurrentETag
		}
		skipBuf = pf.SkipBufferHint
	}
	if step.ObjectKey == "" {
		return expectedETag, skipBuf, nil
	}
	if stepMethod != "" {
		if chained := latestETag[step.ObjectKey+"|METH:"+stepMethod]; chained != "" {
			expectedETag = chained
		}
		return expectedETag, skipBuf, nil
	}
	if !isPart {
		if chained := latestETag[step.ObjectKey]; chained != "" {
			expectedETag = chained
		}
		return expectedETag, skipBuf, nil
	}
	if isPlaceholderETag(expectedETag) {
		expectedETag = ""
	}
	lastSelf, selfWritten := lastSelfETag[step.ObjectKey]
	mainETag := mainWrittenETag[step.ObjectKey]
	if selfWritten || mainETag != "" {
		if rb, ok := r.backend.(StepETagRefreshBackend); ok {
			freshETag, rfErr := rb.RefreshStepETag(ctx, jc, pr, step)
			if rfErr != nil {
				return "", skipBuf, rfErr
			}
			if freshETag == "" || expectedETag == "" || (mainETag != "" && strings.EqualFold(freshETag, mainETag)) || (lastSelf != "" && strings.EqualFold(freshETag, lastSelf)) || strings.EqualFold(freshETag, expectedETag) {
				expectedETag = freshETag
			} else {
				return "", skipBuf, newStaleSourceError("execute", failure.EffectNone, step, expectedETag, freshETag, fmt.Sprintf("HTTP 412 ETag mismatch for %s: expected %s, actual %s", step.ObjectKey, expectedETag, freshETag))
			}
		} else if expectedETag == "" || (preMainETag[step.ObjectKey] != "" && strings.EqualFold(expectedETag, preMainETag[step.ObjectKey])) {
			expectedETag = firstNonEmpty(lastSelf, mainETag)
		}
	}
	return expectedETag, skipBuf, nil
}

func (r *MergeRunner) executeMergeJob(
	jc *jobs.JobContext, prID string, mode MergeStartMode, guard ExecutionGuard, grantID string,
	approvedBy SapPrActor, fallbackCallerThreadID string, pinnedScope PRExecutionScope, hasPinnedScope bool,
	skipSteps map[int]bool, skipCTS map[int]CTSEvidence, resumeAttempt, maxResumeAttempts int,
) (retErr error) {
	ctx := jc.Context()
	defer func() {
		if rec := recover(); rec != nil {
			retErr = r.recoverJobPanic(ctx, jc, prID, guard, grantID, rec)
		}
	}()
	pr, err := r.mgr.Get(ctx, prID)
	if err != nil {
		return jobs.NewJobError(ErrCodeNotFound, err.Error(), err)
	}
	var cancelSteps []MergeStep
	var cancelStates []string
	defer func() {
		r.reportCancelIfExplicit(ctx, jc, prID, pr, grantID, "job cancelled", cancelSteps, cancelStates, false)
	}()
	if gErr := guard.Validate(pr); gErr != nil {
		return jobs.NewJobError(ErrCodeStaleExecution, gErr.Error(), gErr)
	}
	if strings.TrimSpace(pr.OwnerThreadID) == "" && strings.TrimSpace(fallbackCallerThreadID) != "" {
		ctx = WithCallerThreadID(ctx, fallbackCallerThreadID)
	}
	if hasPinnedScope {
		ctx = WithExecutionScope(ctx, pinnedScope)
	}
	extracted := r.extractMergePlan(ctx, pr)
	if extracted.Err != nil {
		return r.handleMergeFailure(ctx, jc, pr, guard, grantID, approvedBy, extracted.Err, 0, 0, nil, resumeAttempt, maxResumeAttempts)
	}
	if extracted.CompiledPlan != nil {
		if err := extracted.CompiledPlan.VerifyIntegrity(); err != nil {
			return r.handleMergeFailure(ctx, jc, pr, guard, grantID, approvedBy, NewDomainError(ErrCodeMergeIncomplete, fmt.Sprintf("compiled publication plan integrity check failed: %v", err), map[string]any{"planId": extracted.PlanID}), 0, 0, nil, resumeAttempt, maxResumeAttempts)
		}
	}
	steps := extracted.Steps
	totalSteps, completedSteps := len(steps), 0
	stepStates := make([]string, totalSteps)
	cancelSteps, cancelStates = steps, stepStates
	for i := range stepStates {
		if skipSteps[i] {
			stepStates[i], completedSteps = "succeeded", completedSteps+1
		} else {
			stepStates[i] = "pending"
		}
	}
	fail := func(targetPR *SapPullRequest, err error, mutations int, fc mergeFailureContext) error {
		return r.handleMergeFailureWithContext(ctx, jc, targetPR, guard, grantID, approvedBy, err, mutations, totalSteps, stepStates, resumeAttempt, maxResumeAttempts, fc)
	}
	failGuarded := func(targetPR *SapPullRequest, err error, mutations int, fc mergeFailureContext) error {
		if IsStaleExecutionError(err) {
			return jobs.NewJobError(ErrCodeStaleExecution, err.Error(), err)
		}
		return fail(targetPR, err, mutations, fc)
	}
	scopeBackend, hasScopeBackend := r.backend.(ScopeResolverBackend)
	if resolvedCtx, sErr := r.resolveScope(ctx, pr); sErr != nil {
		return fail(pr, sErr, completedSteps, mergeFailureContext{})
	} else {
		ctx = resolvedCtx
	}
	if issues := VerifyMergePlanCompleteness(pr, steps); len(issues) > 0 {
		return fail(pr, newMergeIncompleteError(issues), completedSteps, mergeFailureContext{})
	}
	if _, latestPR, gErr := r.validateExecutionGrant(ctx, pr.ID, guard, grantID, "merge_start"); gErr != nil {
		return failGuarded(cmp.Or(latestPR, pr), gErr, completedSteps, mergeFailureContext{})
	} else if latestPR != nil {
		pr = latestPR
	}
	emitProgress := func(phase, label string, completed, pct int) {
		c, t, p := completed, totalSteps, pct
		jc.UpdateProgress(jobs.ProgressUpdate{Phase: phase, Label: label, CompletedSteps: &c, TotalSteps: &t, Pct: &p, StepStates: stepStates})
		r.backend.EmitMergeProgress(MergeProgressEvent{
			Repository: "sap-pr/" + strings.ToLower(strings.TrimSpace(pr.ProfileID)), ProfileID: pr.ProfileID, WorkspaceID: pr.WorkspaceID,
			PrID: pr.ID, PrNumber: pr.Number, JobID: jc.JobID(), Phase: phase, CompletedSteps: completed, TotalSteps: totalSteps,
			Label: label, Pct: pct, StepStates: slices.Clone(stepStates),
		})
	}

	// PHASE A: Parallel read-only preflight
	phaseA := jc.Stats().StartPhase("preflight")
	emitProgress("preflight", fmt.Sprintf("Предпроверка PR#%d", pr.Number), completedSteps, 5)
	preflightResults := make([]*StepPreflightResult, totalSteps)
	var preflightErr error
	var preflightMu sync.Mutex
	var lockConflicts []map[string]any
	recordPreflightErr := func(err error) {
		if err == nil {
			return
		}
		preflightMu.Lock()
		if preflightErr == nil || (!ClassifyMergeError(preflightErr).Fatal && ClassifyMergeError(err).Fatal) {
			preflightErr = err
		}
		preflightMu.Unlock()
	}
	existingTR := r.resolveExistingTransportCandidate(ctx, pr)
	checkTasks := existingTR != "" && !hasPendingCreateTransportTask(steps, skipSteps, existingTR)
	activeIdx := make([]int, 0, totalSteps+1)
	for i := range steps {
		if !skipSteps[i] {
			activeIdx = append(activeIdx, i)
		}
	}
	if checkTasks {
		activeIdx = append(activeIdx, totalSteps)
	}
	r.runParallelReads(ctx, jc, pr.ProfileID, len(activeIdx), func(pos int, acqErr error) {
		idx := activeIdx[pos]
		if acqErr != nil {
			recordPreflightErr(acqErr)
			return
		}
		if idx == totalSteps {
			phaseA.AddHTTPCalls(1)
			recordPreflightErr(r.backend.VerifyWorkbenchTasks(ctx, jc, pr, existingTR))
			return
		}
		step := steps[idx]
		res, pErr := r.backend.PreflightStep(ctx, jc, pr, step)
		if res != nil {
			if res.HTTPCalls > 0 {
				phaseA.AddHTTPCalls(res.HTTPCalls)
			}
			if res.CacheHit {
				phaseA.AddCacheHit()
			}
		}
		if pErr != nil {
			recordPreflightErr(pErr)
			return
		}
		if res != nil {
			if res.ForeignTRKORR != "" || res.Locked {
				kind, text := "cts", strings.TrimSpace(res.ForeignText)
				if res.ForeignTRKORR == "" {
					kind, text = "sm12", firstNonEmpty(text, "SM12 editor lock")
				}
				entry := map[string]any{"object": step.ObjectKey, "objectKey": step.ObjectKey, "objectType": step.ObjectType, "objectName": step.ObjectName, "type": step.ObjectType, "name": step.ObjectName, "transport": res.ForeignTRKORR, "task": res.ForeignTask, "owner": res.ForeignOwner, "text": text, "kind": kind}
				if res.Method != "" {
					entry["method"] = res.Method
				}
				if res.ForeignPart != "" {
					entry["part"] = res.ForeignPart
				}
				preflightMu.Lock()
				lockConflicts = append(lockConflicts, entry)
				preflightMu.Unlock()
				return
			}
			if step.ExpectedETag != "" && !strings.EqualFold(step.ExpectedETag, "new") && res.SyncedETag == "" && res.CurrentETag != "" && !strings.EqualFold(res.CurrentETag, step.ExpectedETag) {
				recordPreflightErr(newStaleSourceError("preflight", failure.EffectNone, step, step.ExpectedETag, res.CurrentETag, fmt.Sprintf("HTTP 412 ETag mismatch for %s: expected %s, actual %s", step.ObjectKey, step.ExpectedETag, res.CurrentETag)))
				return
			}
		}
		preflightMu.Lock()
		preflightResults[idx] = res
		preflightMu.Unlock()
	})
	if len(lockConflicts) > 0 && (preflightErr == nil || !ClassifyMergeError(preflightErr).Fatal) {
		preflightErr = BuildLockedObjectsDomainError(lockConflicts)
	}
	if preflightErr != nil {
		phaseA.End()
		return fail(pr, preflightErr, completedSteps, mergeFailureContext{})
	}
	anySynced := slices.ContainsFunc(preflightResults, func(res *StepPreflightResult) bool { return res != nil && res.SyncedETag != "" })
	if !anySynced && r.hasFreshGreenChecks(pr) {
		phaseA.AddCacheHit()
	} else {
		phaseA.AddCacheMiss()
		checkPR, lErr := r.mgr.Get(ctx, pr.ID)
		if lErr != nil {
			phaseA.End()
			return fail(pr, lErr, completedSteps, mergeFailureContext{})
		}
		checkSteps := steps
		if anySynced || checkPR.HeadCommitOID != pr.HeadCommitOID {
			checkSteps = r.extractSteps(ctx, checkPR)
		}
		if err := r.backend.RunSyntaxAndATC(ctx, jc, checkPR, checkSteps); err != nil {
			phaseA.End()
			return fail(checkPR, err, completedSteps, mergeFailureContext{})
		}
	}
	phaseA.End()

	// PHASE B: Strictly sequential writes under per-destination write lock
	phaseB := jc.Stats().StartPhase("executing")
	unlockDest, destUnlocked := r.lockDestinationWrite(pr.ProfileID), false
	releaseDest := func() {
		if !destUnlocked {
			destUnlocked = true
			unlockDest()
		}
	}
	defer releaseDest()
	endPhaseB := func() { phaseB.End(); releaseDest() }
	if nextPR, gErr := r.verifyPreWriteGuards(ctx, pr, guard, grantID, mode, "transport_setup", hasScopeBackend, scopeBackend); gErr != nil {
		endPhaseB()
		return failGuarded(nextPR, gErr, completedSteps, mergeFailureContext{})
	} else {
		pr = nextPR
	}
	transport, trErr := r.resolveOrCreateTransport(ctx, jc, pr, guard, phaseB)
	if trErr != nil {
		endPhaseB()
		return failGuarded(pr, trErr, completedSteps, mergeFailureContext{})
	}
	writeResults, stepCTS, confirmedETags, confirmedStatuses := make([]StepWriteResult, 0, totalSteps), make(map[int]CTSEvidence, totalSteps), make(map[string]string, totalSteps*2), make([]ReconcileStepStatus, 0, totalSteps)
	var skippedReceipts []MutationReceiptRecord
	attemptID, skipNow := publicationAttemptID(pr.ID, guard.Epoch, guard.JobID), r.clock().UTC().Format(time.RFC3339Nano)
	for i, step := range steps {
		if !skipSteps[i] {
			continue
		}
		var ctsPtr *CTSEvidence
		if ev, ok := skipCTS[i]; ok {
			norm := ev.Normalized()
			stepCTS[i], ctsPtr = norm, &norm
		}
		idCopy := IdentityOf(step)
		confirmedStatuses = append(confirmedStatuses, ReconcileStepStatus{StepIndex: i, Identity: &idCopy, ObjectKey: step.ObjectKey, Path: normalizePRPath(step.Path), Outcome: ReconcileConfirmedApplied, State: ReconcileConfirmedApplied.LegacyState(), CTS: ctsPtr})
		skippedReceipts = append(skippedReceipts, receiptFromMergeStep(attemptID, pr, step, step.ExpectedETag, DispatchStateSkippedPriorConfirmed, ReceiptOutcomeConfirmedApplied, nil, ctsPtr, "", "", skipNow))
	}
	if len(skippedReceipts) > 0 {
		if rErr := r.mgr.RecordMutationReceiptsGuarded(ctx, pr.ID, guard, skippedReceipts...); rErr != nil {
			endPhaseB()
			return failGuarded(pr, rErr, completedSteps, mergeFailureContext{})
		}
	}
	mutationsRecorded := completedSteps
	latestETag, preMainETag, mainWrittenETag, lastSelfETag := make(map[string]string, totalSteps), make(map[string]string, totalSteps), make(map[string]string, totalSteps), make(map[string]string, totalSteps)
	if len(extracted.CycleIndices) > 0 {
		var shellErr error
		if pr, mutationsRecorded, shellErr = r.executeCyclicShellPhase(ctx, jc, pr, guard, grantID, approvedBy, mode, transport, steps, extracted.CycleIndices, skipSteps, preflightResults, stepStates, mutationsRecorded, totalSteps, resumeAttempt, maxResumeAttempts, phaseB.AddHTTPCalls, hasScopeBackend, scopeBackend, latestETag, preMainETag, endPhaseB); shellErr != nil {
			return shellErr
		}
	}
	for i, step := range steps {
		if skipSteps[i] {
			continue
		}
		if nextPR, gErr := r.verifyPreWriteGuards(ctx, pr, guard, grantID, mode, "merge", hasScopeBackend, scopeBackend); gErr != nil {
			stepStates[i] = "failed"
			endPhaseB()
			return failGuarded(nextPR, gErr, mutationsRecorded, mergeFailureContext{confirmedETags: confirmedETags})
		} else {
			pr = nextPR
		}
		stepStates[i] = "running"
		emitProgress("executing", fmt.Sprintf("Запись в SAP, шаг %d из %d", i+1, totalSteps), completedSteps, stepProgressPct(completedSteps, totalSteps))
		isPart, stepMethod := isClassPartMergeStep(step), StepMethod(step)
		expectedETag, skipBufferCheck, eErr := r.resolveStepWriteETag(ctx, jc, pr, step, preflightResults[i], isPart, stepMethod, latestETag, preMainETag, mainWrittenETag, lastSelfETag)
		if eErr != nil {
			stepStates[i] = "failed"
			endPhaseB()
			return fail(pr, eErr, mutationsRecorded, mergeFailureContext{confirmedETags: confirmedETags})
		}
		if dErr := r.mgr.RecordMutationReceiptsGuarded(ctx, pr.ID, guard, receiptFromMergeStep(attemptID, pr, step, expectedETag, DispatchStateDispatched, ReceiptOutcomeUnverified, nil, nil, "", "", r.clock().UTC().Format(time.RFC3339Nano))); dErr != nil {
			stepStates[i] = "failed"
			endPhaseB()
			return failGuarded(pr, dErr, mutationsRecorded, mergeFailureContext{confirmedETags: confirmedETags})
		}
		res, wErr := r.backend.ExecuteStep(ctx, jc, pr, step, transport, expectedETag, skipBufferCheck)
		if res != nil && res.HTTPCalls > 0 {
			phaseB.AddHTTPCalls(res.HTTPCalls)
		}
		if wErr != nil {
			stepStates[i] = "failed"
			endPhaseB()
			return r.handlePhaseBWriteError(ctx, jc, pr, guard, attemptID, transport, grantID, approvedBy, step, expectedETag, res, wErr, mutationsRecorded, confirmedETags, confirmedStatuses, fail)
		}
		stepStates[i], completedSteps, mutationsRecorded = "succeeded", completedSteps+1, mutationsRecorded+1
		if res != nil {
			res.StepIndex, res.IsClassPart, res.Method, res.ObjectKey, res.Path = i, res.IsClassPart || isPart, firstNonEmpty(res.Method, stepMethod), firstNonEmpty(res.ObjectKey, step.ObjectKey), firstNonEmpty(res.Path, step.Path)
			if res.ActualETag != "" && res.ObjectKey != "" {
				if stepMethod != "" {
					latestETag[res.ObjectKey+"|METH:"+stepMethod] = res.ActualETag
				} else {
					lastSelfETag[res.ObjectKey] = res.ActualETag
					if !isPart {
						if _, seen := preMainETag[res.ObjectKey]; !seen && !isPlaceholderETag(expectedETag) {
							preMainETag[res.ObjectKey] = expectedETag
						}
						latestETag[res.ObjectKey], mainWrittenETag[res.ObjectKey] = res.ActualETag, res.ActualETag
					}
				}
			}
			if res.CTS != nil {
				normCTS := res.CTS.Normalized()
				res.CTS, stepCTS[i] = &normCTS, normCTS
			}
			writeResults = append(writeResults, *res)
		}
		stepLabel := fmt.Sprintf("Запись в SAP, шаг %d из %d", completedSteps, totalSteps)
		emitProgress("executing", stepLabel, completedSteps, stepProgressPct(completedSteps, totalSteps))
		stepOutcome := ReceiptOutcomeUnverified
		var stepPromotedETags map[string]string
		var stepCTSPtr *CTSEvidence
		if ev, ok := stepCTS[i]; ok {
			cp := ev
			stepCTSPtr = &cp
		}
		if res != nil && (res.NormalizedReadback || len(res.ReadbackLines) > 0) {
			stepOutcome = ReceiptOutcomeConfirmedApplied
			if res.ActualETag != "" {
				stepPromotedETags = make(map[string]string, 2)
				recordStepETagEntries(stepPromotedETags, step, res.ActualETag)
				recordStepETagEntries(confirmedETags, step, res.ActualETag)
			}
			idCopy := IdentityOf(step)
			confirmedStatuses = append(confirmedStatuses, ReconcileStepStatus{StepIndex: i, Identity: &idCopy, ObjectKey: step.ObjectKey, Path: normalizePRPath(step.Path), Outcome: ReconcileConfirmedApplied, State: ReconcileConfirmedApplied.LegacyState(), CTS: stepCTSPtr, ActualETag: res.ActualETag})
		}
		stepReceipt := receiptFromMergeStep(attemptID, pr, step, expectedETag, DispatchStateCompleted, stepOutcome, res, stepCTSPtr, "", "", r.clock().UTC().Format(time.RFC3339Nano))
		if updatedPR, sErr := r.mgr.setMergeJobSummary(ctx, pr.ID, &guard, guard.JobID, newPRMergeJob(pr, jc.JobID(), jobs.StateRunning, "executing", stepLabel, completedSteps, totalSteps, 0, resumeAttempt, maxResumeAttempts, transport, "", "", "", "", ""), &stepReceipt, stepPromotedETags); sErr != nil {
			endPhaseB()
			return failGuarded(pr, sErr, mutationsRecorded, mergeFailureContext{confirmedETags: confirmedETags})
		} else if updatedPR != nil {
			pr = updatedPR
		}
	}
	endPhaseB()

	// PHASE C: Parallel readback + checkpoints + merged + stack unblock
	phaseC := jc.Stats().StartPhase("syncing_checkpoints")
	emitProgress("syncing_checkpoints", "Синхронизация чекпоинтов", completedSteps, 90)
	var needReadback []int
	byStepIdx := make(map[int]int, len(writeResults))
	for pos, wr := range writeResults {
		byStepIdx[wr.StepIndex] = pos
		if !wr.NormalizedReadback && len(wr.ReadbackLines) == 0 {
			needReadback = append(needReadback, wr.StepIndex)
		}
	}
	if len(needReadback) > 0 {
		var rbMu sync.Mutex
		var rbFirstErr error
		setRBErr := func(e error) { rbMu.Lock(); rbFirstErr = cmp.Or(rbFirstErr, e); rbMu.Unlock() }
		r.runParallelReads(ctx, jc, pr.ProfileID, len(needReadback), func(i int, acqErr error) {
			if acqErr != nil {
				setRBErr(acqErr)
				return
			}
			stepIdx := needReadback[i]
			rb, rbErr := r.backend.ReadbackStep(ctx, jc, pr, steps[stepIdx])
			if rbErr != nil {
				if r.isAllowedEmptyClassPartReadback404(ctx, pr, steps[stepIdx], rbErr) {
					phaseC.AddHTTPCalls(1)
					rbMu.Lock()
					if pos, ok := byStepIdx[stepIdx]; ok {
						writeResults[pos].ReadbackLines, writeResults[pos].NormalizedReadback = nil, true
					}
					rbMu.Unlock()
					return
				}
				setRBErr(rbErr)
				return
			}
			if rb == nil {
				st := steps[stepIdx]
				setRBErr(newMergeIncompleteError([]MergeCompletenessIssue{{ObjectKey: st.ObjectKey, Path: st.Path, Status: "unconfirmed", Reason: "readback_not_confirmed", Message: fmt.Sprintf("%s: readback returned no confirmation from SAP", firstNonEmpty(st.ObjectKey, st.Path))}}))
				return
			}
			if rb.HTTPCalls > 0 {
				phaseC.AddHTTPCalls(rb.HTTPCalls)
			}
			rbMu.Lock()
			if pos, ok := byStepIdx[stepIdx]; ok {
				writeResults[pos].ReadbackLines, writeResults[pos].ReadbackLocals, writeResults[pos].NormalizedReadback = rb.ReadbackLines, rb.ReadbackLocals, true
				if rb.ActualETag != "" {
					writeResults[pos].ActualETag = rb.ActualETag
				}
			}
			rbMu.Unlock()
		})
		if rbFirstErr != nil {
			phaseC.End()
			return fail(pr, rbFirstErr, mutationsRecorded, mergeFailureContext{confirmedETags: confirmedETags})
		}
	}
	if issues := verifyMergeExecutionCompleteness(pr, steps, skipSteps, writeResults); len(issues) > 0 {
		phaseC.End()
		return fail(pr, newMergeIncompleteError(issues), mutationsRecorded, mergeFailureContext{confirmedETags: confirmedETags})
	}
	if latestPR, vErr := r.mgr.VerifyExecutionGuard(ctx, guard); vErr != nil {
		phaseC.End()
		return failGuarded(pr, vErr, mutationsRecorded, mergeFailureContext{confirmedETags: confirmedETags})
	} else {
		pr = latestPR
	}
	if ctsErrCode, ctsReasons, ctsDrifted, ctsStatuses, ctsMissing := verifyStepsCTSEvidence(steps, extracted.VerifiedNoOp, transport, stepCTS); ctsErrCode != "" {
		phaseC.End()
		return r.failCTSConfirmation(ctx, jc, pr, guard, transport, grantID, approvedBy, completedSteps, totalSteps, stepStates, ctsErrCode, ctsReasons, ctsDrifted, ctsStatuses, ctsMissing)
	}
	updatedETags, errCode, ckptErr, _ := r.updateCheckpointsHandlingScope(ctx, pr, writeResults, transport, grantID, approvedBy)
	if ckptErr != nil {
		phaseC.End()
		if errors.Is(ckptErr, context.Canceled) {
			return context.Canceled
		}
		return r.enterCheckpointPending(ctx, jc, pr, guard, transport, grantID, approvedBy, writeResults, updatedETags, completedSteps, totalSteps, stepStates, steps, extracted.VerifiedNoOp, stepCTS, nil, errCode, ckptErr)
	}
	phaseC.End()
	return r.finalizeMergedPR(ctx, jc, pr, guard, transport, grantID, approvedBy, mergeETagMaps(extractETagsFromWriteResultsWithSteps(writeResults, steps), updatedETags), completedSteps, totalSteps, stepStates, steps, extracted.VerifiedNoOp, stepCTS, nil)
}

func (r *MergeRunner) handlePhaseBWriteError(
	ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, guard ExecutionGuard, attemptID, transport, grantID string,
	approvedBy SapPrActor, step MergeStep, expectedETag string, res *StepWriteResult, wErr error, mutationsRecorded int,
	confirmedETags map[string]string, confirmedStatuses []ReconcileStepStatus,
	fail func(*SapPullRequest, error, int, mergeFailureContext) error,
) error {
	var existingDE *DomainError
	if !errors.As(wErr, &existingDE) && IsStaleSourceError(wErr) {
		eff := failure.EffectNone
		if wf, ok := failure.As(wErr); ok && wf != nil && wf.Effect.MayHaveMutated() {
			eff = wf.Effect
		} else {
			var muErr mutationUncertaintyError
			if errors.As(wErr, &muErr) && muErr.MutationMayHaveOccurred() != nil && *muErr.MutationMayHaveOccurred() {
				eff = failure.EffectUnknown
			}
		}
		staleDE := newStaleSourceError("execute", eff, step, expectedETag, "", wErr.Error(), wErr)
		if eff.MayHaveMutated() {
			wErr = domainErrorWithCause{DomainError: staleDE, cause: wErr}
		} else {
			wErr = staleDE
		}
	}
	failCls := ClassifyMergeError(wErr)
	failDispatch, failOutcome := DispatchStateUncertain, ReceiptOutcomeUnknown
	if failCls.Effect == failure.EffectNone {
		failDispatch, failOutcome = DispatchStateFailedPreDispatch, ReceiptOutcomeConfirmedNotApplied
	}
	failCtx := mergeFailureContext{confirmedETags: confirmedETags}
	if mutationsRecorded == 0 && failDispatch == DispatchStateUncertain && !failCls.Transient {
		if notApplied, st := r.tryAutoReconcileUncertainStep(ctx, jc, pr, step, transport, grantID, approvedBy, failCls, wErr, mutationsRecorded); notApplied {
			failDispatch, failOutcome, failCtx.autoReconciledNotApplied = DispatchStateFailedPreDispatch, ReceiptOutcomeConfirmedNotApplied, true
			failCtx.stepStatuses = append(slices.Clone(confirmedStatuses), st)
		}
	}
	failReceipt := receiptFromMergeStep(attemptID, pr, step, expectedETag, failDispatch, failOutcome, res, nil, failCls.Code, wErr.Error(), r.clock().UTC().Format(time.RFC3339Nano))
	if rErr := r.mgr.RecordMutationReceiptsGuarded(ctx, pr.ID, guard, failReceipt); rErr != nil {
		if IsStaleExecutionError(rErr) {
			return jobs.NewJobError(ErrCodeStaleExecution, rErr.Error(), rErr)
		}
		wErr = errors.Join(wErr, rErr)
	}
	return fail(pr, wErr, mutationsRecorded, failCtx)
}

func extractETagsFromWriteResultsWithSteps(results []StepWriteResult, steps []MergeStep) map[string]string {
	if len(results) == 0 {
		return nil
	}
	stepByIdx := make(map[int]MergeStep, len(steps))
	for _, st := range steps {
		stepByIdx[st.Index] = st
	}
	etags := make(map[string]string, len(results)*2)
	for _, r := range results {
		etag := strings.TrimSpace(r.ActualETag)
		if etag == "" || strings.TrimSpace(r.Method) != "" {
			continue
		}
		if st, ok := stepByIdx[r.StepIndex]; ok {
			st.Path, st.ObjectKey = cmp.Or(st.Path, r.Path), cmp.Or(st.ObjectKey, r.ObjectKey)
			recordStepETagEntries(etags, st, etag)
			continue
		}
		if normPath := normalizePRPath(r.Path); normPath != "" {
			etags[normPath] = etag
			if clsName, part, ok := parseClassPartSuffix(normPath); ok {
				etags[CanonicalObjectKey("CLASS", clsName)+classPartKeyMarker+part] = etag
				continue
			}
		}
		if !r.IsClassPart && strings.TrimSpace(r.ObjectKey) != "" {
			etags[strings.TrimSpace(r.ObjectKey)] = etag
		}
	}
	if len(etags) == 0 {
		return nil
	}
	return etags
}

func mergeETagMaps(base, overlay map[string]string) map[string]string {
	var out map[string]string
	mergeTrimmedMap(&out, base)
	mergeTrimmedMap(&out, overlay)
	return out
}

func (r *MergeRunner) enterCheckpointPending(ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, guard ExecutionGuard, transport, grantID string, mergedBy SapPrActor, writeResults []StepWriteResult, updatedETags map[string]string, completedSteps, totalSteps int, stepStates []string, steps []MergeStep, verifiedNoOp bool, stepCTS map[int]CTSEvidence, stepStatuses []ReconcileStepStatus, errCode string, ckptErr error) error {
	_, err := r.enterCheckpointPendingCommon(ctx, jc, pr, guard, transport, grantID, mergedBy, writeResults, updatedETags, completedSteps, totalSteps, stepStates, steps, verifiedNoOp, stepCTS, stepStatuses, errCode, ckptErr, false)
	return err
}

func (r *MergeRunner) enterCheckpointPendingCommon(
	ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, guard ExecutionGuard, transport, grantID string,
	mergedBy SapPrActor, writeResults []StepWriteResult, updatedETags map[string]string, completedSteps, totalSteps int,
	stepStates []string, steps []MergeStep, verifiedNoOp bool, stepCTS map[int]CTSEvidence, stepStatuses []ReconcileStepStatus,
	errCode string, ckptErr error, syncMode bool,
) (*SapPullRequest, error) {
	var prior *PendingCheckpoint
	if pr != nil && pr.PendingCheckpoint != nil && (pr.PendingCheckpoint.CommitOID == "" || pr.PendingCheckpoint.CommitOID == pr.HeadCommitOID) {
		prior = pr.PendingCheckpoint
	}
	if !syncMode && (prior == nil || len(steps) > 0) {
		if ctsErrCode, ctsReasons, ctsDrifted, ctsStatuses, ctsMissing := verifyStepsCTSEvidence(steps, verifiedNoOp, transport, stepCTS); ctsErrCode != "" {
			return nil, r.failCTSConfirmation(ctx, jc, pr, guard, transport, grantID, mergedBy, completedSteps, totalSteps, stepStates, ctsErrCode, ctsReasons, ctsDrifted, ctsStatuses, ctsMissing)
		}
	}
	now, jobID, errCode, errMsg := r.clock().UTC().Format(time.RFC3339Nano), "", firstNonEmpty(errCode, ErrCodeCheckpointUpdateFailed), ""
	if jc != nil {
		jobID = jc.JobID()
	}
	if ckptErr != nil {
		errMsg = ckptErr.Error()
	}
	priorConfirmedAt, priorTR, attempts, pushReported, pushReportID, mergedActor := "", "", 1, false, "", mergedBy
	var priorETags map[string]string
	if prior != nil {
		priorConfirmedAt, priorTR, attempts, pushReported, pushReportID, priorETags = prior.ConfirmedAt, prior.Transport, prior.Attempts+1, prior.PushReported, strings.TrimSpace(prior.PushReportID), prior.UpdatedETags
		if mergedActor.ID == "" && mergedActor.Name == "" && prior.MergedBy != nil {
			mergedActor = *prior.MergedBy
		}
		if len(writeResults) == 0 {
			writeResults = prior.WriteResults
		}
		if len(stepCTS) == 0 {
			stepCTS = prior.StepCTS
		}
		if len(stepStatuses) == 0 {
			stepStatuses = prior.StepStatuses
		}
		if len(stepStates) == 0 {
			stepStates = prior.StepStates
		}
		completedSteps, totalSteps, verifiedNoOp = cmp.Or(completedSteps, prior.CompletedSteps), cmp.Or(totalSteps, prior.TotalSteps), verifiedNoOp || prior.VerifiedNoOp
	}
	confirmedAt, effectiveTR := firstNonEmpty(pr.SapConfirmedAt, priorConfirmedAt, now), firstNonEmpty(transport, priorTR, pr.ResolvedTransport)
	mergedResults, mergedCTS, mergedStatuses, mergedStates := cloneStepWriteResults(writeResults), cloneStepCTSMap(stepCTS), cloneReconcileStepStatuses(stepStatuses), slices.Clone(stepStates)
	pending := &PendingCheckpoint{
		CommitOID: pr.HeadCommitOID, Transport: effectiveTR, ConfirmedAt: confirmedAt, MergedBy: &mergedActor,
		CompletedSteps: completedSteps, TotalSteps: totalSteps, StepStates: mergedStates, VerifiedNoOp: verifiedNoOp,
		WriteResults: mergedResults, UpdatedETags: mergeETagMaps(mergeETagMaps(priorETags, extractETagsFromWriteResultsWithSteps(mergedResults, steps)), updatedETags),
		StepCTS: mergedCTS, StepStatuses: mergedStatuses, PushReported: pushReported, PushReportID: pushReportID,
		Attempts: attempts, LastAttemptAt: now, LastErrorCode: errCode, LastError: errMsg,
	}
	summaryMsg := fmt.Sprintf("Запись PR#%d подтверждена в SAP, но не удалось обновить локальную контрольную точку (%s): %s.", pr.Number, errCode, errMsg)
	opts := TransitionOptions{
		Guard: &guard, ResolvedTransport: effectiveTR, MergedBy: &mergedActor, SapConfirmedAt: confirmedAt,
		PendingCheckpoint: pending, ClearActiveJob: true, ClearRecoveryBlock: true, RevokeGrantReason: "sap_confirmed_checkpoint_pending",
		Reconcile: buildCheckpointPendingReconcile(pr, pending, errCode, errMsg, summaryMsg, now, true),
	}
	var cpPR *SapPullRequest
	var tErr error
	if syncMode {
		opts.AcquireExecutionEpoch, opts.AttemptMode, opts.AttemptOutcome, opts.AttemptActor = true, AttemptModeAcceptSapState, AttemptOutcomeCheckpointPending, mergedActor
		cpPR, _, tErr = r.mgr.TransitionState(ctx, pr.ID, StateCheckpointPending, opts)
	} else {
		opts.RevokeGrantIfID, opts.SkipGrantRevoke = grantID, grantID == ""
		opts.MergeJob = newPRMergeJob(pr, jobID, jobs.StateFailed, "checkpoint_pending", summaryMsg, completedSteps, totalSteps, 0, 0, 0, effectiveTR, "", now, errCode, errMsg, pushReportID)
		opts.MergeJob.CreatedTransport, opts.MergeJob.PendingTransportCreate = effectiveTR, false
		cpPR, _, tErr = r.transitionStateCompletingJob(ctx, jc, pr.ID, StateCheckpointPending, opts, jobs.JobOutcome{State: jobs.StateFailed, Phase: "checkpoint_pending", Label: summaryMsg, CreatedTRKORR: effectiveTR, ErrorCode: errCode, ErrorMessage: errMsg})
	}
	if tErr != nil {
		if syncMode {
			return nil, tErr
		}
		return nil, transitionJobError(tErr, ckptErr, fmt.Sprintf("%s; failed to transition PR to checkpoint_pending: %v", errMsg, tErr))
	}
	reportID := pushReportID
	if cpPR != nil && !pushReported {
		objects := buildMergePushOutcomeObjects(steps, mergedStates, "")
		if len(mergedStatuses) > 0 {
			objects = buildReconcilePushOutcomeObjects(mergedStatuses)
		}
		if deliveredID := r.reportMergeOutcome(ctx, cpPR, jobID, grantID, cpPR.ResolvedTransport, PushOutcomeCompleted, "", objects); deliveredID != "" {
			reportID = deliveredID
			if markedPR, mErr := r.mgr.recordPushReportID(ctx, cpPR.ID, jobID, reportID, true); mErr != nil {
				if syncMode {
					return cpPR, errors.Join(NewDomainError(errCode, errMsg, map[string]any{"prId": cpPR.ID, "state": StateCheckpointPending, "sapConfirmed": true, "checkpointPending": true}), mErr)
				}
				return nil, jobs.NewJobError(errCode, fmt.Sprintf("%s; failed to persist pushReported marker: %v", errMsg, mErr), errors.Join(ckptErr, mErr))
			} else if markedPR != nil {
				cpPR = markedPR
			}
		}
	}
	meta := map[string]any{"sapConfirmed": true, "checkpointPending": true, "attempts": attempts}
	if !syncMode {
		meta["jobId"] = jobID
	}
	r.recordAudit(ctx, pr, "sap_pr_checkpoint_update_failed", effectiveTR, grantID, mergedActor, "checkpoint_pending", errCode, errMsg, auditMetadataWithReportID(meta, reportID))
	if cpPR != nil {
		r.backend.EmitPrChanged(cpPR)
	}
	if syncMode {
		return cpPR, NewDomainFailure(errCode, "checkpoint", failure.EffectConfirmed, failure.RetryAfterUserAction, errMsg, map[string]any{"prId": pr.ID, "state": StateCheckpointPending, "sapConfirmed": true, "checkpointPending": true, "attempts": attempts}, ckptErr)
	}
	return nil, jobs.NewJobFailure(errCode, "checkpoint", failure.EffectConfirmed, failure.RetryAfterUserAction, errMsg, ckptErr)
}

func verifyStepsCTSEvidence(steps []MergeStep, verifiedNoOp bool, expectedTransport string, stepCTS map[int]CTSEvidence) (string, []string, []string, []ReconcileStepStatus, int) {
	if len(steps) == 0 {
		if verifiedNoOp {
			return "", nil, nil, nil, 0
		}
		return ErrCodeCTSUnknown, []string{"empty_merge_plan_unverified"}, nil, nil, 0
	}
	inStatuses := make([]StepReconcileStatus, len(steps))
	for i, st := range steps {
		id := IdentityOf(st)
		id.Index = i
		ev := CTSEvidence{Outcome: CTSUnknown, Transport: strings.ToUpper(strings.TrimSpace(expectedTransport)), Reason: "cts_not_verified"}
		if got, ok := stepCTS[i]; ok {
			ev = got.Normalized()
		}
		inStatuses[i] = StepReconcileStatus{StepIndex: i, Identity: id, ObjectKey: st.ObjectKey, Path: normalizePRPath(st.Path), Outcome: ReconcileConfirmedApplied, CTS: &ev, InE071: ev.Outcome == CTSConfirmed}
	}
	s := SummarizeReconcileEvidence(ReconcileEvidenceInput{ExpectedSteps: len(steps), ExpectedTransport: expectedTransport, VerifiedNoOp: verifiedNoOp, Statuses: inStatuses})
	if !s.ExplicitCTSBlocked {
		return "", nil, nil, s.StepStatuses, 0
	}
	reasons := make([]string, 0, len(s.ConflictReasons)+len(s.UnknownReasons))
	for i := range s.StepStatuses {
		st := &s.StepStatuses[i]
		cts := st.EffectiveCTS()
		op, method := "", ""
		if st.Identity != nil {
			op, method = st.Identity.Operation, st.Identity.Method
		}
		if !cts.IsSatisfiedForStep(op, expectedTransport) {
			lbl := firstNonEmpty(st.ObjectKey, st.Path, fmt.Sprintf("step#%d", i))
			if method != "" {
				lbl += "#" + method
			}
			st.Reason = formatCTSDiagnosticReason(lbl, cts, expectedTransport)
			reasons = append(reasons, st.Reason)
		}
	}
	code := ErrCodeCTSUnknown
	if s.CTSMissingSteps > 0 {
		code = ErrCodeCTSMissing
	}
	return code, reasons, s.DriftedObjects, s.StepStatuses, s.CTSMissingSteps
}

func (r *MergeRunner) failCTSConfirmation(ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, guard ExecutionGuard, transport, grantID string, actor SapPrActor, completedSteps, totalSteps int, stepStates []string, errCode string, reasons, drifted []string, statuses []ReconcileStepStatus, missingCount int) error {
	now, conflictReason, jobID := r.clock().UTC().Format(time.RFC3339Nano), strings.Join(reasons, "; "), ""
	if jc != nil {
		jobID = jc.JobID()
	}
	summaryMsg := fmt.Sprintf("Завершение публикации PR#%d заблокировано: не подтверждено включение в транспорт CTS (%s).", pr.Number, conflictReason)
	details := map[string]any{"transport": transport, "driftedObjects": drifted, "conflictReason": conflictReason, "ctsMissing": missingCount, "ctsUnknown": max(0, len(reasons)-missingCount)}
	mj := newPRMergeJob(pr, jobID, jobs.StateFailed, "failed", summaryMsg, completedSteps, totalSteps, 0, 0, 0, transport, "", now, errCode, summaryMsg, "")
	mj.CreatedTransport, mj.PendingTransportCreate = transport, false
	updatedPR, _, tErr := r.transitionStateCompletingJob(ctx, jc, pr.ID, StateNeedsAttention, TransitionOptions{
		Guard: &guard, ResolvedTransport: transport, ClearPendingCheckpoint: true, ClearActiveJob: true,
		RevokeGrantIfID: grantID, SkipGrantRevoke: grantID == "", RevokeGrantReason: "cts_confirmation_required:" + errCode, MergeJob: mj,
		Reconcile: &ReconcileReport{Outcome: "needs_attention", CheckedAt: now, CommitOID: pr.HeadCommitOID, RecordedSteps: completedSteps, RemainingSteps: max(0, totalSteps-completedSteps), UnknownSteps: max(0, len(reasons)-missingCount), ConflictReason: conflictReason, DriftedObjects: drifted, StepStatuses: statuses, Summary: summaryMsg, Details: details},
	}, jobs.JobOutcome{State: jobs.StateFailed, Phase: "failed", Label: summaryMsg, CreatedTRKORR: transport, ErrorCode: errCode, ErrorMessage: summaryMsg})
	if tErr != nil {
		return transitionJobError(tErr, nil, fmt.Sprintf("%s (CTS error: %s)", tErr.Error(), summaryMsg))
	}
	var reportID string
	if updatedPR != nil {
		reportID = r.reportMergeOutcome(ctx, updatedPR, jobID, grantID, transport, PushOutcomePartial, summaryMsg, buildReconcilePushOutcomeObjects(statuses))
		r.backend.EmitPrChanged(updatedPR)
	}
	r.recordAudit(ctx, pr, "sap_pr_merge", transport, grantID, actor, "needs_attention", errCode, summaryMsg, auditMetadataWithReportID(map[string]any{"jobId": jobID, "completedSteps": completedSteps, "totalSteps": totalSteps, "stepStates": stepStates, "driftedObjects": drifted, "conflictReason": conflictReason}, reportID))
	ctsEff := failure.EffectUnknown
	if errCode == ErrCodeCTSMissing {
		ctsEff = failure.EffectPartial
	}
	return jobs.NewJobFailure(errCode, "cts", ctsEff, failure.RetryAfterUserAction, summaryMsg, NewDomainFailure(errCode, "cts", ctsEff, failure.RetryAfterUserAction, summaryMsg, details))
}

func (r *MergeRunner) finalizeMergedPR(ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, guard ExecutionGuard, transport, grantID string, mergedBy SapPrActor, updatedETags map[string]string, completedSteps, totalSteps int, stepStates []string, steps []MergeStep, verifiedNoOp bool, stepCTS map[int]CTSEvidence, reconcile *ReconcileReport) error {
	if ctsErrCode, ctsReasons, ctsDrifted, ctsStatuses, ctsMissing := verifyStepsCTSEvidence(steps, verifiedNoOp, transport, stepCTS); ctsErrCode != "" {
		return r.failCTSConfirmation(ctx, jc, pr, guard, transport, grantID, mergedBy, completedSteps, totalSteps, stepStates, ctsErrCode, ctsReasons, ctsDrifted, ctsStatuses, ctsMissing)
	}
	var mergeEffects []fsm.OutboxEffect
	if len(steps) > 0 {
		jobID, fsmSteps := firstNonEmpty(guard.JobID, pr.ActiveJobID, "merge-job"), make([]fsm.StepSnapshot, len(steps))
		for i, st := range steps {
			id, cts, ds := IdentityOf(st), stepCTS[i].Normalized(), fsm.DispatchCompleted
			if i == len(steps)-1 {
				ds = fsm.DispatchDispatched
			}
			fsmSteps[i] = fsm.StepSnapshot{Index: st.Index, Operation: id.Operation, ObjectKey: st.ObjectKey, Path: normalizePRPath(st.Path), Verifiable: !IsUnverifiableMutation(id.Operation), DispatchState: ds, ReconcileOutcome: fsm.ReconcileConfirmedApplied, CTSOutcome: fsm.CTSOutcome(cts.Outcome), CTSTransport: cts.Transport, CTSPackage: cts.Package}
		}
		snap := pr.fsmSnapshot("", false, nil, 0, 0)
		snap.State, snap.ExecutionEpoch, snap.ActiveJobID, snap.HasPendingTransportCreate, snap.Steps, snap.ResolvedTransport = fsm.StateMerging, guard.Epoch, jobID, false, fsmSteps, firstNonEmpty(transport, pr.ResolvedTransport)
		lastIdx := len(steps) - 1
		lastCTS := stepCTS[lastIdx].Normalized()
		if dec, fErr := fsm.Decide(snap, fsm.StepExecutionEvent{ExecutionEpoch: snap.ExecutionEpoch, JobID: jobID, StepIndex: steps[lastIdx].Index, Kind: fsm.StepEventCompleted, CTSOutcome: fsm.CTSOutcome(lastCTS.Outcome), CTSTransport: lastCTS.Transport, CTSPackage: lastCTS.Package, At: r.clock().UTC()}); fErr == nil {
			if dec.NextState != fsm.StateMerged {
				errCode := ErrCodeCTSUnknown
				if dec.RecoveryBlock != nil && dec.RecoveryBlock.ErrorCode != "" {
					errCode = dec.RecoveryBlock.ErrorCode
				}
				return r.failCTSConfirmation(ctx, jc, pr, guard, transport, grantID, mergedBy, completedSteps, totalSteps, stepStates, errCode, []string{errCode}, nil, nil, 0)
			}
			mergeEffects = dec.Effects
		}
	}
	now, jobID := r.clock().UTC().Format(time.RFC3339Nano), ""
	if jc != nil {
		jobID = jc.JobID()
	}
	sapConfirmedAt, alreadyPushReported, priorPushReportID := strings.TrimSpace(pr.SapConfirmedAt), false, ""
	if pr.PendingCheckpoint != nil {
		sapConfirmedAt, alreadyPushReported, priorPushReportID = firstNonEmpty(sapConfirmedAt, pr.PendingCheckpoint.ConfirmedAt), pr.PendingCheckpoint.PushReported, strings.TrimSpace(pr.PendingCheckpoint.PushReportID)
	}
	sapConfirmedAt = firstNonEmpty(sapConfirmedAt, now)
	mergedETags, finalReceipts, finalAttemptID := cloneStringMap(updatedETags), make([]MutationReceiptRecord, 0, len(steps)), publicationAttemptID(pr.ID, guard.Epoch, jobID)
	for i, st := range steps {
		var ctsPtr *CTSEvidence
		if ev, ok := stepCTS[i]; ok {
			cp := ev.Normalized()
			ctsPtr = &cp
		}
		rec := receiptFromMergeStep(finalAttemptID, pr, st, st.ExpectedETag, DispatchStateCompleted, ReceiptOutcomeConfirmedApplied, nil, ctsPtr, "", "", now)
		rec.ReadbackVerified = true
		if etag := lookupStepETagFromMap(st, mergedETags); etag != "" {
			rec.ActualETag = etag
			if mergedETags == nil {
				mergedETags = make(map[string]string, len(steps)*2)
			}
			recordStepETagEntries(mergedETags, st, etag)
		}
		finalReceipts = append(finalReceipts, rec)
	}
	doneLabel := fmt.Sprintf("PR#%d записан в SAP", pr.Number)
	mj := newPRMergeJob(pr, jobID, jobs.StateSucceeded, "completed", doneLabel, completedSteps, totalSteps, 100, 0, 0, transport, "", now, "", "", priorPushReportID)
	mj.CreatedTransport, mj.PendingTransportCreate = transport, false
	mergedPR, affectedChildren, err := r.transitionStateCompletingJob(ctx, jc, pr.ID, StateMerged, TransitionOptions{
		Guard: &guard, ResolvedTransport: transport, MergedBy: &mergedBy, SapConfirmedAt: sapConfirmedAt,
		ClearPendingCheckpoint: true, ClearActiveJob: true, RevokeGrantIfID: grantID, SkipGrantRevoke: grantID == "",
		RevokeGrantReason: "merge_completed", UpdatedChildETags: mergedETags, Reconcile: reconcile,
		AttemptActor: mergedBy, ReceiptUpdates: finalReceipts, MergeJob: mj, OutboxEffects: mergeEffects,
	}, jobs.JobOutcome{State: jobs.StateSucceeded, Phase: "completed", Label: doneLabel, CreatedTRKORR: transport})
	if err != nil {
		if IsStaleExecutionError(err) {
			return jobs.NewJobError(ErrCodeStaleExecution, err.Error(), err)
		}
		return jobs.NewJobError("PR_FINALIZE_FAILED", err.Error(), err)
	}
	r.notifyMergedPR(ctx, mergedPR, affectedChildren, jobID, grantID, mergedBy, "sap_pr_merge", priorPushReportID, alreadyPushReported, buildMergePushOutcomeObjects(steps, stepStates, ""), map[string]any{"jobId": jobID, "completedSteps": completedSteps, "totalSteps": totalSteps, "stepStates": stepStates})
	return nil
}

func hasPendingCreateTransportTask(steps []MergeStep, skipSteps map[int]bool, targetTR string) bool {
	targetTR = strings.ToUpper(strings.TrimSpace(targetTR))
	return targetTR != "" && slices.ContainsFunc(steps, func(st MergeStep) bool { return !skipSteps[st.Index] && stepCreatesTransportTask(st, targetTR) })
}

func stepCreatesTransportTask(step MergeStep, targetTR string) bool {
	opName, argMap := parseStepOpAndArgs(step.Raw)
	if opName != "sap_create_transport_task" {
		return false
	}
	stepTR := strings.ToUpper(strings.TrimSpace(strFromAnyMap(argMap, "transport")))
	return stepTR == "" || strings.EqualFold(stepTR, targetTR)
}

func (r *MergeRunner) validateExecutionGrant(ctx context.Context, prID string, guard ExecutionGuard, expectedGrantID, phaseLabel string) (*MergeApprovalGrant, *SapPullRequest, error) {
	activeGrant, latestPR, gErr := r.mgr.ValidateApprovalGrant(ctx, prID)
	if latestPR != nil {
		if vErr := guard.Validate(latestPR); vErr != nil {
			return nil, latestPR, vErr
		}
	}
	if gErr != nil {
		return nil, latestPR, gErr
	}
	if wantID := strings.TrimSpace(expectedGrantID); wantID == "" || activeGrant.ID != wantID {
		return nil, latestPR, NewDomainError(ErrCodeGrantInvalid, fmt.Sprintf("approval grant changed during %s for PR#%d (expected %s, actual %s)", phaseLabel, latestPR.Number, wantID, activeGrant.ID), map[string]any{"prId": latestPR.ID, "expectedGrantId": wantID, "actualGrantId": activeGrant.ID, "reason": "grant_id_mismatch"})
	}
	if strings.TrimSpace(activeGrant.EffectiveTargetDigest) == "" {
		return nil, latestPR, NewDomainError(ErrCodeGrantInvalid, fmt.Sprintf("approval grant for PR#%d is missing effectiveTargetDigest", latestPR.Number), map[string]any{"prId": latestPR.ID, "grantId": activeGrant.ID, "reason": "missing_effective_target_digest"})
	}
	return activeGrant, latestPR, nil
}

func (r *MergeRunner) resolveExistingTransportCandidate(ctx context.Context, pr *SapPullRequest) string {
	if tr := strings.TrimSpace(pr.ResolvedTransport); tr != "" {
		return tr
	}
	switch req := strings.TrimSpace(pr.RequestedTransport); req {
	case "", NewTransportSentinel:
		return ""
	case InheritParentTransport:
		if pr.DependsOn != "" {
			if parent, err := r.mgr.Get(ctx, pr.DependsOn); err == nil && parent != nil {
				return strings.TrimSpace(parent.ResolvedTransport)
			}
		}
		return ""
	default:
		return req
	}
}

func (r *MergeRunner) resolveOrCreateTransport(ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, guard ExecutionGuard, phase *jobs.PhaseHandle) (string, error) {
	if tr := strings.TrimSpace(pr.ResolvedTransport); tr != "" {
		if isTransportCreatedByPublication(pr, tr) {
			jc.SetCreatedTransport(tr)
		}
		return tr, nil
	}
	switch req := strings.TrimSpace(pr.RequestedTransport); req {
	case "":
		return "", nil
	case InheritParentTransport:
		if pr.DependsOn == "" {
			return "", NewDomainError(ErrCodeInvalidState, "cannot inherit parent transport without dependsOn", nil)
		}
		parent, err := r.mgr.Get(ctx, pr.DependsOn)
		if err != nil {
			return "", err
		}
		inherited := strings.TrimSpace(parent.ResolvedTransport)
		if inherited == "" {
			return "", NewDomainError(ErrCodeInvalidState, fmt.Sprintf("parent PR#%d has no resolved transport to inherit", parent.Number), nil)
		}
		if _, err := r.persistResolvedTransportAtomic(ctx, jc, pr.ID, guard, inherited); err != nil {
			return "", err
		}
		pr.ResolvedTransport = inherited
		return inherited, nil
	case NewTransportSentinel:
		if hasUncertainTransportCreate(pr) {
			return "", newTransportCreateUnknownError(pr, fmt.Sprintf("Нельзя повторно создать транспорт для PR#%d: исход предыдущей попытки не подтверждён. Проверьте запросы в SAP (SE09/SE10).", pr.Number))
		}
		desc := firstNonEmpty(pr.TransportDescription, pr.Title, fmt.Sprintf("SAP PR #%d", pr.Number))
		syncTR := func(src *SapPullRequest) {
			pr.PendingTransportCreate, pr.TransportCreateAttemptedAt = src.PendingTransportCreate, src.TransportCreateAttemptedAt
			if src.LastMergeJob != nil {
				cp := *src.LastMergeJob
				pr.LastMergeJob = &cp
			}
		}
		attemptPR, bErr := r.mgr.setTransportCreateAttemptGuarded(ctx, pr.ID, guard, true, r.clock().UTC().Format(time.RFC3339Nano))
		if bErr != nil {
			return "", bErr
		}
		syncTR(attemptPR)
		phase.AddHTTPCalls(1)
		createdTR, err := r.backend.CreateTransport(ctx, jc, pr, desc)
		recUncertain := func(code, msg string) error {
			return r.mgr.RecordMutationReceiptsGuarded(ctx, pr.ID, guard, MutationReceiptRecord{StepIndex: TransportCreateStepIndex, Operation: "sap_create_transport", Verifiable: true, DispatchState: DispatchStateUncertain, ReconcileOutcome: ReceiptOutcomeUnknown, HTTPCalls: 1, ErrorCode: code, ErrorMessage: msg, UpdatedAt: r.clock().UTC().Format(time.RFC3339Nano)})
		}
		if err != nil {
			if isProvenPreDispatchTransportCreateError(err) {
				if clearedPR, clrErr := r.mgr.setTransportCreateAttemptGuarded(ctx, pr.ID, guard, false, ""); clrErr != nil {
					return "", errors.Join(err, clrErr)
				} else {
					syncTR(clearedPR)
				}
			} else if rErr := recUncertain(ClassifyMergeError(err).Code, err.Error()); rErr != nil {
				return "", errors.Join(err, rErr)
			}
			return "", err
		}
		if createdTR = strings.TrimSpace(createdTR); createdTR == "" {
			emptyErr := NewDomainError("OPERATION_UNRESOLVED", "sap_create_transport returned empty TRKORR", map[string]any{"prId": pr.ID, "pendingTransportCreate": true, "transportCreateAttemptedAt": pr.TransportCreateAttemptedAt, "reason": conflictReasonTransportCreateOutcomeUnk})
			if rErr := recUncertain("OPERATION_UNRESOLVED", emptyErr.Message); rErr != nil {
				return "", errors.Join(emptyErr, rErr)
			}
			return "", emptyErr
		}
		trSnap := pr.fsmSnapshot("", false, nil, 0, 0)
		trSnap.State, trSnap.ExecutionEpoch, trSnap.ActiveJobID = fsm.StateMerging, guard.Epoch, firstNonEmpty(guard.JobID, pr.ActiveJobID)
		if dec, dErr := fsm.Decide(trSnap, fsm.TransportCreateResultEvent{ExecutionEpoch: trSnap.ExecutionEpoch, JobID: trSnap.ActiveJobID, Outcome: fsm.TransportCreateSucceeded, Transport: createdTR, At: r.clock().UTC()}); dErr != nil {
			return "", NewDomainError("OPERATION_UNRESOLVED", dErr.Error(), map[string]any{"prId": pr.ID, "transport": createdTR})
		} else if dec.NextTransport != "" {
			createdTR = dec.NextTransport
		}
		resolvedPR, err := r.persistResolvedTransportAtomic(ctx, jc, pr.ID, guard, createdTR)
		if err != nil {
			return "", err
		}
		pr.ResolvedTransport = createdTR
		syncTR(resolvedPR)
		return createdTR, nil
	default:
		if _, err := r.mgr.setResolvedTransport(ctx, pr.ID, &guard, req, nil); err != nil {
			return "", err
		}
		pr.ResolvedTransport = req
		return req, nil
	}
}

func (r *MergeRunner) hasFreshGreenChecks(pr *SapPullRequest) bool {
	if pr == nil || pr.HeadCommitOID == "" || len(pr.Checks) == 0 || len(pr.SyncedTargetFiles) > 0 {
		return false
	}
	now := r.clock().UTC()
	for _, c := range pr.Checks {
		if c.Kind != CheckKindSyntaxArch || c.CommitOID != pr.HeadCommitOID {
			continue
		}
		if c.Status != CheckStatusSuccess || c.Blocking {
			return false
		}
		ts, ok := parseRFC3339Any(c.UpdatedAt)
		return ok && now.Sub(ts) <= r.freshChecksTTL && now.Sub(ts) >= -time.Minute
	}
	return false
}

func (r *MergeRunner) postAtcBlocker(ctx context.Context, pr *SapPullRequest) (*SapPrPostAtcBlocker, error) {
	if r != nil && r.backend != nil {
		if b, ok := r.backend.(PostAtcBlockerBackend); ok {
			return b.PostAtcBlockerForPR(ctx, pr)
		}
	}
	if r == nil || r.mgr == nil {
		return nil, nil
	}
	return r.mgr.FindPostAtcBlockerForPR(ctx, pr)
}

func (r *MergeRunner) triggerPostPublishATC(ctx context.Context, pr *SapPullRequest) {
	if r != nil && r.backend != nil && pr != nil {
		if b, ok := r.backend.(PostPublishATCBackend); ok {
			b.TriggerPostPublishATC(ctx, pr)
		}
	}
}

func (r *MergeRunner) blobReader() func(context.Context, string) ([]byte, error) {
	if b, ok := r.backend.(CycleShellBackend); ok {
		return b.ReadPRBlob
	}
	if r.mgr != nil {
		return r.mgr.ReadBlob
	}
	return nil
}

func isPlaceholderETag(etag string) bool {
	return etag == "" || strings.EqualFold(etag, "new") || etag == "$PREVIOUS_STEP"
}

func (r *MergeRunner) isAllowedEmptyClassPartReadback404(ctx context.Context, pr *SapPullRequest, step MergeStep, rbErr error) bool {
	if !isTypedClassPartNotFoundError(rbErr) || !isClassPartMergeStep(step) {
		return false
	}
	opName, argMap := parseStepOpAndArgs(step.Raw)
	if opName != "" && opName != "sap_write_class_part" {
		return false
	}
	stepPath, partName := firstNonEmpty(step.Path, strFromAnyMap(argMap, "path")), strFromAnyMap(argMap, "part")
	if partName == "" && stepPath != "" {
		if _, p, ok := parseClassPartSuffix(stepPath); ok {
			partName = p
		}
	}
	if !slices.Contains([]string{"testclasses", "locals_def", "locals_imp", "macros"}, strings.ToLower(strings.TrimSpace(partName))) {
		return false
	}
	target, err := ResolveEffectiveTarget(ctx, EffectiveTargetRequest{PR: pr, Path: stepPath, InlineArgs: argMap, ReadBlob: r.blobReader()})
	return err == nil && target.Found && !slices.ContainsFunc(target.Lines, func(line string) bool {
		t := strings.TrimSpace(line)
		return t != "" && !strings.HasPrefix(line, "*") && !strings.HasPrefix(t, "\"")
	})
}

func isTypedClassPartNotFoundError(err error) bool {
	f, ok := failure.As(err)
	if !ok || f == nil {
		return false
	}
	if absent, has := f.Details["sapObjectAbsent"].(bool); !has || !absent {
		return false
	}
	if rawStatus, has := f.Details["status"]; has && intFromAnyLocal(rawStatus) != 404 {
		return false
	}
	return failure.IsNotFoundCode(f.Code)
}

func stepProgressPct(completed, total int) int {
	if total <= 0 {
		return 15
	}
	return 15 + (completed*70)/total
}

func formatSingleLockConflictSummary(objKey, tr, task, owner, text string) string {
	var b strings.Builder
	fmt.Fprintf(&b, "Объект %s заблокирован другим запросом (%s", objKey, tr)
	for _, kv := range [][2]string{{", задача ", task}, {", владелец ", owner}} {
		if kv[1] != "" {
			b.WriteString(kv[0] + kv[1])
		}
	}
	b.WriteByte(')')
	if text != "" {
		b.WriteString(": " + text)
	}
	return b.String() + ". Синхронизация и публикация заблокированы до освобождения чужой блокировки."
}

func formatLockConflictsSummary(conflicts []map[string]any) string {
	if len(conflicts) == 0 {
		return "Объект заблокирован в SAP."
	}
	if len(conflicts) == 1 {
		c := conflicts[0]
		objKey := firstNonEmpty(strFromAnyMap(c, "object"), strFromAnyMap(c, "objectKey"))
		if tr := strFromAnyMap(c, "transport"); tr != "" {
			return formatSingleLockConflictSummary(objKey, tr, strFromAnyMap(c, "task"), strFromAnyMap(c, "owner"), strFromAnyMap(c, "text"))
		}
		msg := fmt.Sprintf("Объект %s заблокирован в SAP (SM12)", objKey)
		if owner := strFromAnyMap(c, "owner"); owner != "" {
			msg += ", владелец " + owner
		}
		return msg + ". Синхронизация и публикация заблокированы до освобождения чужой блокировки."
	}
	var b strings.Builder
	fmt.Fprintf(&b, "Обнаружены блокировки на %d объектах:", len(conflicts))
	for _, c := range conflicts {
		objKey, tr, task, owner, text := firstNonEmpty(strFromAnyMap(c, "object"), strFromAnyMap(c, "objectKey")), strFromAnyMap(c, "transport"), strFromAnyMap(c, "task"), strFromAnyMap(c, "owner"), strFromAnyMap(c, "text")
		b.WriteString("\n- " + objKey)
		if tr != "" {
			fmt.Fprintf(&b, ": transport=%s", tr)
			for _, kv := range [][2]string{{", task=", task}, {", owner=", owner}} {
				if kv[1] != "" {
					b.WriteString(kv[0] + kv[1])
				}
			}
			if text != "" {
				fmt.Fprintf(&b, ", text=%q", text)
			}
		} else {
			b.WriteString(": SM12 lock")
			if owner != "" {
				b.WriteString(", owner=" + owner)
			}
		}
	}
	return b.String() + "\nСинхронизация и публикация заблокированы до освобождения чужих блокировок."
}

func DeduplicateLockConflicts(conflicts []map[string]any) []map[string]any {
	if len(conflicts) == 0 {
		return nil
	}
	seen, out := make(map[string]bool, len(conflicts)), make([]map[string]any, 0, len(conflicts))
	objOf := func(c map[string]any) string {
		return firstNonEmpty(strFromAnyMap(c, "object"), strFromAnyMap(c, "objectKey"))
	}
	for _, c := range conflicts {
		if c == nil {
			continue
		}
		key := strings.Join([]string{objOf(c), strFromAnyMap(c, "method"), strFromAnyMap(c, "part"), strFromAnyMap(c, "transport"), strFromAnyMap(c, "task"), strFromAnyMap(c, "owner"), strFromAnyMap(c, "kind")}, "|")
		if !seen[key] {
			seen[key], out = true, append(out, c)
		}
	}
	slices.SortFunc(out, func(a, b map[string]any) int {
		return cmp.Or(strings.Compare(objOf(a), objOf(b)), strings.Compare(strFromAnyMap(a, "method"), strFromAnyMap(b, "method")), strings.Compare(strFromAnyMap(a, "part"), strFromAnyMap(b, "part")), strings.Compare(strFromAnyMap(a, "transport"), strFromAnyMap(b, "transport")), strings.Compare(strFromAnyMap(a, "task"), strFromAnyMap(b, "task")))
	})
	return out
}

func BuildLockedObjectsDomainError(conflicts []map[string]any) *DomainError {
	sorted := DeduplicateLockConflicts(conflicts)
	details := map[string]any{"foreignLock": true, "lockedByOtherTransport": true, "blockedReason": CheckReasonForeignLock}
	if len(sorted) == 0 {
		return NewDomainFailure(ErrCodeLockedByOtherTransport, "preflight", failure.EffectNone, failure.RetryAfterUserAction, "Объект заблокирован в SAP.", details)
	}
	first := sorted[0]
	for _, k := range []string{"objectKey", "objectType", "objectName", "transport", "task", "owner", "text"} {
		details[k] = strFromAnyMap(first, k)
	}
	details["lockConflicts"] = sorted
	for src, dst := range map[string]string{"method": "method", "part": "part", "transport": "foreignTransport", "task": "foreignTask", "owner": "foreignOwner", "text": "foreignText"} {
		if v := strFromAnyMap(first, src); v != "" {
			details[dst] = v
		}
	}
	return NewDomainFailure(ErrCodeLockedByOtherTransport, "preflight", failure.EffectNone, failure.RetryAfterUserAction, formatLockConflictsSummary(sorted), details)
}

func (r *MergeRunner) executeCyclicShellPhase(
	ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, guard ExecutionGuard, grantID string,
	approvedBy SapPrActor, mode MergeStartMode, transport string, steps []MergeStep, cycleIndices []int,
	skipSteps map[int]bool, preflightResults []*StepPreflightResult, stepStates []string,
	mutationsRecorded, totalSteps, resumeAttempt, maxResumeAttempts int, addHTTPCalls func(int),
	hasScopeBackend bool, scopeBackend ScopeResolverBackend, latestETagByKey, preMainETagByKey map[string]string, cleanup func(),
) (*SapPullRequest, int, error) {
	readBlob := r.blobReader()
	textByIdx, sourceByIdx := make(map[int]string, len(cycleIndices)), make(map[int]string, len(cycleIndices))
	for _, ci := range cycleIndices {
		if ci < 0 || ci >= len(steps) {
			continue
		}
		st := steps[ci]
		_, args := parseStepOpAndArgs(st.Raw)
		if target, err := ResolveEffectiveTarget(ctx, EffectiveTargetRequest{PR: pr, Path: st.Path, InlineArgs: args, ReadBlob: readBlob}); err == nil && target.Found && target.Source != "" {
			sourceByIdx[ci], textByIdx[ci] = target.Source, target.Source
		} else {
			textByIdx[ci] = string(st.Raw)
		}
	}
	components := partitionCycleIndicesSCC(steps, cycleIndices, textByIdx)
	if len(components) == 0 {
		return pr, mutationsRecorded, nil
	}
	writeShell := func(ci int, st MergeStep, canonType, source, expectedETag string) (string, error) {
		shellStep, ok := makeShellMergeStep(st, canonType, source, expectedETag)
		if !ok {
			return "", nil
		}
		nextPR, gErr := r.verifyPreWriteGuards(ctx, pr, guard, grantID, mode, "shell_creation", hasScopeBackend, scopeBackend)
		if gErr != nil {
			stepStates[ci] = "failed"
			cleanup()
			if IsStaleExecutionError(gErr) {
				return "", jobs.NewJobError(ErrCodeStaleExecution, gErr.Error(), gErr)
			}
			return "", r.handleMergeFailure(ctx, jc, nextPR, guard, grantID, approvedBy, gErr, mutationsRecorded, totalSteps, stepStates, resumeAttempt, maxResumeAttempts)
		}
		pr = nextPR
		if st.ObjectKey != "" && !isPlaceholderETag(expectedETag) {
			if _, seen := preMainETagByKey[st.ObjectKey]; !seen {
				preMainETagByKey[st.ObjectKey] = expectedETag
			}
		}
		shellRes, sErr := r.backend.ExecuteStep(ctx, jc, pr, shellStep, transport, expectedETag, true)
		if sErr != nil {
			stepStates[ci] = "failed"
			cleanup()
			return "", r.handleMergeFailure(ctx, jc, pr, guard, grantID, approvedBy, sErr, mutationsRecorded, totalSteps, stepStates, resumeAttempt, maxResumeAttempts)
		}
		mutationsRecorded++
		if shellRes == nil {
			return "", nil
		}
		if shellRes.HTTPCalls > 0 && addHTTPCalls != nil {
			addHTTPCalls(shellRes.HTTPCalls)
		}
		if shellRes.ActualETag != "" && st.ObjectKey != "" {
			latestETagByKey[st.ObjectKey] = shellRes.ActualETag
		}
		return shellRes.ActualETag, nil
	}
	for _, comp := range components {
		eligible, classCount, active, cyclicInterfaces := true, 0, []int(nil), []string(nil)
		for _, ci := range comp {
			if ci < 0 || ci >= len(steps) {
				eligible = false
				break
			}
			ct, ok := isPrimaryCyclicWriteStep(steps[ci])
			if !ok {
				eligible = false
				break
			}
			if skipSteps[ci] {
				continue
			}
			active = append(active, ci)
			if ct == "INTERFACE" {
				cyclicInterfaces = append(cyclicInterfaces, strings.ToUpper(strings.TrimSpace(steps[ci].ObjectName)))
			} else if ct == "CLASS" {
				classCount++
			}
		}
		if !eligible {
			continue
		}
		if len(active) < 2 {
			if mode.IsResume() && len(active) == 1 {
				ci := active[0]
				if st := steps[ci]; strings.EqualFold(strings.TrimSpace(st.ExpectedETag), "new") && ci < len(preflightResults) && preflightResults[ci] != nil && preflightResults[ci].CurrentETag != "" && !strings.EqualFold(preflightResults[ci].CurrentETag, "new") && st.ObjectKey != "" && latestETagByKey[st.ObjectKey] == "" {
					latestETagByKey[st.ObjectKey] = preflightResults[ci].CurrentETag
				}
			}
			continue
		}
		members, shellReady := make([]cyclicShellMember, 0, len(active)), true
		for _, ci := range active {
			st := steps[ci]
			ct, _ := isPrimaryCyclicWriteStep(st)
			initialETag := st.ExpectedETag
			if ci < len(preflightResults) && preflightResults[ci] != nil {
				if preflightResults[ci].SyncedETag != "" {
					initialETag = preflightResults[ci].SyncedETag
				} else if initialETag == "" || (mode.IsResume() && strings.EqualFold(initialETag, "new") && preflightResults[ci].CurrentETag != "" && !strings.EqualFold(preflightResults[ci].CurrentETag, "new")) {
					initialETag = preflightResults[ci].CurrentETag
				}
			}
			if chained := latestETagByKey[st.ObjectKey]; chained != "" {
				initialETag = chained
			}
			isNew, emptyStub, defShell := strings.EqualFold(strings.TrimSpace(initialETag), "new"), "", ""
			if isNew {
				var ok bool
				if emptyStub, ok = abap.BuildEmptyObjectShell(ct, st.ObjectName); !ok {
					shellReady = false
					break
				}
			}
			if ct == "CLASS" {
				src := sourceByIdx[ci]
				var err error
				if strings.TrimSpace(src) == "" {
					shellReady = false
					break
				}
				if defShell, err = abap.BuildClassShell(src, abap.ClassShellOptions{StripInterfaces: cyclicInterfaces}); err != nil {
					shellReady = false
					break
				}
				if (len(cyclicInterfaces) > 0 && classCount == 1 && abap.SourceReferencesInterfaceStaticMember(defShell, cyclicInterfaces)) || (isNew && strings.TrimSpace(defShell) == strings.TrimSpace(emptyStub)) {
					defShell = ""
				}
			}
			members = append(members, cyclicShellMember{ci, st, ct, initialETag, emptyStub, defShell, isNew})
		}
		if !shellReady {
			continue
		}
		for _, pass := range []bool{true, false} {
			for i := range members {
				m := &members[i]
				src, etag := m.defShell, m.currentETag
				if pass {
					if !m.isNew || m.emptyStub == "" {
						continue
					}
					src, etag = m.emptyStub, "new"
				} else if src == "" {
					continue
				}
				if newETag, err := writeShell(m.stepIdx, m.step, m.canonType, src, etag); err != nil {
					return pr, mutationsRecorded, err
				} else {
					m.currentETag = newETag
				}
			}
		}
	}
	return pr, mutationsRecorded, nil
}

func makeShellMergeStep(st MergeStep, canonType, shellSource, expectedETag string) (MergeStep, bool) {
	if strings.TrimSpace(shellSource) == "" || (canonType != "INTERFACE" && canonType != "CLASS") {
		return MergeStep{}, false
	}
	_, args := parseStepOpAndArgs(st.Raw)
	shellArgs := map[string]any{"type": canonType, "name": st.ObjectName, "source": shellSource}
	if expectedETag != "" {
		shellArgs["expectedEtag"] = expectedETag
	}
	for _, k := range []string{"packageName", "description"} {
		if v := strFromAnyMap(args, k); v != "" {
			shellArgs[k] = v
		}
	}
	raw, err := json.Marshal(map[string]any{"tool": "sap_write_source", "args": shellArgs})
	if err != nil {
		return MergeStep{}, false
	}
	st.Path, st.ExpectedETag, st.Raw = "", expectedETag, raw
	return st, true
}

func (r *MergeRunner) extractMergePlan(ctx context.Context, pr *SapPullRequest) PlanExtractionResult {
	if b, ok := r.backend.(CycleShellBackend); ok {
		return ExtractMergePlanWithBlobs(pr, func(sha string) ([]byte, error) { return b.ReadPRBlob(ctx, sha) })
	}
	return ExtractMergePlanWithBlobs(pr, nil)
}
func (r *MergeRunner) extractSteps(ctx context.Context, pr *SapPullRequest) []MergeStep {
	return r.extractMergePlan(ctx, pr).Steps
}

// --- Thin delegation to unified plan.* compiler & helpers ---

var (
	normalizePRPath          = plan.NormalizePRPath
	parseClassPartSuffix     = plan.ParseClassPartSuffix
	parseStepOpAndArgs       = plan.ParseStepOpAndArgs
	isClassMethodMergeStep   = plan.IsClassMethodStep
	isClassPartMergeStep     = plan.IsClassPartStep
	stepClassPartETagKey     = plan.StepClassPartETagKey
	stepClassMethodETagKey   = plan.StepClassMethodETagKey
	lookupStepETagFromMap    = plan.LookupStepETag
	applyStepBaseETags       = plan.ApplyStepBaseETags
	mergeStepDedupKey        = plan.StepDedupKey
	defaultOpForType         = plan.DefaultOpForType
	isPrimaryCyclicWriteStep = plan.IsPrimaryCyclicWriteStep
	partitionCycleIndicesSCC = plan.PartitionCycleIndicesSCC
)

func stepMethodFromRaw(raw json.RawMessage, argMap map[string]any) string {
	return plan.StepFieldFromRaw(raw, argMap, "method")
}
func StepMethod(st MergeStep) string { return plan.StepMethod(st) }
func parseSingleRawStep(raw json.RawMessage, index int) MergeStep {
	st, _ := plan.ParseRawStepChecked(raw, index)
	return st
}
func inferObjectFromPRPath(relPath string) objectPathInfo {
	i := plan.InferObjectFromPath(relPath)
	return objectPathInfo{i.ObjectType, i.ObjectName, i.ObjectKey, i.Part}
}
func EffectivePRCommits(pr *SapPullRequest) []SapPrCommit { return effectivePRCommits(pr) }
func ExtractMergeSteps(pr *SapPullRequest) []MergeStep {
	steps, _ := ExtractMergeStepsWithBlobs(pr, nil)
	return steps
}
func ExtractMergeStepsWithBlobs(pr *SapPullRequest, readBlob func(string) ([]byte, error)) ([]MergeStep, []int) {
	res := ExtractMergePlanWithBlobs(pr, readBlob)
	return res.Steps, res.CycleIndices
}

func prToPlanInput(pr *SapPullRequest) plan.PRInput {
	if pr == nil {
		return plan.PRInput{}
	}
	commits := make([]plan.CommitInput, len(pr.Commits))
	for i, c := range pr.Commits {
		objs := make([]plan.ObjectRefInput, len(c.TouchedObjects))
		for j, o := range c.TouchedObjects {
			objs[j] = plan.ObjectRefInput{ObjectType: o.ObjectType, ObjectName: o.ObjectName, ObjectKey: o.ObjectKey, Methods: o.Methods, Paths: o.Paths}
		}
		commits[i] = plan.CommitInput{OID: c.OID, ParentOID: c.ParentOID, ContentHash: c.ContentHash, BeforeFiles: c.BeforeFiles, AfterFiles: c.AfterFiles, TouchedObjects: objs, Steps: c.Steps, ReplaceSteps: c.ReplaceSteps}
	}
	return plan.PRInput{ID: pr.ID, ProfileID: pr.ProfileID, BaseEnv: pr.BaseEnv, HeadCommitOID: pr.HeadCommitOID, DependsOn: pr.DependsOn, RequestedTransport: pr.RequestedTransport, ResolvedTransport: pr.ResolvedTransport, TransportDescription: pr.TransportDescription, BaseBaseline: pr.BaseBaseline, SyncedTargetFiles: pr.SyncedTargetFiles, StepBaseETags: pr.StepBaseETags, Commits: commits}
}

func effectivePRCommits(pr *SapPullRequest) []SapPrCommit {
	if pr == nil || len(pr.Commits) == 0 {
		return nil
	}
	idxs := plan.EffectiveCommitIndices(prToPlanInput(pr).Commits, pr.HeadCommitOID)
	out := make([]SapPrCommit, len(idxs))
	for i, idx := range idxs {
		out[i] = pr.Commits[idx]
	}
	return out
}

func extractCommitStepsDetailed(c *SapPrCommit) ([]MergeStep, error) {
	if c == nil {
		return nil, nil
	}
	objs := make([]plan.ObjectRefInput, len(c.TouchedObjects))
	for i, o := range c.TouchedObjects {
		objs[i] = plan.ObjectRefInput{ObjectType: o.ObjectType, ObjectName: o.ObjectName, ObjectKey: o.ObjectKey, Methods: o.Methods, Paths: o.Paths}
	}
	return plan.ExtractCommitRawSteps(plan.CommitInput{OID: c.OID, TouchedObjects: objs, Steps: c.Steps})
}

func recordStepETagEntries(dst map[string]string, st MergeStep, actualETag string) {
	etag := strings.TrimSpace(actualETag)
	if dst == nil || etag == "" || isPlaceholderETag(etag) {
		return
	}
	if isClassMethodMergeStep(st) {
		if mk := stepClassMethodETagKey(st); mk != "" {
			dst[mk] = etag
		}
		return
	}
	if normPath := normalizePRPath(st.Path); normPath != "" {
		dst[normPath] = etag
	}
	if isClassPartMergeStep(st) {
		if pk := stepClassPartETagKey(st); pk != "" {
			dst[pk] = etag
		}
		return
	}
	if objKey := firstNonEmpty(st.ObjectKey, CanonicalObjectKey(st.ObjectType, st.ObjectName)); objKey != "" {
		dst[objKey] = etag
	}
}

func aggregatePRMergeStepsDetailed(pr *SapPullRequest) ([]MergeStep, *SapPrCommit, bool, error) {
	if pr == nil {
		return nil, nil, false, NewDomainError(ErrCodeMergeIncomplete, "pull request is nil", nil)
	}
	rawSteps, headIn, dropped, err := plan.AggregatePRSteps(prToPlanInput(pr))
	if err != nil {
		return nil, pr.HeadCommit(), false, NewDomainError(ErrCodeMergeIncomplete, err.Error(), nil)
	}
	var head *SapPrCommit
	if headIn != nil {
		for i := len(pr.Commits) - 1; i >= 0; i-- {
			if pr.Commits[i].OID == headIn.OID {
				head = &pr.Commits[i]
				break
			}
		}
	}
	return rawSteps, cmp.Or(head, pr.HeadCommit()), dropped, nil
}

func VerifyMergePlanCompleteness(pr *SapPullRequest, steps []MergeStep) []MergeCompletenessIssue {
	if pr == nil {
		return nil
	}
	return plan.VerifyPRCompleteness(prToPlanInput(pr), steps)
}

func verifyMergeExecutionCompleteness(pr *SapPullRequest, steps []MergeStep, skipSteps map[int]bool, writeResults []StepWriteResult) []MergeCompletenessIssue {
	issues, byIdx := VerifyMergePlanCompleteness(pr, steps), make(map[int]StepWriteResult, len(writeResults))
	for _, wr := range writeResults {
		byIdx[wr.StepIndex] = wr
	}
	for _, st := range steps {
		if skipSteps[st.Index] {
			continue
		}
		label := firstNonEmpty(st.ObjectKey, st.Path, fmt.Sprintf("step#%d", st.Index))
		if wr, ok := byIdx[st.Index]; !ok {
			issues = append(issues, MergeCompletenessIssue{ObjectKey: st.ObjectKey, Path: st.Path, Status: "unconfirmed", Reason: "write_not_confirmed", Message: fmt.Sprintf("%s: write was not confirmed by SAP", label)})
		} else if !wr.NormalizedReadback && len(wr.ReadbackLines) == 0 {
			issues = append(issues, MergeCompletenessIssue{ObjectKey: st.ObjectKey, Path: st.Path, Status: "unconfirmed", Reason: "readback_not_confirmed", Message: fmt.Sprintf("%s: readback verification was not confirmed in SAP", label)})
		}
	}
	return issues
}

func newMergeIncompleteError(issues []MergeCompletenessIssue) *DomainError {
	seen, drifted, parts := make(map[string]bool, len(issues)), make([]string, 0, len(issues)), make([]string, 0, len(issues))
	for _, is := range issues {
		if key := firstNonEmpty(is.ObjectKey, is.Path); key != "" && !seen[key] {
			seen[key], drifted = true, append(drifted, key)
		}
		parts = append(parts, is.Message)
	}
	return NewDomainError(ErrCodeMergeIncomplete, fmt.Sprintf("Слияние неполное (%d расхожд.): %s", len(issues), strings.Join(parts, "; ")), map[string]any{"driftedObjects": drifted, "missingObjects": issues})
}

func ExtractMergePlanWithBlobs(pr *SapPullRequest, readBlob func(sha string) ([]byte, error)) PlanExtractionResult {
	steps, head, hadDroppedNoOp, err := aggregatePRMergeStepsDetailed(pr)
	if err != nil {
		return PlanExtractionResult{Err: err}
	}
	if len(steps) == 0 {
		if issues := VerifyMergePlanCompleteness(pr, nil); len(issues) > 0 {
			return PlanExtractionResult{Err: newMergeIncompleteError(issues)}
		}
		return PlanExtractionResult{VerifiedNoOp: hadDroppedNoOp}
	}
	if head == nil {
		return PlanExtractionResult{Err: NewDomainError(ErrCodeMergeIncomplete, "pull request head commit is missing", nil)}
	}
	prIn := prToPlanInput(pr)
	orderedRaw, cycleIdx, compiled, sortErr := plan.CompileAndOrderRawSteps(&prIn, steps, &plan.CommitInput{OID: head.OID, ContentHash: head.ContentHash, AfterFiles: head.AfterFiles}, pr.SyncedTargetFiles, readBlob)
	if sortErr != nil && plan.IsCode(sortErr, plan.ErrCodeInvalidInput) {
		sortErr = NewDomainError(ErrCodeBlobNotFound, sortErr.Error(), nil)
	}
	res := PlanExtractionResult{Steps: orderedRaw, CycleIndices: cycleIdx, CompiledPlan: compiled, Err: sortErr}
	if compiled != nil {
		res.PlanID = compiled.PlanID()
	}
	return res
}

func sortMergeStepsTopologicallyWithBlobs(steps []MergeStep, head *SapPrCommit, readBlob func(sha string) ([]byte, error)) ([]MergeStep, []int) {
	var headIn *plan.CommitInput
	if head != nil {
		headIn = &plan.CommitInput{OID: head.OID, ContentHash: head.ContentHash, AfterFiles: head.AfterFiles}
	}
	orderedRaw, cycleIdx, _, _ := plan.CompileAndOrderRawSteps(nil, steps, headIn, nil, readBlob)
	return orderedRaw, cycleIdx
}

func strFromAnyMap(m map[string]any, key string) string {
	if m == nil {
		return ""
	}
	v, _ := m[key].(string)
	return strings.TrimSpace(v)
}

func mapFSMStartMergeError(err error, pr *SapPullRequest, mode MergeStartMode, req MergeStartRequest) error {
	switch {
	case errors.Is(err, fsm.ErrDraftPR):
		return NewDraftMergeError(pr, mode)
	case errors.Is(err, fsm.ErrMergeInProgress):
		return NewDomainError(ErrCodeMergeInProgress, fmt.Sprintf("PR#%d already has an active merge or reconcile operation in state %q", pr.Number, pr.State), map[string]any{"prId": pr.ID, "state": pr.State, "activeJobId": pr.ActiveJobID, "mode": string(mode)})
	case errors.Is(err, fsm.ErrStaleExecutionEpoch), errors.Is(err, fsm.ErrJobMismatch):
		return NewStaleExecutionError(pr, ExecutionGuard{PrID: pr.ID, Epoch: pr.ExecutionEpoch, JobID: pr.ActiveJobID}, err.Error())
	case errors.Is(err, fsm.ErrGrantInvalid):
		return NewDomainError(ErrCodeGrantInvalid, err.Error(), map[string]any{"prId": pr.ID, "mode": string(mode)})
	case errors.Is(err, fsm.ErrRecoveryBlocked):
		if block := ActiveRecoveryBlock(pr); block != nil {
			return NewPendingPublicationError(pr, block, "start_merge")
		}
		return NewDomainError(ErrCodePendingPublication, err.Error(), map[string]any{"prId": pr.ID, "mode": string(mode)})
	case errors.Is(err, fsm.ErrInvalidState):
		if mode == MergeStartInitial && !pr.IsDraft && pr.State == StateNeedsAttention && isTransportOverrideChange(pr, req.TransportOverride) {
			if block := ActiveRecoveryBlock(pr); block != nil {
				return NewPendingPublicationError(pr, block, "transport_override")
			}
		}
		verb := map[MergeStartMode]string{MergeStartManualResume: "resume merge for", MergeStartAutoResume: "auto-resume merge for"}[mode]
		return NewDomainError(ErrCodeInvalidState, fmt.Sprintf("cannot %s PR#%d in state %q", cmp.Or(verb, "merge"), pr.Number, pr.State), map[string]any{"prId": pr.ID, "state": pr.State, "mode": string(mode)})
	default:
		return NewExecutionConflictError(pr, err.Error(), map[string]any{"mode": string(mode)})
	}
}
