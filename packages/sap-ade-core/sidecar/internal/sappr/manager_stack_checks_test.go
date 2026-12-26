package sappr

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"sap-ade-sidecar/internal/store"
	"sap-ade-sidecar/internal/views"
)

type postAtcFakeBackend struct {
	*fakeMergeBackend
	triggeredPRIDs []string
}

func (b *postAtcFakeBackend) TriggerPostPublishATC(_ context.Context, pr *SapPullRequest) {
	b.mu.Lock()
	b.triggeredPRIDs = append(b.triggeredPRIDs, pr.ID)
	b.mu.Unlock()
}

func TestManager_CommitLifecycleOverlapsCommentsThreadsAndGC(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	now := time.Date(2026, 12, 20, 10, 0, 0, 0, time.UTC)
	clk := func() time.Time { return now }
	sq, err := store.OpenMemorySQLiteStore()
	if err != nil {
		t.Fatalf("OpenMemorySQLiteStore: %v", err)
	}
	t.Cleanup(func() { _ = sq.Close() })
	pub := NewPublicationStore(sq)
	blobs := NewMemoryBlobStore(clk)
	mgr, err := NewManager(ManagerOptions{PublicationStore: pub, Blobs: blobs, Clock: clk})
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}

	// 1. Initial commit creates PR#1 with monotonic PRVersion, auto-resolves on follow-up commit, detects ambiguity & overlaps.
	c1, err := mgr.Commit(ctx, CommitRequest{
		WorkspaceID: "ws-mgr", WorktreePath: "/wt/shared", ProfileID: "dev", BaseEnv: BaseEnvDEV, Title: "First PR", Message: "init",
		RequestedTransport: "DEVK900100",
		BaseFiles:          map[string][]byte{"src/z_a.prog.abap": []byte("REPORT z_a.\n")},
		Files:              map[string][]byte{"src/z_a.prog.abap": []byte("REPORT z_a.\nWRITE 'v1'.\n")},
		TouchedObjects:     []SapPrObjectRef{{ObjectType: "PROG", ObjectName: "Z_A", Paths: []string{"src/z_a.prog.abap"}}},
		Steps:              []json.RawMessage{makeStepJSON("PROG", "Z_A", "src/z_a.prog.abap", "e0")},
	})
	if err != nil || !c1.Created || c1.PR.Number != 1 {
		t.Fatalf("Commit 1: res=%+v err=%v", c1, err)
	}
	v1, _, _ := mgr.PublicationStore().GetPRVersion(ctx, c1.PR.ID)
	c2, err := mgr.Commit(ctx, CommitRequest{
		WorkspaceID: "ws-mgr", WorktreePath: "/wt/shared", ProfileID: "dev", BaseEnv: BaseEnvDEV, Message: "second",
		Files:          map[string][]byte{"src/z_a.prog.abap": []byte("REPORT z_a.\nWRITE 'v2'.\n")},
		TouchedObjects: []SapPrObjectRef{{ObjectType: "PROG", ObjectName: "Z_A", Paths: []string{"src/z_a.prog.abap"}}},
		Steps:          []json.RawMessage{makeStepJSON("PROG", "Z_A", "src/z_a.prog.abap", "e0")},
	})
	v2, _, _ := mgr.PublicationStore().GetPRVersion(ctx, c1.PR.ID)
	if err != nil || c2.Created || c2.PR.ID != c1.PR.ID || v2.Generation <= v1.Generation || len(c2.PR.Commits) != 2 {
		t.Fatalf("Commit 2 auto-resolve: res=%+v v1=%+v v2=%+v err=%v", c2, v1, v2, err)
	}

	p2, err := mgr.Commit(ctx, CommitRequest{
		WorkspaceID: "ws-mgr", WorktreePath: "/wt/shared", ProfileID: "dev", BaseEnv: BaseEnvDEV, CreateNew: true, Title: "Second PR",
		Files:          map[string][]byte{"src/z_a.prog.abap": []byte("REPORT z_a.\nWRITE 'other'.\n")},
		TouchedObjects: []SapPrObjectRef{{ObjectType: "PROG", ObjectName: "Z_A", Paths: []string{"src/z_a.prog.abap"}}},
		Steps:          []json.RawMessage{makeStepJSON("PROG", "Z_A", "src/z_a.prog.abap", "e0")},
	})
	if err != nil || !p2.Created || p2.PR.Number != 2 {
		t.Fatalf("CreateNew PR#2: res=%+v err=%v", p2, err)
	}
	if _, err := mgr.Commit(ctx, CommitRequest{WorkspaceID: "ws-mgr", ProfileID: "dev", BaseEnv: BaseEnvDEV, Message: "ambig"}); !IsCode(err, ErrCodeTargetAmbiguous) {
		t.Fatalf("expected ErrCodeTargetAmbiguous, got %v", err)
	}
	if overlaps, err := mgr.PublicationStore().DetectIntraWorktreeOverlaps(ctx, "ws-mgr"); err != nil || len(overlaps) == 0 {
		t.Fatalf("expected overlap warning between PR#1 and PR#2 on Z_A, got %+v err=%v", overlaps, err)
	}

	// 2. Comments, review threads, reply, and resolution.
	if _, err := mgr.AddComment(ctx, c1.PR.ID, testActor, "looks good"); err != nil {
		t.Fatalf("AddComment: %v", err)
	}
	th, err := mgr.CreateReviewThread(ctx, c1.PR.ID, CreateReviewThreadRequest{
		Path: "src/z_a.prog.abap", Line: 2, Body: "nit", Author: testActor,
	})
	if err != nil || th.Resolved {
		t.Fatalf("CreateReviewThread: %+v err=%v", th, err)
	}
	if _, err := mgr.ReplyReviewThread(ctx, c1.PR.ID, th.ID, testActor, "fixed"); err != nil {
		t.Fatalf("ReplyReviewThread: %v", err)
	}
	if resolved, err := mgr.ResolveReviewThread(ctx, c1.PR.ID, th.ID, true, testActor); err != nil || !resolved.Resolved {
		t.Fatalf("ResolveReviewThread: %+v err=%v", resolved, err)
	}

	// 3. #276: IsDraft & Update(DependsOnNumber) & clearing dependency.
	prDraft, err := mgr.Commit(ctx, CommitRequest{
		WorkspaceID: "ws-draft", ProfileID: "dev", BaseEnv: BaseEnvDEV, Title: "Draft PR", IsDraft: boolPtr(true),
		Files: map[string][]byte{"src/z_d.prog.abap": []byte("REPORT z_d.")},
		Steps: []json.RawMessage{makeStepJSON("PROG", "Z_D", "src/z_d.prog.abap", "e0")},
	})
	if err != nil || !prDraft.PR.IsDraft {
		t.Fatalf("draft commit: pr=%+v err=%v", prDraft.PR, err)
	}
	c1Num := c1.PR.Number
	updated, err := mgr.Update(ctx, prDraft.PR.ID, UpdatePatch{
		IsDraft: boolPtr(false), DependsOnNumber: &c1Num,
	})
	if err != nil || updated.IsDraft || updated.DependsOn != c1.PR.ID {
		t.Fatalf("Update draft+dep: pr=%+v err=%v", updated, err)
	}
	cleared, err := mgr.Update(ctx, prDraft.PR.ID, UpdatePatch{DependsOn: strPtr("")})
	if err != nil || cleared.DependsOn != "" {
		t.Fatalf("Update clear dep: pr=%+v err=%v", cleared, err)
	}

	// 4. SyncedTargetFiles blob GC protection + orphan cleanup.
	syncedBytes := []byte("REPORT z_a.\nWRITE 'synced'.\n")
	syncedPR, err := mgr.AutoSyncBaseline(ctx, c1.PR.ID, map[string][]byte{"src/z_a.prog.abap": []byte("REPORT z_a.\n")}, map[string][]byte{"src/z_a.prog.abap": syncedBytes}, map[string]string{"src/z_a.prog.abap": "e-sync"})
	if err != nil || syncedPR.SyncedTargetFiles["src/z_a.prog.abap"] == "" {
		t.Fatalf("AutoSyncBaseline: pr=%+v err=%v", syncedPR, err)
	}
	orphanSHA, _ := blobs.Put(ctx, []byte("orphan"))
	now = now.Add(2 * time.Hour)
	deleted, err := mgr.GarbageCollectBlobs(ctx, time.Hour)
	if err != nil || deleted != 1 {
		t.Fatalf("GarbageCollectBlobs: deleted=%d err=%v", deleted, err)
	}
	if has, _ := blobs.Has(ctx, orphanSHA); has {
		t.Fatalf("expected orphan blob deleted")
	}
	if got, err := mgr.ReadBlob(ctx, syncedPR.SyncedTargetFiles["src/z_a.prog.abap"]); err != nil || string(got) != string(syncedBytes) {
		t.Fatalf("synced blob lost after GC: %q err=%v", string(got), err)
	}
}

func TestStack_ValidationBranchingDepthAndPreflightScope(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	mgr, _, _ := newTestMergeHarness(t, defaultConfirmedMergeBackend(), nil)

	// NormalizeBaseEnv checks.
	if got, err := NormalizeBaseEnv("dev"); err != nil || got != BaseEnvDEV {
		t.Fatalf("NormalizeBaseEnv(dev): %q err=%v", got, err)
	}
	if _, err := NormalizeBaseEnv("INVALID"); err == nil {
		t.Fatalf("expected error for invalid baseEnv")
	}

	// Build chain A -> B -> C and branch A -> D.
	pA := commitOneStepPR(t, ctx, mgr, "ws-stk", "Z_A", "DEVK900100")
	pBRes, err := mgr.Commit(ctx, CommitRequest{
		WorkspaceID: "ws-stk", ProfileID: "dev", BaseEnv: BaseEnvDEV, CreateNew: true, DependsOn: pA.ID, Title: "B",
		Files: map[string][]byte{"src/z_b.prog.abap": []byte("REPORT z_b.")}, Steps: []json.RawMessage{makeStepJSON("PROG", "Z_B", "src/z_b.prog.abap", "e0")},
	})
	if err != nil {
		t.Fatalf("Commit B: %v", err)
	}
	pCRes, err := mgr.Commit(ctx, CommitRequest{
		WorkspaceID: "ws-stk", ProfileID: "dev", BaseEnv: BaseEnvDEV, CreateNew: true, DependsOn: pBRes.PR.ID, Title: "C",
		Files: map[string][]byte{"src/z_c.prog.abap": []byte("REPORT z_c.")}, Steps: []json.RawMessage{makeStepJSON("PROG", "Z_C", "src/z_c.prog.abap", "e0")},
	})
	if err != nil {
		t.Fatalf("Commit C: %v", err)
	}
	pDRes, err := mgr.Commit(ctx, CommitRequest{
		WorkspaceID: "ws-stk", ProfileID: "dev", BaseEnv: BaseEnvDEV, CreateNew: true, DependsOn: pA.ID, Title: "D",
		Files: map[string][]byte{"src/z_d.prog.abap": []byte("REPORT z_d.")}, Steps: []json.RawMessage{makeStepJSON("PROG", "Z_D", "src/z_d.prog.abap", "e0")},
	})
	if err != nil {
		t.Fatalf("Commit D: %v", err)
	}

	stk, mem, err := mgr.ComputeStack(ctx, pCRes.PR.ID)
	if err != nil || len(stk.Layers) != 3 || mem.Depth != 2 {
		t.Fatalf("ComputeStack(C): stk=%+v mem=%+v err=%v", stk, mem, err)
	}
	// Cycle detection: A depending on C must fail with ErrCodeDependencyCycle.
	if _, err := mgr.Update(ctx, pA.ID, UpdatePatch{DependsOn: strPtr(pCRes.PR.ID)}); !IsCode(err, ErrCodeDependencyCycle) {
		t.Fatalf("expected ErrCodeDependencyCycle, got %v", err)
	}
	// Cross-profile dependency & max stack depth rejected.
	prsMap := map[string]*SapPullRequest{
		"p1":  {ID: "p1", ProfileID: "dev", State: StateOpen},
		"p2":  {ID: "p2", ProfileID: "other", State: StateOpen},
		pA.ID: pA, pBRes.PR.ID: pBRes.PR, pCRes.PR.ID: pCRes.PR, pDRes.PR.ID: pDRes.PR,
	}
	if !AreRelatedInStack(prsMap, pA.ID, pCRes.PR.ID) || AreRelatedInStack(prsMap, pBRes.PR.ID, pDRes.PR.ID) {
		t.Fatalf("unexpected AreRelatedInStack results")
	}
	if err := ValidateDependency(prsMap, "p1", "dev", "p2"); !IsCode(err, ErrCodeCrossProfileDependency) {
		t.Fatalf("cross-profile dependency want %s, got %v", ErrCodeCrossProfileDependency, err)
	}
	deep := map[string]*SapPullRequest{}
	for i := 0; i <= MaxStackDepth+1; i++ {
		id := string(rune('a' + i))
		parent := ""
		if i > 0 {
			parent = string(rune('a' + i - 1))
		}
		deep[id] = &SapPullRequest{ID: id, ProfileID: "dev", State: StateOpen, DependsOn: parent}
	}
	if err := ValidateDependency(deep, "new-leaf", "dev", string(rune('a'+MaxStackDepth))); !IsCode(err, ErrCodeDependencyCycle) {
		t.Fatalf("max depth exceeded want %s, got %v", ErrCodeDependencyCycle, err)
	}

	// Stack preflight: unmerged ancestor chain A->B->C, cycle guard, and class main/part overlap.
	lookup := func(id string) (*SapPullRequest, bool) { p, ok := prsMap[id]; return p, ok }
	scope := CollectUnmergedAncestorPreflightScope(pCRes.PR, lookup)
	if len(scope.Ancestors) != 2 || !scope.TouchesObjectKey("PROG:Z_A") || !scope.TouchesObjectKey("PROG:Z_B") {
		t.Fatalf("unexpected preflight scope for C: %+v", scope)
	}
	// Cycle protection.
	cycA := &SapPullRequest{ID: "ca", State: StateOpen, DependsOn: "cb"}
	cycB := &SapPullRequest{ID: "cb", State: StateOpen, DependsOn: "ca"}
	cycScope := CollectUnmergedAncestorPreflightScope(cycA, func(id string) (*SapPullRequest, bool) {
		if id == "cb" {
			return cycB, true
		}
		return cycA, id == "ca"
	})
	if len(cycScope.Ancestors) != 1 {
		t.Fatalf("cycle guard failed: %+v", cycScope)
	}
	// Class main vs class_part overlap.
	ancCP := &SapPullRequest{
		ID: "anc-cp", State: StateOpen, HeadCommitOID: "c1",
		Commits: []SapPrCommit{{OID: "c1", Steps: []json.RawMessage{makeToolStepJSON("sap_write_class_part", map[string]any{"name": "ZCL_OV", "part": "testclasses"})}}},
	}
	childCP := &SapPullRequest{ID: "child-cp", State: StateOpen, DependsOn: "anc-cp"}
	cpScope := CollectUnmergedAncestorPreflightScope(childCP, func(id string) (*SapPullRequest, bool) { return ancCP, id == "anc-cp" })
	if !cpScope.TouchesObjectKey("CLASS:ZCL_OV") {
		t.Fatalf("expected class_part ancestor to overlap CLASS:ZCL_OV")
	}
}

func TestChecksAndPostATC_UpsertSummarizeCASAndReopen(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	now := time.Date(2026, 12, 20, 10, 0, 0, 0, time.UTC)

	// 1. SetChecks + SetChecksCAS + SummarizeChecks + concurrency.
	b := &postAtcFakeBackend{fakeMergeBackend: defaultConfirmedMergeBackend()}
	env := openSQLiteLifecycleEnv(t, "", b, 1)
	res, err := env.mgr.Commit(ctx, CommitRequest{
		WorkspaceID: "ws-pa", ProfileID: "dev", BaseEnv: BaseEnvDEV, Title: "Checks & PostATC", RequestedTransport: "DEVK900100",
		Files:          map[string][]byte{"src/z_pa.prog.abap": []byte("REPORT z_pa.")},
		TouchedObjects: []SapPrObjectRef{{ObjectType: "PROG", ObjectName: "Z_PA", Paths: []string{"src/z_pa.prog.abap"}}},
		Steps:          []json.RawMessage{makeStepJSON("PROG", "Z_PA", "src/z_pa.prog.abap", "e0")},
	})
	if err != nil {
		t.Fatalf("Commit: %v", err)
	}
	var wg sync.WaitGroup
	for _, k := range []string{CheckKindSyntaxArch, CheckKindATCGate, CheckKindABAPUnit, CheckKindPreflightEtag} {
		k := k
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := env.mgr.SetChecks(ctx, res.PR.ID, SapPrCheck{Kind: k, Status: CheckStatusSuccess, CommitOID: res.PR.HeadCommitOID}); err != nil {
				t.Errorf("SetChecks(%s): %v", k, err)
			}
		}()
	}
	wg.Wait()
	got, _ := env.mgr.Get(ctx, res.PR.ID)
	sum := SummarizeChecks(got.Checks)
	if len(got.Checks) != 4 || sum.Failed != 0 || sum.Passed != 4 {
		t.Fatalf("unexpected checks summary: %+v", sum)
	}
	if CheckMatchesPRHead(got, SapPrCheck{CommitOID: "other-oid"}) {
		t.Fatalf("expected stale check for different commit OID")
	}
	vChk, _, _ := env.pub.GetPRVersion(ctx, res.PR.ID)
	if _, applied, err := env.mgr.SetChecksCAS(ctx, res.PR.ID, PRVersion{HeadOID: vChk.HeadOID, Generation: vChk.Generation + 99}, SapPrCheck{Kind: CheckKindSyntaxArch, Status: CheckStatusFailure, CommitOID: res.PR.HeadCommitOID}); err != nil || applied {
		t.Fatalf("stale SetChecksCAS should not apply: applied=%v err=%v", applied, err)
	}

	// 2. Post-ATC: merge triggers PostPublishATC -> blocking Post-ATC blocks overlapping PR -> follow-up commit reopens -> SetPostAtcCAS guards.
	_, job, err := env.runner.StartMerge(ctx, MergeStartRequest{PrID: res.PR.ID, ExpectedHeadSha: res.PR.HeadCommitOID, ApprovedBy: testActor})
	if err != nil {
		t.Fatalf("StartMerge: %v", err)
	}
	_, _ = env.jr.Wait(ctx, job.ID)
	if len(b.triggeredPRIDs) != 1 || b.triggeredPRIDs[0] != res.PR.ID {
		t.Fatalf("expected TriggerPostPublishATC for %s, got %v", res.PR.ID, b.triggeredPRIDs)
	}
	mergedPR, _ := env.mgr.Get(ctx, res.PR.ID)
	if _, err := env.mgr.SetPostAtc(ctx, mergedPR.ID, &SapPrPostAtcResult{
		Status: PostAtcStatusActionRequired, CommitOID: mergedPR.HeadCommitOID,
		Summary: views.SapPostAtcSummary{P1: 1}, ViolatingSummary: views.SapPostAtcSummary{P1: 1}, CheckedAt: now.Format(time.RFC3339Nano),
	}); err != nil {
		t.Fatalf("SetPostAtc: %v", err)
	}
	child, _ := env.mgr.Commit(ctx, CommitRequest{
		WorkspaceID: "ws-pa", ProfileID: "dev", BaseEnv: BaseEnvDEV, Title: "Overlap", RequestedTransport: "DEVK900100", CreateNew: true,
		Files:          map[string][]byte{"src/z_pa.prog.abap": []byte("REPORT z_pa. * overlap")},
		TouchedObjects: []SapPrObjectRef{{ObjectType: "PROG", ObjectName: "Z_PA", Paths: []string{"src/z_pa.prog.abap"}}},
		Steps:          []json.RawMessage{makeStepJSON("PROG", "Z_PA", "src/z_pa.prog.abap", "e1")},
	})
	if _, _, err := env.runner.StartMerge(ctx, MergeStartRequest{PrID: child.PR.ID, ExpectedHeadSha: child.PR.HeadCommitOID, ApprovedBy: testActor}); !IsCode(err, ErrCodeATCActionRequired) {
		t.Fatalf("expected ErrCodeATCActionRequired, got %v", err)
	}
	reopened, err := env.mgr.Commit(ctx, CommitRequest{
		WorkspaceID: "ws-pa", ProfileID: "dev", BaseEnv: BaseEnvDEV, PrID: mergedPR.ID,
		Files: map[string][]byte{"src/z_pa.prog.abap": []byte("REPORT z_pa. * fix")},
		Steps: []json.RawMessage{makeStepJSON("PROG", "Z_PA", "src/z_pa.prog.abap", "e1")},
	})
	if err != nil || reopened.PR.State != StateOpen || reopened.PR.PostAtc == nil {
		t.Fatalf("reopen on follow-up commit: pr=%+v err=%v", reopened.PR, err)
	}
	vCur, _, _ := env.pub.GetPRVersion(ctx, reopened.PR.ID)
	staleVer := PRVersion{HeadOID: vCur.HeadOID, Generation: vCur.Generation + 99}
	if _, applied, err := env.mgr.SetPostAtcCAS(ctx, reopened.PR.ID, staleVer, &SapPrPostAtcResult{Status: "passed", CommitOID: reopened.PR.HeadCommitOID}); err != nil || applied {
		t.Fatalf("stale SetPostAtcCAS must not apply: applied=%v err=%v", applied, err)
	}
	if _, applied, err := env.mgr.SetPostAtcCAS(ctx, reopened.PR.ID, vCur, &SapPrPostAtcResult{Status: "passed", CommitOID: reopened.PR.HeadCommitOID}); err != nil || !applied {
		t.Fatalf("fresh SetPostAtcCAS failed: applied=%v err=%v", applied, err)
	}
}

func TestResolveEffectiveTarget_PrecedenceFailClosedAndEmpty(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	sq, err := store.OpenMemorySQLiteStore()
	if err != nil {
		t.Fatalf("OpenMemorySQLiteStore: %v", err)
	}
	t.Cleanup(func() { _ = sq.Close() })
	blobs := NewPublicationStore(sq)

	const path = "src/zrep_eff.prog.abap"
	headSHA, _ := blobs.Put(ctx, []byte("REPORT zrep_eff.\nWRITE 'head'.\n"))
	syncedSHA, _ := blobs.Put(ctx, []byte("REPORT zrep_eff.\nWRITE 'synced'.\n"))
	emptySHA, _ := blobs.Put(ctx, []byte{})
	pr := &SapPullRequest{
		ID: "pr-eff", HeadCommitOID: "c1",
		Commits:           []SapPrCommit{{OID: "c1", AfterFiles: map[string]string{path: headSHA}}},
		SyncedTargetFiles: map[string]string{path: syncedSHA},
	}

	got, err := ResolveEffectiveTarget(ctx, EffectiveTargetRequest{PR: pr, Path: "./" + path, InlineArgs: map[string]any{"source": "inline"}, ReadBlob: blobs.Get})
	if err != nil || !got.Found || got.Origin != EffectiveTargetOriginSynced || got.Source != "REPORT zrep_eff.\nWRITE 'synced'.\n" {
		t.Fatalf("synced precedence: %+v err=%v", got, err)
	}
	pr.SyncedTargetFiles[path] = emptySHA
	if got, err = ResolveEffectiveTarget(ctx, EffectiveTargetRequest{PR: pr, Path: path, InlineArgs: map[string]any{"source": "MUST NOT USE"}, ReadBlob: blobs.Get}); err != nil || !got.Found || got.Source != "" || len(got.Lines) != 0 {
		t.Fatalf("empty synced blob: %+v err=%v", got, err)
	}
	_ = sq.WithinTx(ctx, func(tx *sql.Tx) error {
		_, e := tx.ExecContext(ctx, `UPDATE pr_blobs SET content = ? WHERE sha = ?`, []byte("TAMPERED"), syncedSHA)
		return e
	})
	for _, tc := range []struct {
		name string
		sha  string
		rd   func(context.Context, string) ([]byte, error)
	}{
		{"tampered", syncedSHA, blobs.Get},
		{"empty_sha", "   ", blobs.Get},
		{"nil_reader", headSHA, nil},
	} {
		pr.SyncedTargetFiles[path] = tc.sha
		if _, err := ResolveEffectiveTarget(ctx, EffectiveTargetRequest{PR: pr, Path: path, InlineArgs: map[string]any{"source": "fallback"}, ReadBlob: tc.rd}); !IsCode(err, ErrCodeBlobNotFound) {
			t.Fatalf("%s: want %s, got %v", tc.name, ErrCodeBlobNotFound, err)
		}
	}
	sentinel := errors.New("disk offline")
	pr.SyncedTargetFiles[path] = headSHA
	if _, err := ResolveEffectiveTarget(ctx, EffectiveTargetRequest{PR: pr, Path: path, ReadBlob: func(context.Context, string) ([]byte, error) { return nil, sentinel }}); !errors.Is(err, sentinel) {
		t.Fatalf("expected sentinel propagation, got %v", err)
	}
	if got, err = ResolveEffectiveTarget(ctx, EffectiveTargetRequest{PR: &SapPullRequest{}, InlineArgs: map[string]any{"lines": []any{"L1", "L2"}}, ReadBlob: blobs.Get}); err != nil || !got.Found || !reflect.DeepEqual(got.Lines, []string{"L1", "L2"}) {
		t.Fatalf("inline lines: %+v err=%v", got, err)
	}
	if got, err = ResolveEffectiveTarget(ctx, EffectiveTargetRequest{PR: &SapPullRequest{}, Path: "src/missing.prog.abap", ReadBlob: blobs.Get}); err != nil || got.Found {
		t.Fatalf("missing target: %+v err=%v", got, err)
	}
	if cls := ClassifyMergeError(NewDomainError(ErrCodeBlobNotFound, "missing", nil)); cls.Transient || !cls.Fatal {
		t.Fatalf("BlobNotFound must be fatal non-transient: %+v", cls)
	}
}

func TestDiffAndMergeLines3Way(t *testing.T) {
	t.Parallel()
	for _, tc := range []struct {
		name, path, before, after, prefix string
		add, del                          int
	}{
		{"modified", `.\a\src\zcl_demo.clas.abap`, "line1\nline2\n-- old\n", "line1\nline2_mod\n++ new\nline3\n", "diff --git a/src/zcl_demo.clas.abap b/src/zcl_demo.clas.abap\n--- a/src/zcl_demo.clas.abap\n+++ b/src/zcl_demo.clas.abap\n@@ ", 3, 2},
		{"added", "/src/zcl_demo.clas.testclasses.abap", "", "CLASS ltc DEFINITION.\nENDCLASS.\n", "diff --git a/src/zcl_demo.clas.testclasses.abap b/src/zcl_demo.clas.testclasses.abap\nnew file mode 100644\n--- /dev/null\n+++ b/src/zcl_demo.clas.testclasses.abap\n@@ ", 2, 0},
		{"deleted", "b/src/zcl_old.clas.abap", "CLASS zcl_old DEFINITION.\nENDCLASS.\n", "", "diff --git a/src/zcl_old.clas.abap b/src/zcl_old.clas.abap\ndeleted file mode 100644\n--- a/src/zcl_old.clas.abap\n+++ /dev/null\n@@ ", 0, 2},
		{"unchanged", "src/same.abap", "same\n", "same\n", "", 0, 0},
	} {
		fd := DiffFileContents(tc.path, tc.before, tc.after)
		if fd.Additions != tc.add || fd.Deletions != tc.del || (tc.prefix != "" && !strings.HasPrefix(fd.Unified, tc.prefix)) || (tc.prefix == "" && fd.Unified != "") {
			t.Fatalf("%s: unexpected FileDiff %+v", tc.name, fd)
		}
	}
	ctx := context.Background()
	blobs := NewMemoryBlobStore()
	sA1, _ := blobs.Put(ctx, []byte("a1\n"))
	sA2, _ := blobs.Put(ctx, []byte("a2\n"))
	sB1, _ := blobs.Put(ctx, []byte("b1\n"))
	sC1, _ := blobs.Put(ctx, []byte("c1\n"))
	p1, err := DiffFileMaps(ctx, blobs, map[string]string{"a.abap": sA1, "b.abap": sB1}, map[string]string{"a.abap": sA2, "c.abap": sC1}, 0, 2)
	if err != nil || p1.TotalFiles != 3 || len(p1.Files) != 2 || !p1.HasMore {
		t.Fatalf("DiffFileMaps page1: %+v err=%v", p1, err)
	}
	p2, err := DiffFileMaps(ctx, blobs, map[string]string{"a.abap": sA1, "b.abap": sB1}, map[string]string{"a.abap": sA2, "c.abap": sC1}, 2, 2)
	if err != nil || len(p2.Files) != 1 || p2.HasMore || p2.Files[0].Status != "added" {
		t.Fatalf("DiffFileMaps page2: %+v err=%v", p2, err)
	}

	base := []string{"CLASS zcl DEFINITION.", "  PUBLIC SECTION.", "    METHODS run.", "ENDCLASS.", "  METHOD run.", "    WRITE 'base'.", "  ENDMETHOD."}
	for _, tc := range []struct {
		name     string
		cur, our []string
		conflict bool
	}{
		{"disjoint_clean", append([]string{"* hdr"}, base...), []string{"CLASS zcl DEFINITION.", "  PUBLIC SECTION.", "    METHODS run.", "ENDCLASS.", "  METHOD run.", "    WRITE 'pr'.", "  ENDMETHOD."}, false},
		{"same_line_conflict", []string{"CLASS zcl DEFINITION.", "  PUBLIC SECTION.", "    METHODS run.", "ENDCLASS.", "  METHOD run.", "    WRITE 'sap'.", "  ENDMETHOD."}, []string{"CLASS zcl DEFINITION.", "  PUBLIC SECTION.", "    METHODS run.", "ENDCLASS.", "  METHOD run.", "    WRITE 'pr'.", "  ENDMETHOD."}, true},
		{"identical_clean", []string{"CLASS zcl DEFINITION.", "  PUBLIC SECTION.", "    METHODS run.", "ENDCLASS.", "  METHOD run.", "    WRITE 'same'.", "  ENDMETHOD."}, []string{"CLASS zcl DEFINITION.", "  PUBLIC SECTION.", "    METHODS run.", "ENDCLASS.", "  METHOD run.", "    WRITE 'same'.", "  ENDMETHOD."}, false},
		{"touching_hunks_conflict", []string{"CLASS zcl DEFINITION.", "  PUBLIC SECTION.", "    METHODS run_sap.", "ENDCLASS.", "  METHOD run.", "    WRITE 'base'.", "  ENDMETHOD."}, []string{"CLASS zcl DEFINITION.", "  PUBLIC SECTION.", "    METHODS run.", "ENDCLASS. \" pr", "  METHOD run.", "    WRITE 'base'.", "  ENDMETHOD."}, true},
		{"cur_eq_base", base, []string{"CLASS zcl DEFINITION.", "  PUBLIC SECTION.", "    METHODS run.", "ENDCLASS.", "  METHOD run.", "    WRITE 'pr'.", "  ENDMETHOD."}, false},
	} {
		if _, conflict := MergeLines3Way(base, tc.cur, tc.our); conflict != tc.conflict {
			t.Fatalf("MergeLines3Way(%s): conflict=%v want %v", tc.name, conflict, tc.conflict)
		}
	}
}
