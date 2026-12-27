package sappr

import (
	"context"
	"encoding/json"
	"strings"
	"sync/atomic"
	"testing"

	"sap-ade-sidecar/internal/domain/failure"
	"sap-ade-sidecar/internal/jobs"
)

func methodTestClassSrc(runBody, saveBody string) string {
	return strings.Join([]string{
		"CLASS zcl_meth DEFINITION PUBLIC FINAL CREATE PUBLIC.",
		"  PUBLIC SECTION.",
		"    METHODS run.",
		"    METHODS save.",
		"ENDCLASS.",
		"CLASS zcl_meth IMPLEMENTATION.",
		"  METHOD run.",
		"    " + runBody,
		"  ENDMETHOD.",
		"  METHOD save.",
		"    " + saveBody,
		"  ENDMETHOD.",
		"ENDCLASS.",
	}, "\n") + "\n"
}

func methodStepRaw(method, path string) json.RawMessage {
	m := map[string]any{
		"tool": "sap_write_source",
		"args": map[string]any{"type": "CLASS", "name": "ZCL_METH", "method": method, "expectedEtag": "etag-0"},
	}
	if path != "" {
		m["path"] = path
	}
	raw, _ := json.Marshal(m)
	return raw
}

func TestMethodPlan_MultiMethodDedupBaselineDiffAndEscalation(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	const path = "src/zcl_meth.clas.abap"

	mgr, _, _ := newTestMergeHarness(t, defaultConfirmedMergeBackend(), nil)
	base := methodTestClassSrc("WRITE 'run-v0'.", "WRITE 'save-v0'.")

	// Commit 1 edits method RUN, Commit 2 edits method SAVE -> both methods present & deduplicated.
	c1, err := mgr.Commit(ctx, CommitRequest{
		WorkspaceID: "ws-mp", ProfileID: "dev", BaseEnv: BaseEnvDEV, Title: "Method plan", RequestedTransport: "DEVK900301",
		BaseFiles: map[string][]byte{path: []byte(base)},
		Files:     map[string][]byte{path: []byte(methodTestClassSrc("WRITE 'run-v1'.", "WRITE 'save-v0'."))},
		Steps:     []json.RawMessage{methodStepRaw("RUN", path)},
	})
	if err != nil {
		t.Fatalf("Commit 1: %v", err)
	}
	c2, err := mgr.Commit(ctx, CommitRequest{
		WorkspaceID: "ws-mp", ProfileID: "dev", PrID: c1.PR.ID, Message: "edit save",
		Files: map[string][]byte{path: []byte(methodTestClassSrc("WRITE 'run-v1'.", "WRITE 'save-v1'."))},
		Steps: []json.RawMessage{methodStepRaw("SAVE", path)},
	})
	if err != nil {
		t.Fatalf("Commit 2: %v", err)
	}
	steps, _ := ExtractMergeStepsWithBlobs(c2.PR, func(sha string) ([]byte, error) { return mgr.ReadBlob(ctx, sha) })
	if len(steps) != 2 {
		t.Fatalf("expected 2 deduplicated method steps (RUN, SAVE), got %d: %+v", len(steps), steps)
	}

	// Commit 3 reverts SAVE back to BaseBaseline with ReplaceSteps=true -> only RUN remains in plan.
	c3, err := mgr.Commit(ctx, CommitRequest{
		WorkspaceID: "ws-mp", ProfileID: "dev", PrID: c1.PR.ID, Message: "revert save", ReplaceSteps: true,
		Files: map[string][]byte{path: []byte(methodTestClassSrc("WRITE 'run-v1'.", "WRITE 'save-v0'."))},
		Steps: []json.RawMessage{methodStepRaw("RUN", path)},
	})
	if err != nil {
		t.Fatalf("Commit 3: %v", err)
	}
	steps3, _ := ExtractMergeStepsWithBlobs(c3.PR, func(sha string) ([]byte, error) { return mgr.ReadBlob(ctx, sha) })
	if len(steps3) != 1 || IdentityOf(steps3[0]).Method != "RUN" {
		t.Fatalf("expected only RUN after reverting SAVE, got %+v", steps3)
	}

	// Commit 4 touches DEFINITION (adds method extra) with full sap_write_source -> escalates from method-only to full class write.
	escalatedSrc := strings.Replace(methodTestClassSrc("WRITE 'run-v1'.", "WRITE 'save-v0'."), "METHODS save.", "METHODS save.\n    METHODS extra.", 1)
	c4, err := mgr.Commit(ctx, CommitRequest{
		WorkspaceID: "ws-mp", ProfileID: "dev", PrID: c1.PR.ID, Message: "escalate to full class",
		Files: map[string][]byte{path: []byte(escalatedSrc)},
		Steps: []json.RawMessage{makeStepJSON("CLASS", "ZCL_METH", path, "etag-0")},
	})
	if err != nil {
		t.Fatalf("Commit 4: %v", err)
	}
	steps4, _ := ExtractMergeStepsWithBlobs(c4.PR, func(sha string) ([]byte, error) { return mgr.ReadBlob(ctx, sha) })
	if len(steps4) != 1 || IdentityOf(steps4[0]).Operation != "sap_write_source" || IdentityOf(steps4[0]).Method != "" {
		t.Fatalf("expected escalation to single sap_write_source, got %+v", steps4)
	}
}

func TestMethodExecutionMR2_ResolveDigestAcceptAndIdentityInspect(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	const path = "src/zcl_meth.clas.abap"

	// 1. ResolveEffectiveTarget extracts canonical method body for sap_write_class_method.
	blobs := NewMemoryBlobStore()
	src := methodTestClassSrc("WRITE 'hello-run'.", "WRITE 'hello-save'.")
	sha, _ := blobs.Put(ctx, []byte(src))
	pr := &SapPullRequest{
		ID: "pr-mr2", HeadCommitOID: "c1",
		Commits: []SapPrCommit{{OID: "c1", AfterFiles: map[string]string{path: sha}}},
	}
	gotRun, err := ResolveEffectiveTarget(ctx, EffectiveTargetRequest{
		PR: pr, Path: path, Method: "run",
		InlineArgs: map[string]any{"name": "ZCL_METH", "method": "run"}, ReadBlob: blobs.Get,
	})
	if err != nil || !gotRun.Found || !strings.Contains(gotRun.Source, "WRITE 'hello-run'.") || strings.Contains(gotRun.Source, "WRITE 'hello-save'.") {
		t.Fatalf("ResolveEffectiveTarget(RUN): %+v err=%v", gotRun, err)
	}
	// Unknown method fails closed with error.
	if _, err := ResolveEffectiveTarget(ctx, EffectiveTargetRequest{
		PR: pr, Path: path, Method: "NO_SUCH_METHOD",
		InlineArgs: map[string]any{"name": "ZCL_METH", "method": "NO_SUCH_METHOD"}, ReadBlob: blobs.Get,
	}); err == nil {
		t.Fatalf("expected error for missing method in class source")
	}

	// 2. StepIdentity method matching disambiguates RUN vs SAVE on the same CLASS:ZCL_METH path.
	sRun := MergeStep{Index: 0, ObjectType: "CLASS", ObjectName: "ZCL_METH", ObjectKey: "CLASS:ZCL_METH", Path: path, Raw: methodStepRaw("RUN", path)}
	sSave := MergeStep{Index: 1, ObjectType: "CLASS", ObjectName: "ZCL_METH", ObjectKey: "CLASS:ZCL_METH", Path: path, Raw: methodStepRaw("SAVE", path)}
	idRun, idSave := IdentityOf(sRun), IdentityOf(sSave)
	if idRun.Method != "RUN" || idSave.Method != "SAVE" || idRun == idSave {
		t.Fatalf("method identities must differ: run=%+v save=%+v", idRun, idSave)
	}
	if idx, ok := matchStepStatusIndex(ReconcileStepStatus{StepIndex: 0, Identity: &idSave, ObjectKey: "CLASS:ZCL_METH", Path: path}, []MergeStep{sRun, sSave}); !ok || idx != 1 {
		t.Fatalf("expected SAVE identity to match step 1, got idx=%d ok=%v", idx, ok)
	}

	// 3. ComputeEffectiveTargetDigest: sibling method edit outside PR's touched methods preserves grant digest.
	base := methodTestClassSrc("WRITE 'run-v0'.", "WRITE 'save-v0'.")
	prAfter := methodTestClassSrc("WRITE 'run-v1'.", "WRITE 'save-v0'.")
	siblingEdit := methodTestClassSrc("WRITE 'run-v1'.", "WRITE 'save-external'.")
	bBase, _ := blobs.Put(ctx, []byte(base))
	bAfter, _ := blobs.Put(ctx, []byte(prAfter))
	bSynced, _ := blobs.Put(ctx, []byte(siblingEdit))
	prGrant := &SapPullRequest{
		ID: "pr-digest", HeadCommitOID: "c1", BaseBaseline: map[string]string{path: bBase},
		Commits: []SapPrCommit{{
			OID: "c1", AfterFiles: map[string]string{path: bAfter},
			TouchedObjects: []SapPrObjectRef{{ObjectType: "CLASS", ObjectName: "ZCL_METH", ObjectKey: "CLASS:ZCL_METH", Paths: []string{path}, Methods: []string{"RUN"}}},
			Steps:          []json.RawMessage{methodStepRaw("RUN", path)},
		}},
	}
	d1, err := ComputeEffectiveTargetDigest(ctx, prGrant, blobs.Get)
	if err != nil || d1 == "" {
		t.Fatalf("ComputeEffectiveTargetDigest #1: %q err=%v", d1, err)
	}
	prGrant.SyncedTargetFiles = map[string]string{path: bSynced}
	d2, err := ComputeEffectiveTargetDigest(ctx, prGrant, blobs.Get)
	if err != nil || d2 != d1 {
		t.Fatalf("sibling method change outside RUN should preserve digest: d1=%q d2=%q err=%v", d1, d2, err)
	}

	// 4. AcceptSapState on partial multi-method (RUN applied, SAVE remaining) preserves class baseline & keeps SAVE remaining.
	bPartial := &fakeMergeBackend{
		executeStepFn: func(_ context.Context, _ *jobs.JobContext, _ *SapPullRequest, step MergeStep, tr, _ string, _ bool) (*StepWriteResult, error) {
			if IdentityOf(step).Method == "RUN" {
				return &StepWriteResult{
					StepIndex: step.Index, ObjectKey: step.ObjectKey, Path: step.Path, ActualETag: "etag-after-run",
					CTS: &CTSEvidence{Outcome: CTSConfirmed, Transport: tr}, NormalizedReadback: true,
					ReadbackLines: strings.Split(strings.TrimSuffix(methodTestClassSrc("WRITE 'run-v1'.", "WRITE 'save-v0'."), "\n"), "\n"),
				}, nil
			}
			return nil, &fakeCodedError{code: "SYNTAX_ERROR", msg: "save failed"}
		},
		inspectStepFn: func(_ context.Context, _ *jobs.JobContext, _ *SapPullRequest, step MergeStep, tr string) (*StepReconcileStatus, error) {
			id := IdentityOf(step)
			if id.Method == "RUN" {
				return &StepReconcileStatus{
					StepIndex: step.Index, Identity: id, ObjectKey: step.ObjectKey, Path: step.Path,
					Outcome: ReconcileConfirmedApplied, State: "recorded", ActualETag: "etag-after-run",
					CTS: &CTSEvidence{Outcome: CTSConfirmed, Transport: tr}, InE071: true,
					ReadbackLines: strings.Split(strings.TrimSuffix(methodTestClassSrc("WRITE 'run-v1'.", "WRITE 'save-v0'."), "\n"), "\n"),
				}, nil
			}
			return &StepReconcileStatus{
				StepIndex: step.Index, Identity: id, ObjectKey: step.ObjectKey, Path: step.Path,
				Outcome: ReconcileConfirmedNotApplied, State: "remaining", ActualETag: "etag-after-run",
			}, nil
		},
	}
	mgr, jr, runner := newTestMergeHarness(t, bPartial, nil)
	res, err := mgr.Commit(ctx, CommitRequest{
		WorkspaceID: "ws-mr2", ProfileID: "dev", BaseEnv: BaseEnvDEV, Title: "Partial multi-method", RequestedTransport: "DEVK900305",
		BaseFiles: map[string][]byte{path: []byte(base)},
		Files:     map[string][]byte{path: []byte(methodTestClassSrc("WRITE 'run-v1'.", "WRITE 'save-v1'."))},
		Steps:     []json.RawMessage{methodStepRaw("RUN", path), methodStepRaw("SAVE", path)},
	})
	if err != nil {
		t.Fatalf("Commit partial multi-method: %v", err)
	}
	_, j1, _ := runner.StartMerge(ctx, MergeStartRequest{PrID: res.PR.ID, ApprovedBy: testActor})
	_, _ = jr.Wait(ctx, j1.ID)
	accepted, err := runner.AcceptSapState(ctx, res.PR.ID, testActor)
	if err != nil || accepted.State != StateOpen {
		t.Fatalf("AcceptSapState partial multi-method: pr=%+v err=%v", accepted, err)
	}
	// Partial multi-method AcceptSapState MUST preserve the original class-wide BaseBaseline (both v0) so SAVE's baseline is never clobbered.
	baseBytes, err := mgr.ReadBlob(ctx, accepted.BaseBaseline[path])
	if err != nil || !strings.Contains(string(baseBytes), "WRITE 'run-v0'.") || !strings.Contains(string(baseBytes), "WRITE 'save-v0'.") {
		t.Fatalf("partial AcceptSapState must preserve class BaseBaseline: %q err=%v", string(baseBytes), err)
	}

	// 5. Cross-method mismatch in inspectAllSteps triggers fail-closed RecoveryBlock.
	bCross := &fakeMergeBackend{
		inspectStepFn: func(_ context.Context, _ *jobs.JobContext, _ *SapPullRequest, step MergeStep, tr string) (*StepReconcileStatus, error) {
			// Return wrong method identity intentionally (SAVE when inspecting RUN).
			wrong := IdentityOf(step)
			wrong.Method = "OTHER_METHOD"
			return &StepReconcileStatus{
				StepIndex: step.Index, Identity: wrong, ObjectKey: step.ObjectKey, Path: step.Path,
				Outcome: ReconcileConfirmedApplied, State: "recorded", CTS: &CTSEvidence{Outcome: CTSConfirmed, Transport: tr},
			}, nil
		},
	}
	mgr2, jr2, runner2 := newTestMergeHarness(t, bCross, nil)
	res2, _ := mgr2.Commit(ctx, CommitRequest{
		WorkspaceID: "ws-cross", ProfileID: "dev", BaseEnv: BaseEnvDEV, Title: "Cross-method", RequestedTransport: "DEVK900306",
		BaseFiles: map[string][]byte{path: []byte(base)},
		Files:     map[string][]byte{path: []byte(methodTestClassSrc("WRITE 'run-v1'.", "WRITE 'save-v0'."))},
		Steps:     []json.RawMessage{methodStepRaw("RUN", path)},
	})
	_, rj, _ := runner2.StartReconcile(ctx, res2.PR.ID, "cross_method_check", testActor, 0, 1)
	_, _ = jr2.Wait(ctx, rj.ID)
	after2, _ := mgr2.Get(ctx, res2.PR.ID)
	if after2.State != StateNeedsAttention || after2.LastReconcile == nil || after2.LastReconcile.UnknownSteps == 0 {
		t.Fatalf("cross-method identity mismatch must fail closed to needs_attention/unknown, got %+v", after2)
	}
}

func orderServiceClassSrc(metaBody, saveBody string) string {
	return strings.Join([]string{
		"CLASS zcl_order_service DEFINITION PUBLIC FINAL CREATE PUBLIC.",
		"  PUBLIC SECTION.",
		"    INTERFACES zif_order_op.",
		"    METHODS save.",
		"ENDCLASS.",
		"CLASS zcl_order_service IMPLEMENTATION.",
		"  METHOD zif_order_op~metadata.",
		"    " + metaBody,
		"  ENDMETHOD.",
		"  METHOD save.",
		"    " + saveBody,
		"  ENDMETHOD.",
		"ENDCLASS.",
	}, "\n") + "\n"
}

func orderMethodStepRaw(method, path, expectedETag string) json.RawMessage {
	args := map[string]any{"type": "CLASS", "name": "ZCL_ORDER_SERVICE", "method": method}
	if expectedETag != "" {
		args["expectedEtag"] = expectedETag
	}
	m := map[string]any{"tool": "sap_write_source", "args": args}
	if path != "" {
		m["path"] = path
	}
	raw, _ := json.Marshal(m)
	return raw
}

func TestIssue314_PartialAcceptMethodStepNoFalseStaleSourceAndReplaceSteps(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	const classPath = "src/zcl_order_service.clas.abap"
	const metaMethod = "ZIF_ORDER_OP~METADATA"
	baseClass := orderServiceClassSrc("WRITE 'meta-v0'.", "WRITE 'save-v0'.")

	// 1. Multi-step PR (step 0 = lazy method applied, step 1 = sibling method fails HTTP_409)
	//    -> AcceptSapState -> method-scoped ETag promoted without clobbering class BaseBaseline,
	//    -> next StartMerge skips applied method (no false STALE_SOURCE) and merges cleanly.
	t.Run("partial_accept_method_no_false_stale_source_and_preserves_baseline", func(t *testing.T) {
		t.Parallel()
		var failSave atomic.Bool
		failSave.Store(true)
		var preflightedMethods, executedMethods []string
		b := &fakeMergeBackend{
			preflightFn: func(_ context.Context, _ *jobs.JobContext, _ *SapPullRequest, step MergeStep) (*StepPreflightResult, error) {
				m := StepMethod(step)
				preflightedMethods = append(preflightedMethods, m)
				if m == metaMethod {
					// Simulate verifyMethodStepETag: empty ExpectedETag would fall back to verifyLazyMethodBaseline against v0 and fail with STALE_SOURCE.
					if step.ExpectedETag == "" {
						return nil, NewDomainError("STALE_SOURCE", "Метод CLASS:ZCL_ORDER_SERVICE.ZIF_ORDER_OP~METADATA изменён в SAP относительно git baseline before", nil)
					}
					return &StepPreflightResult{ObjectKey: step.ObjectKey, Method: m, CurrentETag: "etag-meta-1", HTTPCalls: 1, SkipBufferHint: true}, nil
				}
				return &StepPreflightResult{ObjectKey: step.ObjectKey, Method: m, CurrentETag: "etag-save-0", HTTPCalls: 1, SkipBufferHint: true}, nil
			},
			executeStepFn: func(_ context.Context, _ *jobs.JobContext, _ *SapPullRequest, step MergeStep, tr, _ string, _ bool) (*StepWriteResult, error) {
				m := StepMethod(step)
				executedMethods = append(executedMethods, m)
				if m == metaMethod {
					return &StepWriteResult{
						StepIndex: step.Index, ObjectKey: step.ObjectKey, Path: step.Path, ActualETag: "etag-meta-1",
						CTS: &CTSEvidence{Outcome: CTSConfirmed, Transport: tr}, NormalizedReadback: true,
					}, nil
				}
				if failSave.Swap(false) {
					return nil, failure.New("HTTP_409", "execute", failure.EffectUnknown, failure.RetryNone, "save conflict")
				}
				return &StepWriteResult{
					StepIndex: step.Index, ObjectKey: step.ObjectKey, Path: step.Path, ActualETag: "etag-save-1",
					CTS: &CTSEvidence{Outcome: CTSConfirmed, Transport: tr}, NormalizedReadback: true,
				}, nil
			},
			inspectStepFn: func(_ context.Context, _ *jobs.JobContext, _ *SapPullRequest, step MergeStep, tr string) (*StepReconcileStatus, error) {
				id := IdentityOf(step)
				if id.Method == metaMethod {
					return &StepReconcileStatus{
						StepIndex: step.Index, Identity: id, ObjectKey: step.ObjectKey, Path: step.Path,
						Outcome: ReconcileConfirmedApplied, State: "recorded", ActualETag: "etag-meta-1",
						CTS: &CTSEvidence{Outcome: CTSConfirmed, Transport: tr}, InE071: true,
					}, nil
				}
				return &StepReconcileStatus{
					StepIndex: step.Index, Identity: id, ObjectKey: step.ObjectKey, Path: step.Path,
					Outcome: ReconcileConfirmedNotApplied, State: "remaining", ActualETag: "etag-save-0",
				}, nil
			},
		}
		mgr, jr, runner := newTestMergeHarness(t, b, nil)
		res, err := mgr.Commit(ctx, CommitRequest{
			WorkspaceID: "ws-314-a", ProfileID: "dev", BaseEnv: BaseEnvDEV, Title: "Partial method accept", RequestedTransport: "DEVK900314",
			BaseFiles: map[string][]byte{classPath: []byte(baseClass)},
			Files:     map[string][]byte{classPath: []byte(orderServiceClassSrc("WRITE 'meta-v1'.", "WRITE 'save-v1'."))},
			Steps:     []json.RawMessage{orderMethodStepRaw(metaMethod, classPath, ""), orderMethodStepRaw("SAVE", classPath, "")},
		})
		if err != nil {
			t.Fatalf("Commit: %v", err)
		}
		// Run Merge #1 where meta succeeds and save fails HTTP_409 (allow initial preflight to see v0 for meta).
		b.preflightFn = func(_ context.Context, _ *jobs.JobContext, _ *SapPullRequest, step MergeStep) (*StepPreflightResult, error) {
			return &StepPreflightResult{ObjectKey: step.ObjectKey, Method: StepMethod(step), CurrentETag: "etag-0", HTTPCalls: 1, SkipBufferHint: true}, nil
		}
		_, j1, err := runner.StartMerge(ctx, MergeStartRequest{PrID: res.PR.ID, ApprovedBy: testActor})
		if err != nil {
			t.Fatalf("StartMerge #1: %v", err)
		}
		_, _ = jr.Wait(ctx, j1.ID)

		// AcceptSapState returns PR to open with method-scoped ETag promoted and class BaseBaseline preserved.
		accepted, err := runner.AcceptSapState(ctx, res.PR.ID, testActor)
		if err != nil || accepted.State != StateOpen || accepted.RecoveryBlock != nil {
			t.Fatalf("AcceptSapState: pr=%+v err=%v", accepted, err)
		}
		if got := accepted.StepBaseETags["CLASS:ZCL_ORDER_SERVICE:method:"+metaMethod]; got != "etag-meta-1" {
			t.Fatalf("expected method-scoped ETag for %s, got etags=%+v", metaMethod, accepted.StepBaseETags)
		}
		if accepted.StepBaseETags["CLASS:ZCL_ORDER_SERVICE"] != "" || accepted.StepBaseETags[classPath] != "" || accepted.StepBaseETags["CLASS:ZCL_ORDER_SERVICE:method:SAVE"] != "" {
			t.Fatalf("sibling/class ETags must not be polluted: %+v", accepted.StepBaseETags)
		}
		baseBytes, err := mgr.ReadBlob(ctx, accepted.BaseBaseline[classPath])
		if err != nil || !strings.Contains(string(baseBytes), "WRITE 'meta-v0'.") || !strings.Contains(string(baseBytes), "WRITE 'save-v0'.") {
			t.Fatalf("class BaseBaseline must stay intact: %q err=%v", string(baseBytes), err)
		}
		stepsAfter := ExtractMergeSteps(accepted)
		if len(stepsAfter) != 2 || stepsAfter[0].ExpectedETag != "etag-meta-1" || stepsAfter[1].ExpectedETag != "" {
			t.Fatalf("expected step 0 ETag=etag-meta-1 and step 1 ETag='', got %+v", stepsAfter)
		}

		// Now switch preflight to enforce strict method ETag check and verify StartMerge #2 skips already-applied method step 0.
		preflightedMethods, executedMethods = nil, nil
		b.preflightFn = func(_ context.Context, _ *jobs.JobContext, _ *SapPullRequest, step MergeStep) (*StepPreflightResult, error) {
			m := StepMethod(step)
			preflightedMethods = append(preflightedMethods, m)
			if m == metaMethod {
				if step.ExpectedETag != "etag-meta-1" {
					return nil, NewDomainError("STALE_SOURCE", "false stale source on applied method", nil)
				}
				return &StepPreflightResult{ObjectKey: step.ObjectKey, Method: m, CurrentETag: "etag-meta-1", HTTPCalls: 1, SkipBufferHint: true}, nil
			}
			return &StepPreflightResult{ObjectKey: step.ObjectKey, Method: m, CurrentETag: "etag-save-0", HTTPCalls: 1, SkipBufferHint: true}, nil
		}
		_, j2, err := runner.StartMerge(ctx, MergeStartRequest{PrID: res.PR.ID, ApprovedBy: testActor})
		if err != nil {
			t.Fatalf("StartMerge #2: %v", err)
		}
		_, _ = jr.Wait(ctx, j2.ID)
		final, _ := mgr.Get(ctx, res.PR.ID)
		if final.State != StateMerged {
			t.Fatalf("expected merged after partial AcceptSapState, got state=%q reconcile=%+v", final.State, final.LastReconcile)
		}
		if len(preflightedMethods) != 1 || preflightedMethods[0] != "SAVE" || len(executedMethods) != 1 || executedMethods[0] != "SAVE" {
			t.Fatalf("expected StartMerge #2 to skip applied %s and run only SAVE, got preflight=%v exec=%v", metaMethod, preflightedMethods, executedMethods)
		}
	})

	// 2. Commit(replaceSteps: true) after partial AcceptSapState (including after completed Reconcile job and resolved $NEW transport)
	//    must succeed, preserve confirmed method step & its method-scoped ETag, and merge only the replaced step.
	t.Run("replace_steps_after_reconcile_and_partial_accept_with_method_step", func(t *testing.T) {
		t.Parallel()
		const repPath = "src/zrep_314.prog.abap"
		const repFixedPath = "src/zrep_314_fix.prog.abap"
		var failStep1 atomic.Bool
		failStep1.Store(true)
		var executedKeys []string
		b := &fakeMergeBackend{
			createTransportFn: func(_ context.Context, _ *jobs.JobContext, _ *SapPullRequest, _ string) (string, error) {
				return "DEVK900315", nil
			},
			executeStepFn: func(_ context.Context, _ *jobs.JobContext, _ *SapPullRequest, step MergeStep, tr, _ string, _ bool) (*StepWriteResult, error) {
				executedKeys = append(executedKeys, step.ObjectKey+":"+StepMethod(step))
				if StepMethod(step) == metaMethod {
					return &StepWriteResult{
						StepIndex: step.Index, ObjectKey: step.ObjectKey, Path: step.Path, ActualETag: "etag-meta-1",
						CTS: &CTSEvidence{Outcome: CTSConfirmed, Transport: tr}, NormalizedReadback: true,
					}, nil
				}
				if failStep1.Swap(false) {
					return nil, failure.New("HTTP_409", "execute", failure.EffectUnknown, failure.RetryNone, "step 1 conflict")
				}
				return &StepWriteResult{
					StepIndex: step.Index, ObjectKey: step.ObjectKey, Path: step.Path, ActualETag: "etag-rep-1",
					CTS: &CTSEvidence{Outcome: CTSConfirmed, Transport: tr}, NormalizedReadback: true,
				}, nil
			},
			inspectStepFn: func(_ context.Context, _ *jobs.JobContext, _ *SapPullRequest, step MergeStep, tr string) (*StepReconcileStatus, error) {
				id := IdentityOf(step)
				if id.Method == metaMethod {
					return &StepReconcileStatus{
						StepIndex: step.Index, Identity: id, ObjectKey: step.ObjectKey, Path: step.Path,
						Outcome: ReconcileConfirmedApplied, State: "recorded", ActualETag: "etag-meta-1",
						CTS: &CTSEvidence{Outcome: CTSConfirmed, Transport: tr}, InE071: true,
					}, nil
				}
				return &StepReconcileStatus{
					StepIndex: step.Index, Identity: id, ObjectKey: step.ObjectKey, Path: step.Path,
					Outcome: ReconcileConfirmedNotApplied, State: "remaining", ActualETag: "etag-rep-0",
				}, nil
			},
		}
		mgr, jr, runner := newTestMergeHarness(t, b, nil)
		sMeta := orderMethodStepRaw(metaMethod, classPath, "etag-meta-0")
		sRepBad := makeStepJSON("REPORT", "ZREP_314", repPath, "etag-rep-0")
		sRepFix := makeStepJSON("REPORT", "ZREP_314_FIX", repFixedPath, "new")

		res, err := mgr.Commit(ctx, CommitRequest{
			WorkspaceID: "ws-314-b", ProfileID: "dev", BaseEnv: BaseEnvDEV, Title: "Partial method + replaceSteps", RequestedTransport: NewTransportSentinel,
			BaseFiles: map[string][]byte{classPath: []byte(baseClass), repPath: []byte("REPORT zrep_314.\n")},
			Files:     map[string][]byte{classPath: []byte(orderServiceClassSrc("WRITE 'meta-v1'.", "WRITE 'save-v0'.")), repPath: []byte("REPORT zrep_314. BAD.\n")},
			Steps:     []json.RawMessage{sMeta, sRepBad},
		})
		if err != nil {
			t.Fatalf("Commit 1: %v", err)
		}
		_, j1, err := runner.StartMerge(ctx, MergeStartRequest{PrID: res.PR.ID, ApprovedBy: testActor})
		if err != nil {
			t.Fatalf("StartMerge #1: %v", err)
		}
		_, _ = jr.Wait(ctx, j1.ID)

		// Run explicit Reconcile (completes with KindPrReconcile State=succeeded -> needs_attention) before AcceptSapState.
		_, rj, err := runner.StartReconcile(ctx, res.PR.ID, "manual_check", testActor, 0, 0)
		if err != nil {
			t.Fatalf("StartReconcile: %v", err)
		}
		_, _ = jr.Wait(ctx, rj.ID)

		// While blocked in needs_attention, replaceSteps MUST still fail closed with SAP_PR_PENDING_PUBLICATION.
		if _, err := mgr.Commit(ctx, CommitRequest{
			WorkspaceID: "ws-314-b", ProfileID: "dev", PrID: res.PR.ID, ReplaceSteps: true,
			Files: map[string][]byte{repFixedPath: []byte("REPORT zrep_314_fix.\n")}, Steps: []json.RawMessage{sRepFix},
		}); !IsCode(err, ErrCodePendingPublication) {
			t.Fatalf("expected %s while blocked, got %v", ErrCodePendingPublication, err)
		}

		accepted, err := runner.AcceptSapState(ctx, res.PR.ID, testActor)
		if err != nil || accepted.State != StateOpen {
			t.Fatalf("AcceptSapState: pr=%+v err=%v", accepted, err)
		}

		// Commit(replaceSteps: true) after partial AcceptSapState must succeed and preserve confirmed method step.
		replaced, err := mgr.Commit(ctx, CommitRequest{
			WorkspaceID: "ws-314-b", ProfileID: "dev", BaseEnv: BaseEnvDEV, PrID: res.PR.ID, ReplaceSteps: true,
			Files: map[string][]byte{repFixedPath: []byte("REPORT zrep_314_fix.\n")},
			Steps: []json.RawMessage{sRepFix},
		})
		if err != nil {
			t.Fatalf("Commit(replaceSteps: true) after partial AcceptSapState failed: %v", err)
		}
		stepsAfter := ExtractMergeSteps(replaced.PR)
		if len(stepsAfter) != 2 || StepMethod(stepsAfter[0]) != metaMethod || stepsAfter[0].ExpectedETag != "etag-meta-1" || stepsAfter[1].ObjectKey != "REPORT:ZREP_314_FIX" {
			t.Fatalf("unexpected steps after partial replaceSteps: %+v", stepsAfter)
		}

		executedKeys = nil
		_, j2, err := runner.StartMerge(ctx, MergeStartRequest{PrID: res.PR.ID, ApprovedBy: testActor})
		if err != nil {
			t.Fatalf("StartMerge #2: %v", err)
		}
		_, _ = jr.Wait(ctx, j2.ID)
		final, _ := mgr.Get(ctx, res.PR.ID)
		if final.State != StateMerged {
			t.Fatalf("expected merged after partial replaceSteps, got state=%q reconcile=%+v", final.State, final.LastReconcile)
		}
		if len(executedKeys) != 1 || executedKeys[0] != "REPORT:ZREP_314_FIX:" {
			t.Fatalf("expected StartMerge #2 to execute only replaced step, got %v", executedKeys)
		}
	})

	// 3. Commit(replaceSteps: true) fixing a sibling method on the SAME class file preserves confirmed method & updates sibling method source.
	t.Run("replace_steps_same_class_sibling_method", func(t *testing.T) {
		t.Parallel()
		var failSave atomic.Bool
		failSave.Store(true)
		var executedMethods []string
		b := &fakeMergeBackend{
			executeStepFn: func(_ context.Context, _ *jobs.JobContext, _ *SapPullRequest, step MergeStep, tr, _ string, _ bool) (*StepWriteResult, error) {
				m := StepMethod(step)
				executedMethods = append(executedMethods, m)
				if m == metaMethod {
					return &StepWriteResult{
						StepIndex: step.Index, ObjectKey: step.ObjectKey, Path: step.Path, ActualETag: "etag-meta-1",
						CTS: &CTSEvidence{Outcome: CTSConfirmed, Transport: tr}, NormalizedReadback: true,
					}, nil
				}
				if failSave.Swap(false) {
					return nil, failure.New("HTTP_409", "execute", failure.EffectUnknown, failure.RetryNone, "save conflict")
				}
				return &StepWriteResult{
					StepIndex: step.Index, ObjectKey: step.ObjectKey, Path: step.Path, ActualETag: "etag-save-1",
					CTS: &CTSEvidence{Outcome: CTSConfirmed, Transport: tr}, NormalizedReadback: true,
				}, nil
			},
			inspectStepFn: func(_ context.Context, _ *jobs.JobContext, _ *SapPullRequest, step MergeStep, tr string) (*StepReconcileStatus, error) {
				id := IdentityOf(step)
				if id.Method == metaMethod {
					return &StepReconcileStatus{
						StepIndex: step.Index, Identity: id, ObjectKey: step.ObjectKey, Path: step.Path,
						Outcome: ReconcileConfirmedApplied, State: "recorded", ActualETag: "etag-meta-1",
						CTS: &CTSEvidence{Outcome: CTSConfirmed, Transport: tr}, InE071: true,
					}, nil
				}
				return &StepReconcileStatus{
					StepIndex: step.Index, Identity: id, ObjectKey: step.ObjectKey, Path: step.Path,
					Outcome: ReconcileConfirmedNotApplied, State: "remaining", ActualETag: "etag-save-0",
				}, nil
			},
		}
		mgr, jr, runner := newTestMergeHarness(t, b, nil)
		res, err := mgr.Commit(ctx, CommitRequest{
			WorkspaceID: "ws-314-c", ProfileID: "dev", BaseEnv: BaseEnvDEV, Title: "Sibling method replaceSteps", RequestedTransport: "DEVK900316",
			BaseFiles: map[string][]byte{classPath: []byte(baseClass)},
			Files:     map[string][]byte{classPath: []byte(orderServiceClassSrc("WRITE 'meta-v1'.", "WRITE 'save-bad'."))},
			Steps:     []json.RawMessage{orderMethodStepRaw(metaMethod, classPath, ""), orderMethodStepRaw("SAVE", classPath, "")},
		})
		if err != nil {
			t.Fatalf("Commit 1: %v", err)
		}
		_, j1, _ := runner.StartMerge(ctx, MergeStartRequest{PrID: res.PR.ID, ApprovedBy: testActor})
		_, _ = jr.Wait(ctx, j1.ID)
		if _, err := runner.AcceptSapState(ctx, res.PR.ID, testActor); err != nil {
			t.Fatalf("AcceptSapState: %v", err)
		}
		fixedSrc := orderServiceClassSrc("WRITE 'meta-v1'.", "WRITE 'save-fixed'.")
		replaced, err := mgr.Commit(ctx, CommitRequest{
			WorkspaceID: "ws-314-c", ProfileID: "dev", BaseEnv: BaseEnvDEV, PrID: res.PR.ID, ReplaceSteps: true,
			Files: map[string][]byte{classPath: []byte(fixedSrc)},
			Steps: []json.RawMessage{orderMethodStepRaw("SAVE", classPath, "")},
			TouchedObjects: []SapPrObjectRef{{
				ObjectType: "CLASS", ObjectName: "ZCL_ORDER_SERVICE", ObjectKey: "CLASS:ZCL_ORDER_SERVICE",
				Paths: []string{classPath}, Methods: []string{"SAVE"},
			}},
		})
		if err != nil {
			t.Fatalf("Commit(replaceSteps: true) sibling method: %v", err)
		}
		steps := ExtractMergeSteps(replaced.PR)
		if len(steps) != 2 || StepMethod(steps[0]) != metaMethod || StepMethod(steps[1]) != "SAVE" {
			t.Fatalf("expected both %s and SAVE after partial replaceSteps, got %+v", metaMethod, steps)
		}
		afterBytes, err := mgr.ReadBlob(ctx, replaced.PR.HeadCommit().AfterFiles[classPath])
		if err != nil || !strings.Contains(string(afterBytes), "WRITE 'save-fixed'.") {
			t.Fatalf("expected updated SAVE body in AfterFiles, got %q err=%v", string(afterBytes), err)
		}
		executedMethods = nil
		_, j2, err := runner.StartMerge(ctx, MergeStartRequest{PrID: res.PR.ID, ApprovedBy: testActor})
		if err != nil {
			t.Fatalf("StartMerge #2: %v", err)
		}
		_, _ = jr.Wait(ctx, j2.ID)
		if final, _ := mgr.Get(ctx, res.PR.ID); final.State != StateMerged {
			t.Fatalf("expected merged, got %q", final.State)
		}
		if len(executedMethods) != 1 || executedMethods[0] != "SAVE" {
			t.Fatalf("expected only SAVE executed, got %v", executedMethods)
		}
	})
}
