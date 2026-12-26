package sappr

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	_ "modernc.org/sqlite"

	"sap-ade-sidecar/internal/fakesaptest"
	"sap-ade-sidecar/internal/jobs"
	"sap-ade-sidecar/internal/sappr/fsm"
	"sap-ade-sidecar/internal/store"
	"sap-ade-sidecar/internal/views"
)

func assertActiveIndexMatchesRebuild(t *testing.T, ctx context.Context, pub *PublicationStore) {
	t.Helper()
	got, err := pub.GetActivePublicationIndex(ctx)
	if err != nil {
		t.Fatalf("GetActivePublicationIndex: %v", err)
	}
	want, err := pub.RebuildActivePublicationIndex(ctx)
	if err != nil {
		t.Fatalf("RebuildActivePublicationIndex: %v", err)
	}
	if got.Version != 1 || len(got.ActivePRs) != len(want.ActivePRs) || len(got.ActiveJobs) != len(want.ActiveJobs) {
		t.Fatalf("active index mismatch: got=%+v want=%+v", got, want)
	}
	for id, w := range want.ActivePRs {
		if g, ok := got.ActivePRs[id]; !ok || g != w {
			t.Fatalf("ActivePRs[%q]: got=%+v want=%+v", id, g, w)
		}
	}
	for id, w := range want.ActiveJobs {
		if g, ok := got.ActiveJobs[id]; !ok || g != w {
			t.Fatalf("ActiveJobs[%q]: got=%+v want=%+v", id, g, w)
		}
	}
}

func TestPublicationStore_SchemaLegacyMigrationAtomicityCASAndConcurrency(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	// 1. Schema bootstrap & one-time legacy KV migration + legacy Post-ATC CRUD.
	dir := t.TempDir()
	sq, err := store.OpenFastDiskSQLiteStore(dir)
	if err != nil {
		t.Fatalf("OpenFastDiskSQLiteStore: %v", err)
	}
	t.Cleanup(func() { _ = sq.Close() })
	db, err := sql.Open("sqlite", filepath.Join(dir, "state.sqlite"))
	if err != nil {
		t.Fatalf("sql.Open: %v", err)
	}
	defer func() { _ = db.Close() }()
	rows, err := db.Query(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`)
	if err != nil {
		t.Fatalf("sqlite_master: %v", err)
	}
	var before []string
	for rows.Next() {
		var n string
		_ = rows.Scan(&n)
		before = append(before, n)
	}
	_ = rows.Close()
	if !slices.Equal(before, []string{"sap_ade_kv"}) {
		t.Fatalf("expected only sap_ade_kv before NewPublicationStore, got %v", before)
	}

	legacyPR := SapPullRequest{
		ID: "pr-legacy-1", ProfileID: "prof-dev", Number: 7, WorkspaceID: "ws-leg", BaseEnv: BaseEnvDEV,
		Title: "Legacy Open PR", State: StateOpen, HeadCommitOID: "c-leg", CreatedAt: "2026-12-20T00:00:00Z", UpdatedAt: "2026-12-20T00:00:00Z",
		ApprovalGrant: &MergeApprovalGrant{ID: "g-leg", PrID: "pr-legacy-1", ProfileID: "prof-dev", CommitOID: "c-leg"},
	}
	rawPR, _ := json.Marshal(legacyPR)
	_ = sq.Set(ctx, PRStorageKey(legacyPR.ID), rawPR)
	rawJob, _ := json.Marshal(jobs.BackgroundJob{ID: "job-leg", Kind: jobs.KindPrChecks, State: jobs.StateSucceeded, PrID: legacyPR.ID})
	_ = sq.Set(ctx, jobs.JobStorageKey("job-leg"), rawJob)

	pub := NewPublicationStore(sq)
	if pub.ReadMode() != ReadModeSQLOnly || pub.LastCutoverError() != nil {
		t.Fatalf("cutover state: mode=%q err=%v", pub.ReadMode(), pub.LastCutoverError())
	}
	if gotPR, ok, err := pub.GetPR(ctx, legacyPR.ID); err != nil || !ok || gotPR.Number != 7 || gotPR.ApprovalGrant == nil {
		t.Fatalf("migrated legacy PR mismatch: pr=%+v ok=%v err=%v", gotPR, ok, err)
	}
	if gotJob, ok, err := pub.GetJob(ctx, "job-leg"); err != nil || !ok || gotJob.ID != "job-leg" {
		t.Fatalf("migrated legacy job mismatch: job=%+v ok=%v err=%v", gotJob, ok, err)
	}
	if keys, _ := sq.Keys(ctx); slices.ContainsFunc(keys, IsLegacyPublicationKVKey) {
		t.Fatalf("legacy KV keys not retired: %v", keys)
	}
	rec := PublicationPostAtcRecord{WorkspaceID: "ws-leg", EntryID: "e1", ProfileID: "prof-dev", Result: &views.SapPrPostAtcResult{Status: "passed"}}
	if err := pub.SaveLegacyPostAtc(ctx, rec); err != nil {
		t.Fatalf("SaveLegacyPostAtc: %v", err)
	}
	if got, ok, err := pub.GetLegacyPostAtc(ctx, "ws-leg", "e1"); err != nil || !ok || got.Result.Status != "passed" {
		t.Fatalf("GetLegacyPostAtc: %+v ok=%v err=%v", got, ok, err)
	}
	if del, err := pub.DeleteLegacyPostAtc(ctx, "ws-leg", "e1"); err != nil || !del {
		t.Fatalf("DeleteLegacyPostAtc: del=%v err=%v", del, err)
	}

	// 2. Atomicity fault rollback, CAS checks/post-ATC, grant rollback, panic rollback & concurrent reads/writes.
	env := openSQLiteLifecycleEnv(t, "", nil, 1)
	env.fkv.AddFault(fakesaptest.FaultPoint{Operation: "Commit", NthCall: 1, Err: errors.New("disk full")})
	if _, err := env.mgr.Commit(ctx, CommitRequest{
		WorkspaceID: "ws-f", ProfileID: "prof-dev", BaseEnv: BaseEnvDEV, Title: "Fail Commit",
		Files: map[string][]byte{"src/z1.prog.abap": []byte("REPORT z1.")},
	}); err == nil {
		t.Fatal("expected Commit to fail on injected fault")
	}
	if all, _ := env.pub.ListAllPRs(ctx); len(all) != 0 {
		t.Fatalf("expected 0 PRs after rolled-back Commit, got %d", len(all))
	}

	res := commitOneStepPR(t, ctx, env.mgr, "ws-ok", "Z_OK", "DEVK900100")
	v1, ok, err := env.pub.GetPRVersion(ctx, res.ID)
	if err != nil || !ok || v1.Generation == 0 {
		t.Fatalf("GetPRVersion: v=%+v ok=%v err=%v", v1, ok, err)
	}
	if _, applied, err := env.pub.UpdatePRChecksCAS(ctx, res.ID, v1, "2026-12-25T10:01:00Z", SapPrCheck{Kind: CheckKindSyntaxArch, Status: CheckStatusSuccess, CommitOID: res.HeadCommitOID}); err != nil || !applied {
		t.Fatalf("UpdatePRChecksCAS matching: applied=%v err=%v", applied, err)
	}
	if _, applied, err := env.pub.UpdatePRChecksCAS(ctx, res.ID, PRVersion{HeadOID: v1.HeadOID, Generation: v1.Generation + 99}, "2026-12-25T10:02:00Z", SapPrCheck{Kind: CheckKindATCGate, Status: CheckStatusFailure, CommitOID: res.HeadCommitOID}); err != nil || applied {
		t.Fatalf("UpdatePRChecksCAS stale: applied=%v err=%v", applied, err)
	}
	grant, err := env.mgr.IssueApprovalGrant(ctx, res.ID, testActor, DefaultGrantTTL)
	if err != nil {
		t.Fatalf("IssueApprovalGrant: %v", err)
	}
	env.fkv.AddFault(fakesaptest.FaultPoint{Operation: "Commit", NthCall: 1, Err: errors.New("tx fail")})
	if _, _, err := env.mgr.TransitionState(ctx, res.ID, StateMerged, TransitionOptions{RevokeGrantIfID: grant.ID}); err == nil {
		t.Fatal("expected TransitionState fault error")
	}
	if gotPR, _ := env.mgr.Get(ctx, res.ID); gotPR.State != StateOpen {
		t.Fatalf("state leaked across rollback: %q", gotPR.State)
	}
	if gotGrant, _ := env.mgr.GetApprovalGrant(ctx, res.ID); gotGrant.Revoked {
		t.Fatal("grant revocation leaked across rollback")
	}
	func() {
		defer func() { _ = recover() }()
		_ = env.pub.RunInTx(ctx, func(tx *PublicationTx) error {
			pr, _, _ := tx.GetPR(res.ID)
			pr.Title = "SHOULD_ROLLBACK"
			_ = tx.SavePR(pr)
			panic("boom")
		})
	}()
	if afterPanic, _ := env.mgr.Get(ctx, res.ID); afterPanic.Title == "SHOULD_ROLLBACK" {
		t.Fatal("panic inside RunInTx committed partial write")
	}

	var wg sync.WaitGroup
	for g := 0; g < 4; g++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for k := 0; k < 4; k++ {
				_, _ = env.mgr.Commit(ctx, CommitRequest{
					WorkspaceID: "ws-conc", ProfileID: "prof-conc", BaseEnv: BaseEnvDEV, CreateNew: true,
					Title: fmt.Sprintf("C-%d-%d", id, k), Files: map[string][]byte{fmt.Sprintf("src/zc%d_%d.prog.abap", id, k): []byte("REPORT z.")},
				})
				_, _ = env.pub.GetActivePublicationIndex(ctx)
			}
		}(g)
	}
	wg.Wait()
	assertActiveIndexMatchesRebuild(t, ctx, env.pub)
}

func TestOutbox_AtomicEnqueueWorkerDeliveryAndInvariantI02(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	now := time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)
	clk := func() time.Time { return now }

	sq, err := store.OpenMemorySQLiteStore()
	if err != nil {
		t.Fatalf("OpenMemorySQLiteStore: %v", err)
	}
	t.Cleanup(func() { _ = sq.Close() })
	pub := NewPublicationStore(sq)

	var notified atomic.Int32
	pub.SetOnOutboxEnqueued(func() { notified.Add(1) })
	mgr, _ := NewManager(ManagerOptions{PublicationStore: pub, Clock: clk})
	jr := jobs.NewRunner(jobs.RunnerOptions{JobStore: pub, ServerCtx: ctx, Clock: clk})
	t.Cleanup(func() { _ = jr.Shutdown(context.Background()) })
	b := defaultConfirmedMergeBackend()
	b.readBlobFn = mgr.ReadBlob
	runner, _ := NewMergeRunner(MergeRunnerOptions{Manager: mgr, Jobs: jr, Backend: b, Clock: clk})

	// 1. I-02: EnqueueOutboxEffects rejects SAP-mutating effect kinds.
	if err := pub.RunInTx(ctx, func(tx *PublicationTx) error {
		_, e := tx.EnqueueOutboxEffects([]fsm.OutboxEffect{{Kind: fsm.EffectKind("sap_write_source"), IdempotencyKey: "bad-i02", PRID: "pr-i02", CreatedAt: now}})
		return e
	}); err == nil || !strings.Contains(err.Error(), "I-02") {
		t.Fatalf("expected I-02 rejection, got %v", err)
	}

	// 2. Rolled-back tx leaves zero outbox rows.
	sentinel := errors.New("tx rollback")
	_ = pub.RunInTx(ctx, func(tx *PublicationTx) error {
		_, _ = tx.EnqueueOutboxEffects([]fsm.OutboxEffect{{Kind: fsm.EffectUIEvent, IdempotencyKey: "rb-1", PRID: "pr-rb", CreatedAt: now}})
		return sentinel
	})

	// 3. Merge parent with child -> atomically enqueues UI, Audit, PushOutcome, PostATC, ChildRecheck -> worker drains all.
	parent := commitOneStepPR(t, ctx, mgr, "ws-ob", "Z_OB", "DEVK900111")
	if _, err := mgr.Commit(ctx, CommitRequest{
		WorkspaceID: "ws-ob", ProfileID: "dev", BaseEnv: BaseEnvDEV, Title: "Child", RequestedTransport: "DEVK900112", DependsOn: parent.ID,
		Files: map[string][]byte{"src/z_ch.prog.abap": []byte("REPORT z_ch.")},
		Steps: []json.RawMessage{makeStepJSON("PROG", "Z_CH", "src/z_ch.prog.abap", "e0")},
	}); err != nil {
		t.Fatalf("Commit child: %v", err)
	}
	_, job, err := runner.StartMerge(ctx, MergeStartRequest{PrID: parent.ID, ExpectedHeadSha: parent.HeadCommitOID, ApprovedBy: testActor})
	if err != nil {
		t.Fatalf("StartMerge: %v", err)
	}
	if finalJob, err := jr.Wait(ctx, job.ID); err != nil || finalJob.State != jobs.StateSucceeded {
		t.Fatalf("Wait: job=%+v err=%v", finalJob, err)
	}
	if notified.Load() == 0 {
		t.Fatal("expected OnOutboxEnqueued callback to fire")
	}

	seen := map[store.OutboxKind]int{}
	worker, err := store.NewOutboxWorker(pub.Outbox(), store.OutboxWorkerOptions{
		Owner: "test-worker", Now: clk,
		Handler: func(_ context.Context, rec store.OutboxRecord) error {
			if !store.IsValidOutboxKind(rec.Kind) || rec.IdempotencyKey == "rb-1" {
				t.Errorf("unexpected outbox record: %+v", rec)
			}
			seen[rec.Kind]++
			return nil
		},
	})
	if err != nil {
		t.Fatalf("NewOutboxWorker: %v", err)
	}
	drained, err := worker.DrainOnce(ctx)
	if err != nil || drained.Leased == 0 || drained.Delivered != drained.Leased {
		t.Fatalf("DrainOnce: %+v err=%v", drained, err)
	}
	for _, want := range []store.OutboxKind{
		store.OutboxKindUIEvent, store.OutboxKindAuditEvent, store.OutboxKindPushOutcomeReport,
		store.OutboxKindTriggerPostATC, store.OutboxKindTriggerChildRecheck,
	} {
		if seen[want] == 0 {
			t.Errorf("missing outbox kind %q in %v", want, seen)
		}
	}
}

func TestAtomicLifecycleAndV160Reliability_FaultsCancelConcurrencyAndCrashRecovery(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	// 1. Atomic lifecycle fault on StartMerge Commit leaves PR clean (state=open, 0 active jobs, 0 grants).
	env := openSQLiteLifecycleEnv(t, "", nil, 1)
	pr := commitOneStepPR(t, ctx, env.mgr, "ws-al", "Z_AL", "DEVK900200")
	env.fkv.AddFault(fakesaptest.FaultPoint{Operation: "Commit", NthCall: 1, Err: errors.New("start merge commit fail")})
	if _, _, err := env.runner.StartMerge(ctx, MergeStartRequest{PrID: pr.ID, ExpectedHeadSha: pr.HeadCommitOID, ApprovedBy: testActor}); err == nil {
		t.Fatal("expected StartMerge commit fault")
	}
	assertPublicationStorageInvariants(t, ctx, env.pub)
	if got, _ := env.mgr.Get(ctx, pr.ID); got.State != StateOpen || got.ActiveJobID != "" {
		t.Fatalf("PR dirty after StartMerge rollback: %+v", got)
	}

	// 2. Concurrent StartMerge on same PR: strictly 1 succeeds, others get ErrCodeMergeInProgress / ErrCodeInvalidState.
	started := make(chan struct{})
	release := make(chan struct{})
	bConc := defaultConfirmedMergeBackend()
	origExec := bConc.executeStepFn
	bConc.executeStepFn = func(c context.Context, jc *jobs.JobContext, p *SapPullRequest, st MergeStep, tr, et string, sb bool) (*StepWriteResult, error) {
		select {
		case <-started:
		default:
			close(started)
		}
		<-release
		return origExec(c, jc, p, st, tr, et, sb)
	}
	env2 := openSQLiteLifecycleEnv(t, "", bConc, 1)
	pr2 := commitOneStepPR(t, ctx, env2.mgr, "ws-c2", "Z_C2", "DEVK900201")
	var okCnt atomic.Int32
	var wg sync.WaitGroup
	var winJobID atomic.Value
	for i := 0; i < 6; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, j, err := env2.runner.StartMerge(ctx, MergeStartRequest{PrID: pr2.ID, ExpectedHeadSha: pr2.HeadCommitOID, ApprovedBy: testActor}); err == nil {
				okCnt.Add(1)
				winJobID.Store(j.ID)
			}
		}()
	}
	<-started
	close(release)
	wg.Wait()
	if okCnt.Load() != 1 {
		t.Fatalf("expected exactly 1 concurrent StartMerge winner, got %d", okCnt.Load())
	}
	_, _ = env2.jr.Wait(ctx, winJobID.Load().(string))
	assertPublicationStorageInvariants(t, ctx, env2.pub)

	// 3. CheckpointPending survives restart and completes cleanly via RecoverOnStartup.
	dir := t.TempDir()
	bFailCkpt := defaultConfirmedMergeBackend()
	bFailCkpt.checkpointsFn = func(context.Context, *SapPullRequest, []StepWriteResult) (map[string]string, error) {
		return nil, errors.New("checkpoint disk busy")
	}
	env3 := openSQLiteLifecycleEnv(t, dir, bFailCkpt, 1)
	pr3 := commitOneStepPR(t, ctx, env3.mgr, "ws-cp", "Z_CP", "DEVK900202")
	_, j3, err := env3.runner.StartMerge(ctx, MergeStartRequest{PrID: pr3.ID, ExpectedHeadSha: pr3.HeadCommitOID, ApprovedBy: testActor})
	if err != nil {
		t.Fatalf("StartMerge cp: %v", err)
	}
	_, _ = env3.jr.Wait(ctx, j3.ID)
	if mid, _ := env3.mgr.Get(ctx, pr3.ID); mid.State != StateCheckpointPending {
		t.Fatalf("expected StateCheckpointPending, got %q", mid.State)
	}
	env3.close()

	// Reopen on same disk dir with working checkpoint backend -> RecoverOnStartup completes checkpoint -> StateMerged.
	env3b := openSQLiteLifecycleEnv(t, dir, defaultConfirmedMergeBackend(), 1)
	if _, err := env3b.runner.RecoverOnStartup(ctx); err != nil {
		t.Fatalf("RecoverOnStartup: %v", err)
	}
	waitAllPRJobs(t, ctx, env3b.jr, pr3.ID)
	if done, _ := env3b.mgr.Get(ctx, pr3.ID); done.State != StateMerged {
		t.Fatalf("expected StateMerged after checkpoint recovery, got %q", done.State)
	}
	assertPublicationStorageInvariants(t, ctx, env3b.pub)
}

func TestFSMPlanWiring_IllegalTransitionBlocked(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	mgr, _, _ := newTestMergeHarness(t, defaultConfirmedMergeBackend(), nil)
	pr := commitOneStepPR(t, ctx, mgr, "ws-fsm", "Z_FSM", "DEVK900203")
	if _, _, err := mgr.Close(ctx, pr.ID); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if _, _, err := mgr.TransitionState(ctx, pr.ID, StateMerging, TransitionOptions{}); !IsCode(err, ErrCodeInvalidState) {
		t.Fatalf("closed -> merging must fail with ErrCodeInvalidState, got %v", err)
	}
}
