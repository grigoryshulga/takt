package sappr

import (
	"cmp"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/domain/diagnostics"
	"sap-ade-sidecar/internal/domain/failure"
)

type RecoveryBlockReason string

const (
	RecoveryReasonUnknownMutation             RecoveryBlockReason = "unknown_mutation"
	RecoveryReasonPartialWrite                RecoveryBlockReason = "partial_write"
	RecoveryReasonReconcileRequired           RecoveryBlockReason = "reconcile_required"
	RecoveryReasonCTSMissing                  RecoveryBlockReason = "cts_missing"
	RecoveryReasonCTSUnknown                  RecoveryBlockReason = "cts_unknown"
	RecoveryReasonConflict                    RecoveryBlockReason = "conflict"
	RecoveryReasonTransportUnresolved         RecoveryBlockReason = "transport_unresolved"
	RecoveryReasonPendingPublication          RecoveryBlockReason = "pending_publication"
	conflictReasonTransportLookupFailed                           = "transport_lookup_failed"
	conflictReasonAmbiguousCreatedTransport                       = "ambiguous_created_transport"
	conflictReasonTransportAdoptFailed                            = "transport_adopt_failed"
	conflictReasonTransportCreateOutcomeUnk                       = "transport_create_outcome_unknown"
	jobErrorCodeTransportLookupFailed                             = "TRANSPORT_LOOKUP_FAILED"
	jobErrorCodeAmbiguousCreatedTransport                         = "AMBIGUOUS_CREATED_TRANSPORT"
	jobErrorCodeTransportAdoptFailed                              = "TRANSPORT_ADOPT_FAILED"
	jobErrorCodeTransportCreateOutcomeUnknown                     = "TRANSPORT_CREATE_OUTCOME_UNKNOWN"
)

type RecoveryBlock struct {
	Active         bool                `json:"active"`
	Reason         RecoveryBlockReason `json:"reason"`
	ErrorCode      string              `json:"errorCode,omitempty"`
	Summary        string              `json:"summary,omitempty"`
	CommitOID      string              `json:"commitOid,omitempty"`
	Transport      string              `json:"transport,omitempty"`
	JobID          string              `json:"jobId,omitempty"`
	RecordedSteps  int                 `json:"recordedSteps,omitempty"`
	RemainingSteps int                 `json:"remainingSteps,omitempty"`
	UnknownSteps   int                 `json:"unknownSteps,omitempty"`
	BlockedSteps   []StepIdentity      `json:"blockedSteps,omitempty"`
	BlockedAt      string              `json:"blockedAt"`
}

type domainErrorWithCause struct {
	*DomainError
	cause error
}

func (e domainErrorWithCause) Unwrap() []error { return []error{e.DomainError, e.cause} }

func parseRFC3339Any(raw string) (time.Time, bool) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return time.Time{}, false
	}
	if ts, err := time.Parse(time.RFC3339Nano, s); err == nil {
		return ts, true
	}
	ts, err := time.Parse(time.RFC3339, s)
	return ts, err == nil
}
func cloneRecoveryBlock(b *RecoveryBlock) *RecoveryBlock {
	if b == nil {
		return nil
	}
	cp := *b
	cp.BlockedSteps = slices.Clone(b.BlockedSteps)
	return &cp
}
func commitMatchesHead(pr *SapPullRequest, cOID string) bool {
	return pr == nil || cOID == "" || pr.HeadCommitOID == "" || cOID == pr.HeadCommitOID
}
func jobIDOf(mj *SapPrMergeJob) string {
	if mj == nil {
		return ""
	}
	return strings.TrimSpace(mj.JobID)
}
func resolveExpectedTransport(pr *SapPullRequest) string {
	if pr == nil {
		return ""
	}
	for _, raw := range []string{pr.ResolvedTransport, pr.RequestedTransport} {
		if tr := strings.ToUpper(strings.TrimSpace(raw)); tr != "" && !strings.HasPrefix(tr, "$") {
			return tr
		}
	}
	return ""
}
func splitReasonCodes(raw string) []string {
	var out []string
	for _, p := range strings.Split(raw, ";") {
		if t := strings.TrimSpace(p); t != "" {
			out = append(out, t)
		}
	}
	return out
}
func hasTokenFold(raw string, targets ...string) bool {
	return slices.ContainsFunc(splitReasonCodes(raw), func(tok string) bool {
		return slices.ContainsFunc(targets, func(t string) bool { return strings.EqualFold(tok, t) })
	})
}
func hasStepOutcome(rec *ReconcileReport, wants ...ReconcileOutcome) bool {
	return rec != nil && slices.ContainsFunc(rec.StepStatuses, func(st ReconcileStepStatus) bool { return slices.Contains(wants, st.EffectiveOutcome()) })
}
func intFromAnyLocal(v any) int {
	switch n := v.(type) {
	case int:
		return n
	case int64:
		return int(n)
	case float64:
		return int(n)
	}
	return 0
}
func normalizeUniqueTransports(items []string) []string { return normalizeMethods(items) }
func transportAttemptedAt(pr *SapPullRequest) string {
	if pr == nil {
		return ""
	}
	if pr.LastMergeJob != nil {
		return firstNonEmpty(pr.TransportCreateAttemptedAt, pr.LastMergeJob.TransportCreateAttemptedAt)
	}
	return strings.TrimSpace(pr.TransportCreateAttemptedAt)
}

func isTransportUnresolvedCode(raw string) bool {
	return hasTokenFold(raw, conflictReasonTransportLookupFailed, conflictReasonAmbiguousCreatedTransport, conflictReasonTransportAdoptFailed, conflictReasonTransportCreateOutcomeUnk)
}
func isTransportUnresolvedReport(rec *ReconcileReport) bool {
	return rec != nil && isTransportUnresolvedCode(rec.ConflictReason)
}
func hasUncertainTransportCreate(pr *SapPullRequest) bool {
	if pr == nil || strings.TrimSpace(pr.ResolvedTransport) != "" {
		return false
	}
	if pr.PendingTransportCreate || strings.TrimSpace(pr.TransportCreateAttemptedAt) != "" ||
		(pr.LastMergeJob != nil && (pr.LastMergeJob.PendingTransportCreate || strings.TrimSpace(pr.LastMergeJob.TransportCreateAttemptedAt) != "")) {
		return true
	}
	return strings.TrimSpace(pr.RequestedTransport) == NewTransportSentinel &&
		((pr.LastMergeJob != nil && (strings.EqualFold(strings.TrimSpace(pr.LastMergeJob.Phase), "creating_transport") || isTransportUnresolvedCode(pr.LastMergeJob.ErrorCode))) || isTransportUnresolvedReport(pr.LastReconcile))
}
func isTransportUnresolvedJob(pr *SapPullRequest) bool {
	return pr != nil && strings.TrimSpace(pr.RequestedTransport) == NewTransportSentinel && hasUncertainTransportCreate(pr)
}
func isTransportUnresolvedPR(pr *SapPullRequest) bool {
	return pr != nil && strings.TrimSpace(pr.RequestedTransport) == NewTransportSentinel && strings.TrimSpace(pr.ResolvedTransport) == "" &&
		(hasUncertainTransportCreate(pr) || (pr.RecoveryBlock != nil && pr.RecoveryBlock.Active && pr.RecoveryBlock.Reason == RecoveryReasonTransportUnresolved))
}

func ctsReasonFromCode(raw string) RecoveryBlockReason {
	match := func(l string, ns ...string) bool {
		return slices.ContainsFunc(ns, func(n string) bool { return l == n || strings.HasPrefix(l, n+" ") })
	}
	for _, tok := range splitReasonCodes(raw) {
		if l := strings.ToLower(tok); match(l, "cts_missing", "cts_transport_mismatch") {
			return RecoveryReasonCTSMissing
		} else if match(l, "cts_unknown", "cts_transport_unverified", "cts_transport_missing", "cts_not_required_rejected") {
			return RecoveryReasonCTSUnknown
		}
	}
	return ""
}
func ctsBlockReason(rec *ReconcileReport, fallback string) RecoveryBlockReason {
	if rec != nil {
		if r := ctsReasonFromCode(rec.ConflictReason); r != "" {
			return r
		}
		if len(rec.StepStatuses) > 0 {
			for _, st := range rec.StepStatuses {
				if st.EffectiveOutcome() != ReconcileConfirmedApplied || st.CTS == nil {
					continue
				}
				cts, op := st.CTS.Normalized(), ""
				if st.Identity != nil {
					op = st.Identity.Operation
				}
				if cts.Outcome == CTSNotRequired && (cts.IsConfirmedLocal() || IsNonE071Operation(op)) {
					continue
				} else if cts.Outcome == CTSMissing {
					return RecoveryReasonCTSMissing
				} else if cts.Outcome == CTSUnknown {
					return RecoveryReasonCTSUnknown
				}
			}
		} else if rec.Details != nil {
			if intFromAnyLocal(rec.Details["ctsMissing"]) > 0 {
				return RecoveryReasonCTSMissing
			} else if intFromAnyLocal(rec.Details["ctsUnknown"]) > 0 {
				return RecoveryReasonCTSUnknown
			}
		}
	}
	return ctsReasonFromCode(fallback)
}
func hasCTSBlockEvidence(rec *ReconcileReport) bool { return ctsBlockReason(rec, "") != "" }
func reportHasUnresolvedEvidence(rec *ReconcileReport) bool {
	return rec != nil && (rec.HasUnknownOutcomes() || rec.RecordedSteps > 0 || hasStepOutcome(rec, ReconcileConfirmedApplied, ReconcileConflict) || hasCTSBlockEvidence(rec) || isTransportUnresolvedReport(rec))
}
func isAutoReconciledZeroAppliedReport(rec *ReconcileReport) bool {
	if rec == nil || reportHasUnresolvedEvidence(rec) || rec.Details == nil {
		return false
	}
	ar, _ := rec.Details["autoReconciled"].(bool)
	out, _ := rec.Details["autoReconcileOutcome"].(string)
	return ar && out == "confirmed_not_applied"
}
func hasNoPriorMutationOrBlock(pr *SapPullRequest) bool {
	return pr != nil && pr.LastReconcile != nil && (pr.RecoveryBlock == nil || !pr.RecoveryBlock.Active) && (pr.LastMergeJob == nil || pr.LastMergeJob.CompletedSteps == 0) && !isTransportUnresolvedJob(pr)
}
func isAutoReconciledZeroApplied(pr *SapPullRequest) bool {
	return hasNoPriorMutationOrBlock(pr) && isAutoReconciledZeroAppliedReport(pr.LastReconcile)
}
func isPureStaleSourceWithoutMutation(pr *SapPullRequest) bool {
	if !hasNoPriorMutationOrBlock(pr) || reportHasUnresolvedEvidence(pr.LastReconcile) {
		return false
	}
	toks := splitReasonCodes(pr.LastReconcile.ConflictReason)
	return len(toks) > 0 && !slices.ContainsFunc(toks, func(t string) bool {
		return !strings.EqualFold(t, CheckReasonStaleSource) && !strings.EqualFold(t, "HTTP_412")
	})
}
func hasBlockingPublicationEvidence(pr *SapPullRequest, incConflict bool) bool {
	if (pr.LastMergeJob != nil && pr.LastMergeJob.CompletedSteps > 0 && !(pr.State != StateMerged && pr.LastMergeJob.State == "succeeded" && !commitMatchesHead(pr, pr.LastMergeJob.CommitOID))) || isTransportUnresolvedJob(pr) {
		return true
	}
	rec := pr.LastReconcile
	return rec != nil && !(pr.State != StateMerged && rec.Outcome == "merged" && !rec.HasUnknownOutcomes() && !commitMatchesHead(pr, rec.CommitOID)) &&
		(rec.HasUnknownOutcomes() || rec.RecordedSteps > 0 || hasStepOutcome(rec, ReconcileConfirmedApplied) || (incConflict && hasStepOutcome(rec, ReconcileConflict)) || hasCTSBlockEvidence(rec) || isTransportUnresolvedReport(rec))
}
func CanResetPublicationEvidence(pr *SapPullRequest) bool {
	if pr == nil || pr.State == StateMerging || pr.State == StateReconciling || pr.State == StateCheckpointPending || pr.PendingCheckpoint != nil ||
		(pr.RecoveryBlock != nil && pr.RecoveryBlock.Active) || hasBlockingPublicationEvidence(pr, true) {
		return false
	}
	return pr.State != StateNeedsAttention || isPureStaleSourceWithoutMutation(pr) || isAutoReconciledZeroApplied(pr)
}
func CanResetRecoveryAfterBaselineSync(pr *SapPullRequest) bool {
	return CanResetPublicationEvidence(pr)
}
func CanAutoClearRecoveryOnPreMutationFailure(pr *SapPullRequest) bool {
	if pr == nil || hasBlockingPublicationEvidence(pr, false) {
		return false
	}
	return pr.RecoveryBlock == nil || !pr.RecoveryBlock.Active || (pr.RecoveryBlock.Reason == RecoveryReasonReconcileRequired && pr.RecoveryBlock.UnknownSteps == 0 && pr.RecoveryBlock.RecordedSteps == 0)
}

func prFailureErrCode(pr *SapPullRequest, rec *ReconcileReport) string {
	if rec != nil && strings.TrimSpace(rec.ConflictReason) != "" {
		return strings.TrimSpace(rec.ConflictReason)
	}
	if pr != nil && pr.LastMergeJob != nil {
		return strings.TrimSpace(pr.LastMergeJob.ErrorCode)
	}
	return ""
}
func ActiveRecoveryBlock(pr *SapPullRequest) *RecoveryBlock {
	if pr == nil || pr.State.IsTerminal() || pr.State == StateCheckpointPending || pr.PendingCheckpoint != nil {
		return nil
	}
	if pr.RecoveryBlock != nil && pr.RecoveryBlock.Active {
		return cloneRecoveryBlock(pr.RecoveryBlock)
	}
	if rec := pr.LastReconcile; rec != nil && (rec.HasUnknownOutcomes() || (rec.Outcome == "needs_attention" && reportHasUnresolvedEvidence(rec)) || isTransportUnresolvedReport(rec)) {
		return buildRecoveryBlockFromReportAndJob(pr, rec, pr.LastMergeJob, jobIDOf(pr.LastMergeJob), rec.ConflictReason, rec.CheckedAt)
	}
	if pr.State == StateNeedsAttention {
		if isAutoReconciledZeroApplied(pr) {
			return nil
		}
		return BuildRecoveryBlockFromPR(pr, pr.UpdatedAt)
	}
	if isTransportUnresolvedJob(pr) {
		mjFin := ""
		if pr.LastMergeJob != nil {
			mjFin = pr.LastMergeJob.FinishedAt
		}
		return BuildRecoveryBlockFromPR(pr, firstNonEmpty(mjFin, pr.TransportCreateAttemptedAt, pr.UpdatedAt))
	}
	return nil
}
func BuildRecoveryBlockFromPR(pr *SapPullRequest, now string) *RecoveryBlock {
	if pr == nil {
		return nil
	}
	return buildRecoveryBlockFromReportAndJob(pr, pr.LastReconcile, pr.LastMergeJob, jobIDOf(pr.LastMergeJob), prFailureErrCode(pr, pr.LastReconcile), now)
}
func BuildRecoveryBlockForReconcileStart(pr *SapPullRequest, reason string, completed int, now string) *RecoveryBlock {
	if pr == nil || pr.State == StateCheckpointPending || pr.PendingCheckpoint != nil {
		return nil
	}
	if pr.RecoveryBlock != nil && pr.RecoveryBlock.Active {
		cp := cloneRecoveryBlock(pr.RecoveryBlock)
		cp.RecordedSteps, cp.BlockedAt = max(cp.RecordedSteps, completed), firstNonEmpty(cp.BlockedAt, now)
		return cp
	}
	b := &RecoveryBlock{Active: true, Reason: RecoveryReasonReconcileRequired, ErrorCode: strings.TrimSpace(reason), CommitOID: pr.HeadCommitOID, Transport: strings.TrimSpace(pr.ResolvedTransport), RecordedSteps: completed, BlockedAt: now}
	switch {
	case pr.LastReconcile != nil && pr.LastReconcile.HasUnknownOutcomes():
		b.Reason, b.UnknownSteps = RecoveryReasonUnknownMutation, max(1, pr.LastReconcile.UnknownSteps)
	case completed > 0 || (pr.LastReconcile != nil && (pr.LastReconcile.RecordedSteps > 0 || hasStepOutcome(pr.LastReconcile, ReconcileConfirmedApplied))):
		b.Reason = RecoveryReasonPartialWrite
	case isTransportUnresolvedJob(pr) || isTransportUnresolvedReport(pr.LastReconcile):
		b.Reason = RecoveryReasonTransportUnresolved
	}
	return b
}
func PreserveRecoveryBlockForFailure(pr *SapPullRequest, report *ReconcileReport, jobID, errCode, now string) *RecoveryBlock {
	var mj *SapPrMergeJob
	if pr != nil {
		mj = pr.LastMergeJob
	}
	b := buildRecoveryBlockFromReportAndJob(pr, report, mj, jobID, errCode, now)
	if pr == nil || pr.RecoveryBlock == nil || !pr.RecoveryBlock.Active || !commitMatchesHead(pr, pr.RecoveryBlock.CommitOID) {
		return b
	}
	prior := pr.RecoveryBlock
	if prior.UnknownSteps > b.UnknownSteps {
		b.UnknownSteps = prior.UnknownSteps
		if prior.Reason != RecoveryReasonTransportUnresolved || b.Reason != RecoveryReasonTransportUnresolved {
			b.Reason = RecoveryReasonUnknownMutation
		}
	}
	if prior.RecordedSteps > b.RecordedSteps {
		b.RecordedSteps = prior.RecordedSteps
		if b.Reason == RecoveryReasonPendingPublication || b.Reason == RecoveryReasonReconcileRequired {
			b.Reason = RecoveryReasonPartialWrite
		}
	}
	if b.Reason == RecoveryReasonPendingPublication && prior.Reason != "" && prior.Reason != RecoveryReasonReconcileRequired {
		b.Reason = prior.Reason
	}
	if len(b.BlockedSteps) == 0 && len(prior.BlockedSteps) > 0 {
		b.BlockedSteps = slices.Clone(prior.BlockedSteps)
	}
	return b
}

func buildRecoveryBlockFromReportAndJob(pr *SapPullRequest, rec *ReconcileReport, mj *SapPrMergeJob, jobID, errCode, blockedAt string) *RecoveryBlock {
	b := &RecoveryBlock{Active: true, Reason: RecoveryReasonPendingPublication, ErrorCode: strings.TrimSpace(errCode), JobID: strings.TrimSpace(jobID), BlockedAt: strings.TrimSpace(blockedAt)}
	if pr != nil {
		b.CommitOID, b.Transport = pr.HeadCommitOID, strings.TrimSpace(pr.ResolvedTransport)
	}
	if rec != nil {
		b.CommitOID, b.RecordedSteps, b.RemainingSteps, b.UnknownSteps = firstNonEmpty(rec.CommitOID, b.CommitOID), rec.RecordedSteps, rec.RemainingSteps, rec.UnknownSteps
		b.Summary, b.ErrorCode, b.BlockedAt, b.BlockedSteps = strings.TrimSpace(rec.Summary), firstNonEmpty(b.ErrorCode, rec.ConflictReason), firstNonEmpty(b.BlockedAt, rec.CheckedAt), collectBlockedStepIdentities(pr, rec)
	}
	if mj != nil {
		b.RecordedSteps, b.Transport, b.ErrorCode, b.Summary, b.BlockedAt = max(b.RecordedSteps, mj.CompletedSteps), firstNonEmpty(b.Transport, mj.Transport), firstNonEmpty(b.ErrorCode, mj.ErrorCode), firstNonEmpty(b.Summary, mj.ErrorMessage), firstNonEmpty(b.BlockedAt, mj.FinishedAt)
	}
	trUnres := isTransportUnresolvedReport(rec) || isTransportUnresolvedJob(pr) || isTransportUnresolvedCode(b.ErrorCode)
	switch {
	case isTransportCreateOnlyUnknownReport(rec) && trUnres:
		b.Reason = RecoveryReasonTransportUnresolved
		if rec != nil && rec.HasUnknownOutcomes() {
			b.UnknownSteps = max(1, b.UnknownSteps)
		}
	case (rec != nil && rec.HasUnknownOutcomes()) || b.UnknownSteps > 0 || hasTokenFold(b.ErrorCode, ErrCodeReconcileUnknown):
		b.Reason, b.UnknownSteps = RecoveryReasonUnknownMutation, max(1, b.UnknownSteps)
	case trUnres:
		b.Reason = RecoveryReasonTransportUnresolved
	case ctsBlockReason(rec, b.ErrorCode) != "":
		b.Reason = ctsBlockReason(rec, b.ErrorCode)
	case b.RecordedSteps > 0 || hasStepOutcome(rec, ReconcileConfirmedApplied):
		b.Reason = RecoveryReasonPartialWrite
	case hasStepOutcome(rec, ReconcileConflict):
		b.Reason = RecoveryReasonConflict
	}
	return b
}
func collectBlockedStepIdentities(pr *SapPullRequest, rec *ReconcileReport) []StepIdentity {
	if rec == nil || len(rec.StepStatuses) == 0 {
		return nil
	}
	expTR, out := resolveExpectedTransport(pr), []StepIdentity(nil)
	for _, st := range rec.StepStatuses {
		var id StepIdentity
		if st.Identity != nil {
			id = *st.Identity
		}
		id.Index, id.ObjectKey, id.Path, id.Method = cmp.Or(id.Index, st.StepIndex), firstNonEmpty(id.ObjectKey, st.ObjectKey), firstNonEmpty(normalizePRPath(id.Path), normalizePRPath(st.Path)), strings.ToUpper(strings.TrimSpace(id.Method))
		if eff := st.EffectiveOutcome(); eff == ReconcileUnknown || eff == ReconcileConflict || (eff == ReconcileConfirmedApplied && st.CTS != nil && !st.CTS.IsSatisfiedForStep(id.Operation, expTR)) {
			out = append(out, id)
		}
	}
	return out
}
func NewPendingPublicationError(pr *SapPullRequest, block *RecoveryBlock, action string) *DomainError {
	details, prLabel, reason := map[string]any{"action": strings.TrimSpace(action)}, "PR", RecoveryReasonPendingPublication
	if pr != nil {
		prLabel, details["prId"], details["prNumber"], details["state"] = fmt.Sprintf("PR#%d", pr.Number), pr.ID, pr.Number, pr.State
	}
	if block != nil {
		reason = cmp.Or(block.Reason, reason)
		details["recoveryReason"], details["unknownSteps"], details["recordedSteps"], details["remainingSteps"], details["recoveryBlock"] = reason, block.UnknownSteps, block.RecordedSteps, block.RemainingSteps, cloneRecoveryBlock(block)
		if block.ErrorCode != "" {
			details["errorCode"] = block.ErrorCode
		}
		if block.BlockedAt != "" {
			details["blockedAt"] = block.BlockedAt
		}
	}
	eff := failure.EffectUnknown
	if reason == RecoveryReasonPartialWrite || reason == RecoveryReasonCTSMissing {
		eff = failure.EffectPartial
	}
	return NewDomainFailure(ErrCodePendingPublication, "recovery", eff, failure.RetryAfterUserAction, fmt.Sprintf("Операция %s заблокирована для %s: есть незавершённая публикация (%s). Сначала явно проверьте и подтвердите состояние SAP через reconcile или acceptSapState.", strings.TrimSpace(action), prLabel, reason), details)
}
func applyRecoveryBlockTransition(pr *SapPullRequest, target PrState, opts TransitionOptions, now string) error {
	if opts.ClearRecoveryBlock && opts.Reconcile != nil && (opts.Reconcile.HasUnknownOutcomes() || (opts.Reconcile.Outcome == "needs_attention" && !isAutoReconciledZeroAppliedReport(opts.Reconcile))) {
		return NewExecutionConflictError(pr, "cannot clear recovery block with unresolved reconcile evidence", nil)
	}
	switch {
	case opts.RecoveryBlock != nil:
		cp := cloneRecoveryBlock(opts.RecoveryBlock)
		cp.Active, cp.BlockedAt, cp.CommitOID, cp.Transport, cp.JobID = true, firstNonEmpty(cp.BlockedAt, now), firstNonEmpty(cp.CommitOID, pr.HeadCommitOID), firstNonEmpty(cp.Transport, pr.ResolvedTransport), firstNonEmpty(cp.JobID, pr.ActiveJobID)
		pr.RecoveryBlock = cp
	case opts.ClearRecoveryBlock, target == StateMerged, target == StateCheckpointPending:
		pr.RecoveryBlock = nil
	case target == StateNeedsAttention:
		if pr.RecoveryBlock != nil && pr.RecoveryBlock.Active && (opts.Reconcile == nil || len(opts.Reconcile.StepStatuses) == 0) {
			pr.RecoveryBlock = PreserveRecoveryBlockForFailure(pr, opts.Reconcile, jobIDOf(pr.LastMergeJob), prFailureErrCode(pr, opts.Reconcile), now)
			return nil
		}
		pr.RecoveryBlock = BuildRecoveryBlockFromPR(pr, now)
	}
	return nil
}

func isProvenPreDispatchTransportCreateError(err error) bool {
	if err == nil {
		return false
	}
	if f, ok := failure.As(err); ok && f != nil {
		if f.Effect == failure.EffectNone {
			return true
		} else if f.Effect.MayHaveMutated() {
			return false
		}
	}
	var muErr mutationUncertaintyError
	if errors.As(err, &muErr) && muErr.MutationMayHaveOccurred() != nil {
		return !*muErr.MutationMayHaveOccurred()
	}
	var de *DomainError
	if errors.As(err, &de) && de != nil {
		c := strings.ToUpper(strings.TrimSpace(de.Code))
		if c == ErrCodeScopeMissing || c == ErrCodeScopeMismatch || c == ErrCodeGrantInvalid || c == ErrCodeForbidden || diagnostics.IsFatalPreMutationCode(c) {
			return true
		}
	}
	var ce codedError
	return errors.As(err, &ce) && diagnostics.IsFatalPreMutationCode(ce.SAPErrorCode())
}
func isTransportChangeBlockedForUpdate(pr *SapPullRequest, newRequested string) *DomainError {
	if pr == nil {
		return nil
	}
	tn, cr := strings.TrimSpace(newRequested), strings.TrimSpace(pr.ResolvedTransport)
	if cr != "" && strings.EqualFold(tn, cr) {
		return nil
	}
	if hasUncertainTransportCreate(pr) {
		extra := map[string]any{"pendingTransportCreate": true}
		if ts := strings.TrimSpace(pr.TransportCreateAttemptedAt); ts != "" {
			extra["transportCreateAttemptedAt"] = ts
		}
		return newTransportChangeBlockedError(pr, tn, conflictReasonTransportCreateOutcomeUnk, extra)
	}
	if (pr.LastMergeJob != nil && pr.LastMergeJob.CompletedSteps > 0 && commitMatchesHead(pr, pr.LastMergeJob.CommitOID)) ||
		(pr.LastReconcile != nil && commitMatchesHead(pr, pr.LastReconcile.CommitOID) && (pr.LastReconcile.RecordedSteps > 0 || pr.LastReconcile.HasUnknownOutcomes() || hasStepOutcome(pr.LastReconcile, ReconcileConfirmedApplied, ReconcileConflict, ReconcileUnknown))) {
		return newTransportChangeBlockedError(pr, tn, "previous_attempt_may_have_modified_sap", nil)
	}
	if pr.State == StateNeedsAttention && (cr != "" || pr.LastMergeJob != nil || pr.LastReconcile != nil) {
		return newTransportChangeBlockedError(pr, tn, "needs_attention_requires_verified_resume", nil)
	}
	return nil
}
func isTransportCreateOnlyUnknownReport(rec *ReconcileReport) bool {
	if rec == nil || len(rec.StepStatuses) > 0 || rec.RecordedSteps > 0 || rec.UnknownSteps > 1 {
		return false
	}
	if isTransportUnresolvedCode(rec.ConflictReason) {
		return true
	}
	pending, _ := rec.Details["pendingTransportCreate"].(bool)
	reason, _ := rec.Details["reason"].(string)
	return pending && isTransportUnresolvedCode(reason)
}
func canResolvePendingTransportCreateWithOverride(pr *SapPullRequest, override string) bool {
	if pr == nil || strings.TrimSpace(pr.ResolvedTransport) != "" || !hasUncertainTransportCreate(pr) {
		return false
	}
	if ov := strings.ToUpper(strings.TrimSpace(override)); ov == "" || strings.HasPrefix(ov, "$") || !canonical.IsValidTransport(ov) {
		return false
	}
	if pr.LastMergeJob != nil && commitMatchesHead(pr, pr.LastMergeJob.CommitOID) && pr.LastMergeJob.CompletedSteps > 0 {
		return false
	}
	if rec := pr.LastReconcile; rec != nil && commitMatchesHead(pr, rec.CommitOID) && (rec.RecordedSteps > 0 || hasStepOutcome(rec, ReconcileConfirmedApplied, ReconcileConflict, ReconcileUnknown) || (rec.HasUnknownOutcomes() && !isTransportCreateOnlyUnknownReport(rec))) {
		return false
	}
	if b := ActiveRecoveryBlock(pr); b != nil && (b.RecordedSteps > 0 || b.UnknownSteps > 1 || (b.Reason != RecoveryReasonTransportUnresolved && !(b.Reason == RecoveryReasonUnknownMutation && pr.LastReconcile != nil && commitMatchesHead(pr, pr.LastReconcile.CommitOID) && isTransportCreateOnlyUnknownReport(pr.LastReconcile)))) {
		return false
	}
	return true
}
func transportCreateAttemptSince(pr *SapPullRequest, now time.Time) time.Time {
	if pr != nil {
		cands := []string{pr.TransportCreateAttemptedAt}
		if pr.LastMergeJob != nil {
			cands = append(cands, pr.LastMergeJob.TransportCreateAttemptedAt, pr.LastMergeJob.StartedAt)
		}
		for _, raw := range cands {
			if ts, ok := parseRFC3339Any(raw); ok {
				return ts.Add(-60 * time.Second)
			}
		}
	}
	return now.Add(-60 * time.Second)
}
func buildReconcileFallbackReport(pr *SapPullRequest, checkedAt, conflictReason, summary string) *ReconcileReport {
	unk, details, cOID := 0, map[string]any(nil), ""
	if pr != nil {
		cOID = pr.HeadCommitOID
	}
	if hasUncertainTransportCreate(pr) {
		unk, details = 1, map[string]any{"pendingTransportCreate": true, "errorCode": conflictReason, "reason": conflictReasonTransportCreateOutcomeUnk}
		if ts := transportAttemptedAt(pr); ts != "" {
			details["transportCreateAttemptedAt"] = ts
		}
	}
	return &ReconcileReport{Outcome: "needs_attention", CheckedAt: checkedAt, CommitOID: cOID, UnknownSteps: unk, ConflictReason: conflictReason, Summary: summary, Details: details}
}
func newTransportCreateUnknownError(pr *SapPullRequest, summary string) *DomainError {
	details := map[string]any{"prId": pr.ID, "reason": conflictReasonTransportCreateOutcomeUnk, "pendingTransportCreate": true}
	if ts := transportAttemptedAt(pr); ts != "" {
		details["transportCreateAttemptedAt"] = ts
	}
	return NewDomainFailure(ErrCodeReconcileUnknown, "create_transport", failure.EffectUnknown, failure.RetryAfterUserAction, summary, details)
}
