package fsm

import (
	"cmp"
	"fmt"
	"maps"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"time"
)

func Decide(snap Snapshot, ev Event) (Decision, error) {
	if ev == nil || (reflect.ValueOf(ev).Kind() == reflect.Pointer && reflect.ValueOf(ev).IsNil()) {
		return Decision{}, ErrNilEvent
	}
	if strings.TrimSpace(snap.PRID) == "" || !snap.State.IsValid() || snap.Generation < 0 || snap.ResumeAttempt < 0 || snap.MaxResumeAttempts < 0 {
		return Decision{}, fmt.Errorf("%w: invalid snapshot", ErrInvalidSnapshot)
	}
	return ev.decide(snap.Clone())
}

func checkGuard(s Snapshot, epoch uint64, jobID string, requireActive bool, allowed ...PrState) error {
	if epoch != s.ExecutionEpoch {
		return fmt.Errorf("%w: expected epoch %d, got %d", ErrStaleExecutionEpoch, s.ExecutionEpoch, epoch)
	}
	if tj, aj := strings.TrimSpace(jobID), strings.TrimSpace(s.ActiveJobID); (requireActive && (tj == "" || aj == "" || tj != aj)) || (!requireActive && tj != "" && tj != aj) {
		return fmt.Errorf("%w: expected active job %q, got %q", ErrJobMismatch, aj, tj)
	}
	if len(allowed) > 0 && !slices.Contains(allowed, s.State) {
		return fmt.Errorf("%w: not allowed from %q", ErrInvalidState, s.State)
	}
	return nil
}

func pendingTRUnresolved(s Snapshot) bool {
	return s.HasPendingTransportCreate && strings.TrimSpace(s.ResolvedTransport) == ""
}
func boolPtr(v bool) *bool       { return &v }
func trimOr(v, fb string) string { return cmp.Or(strings.TrimSpace(v), fb) }
func trimUpper(v string) string  { return strings.ToUpper(strings.TrimSpace(v)) }
func makeBlock(s Snapshot, reason RecoveryBlockReason, errCode, summary, tr, jobID string, rec, rem, unk int, blocked []int, at time.Time) *RecoveryBlock {
	return &RecoveryBlock{true, reason, strings.TrimSpace(errCode), strings.TrimSpace(summary), s.CommitOID, strings.TrimSpace(tr), strings.TrimSpace(jobID), rec, rem, unk, blocked, at.UTC()}
}
func mkDecision(s Snapshot, state PrState, epoch uint64, steps []StepSnapshot, tr string, outcome AttemptOutcome, eb *effectBuilder) Decision {
	return Decision{NextState: state, NextEpoch: epoch, NextGenerationDelta: 1, NextResumeAttempt: s.ResumeAttempt, AttemptOutcome: outcome, NextTransport: strings.TrimSpace(tr), UpdatedSteps: steps, Effects: eb.effects}
}
func endDec(s Snapshot, state PrState, outcome AttemptOutcome, steps []StepSnapshot, tr string, eb *effectBuilder, block *RecoveryBlock, clearBlock bool, pendingTR *bool) Decision {
	d := mkDecision(s, state, s.ExecutionEpoch+1, steps, tr, outcome, eb)
	d.ClearActiveJob, d.RevokeGrant, d.RecoveryBlock, d.ClearRecoveryBlock, d.PendingTransportCreate = true, true, block, clearBlock, pendingTR
	return d
}
func finishDec(s Snapshot, state PrState, outcome AttemptOutcome, evKind EventKind, disc, jobID, tr, auditAct, pushOut, errCode, auditSum, pushSum string, meta map[string]string, steps []StepSnapshot, block *RecoveryBlock, clearBlock bool, pendingTR *bool, at time.Time) Decision {
	eb := newEffectBuilder(s, s.ExecutionEpoch+1, evKind, disc, jobID, tr, at)
	eb.audit(auditAct, string(outcome), errCode, auditSum, meta)
	eb.push(pushOut, errCode, pushSum)
	eb.ui("pr_changed", state)
	return endDec(s, state, outcome, steps, tr, eb, block, clearBlock, pendingTR)
}
func mergedDec(s Snapshot, evKind EventKind, disc, jobID, tr, auditAct string, steps []StepSnapshot, at time.Time) Decision {
	eb := newEffectBuilder(s, s.ExecutionEpoch+1, evKind, disc, jobID, tr, at)
	eb.audit(auditAct, string(AttemptOutcomeMerged), "", "", nil)
	eb.push(PushOutcomeCompleted, "", "")
	eb.ui("pr_changed", StateMerged)
	eb.add(EffectTriggerPostATC, "trigger_post_atc", string(StateMerged), "", "", nil, nil)
	eb.childRecheck("parent_merged")
	return endDec(s, StateMerged, AttemptOutcomeMerged, steps, tr, eb, nil, true, boolPtr(false))
}
func needsAttentionDec(s Snapshot, evKind EventKind, disc, jobID, tr, auditAct, pushOut, errCode, summary string, meta map[string]string, steps []StepSnapshot, block *RecoveryBlock, pendingTR *bool, outcome AttemptOutcome, at time.Time) Decision {
	return finishDec(s, StateNeedsAttention, outcome, evKind, disc, jobID, tr, auditAct, pushOut, errCode, summary, summary, meta, steps, block, false, pendingTR, at)
}
func revertedOpenDec(s Snapshot, evKind EventKind, disc, jobID, tr, auditAct, pushOut, errCode, auditSum, pushSum string, steps []StepSnapshot, pendingTR *bool, at time.Time) Decision {
	return finishDec(s, StateOpen, AttemptOutcomeRevertedToOpen, evKind, disc, jobID, tr, auditAct, pushOut, errCode, auditSum, pushSum, nil, steps, nil, true, pendingTR, at)
}
func activeDec(s Snapshot, state PrState, epoch uint64, outcome AttemptOutcome, evKind EventKind, disc, jobID, tr, uiAct, auditAct, errCode, summary string, meta map[string]string, steps []StepSnapshot, block *RecoveryBlock, pendingTR *bool, at time.Time) Decision {
	eb := newEffectBuilder(s, epoch, evKind, disc, jobID, tr, at)
	if auditAct != "" {
		eb.audit(auditAct, string(outcome), errCode, summary, meta)
	}
	eb.ui(uiAct, state)
	d := mkDecision(s, state, epoch, steps, tr, outcome, eb)
	d.NextActiveJobID, d.RecoveryBlock, d.PendingTransportCreate = jobID, block, pendingTR
	return d
}
func applyStepMeta(st *StepSnapshot, etag string, cts CTSOutcome, tr, pkg, errCode, reason string, clearErr bool) {
	if clearErr {
		st.ErrorCode, st.Reason = "", ""
	}
	st.ActualETag, st.CTSPackage, st.ErrorCode = trimOr(etag, st.ActualETag), trimOr(pkg, st.CTSPackage), trimOr(errCode, st.ErrorCode)
	if cts != "" {
		st.CTSOutcome = cts
	}
	if v := strings.TrimSpace(tr); v != "" {
		st.CTSTransport = strings.ToUpper(v)
	}
	if st.Reason == "" {
		st.Reason = strings.TrimSpace(reason)
	}
}

func (cmd StartMergeCmd) decide(s Snapshot) (Decision, error) {
	if !cmd.Mode.IsValid() || strings.TrimSpace(cmd.NewJobID) == "" {
		return Decision{}, fmt.Errorf("%w: mode=%q newJobID=%q", ErrInvalidCommand, cmd.Mode, cmd.NewJobID)
	}
	if err := checkGuard(s, cmd.ExecutionEpoch, cmd.JobID, cmd.Mode == MergeStartAutoResume); err != nil {
		return Decision{}, err
	}
	ag, eg, nextResume := strings.TrimSpace(s.ActiveGrantID), strings.TrimSpace(cmd.ExpectedGrantID), 0
	switch {
	case cmd.Mode != MergeStartAutoResume && (s.State == StateMerging || s.State == StateReconciling):
		return Decision{}, fmt.Errorf("%w: PR is in %q", ErrMergeInProgress, s.State)
	case (cmd.Mode == MergeStartInitial && s.State != StateOpen) || (cmd.Mode == MergeStartManualResume && s.State != StateOpen && s.State != StateNeedsAttention) || (cmd.Mode == MergeStartAutoResume && s.State != StateReconciling):
		return Decision{}, fmt.Errorf("%w: cannot %s from %q", ErrInvalidState, cmd.Mode, s.State)
	case s.IsDraft:
		return Decision{}, fmt.Errorf("%w: mode=%s", ErrDraftPR, cmd.Mode)
	case !s.GrantValid || ag == "" || (cmd.Mode == MergeStartAutoResume && (eg == "" || eg != ag)) || (eg != "" && eg != ag):
		return Decision{}, fmt.Errorf("%w: grant check failed", ErrGrantInvalid)
	case s.HasActiveRecoveryBlock() || pendingTRUnresolved(s):
		return Decision{}, fmt.Errorf("%w: recovery blocked", ErrRecoveryBlocked)
	case cmd.Mode == MergeStartAutoResume && (s.MaxResumeAttempts <= 0 || s.ResumeAttempt >= s.MaxResumeAttempts):
		return Decision{}, fmt.Errorf("%w: %d/%d", ErrResumeAttemptsExhausted, s.ResumeAttempt, s.MaxResumeAttempts)
	}
	if cmd.Mode == MergeStartAutoResume {
		nextResume = s.ResumeAttempt + 1
	}
	newJobID := strings.TrimSpace(cmd.NewJobID)
	act := map[MergeStartMode]string{MergeStartInitial: "sap_pr_merge_started", MergeStartManualResume: "sap_pr_merge_manual_resume", MergeStartAutoResume: "sap_pr_auto_resume"}[cmd.Mode]
	d := activeDec(s, StateMerging, s.ExecutionEpoch+1, AttemptOutcomeInProgress, EventKindStartMerge, string(cmd.Mode)+":"+newJobID, newJobID, s.ResolvedTransport, "pr_changed", act, "", "", map[string]string{"mode": string(cmd.Mode), "grantId": ag, "resumeAttempt": strconv.Itoa(nextResume)}, slices.Clone(s.Steps), nil, nil, cmd.At)
	d.NextResumeAttempt = nextResume
	return d, nil
}

func (ev TransportCreateResultEvent) decide(s Snapshot) (Decision, error) {
	if err := checkGuard(s, ev.ExecutionEpoch, ev.JobID, true, StateMerging); err != nil {
		return Decision{}, err
	}
	steps := slices.Clone(s.Steps)
	switch ev.Outcome {
	case TransportCreateSucceeded:
		tr := trimUpper(ev.Transport)
		if tr == "" || strings.HasPrefix(tr, "$") {
			return Decision{}, fmt.Errorf("%w: invalid transport %q", ErrInvalidCommand, ev.Transport)
		}
		return activeDec(s, StateMerging, s.ExecutionEpoch, AttemptOutcomeInProgress, EventKindTransportCreateResult, "succeeded:"+tr, s.ActiveJobID, tr, "pr_changed", "sap_pr_transport_created", "", "", map[string]string{"transport": tr}, steps, nil, boolPtr(false), ev.At), nil
	case TransportCreateFailedPreDispatch:
		errCode := trimOr(ev.ErrorCode, "TRANSPORT_CREATE_PRE_DISPATCH_FAILED")
		if s.HasActiveRecoveryBlock() || hasPriorMutationEvidence(steps) {
			block := preserveOrBuildBlock(s, RecoveryReasonPartialWrite, errCode, ev.ErrorMessage, ev.JobID, 0, 0, 0, nil, ev.At)
			return needsAttentionDec(s, EventKindTransportCreateResult, "failed_pre_dispatch_blocked", ev.JobID, s.ResolvedTransport, "sap_pr_transport_create_failed", PushOutcomePartial, errCode, ev.ErrorMessage, nil, steps, block, boolPtr(false), AttemptOutcomeNeedsAttention, ev.At), nil
		}
		return revertedOpenDec(s, EventKindTransportCreateResult, "failed_pre_dispatch", ev.JobID, s.ResolvedTransport, "sap_pr_transport_create_failed_pre_dispatch", PushOutcomeNotSent, errCode, ev.ErrorMessage, ev.ErrorMessage, steps, boolPtr(false), ev.At), nil
	case TransportCreateUncertain:
		errCode, summary := trimOr(ev.ErrorCode, "TRANSPORT_CREATE_OUTCOME_UNKNOWN"), trimOr(ev.ErrorMessage, "transport create response lost; pending verification before retry")
		rec, rem, unk := countSteps(steps)
		block := makeBlock(s, RecoveryReasonTransportUnresolved, errCode, summary, s.ResolvedTransport, ev.JobID, rec, rem, max(1, unk), []int{TransportCreateStepIndex}, ev.At)
		if recJobID := strings.TrimSpace(ev.ReconcileJobID); recJobID != "" {
			return activeDec(s, StateReconciling, s.ExecutionEpoch+1, AttemptOutcomeFailed, EventKindTransportCreateResult, "uncertain:reconcile:"+recJobID, recJobID, s.ResolvedTransport, "pr_changed", "sap_pr_transport_create_uncertain", errCode, summary, map[string]string{"pendingTransportCreate": "true", "reconcileJobId": recJobID}, steps, block, boolPtr(true), ev.At), nil
		}
		return needsAttentionDec(s, EventKindTransportCreateResult, "uncertain:needs_attention", ev.JobID, s.ResolvedTransport, "sap_pr_transport_create_uncertain", PushOutcomePartial, errCode, summary, map[string]string{"pendingTransportCreate": "true"}, steps, block, boolPtr(true), AttemptOutcomeNeedsAttention, ev.At), nil
	default:
		return Decision{}, fmt.Errorf("%w: unknown outcome %q", ErrInvalidCommand, ev.Outcome)
	}
}

func (ev StepExecutionEvent) decide(s Snapshot) (Decision, error) {
	if err := checkGuard(s, ev.ExecutionEpoch, ev.JobID, true, StateMerging); err != nil {
		return Decision{}, err
	}
	steps := slices.Clone(s.Steps)
	pos := slices.IndexFunc(steps, func(st StepSnapshot) bool { return st.Index == ev.StepIndex })
	if pos < 0 {
		return Decision{}, fmt.Errorf("%w: step %d not found", ErrInvalidCommand, ev.StepIndex)
	}
	step, disc := &steps[pos], fmt.Sprintf("step:%d:%s", ev.StepIndex, ev.Kind)
	switch ev.Kind {
	case StepEventDispatched:
		step.DispatchState = DispatchDispatched
		return activeDec(s, StateMerging, s.ExecutionEpoch, AttemptOutcomeInProgress, EventKindStepExecution, disc, s.ActiveJobID, s.ResolvedTransport, "step_dispatched", "", "", "", nil, steps, nil, nil, ev.At), nil
	case StepEventCompleted:
		step.DispatchState, step.ReconcileOutcome = DispatchCompleted, ReconcileConfirmedApplied
		applyStepMeta(step, ev.ActualETag, ev.CTSOutcome, ev.CTSTransport, ev.CTSPackage, "", "", true)
		if len(steps) == 0 || slices.ContainsFunc(steps, func(st StepSnapshot) bool {
			return st.DispatchState != DispatchCompleted && st.DispatchState != DispatchSkippedPriorConfirmed
		}) {
			return activeDec(s, StateMerging, s.ExecutionEpoch, AttemptOutcomeInProgress, EventKindStepExecution, disc, s.ActiveJobID, s.ResolvedTransport, "step_completed", "", "", "", nil, steps, nil, nil, ev.At), nil
		}
		if pendingTRUnresolved(s) {
			block := preserveOrBuildBlock(s, RecoveryReasonTransportUnresolved, "TRANSPORT_CREATE_OUTCOME_UNKNOWN", "pending transport create unresolved at completion", ev.JobID, 0, 0, 0, []int{TransportCreateStepIndex}, ev.At)
			return needsAttentionDec(s, EventKindStepExecution, disc+":transport_unresolved", ev.JobID, s.ResolvedTransport, "sap_pr_merge_blocked", PushOutcomePartial, block.ErrorCode, block.Summary, nil, steps, block, nil, AttemptOutcomeNeedsAttention, ev.At), nil
		}
		expTR := resolveExpectedTransport(s)
		if ctsMiss, ctsUnk, ctsBlk := evaluateStepsCTS(steps, expTR); ctsMiss > 0 || ctsUnk > 0 {
			reason, errCode := RecoveryReasonCTSUnknown, "CTS_UNKNOWN"
			if ctsMiss > 0 {
				reason, errCode = RecoveryReasonCTSMissing, "CTS_MISSING"
			}
			rec, _, _ := countSteps(steps)
			block := makeBlock(s, reason, errCode, "mandatory CTS/E071 confirmation failed on completed steps", expTR, ev.JobID, rec, 0, ctsUnk, ctsBlk, ev.At)
			d := needsAttentionDec(s, EventKindStepExecution, disc+":cts_blocked", ev.JobID, expTR, "sap_pr_merge_cts_blocked", PushOutcomePartial, errCode, block.Summary, nil, steps, block, nil, AttemptOutcomeNeedsAttention, ev.At)
			d.NextTransport = strings.TrimSpace(s.ResolvedTransport)
			return d, nil
		}
		return mergedDec(s, EventKindStepExecution, disc+":merged", ev.JobID, s.ResolvedTransport, "sap_pr_merged", steps, ev.At), nil
	case StepEventFailedPreDispatch:
		if step.DispatchState != DispatchPending && step.DispatchState != DispatchFailedPreDispatch {
			return Decision{}, fmt.Errorf("%w: step %d in %q cannot fail pre-dispatch", ErrInvalidState, step.Index, step.DispatchState)
		}
		priorEv := hasPriorMutationEvidence(steps)
		step.DispatchState, step.ReconcileOutcome, step.ErrorCode, step.Reason = DispatchFailedPreDispatch, ReconcileConfirmedNotApplied, strings.TrimSpace(ev.ErrorCode), strings.TrimSpace(ev.ErrorMessage)
		errCode := trimOr(ev.ErrorCode, "STEP_FAILED_PRE_DISPATCH")
		rec, rem, unk := countSteps(steps)
		if s.HasActiveRecoveryBlock() || s.HasPendingTransportCreate || priorEv {
			reason := RecoveryReasonPartialWrite
			if pendingTRUnresolved(s) {
				reason = RecoveryReasonTransportUnresolved
			} else if unk > 0 {
				reason = RecoveryReasonUnknownMutation
			}
			block := preserveOrBuildBlock(s, reason, errCode, ev.ErrorMessage, ev.JobID, rec, rem, unk, []int{step.Index}, ev.At)
			return needsAttentionDec(s, EventKindStepExecution, disc+":needs_attention", ev.JobID, s.ResolvedTransport, "sap_pr_step_failed_partial", PushOutcomePartial, errCode, ev.ErrorMessage, nil, steps, block, nil, AttemptOutcomeNeedsAttention, ev.At), nil
		}
		if ev.ReversibleNoMutation {
			d := needsAttentionDec(s, EventKindStepExecution, disc+":reversible_needs_attention", ev.JobID, s.ResolvedTransport, "sap_pr_step_failed_reversible", PushOutcomePartial, errCode, ev.ErrorMessage, nil, steps, nil, nil, AttemptOutcomeNeedsAttention, ev.At)
			d.ClearRecoveryBlock = true
			return d, nil
		}
		return revertedOpenDec(s, EventKindStepExecution, disc+":reverted", ev.JobID, s.ResolvedTransport, "sap_pr_step_failed_pre_dispatch", PushOutcomeNotSent, errCode, ev.ErrorMessage, ev.ErrorMessage, steps, nil, ev.At), nil
	case StepEventUncertain:
		step.DispatchState, step.ReconcileOutcome, step.ErrorCode, step.Reason = DispatchUncertain, ReconcileUnknown, strings.TrimSpace(ev.ErrorCode), strings.TrimSpace(ev.ErrorMessage)
		errCode, summary := trimOr(ev.ErrorCode, "RECONCILE_UNKNOWN"), strings.TrimSpace(ev.ErrorMessage)
		rec, rem, unk := countSteps(steps)
		unk = max(1, unk)
		if recJobID := strings.TrimSpace(ev.ReconcileJobID); step.Verifiable && recJobID != "" {
			summary = trimOr(summary, fmt.Sprintf("verifiable step %d had an uncertain write outcome; reconciling SAP state", step.Index))
			block := makeBlock(s, RecoveryReasonReconcileRequired, errCode, summary, s.ResolvedTransport, recJobID, rec, rem, unk, []int{step.Index}, ev.At)
			return activeDec(s, StateReconciling, s.ExecutionEpoch+1, AttemptOutcomeFailed, EventKindStepExecution, disc+":reconcile:"+recJobID, recJobID, s.ResolvedTransport, "pr_changed", "sap_pr_reconcile_started", errCode, summary, map[string]string{"stepIndex": strconv.Itoa(step.Index), "reconcileJobId": recJobID}, steps, block, nil, ev.At), nil
		}
		suf, auditAct, meta, fb := ":needs_attention", "sap_pr_step_uncertain", map[string]string(nil), fmt.Sprintf("step %d had an uncertain write outcome", step.Index)
		if !step.Verifiable {
			suf, auditAct, fb = ":unverifiable", "sap_pr_step_uncertain_unverifiable", fmt.Sprintf("unverifiable step %d (%s) had an uncertain write outcome", step.Index, step.Operation)
			meta = map[string]string{"stepIndex": strconv.Itoa(step.Index), "operation": step.Operation, "verifiable": "false"}
		}
		summary = trimOr(summary, fb)
		block := makeBlock(s, RecoveryReasonUnknownMutation, errCode, summary, s.ResolvedTransport, ev.JobID, rec, rem, unk, []int{step.Index}, ev.At)
		return needsAttentionDec(s, EventKindStepExecution, disc+suf, ev.JobID, s.ResolvedTransport, auditAct, PushOutcomePartial, errCode, summary, meta, steps, block, nil, AttemptOutcomeNeedsAttention, ev.At), nil
	case StepEventConflict:
		step.ReconcileOutcome, step.ErrorCode, step.Reason = ReconcileConflict, strings.TrimSpace(ev.ErrorCode), strings.TrimSpace(ev.ErrorMessage)
		if step.DispatchState == "" || step.DispatchState == DispatchPending {
			step.DispatchState = DispatchFailedPreDispatch
		}
		errCode, reason, pushOut := trimOr(ev.ErrorCode, "STEP_CONFLICT"), RecoveryReasonConflict, PushOutcomeFailed
		rec, rem, _ := countSteps(steps)
		if rec > 0 {
			reason, pushOut = RecoveryReasonPartialWrite, PushOutcomePartial
		}
		block := preserveOrBuildBlock(s, reason, errCode, ev.ErrorMessage, ev.JobID, rec, rem, 0, []int{step.Index}, ev.At)
		return needsAttentionDec(s, EventKindStepExecution, disc, ev.JobID, s.ResolvedTransport, "sap_pr_step_conflict", pushOut, errCode, ev.ErrorMessage, nil, steps, block, nil, AttemptOutcomeNeedsAttention, ev.At), nil
	default:
		return Decision{}, fmt.Errorf("%w: unknown step kind %q", ErrInvalidCommand, ev.Kind)
	}
}

func (ev ReconcileEvidenceEvent) decide(s Snapshot) (Decision, error) {
	if err := checkGuard(s, ev.ExecutionEpoch, ev.JobID, true, StateReconciling); err != nil {
		return Decision{}, err
	}
	steps := slices.Clone(s.Steps)
	effTR, evTR := trimUpper(s.ResolvedTransport), trimUpper(ev.ResolvedTransport)
	if pendingTRUnresolved(s) {
		trCode, trSum := "", ""
		switch {
		case ev.TransportLookupFailed:
			trCode, trSum = "TRANSPORT_LOOKUP_FAILED", "failed to look up pending transport creation in SAP"
		case ev.TransportAmbiguous:
			trCode, trSum = "AMBIGUOUS_CREATED_TRANSPORT", "multiple candidate transports found for pending transport creation"
		case evTR != "" && !strings.HasPrefix(evTR, "$"):
			effTR = evTR
		default:
			trCode, trSum = "TRANSPORT_CREATE_OUTCOME_UNKNOWN", "pending transport creation remains unresolved"
		}
		if trCode != "" {
			rec, rem, unk := countSteps(steps)
			block := makeBlock(s, RecoveryReasonTransportUnresolved, trCode, trSum, effTR, ev.JobID, rec, rem, max(1, unk), []int{TransportCreateStepIndex}, ev.At)
			return needsAttentionDec(s, EventKindReconcileEvidence, "transport_unresolved:"+trCode, ev.JobID, effTR, "sap_pr_reconcile_needs_attention", PushOutcomePartial, trCode, trSum, map[string]string{"pendingTransportCreate": "true"}, steps, block, boolPtr(true), AttemptOutcomeNeedsAttention, ev.At), nil
		}
	} else if effTR == "" && evTR != "" && !strings.HasPrefix(evTR, "$") {
		effTR = evTR
	}
	ctsExpTR := cmp.Or(effTR, resolveExpectedTransport(s))
	var recorded, remaining, conflicts, unknown, ctsMiss, ctsUnk int
	var planIncomplete bool
	blocked, seen := map[int]struct{}{}, make(map[int]bool, len(ev.Steps))
	for _, stEv := range ev.Steps {
		pos := slices.IndexFunc(steps, func(st StepSnapshot) bool { return st.Index == stEv.StepIndex })
		if pos < 0 || seen[stEv.StepIndex] {
			planIncomplete, unknown, blocked[stEv.StepIndex] = true, unknown+1, struct{}{}
			continue
		}
		seen[stEv.StepIndex] = true
		st, out := &steps[pos], stEv.Outcome
		if !out.IsValid() || out == ReconcileUnverified {
			out = ReconcileUnknown
		}
		if !st.Verifiable {
			if out == ReconcileConfirmedNotApplied && st.DispatchState != DispatchPending && st.DispatchState != DispatchFailedPreDispatch {
				out, st.Reason = ReconcileUnknown, "unverifiable_step_not_proven_absent"
			} else if out == ReconcileConfirmedApplied && st.DispatchState != DispatchCompleted && st.DispatchState != DispatchSkippedPriorConfirmed {
				out, st.Reason = ReconcileUnknown, "unverifiable_step_outcome_unknown"
			}
		}
		st.ReconcileOutcome = out
		applyStepMeta(st, stEv.ActualETag, stEv.CTSOutcome, stEv.CTSTransport, stEv.CTSPackage, stEv.ErrorCode, stEv.Reason, false)
		switch out {
		case ReconcileConfirmedApplied:
			recorded++
			if sat, isMiss := isStepCTSSatisfied(*st, ctsExpTR); !sat {
				blocked[st.Index] = struct{}{}
				if isMiss {
					ctsMiss++
				} else {
					ctsUnk++
				}
			}
		case ReconcileConfirmedNotApplied:
			remaining++
		case ReconcileConflict:
			conflicts, blocked[st.Index] = conflicts+1, struct{}{}
		default:
			unknown, blocked[st.Index] = unknown+1, struct{}{}
		}
	}
	if len(steps) == 0 && !ev.VerifiedNoOp {
		planIncomplete, unknown = true, max(1, unknown)
	}
	for i := range steps {
		if !seen[steps[i].Index] {
			planIncomplete, unknown, steps[i].ReconcileOutcome, blocked[steps[i].Index] = true, unknown+1, ReconcileUnknown, struct{}{}
		}
	}
	inspectErr := strings.TrimSpace(ev.InspectErrorCode) != ""
	if inspectErr {
		unknown = max(1, unknown)
	}
	clean := !planIncomplete && !inspectErr && conflicts == 0 && unknown == 0 && ctsMiss == 0 && ctsUnk == 0
	if clean && remaining == 0 && ((len(steps) == 0 && ev.VerifiedNoOp) || (len(steps) > 0 && recorded == len(steps))) {
		return mergedDec(s, EventKindReconcileEvidence, "merged", ev.JobID, effTR, "sap_pr_reconcile_merged", steps, ev.At), nil
	}
	if nextJob := strings.TrimSpace(ev.AutoResumeJobID); clean && remaining > 0 && !s.IsDraft && s.GrantValid && strings.TrimSpace(s.ActiveGrantID) != "" && s.MaxResumeAttempts > 0 && s.ResumeAttempt < s.MaxResumeAttempts && nextJob != "" {
		for i := range steps {
			if steps[i].ReconcileOutcome == ReconcileConfirmedApplied && steps[i].DispatchState != DispatchCompleted {
				steps[i].DispatchState = DispatchSkippedPriorConfirmed
			} else if steps[i].ReconcileOutcome == ReconcileConfirmedNotApplied {
				steps[i].DispatchState = DispatchPending
			}
		}
		nextAtt := s.ResumeAttempt + 1
		d := activeDec(s, StateMerging, s.ExecutionEpoch+1, AttemptOutcomeAutoResuming, EventKindReconcileEvidence, fmt.Sprintf("auto_resume:%d", nextAtt), nextJob, effTR, "pr_changed", "sap_pr_auto_resume", "", "", map[string]string{"resumeAttempt": strconv.Itoa(nextAtt), "maxResumeAttempts": strconv.Itoa(s.MaxResumeAttempts), "recordedSteps": strconv.Itoa(recorded), "remainingSteps": strconv.Itoa(remaining)}, steps, nil, boolPtr(false), ev.At)
		d.ClearRecoveryBlock, d.NextResumeAttempt = true, nextAtt
		return d, nil
	}
	if clean && recorded == 0 && len(steps) > 0 && remaining == len(steps) {
		for i := range steps {
			steps[i].DispatchState, steps[i].ErrorCode, steps[i].Reason = DispatchPending, "", ""
		}
		return revertedOpenDec(s, EventKindReconcileEvidence, "reverted_to_open", ev.JobID, effTR, "sap_pr_reconcile_reverted_to_open", PushOutcomeFailed, "", "", "reconcile confirmed no SAP mutations; reverted to open", steps, boolPtr(false), ev.At), nil
	}
	rawSum := strings.TrimSpace(ev.InspectErrorMessage)
	reason, errCode, summary := RecoveryReasonPendingPublication, "RECONCILE_NEEDS_ATTENTION", rawSum
	switch {
	case inspectErr || unknown > 0 || planIncomplete:
		reason, errCode, summary = RecoveryReasonUnknownMutation, trimOr(ev.InspectErrorCode, "RECONCILE_UNKNOWN"), trimOr(rawSum, "reconciliation encountered unknown or unverifiable step outcomes")
	case ctsMiss > 0:
		reason, errCode, summary = RecoveryReasonCTSMissing, "CTS_MISSING", trimOr(rawSum, "applied steps are missing mandatory CTS/E071 transport confirmation")
	case ctsUnk > 0:
		reason, errCode, summary = RecoveryReasonCTSUnknown, "CTS_UNKNOWN", trimOr(rawSum, "applied steps have unverified CTS/E071 transport status")
	case conflicts > 0:
		reason, errCode, summary = RecoveryReasonConflict, "RECONCILE_CONFLICT", trimOr(rawSum, "reconciliation detected SAP conflict")
		if recorded > 0 {
			reason = RecoveryReasonPartialWrite
		}
	case recorded > 0:
		reason, errCode, summary = RecoveryReasonPartialWrite, "PARTIAL_PUBLICATION", trimOr(rawSum, "partial SAP write requires manual review")
		if s.MaxResumeAttempts > 0 && s.ResumeAttempt >= s.MaxResumeAttempts {
			errCode, summary = "RESUME_ATTEMPTS_EXHAUSTED", trimOr(rawSum, "partial SAP write with auto-resume attempts exhausted")
		}
	}
	block := makeBlock(s, reason, errCode, summary, effTR, ev.JobID, recorded, remaining, unknown, slices.Sorted(maps.Keys(blocked)), ev.At)
	return needsAttentionDec(s, EventKindReconcileEvidence, "needs_attention:"+string(reason), ev.JobID, effTR, "sap_pr_reconcile_needs_attention", PushOutcomePartial, errCode, summary,
		map[string]string{"recoveryReason": string(reason), "recordedSteps": strconv.Itoa(recorded), "remainingSteps": strconv.Itoa(remaining), "unknownSteps": strconv.Itoa(unknown)},
		steps, block, boolPtr(false), AttemptOutcomeNeedsAttention, ev.At), nil
}

func (cmd CancelJobCmd) decide(s Snapshot) (Decision, error) {
	if err := checkGuard(s, cmd.ExecutionEpoch, cmd.JobID, true, StateMerging, StateReconciling); err != nil {
		return Decision{}, err
	}
	summary, reason := trimOr(cmd.Reason, "publication job cancelled"), RecoveryReasonPendingPublication
	rec, rem, unk := countSteps(s.Steps)
	switch {
	case pendingTRUnresolved(s):
		reason, unk = RecoveryReasonTransportUnresolved, max(1, unk)
	case unk > 0 || slices.ContainsFunc(s.Steps, func(st StepSnapshot) bool {
		return st.DispatchState == DispatchDispatched || st.DispatchState == DispatchUncertain
	}):
		reason, unk = RecoveryReasonUnknownMutation, max(1, unk)
	case rec > 0:
		reason = RecoveryReasonPartialWrite
	}
	block := preserveOrBuildBlock(s, reason, "JOB_CANCELLED", summary, cmd.JobID, rec, rem, unk, nil, cmd.At)
	return needsAttentionDec(s, EventKindCancelJob, cmd.JobID, cmd.JobID, s.ResolvedTransport, "sap_pr_job_cancelled", PushOutcomeCancelled, "JOB_CANCELLED", summary,
		map[string]string{"cancelledJobId": strings.TrimSpace(cmd.JobID), "actorId": strings.TrimSpace(cmd.Actor.ID)}, slices.Clone(s.Steps), block, nil, AttemptOutcomeCancelled, cmd.At), nil
}

func (cmd AcceptPartialSapStateCmd) decide(s Snapshot) (Decision, error) {
	if err := checkGuard(s, cmd.ExecutionEpoch, cmd.JobID, false, StateNeedsAttention); err != nil {
		return Decision{}, err
	}
	if strings.TrimSpace(s.ActiveJobID) != "" {
		return Decision{}, fmt.Errorf("%w: active job attached", ErrMergeInProgress)
	}
	if pendingTRUnresolved(s) {
		return Decision{}, fmt.Errorf("%w: unresolved transport", ErrRecoveryBlocked)
	}
	summary := trimOr(cmd.Summary, "partial SAP state accepted; PR reopened")
	d := finishDec(s, StateOpen, AttemptOutcomeAcceptedPartial, EventKindAcceptPartialSapState, strings.TrimSpace(cmd.Actor.ID), "", s.ResolvedTransport, "sap_pr_accept_partial_sap_state", PushOutcomePartial, "", summary, summary, map[string]string{"actorId": strings.TrimSpace(cmd.Actor.ID), "actorKind": strings.TrimSpace(cmd.Actor.Kind)}, slices.Clone(s.Steps), nil, true, nil, cmd.At)
	d.NextResumeAttempt = 0
	return d, nil
}

func closeOrReopen(s Snapshot, nextState PrState, evKind EventKind, auditAct, childReason string, actor Actor, reason string, resetResume bool, at time.Time) Decision {
	eb := newEffectBuilder(s, s.ExecutionEpoch+1, evKind, strings.TrimSpace(actor.ID), "", s.ResolvedTransport, at)
	eb.audit(auditAct, string(nextState), "", reason, map[string]string{"actorId": strings.TrimSpace(actor.ID)})
	eb.ui("pr_changed", nextState)
	eb.childRecheck(childReason)
	d := endDec(s, nextState, AttemptOutcomeNone, slices.Clone(s.Steps), s.ResolvedTransport, eb, nil, false, nil)
	if resetResume {
		d.NextResumeAttempt = 0
	}
	return d
}
func (cmd ClosePRCmd) decide(s Snapshot) (Decision, error) {
	if err := checkGuard(s, cmd.ExecutionEpoch, cmd.JobID, false); err != nil {
		return Decision{}, err
	}
	switch {
	case s.State == StateMerging || s.State == StateReconciling || strings.TrimSpace(s.ActiveJobID) != "":
		return Decision{}, fmt.Errorf("%w: cannot close PR", ErrMergeInProgress)
	case s.State != StateOpen && s.State != StateNeedsAttention:
		return Decision{}, fmt.Errorf("%w: cannot close PR in %q", ErrInvalidState, s.State)
	case s.HasActiveRecoveryBlock() || pendingTRUnresolved(s):
		return Decision{}, fmt.Errorf("%w: recovery blocked", ErrRecoveryBlocked)
	}
	return closeOrReopen(s, StateClosed, EventKindClosePR, "sap_pr_closed", "parent_closed", cmd.Actor, cmd.Reason, false, cmd.At), nil
}
func (cmd ReopenPRCmd) decide(s Snapshot) (Decision, error) {
	if err := checkGuard(s, cmd.ExecutionEpoch, cmd.JobID, false); err != nil {
		return Decision{}, err
	}
	switch {
	case s.State == StateMerging || s.State == StateReconciling:
		return Decision{}, fmt.Errorf("%w: cannot reopen PR", ErrMergeInProgress)
	case (s.State == StateClosed || s.State == StateNeedsAttention) && s.HasActiveRecoveryBlock():
		return Decision{}, fmt.Errorf("%w: recovery blocked", ErrRecoveryBlocked)
	case s.State != StateClosed:
		return Decision{}, fmt.Errorf("%w: cannot reopen PR from %q", ErrInvalidState, s.State)
	}
	return closeOrReopen(s, StateOpen, EventKindReopenPR, "sap_pr_reopened", "parent_reopened", cmd.Actor, cmd.Reason, true, cmd.At), nil
}

func hasPriorMutationEvidence(steps []StepSnapshot) bool {
	return slices.ContainsFunc(steps, func(st StepSnapshot) bool {
		return st.DispatchState == DispatchCompleted || st.DispatchState == DispatchSkippedPriorConfirmed || st.DispatchState == DispatchDispatched || st.DispatchState == DispatchUncertain ||
			st.ReconcileOutcome == ReconcileConfirmedApplied || st.ReconcileOutcome == ReconcileConflict || st.ReconcileOutcome == ReconcileUnknown
	})
}
func countSteps(steps []StepSnapshot) (applied, remaining, unknown int) {
	for _, st := range steps {
		if st.DispatchState == DispatchCompleted || st.DispatchState == DispatchSkippedPriorConfirmed || st.ReconcileOutcome == ReconcileConfirmedApplied {
			applied++
		} else if st.DispatchState == DispatchPending || st.DispatchState == DispatchFailedPreDispatch || st.ReconcileOutcome == ReconcileConfirmedNotApplied {
			remaining++
		}
		if st.DispatchState == DispatchUncertain || st.ReconcileOutcome == ReconcileUnknown {
			unknown++
		}
	}
	return
}
func resolveExpectedTransport(s Snapshot) string {
	for _, raw := range []string{s.ResolvedTransport, s.RequestedTransport} {
		if tr := trimUpper(raw); tr != "" && !strings.HasPrefix(tr, "$") {
			return tr
		}
	}
	return ""
}
func isStepCTSSatisfied(st StepSnapshot, expectedTR string) (satisfied, isMissing bool) {
	want, got := trimUpper(expectedTR), trimUpper(st.CTSTransport)
	switch st.CTSOutcome {
	case CTSConfirmed:
		return got != "" && (want == "" || strings.EqualFold(got, want)), got != "" && want != "" && !strings.EqualFold(got, want)
	case CTSNotRequired:
		return strings.EqualFold(strings.TrimSpace(st.Operation), "sap_delete_editor_buffer") || strings.EqualFold(strings.TrimSpace(st.CTSPackage), "$TMP"), false
	case CTSMissing:
		return false, true
	default:
		return false, false
	}
}
func evaluateStepsCTS(steps []StepSnapshot, expectedTR string) (missing, unknown int, blocked []int) {
	for _, st := range steps {
		if sat, isMiss := isStepCTSSatisfied(st, expectedTR); !sat {
			blocked = append(blocked, st.Index)
			if isMiss {
				missing++
			} else {
				unknown++
			}
		}
	}
	slices.Sort(blocked)
	return
}
func preserveOrBuildBlock(s Snapshot, reason RecoveryBlockReason, errCode, summary, jobID string, rec, rem, unk int, blocked []int, at time.Time) *RecoveryBlock {
	bs := slices.Clone(blocked)
	slices.Sort(bs)
	b := makeBlock(s, reason, errCode, summary, s.ResolvedTransport, jobID, rec, rem, unk, bs, at)
	if !s.HasActiveRecoveryBlock() {
		return b
	}
	p := s.RecoveryBlock
	if p.UnknownSteps > b.UnknownSteps {
		b.UnknownSteps = p.UnknownSteps
		if b.Reason != RecoveryReasonTransportUnresolved {
			b.Reason = RecoveryReasonUnknownMutation
		}
	}
	if p.RecordedSteps > b.RecordedSteps {
		b.RecordedSteps = p.RecordedSteps
		if b.Reason == RecoveryReasonPendingPublication || b.Reason == RecoveryReasonReconcileRequired {
			b.Reason = RecoveryReasonPartialWrite
		}
	}
	if b.Reason == RecoveryReasonPendingPublication && p.Reason != "" && p.Reason != RecoveryReasonReconcileRequired {
		b.Reason = p.Reason
	}
	if len(b.BlockedSteps) == 0 && len(p.BlockedSteps) > 0 {
		b.BlockedSteps = slices.Clone(p.BlockedSteps)
	}
	return b
}
