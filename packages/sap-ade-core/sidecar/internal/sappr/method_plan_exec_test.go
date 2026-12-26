package sappr

import (
	"context"
	"encoding/json"
	"strings"
	"testing"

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
