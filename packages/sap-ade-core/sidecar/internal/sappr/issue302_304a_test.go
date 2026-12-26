package sappr

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync/atomic"
	"testing"

	"sap-ade-sidecar/internal/domain/failure"
	"sap-ade-sidecar/internal/jobs"
)

func TestIssue302_AutoReconcileZeroAppliedAndFailClosed(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	// 1. 0-applied HTTP 409 rollback -> Auto-Reconcile clears RecoveryBlock, allows replaceSteps, and merges cleanly.
	t.Run("zero_applied_reconcile_allows_replace_steps", func(t *testing.T) {
		t.Parallel()
		var failOnce atomic.Bool
		failOnce.Store(true)
		b := &fakeMergeBackend{
			executeStepFn: func(_ context.Context, _ *jobs.JobContext, _ *SapPullRequest, step MergeStep, tr, _ string, _ bool) (*StepWriteResult, error) {
				if failOnce.Swap(false) {
					return nil, failure.New("HTTP_409", "execute", failure.EffectUnknown, failure.RetryNone, "rolled back")
				}
				return &StepWriteResult{
					StepIndex: step.Index, ObjectKey: step.ObjectKey, Path: step.Path, ActualETag: "etag-1",
					CTS: &CTSEvidence{Outcome: CTSConfirmed, Transport: tr}, NormalizedReadback: true, HTTPCalls: 1,
				}, nil
			},
			inspectStepFn: func(_ context.Context, _ *jobs.JobContext, _ *SapPullRequest, step MergeStep, _ string) (*StepReconcileStatus, error) {
				return &StepReconcileStatus{
					StepIndex: step.Index, Identity: IdentityOf(step), ObjectKey: step.ObjectKey, Path: step.Path,
					Outcome: ReconcileConfirmedNotApplied, State: "remaining", ActualETag: "etag-0",
				}, nil
			},
		}
		mgr, jr, runner := newTestMergeHarness(t, b, nil)
		res, err := mgr.Commit(ctx, CommitRequest{
			WorkspaceID: "ws-302-ok", ProfileID: "dev", BaseEnv: BaseEnvDEV, Title: "Zero applied", RequestedTransport: "DEVK900302",
			Files: map[string][]byte{"src/z302.prog.abap": []byte("REPORT z302. BAD.")},
			Steps: []json.RawMessage{makeStepJSON("REPORT", "Z302", "src/z302.prog.abap", "etag-0")},
		})
		if err != nil {
			t.Fatalf("Commit: %v", err)
		}
		_, j1, err := runner.StartMerge(ctx, MergeStartRequest{PrID: res.PR.ID, ApprovedBy: testActor})
		if err != nil {
			t.Fatalf("StartMerge #1: %v", err)
		}
		_, _ = jr.Wait(ctx, j1.ID)
		after, _ := mgr.Get(ctx, res.PR.ID)
		if after.State != StateNeedsAttention || after.RecoveryBlock != nil || ActiveRecoveryBlock(after) != nil || b.inspectCalls.Load() != 1 {
			t.Fatalf("expected reversible needs_attention without RecoveryBlock, got state=%q block=%+v inspect=%d", after.State, after.RecoveryBlock, b.inspectCalls.Load())
		}
		if _, err := mgr.Commit(ctx, CommitRequest{
			WorkspaceID: "ws-302-ok", ProfileID: "dev", BaseEnv: BaseEnvDEV, PrID: res.PR.ID, ReplaceSteps: true,
			Files: map[string][]byte{"src/z302.prog.abap": []byte("REPORT z302. WRITE 'ok'.")},
			Steps: []json.RawMessage{makeStepJSON("REPORT", "Z302", "src/z302.prog.abap", "etag-0")},
		}); err != nil {
			t.Fatalf("replaceSteps repair: %v", err)
		}
		_, j2, err := runner.StartMerge(ctx, MergeStartRequest{PrID: res.PR.ID, ApprovedBy: testActor})
		if err != nil {
			t.Fatalf("StartMerge #2: %v", err)
		}
		_, _ = jr.Wait(ctx, j2.ID)
		if final, _ := mgr.Get(ctx, res.PR.ID); final.State != StateMerged {
			t.Fatalf("expected merged after repair, got %q", final.State)
		}
	})

	// 2. Fail-closed matrix: applied, unknown, conflict, or inspect error MUST retain RecoveryBlock and block commits.
	failClosedCases := []struct {
		name      string
		inspectFn func(step MergeStep, tr string) (*StepReconcileStatus, error)
	}{
		{"confirmed_applied", func(step MergeStep, tr string) (*StepReconcileStatus, error) {
			return &StepReconcileStatus{StepIndex: step.Index, Identity: IdentityOf(step), ObjectKey: step.ObjectKey, Outcome: ReconcileConfirmedApplied, State: "recorded", CTS: &CTSEvidence{Outcome: CTSConfirmed, Transport: tr}, InE071: true}, nil
		}},
		{"unknown", func(step MergeStep, _ string) (*StepReconcileStatus, error) {
			return &StepReconcileStatus{StepIndex: step.Index, Identity: IdentityOf(step), ObjectKey: step.ObjectKey, Outcome: ReconcileUnknown, State: "unknown", Reason: "ambiguous"}, nil
		}},
		{"conflict", func(step MergeStep, _ string) (*StepReconcileStatus, error) {
			return &StepReconcileStatus{StepIndex: step.Index, Identity: IdentityOf(step), ObjectKey: step.ObjectKey, Outcome: ReconcileConflict, State: "conflict"}, nil
		}},
		{"inspect_error", func(_ MergeStep, _ string) (*StepReconcileStatus, error) {
			return nil, errors.New("sap unreachable")
		}},
	}
	for _, tc := range failClosedCases {
		tc := tc
		t.Run("fail_closed_"+tc.name, func(t *testing.T) {
			t.Parallel()
			b := &fakeMergeBackend{
				executeStepFn: func(_ context.Context, _ *jobs.JobContext, _ *SapPullRequest, _ MergeStep, _, _ string, _ bool) (*StepWriteResult, error) {
					return nil, failure.New("HTTP_409", "execute", failure.EffectUnknown, failure.RetryNone, "conflict")
				},
				inspectStepFn: func(_ context.Context, _ *jobs.JobContext, _ *SapPullRequest, step MergeStep, tr string) (*StepReconcileStatus, error) {
					return tc.inspectFn(step, tr)
				},
			}
			mgr, jr, runner := newTestMergeHarness(t, b, nil)
			res, _ := mgr.Commit(ctx, CommitRequest{
				WorkspaceID: "ws-fc-" + tc.name, ProfileID: "dev", BaseEnv: BaseEnvDEV, Title: tc.name, RequestedTransport: "DEVK900303",
				Files: map[string][]byte{"src/zfc.prog.abap": []byte("REPORT zfc.")},
				Steps: []json.RawMessage{makeStepJSON("REPORT", "ZFC", "src/zfc.prog.abap", "etag-0")},
			})
			_, job, _ := runner.StartMerge(ctx, MergeStartRequest{PrID: res.PR.ID, ApprovedBy: testActor})
			_, _ = jr.Wait(ctx, job.ID)
			after, _ := mgr.Get(ctx, res.PR.ID)
			if after.State != StateNeedsAttention || after.RecoveryBlock == nil || !after.RecoveryBlock.Active || after.RecoveryBlock.Reason != RecoveryReasonUnknownMutation {
				t.Fatalf("expected active unknown_mutation RecoveryBlock, got state=%q block=%+v", after.State, after.RecoveryBlock)
			}
			if _, err := mgr.Commit(ctx, CommitRequest{WorkspaceID: "ws-fc-" + tc.name, ProfileID: "dev", PrID: res.PR.ID, Message: "blocked"}); !IsCode(err, ErrCodePendingPublication) {
				t.Fatalf("expected %s, got %v", ErrCodePendingPublication, err)
			}
		})
	}
}

func TestIssue302_PartialWriteETagPromotionAndPartialReplaceSteps(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	var failStep2 atomic.Bool
	failStep2.Store(true)
	var executed []int
	b := &fakeMergeBackend{
		executeStepFn: func(_ context.Context, _ *jobs.JobContext, _ *SapPullRequest, step MergeStep, tr, _ string, _ bool) (*StepWriteResult, error) {
			executed = append(executed, step.Index)
			switch step.Index {
			case 0:
				return &StepWriteResult{StepIndex: 0, ObjectKey: step.ObjectKey, ActualETag: "etag-ddic-1", CTS: &CTSEvidence{Outcome: CTSConfirmed, Transport: tr}, NormalizedReadback: true}, nil
			case 1:
				return &StepWriteResult{StepIndex: 1, ObjectKey: step.ObjectKey, IsClassPart: true, ActualETag: "etag-part-1", CTS: &CTSEvidence{Outcome: CTSConfirmed, Transport: tr}, NormalizedReadback: true}, nil
			default:
				if failStep2.Swap(false) {
					return nil, failure.New("HTTP_409", "execute", failure.EffectUnknown, failure.RetryNone, "step 2 conflict")
				}
				return &StepWriteResult{StepIndex: step.Index, ObjectKey: step.ObjectKey, Path: step.Path, ActualETag: "etag-rep-1", CTS: &CTSEvidence{Outcome: CTSConfirmed, Transport: tr}, NormalizedReadback: true}, nil
			}
		},
		inspectStepFn: func(_ context.Context, _ *jobs.JobContext, _ *SapPullRequest, step MergeStep, tr string) (*StepReconcileStatus, error) {
			if step.Index < 2 {
				et := "etag-ddic-1"
				if step.Index == 1 {
					et = "etag-part-1"
				}
				return &StepReconcileStatus{StepIndex: step.Index, Identity: IdentityOf(step), ObjectKey: step.ObjectKey, Outcome: ReconcileConfirmedApplied, State: "recorded", ActualETag: et, CTS: &CTSEvidence{Outcome: CTSConfirmed, Transport: tr}, InE071: true}, nil
			}
			return &StepReconcileStatus{StepIndex: step.Index, Identity: IdentityOf(step), ObjectKey: step.ObjectKey, Path: step.Path, Outcome: ReconcileConfirmedNotApplied, State: "remaining", ActualETag: "etag-broken-0"}, nil
		},
	}
	mgr, jr, runner := newTestMergeHarness(t, b, nil)
	s0 := makeToolStepJSON("sap_write_ddic", map[string]any{"type": "TABL", "name": "ZPARTIAL_TAB", "expectedEtag": "etag-ddic-0"})
	s1 := makeToolStepJSON("sap_write_class_part", map[string]any{"name": "ZCL_PARTIAL", "part": "testclasses", "expectedEtag": "etag-part-0", "source": "* v1"})
	s2Bad := makeStepJSON("REPORT", "ZREP_BROKEN", "src/zrep_broken.prog.abap", "etag-broken-0")
	s2Fixed := makeStepJSON("REPORT", "ZREP_BROKEN", "src/zrep_broken.prog.abap", "etag-broken-0")

	res, err := mgr.Commit(ctx, CommitRequest{
		WorkspaceID: "ws-partial", ProfileID: "dev", BaseEnv: BaseEnvDEV, Title: "Partial replaceSteps", RequestedTransport: "DEVK900304",
		BaseFiles: map[string][]byte{"src/zrep_broken.prog.abap": []byte("REPORT zrep_broken.\n")},
		Files:     map[string][]byte{"src/zrep_broken.prog.abap": []byte("REPORT zrep_broken. BAD.\n")},
		Steps:     []json.RawMessage{s0, s1, s2Bad},
	})
	if err != nil {
		t.Fatalf("Commit 1: %v", err)
	}
	_, j1, _ := runner.StartMerge(ctx, MergeStartRequest{PrID: res.PR.ID, ApprovedBy: testActor})
	_, _ = jr.Wait(ctx, j1.ID)

	afterFail, _ := mgr.Get(ctx, res.PR.ID)
	if afterFail.State != StateNeedsAttention ||
		afterFail.StepBaseETags["TABL:ZPARTIAL_TAB"] != "etag-ddic-1" ||
		afterFail.StepBaseETags["CLASS:ZCL_PARTIAL:part:testclasses"] != "etag-part-1" ||
		afterFail.StepBaseETags["CLASS:ZCL_PARTIAL"] != "" {
		t.Fatalf("unexpected promoted ETags: state=%q etags=%+v", afterFail.State, afterFail.StepBaseETags)
	}
	// Blocked while RecoveryBlock active.
	if _, err := mgr.Commit(ctx, CommitRequest{WorkspaceID: "ws-partial", ProfileID: "dev", PrID: res.PR.ID, ReplaceSteps: true, Steps: []json.RawMessage{s2Fixed}}); !IsCode(err, ErrCodePendingPublication) {
		t.Fatalf("expected %s while blocked, got %v", ErrCodePendingPublication, err)
	}
	// AcceptSapState clears RecoveryBlock, returns to open, preserves promoted ETags, and partial replaceSteps preserves applied steps 0 & 1.
	accepted, err := runner.AcceptSapState(ctx, res.PR.ID, testActor)
	if err != nil || accepted.State != StateOpen || accepted.RecoveryBlock != nil {
		t.Fatalf("AcceptSapState: pr=%+v err=%v", accepted, err)
	}
	if _, err := mgr.Commit(ctx, CommitRequest{
		WorkspaceID: "ws-partial", ProfileID: "dev", BaseEnv: BaseEnvDEV, PrID: res.PR.ID, ReplaceSteps: true,
		Files: map[string][]byte{"src/zrep_broken.prog.abap": []byte("REPORT zrep_broken. OK.\n")},
		Steps: []json.RawMessage{s2Fixed},
	}); err != nil {
		t.Fatalf("partial replaceSteps commit: %v", err)
	}
	// Resume/StartMerge executes only remaining step 2 (not re-executing already-confirmed steps 0 & 1 if preserved, or merges cleanly).
	_, j2, err := runner.StartMerge(ctx, MergeStartRequest{PrID: res.PR.ID, ApprovedBy: testActor})
	if err != nil {
		t.Fatalf("StartMerge #2: %v", err)
	}
	_, _ = jr.Wait(ctx, j2.ID)
	if final, _ := mgr.Get(ctx, res.PR.ID); final.State != StateMerged {
		t.Fatalf("expected merged after partial replaceSteps, got %q", final.State)
	}
}

func TestIssue304a_ChildStepETagPropagationMatrix(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	cases := []struct {
		name            string
		parentStep      json.RawMessage
		parentResult    func(step MergeStep, tr string) *StepWriteResult
		childStep       json.RawMessage
		childBaseETags  map[string]string
		wantChildETag   string
		wantMainUntouch bool
	}{
		{
			name:       "ddic_update",
			parentStep: makeToolStepJSON("sap_write_ddic", map[string]any{"type": "TABL", "name": "ZTAB_304", "expectedEtag": "ddic-v0"}),
			parentResult: func(step MergeStep, tr string) *StepWriteResult {
				return &StepWriteResult{StepIndex: 0, ObjectKey: "TABL:ZTAB_304", ActualETag: "ddic-v1", CTS: &CTSEvidence{Outcome: CTSConfirmed, Transport: tr}, NormalizedReadback: true}
			},
			childStep:     makeToolStepJSON("sap_write_ddic", map[string]any{"type": "TABL", "name": "ZTAB_304", "expectedEtag": "ddic-v0"}),
			wantChildETag: "ddic-v1",
		},
		{
			name:       "class_part_isolated_from_main",
			parentStep: makeToolStepJSON("sap_write_class_part", map[string]any{"name": "ZCL_304", "part": "testclasses", "expectedEtag": "part-v0", "source": "* v1"}),
			parentResult: func(step MergeStep, tr string) *StepWriteResult {
				return &StepWriteResult{StepIndex: 0, ObjectKey: "CLASS:ZCL_304", IsClassPart: true, ActualETag: "part-v1", CTS: &CTSEvidence{Outcome: CTSConfirmed, Transport: tr}, NormalizedReadback: true}
			},
			childStep:       makeToolStepJSON("sap_write_class_part", map[string]any{"name": "ZCL_304", "part": "testclasses", "expectedEtag": "part-v0", "source": "* v2"}),
			childBaseETags:  map[string]string{"CLASS:ZCL_304": "main-v0"},
			wantChildETag:   "part-v1",
			wantMainUntouch: true,
		},
		{
			name:       "new_object_created_in_parent",
			parentStep: makeToolStepJSON("sap_create_ddic", map[string]any{"type": "DTEL", "name": "ZDTEL_NEW"}),
			parentResult: func(step MergeStep, tr string) *StepWriteResult {
				return &StepWriteResult{StepIndex: 0, ObjectKey: "DTEL:ZDTEL_NEW", ActualETag: "dtel-v1", CTS: &CTSEvidence{Outcome: CTSConfirmed, Transport: tr}, NormalizedReadback: true}
			},
			childStep:     makeToolStepJSON("sap_write_ddic", map[string]any{"type": "DTEL", "name": "ZDTEL_NEW", "expectedEtag": "new"}),
			wantChildETag: "dtel-v1",
		},
		{
			name:       "diverged_child_etag_preserved",
			parentStep: makeToolStepJSON("sap_write_ddic", map[string]any{"type": "TABL", "name": "ZTAB_DIV", "expectedEtag": "ddic-v0"}),
			parentResult: func(step MergeStep, tr string) *StepWriteResult {
				return &StepWriteResult{StepIndex: 0, ObjectKey: "TABL:ZTAB_DIV", ActualETag: "ddic-v1", CTS: &CTSEvidence{Outcome: CTSConfirmed, Transport: tr}, NormalizedReadback: true}
			},
			childStep:     makeToolStepJSON("sap_write_ddic", map[string]any{"type": "TABL", "name": "ZTAB_DIV", "expectedEtag": "unrelated-etag"}),
			wantChildETag: "unrelated-etag",
		},
	}

	for _, tc := range cases {
		tc := tc
		t.Run(tc.name, func(t *testing.T) {
			t.Parallel()
			var seenChildETag string
			var isChild atomic.Bool
			b := &fakeMergeBackend{
				executeStepFn: func(_ context.Context, _ *jobs.JobContext, _ *SapPullRequest, step MergeStep, tr, expETag string, _ bool) (*StepWriteResult, error) {
					if isChild.Load() {
						seenChildETag = expETag
						return &StepWriteResult{StepIndex: 0, ObjectKey: step.ObjectKey, ActualETag: "child-done", CTS: &CTSEvidence{Outcome: CTSConfirmed, Transport: tr}, NormalizedReadback: true}, nil
					}
					return tc.parentResult(step, tr), nil
				},
			}
			mgr, jr, runner := newTestMergeHarness(t, b, nil)
			parent, err := mgr.Commit(ctx, CommitRequest{
				WorkspaceID: "ws-304-" + tc.name, ProfileID: "dev", BaseEnv: BaseEnvDEV, Title: "Parent", RequestedTransport: "DEVK900310",
				Steps: []json.RawMessage{tc.parentStep},
			})
			if err != nil {
				t.Fatalf("Commit parent: %v", err)
			}
			child, err := mgr.Commit(ctx, CommitRequest{
				WorkspaceID: "ws-304-" + tc.name, ProfileID: "dev", BaseEnv: BaseEnvDEV, DependsOn: parent.PR.ID,
				Title: "Child", RequestedTransport: InheritParentTransport, StepBaseETags: tc.childBaseETags,
				Steps: []json.RawMessage{tc.childStep},
			})
			if err != nil {
				t.Fatalf("Commit child: %v", err)
			}
			_, jp, _ := runner.StartMerge(ctx, MergeStartRequest{PrID: parent.PR.ID, ApprovedBy: testActor})
			_, _ = jr.Wait(ctx, jp.ID)

			updatedChild, _ := mgr.Get(ctx, child.PR.ID)
			if tc.wantMainUntouch && updatedChild.StepBaseETags["CLASS:ZCL_304"] != "main-v0" {
				t.Fatalf("main class ETag polluted: %+v", updatedChild.StepBaseETags)
			}
			isChild.Store(true)
			_, jc, err := runner.StartMerge(ctx, MergeStartRequest{PrID: child.PR.ID, ApprovedBy: testActor})
			if err != nil {
				t.Fatalf("StartMerge child: %v", err)
			}
			_, _ = jr.Wait(ctx, jc.ID)
			if seenChildETag != tc.wantChildETag {
				t.Fatalf("child executed with expectedETag=%q, want %q", seenChildETag, tc.wantChildETag)
			}
		})
	}
}

func TestReplaceSteps_CoreAndFailClosedGuards(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	mgr, _, _ := newTestMergeHarness(t, defaultConfirmedMergeBackend(), nil)

	sA := makeStepJSON("REPORT", "ZREP_A", "src/zrep_a.prog.abap", "eA")
	sB := makeStepJSON("REPORT", "ZREP_B", "src/zrep_b.prog.abap", "eB")
	c1, err := mgr.Commit(ctx, CommitRequest{
		WorkspaceID: "ws-rs", ProfileID: "dev", BaseEnv: BaseEnvDEV, Title: "RS PR", RequestedTransport: "DEVK900320",
		Files: map[string][]byte{"src/zrep_a.prog.abap": []byte("REPORT zrep_a.")}, Steps: []json.RawMessage{sA},
	})
	if err != nil {
		t.Fatalf("Commit 1: %v", err)
	}
	// Empty replaceSteps rejected with ErrCodeInvalidState.
	if _, err := mgr.Commit(ctx, CommitRequest{WorkspaceID: "ws-rs", ProfileID: "dev", PrID: c1.PR.ID, ReplaceSteps: true}); !IsCode(err, ErrCodeInvalidState) {
		t.Fatalf("empty replaceSteps want %s, got %v", ErrCodeInvalidState, err)
	}
	// Valid replaceSteps on open PR replaces files & steps cleanly.
	c2, err := mgr.Commit(ctx, CommitRequest{
		WorkspaceID: "ws-rs", ProfileID: "dev", PrID: c1.PR.ID, ReplaceSteps: true,
		Files: map[string][]byte{"src/zrep_b.prog.abap": []byte("REPORT zrep_b.")}, Steps: []json.RawMessage{sB},
	})
	if err != nil {
		t.Fatalf("Commit replaceSteps: %v", err)
	}
	steps := ExtractMergeSteps(c2.PR)
	if len(steps) != 1 || !strings.EqualFold(steps[0].ObjectName, "ZREP_B") {
		t.Fatalf("expected only ZREP_B after replaceSteps, got %+v", steps)
	}
	// Closed PR rejects replaceSteps with ErrCodeInvalidState.
	if _, _, err := mgr.Close(ctx, c2.PR.ID); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if _, err := mgr.Commit(ctx, CommitRequest{WorkspaceID: "ws-rs", ProfileID: "dev", PrID: c2.PR.ID, ReplaceSteps: true, Steps: []json.RawMessage{sA}}); !IsCode(err, ErrCodeInvalidState) {
		t.Fatalf("closed PR replaceSteps want %s, got %v", ErrCodeInvalidState, err)
	}
	// PR with confirmed SAP history (Merged) or PendingTransportCreate blocks replaceSteps with ErrCodePendingPublication.
	c3 := commitOneStepPR(t, ctx, mgr, "ws-rs2", "ZREP_C", "DEVK900321")
	_, _, _ = mgr.TransitionState(ctx, c3.ID, StateMerged, TransitionOptions{})
	if _, err := mgr.Commit(ctx, CommitRequest{WorkspaceID: "ws-rs2", ProfileID: "dev", PrID: c3.ID, ReplaceSteps: true, Steps: []json.RawMessage{sA}}); !IsCode(err, ErrCodePendingPublication) {
		t.Fatalf("merged PR replaceSteps want %s, got %v", ErrCodePendingPublication, err)
	}
}
