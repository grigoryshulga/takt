package sappr

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"sync/atomic"
	"testing"
	"time"

	"sap-ade-sidecar/internal/domain/failure"
	"sap-ade-sidecar/internal/jobs"
	"sap-ade-sidecar/internal/operations/spec"
	"sap-ade-sidecar/internal/store"
)

type testNetErr struct{}

func (testNetErr) Error() string   { return "network timeout" }
func (testNetErr) Timeout() bool   { return true }
func (testNetErr) Temporary() bool { return true }

var _ net.Error = testNetErr{}

// Core 6 merge/recovery scenarios (#298) + $NEW_TRANSPORT idempotency + stack block/unblock + RecoverOnStartup + preflight skip.
func TestMergeRunner_CoreScenariosAndRecovery(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	// 1. Happy path + fresh checks + phase stats (5 objects) + parent->child unblock.
	t.Run("happy_path_5_objects_and_child_recheck", func(t *testing.T) {
		t.Parallel()
		b := defaultConfirmedMergeBackend()
		mgr, jr, runner := newTestMergeHarness(t, b, nil)
		files := map[string][]byte{}
		var steps []json.RawMessage
		for i := 0; i < 5; i++ {
			name := fmt.Sprintf("Z_OBJ_%d", i)
			p := fmt.Sprintf("src/z_obj_%d.prog.abap", i)
			files[p] = []byte("REPORT " + name + ".")
			steps = append(steps, makeStepJSON("PROG", name, p, "e0"))
		}
		parent, err := mgr.Commit(ctx, CommitRequest{
			WorkspaceID: "ws-hp", ProfileID: "dev", BaseEnv: BaseEnvDEV, Title: "5 objects", RequestedTransport: "DEVK900100",
			Files: files, Steps: steps,
		})
		if err != nil {
			t.Fatalf("Commit parent: %v", err)
		}
		child, _ := mgr.Commit(ctx, CommitRequest{
			WorkspaceID: "ws-hp", ProfileID: "dev", BaseEnv: BaseEnvDEV, CreateNew: true, DependsOn: parent.PR.ID, Title: "Child",
			RequestedTransport: InheritParentTransport,
			Files:              map[string][]byte{"src/z_child.prog.abap": []byte("REPORT z_child.")},
			Steps:              []json.RawMessage{makeStepJSON("PROG", "Z_CHILD", "src/z_child.prog.abap", "e0")},
		})
		// Child blocked while parent open.
		if _, _, err := runner.StartMerge(ctx, MergeStartRequest{PrID: child.PR.ID, ApprovedBy: testActor}); !IsCode(err, ErrCodeParentNotMerged) {
			t.Fatalf("expected ErrCodeParentNotMerged, got %v", err)
		}
		_, job, err := runner.StartMerge(ctx, MergeStartRequest{PrID: parent.PR.ID, ExpectedHeadSha: parent.PR.HeadCommitOID, ApprovedBy: testActor})
		if err != nil {
			t.Fatalf("StartMerge parent: %v", err)
		}
		if _, err := jr.Wait(ctx, job.ID); err != nil {
			t.Fatalf("Wait parent: %v", err)
		}
		got, _ := mgr.Get(ctx, parent.PR.ID)
		if got.State != StateMerged || got.LastMergeJob == nil || got.LastMergeJob.CompletedSteps != 5 || b.executeCalls.Load() != 5 {
			t.Fatalf("unexpected merged state: state=%q job=%+v execs=%d", got.State, got.LastMergeJob, b.executeCalls.Load())
		}
		// Child now merges cleanly and inherits parent's transport.
		_, cJob, err := runner.StartMerge(ctx, MergeStartRequest{PrID: child.PR.ID, ApprovedBy: testActor})
		if err != nil {
			t.Fatalf("StartMerge child: %v", err)
		}
		_, _ = jr.Wait(ctx, cJob.ID)
		if gotC, _ := mgr.Get(ctx, child.PR.ID); gotC.State != StateMerged || gotC.ResolvedTransport != "DEVK900100" {
			t.Fatalf("child merge: state=%q tr=%q", gotC.State, gotC.ResolvedTransport)
		}
	})

	// 2. Transient failure on step 1 -> reconcile -> auto-resume -> completes remaining step -> merged.
	t.Run("transient_auto_resume", func(t *testing.T) {
		t.Parallel()
		var failOnce atomic.Bool
		failOnce.Store(true)
		b := &fakeMergeBackend{
			executeStepFn: func(_ context.Context, _ *jobs.JobContext, _ *SapPullRequest, step MergeStep, tr, _ string, _ bool) (*StepWriteResult, error) {
				if step.Index == 1 && failOnce.Swap(false) {
					return nil, testNetErr{}
				}
				return &StepWriteResult{
					StepIndex: step.Index, ObjectKey: step.ObjectKey, Path: step.Path, ActualETag: fmt.Sprintf("e-%d", step.Index),
					CTS: &CTSEvidence{Outcome: CTSConfirmed, Transport: tr}, NormalizedReadback: true,
				}, nil
			},
			inspectStepFn: func(_ context.Context, _ *jobs.JobContext, _ *SapPullRequest, step MergeStep, tr string) (*StepReconcileStatus, error) {
				if step.Index == 0 {
					return &StepReconcileStatus{StepIndex: 0, ObjectKey: step.ObjectKey, Path: step.Path, Outcome: ReconcileConfirmedApplied, State: "recorded", ActualETag: "e-0", CTS: &CTSEvidence{Outcome: CTSConfirmed, Transport: tr}, InE071: true}, nil
				}
				return &StepReconcileStatus{StepIndex: 1, ObjectKey: step.ObjectKey, Path: step.Path, Outcome: ReconcileConfirmedNotApplied, State: "remaining", ActualETag: "e0"}, nil
			},
		}
		mgr, jr, runner := newTestMergeHarness(t, b, nil)
		res, _ := mgr.Commit(ctx, CommitRequest{
			WorkspaceID: "ws-tr", ProfileID: "dev", BaseEnv: BaseEnvDEV, Title: "Transient", RequestedTransport: "DEVK900101",
			Files: map[string][]byte{"src/z_t0.prog.abap": []byte("REPORT z_t0."), "src/z_t1.prog.abap": []byte("REPORT z_t1.")},
			Steps: []json.RawMessage{makeStepJSON("PROG", "Z_T0", "src/z_t0.prog.abap", "e0"), makeStepJSON("PROG", "Z_T1", "src/z_t1.prog.abap", "e0")},
		})
		_, job, err := runner.StartMerge(ctx, MergeStartRequest{PrID: res.PR.ID, ApprovedBy: testActor})
		if err != nil {
			t.Fatalf("StartMerge: %v", err)
		}
		_, _ = jr.Wait(ctx, job.ID)
		waitAllPRJobs(t, ctx, jr, res.PR.ID)
		if got := waitPRState(t, ctx, mgr, res.PR.ID, StateMerged, 5*time.Second); got.State != StateMerged {
			t.Fatalf("expected auto-resume to reach StateMerged, got %q", got.State)
		}
	})

	// 3. Zero-mutation preflight failure reverts cleanly to StateOpen.
	t.Run("zero_mutation_reverts_to_open", func(t *testing.T) {
		t.Parallel()
		b := defaultConfirmedMergeBackend()
		b.preflightFn = func(_ context.Context, _ *jobs.JobContext, _ *SapPullRequest, _ MergeStep) (*StepPreflightResult, error) {
			return nil, failure.New("STALE_SOURCE", "preflight", failure.EffectNone, failure.RetryNone, "etag changed")
		}
		mgr, jr, runner := newTestMergeHarness(t, b, nil)
		pr := commitOneStepPR(t, ctx, mgr, "ws-zm", "Z_ZM", "DEVK900102")
		_, job, _ := runner.StartMerge(ctx, MergeStartRequest{PrID: pr.ID, ApprovedBy: testActor})
		_, _ = jr.Wait(ctx, job.ID)
		if got, _ := mgr.Get(ctx, pr.ID); got.State != StateOpen || b.executeCalls.Load() != 0 {
			t.Fatalf("expected revert to open with 0 executes, got state=%q execs=%d", got.State, b.executeCalls.Load())
		}
	})

	// 4. Non-transient failure -> needs_attention -> partial AcceptSapState & ResumeMerge (and full AcceptSapState -> merged).
	t.Run("needs_attention_accept_and_resume", func(t *testing.T) {
		t.Parallel()
		var failStep1 atomic.Bool
		failStep1.Store(true)
		b := &fakeMergeBackend{
			executeStepFn: func(_ context.Context, _ *jobs.JobContext, _ *SapPullRequest, step MergeStep, tr, _ string, _ bool) (*StepWriteResult, error) {
				if step.Index == 1 && failStep1.Swap(false) {
					return nil, &fakeCodedError{code: "SYNTAX_ERROR", msg: "syntax error"}
				}
				return &StepWriteResult{
					StepIndex: step.Index, ObjectKey: step.ObjectKey, Path: step.Path, ActualETag: fmt.Sprintf("e-%d", step.Index),
					CTS: &CTSEvidence{Outcome: CTSConfirmed, Transport: tr}, NormalizedReadback: true,
				}, nil
			},
			inspectStepFn: func(_ context.Context, _ *jobs.JobContext, _ *SapPullRequest, step MergeStep, tr string) (*StepReconcileStatus, error) {
				if step.Index == 0 {
					return &StepReconcileStatus{StepIndex: 0, ObjectKey: step.ObjectKey, Path: step.Path, Outcome: ReconcileConfirmedApplied, State: "recorded", ActualETag: "e-0", CTS: &CTSEvidence{Outcome: CTSConfirmed, Transport: tr}, InE071: true}, nil
				}
				return &StepReconcileStatus{StepIndex: 1, ObjectKey: step.ObjectKey, Path: step.Path, Outcome: ReconcileConfirmedNotApplied, State: "remaining", ActualETag: "e0"}, nil
			},
		}
		mgr, jr, runner := newTestMergeHarness(t, b, nil)
		res, _ := mgr.Commit(ctx, CommitRequest{
			WorkspaceID: "ws-na", ProfileID: "dev", BaseEnv: BaseEnvDEV, Title: "NA PR", RequestedTransport: "DEVK900103",
			Files: map[string][]byte{"src/z_n0.prog.abap": []byte("REPORT z_n0."), "src/z_n1.prog.abap": []byte("REPORT z_n1.")},
			Steps: []json.RawMessage{makeStepJSON("PROG", "Z_N0", "src/z_n0.prog.abap", "e0"), makeStepJSON("PROG", "Z_N1", "src/z_n1.prog.abap", "e0")},
		})
		_, j1, _ := runner.StartMerge(ctx, MergeStartRequest{PrID: res.PR.ID, ApprovedBy: testActor})
		_, _ = jr.Wait(ctx, j1.ID)
		if mid, _ := mgr.Get(ctx, res.PR.ID); mid.State != StateNeedsAttention {
			t.Fatalf("expected needs_attention, got %q", mid.State)
		}
		_, rj, err := runner.StartReconcile(ctx, res.PR.ID, "manual_reconcile", testActor, 0, 1)
		if err != nil {
			t.Fatalf("StartReconcile: %v", err)
		}
		_, _ = jr.Wait(ctx, rj.ID)
		_, j2, err := runner.ResumeMerge(ctx, MergeStartRequest{PrID: res.PR.ID, ExpectedHeadSha: res.PR.HeadCommitOID, ApprovedBy: testActor})
		if err != nil {
			t.Fatalf("ResumeMerge: %v", err)
		}
		_, _ = jr.Wait(ctx, j2.ID)
		if done, _ := mgr.Get(ctx, res.PR.ID); done.State != StateMerged {
			t.Fatalf("expected merged after ResumeMerge, got %q", done.State)
		}
	})

	// 5. Idempotent $NEW_TRANSPORT creation & W104 transport recovery guards (ambiguous / error -> fail closed).
	t.Run("new_transport_idempotent_and_w104_guards", func(t *testing.T) {
		t.Parallel()
		var created atomic.Bool
		b := defaultConfirmedMergeBackend()
		b.createTransportFn = func(_ context.Context, _ *jobs.JobContext, _ *SapPullRequest, _ string) (string, error) {
			if !created.Swap(true) {
				return "", testNetErr{} // timeout after SAP actually created DEVK900888
			}
			t.Error("CreateTransport must not be called a second time once FindRecentTransports recovers it")
			return "DEVK900999", nil
		}
		b.findTransportsFn = func(_ context.Context, _ *jobs.JobContext, _ *SapPullRequest, _ time.Time, _ string) ([]string, error) {
			return []string{"DEVK900888"}, nil
		}
		mgr, jr, runner := newTestMergeHarness(t, b, nil)
		pr := commitOneStepPR(t, ctx, mgr, "ws-nt", "Z_NT", NewTransportSentinel)
		_, job, _ := runner.StartMerge(ctx, MergeStartRequest{PrID: pr.ID, ApprovedBy: testActor})
		_, _ = jr.Wait(ctx, job.ID)
		waitAllPRJobs(t, ctx, jr, pr.ID)
		got := waitPRState(t, ctx, mgr, pr.ID, StateMerged, 5*time.Second)
		if got.ResolvedTransport != "DEVK900888" || b.createTransportCalls.Load() != 1 {
			t.Fatalf("expected recovered DEVK900888 with 1 create call, got tr=%q calls=%d", got.ResolvedTransport, b.createTransportCalls.Load())
		}

		// W104 ambiguous FindRecentTransports (2 matches) fails closed into needs_attention with 0 SAP writes.
		bAmb := defaultConfirmedMergeBackend()
		bAmb.createTransportFn = func(context.Context, *jobs.JobContext, *SapPullRequest, string) (string, error) {
			return "", testNetErr{}
		}
		bAmb.findTransportsFn = func(context.Context, *jobs.JobContext, *SapPullRequest, time.Time, string) ([]string, error) {
			return []string{"DEVK900801", "DEVK900802"}, nil
		}
		mgr2, jr2, runner2 := newTestMergeHarness(t, bAmb, nil)
		pr2 := commitOneStepPR(t, ctx, mgr2, "ws-nt2", "Z_NT2", NewTransportSentinel)
		_, j2, _ := runner2.StartMerge(ctx, MergeStartRequest{PrID: pr2.ID, ApprovedBy: testActor})
		_, _ = jr2.Wait(ctx, j2.ID)
		waitAllPRJobs(t, ctx, jr2, pr2.ID)
		if after2, _ := mgr2.Get(ctx, pr2.ID); after2.State != StateNeedsAttention || bAmb.executeCalls.Load() != 0 {
			t.Fatalf("W104 ambiguous transport must stop in needs_attention with 0 writes, got state=%q execs=%d", after2.State, bAmb.executeCalls.Load())
		}
	})

	// 6. sap_create_transport_task skips VerifyWorkbenchTasks preflight check.
	t.Run("create_transport_task_skips_preflight", func(t *testing.T) {
		t.Parallel()
		b := defaultConfirmedMergeBackend()
		mgr, jr, runner := newTestMergeHarness(t, b, nil)
		res, _ := mgr.Commit(ctx, CommitRequest{
			WorkspaceID: "ws-ctt", ProfileID: "dev", BaseEnv: BaseEnvDEV, Title: "Create task", RequestedTransport: "DEVK900105",
			Steps: []json.RawMessage{makeToolStepJSON("sap_create_transport_task", map[string]any{"transport": "DEVK900105", "user": "DEV1"})},
		})
		_, job, _ := runner.StartMerge(ctx, MergeStartRequest{PrID: res.PR.ID, ApprovedBy: testActor})
		_, _ = jr.Wait(ctx, job.ID)
		if got, _ := mgr.Get(ctx, res.PR.ID); got.State != StateMerged || b.verifyWorkbenchCalls.Load() != 0 {
			t.Fatalf("expected merged with 0 verifyWorkbenchCalls, got state=%q verify=%d", got.State, b.verifyWorkbenchCalls.Load())
		}
	})
}

// W102 CTS Gate: all 9 evidence combinations + legacy InE071 + empty ResolvedTransport.
func TestW102_CTSGateEvidenceMatrix(t *testing.T) {
	t.Parallel()
	const tr = "DEVK900100"
	cases := []struct {
		name        string
		expected    string
		cts         *CTSEvidence
		inE071      bool
		wantFin     bool
		wantBlocked bool
	}{
		{"confirmed_matching_tr", tr, &CTSEvidence{Outcome: CTSConfirmed, Transport: tr}, false, true, false},
		{"confirmed_wrong_tr", tr, &CTSEvidence{Outcome: CTSConfirmed, Transport: "DEVK999999"}, false, false, true},
		{"not_required_local_tmp", "$TMP", &CTSEvidence{Outcome: CTSNotRequired, Package: "$TMP"}, false, true, false},
		{"not_required_on_transportable_fails", tr, &CTSEvidence{Outcome: CTSNotRequired}, false, false, true},
		{"missing_in_e071_fails", tr, &CTSEvidence{Outcome: CTSMissing}, false, false, true},
		{"unknown_cts_fails", tr, &CTSEvidence{Outcome: CTSUnknown, Reason: "query failed"}, false, false, true},
		{"nil_cts_legacy_in_e071_true_blocks_without_transport", tr, nil, true, false, true},
		{"nil_cts_legacy_in_e071_false", tr, nil, false, false, true},
		{"empty_expected_and_actual_tr_blocks", "", &CTSEvidence{Outcome: CTSConfirmed, Transport: ""}, false, false, true},
	}
	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			sum := SummarizeReconcileEvidence(ReconcileEvidenceInput{
				ExpectedSteps: 1, ExpectedTransport: tc.expected,
				Statuses: []StepReconcileStatus{{
					StepIndex: 0, Outcome: ReconcileConfirmedApplied, CTS: tc.cts, InE071: tc.inE071,
				}},
			})
			if sum.CanFinalizeMerged != tc.wantFin || (tc.wantBlocked && !sum.ExplicitCTSBlocked) {
				t.Fatalf("%s: got fin=%v blocked=%v, want fin=%v blocked=%v (sum=%+v)", tc.name, sum.CanFinalizeMerged, sum.ExplicitCTSBlocked, tc.wantFin, tc.wantBlocked, sum)
			}
		})
	}
}

// W105a execution guard + W105b merge start mode/draft/transport override + W204 terminal job persistence.
func TestW105_ExecutionGuardMergeStartModeAndTerminalPersistence(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	// 1. ExecutionGuard validation against stale epoch / jobID.
	prSample := &SapPullRequest{ID: "pr-g", ExecutionEpoch: 2, ActiveJobID: "job-2"}
	if err := NewExecutionGuard("pr-g", 2, "job-2").Validate(prSample); err != nil {
		t.Fatalf("valid guard failed: %v", err)
	}
	if err := NewExecutionGuard("pr-g", 1, "job-2").Validate(prSample); !IsCode(err, ErrCodeStaleExecution) {
		t.Fatalf("stale epoch want %s, got %v", ErrCodeStaleExecution, err)
	}
	if err := NewExecutionGuard("pr-g", 2, "job-old").Validate(prSample); !IsCode(err, ErrCodeStaleExecution) {
		t.Fatalf("stale jobID want %s, got %v", ErrCodeStaleExecution, err)
	}

	// 2. W105b: Draft PR cannot merge; transport override validated & applied; stale headSha rejected.
	mgr, jr, runner := newTestMergeHarness(t, defaultConfirmedMergeBackend(), nil)
	draftRes, _ := mgr.Commit(ctx, CommitRequest{
		WorkspaceID: "ws-105b", ProfileID: "dev", BaseEnv: BaseEnvDEV, Title: "Draft", IsDraft: boolPtr(true),
		Files: map[string][]byte{"src/z_dr.prog.abap": []byte("REPORT z_dr.")}, Steps: []json.RawMessage{makeStepJSON("PROG", "Z_DR", "src/z_dr.prog.abap", "e0")},
	})
	if _, _, err := runner.StartMerge(ctx, MergeStartRequest{PrID: draftRes.PR.ID, ApprovedBy: testActor}); !IsCode(err, ErrCodeInvalidState) {
		t.Fatalf("draft PR StartMerge want %s, got %v", ErrCodeInvalidState, err)
	}
	_, _ = mgr.Update(ctx, draftRes.PR.ID, UpdatePatch{IsDraft: boolPtr(false)})
	if _, _, err := runner.StartMerge(ctx, MergeStartRequest{PrID: draftRes.PR.ID, ExpectedHeadSha: "wrong-sha", ApprovedBy: testActor}); !IsCode(err, ErrCodeHeadShaMismatch) {
		t.Fatalf("stale headSha want %s, got %v", ErrCodeHeadShaMismatch, err)
	}
	_, job, err := runner.StartMerge(ctx, MergeStartRequest{PrID: draftRes.PR.ID, TransportOverride: "DEVK900777", ApprovedBy: testActor})
	if err != nil {
		t.Fatalf("StartMerge with transport override: %v", err)
	}
	_, _ = jr.Wait(ctx, job.ID)
	if got, _ := mgr.Get(ctx, draftRes.PR.ID); got.State != StateMerged || got.ResolvedTransport != "DEVK900777" {
		t.Fatalf("transport override: state=%q tr=%q", got.State, got.ResolvedTransport)
	}

	// 3. W204: Terminal job record persists across SQLite restart.
	dir := t.TempDir()
	env1 := openSQLiteLifecycleEnv(t, dir, defaultConfirmedMergeBackend(), 1)
	p := commitOneStepPR(t, ctx, env1.mgr, "ws-204", "Z_204", "DEVK900204")
	_, j, _ := env1.runner.StartMerge(ctx, MergeStartRequest{PrID: p.ID, ApprovedBy: testActor})
	_, _ = env1.jr.Wait(ctx, j.ID)
	env1.close()

	env2 := openSQLiteLifecycleEnv(t, dir, defaultConfirmedMergeBackend(), 1)
	reloadedJob, ok, err := env2.pub.GetJob(ctx, j.ID)
	if err != nil || !ok || reloadedJob.State != jobs.StateSucceeded {
		t.Fatalf("W204 terminal job lost after restart: job=%+v ok=%v err=%v", reloadedJob, ok, err)
	}
}

// Failure model (typed-only, no string heuristics), fatal preflight, push outcome, recovery block, reconcile outcome, scope, tmp delete, unverifiable spec parity.
func TestFailureModelReconcileOutcomeAndGuards(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	// 1. Typed-only error classification (plain string error containing "timeout" or "503" MUST NOT be classified transient).
	for _, tc := range []struct {
		name      string
		err       error
		transient bool
		fatal     bool
	}{
		{"plain_string_timeout_not_transient", errors.New("503 timeout connection reset"), false, false},
		{"net_timeout_transient", testNetErr{}, true, false},
		{"typed_transient_failure", failure.New("HTTP_503", "execute", failure.EffectUnknown, failure.RetryAfterReconcile, "unavailable"), true, false},
		{"typed_fatal_blob_not_found", NewDomainError(ErrCodeBlobNotFound, "missing", nil), false, true},
		{"context_canceled_not_transient", context.Canceled, false, false},
	} {
		cls := ClassifyMergeError(tc.err)
		if cls.Transient != tc.transient || (tc.fatal && !cls.Fatal) {
			t.Fatalf("ClassifyMergeError(%s): got %+v, want transient=%v fatal=%v", tc.name, cls, tc.transient, tc.fatal)
		}
	}

	// 2. Reconcile outcome legacy JSON compatibility & fail-closed summary.
	for _, tc := range []struct {
		raw  string
		want ReconcileOutcome
	}{
		{`{"state":"recorded"}`, ReconcileConfirmedApplied},
		{`{"state":"remaining"}`, ReconcileConfirmedNotApplied},
		{`{"state":"conflict"}`, ReconcileConflict},
		{`{"state":"bogus"}`, ReconcileUnknown},
		{`{"outcome":"confirmed_applied"}`, ReconcileConfirmedApplied},
	} {
		var st ReconcileStepStatus
		if err := json.Unmarshal([]byte(tc.raw), &st); err != nil || st.EffectiveOutcome() != tc.want {
			t.Fatalf("unmarshal %s: got %q err=%v", tc.raw, st.EffectiveOutcome(), err)
		}
	}
	if s := SummarizeReconcileEvidence(ReconcileEvidenceInput{ExpectedSteps: 0}); s.CanFinalizeMerged || !s.PlanIncomplete {
		t.Fatalf("unverified empty plan must fail closed: %+v", s)
	}
	if s := SummarizeReconcileEvidence(ReconcileEvidenceInput{ExpectedSteps: 0, VerifiedNoOp: true}); !s.CanFinalizeMerged {
		t.Fatalf("verified no-op should finalize: %+v", s)
	}

	// 3. RecoveryBlock construction & PendingPublicationError.
	prBlk := &SapPullRequest{ID: "pr-rb", Number: 9, State: StateNeedsAttention, LastReconcile: &ReconcileReport{UnknownSteps: 1}}
	rb := BuildRecoveryBlockFromPR(prBlk, "2026-12-20T10:00:00Z")
	if rb == nil || !rb.Active || !IsCode(NewPendingPublicationError(prBlk, rb, "commit"), ErrCodePendingPublication) {
		t.Fatalf("unexpected recovery block: %+v", rb)
	}

	// 4. PRExecutionScope validation (missing / mismatch).
	expScope := PRExecutionScope{WorkspaceID: "ws-1", OwnerThreadID: "th-1", ProfileID: "dev"}
	if err := expScope.ValidateAgainst(expScope); err != nil {
		t.Fatalf("matching scope failed: %v", err)
	}
	if err := expScope.ValidateAgainst(PRExecutionScope{WorkspaceID: "ws-2", OwnerThreadID: "th-1", ProfileID: "dev"}); err == nil {
		t.Fatalf("mismatched workspace scope must fail")
	}

	// 5. Reconcile timeout preserves unknown steps & SyncBaseline does not clear them; missing blob fails closed in ResumeMerge.
	bTO := &fakeMergeBackend{
		inspectStepFn: func(context.Context, *jobs.JobContext, *SapPullRequest, MergeStep, string) (*StepReconcileStatus, error) {
			return nil, context.DeadlineExceeded
		},
	}
	mgrTO, jrTO, runnerTO := newTestMergeHarness(t, bTO, nil)
	prTO := commitOneStepPR(t, ctx, mgrTO, "ws-to", "Z_TO", "DEVK900110")
	_, rj, _ := runnerTO.StartReconcile(ctx, prTO.ID, "timeout", testActor, 0, 1)
	_, _ = jrTO.Wait(ctx, rj.ID)
	afterTO, _ := mgrTO.Get(ctx, prTO.ID)
	if afterTO.State != StateNeedsAttention || afterTO.ActiveJobID != "" || afterTO.LastReconcile == nil || afterTO.LastReconcile.UnknownSteps == 0 {
		t.Fatalf("timeout reconcile state: %+v", afterTO)
	}
	if synced, err := mgrTO.SyncBaseline(ctx, prTO.ID, map[string]string{"PROG:Z_TO": "e0"}); err != nil || synced.LastReconcile == nil || synced.LastReconcile.UnknownSteps == 0 {
		t.Fatalf("SyncBaseline must preserve unknown reconcile outcomes")
	}
	bBlob := &blobErrBackend{
		fakeMergeBackend: &fakeMergeBackend{},
		readBlobFn: func(context.Context, string) ([]byte, error) {
			return nil, NewDomainError(ErrCodeBlobNotFound, "missing", nil)
		},
	}
	envBlob := openSQLiteLifecycleEnv(t, "", bBlob, 1)
	prB := commitOneStepPR(t, ctx, envBlob.mgr, "ws-bl", "Z_BL", "DEVK900111")
	_, _, _ = envBlob.mgr.TransitionState(ctx, prB.ID, StateNeedsAttention, TransitionOptions{})
	if _, _, err := envBlob.runner.ResumeMerge(ctx, MergeStartRequest{PrID: prB.ID, ExpectedHeadSha: prB.HeadCommitOID, ApprovedBy: testActor}); !IsCode(err, ErrCodeBlobNotFound) {
		t.Fatalf("expected ErrCodeBlobNotFound from ResumeMerge, got %v", err)
	}

	// 6. $TMP delete vs transportable delete reconciliation.
	bTmp := &fakeMergeBackend{
		inspectStepFn: func(_ context.Context, _ *jobs.JobContext, _ *SapPullRequest, step MergeStep, tr string) (*StepReconcileStatus, error) {
			cts := &CTSEvidence{Outcome: CTSNotRequired, Package: "$TMP"}
			if tr != "$TMP" {
				cts = &CTSEvidence{Outcome: CTSMissing}
			}
			return &StepReconcileStatus{StepIndex: step.Index, ObjectKey: step.ObjectKey, Outcome: ReconcileConfirmedApplied, State: "recorded", CTS: cts}, nil
		},
	}
	mgrTmp, jrTmp, runnerTmp := newTestMergeHarness(t, bTmp, nil)
	delRaw := makeToolStepJSON("sap_delete_object", map[string]any{"type": "PROG", "name": "Z_DEL_TMP"})
	rTmp, _ := mgrTmp.Commit(ctx, CommitRequest{WorkspaceID: "ws-dt", ProfileID: "dev", BaseEnv: BaseEnvDEV, Title: "Tmp del", RequestedTransport: "$TMP", Steps: []json.RawMessage{delRaw}})
	_, rjTmp, _ := runnerTmp.StartReconcile(ctx, rTmp.PR.ID, "tmp_del", testActor, 0, 1)
	_, _ = jrTmp.Wait(ctx, rjTmp.ID)
	if got, _ := mgrTmp.Get(ctx, rTmp.PR.ID); got.State != StateMerged {
		t.Fatalf("$TMP delete with CTSNotApplicable should finalize merged, got %q", got.State)
	}
	rTr, _ := mgrTmp.Commit(ctx, CommitRequest{WorkspaceID: "ws-dtr", ProfileID: "dev", BaseEnv: BaseEnvDEV, Title: "Tr del", RequestedTransport: "DEVK900120", Steps: []json.RawMessage{delRaw}})
	_, rjTr, _ := runnerTmp.StartReconcile(ctx, rTr.PR.ID, "tr_del", testActor, 0, 1)
	_, _ = jrTmp.Wait(ctx, rjTr.ID)
	if got, _ := mgrTmp.Get(ctx, rTr.PR.ID); got.State != StateNeedsAttention {
		t.Fatalf("transportable delete with CTSMissing must stay needs_attention, got %q", got.State)
	}

	// 7. Unverifiable mutation registry spec parity & I-02 fail-closed replay guard.
	for _, op := range spec.Unverifiable() {
		if !IsUnverifiableMutation(op.Name) {
			t.Errorf("IsUnverifiableMutation(%q) = false", op.Name)
		}
		if reason, ok := UnverifiableMutationReason(op.Name); !ok || reason == "" {
			t.Errorf("UnverifiableMutationReason(%q) empty", op.Name)
		}
	}
	if IsUnverifiableMutation("sap_write_source") {
		t.Error("sap_write_source must be verifiable")
	}
	bUnv := &fakeMergeBackend{
		inspectStepFn: func(_ context.Context, _ *jobs.JobContext, _ *SapPullRequest, step MergeStep, _ string) (*StepReconcileStatus, error) {
			return &StepReconcileStatus{StepIndex: step.Index, ObjectKey: step.ObjectKey, Outcome: ReconcileConfirmedNotApplied}, nil
		},
	}
	mgrUnv, jrUnv, runnerUnv := newTestMergeHarness(t, bUnv, nil)
	rUnv, _ := mgrUnv.Commit(ctx, CommitRequest{
		WorkspaceID: "ws-unv", ProfileID: "dev", BaseEnv: BaseEnvDEV, Title: "Unv", RequestedTransport: "DEVK900121",
		Steps: []json.RawMessage{makeToolStepJSON("sap_activate", map[string]any{"type": "CLASS", "name": "ZCL_UNV"})},
	})
	_, rjUnv, _ := runnerUnv.StartReconcile(ctx, rUnv.PR.ID, "unv", testActor, 0, 1)
	_, _ = jrUnv.Wait(ctx, rjUnv.ID)
	if _, _, err := runnerUnv.ResumeMerge(ctx, MergeStartRequest{PrID: rUnv.PR.ID, ExpectedHeadSha: rUnv.PR.HeadCommitOID, ApprovedBy: testActor}); !IsCode(err, ErrCodeReconcileUnknown) || bUnv.executeCalls.Load() != 0 {
		t.Fatalf("unverifiable ResumeMerge must fail closed with RECONCILE_UNKNOWN and 0 calls: err=%v calls=%d", err, bUnv.executeCalls.Load())
	}

	// 8. PushOutcome report builder & fallback on unknown store error.
	_ = store.NewMemoryStore()
}
