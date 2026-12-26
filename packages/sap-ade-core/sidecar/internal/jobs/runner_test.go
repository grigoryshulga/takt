package jobs

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"sap-ade-sidecar/internal/domain/failure"
	"sap-ade-sidecar/internal/fakesaptest"
	"sap-ade-sidecar/internal/store"
)

var noopJob, noopCb = func(*JobContext) error { return nil }, func(*JobContext) {}

func mustOK(t *testing.T, err error, msg string) {
	t.Helper()
	if err != nil {
		t.Fatalf("%s: %v", msg, err)
	}
}
func stepClock(start time.Time, step time.Duration) func() time.Time {
	var tick atomic.Int64
	return func() time.Time { return start.Add(time.Duration(tick.Add(1)) * step) }
}
func openSQLite(t *testing.T, dir string, cleanup bool) *store.SQLiteStore {
	t.Helper()
	var sq *store.SQLiteStore
	var err error
	if dir == "" {
		sq, err = store.OpenMemorySQLiteStore()
	} else {
		sq, err = store.OpenFastDiskSQLiteStore(dir)
	}
	mustOK(t, err, "openSQLite")
	if cleanup {
		t.Cleanup(func() { _ = sq.Close() })
	}
	return sq
}
func newFaultEnv(t *testing.T, ctx context.Context, dir string, cleanup bool) (*store.SQLiteStore, *fakesaptest.FaultKVStore, *KVJobStore, *BackgroundJobRunner, chan error) {
	t.Helper()
	sq := openSQLite(t, dir, cleanup)
	fkv, pErr := fakesaptest.NewFaultKVStore(sq), make(chan error, 8)
	js := NewKVJobStore(fkv)
	r := NewRunner(RunnerOptions{JobStore: js, ServerCtx: ctx, OnPersistError: func(_, _ string, err error) { pErr <- err }})
	if cleanup {
		t.Cleanup(func() { _ = r.Shutdown(context.Background()) })
	}
	return sq, fkv, js, r, pErr
}
func recoverAfterRestart(t *testing.T, ctx context.Context, dir string, wantMarked int, onEv func(BackgroundJob), clock func() time.Time) *BackgroundJobRunner {
	t.Helper()
	r := NewRunner(RunnerOptions{JobStore: NewKVJobStore(openSQLite(t, dir, true)), ServerCtx: ctx, Clock: clock, OnJobChanged: onEv})
	t.Cleanup(func() { _ = r.Shutdown(context.Background()) })
	if marked, err := r.MarkOrphanedRunningJobs(ctx, "sidecar_restarted"); err != nil || marked != wantMarked {
		t.Fatalf("MarkOrphanedRunningJobs: got=%d want=%d err=%v", marked, wantMarked, err)
	}
	if active, err := r.ListActive(ctx); err != nil || len(active) != 0 {
		t.Fatalf("expected 0 active after recovery, got %+v err=%v", active, err)
	}
	return r
}
func awaitCh[T any](t *testing.T, ch <-chan T, desc string) T {
	t.Helper()
	select {
	case v := <-ch:
		return v
	case <-time.After(5 * time.Second):
		t.Fatalf("timed out waiting for %s", desc)
		var zero T
		return zero
	}
}
func runParallel(n int, fn func(int)) {
	var wg sync.WaitGroup
	wg.Add(n)
	for i := range n {
		go func() { defer wg.Done(); fn(i) }()
	}
	wg.Wait()
}
func mustSubmit(t *testing.T, r *BackgroundJobRunner, req SubmitRequest, fn JobFunc) *BackgroundJob {
	t.Helper()
	j, err := r.Submit(req, fn)
	mustOK(t, err, "Submit "+req.ID)
	return j
}
func mustWait(t *testing.T, r *BackgroundJobRunner, id string) *BackgroundJob {
	t.Helper()
	j, err := r.Wait(context.Background(), id)
	mustOK(t, err, "Wait "+id)
	return j
}
func submitBlocked(t *testing.T, r *BackgroundJobRunner, req SubmitRequest, waitCancel bool, onStart, afterRelease func(*JobContext)) (*BackgroundJob, <-chan struct{}, chan struct{}) {
	t.Helper()
	started, cancelSeen, release := make(chan struct{}), make(chan struct{}), make(chan struct{})
	j := mustSubmit(t, r, req, func(jc *JobContext) error {
		if onStart != nil {
			onStart(jc)
		}
		close(started)
		if waitCancel {
			<-jc.Context().Done()
			close(cancelSeen)
		}
		if afterRelease != nil {
			<-release
			afterRelease(jc)
			return nil
		}
		return jc.Context().Err()
	})
	<-started
	return j, cancelSeen, release
}
func newEventRecorder() (func(BackgroundJob), func() []BackgroundJob) {
	var mu sync.Mutex
	var evs []BackgroundJob
	return func(j BackgroundJob) { mu.Lock(); evs = append(evs, j); mu.Unlock() },
		func() []BackgroundJob { mu.Lock(); defer mu.Unlock(); return slices.Clone(evs) }
}
func assertActiveIDs(t *testing.T, js *KVJobStore, want ...string) {
	t.Helper()
	if got, err := js.ListActiveJobIDs(context.Background()); err != nil || !slices.Equal(got, want) {
		t.Fatalf("ListActiveJobIDs: got=%v want=%v err=%v", got, want, err)
	}
}
func assertJob(t *testing.T, get func(context.Context, string) (*BackgroundJob, bool, error), id, state, code string) *BackgroundJob {
	t.Helper()
	j, ok, err := get(context.Background(), id)
	if err != nil || !ok || j.State != state || (code != "" && j.ErrorCode != code) {
		t.Fatalf("job %s: got=%+v ok=%v err=%v want=(%s,%s)", id, j, ok, err, state, code)
	}
	return j
}
func armFault(fkv *fakesaptest.FaultKVStore, op, prefix string, err error) {
	fkv.AddFault(fakesaptest.FaultPoint{Operation: op, KeyPrefix: prefix, NthCall: 1, Err: err})
}
func triggerDrainTimeout(t *testing.T, r *BackgroundJobRunner, ctx context.Context, cancelSeen <-chan struct{}) error {
	t.Helper()
	dCtx, cancelDrain := context.WithCancel(ctx)
	done := make(chan error, 1)
	go func() { done <- r.Drain(dCtx) }()
	awaitCh(t, cancelSeen, "cancel observation")
	cancelDrain()
	return awaitCh(t, done, "Drain timeout")
}

type closedWriteTrackingKV struct {
	*store.SQLiteStore
	closed           atomic.Bool
	writesAfterClose atomic.Int32
}

func (g *closedWriteTrackingKV) Close() error { g.closed.Store(true); return g.SQLiteStore.Close() }
func (g *closedWriteTrackingKV) RunInTx(ctx context.Context, fn func(store.KVTx) error) error {
	if g.closed.Load() {
		g.writesAfterClose.Add(1)
	}
	return g.SQLiteStore.RunInTx(ctx, fn)
}

func TestRunner_LifecyclePhaseStatsFiltersAndErrors(t *testing.T) {
	t.Parallel()
	ctx, kv := context.Background(), store.NewMemoryStore()
	onEv, getEv := newEventRecorder()
	r := NewRunner(RunnerOptions{Storage: kv, ServerCtx: ctx, OnJobChanged: onEv, Clock: stepClock(time.Date(2026, 12, 16, 10, 0, 0, 0, time.UTC), 10*time.Millisecond)})
	t.Cleanup(func() { _ = r.Shutdown(ctx) })

	sub := mustSubmit(t, r, SubmitRequest{
		Kind: KindPrMerge, WorkspaceID: "ws-1", ProfileID: "prof-1", PrID: "pr-1",
		PrNumber: 7, CommitOID: "0123456789abcdef0123456789abcdef01234567", Label: "Merging PR#7", TotalSteps: 2,
	}, func(jc *JobContext) error {
		ph := jc.Stats().StartPhase("preflight")
		ph.AddHTTPCalls(2)
		ph.AddWaves(1)
		ph.AddCacheHit()
		ph.AddCacheMiss()
		ph.End()
		s1 := 1
		jc.UpdateProgress(ProgressUpdate{Phase: "executing", Label: "Step 1/2", CompletedSteps: &s1, StepStates: []string{"succeeded", "running"}})
		jc.SetCreatedTransport("DEVK900123")
		jc.SetRetry(1, 3, "2026-12-16T10:05:00Z")
		return nil
	})
	got := mustWait(t, r, sub.ID)
	if got.State != StateSucceeded || got.Pct != 100 || got.CompletedSteps != 2 || got.CreatedTRKORR != "DEVK900123" ||
		got.ResumeAttempt != 1 || got.MaxResumeAttempts != 3 || len(got.PhaseStats) != 1 || got.PhaseStats[0].Phase != "preflight" ||
		got.PhaseStats[0].HTTPCalls != 2 || got.PhaseStats[0].Waves != 1 || got.PhaseStats[0].CacheHits != 1 || got.PhaseStats[0].CacheMisses != 1 {
		t.Fatalf("unexpected final job: %+v", got)
	}
	raw, ok, err := kv.Get(ctx, JobStorageKey(sub.ID))
	active, aErr := r.ListActive(ctx)
	if evs := getEv(); err != nil || !ok || len(raw) == 0 || aErr != nil || len(active) != 0 || len(evs) < 3 || evs[len(evs)-1].State != StateSucceeded {
		t.Fatalf("post-completion mismatch: ok=%v active=%d evs=%d errs=%v/%v", ok, len(active), len(evs), err, aErr)
	}
	mustWait(t, r, mustSubmit(t, r, SubmitRequest{Kind: KindPrChecks, WorkspaceID: "ws-2", PrID: "pr-2"}, func(*JobContext) error {
		return NewJobFailure("SYNTAX_ERR", "check", failure.EffectNone, failure.RetryNone, "bad syntax", nil)
	}).ID)
	for i, f := range []ListFilter{{}, {WorkspaceID: "ws-1"}, {PrID: "pr-2"}, {Kind: KindPrChecks}, {State: StateFailed}, {Limit: 1}} {
		if list, err := r.List(ctx, f); err != nil || (i == 0 && len(list) != 2) || (i > 0 && len(list) != 1) {
			t.Errorf("List(%+v): got %d err=%v", f, len(list), err)
		}
	}
	inner := failure.New("INNER_CODE", "inner_phase", failure.EffectUnknown, failure.RetryAfterReconcile, "inner msg")
	je := NewJobError("", "", inner)
	var f *failure.Failure
	if !errors.As(je, &f) || f.Code != "INNER_CODE" || f.Phase != "inner_phase" || je.SAPErrorCode() != "" || !errors.Is(je, inner) {
		t.Fatalf("JobError mismatch: f=%+v err=%v", f, je)
	}
}

func TestRunner_PerDestinationReadSemaphore(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	t.Cleanup(cancel)
	r := NewRunner(RunnerOptions{Storage: store.NewMemoryStore(), ServerCtx: ctx, MaxReadConcurrency: 2})
	t.Cleanup(func() { _ = r.Shutdown(ctx) })

	const dest, total = "DEV:100", 6
	entered, release := make(chan struct{}, total), make(chan struct{})
	var inFlight, maxObs, completed atomic.Int32
	var wg sync.WaitGroup
	acquire := func(hold bool) {
		defer wg.Done()
		rel, err := r.AcquireRead(ctx, dest)
		if err != nil {
			t.Errorf("AcquireRead: %v", err)
			return
		}
		defer func() { inFlight.Add(-1); completed.Add(1); rel() }()
		for cur, prev := inFlight.Add(1), maxObs.Load(); cur > prev && !maxObs.CompareAndSwap(prev, cur); prev = maxObs.Load() {
		}
		if hold {
			entered <- struct{}{}
			<-release
		}
	}
	wg.Add(total)
	for range 2 {
		go acquire(true)
	}
	awaitCh(t, entered, "holder 1")
	awaitCh(t, entered, "holder 2")
	cCtx, cCancel := context.WithCancel(ctx)
	cCancel()
	if _, err := r.AcquireRead(cCtx, dest); !errors.Is(err, context.Canceled) {
		t.Fatalf("expected context.Canceled, got %v", err)
	}
	for range total - 2 {
		go acquire(false)
	}
	close(release)
	wg.Wait()
	if maxObs.Load() > 2 || completed.Load() != total {
		t.Fatalf("semaphore bound violated: max=%d completed=%d", maxObs.Load(), completed.Load())
	}
}

func TestKVJobStore_FaultRollbacksAndAtomicPrimitives(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	t.Run("submit_and_orphan_rollbacks", func(t *testing.T) {
		t.Parallel()
		sq, fkv, js, r, _ := newFaultEnv(t, ctx, "", true)
		submitErr, orphanErr := errors.New("active index failure"), errors.New("orphan index failure")
		armFault(fkv, "Set", ActiveJobsIndexKey, submitErr)
		if _, err := r.Submit(SubmitRequest{ID: "job-kv-rb", Kind: KindPrMerge, PrID: "pr-kv-1"}, noopJob); !errors.Is(err, submitErr) {
			t.Fatalf("expected submitErr, got %v", err)
		}
		if _, ok, err := sq.Get(ctx, JobStorageKey("job-kv-rb")); err != nil || ok {
			t.Fatalf("expected rolled back job, ok=%v err=%v", ok, err)
		}
		orphan := BackgroundJob{ID: "job-kv-orphan", Kind: KindPrMerge, PrID: "pr-kv-2", State: StateRunning, StartedAt: "2026-12-25T09:00:00Z", UpdatedAt: "2026-12-25T09:00:00Z"}
		mustOK(t, js.SaveJobAndActiveIndex(ctx, orphan, []string{orphan.ID}), "seed orphan")
		armFault(fkv, "Set", ActiveJobsIndexKey, orphanErr)
		if marked, err := r.MarkOrphanedRunningJobs(ctx, "restart"); !errors.Is(err, orphanErr) || marked != 0 {
			t.Fatalf("expected (0, orphanErr), got (%d, %v)", marked, err)
		}
		assertJob(t, js.GetJob, orphan.ID, StateRunning, "")
	})
	t.Run("submit_atomic_predecessor_rollback_and_retry", func(t *testing.T) {
		t.Parallel()
		_, fkv, _, r, _ := newFaultEnv(t, ctx, "", true)
		pred, _, predRelease := submitBlocked(t, r, SubmitRequest{ID: "job-pred-1", Kind: KindPrMerge, PrID: "pr-atomic-1"}, false, nil, noopCb)
		handoffErr := errors.New("handoff tx failed")
		armFault(fkv, "Set", ActiveJobsIndexKey, handoffErr)
		var succRan atomic.Bool
		opts := AtomicSubmitOptions{CompletePredecessor: &PredecessorCompletion{JobID: pred.ID, State: StateFailed, ErrorCode: "HTTP_503", ErrorMessage: "transient"}}
		if _, err := r.SubmitAtomic(ctx, SubmitRequest{ID: "job-succ-1", Kind: KindPrReconcile, PrID: "pr-atomic-1"}, opts, func(*JobContext) error { succRan.Store(true); return nil }); !errors.Is(err, handoffErr) || succRan.Load() || !r.IsActive(pred.ID) {
			t.Fatalf("handoff rollback failed: err=%v succRan=%v active=%v", err, succRan.Load(), r.IsActive(pred.ID))
		}
		succ, err := r.SubmitAtomic(ctx, SubmitRequest{ID: "job-succ-2", Kind: KindPrReconcile, PrID: "pr-atomic-1"}, opts, noopJob)
		mustOK(t, err, "SubmitAtomic retry")
		close(predRelease)
		if gp, gs := mustWait(t, r, pred.ID), mustWait(t, r, succ.ID); gp.State != StateFailed || gp.ErrorCode != "HTTP_503" || gs.State != StateSucceeded {
			t.Fatalf("handoff mismatch: pred=%+v succ=%+v", gp, gs)
		}
	})
	t.Run("update_atomic_and_atomic_persist_error", func(t *testing.T) {
		t.Parallel()
		sq, fkv, js, r, pErr := newFaultEnv(t, ctx, "", true)
		updateErr, persistFault := errors.New("atomic update failed"), failure.New("SQLITE_BUSY", "commit", failure.EffectUnknown, failure.RetryAfterReconcile, "commit fault")
		job := mustSubmit(t, r, SubmitRequest{ID: "job-atomic-err", Kind: KindPrMerge, PrID: "pr-atomic-2"}, func(jc *JobContext) error {
			if _, uErr := r.UpdateJobAtomic(ctx, jc.JobID(), func(j *BackgroundJob) bool { j.CreatedTRKORR = "DEVK900999"; return true }, func(context.Context, BackgroundJob) error { return updateErr }); !errors.Is(uErr, updateErr) {
				t.Errorf("expected updateErr, got %v", uErr)
			}
			if assertJob(t, r.Get, jc.JobID(), StateRunning, "").CreatedTRKORR != "" {
				t.Error("expected empty CreatedTRKORR")
			}
			armFault(fkv, "Set", ActiveJobsIndexKey, persistFault)
			_, cErr := r.CompleteJobAtomic(ctx, jc.JobID(), JobOutcome{State: StateSucceeded, Phase: "completed"}, nil)
			var f *failure.Failure
			if !errors.As(cErr, &f) || f.Code != "SQLITE_BUSY" {
				t.Errorf("expected typed SQLITE_BUSY failure, got %v", cErr)
			}
			return &AtomicPersistError{Op: "complete_merge", Err: cErr}
		})
		if _, wErr := r.Wait(ctx, job.ID); !errors.Is(wErr, persistFault) || !errors.Is(awaitCh(t, pErr, "OnPersistError"), persistFault) {
			t.Fatalf("expected persistFault via Wait/OnPersistError, got %v", wErr)
		}
		assertJob(t, js.GetJob, job.ID, StateRunning, "")
		assertActiveIDs(t, NewKVJobStore(sq), job.ID)
	})
	t.Run("runJob_commit_fault_preserves_active_index_until_restart", func(t *testing.T) {
		t.Parallel()
		dir := t.TempDir()
		sq1, fkv, js, r1, pErr := newFaultEnv(t, ctx, dir, false)
		injected := errors.New("terminal commit failed")
		j1, _, release := submitBlocked(t, r1, SubmitRequest{ID: "job-fail-persist-1", Kind: KindPrChecks, PrID: "pr-fp-1"}, false, nil, noopCb)
		armFault(fkv, "Commit", "", injected)
		close(release)
		if got1, wErr := r1.Wait(ctx, j1.ID); !errors.Is(wErr, injected) || got1 == nil || got1.State != StateRunning || !errors.Is(awaitCh(t, pErr, "OnPersistError"), injected) {
			t.Fatalf("commit fault mismatch: got=%+v err=%v", got1, wErr)
		}
		j2 := mustWait(t, r1, mustSubmit(t, r1, SubmitRequest{ID: "job-sibling-ok-2", Kind: KindPrChecks, PrID: "pr-fp-2"}, noopJob).ID)
		assertActiveIDs(t, js, j1.ID)
		_ = r1.Shutdown(ctx)
		_ = sq1.Close()

		r2 := recoverAfterRestart(t, ctx, dir, 1, nil, nil)
		assertJob(t, r2.Get, j1.ID, StateFailed, "JOB_ORPHANED")
		assertJob(t, r2.Get, j2.ID, StateSucceeded, "")
	})
}

func TestRunner_TerminalStatesSurviveRestartAndExternalSync(t *testing.T) {
	t.Parallel()
	ctx, dir := context.Background(), t.TempDir()
	clock := stepClock(time.Date(2026, 12, 25, 12, 0, 0, 0, time.UTC), time.Second)
	sq1 := openSQLite(t, dir, false)
	r1 := NewRunner(RunnerOptions{JobStore: NewKVJobStore(sq1), ServerCtx: ctx, Clock: clock})

	stepDone := 2
	mustWait(t, r1, mustSubmit(t, r1, SubmitRequest{ID: "job-term-succeeded", Kind: KindPrMerge, PrID: "pr-term-1", TotalSteps: 2, Phase: "executing"}, func(jc *JobContext) error {
		_, err := r1.CompleteJobAtomic(ctx, jc.JobID(), JobOutcome{State: StateSucceeded, Phase: "completed", Label: "PR#1 merged", CompletedSteps: &stepDone, CreatedTRKORR: "DEVK900111"}, nil)
		return err
	}).ID)
	mustWait(t, r1, mustSubmit(t, r1, SubmitRequest{ID: "job-term-failed", Kind: KindPrMerge, PrID: "pr-term-2"}, func(*JobContext) error {
		return NewJobError("ABAP_SYNTAX_ERROR", "syntax check failed", nil)
	}).ID)
	mustWait(t, r1, mustSubmit(t, r1, SubmitRequest{ID: "job-term-panic", Kind: KindPrReconcile, PrID: "pr-term-p"}, func(*JobContext) error { panic("boom") }).ID)
	submitBlocked(t, r1, SubmitRequest{ID: "job-term-cancelled", Kind: KindPrMerge, PrID: "pr-term-3", Phase: "executing"}, true, nil, nil)
	if ok, err := r1.Cancel(ctx, "job-term-cancelled"); !ok || err != nil {
		t.Fatalf("Cancel: ok=%v err=%v", ok, err)
	}
	mustWait(t, r1, "job-term-cancelled")
	_, supCanceled, _ := submitBlocked(t, r1, SubmitRequest{ID: "job-term-superseded", Kind: KindPrChecks, PrID: "pr-term-4"}, true, nil, nil)
	mustSubmit(t, r1, SubmitRequest{ID: "job-term-replacement", Kind: KindPrChecks, PrID: "pr-term-4"}, noopJob)
	awaitCh(t, supCanceled, "superseded cancel")
	mustWait(t, r1, "job-term-superseded")
	mustWait(t, r1, "job-term-replacement")
	submitBlocked(t, r1, SubmitRequest{ID: "job-term-orphan", Kind: KindPrChecks, PrID: "pr-term-5", Phase: "checking"}, true, nil, nil)
	mustOK(t, r1.Shutdown(ctx), "r1.Shutdown")
	assertJob(t, NewKVJobStore(sq1).GetJob, "job-term-orphan", StateRunning, "")
	assertActiveIDs(t, NewKVJobStore(sq1), "job-term-orphan")
	_ = sq1.Close()

	onEv, getEv := newEventRecorder()
	r2 := recoverAfterRestart(t, ctx, dir, 1, onEv, clock)
	for _, tc := range []struct {
		id, state, phase, label, tr, code, msg string
		pct                                    int
	}{
		{"job-term-succeeded", StateSucceeded, "completed", "PR#1 merged", "DEVK900111", "", "", 100},
		{"job-term-failed", StateFailed, "failed", "", "", "ABAP_SYNTAX_ERROR", "syntax check failed", 0},
		{"job-term-panic", StateFailed, "failed", "", "", "JOB_PANIC", "", 0},
		{"job-term-cancelled", StateFailed, "executing", "", "", "JOB_CANCELLED", "job cancelled", 0},
		{"job-term-superseded", StateSuperseded, "", "", "", "", "", 0},
		{"job-term-replacement", StateSucceeded, "", "", "", "", "", 100},
		{"job-term-orphan", StateFailed, "checking", "", "", "JOB_ORPHANED", "sidecar_restarted", 0},
	} {
		if got := assertJob(t, r2.Get, tc.id, tc.state, tc.code); got.FinishedAt == "" || (tc.phase != "" && got.Phase != tc.phase) ||
			(tc.label != "" && got.Label != tc.label) || (tc.tr != "" && got.CreatedTRKORR != tc.tr) ||
			(tc.msg != "" && got.ErrorMessage != tc.msg) || (tc.pct != 0 && got.Pct != tc.pct) {
			t.Fatalf("post-restart mismatch %s: %+v", tc.id, got)
		}
	}
	if evs := getEv(); len(evs) != 1 || evs[0].ID != "job-term-orphan" || evs[0].ErrorCode != "JOB_ORPHANED" {
		t.Fatalf("expected 1 JOB_ORPHANED notification, got %+v", evs)
	}
	r2.mu.Lock()
	r2.recent["job-ext-1"], r2.entries["job-ext-1"] = BackgroundJob{ID: "job-ext-1", Kind: KindPrMerge, State: StateRunning}, &runningEntry{preserved: true}
	r2.mu.Unlock()
	r2.RecordExternalTerminalJobs([]BackgroundJob{
		{ID: "job-ext-1", Kind: KindPrMerge, State: StateFailed, Phase: "failed", ErrorCode: "JOB_ORPHANED", FinishedAt: "2026-12-25T12:00:00Z"},
		{ID: "job-ignore", Kind: KindPrMerge, State: StateRunning},
	})
	assertJob(t, r2.Get, "job-ext-1", StateFailed, "JOB_ORPHANED")
	r2.mu.Lock()
	preserved := r2.entries["job-ext-1"] != nil && r2.entries["job-ext-1"].preserved
	r2.mu.Unlock()
	if evs := getEv(); preserved || len(evs) != 2 || evs[1].ID != "job-ext-1" {
		t.Fatalf("external terminal sync failed: preserved=%v events=%+v", preserved, evs)
	}
}

func TestRunner_DrainShutdownFencingAndFlushErrors(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	t.Cleanup(cancel)
	t.Run("within_timeout_rejects_intake_and_preserves_sibling", func(t *testing.T) {
		t.Parallel()
		tracker := &closedWriteTrackingKV{SQLiteStore: openSQLite(t, "", true)}
		js, pErr := NewKVJobStore(tracker), make(chan error, 8)
		r := NewRunner(RunnerOptions{JobStore: js, ServerCtx: ctx, ShutdownTimeout: 5 * time.Second, Clock: stepClock(time.Date(2026, 12, 25, 11, 0, 0, 0, time.UTC), time.Second), OnPersistError: func(_, _ string, err error) { pErr <- err }})
		jobA, exitedA, _ := submitBlocked(t, r, SubmitRequest{ID: "job-drain-a", Kind: KindPrMerge, PrID: "pr-drain-a"}, true, func(jc *JobContext) {
			ph := jc.Stats().StartPhase("preflight")
			ph.AddHTTPCalls(3)
			ph.End()
		}, nil)
		jobB, _, releaseB := submitBlocked(t, r, SubmitRequest{ID: "job-drain-b", Kind: KindPrChecks, PrID: "pr-drain-b"}, true, nil, noopCb)
		drainDone := make(chan error, 1)
		go func() { drainDone <- r.Drain(ctx) }()
		<-exitedA
		if _, err := r.Submit(SubmitRequest{ID: "job-rej", Kind: KindPrChecks, PrID: "pr-x"}, noopJob); !r.IsShuttingDown() || !errors.Is(err, ErrRunnerShuttingDown) {
			t.Fatalf("expected shutting down + ErrRunnerShuttingDown, got %v", err)
		}
		close(releaseB)
		mustOK(t, awaitCh(t, drainDone, "Drain"), "Drain")
		if gotA := assertJob(t, js.GetJob, jobA.ID, StateRunning, ""); len(gotA.PhaseStats) != 1 || gotA.PhaseStats[0].HTTPCalls != 3 {
			t.Fatalf("jobA PhaseStats mismatch: %+v", gotA.PhaseStats)
		}
		assertJob(t, js.GetJob, jobB.ID, StateSucceeded, "")
		assertActiveIDs(t, js, jobA.ID)
		_ = tracker.Close()
		if err := r.Shutdown(ctx); err != nil || tracker.writesAfterClose.Load() != 0 || len(pErr) != 0 {
			t.Fatalf("post-close Shutdown: err=%v writes=%d persistErrs=%d", err, tracker.writesAfterClose.Load(), len(pErr))
		}
	})
	t.Run("timeout_fences_late_writes_and_recovers_on_restart", func(t *testing.T) {
		t.Parallel()
		dir := t.TempDir()
		tracker := &closedWriteTrackingKV{SQLiteStore: openSQLite(t, dir, false)}
		t.Cleanup(func() { _ = tracker.Close() })
		js, pErr := NewKVJobStore(tracker), make(chan error, 8)
		r1 := NewRunner(RunnerOptions{JobStore: js, ServerCtx: ctx, OnPersistError: func(_, _ string, err error) { pErr <- err }})
		doneID := mustWait(t, r1, mustSubmit(t, r1, SubmitRequest{ID: "job-v160-ok", Kind: KindPrMerge, PrID: "pr-ok"}, func(jc *JobContext) error { jc.SetCreatedTransport("DEVK900777"); return nil }).ID).ID

		var ph *PhaseHandle
		stuckJob, cancelSeen, releaseStuck := submitBlocked(t, r1, SubmitRequest{ID: "job-stuck-1", Kind: KindPrMerge, PrID: "pr-stuck", TotalSteps: 2, Phase: "executing"}, true,
			func(jc *JobContext) { ph = jc.Stats().StartPhase("executing"); ph.AddHTTPCalls(5) },
			func(jc *JobContext) {
				ph.End()
				s := 2
				jc.UpdateProgress(ProgressUpdate{Phase: "late", CompletedSteps: &s})
				_, uErr := r1.UpdateJobAtomic(context.Background(), jc.JobID(), func(j *BackgroundJob) bool { j.CreatedTRKORR = "DEVK900999"; return true }, nil)
				_, cErr := r1.CompleteJobAtomic(context.Background(), jc.JobID(), JobOutcome{State: StateSucceeded}, nil)
				if !errors.Is(uErr, ErrRunnerShuttingDown) || !errors.Is(cErr, ErrRunnerShuttingDown) {
					t.Errorf("expected ErrRunnerShuttingDown for late writes, got %v / %v", uErr, cErr)
				}
			})
		if err := triggerDrainTimeout(t, r1, ctx, cancelSeen); !errors.Is(err, context.Canceled) {
			t.Fatalf("expected context.Canceled, got %v", err)
		}
		if st := assertJob(t, js.GetJob, stuckJob.ID, StateRunning, ""); len(st.PhaseStats) != 1 || st.PhaseStats[0].HTTPCalls != 5 {
			t.Fatalf("stuck PhaseStats mismatch: %+v", st.PhaseStats)
		}
		assertActiveIDs(t, js, stuckJob.ID)
		_ = tracker.Close()
		close(releaseStuck)
		mustOK(t, r1.Shutdown(ctx), "follow-up Shutdown")
		if tracker.writesAfterClose.Load() != 0 || len(pErr) != 0 {
			t.Fatalf("expected 0 writes/persistErrs after close, got %d/%d", tracker.writesAfterClose.Load(), len(pErr))
		}
		r2 := recoverAfterRestart(t, ctx, dir, 1, nil, nil)
		if assertJob(t, r2.Get, doneID, StateSucceeded, "").CreatedTRKORR != "DEVK900777" {
			t.Fatal("durable job TRKORR lost")
		}
		assertJob(t, r2.Get, stuckJob.ID, StateFailed, "JOB_ORPHANED")
	})

	t.Run("timeout_propagates_flush_fault", func(t *testing.T) {
		t.Parallel()
		_, fkv, _, r, _ := newFaultEnv(t, ctx, "", true)
		_, cancelSeen, release := submitBlocked(t, r, SubmitRequest{ID: "job-flush-err", Kind: KindPrMerge, PrID: "pr-flush"}, true, nil, noopCb)
		t.Cleanup(func() { close(release) })
		flushFault := errors.New("shutdown flush fault")
		armFault(fkv, "Set", ActiveJobsIndexKey, flushFault)
		if err := triggerDrainTimeout(t, r, ctx, cancelSeen); !errors.Is(err, context.Canceled) || !errors.Is(err, flushFault) {
			t.Fatalf("expected context.Canceled + flushFault, got %v", err)
		}
	})
}

func TestRunner_ConcurrencyAndTerminalMonotonicity(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	t.Cleanup(cancel)
	t.Run("draining_under_concurrent_drain_submit_and_cancel", func(t *testing.T) {
		t.Parallel()
		sq := openSQLite(t, "", true)
		r := NewRunner(RunnerOptions{JobStore: NewKVJobStore(sq), ServerCtx: ctx})
		const inFlight = 6
		cancelObs, release, drainDone := make(chan struct{}, inFlight), make(chan struct{}), make(chan struct{})
		var exited atomic.Int32
		for i := range inFlight {
			_, cCh, rel := submitBlocked(t, r, SubmitRequest{ID: fmt.Sprintf("job-drain-%d", i), Kind: KindPrMerge, PrID: fmt.Sprintf("pr-%d", i), TotalSteps: 2, Phase: "executing"}, true, nil, func(*JobContext) { exited.Add(1) })
			go func(c <-chan struct{}, rCh chan struct{}) { <-c; cancelObs <- struct{}{}; <-release; close(rCh) }(cCh, rel)
		}
		go func() {
			defer close(drainDone)
			runParallel(3, func(int) {
				if err := r.Drain(ctx); err != nil {
					t.Errorf("Drain: %v", err)
				}
			})
		}()
		for range inFlight {
			awaitCh(t, cancelObs, "cancel")
		}
		runParallel(8+inFlight, func(idx int) {
			if idx < 8 {
				req := SubmitRequest{ID: fmt.Sprintf("job-post-%d", idx), Kind: KindPrMerge, PrID: fmt.Sprintf("pr-post-%d", idx)}
				_, err := r.Submit(req, noopJob)
				if idx%2 == 1 {
					_, err = r.SubmitAtomic(ctx, req, AtomicSubmitOptions{}, noopJob)
				}
				if !errors.Is(err, ErrRunnerShuttingDown) {
					t.Errorf("expected ErrRunnerShuttingDown, got %v", err)
				}
				return
			}
			if _, err := r.Cancel(ctx, fmt.Sprintf("job-drain-%d", idx-8)); err != nil && !errors.Is(err, ErrRunnerShuttingDown) && !errors.Is(err, ErrJobAlreadyTerminal) {
				t.Errorf("Cancel(%d): %v", idx-8, err)
			}
		})
		close(release)
		awaitCh(t, drainDone, "all Drain callers")
		if exited.Load() != inFlight {
			t.Fatalf("expected %d workers exited, got %d", inFlight, exited.Load())
		}
		assertActiveIDs(t, NewKVJobStore(sq))
	})
	t.Run("concurrent_submit_and_shutdown_race_free", func(t *testing.T) {
		t.Parallel()
		tracker := &closedWriteTrackingKV{SQLiteStore: openSQLite(t, "", true)}
		r := NewRunner(RunnerOptions{JobStore: NewKVJobStore(tracker), ServerCtx: ctx})
		runParallel(17, func(i int) {
			if i == 0 {
				if err := r.Shutdown(ctx); err != nil {
					t.Errorf("Shutdown: %v", err)
				}
				return
			}
			if _, err := r.Submit(SubmitRequest{Kind: KindPrChecks, PrID: "pr-race"}, func(jc *JobContext) error { return jc.Context().Err() }); err != nil && !errors.Is(err, ErrRunnerShuttingDown) {
				t.Errorf("Submit error: %v", err)
			}
		})
		_ = tracker.Close()
		if tracker.writesAfterClose.Load() != 0 {
			t.Fatalf("expected 0 writes after close, got %d", tracker.writesAfterClose.Load())
		}
	})
	t.Run("terminal_monotonicity_progress_and_cancel", func(t *testing.T) {
		t.Parallel()
		js := NewKVJobStore(openSQLite(t, "", true))
		onEv, getEv := newEventRecorder()
		r := NewRunner(RunnerOptions{JobStore: js, ServerCtx: ctx, OnJobChanged: onEv})
		t.Cleanup(func() { _ = r.Shutdown(ctx) })

		started, gate := make(chan struct{}), make(chan struct{})
		job := mustSubmit(t, r, SubmitRequest{ID: "job-mono", Kind: KindPrMerge, PrID: "pr-mono", TotalSteps: 4}, func(jc *JobContext) error {
			close(started)
			<-gate
			done := make(chan struct{})
			go func() {
				defer close(done)
				runParallel(4, func(i int) { s := i + 1; jc.UpdateProgress(ProgressUpdate{Phase: "step", CompletedSteps: &s}) })
			}()
			_, cErr := r.CompleteJobAtomic(ctx, jc.JobID(), JobOutcome{State: StateSucceeded, Phase: "completed"}, nil)
			<-done
			if errors.Is(cErr, ErrJobAlreadyTerminal) {
				return nil
			}
			return cErr
		})
		<-started
		runParallel(5, func(i int) {
			if i == 0 {
				close(gate)
				return
			}
			<-gate
			if _, err := r.Cancel(ctx, job.ID); err != nil && !errors.Is(err, ErrJobAlreadyTerminal) && !errors.Is(err, ErrRunnerShuttingDown) {
				t.Errorf("Cancel: %v", err)
			}
		})
		if !IsTerminalState(mustWait(t, r, job.ID).State) {
			t.Fatal("expected terminal state")
		}
		for seenTerm, i := false, 0; i < len(getEv()); i++ {
			st := getEv()[i].State
			if seenTerm && !IsTerminalState(st) {
				t.Fatalf("terminal state regressed: %+v", getEv())
			}
			seenTerm = seenTerm || IsTerminalState(st)
		}
		r.RecordExternalTerminalJobs([]BackgroundJob{{ID: job.ID, State: StateFailed}})
		if p, ok, err := js.GetJob(ctx, job.ID); err != nil || !ok || !IsTerminalState(p.State) {
			t.Fatalf("expected persisted terminal job, got %+v ok=%v err=%v", p, ok, err)
		}
		for i := range 12 {
			st := make(chan struct{})
			j := mustSubmit(t, r, SubmitRequest{Kind: KindPrMerge, PrID: "pr-race-cancel", TotalSteps: 10}, func(jc *JobContext) error {
				close(st)
				for s := 1; s <= 10 && jc.Context().Err() == nil; s++ {
					jc.UpdateProgress(ProgressUpdate{Phase: "executing", CompletedSteps: &s})
				}
				return jc.Context().Err()
			})
			<-st
			if _, err := r.Cancel(ctx, j.ID); err != nil {
				t.Fatalf("Cancel #%d: %v", i, err)
			}
			if mem := mustWait(t, r, j.ID); !IsTerminalState(assertJob(t, js.GetJob, j.ID, mem.State, mem.ErrorCode).State) {
				t.Fatalf("iter #%d non-terminal", i)
			}
		}
		assertActiveIDs(t, js)
	})
}
