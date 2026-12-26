package fsm

import (
	"cmp"
	"errors"
	"reflect"
	"slices"
	"testing"
	"time"
)

var (
	tNow    = time.Date(2026, 12, 25, 12, 0, 0, 0, time.UTC)
	tLater  = time.Date(2026, 12, 25, 12, 5, 0, 0, time.UTC)
	tActor  = Actor{Kind: "user", ID: "dev-1", Name: "Developer"}
	tStates = []PrState{StateOpen, StateMerging, StateReconciling, StateNeedsAttention, StateMerged, StateClosed}
)

func mkSnap(st PrState, block ...bool) Snapshot {
	s := Snapshot{
		PRID: "pr-001", PRNumber: 42, WorkspaceID: "ws-1", ProfileID: "prof-dev", CommitOID: "commit-aaa111", State: st, Generation: 1, ExecutionEpoch: 1,
		ActiveGrantID: "grant-1", GrantValid: true, RequestedTransport: "DEVK900100", ResolvedTransport: "DEVK900100", MaxResumeAttempts: 2,
		Steps: []StepSnapshot{
			{Index: 0, Operation: "sap_write_source", ObjectKey: "PROG:ZTEST_PROG", Path: "src/ztest_prog.prog.abap", Verifiable: true, DispatchState: DispatchPending},
			{Index: 1, Operation: "sap_write_source", ObjectKey: "CLAS:ZCL_TEST", Path: "src/zcl_test.clas.abap", Verifiable: true, DispatchState: DispatchPending},
		},
	}
	switch st {
	case StateMerging:
		s.Generation, s.ExecutionEpoch, s.ActiveJobID = 2, 2, "job-merge-1"
	case StateReconciling:
		s.Generation, s.ExecutionEpoch, s.ActiveJobID, s.Steps[0].DispatchState, s.Steps[0].ReconcileOutcome = 3, 3, "job-rec-1", DispatchUncertain, ReconcileUnknown
	case StateNeedsAttention:
		s.Generation, s.ExecutionEpoch, s.GrantValid = 4, 4, false
		if len(block) > 0 && block[0] {
			s.RecoveryBlock = &RecoveryBlock{true, RecoveryReasonPartialWrite, "PARTIAL_PUBLICATION", "partial", s.CommitOID, s.ResolvedTransport, "job-merge-1", 1, 1, 0, []int{1}, tNow}
		}
	}
	return s
}
func mod(s Snapshot, fn func(*Snapshot)) Snapshot { c := s.Clone(); fn(&c); return c }
func assertInv(t *testing.T, d Decision) {
	t.Helper()
	if (d.RecoveryBlock != nil && d.ClearRecoveryBlock) || (d.NextActiveJobID != "" && d.ClearActiveJob) || ((d.NextState == StateMerging || d.NextState == StateReconciling) && (d.NextActiveJobID == "" || d.ClearActiveJob)) {
		t.Fatalf("invariant violation: %+v", d)
	}
	seen := map[string]bool{}
	for _, e := range d.Effects {
		if e.IdempotencyKey == "" || seen[e.IdempotencyKey] {
			t.Fatalf("bad effect key %q", e.IdempotencyKey)
		}
		seen[e.IdempotencyKey] = true
	}
}
func findEff(effs []OutboxEffect, k EffectKind) (OutboxEffect, bool) {
	if i := slices.IndexFunc(effs, func(e OutboxEffect) bool { return e.Kind == k }); i >= 0 {
		return effs[i], true
	}
	return OutboxEffect{}, false
}
func hasEff(effs []OutboxEffect, k EffectKind) bool { _, ok := findEff(effs, k); return ok }
func applyDec(s Snapshot, d Decision) Snapshot {
	n := s.Clone()
	n.State, n.ExecutionEpoch, n.Generation, n.ResumeAttempt, n.GrantValid = d.NextState, d.NextEpoch, n.Generation+d.NextGenerationDelta, d.NextResumeAttempt, n.GrantValid && !d.RevokeGrant
	n.ActiveJobID, n.ResolvedTransport = cmp.Or(d.NextActiveJobID, n.ActiveJobID), cmp.Or(d.NextTransport, n.ResolvedTransport)
	if d.ClearActiveJob {
		n.ActiveJobID = ""
	}
	if d.ClearRecoveryBlock {
		n.RecoveryBlock = nil
	} else if d.RecoveryBlock != nil {
		n.RecoveryBlock = d.RecoveryBlock.Clone()
	}
	if d.PendingTransportCreate != nil {
		n.HasPendingTransportCreate = *d.PendingTransportCreate
	}
	if d.UpdatedSteps != nil {
		n.Steps = slices.Clone(d.UpdatedSteps)
	}
	return n
}
func sm(ep uint64, j, nj, gr string, m MergeStartMode) StartMergeCmd {
	return StartMergeCmd{ep, j, nj, gr, m, tActor, tNow}
}
func se(ep uint64, j string, idx int, k StepExecutionKind) StepExecutionEvent {
	return StepExecutionEvent{ExecutionEpoch: ep, JobID: j, StepIndex: idx, Kind: k, At: tNow}
}
func trEv(ep uint64, j string, out TransportCreateOutcome, tr, rec string) TransportCreateResultEvent {
	return TransportCreateResultEvent{ExecutionEpoch: ep, JobID: j, Outcome: out, Transport: tr, ReconcileJobID: rec, At: tNow}
}
func evC(idx int, out ReconcileOutcome, cts CTSOutcome, tr, pkg string) ReconcileStepEvidence {
	return ReconcileStepEvidence{StepIndex: idx, Outcome: out, CTSOutcome: cts, CTSTransport: tr, CTSPackage: pkg}
}
func recEv(ep uint64, j string, st ...ReconcileStepEvidence) ReconcileEvidenceEvent {
	return ReconcileEvidenceEvent{ExecutionEpoch: ep, JobID: j, Steps: st, At: tNow}
}

func TestDecide_StateMatrixAndGuards(t *testing.T) {
	t.Parallel()
	app2 := []ReconcileStepEvidence{evC(0, ReconcileConfirmedApplied, CTSConfirmed, "DEVK900100", ""), evC(1, ReconcileConfirmedApplied, CTSConfirmed, "DEVK900100", "")}
	for _, r := range []struct {
		name, job    string
		ev           func(Snapshot) Event
		inProg, epUp bool
		allow        []PrState
		wantSt       PrState
		wantOut      AttemptOutcome
	}{
		{"start_init", "", func(s Snapshot) Event { return sm(s.ExecutionEpoch, "", "j1", "", MergeStartInitial) }, true, true, []PrState{StateOpen}, StateMerging, AttemptOutcomeInProgress},
		{"start_man", "", func(s Snapshot) Event { return sm(s.ExecutionEpoch, "", "j1", "", MergeStartManualResume) }, true, true, []PrState{StateOpen, StateNeedsAttention}, StateMerging, AttemptOutcomeInProgress},
		{"start_auto", "ja", func(s Snapshot) Event { return sm(s.ExecutionEpoch, "ja", "j2", s.ActiveGrantID, MergeStartAutoResume) }, false, true, []PrState{StateReconciling}, StateMerging, AttemptOutcomeInProgress},
		{"tr_res", "ja", func(s Snapshot) Event {
			return trEv(s.ExecutionEpoch, "ja", TransportCreateSucceeded, "DEVK900555", "")
		}, false, false, []PrState{StateMerging}, StateMerging, AttemptOutcomeInProgress},
		{"step_disp", "ja", func(s Snapshot) Event { return se(s.ExecutionEpoch, "ja", 0, StepEventDispatched) }, false, false, []PrState{StateMerging}, StateMerging, AttemptOutcomeInProgress},
		{"rec_merge", "jr", func(s Snapshot) Event { return recEv(s.ExecutionEpoch, "jr", app2...) }, false, true, []PrState{StateReconciling}, StateMerged, AttemptOutcomeMerged},
		{"cancel", "ja", func(s Snapshot) Event { return CancelJobCmd{s.ExecutionEpoch, "ja", "user", tActor, tNow} }, false, true, []PrState{StateMerging, StateReconciling}, StateNeedsAttention, AttemptOutcomeCancelled},
		{"accept", "", func(s Snapshot) Event { return AcceptPartialSapStateCmd{s.ExecutionEpoch, "", "ok", tActor, tNow} }, false, true, []PrState{StateNeedsAttention}, StateOpen, AttemptOutcomeAcceptedPartial},
		{"close", "", func(s Snapshot) Event { return ClosePRCmd{s.ExecutionEpoch, "", "superseded", tActor, tNow} }, true, true, []PrState{StateOpen, StateNeedsAttention}, StateClosed, AttemptOutcomeNone},
		{"reopen", "", func(s Snapshot) Event { return ReopenPRCmd{s.ExecutionEpoch, "", "reopen", tActor, tNow} }, true, true, []PrState{StateClosed}, StateOpen, AttemptOutcomeNone},
	} {
		for _, st := range tStates {
			snap := mkSnap(StateOpen)
			snap.State, snap.ActiveJobID = st, r.job
			before := snap.Clone()
			dec, err := Decide(snap, r.ev(snap))
			if !reflect.DeepEqual(snap, before) {
				t.Fatalf("%s/%s mutated", r.name, st)
			}
			if !slices.Contains(r.allow, st) {
				wantErr := ErrInvalidState
				if r.inProg && (st == StateMerging || st == StateReconciling) {
					wantErr = ErrMergeInProgress
				}
				if !errors.Is(err, wantErr) || len(dec.Effects) != 0 {
					t.Fatalf("%s/%s: err=%v want %v", r.name, st, err, wantErr)
				}
				continue
			}
			assertInv(t, dec)
			wantEp := snap.ExecutionEpoch
			if r.epUp {
				wantEp++
			}
			if err != nil || dec.NextState != r.wantSt || dec.AttemptOutcome != r.wantOut || dec.NextEpoch != wantEp || dec.NextGenerationDelta != 1 {
				t.Fatalf("%s/%s: err=%v dec=%+v", r.name, st, err, dec)
			}
		}
	}
	var nilStart *StartMergeCmd
	na := mkSnap(StateNeedsAttention, true)
	guards := []struct {
		snap Snapshot
		ev   Event
		want error
	}{
		{mkSnap(StateOpen), sm(0, "", "j1", "", MergeStartInitial), ErrStaleExecutionEpoch}, {mkSnap(StateOpen), sm(99, "", "j1", "", MergeStartInitial), ErrStaleExecutionEpoch},
		{mkSnap(StateReconciling), sm(3, "x", "j2", "grant-1", MergeStartAutoResume), ErrJobMismatch}, {mkSnap(StateReconciling), sm(3, "", "j2", "grant-1", MergeStartAutoResume), ErrJobMismatch},
		{mkSnap(StateMerging), trEv(1, "job-merge-1", TransportCreateSucceeded, "DEVK900200", ""), ErrStaleExecutionEpoch}, {mkSnap(StateMerging), trEv(2, "x", TransportCreateSucceeded, "DEVK900200", ""), ErrJobMismatch},
		{mkSnap(StateMerging), se(1, "job-merge-1", 0, StepEventCompleted), ErrStaleExecutionEpoch}, {mkSnap(StateMerging), se(2, "x", 0, StepEventCompleted), ErrJobMismatch}, {mkSnap(StateMerging), se(2, "", 0, StepEventDispatched), ErrJobMismatch},
		{mkSnap(StateReconciling), recEv(2, "job-rec-1"), ErrStaleExecutionEpoch}, {mkSnap(StateReconciling), recEv(3, "x"), ErrJobMismatch}, {mkSnap(StateMerging), CancelJobCmd{1, "job-merge-1", "", tActor, tNow}, ErrStaleExecutionEpoch},
		{mkSnap(StateMerging), CancelJobCmd{2, "x", "", tActor, tNow}, ErrJobMismatch}, {na, AcceptPartialSapStateCmd{3, "", "", tActor, tNow}, ErrStaleExecutionEpoch},
		{na, AcceptPartialSapStateCmd{4, "x", "", tActor, tNow}, ErrJobMismatch}, {mkSnap(StateOpen), ClosePRCmd{0, "", "", tActor, tNow}, ErrStaleExecutionEpoch},
		{mod(mkSnap(StateClosed), func(s *Snapshot) { s.ExecutionEpoch = 5 }), ReopenPRCmd{4, "", "", tActor, tNow}, ErrStaleExecutionEpoch},
		{mod(mkSnap(StateOpen), func(s *Snapshot) { s.IsDraft = true }), sm(1, "", "j", "", MergeStartInitial), ErrDraftPR}, {mod(mkSnap(StateReconciling), func(s *Snapshot) { s.IsDraft = true }), sm(3, "job-rec-1", "j", "grant-1", MergeStartAutoResume), ErrDraftPR},
		{mod(mkSnap(StateNeedsAttention), func(s *Snapshot) { s.GrantValid, s.ActiveGrantID, s.IsDraft = true, "g2", true }), sm(4, "", "j", "", MergeStartManualResume), ErrDraftPR},
		{mod(mkSnap(StateOpen), func(s *Snapshot) { s.GrantValid = false }), sm(1, "", "j", "", MergeStartInitial), ErrGrantInvalid}, {mod(mkSnap(StateOpen), func(s *Snapshot) { s.ActiveGrantID = "" }), sm(1, "", "j", "", MergeStartInitial), ErrGrantInvalid},
		{mkSnap(StateOpen), sm(1, "", "j", "x", MergeStartManualResume), ErrGrantInvalid}, {mkSnap(StateReconciling), sm(3, "job-rec-1", "j", "", MergeStartAutoResume), ErrGrantInvalid},
		{mod(mkSnap(StateOpen), func(s *Snapshot) {
			s.RecoveryBlock = &RecoveryBlock{Active: true, Reason: RecoveryReasonUnknownMutation}
		}), sm(1, "", "j", "", MergeStartInitial), ErrRecoveryBlocked},
		{mod(mkSnap(StateReconciling), func(s *Snapshot) { s.RecoveryBlock = &RecoveryBlock{Active: true, Reason: RecoveryReasonCTSMissing} }), sm(3, "job-rec-1", "j", "grant-1", MergeStartAutoResume), ErrRecoveryBlocked},
		{mod(na, func(s *Snapshot) { s.GrantValid, s.ActiveGrantID = true, "g2" }), sm(4, "", "j", "", MergeStartManualResume), ErrRecoveryBlocked},
		{mod(mkSnap(StateOpen), func(s *Snapshot) { s.ResolvedTransport, s.HasPendingTransportCreate = "", true }), sm(1, "", "j", "", MergeStartInitial), ErrRecoveryBlocked},
		{mod(na, func(s *Snapshot) { s.ResolvedTransport, s.HasPendingTransportCreate = "", true }), AcceptPartialSapStateCmd{ExecutionEpoch: 4, Actor: tActor, At: tNow}, ErrRecoveryBlocked},
		{na, ClosePRCmd{ExecutionEpoch: 4, Actor: tActor, At: tNow}, ErrRecoveryBlocked}, {na, ReopenPRCmd{ExecutionEpoch: 4, Actor: tActor, At: tNow}, ErrRecoveryBlocked},
		{mod(mkSnap(StateReconciling), func(s *Snapshot) { s.ResumeAttempt = 2 }), sm(3, "job-rec-1", "j", "grant-1", MergeStartAutoResume), ErrResumeAttemptsExhausted},
		{mkSnap(StateOpen), nil, ErrNilEvent}, {mkSnap(StateOpen), nilStart, ErrNilEvent}, {Snapshot{State: StateOpen}, ClosePRCmd{At: tNow}, ErrInvalidSnapshot}, {Snapshot{PRID: "p1", State: "bogus"}, ClosePRCmd{At: tNow}, ErrInvalidSnapshot},
		{Snapshot{PRID: "p1", State: StateOpen, Generation: -1}, ClosePRCmd{At: tNow}, ErrInvalidSnapshot}, {mkSnap(StateOpen), sm(1, "", "", "", MergeStartInitial), ErrInvalidCommand},
		{mkSnap(StateMerging), se(2, "job-merge-1", 99, StepEventDispatched), ErrInvalidCommand}, {mkSnap(StateOpen), &ClosePRCmd{ExecutionEpoch: 1, Actor: tActor, At: tNow}, nil},
	}
	for _, ds := range []DispatchState{"", DispatchDispatched, DispatchUncertain, DispatchCompleted, DispatchSkippedPriorConfirmed} {
		guards = append(guards, struct {
			snap Snapshot
			ev   Event
			want error
		}{mod(mkSnap(StateMerging), func(s *Snapshot) { s.Steps[0].DispatchState = ds }), se(2, "job-merge-1", 0, StepEventFailedPreDispatch), ErrInvalidState})
	}
	for _, tc := range guards {
		before := tc.snap.Clone()
		dec, err := Decide(tc.snap, tc.ev)
		if !errors.Is(err, tc.want) || !reflect.DeepEqual(tc.snap, before) || (tc.want != nil && !reflect.DeepEqual(dec, Decision{})) {
			t.Fatalf("guard %T: err=%v dec=%+v want %v", tc.ev, err, dec, tc.want)
		}
	}
}

func TestDecide_OutcomesReconcileLifecycleAndDeterminism(t *testing.T) {
	t.Parallel()
	ts := mod(mkSnap(StateMerging), func(s *Snapshot) { s.RequestedTransport, s.ResolvedTransport = "$NEW_TRANSPORT", "" })
	ms := mod(mkSnap(StateMerging), func(s *Snapshot) {
		s.Steps[0].DispatchState, s.Steps[0].ReconcileOutcome, s.Steps[0].CTSOutcome, s.Steps[0].CTSTransport, s.Steps[1].Operation, s.Steps[1].Verifiable = DispatchCompleted, ReconcileConfirmedApplied, CTSConfirmed, "DEVK900100", "sap_write_class_method", false
	})
	msNoTR := mod(ms, func(s *Snapshot) { s.ResolvedTransport = "" })
	for _, tc := range []struct {
		snap   Snapshot
		ev     Event
		wantSt PrState
		reason RecoveryBlockReason
	}{
		{ts, trEv(2, "job-merge-1", TransportCreateSucceeded, "devk900777", ""), StateMerging, ""}, {ts, trEv(2, "job-merge-1", TransportCreateFailedPreDispatch, "", ""), StateOpen, ""},
		{ts, trEv(2, "job-merge-1", TransportCreateUncertain, "", "jrec"), StateReconciling, RecoveryReasonTransportUnresolved}, {ts, trEv(2, "job-merge-1", TransportCreateUncertain, "", ""), StateNeedsAttention, RecoveryReasonTransportUnresolved},
		{mkSnap(StateMerging), se(2, "job-merge-1", 0, StepEventFailedPreDispatch), StateOpen, ""}, {mkSnap(StateMerging), StepExecutionEvent{ExecutionEpoch: 2, JobID: "job-merge-1", StepIndex: 0, Kind: StepEventFailedPreDispatch, ReversibleNoMutation: true, At: tNow}, StateNeedsAttention, ""},
		{mkSnap(StateMerging), StepExecutionEvent{ExecutionEpoch: 2, JobID: "job-merge-1", StepIndex: 0, Kind: StepEventUncertain, ReconcileJobID: "jrec", At: tNow}, StateReconciling, RecoveryReasonReconcileRequired},
		{mkSnap(StateMerging), se(2, "job-merge-1", 0, StepEventUncertain), StateNeedsAttention, RecoveryReasonUnknownMutation}, {mkSnap(StateMerging), se(2, "job-merge-1", 0, StepEventConflict), StateNeedsAttention, RecoveryReasonConflict},
		{ms, se(2, "job-merge-1", 1, StepEventFailedPreDispatch), StateNeedsAttention, RecoveryReasonPartialWrite}, {ms, StepExecutionEvent{ExecutionEpoch: 2, JobID: "job-merge-1", StepIndex: 1, Kind: StepEventUncertain, ReconcileJobID: "jrec", At: tNow}, StateNeedsAttention, RecoveryReasonUnknownMutation},
		{ms, se(2, "job-merge-1", 1, StepEventConflict), StateNeedsAttention, RecoveryReasonPartialWrite}, {msNoTR, StepExecutionEvent{ExecutionEpoch: 2, JobID: "job-merge-1", StepIndex: 1, Kind: StepEventCompleted, CTSOutcome: CTSConfirmed, At: tNow}, StateNeedsAttention, RecoveryReasonCTSUnknown},
		{msNoTR, StepExecutionEvent{ExecutionEpoch: 2, JobID: "job-merge-1", StepIndex: 1, Kind: StepEventCompleted, CTSOutcome: CTSConfirmed, CTSTransport: "DEVK999999", At: tNow}, StateNeedsAttention, RecoveryReasonCTSMissing},
		{msNoTR, StepExecutionEvent{ExecutionEpoch: 2, JobID: "job-merge-1", StepIndex: 1, Kind: StepEventCompleted, CTSOutcome: CTSMissing, At: tNow}, StateNeedsAttention, RecoveryReasonCTSMissing},
	} {
		if d, e := Decide(tc.snap, tc.ev); e != nil || d.NextState != tc.wantSt || (tc.reason != "" && (d.RecoveryBlock == nil || d.RecoveryBlock.Reason != tc.reason)) {
			t.Fatalf("outcome %T: err=%v dec=%+v", tc.ev, e, d)
		} else {
			assertInv(t, d)
		}
	}
	rBase := mkSnap(StateReconciling)
	rs := mod(rBase, func(s *Snapshot) {
		s.RequestedTransport, s.ResolvedTransport, s.HasPendingTransportCreate = "$NEW_TRANSPORT", "", true
	})
	notApp := []ReconcileStepEvidence{{StepIndex: 0, Outcome: ReconcileConfirmedNotApplied}, {StepIndex: 1, Outcome: ReconcileConfirmedNotApplied}}
	ok0, ok1 := evC(0, ReconcileConfirmedApplied, CTSConfirmed, "DEVK900100", ""), evC(1, ReconcileConfirmedApplied, CTSConfirmed, "DEVK900100", "")
	partial := []ReconcileStepEvidence{ok0, {StepIndex: 1, Outcome: ReconcileConfirmedNotApplied}}
	rAtt1, rAtt2, rNoGr, rNoSteps := mod(rBase, func(s *Snapshot) { s.ResumeAttempt = 1 }), mod(rBase, func(s *Snapshot) { s.ResumeAttempt = 2 }), mod(rBase, func(s *Snapshot) { s.GrantValid = false }), mod(rBase, func(s *Snapshot) { s.Steps = nil })
	rChild, rDelBuf := mod(rBase, func(s *Snapshot) { s.HasChildPRs, s.ChildPRIDs = true, []string{"c2", "c1"} }), mod(rBase, func(s *Snapshot) { s.Steps[0].Operation = "sap_delete_editor_buffer" })
	for _, tc := range []struct {
		snap              Snapshot
		ev                ReconcileEvidenceEvent
		st                PrState
		out               AttemptOutcome
		res               int
		rev, clr, atc, ch bool
		reason            RecoveryBlockReason
		code              string
	}{
		{rs, ReconcileEvidenceEvent{TransportAmbiguous: true}, StateNeedsAttention, AttemptOutcomeNeedsAttention, 0, true, false, false, false, RecoveryReasonTransportUnresolved, "AMBIGUOUS_CREATED_TRANSPORT"},
		{rs, ReconcileEvidenceEvent{TransportLookupFailed: true}, StateNeedsAttention, AttemptOutcomeNeedsAttention, 0, true, false, false, false, RecoveryReasonTransportUnresolved, "TRANSPORT_LOOKUP_FAILED"},
		{rs, ReconcileEvidenceEvent{}, StateNeedsAttention, AttemptOutcomeNeedsAttention, 0, true, false, false, false, RecoveryReasonTransportUnresolved, "TRANSPORT_CREATE_OUTCOME_UNKNOWN"},
		{rs, ReconcileEvidenceEvent{ResolvedTransport: "DEVK900888", AutoResumeJobID: "j2", Steps: notApp}, StateMerging, AttemptOutcomeAutoResuming, 1, false, true, false, false, "", ""},
		{rAtt1, ReconcileEvidenceEvent{AutoResumeJobID: "j2", Steps: partial}, StateMerging, AttemptOutcomeAutoResuming, 2, false, true, false, false, "", ""},
		{rAtt2, ReconcileEvidenceEvent{Steps: partial}, StateNeedsAttention, AttemptOutcomeNeedsAttention, 2, true, false, false, false, RecoveryReasonPartialWrite, "RESUME_ATTEMPTS_EXHAUSTED"},
		{rNoGr, ReconcileEvidenceEvent{Steps: partial}, StateNeedsAttention, AttemptOutcomeNeedsAttention, 0, true, false, false, false, RecoveryReasonPartialWrite, ""},
		{rAtt2, ReconcileEvidenceEvent{Steps: notApp}, StateOpen, AttemptOutcomeRevertedToOpen, 2, true, true, false, false, "", ""},
		{rChild, ReconcileEvidenceEvent{Steps: []ReconcileStepEvidence{ok0, evC(1, ReconcileConfirmedApplied, CTSNotRequired, "", "$TMP")}}, StateMerged, AttemptOutcomeMerged, 0, true, true, true, true, "", ""},
		{rBase, ReconcileEvidenceEvent{Steps: []ReconcileStepEvidence{ok0, evC(1, ReconcileConfirmedApplied, CTSMissing, "", "")}}, StateNeedsAttention, AttemptOutcomeNeedsAttention, 0, true, false, false, false, RecoveryReasonCTSMissing, ""},
		{rBase, ReconcileEvidenceEvent{Steps: []ReconcileStepEvidence{evC(0, ReconcileConfirmedApplied, CTSConfirmed, "DEVK999999", ""), ok1}}, StateNeedsAttention, AttemptOutcomeNeedsAttention, 0, true, false, false, false, RecoveryReasonCTSMissing, ""},
		{rBase, ReconcileEvidenceEvent{Steps: []ReconcileStepEvidence{evC(0, ReconcileConfirmedApplied, CTSNotRequired, "", "ZFIN"), ok1}}, StateNeedsAttention, AttemptOutcomeNeedsAttention, 0, true, false, false, false, RecoveryReasonCTSUnknown, ""},
		{rBase, ReconcileEvidenceEvent{Steps: []ReconcileStepEvidence{evC(0, ReconcileConfirmedApplied, CTSNotRequired, "", ""), ok1}}, StateNeedsAttention, AttemptOutcomeNeedsAttention, 0, true, false, false, false, RecoveryReasonCTSUnknown, ""},
		{rDelBuf, ReconcileEvidenceEvent{Steps: []ReconcileStepEvidence{evC(0, ReconcileConfirmedApplied, CTSNotRequired, "", ""), ok1}}, StateMerged, AttemptOutcomeMerged, 0, true, true, true, false, "", ""},
		{rBase, ReconcileEvidenceEvent{Steps: partial}, StateNeedsAttention, AttemptOutcomeNeedsAttention, 0, true, false, false, false, RecoveryReasonPartialWrite, ""},
		{rBase, ReconcileEvidenceEvent{Steps: notApp}, StateOpen, AttemptOutcomeRevertedToOpen, 0, true, true, false, false, "", ""},
		{rBase, ReconcileEvidenceEvent{Steps: []ReconcileStepEvidence{{StepIndex: 0, Outcome: ReconcileConflict}, {StepIndex: 1, Outcome: ReconcileConfirmedNotApplied}}}, StateNeedsAttention, AttemptOutcomeNeedsAttention, 0, true, false, false, false, RecoveryReasonConflict, ""},
		{rBase, ReconcileEvidenceEvent{Steps: partial[:1]}, StateNeedsAttention, AttemptOutcomeNeedsAttention, 0, true, false, false, false, RecoveryReasonUnknownMutation, ""},
		{rNoSteps, ReconcileEvidenceEvent{VerifiedNoOp: true}, StateMerged, AttemptOutcomeMerged, 0, true, true, true, false, "", ""},
		{rNoSteps, ReconcileEvidenceEvent{}, StateNeedsAttention, AttemptOutcomeNeedsAttention, 0, true, false, false, false, RecoveryReasonUnknownMutation, ""},
	} {
		tc.ev.ExecutionEpoch, tc.ev.JobID, tc.ev.At = tc.snap.ExecutionEpoch, tc.snap.ActiveJobID, tNow
		d, err := Decide(tc.snap, tc.ev)
		if err != nil || d.NextState != tc.st || d.AttemptOutcome != tc.out || d.NextResumeAttempt != tc.res || d.RevokeGrant != tc.rev || d.ClearRecoveryBlock != tc.clr ||
			hasEff(d.Effects, EffectTriggerPostATC) != tc.atc || hasEff(d.Effects, EffectTriggerChildRecheck) != tc.ch ||
			(tc.reason != "" && (d.RecoveryBlock == nil || d.RecoveryBlock.Reason != tc.reason)) || (tc.code != "" && d.RecoveryBlock.ErrorCode != tc.code) ||
			(tc.ev.ResolvedTransport != "" && (d.NextTransport != tc.ev.ResolvedTransport || *d.PendingTransportCreate)) {
			t.Fatalf("reconcile: err=%v dec=%+v", err, d)
		}
		assertInv(t, d)
	}
	for _, tc := range []struct {
		ds    DispatchState
		out   ReconcileOutcome
		block bool
	}{
		{"", ReconcileConfirmedNotApplied, true}, {DispatchCompleted, ReconcileConfirmedNotApplied, true}, {DispatchSkippedPriorConfirmed, ReconcileConfirmedNotApplied, true},
		{DispatchDispatched, ReconcileConfirmedNotApplied, true}, {DispatchUncertain, ReconcileConfirmedNotApplied, true}, {"", ReconcileConfirmedApplied, true},
		{DispatchPending, ReconcileConfirmedNotApplied, false}, {DispatchFailedPreDispatch, ReconcileConfirmedNotApplied, false}, {DispatchCompleted, ReconcileConfirmedApplied, false},
	} {
		s := mod(rBase, func(s *Snapshot) {
			s.Steps[0].Operation, s.Steps[0].Verifiable, s.Steps[0].DispatchState, s.Steps[1].DispatchState = "sap_write_class_method", false, tc.ds, DispatchPending
		})
		ev0 := ReconcileStepEvidence{StepIndex: 0, Outcome: tc.out}
		if tc.out == ReconcileConfirmedApplied {
			ev0.CTSOutcome, ev0.CTSTransport = CTSConfirmed, "DEVK900100"
		}
		if d, e := Decide(s, ReconcileEvidenceEvent{ExecutionEpoch: 3, JobID: "job-rec-1", AutoResumeJobID: "j2", Steps: []ReconcileStepEvidence{ev0, {StepIndex: 1, Outcome: ReconcileConfirmedNotApplied}}, At: tNow}); e != nil || (tc.block && (d.NextState != StateNeedsAttention || d.UpdatedSteps[0].ReconcileOutcome != ReconcileUnknown)) || (!tc.block && (d.NextState != StateMerging || d.AttemptOutcome != AttemptOutcomeAutoResuming)) {
			t.Fatalf("unverif %q/%q: %v %+v", tc.ds, tc.out, e, d)
		}
	}
	cs := mod(mkSnap(StateMerging), func(s *Snapshot) {
		s.Steps[0].DispatchState, s.Steps[0].ReconcileOutcome, s.Steps[0].CTSOutcome, s.Steps[1].DispatchState = DispatchCompleted, ReconcileConfirmedApplied, CTSConfirmed, DispatchDispatched
	})
	cDec, err := Decide(cs, CancelJobCmd{cs.ExecutionEpoch, cs.ActiveJobID, "op cancel", tActor, tNow})
	if p, ok := findEff(cDec.Effects, EffectPushOutcomeReport); err != nil || cDec.NextState != StateNeedsAttention || cDec.RecoveryBlock.Reason != RecoveryReasonUnknownMutation || !ok || p.Outcome != PushOutcomeCancelled {
		t.Fatalf("cancel: %v %+v", err, cDec)
	}
	for _, late := range []Event{se(2, "job-merge-1", 1, StepEventCompleted), trEv(2, "job-merge-1", TransportCreateSucceeded, "DEVK900999", ""), recEv(2, "job-merge-1")} {
		if d, e := Decide(applyDec(cs, cDec), late); !errors.Is(e, ErrStaleExecutionEpoch) || len(d.Effects) != 0 {
			t.Fatalf("late %s: %v", late.EventKind(), e)
		}
	}
	if d, e := Decide(mkSnap(StateNeedsAttention, true), AcceptPartialSapStateCmd{4, "", "ok", tActor, tNow}); e != nil || d.NextState != StateOpen || !d.ClearRecoveryBlock || !hasEff(d.Effects, EffectAuditEvent) {
		t.Fatalf("accept: %v %+v", e, d)
	}
	op, closeEv := mod(mkSnap(StateOpen), func(s *Snapshot) { s.HasChildPRs, s.ChildPRIDs = true, []string{"c2", "c1", "c2"} }), ClosePRCmd{ExecutionEpoch: 1, Reason: "closed", Actor: tActor, At: tNow}
	d1, _ := Decide(op, closeEv)
	d2, _ := Decide(op, closeEv)
	if eff, ok := findEff(d2.Effects, EffectTriggerChildRecheck); !ok || !slices.Equal(eff.ChildPRIDs, []string{"c1", "c2"}) || !reflect.DeepEqual(d1, d2) {
		t.Fatalf("close/det: %+v", d2)
	}
	d1.Effects[0].IdempotencyKey = "MUTATED"
	if d3, _ := Decide(op, closeEv); !reflect.DeepEqual(d2, d3) {
		t.Fatal("mutation leaked")
	}
	rs2 := mod(rBase, func(s *Snapshot) { s.MaxResumeAttempts = 0 })
	rev, _ := Decide(rs2, recEv(3, "job-rec-1", notApp...))
	reopened := mod(applyDec(rs2, rev), func(s *Snapshot) { s.GrantValid, s.ActiveGrantID = true, "g-fresh" })
	stDec, _ := Decide(reopened, sm(reopened.ExecutionEpoch, "", "j-fresh", "", MergeStartInitial))
	if fd, e := Decide(applyDec(reopened, stDec), se(stDec.NextEpoch, stDec.NextActiveJobID, 0, StepEventFailedPreDispatch)); e != nil || fd.NextState != StateOpen {
		t.Fatalf("post-reset revert: %v %+v", e, fd)
	}
	s := mod(mkSnap(StateOpen), func(s *Snapshot) {
		s.RequestedTransport, s.ResolvedTransport, s.HasChildPRs, s.ChildPRIDs = "$NEW_TRANSPORT", "", true, []string{"c1"}
	})
	for i, ev := range []Event{
		sm(1, "", "j1", "", MergeStartInitial), trEv(2, "j1", TransportCreateSucceeded, "DEVK901001", ""),
		StepExecutionEvent{ExecutionEpoch: 2, JobID: "j1", StepIndex: 0, Kind: StepEventCompleted, CTSOutcome: CTSConfirmed, CTSTransport: "DEVK901001", At: tNow},
		StepExecutionEvent{ExecutionEpoch: 2, JobID: "j1", StepIndex: 1, Kind: StepEventUncertain, ReconcileJobID: "jr1", ErrorCode: "HTTP_TIMEOUT", At: tNow},
		ReconcileEvidenceEvent{ExecutionEpoch: 3, JobID: "jr1", AutoResumeJobID: "j2", Steps: []ReconcileStepEvidence{evC(0, ReconcileConfirmedApplied, CTSConfirmed, "DEVK901001", ""), {StepIndex: 1, Outcome: ReconcileConfirmedNotApplied}}, At: tLater},
		StepExecutionEvent{ExecutionEpoch: 4, JobID: "j2", StepIndex: 1, Kind: StepEventCompleted, CTSOutcome: CTSConfirmed, CTSTransport: "DEVK901001", At: tLater},
	} {
		d, e := Decide(s, ev)
		if e != nil {
			t.Fatalf("chain[%d]: %v", i, e)
		}
		assertInv(t, d)
		s = applyDec(s, d)
		if i == 5 && (d.NextState != StateMerged || !hasEff(d.Effects, EffectTriggerPostATC) || !hasEff(d.Effects, EffectTriggerChildRecheck)) {
			t.Fatalf("chain final: %+v", d)
		}
	}
}
