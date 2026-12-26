package jobs

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"sap-ade-sidecar/internal/store"
)

const (
	jobKeyPrefix, ActiveJobsIndexKey = "sap-jobs-v1-", "sap-jobs-active-v1"
	maxRecentJobs                    = 256
	DefaultShutdownTimeout           = 5 * time.Second
)

func JobStorageKey(jobID string) string { return jobKeyPrefix + strings.TrimSpace(jobID) }

var (
	ErrJobAlreadyTerminal = errors.New("background job is already in a terminal state")
	ErrRunnerShuttingDown = errors.New("background job runner is shutting down")
)

type (
	AtomicPersistError struct {
		Op  string
		Err error
	}
	JobOutcome struct {
		State, Phase, Label, CreatedTRKORR, ErrorCode, ErrorMessage string
		CompletedSteps, TotalSteps                                  *int
		StepStates                                                  []string
		PhaseStats                                                  []JobPhaseMetric
	}
	PredecessorCompletion struct {
		JobID, State, Phase, Label, ErrorCode, ErrorMessage string
		PhaseStats                                          []JobPhaseMetric
	}
	AtomicSubmitOptions struct {
		CompletePredecessor *PredecessorCompletion
		PersistInTx         func(context.Context, []BackgroundJob, []string) error
	}
	CancelPersistHook func(context.Context, BackgroundJob, []string) error
	RunnerOptions     struct {
		JobStore           JobStore
		Storage            store.KVStore
		ServerCtx          context.Context
		MaxReadConcurrency int
		ShutdownTimeout    time.Duration
		OnJobChanged       func(BackgroundJob)
		OnPersistError     func(jobID, op string, err error)
		CancelPersistHook  CancelPersistHook
		Clock              func() time.Time
	}
	SubmitRequest struct {
		ID, Kind, WorkspaceID, ProfileID, OwnerThreadID, PrID, CommitOID, Label, Phase string
		PrNumber, TotalSteps, MaxResumeAttempts                                        int
	}
	ProgressUpdate struct {
		Phase, Label                    string
		CompletedSteps, TotalSteps, Pct *int
		StepStates                      []string
	}
	ListFilter struct {
		WorkspaceID, PrID, Kind, State string
		Limit                          int
	}
	JobFunc    func(*JobContext) error
	JobContext struct {
		ctx    context.Context
		jobID  string
		runner *BackgroundJobRunner
		stats  *PhaseStatsTracker
	}
	runningEntry struct {
		job                            BackgroundJob
		cancel                         context.CancelFunc
		done                           chan struct{}
		stats                          *PhaseStatsTracker
		inActive, inRunning, preserved bool
	}
	activeOp uint8
)

const (
	opUpdate activeOp = iota
	opTerminal
	opShutdown
)

func (e *AtomicPersistError) Error() string {
	if e == nil || e.Err == nil {
		return "atomic job persistence failed"
	}
	return e.Err.Error()
}
func (e *AtomicPersistError) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.Err
}

func (jc *JobContext) Context() context.Context  { return jc.ctx }
func (jc *JobContext) JobID() string             { return jc.jobID }
func (jc *JobContext) Stats() *PhaseStatsTracker { return jc.stats }
func (jc *JobContext) AcquireRead(ctx context.Context, key string) (func(), error) {
	return jc.runner.AcquireRead(cmp.Or(ctx, jc.ctx), key)
}
func (jc *JobContext) update(fn func(*BackgroundJob)) {
	_, _, _ = jc.runner.mutateActive(nil, jc.jobID, nil, opUpdate, false, false, "persist_progress", func(j *BackgroundJob) bool { fn(j); return true }, nil, nil)
}
func (jc *JobContext) UpdateProgress(u ProgressUpdate) {
	jc.update(func(j *BackgroundJob) {
		applyStepFields(j, u.Phase, u.Label, u.CompletedSteps, u.TotalSteps, u.StepStates, jc.stats.Snapshot())
		if u.Pct != nil {
			j.Pct = min(max(*u.Pct, 0), 100)
		} else if j.TotalSteps > 0 {
			j.Pct = min(max((j.CompletedSteps*100)/j.TotalSteps, 0), 100)
		}
	})
}
func (jc *JobContext) SetCreatedTransport(tr string) {
	jc.update(func(j *BackgroundJob) { j.CreatedTRKORR = strings.TrimSpace(tr) })
}
func (jc *JobContext) SetRetry(attempt, maxAttempts int, nextRetryAt string) {
	jc.update(func(j *BackgroundJob) {
		j.ResumeAttempt, j.NextRetryAt = attempt, strings.TrimSpace(nextRetryAt)
		if maxAttempts > 0 {
			j.MaxResumeAttempts = maxAttempts
		}
	})
}

type BackgroundJobRunner struct { // Lock order: ioMu -> gate.storageMu -> mu.
	opts            RunnerOptions
	gate            store.ShutdownGate
	ioMu, mu, semMu sync.Mutex
	entries         map[string]*runningEntry
	recent          map[string]BackgroundJob
	persistErrs     map[string]error
	sems            map[string]chan struct{}
}

func NewRunner(opts RunnerOptions) *BackgroundJobRunner {
	opts.ServerCtx = cmp.Or(opts.ServerCtx, context.Background())
	if opts.MaxReadConcurrency <= 0 {
		opts.MaxReadConcurrency = DefaultMaxSAPReadConcurrency
	}
	if opts.Clock == nil {
		opts.Clock = time.Now
	}
	if opts.JobStore == nil && opts.Storage != nil {
		opts.JobStore = NewKVJobStore(opts.Storage)
	}
	return &BackgroundJobRunner{
		opts: opts, entries: map[string]*runningEntry{}, recent: map[string]BackgroundJob{},
		persistErrs: map[string]error{}, sems: map[string]chan struct{}{},
	}
}

func (r *BackgroundJobRunner) IsShuttingDown() bool { return r == nil || r.gate.IsShuttingDown() }
func (r *BackgroundJobRunner) bgCtx(ctx context.Context) context.Context {
	return cmp.Or(ctx, context.WithoutCancel(r.opts.ServerCtx))
}
func (r *BackgroundJobRunner) nowRFC3339() string {
	return r.opts.Clock().UTC().Format(time.RFC3339Nano)
}
func (r *BackgroundJobRunner) storageOp(fn func() error) error {
	return r.gate.RunStorageOp(ErrRunnerShuttingDown, fn)
}
func (r *BackgroundJobRunner) SetCancelPersistHook(h CancelPersistHook) {
	if r != nil {
		r.ioMu.Lock()
		r.opts.CancelPersistHook = h
		r.ioMu.Unlock()
	}
}
func (r *BackgroundJobRunner) IsActive(jobID string) bool {
	if id := strings.TrimSpace(jobID); r != nil && id != "" {
		r.mu.Lock()
		e := r.entries[id]
		r.mu.Unlock()
		return e != nil && e.inActive && !IsTerminalState(e.job.State)
	}
	return false
}
func (r *BackgroundJobRunner) reportPersistError(jobID, op string, err error) {
	if err == nil || errors.Is(err, ErrRunnerShuttingDown) {
		return
	}
	if r.opts.OnPersistError != nil {
		r.opts.OnPersistError(jobID, op, err)
	} else {
		fmt.Fprintf(os.Stderr, "[sap-ade-sidecar] jobs persist error (%s, job=%s): %v\n", op, jobID, err)
	}
}
func (r *BackgroundJobRunner) pruneLocked(id string, e *runningEntry) {
	if e != nil && !e.inActive && !e.inRunning && !e.preserved && r.entries[id] == e {
		delete(r.entries, id)
	}
}
func (r *BackgroundJobRunner) settleLocked(j BackgroundJob, clearActive bool) {
	if e := r.entries[j.ID]; e != nil {
		if clearActive {
			e.job, e.inActive = j, false
		}
		e.preserved = false
		r.pruneLocked(j.ID, e)
	}
	r.recordRecentLocked(j)
	delete(r.persistErrs, j.ID)
}
func (r *BackgroundJobRunner) preserveActiveLocked(id string, e *runningEntry, err error) {
	if cur := r.entries[id]; cur != nil && (e == nil || cur == e) {
		cur.inActive, cur.preserved = false, true
	} else {
		r.entries[id] = &runningEntry{preserved: true}
	}
	if err != nil && !errors.Is(err, ErrRunnerShuttingDown) {
		r.persistErrs[id] = err
	}
}
func (r *BackgroundJobRunner) AcquireRead(ctx context.Context, key string) (func(), error) {
	if ctx = cmp.Or(ctx, context.Background()); ctx.Err() != nil {
		return nil, ctx.Err()
	}
	key = firstNonEmpty(key, "default")
	r.semMu.Lock()
	sem := r.sems[key]
	if sem == nil {
		sem = make(chan struct{}, r.opts.MaxReadConcurrency)
		r.sems[key] = sem
	}
	r.semMu.Unlock()
	select {
	case sem <- struct{}{}:
		var once sync.Once
		return func() { once.Do(func() { <-sem }) }, nil
	case <-ctx.Done():
		return nil, ctx.Err()
	}
}
func (r *BackgroundJobRunner) Submit(req SubmitRequest, fn JobFunc) (*BackgroundJob, error) {
	return r.SubmitAtomic(context.WithoutCancel(r.opts.ServerCtx), req, AtomicSubmitOptions{}, fn)
}

func (r *BackgroundJobRunner) SubmitAtomic(ctx context.Context, req SubmitRequest, opts AtomicSubmitOptions, fn JobFunc) (*BackgroundJob, error) {
	if fn == nil || strings.TrimSpace(req.Kind) == "" {
		return nil, errors.New("job function and kind are required")
	}
	if r.gate.IsShuttingDown() {
		return nil, ErrRunnerShuttingDown
	}
	id, now := firstNonEmpty(req.ID, "job-"+uuid.NewString()), r.nowRFC3339()
	job := BackgroundJob{
		ID: id, Kind: strings.TrimSpace(req.Kind), WorkspaceID: strings.TrimSpace(req.WorkspaceID), ProfileID: strings.TrimSpace(req.ProfileID),
		OwnerThreadID: strings.TrimSpace(req.OwnerThreadID), PrID: strings.TrimSpace(req.PrID), PrNumber: req.PrNumber, CommitOID: strings.TrimSpace(req.CommitOID),
		State: StateQueued, Phase: strings.TrimSpace(req.Phase), Label: strings.TrimSpace(req.Label), TotalSteps: req.TotalSteps, MaxResumeAttempts: req.MaxResumeAttempts, StartedAt: now, UpdatedAt: now,
	}
	jobCtx, cancel := context.WithCancel(context.WithoutCancel(r.opts.ServerCtx))
	stats := NewPhaseStatsTracker(r.opts.Clock)
	entry := &runningEntry{job: job, cancel: cancel, done: make(chan struct{}), stats: stats, inActive: true, inRunning: true}
	abort := func(err error) (*BackgroundJob, error) {
		r.ioMu.Unlock()
		cancel()
		close(entry.done)
		return nil, err
	}

	var jobsToSave []BackgroundJob
	var toCancel []context.CancelFunc
	r.ioMu.Lock()
	r.mu.Lock()
	if r.gate.IsShuttingDown() {
		r.mu.Unlock()
		return abort(ErrRunnerShuttingDown)
	}
	exSet, predID := map[string]struct{}{}, ""
	if p := opts.CompletePredecessor; p != nil {
		predID = strings.TrimSpace(p.JobID)
		cur := r.entries[predID]
		if cur == nil || !cur.inActive || IsTerminalState(cur.job.State) {
			r.mu.Unlock()
			return abort(ErrJobAlreadyTerminal)
		}
		jobsToSave = append(jobsToSave, applyTerminalOutcome(cur.job, JobOutcome{State: p.State, Phase: p.Phase, Label: p.Label, ErrorCode: p.ErrorCode, ErrorMessage: p.ErrorMessage, PhaseStats: p.PhaseStats}, now))
		exSet[predID] = struct{}{}
	}
	if job.Kind == KindPrChecks && job.PrID != "" {
		for oid, o := range r.entries {
			if oid != predID && o.inActive && o.job.Kind == KindPrChecks && o.job.PrID == job.PrID && !IsTerminalState(o.job.State) {
				snap := o.job.Clone()
				snap.State, snap.UpdatedAt, snap.FinishedAt = StateSuperseded, now, now
				jobsToSave, toCancel, exSet[oid] = append(jobsToSave, snap), append(toCancel, o.cancel), struct{}{}
			}
		}
	}
	completedCount := len(jobsToSave)
	jobsToSave = append(jobsToSave, job)
	activeIDs := append(r.activeIDsExcludingLocked("", exSet), id)
	slices.Sort(activeIDs)
	r.mu.Unlock()

	if err := r.storageOp(func() error {
		bg := r.bgCtx(ctx)
		if opts.PersistInTx != nil {
			return opts.PersistInTx(bg, jobsToSave, activeIDs)
		}
		if r.opts.JobStore != nil {
			return r.opts.JobStore.SaveJobsAndActiveIndex(bg, jobsToSave, activeIDs)
		}
		return nil
	}); err != nil {
		return abort(err)
	}

	r.mu.Lock()
	for _, snap := range jobsToSave[:completedCount] {
		r.settleLocked(snap, true)
	}
	r.entries[id] = entry
	r.recordRecentLocked(job.Clone())
	delete(r.persistErrs, id)
	r.gate.AddWorker()
	r.mu.Unlock()
	r.ioMu.Unlock()

	for _, c := range toCancel {
		c()
	}
	r.notify(jobsToSave...)
	go r.runJob(entry, &JobContext{jobCtx, id, r, stats}, fn)
	cp := job.Clone()
	return &cp, nil
}

func (r *BackgroundJobRunner) mutateActive(ctx context.Context, id string, want *runningEntry, op activeOp, strict, cancelAfter bool, errOp string, mutate func(*BackgroundJob) bool, persistJob func(context.Context, BackgroundJob) error, persistBatch func(context.Context, BackgroundJob, []string) error) (*BackgroundJob, bool, error) {
	if id = strings.TrimSpace(id); id == "" || (op == opUpdate && !strict && r.gate.IsFenced()) {
		return nil, false, nil
	}
	r.ioMu.Lock()
	r.mu.Lock()
	cur := r.entries[id]
	if cur == nil || !cur.inActive || (want != nil && cur != want) || IsTerminalState(cur.job.State) {
		r.mu.Unlock()
		r.ioMu.Unlock()
		return nil, false, nil
	}
	snap := cur.job.Clone()
	if mutate != nil && !mutate(&snap) {
		r.mu.Unlock()
		r.ioMu.Unlock()
		return &snap, true, nil
	}
	if op == opUpdate {
		snap.UpdatedAt = r.nowRFC3339()
	}
	if cancelAfter && persistBatch == nil {
		persistBatch = r.opts.CancelPersistHook
	}
	cancel, activeIDs := cur.cancel, []string(nil)
	if op != opUpdate {
		exID := id
		if op == opShutdown {
			exID = ""
		}
		activeIDs = r.activeIDsExcludingLocked(exID, nil)
	}
	r.mu.Unlock()

	pErr := r.storageOp(func() error {
		bg := r.bgCtx(ctx)
		switch {
		case op == opUpdate && persistJob != nil:
			return persistJob(bg, snap)
		case op == opUpdate && r.opts.JobStore != nil:
			return r.opts.JobStore.SaveJob(bg, snap)
		case op != opUpdate && persistBatch != nil:
			return persistBatch(bg, snap, activeIDs)
		case op != opUpdate && r.opts.JobStore != nil:
			return r.opts.JobStore.SaveJobsAndActiveIndex(bg, []BackgroundJob{snap}, activeIDs)
		default:
			return nil
		}
	})

	r.mu.Lock()
	switch {
	case op == opUpdate && pErr == nil:
		if r.entries[id] == cur && cur.inActive {
			cur.job, r.recent[id] = snap, snap
		}
	case op == opShutdown:
		if pErr == nil {
			cur.job = snap
			r.recordRecentLocked(snap)
		}
		r.preserveActiveLocked(id, cur, pErr)
	case op == opTerminal && pErr == nil:
		r.settleLocked(snap, true)
	case op == opTerminal && errOp != "":
		r.preserveActiveLocked(id, cur, pErr)
	}
	r.mu.Unlock()
	r.ioMu.Unlock()

	if pErr != nil {
		if errOp != "" {
			r.reportPersistError(id, errOp, pErr)
		}
		if op == opUpdate && !strict {
			return &snap, true, nil
		}
		return nil, false, pErr
	}
	if cancelAfter {
		cancel()
	}
	if op != opShutdown {
		r.notify(snap)
	}
	cp := snap.Clone()
	return &cp, true, nil
}

func (r *BackgroundJobRunner) CompleteJobAtomic(ctx context.Context, jobID string, o JobOutcome, persistFn func(context.Context, BackgroundJob, []string) error) (*BackgroundJob, error) {
	cp, ok, err := r.mutateActive(ctx, jobID, nil, opTerminal, true, false, "", func(j *BackgroundJob) bool { *j = applyTerminalOutcome(*j, o, r.nowRFC3339()); return true }, nil, persistFn)
	if err != nil || !ok {
		return nil, cmp.Or(err, ErrJobAlreadyTerminal)
	}
	return cp, nil
}
func (r *BackgroundJobRunner) UpdateJobAtomic(ctx context.Context, jobID string, mutate func(*BackgroundJob) bool, persistFn func(context.Context, BackgroundJob) error) (*BackgroundJob, error) {
	cp, ok, err := r.mutateActive(ctx, jobID, nil, opUpdate, true, false, "", mutate, persistFn, nil)
	if err != nil || !ok {
		return nil, cmp.Or(err, ErrJobAlreadyTerminal)
	}
	return cp, nil
}
func (r *BackgroundJobRunner) Cancel(ctx context.Context, jobID string) (bool, error) {
	_, ok, err := r.mutateActive(ctx, jobID, nil, opTerminal, true, true, "", func(j *BackgroundJob) bool {
		*j = applyTerminalOutcome(*j, JobOutcome{State: StateFailed, ErrorCode: "JOB_CANCELLED", ErrorMessage: "job cancelled"}, r.nowRFC3339())
		return true
	}, nil, nil)
	return ok, err
}

func (r *BackgroundJobRunner) runJob(entry *runningEntry, jc *JobContext, fn JobFunc) {
	id := jc.JobID()
	defer r.gate.DoneWorker()
	defer func() {
		r.mu.Lock()
		if r.entries[id] == entry {
			entry.inRunning = false
			r.pruneLocked(id, entry)
		}
		r.mu.Unlock()
		close(entry.done)
	}()
	defer entry.cancel()

	if r.gate.IsShuttingDown() {
		r.ioMu.Lock()
		r.mu.Lock()
		if cur := r.entries[id]; cur != nil && cur.inActive && !IsTerminalState(cur.job.State) {
			r.preserveActiveLocked(id, cur, nil)
		}
		r.mu.Unlock()
		r.ioMu.Unlock()
		return
	}
	if _, ok, _ := r.mutateActive(nil, id, nil, opUpdate, false, false, "persist_running", func(j *BackgroundJob) bool { j.State = StateRunning; return true }, nil, nil); !ok {
		return
	}
	runErr := store.SafeInvoke("job", func() error { return fn(jc) })
	panicked := runErr != nil && strings.HasPrefix(runErr.Error(), "job panic: ")
	var ape *AtomicPersistError
	if !panicked && errors.As(runErr, &ape) && ape != nil {
		r.ioMu.Lock()
		r.mu.Lock()
		r.preserveActiveLocked(id, entry, ape.Err)
		r.mu.Unlock()
		r.ioMu.Unlock()
		r.reportPersistError(id, firstNonEmpty(ape.Op, "persist_terminal_atomic"), ape.Err)
		return
	}
	if r.gate.IsFenced() {
		r.mu.Lock()
		if r.entries[id] == entry {
			entry.inActive = false
			r.pruneLocked(id, entry)
		}
		r.mu.Unlock()
		return
	}
	now, stats := r.nowRFC3339(), jc.stats.Snapshot()
	if !panicked && errors.Is(runErr, context.Canceled) && r.gate.IsShuttingDown() {
		_, _, _ = r.mutateActive(nil, id, entry, opShutdown, false, false, "persist_shutdown_unfinished", func(j *BackgroundJob) bool { j.PhaseStats, j.UpdatedAt = stats, now; return true }, nil, nil)
		return
	}
	o := JobOutcome{State: StateSucceeded, PhaseStats: stats}
	switch {
	case panicked:
		o.State, o.ErrorCode, o.ErrorMessage = StateFailed, "JOB_PANIC", strings.TrimPrefix(runErr.Error(), "job ")
	case runErr != nil:
		o.State, o.ErrorCode, o.ErrorMessage = StateFailed, "JOB_FAILED", runErr.Error()
		var je *JobError
		if errors.As(runErr, &je) && strings.TrimSpace(je.Code) != "" {
			o.ErrorCode, o.ErrorMessage = strings.TrimSpace(je.Code), je.Error()
		} else if errors.Is(runErr, context.Canceled) {
			o.ErrorCode = "JOB_CANCELLED"
		}
	}
	_, _, _ = r.mutateActive(nil, id, entry, opTerminal, false, false, "persist_terminal", func(j *BackgroundJob) bool { *j = applyTerminalOutcome(*j, o, now); return true }, nil, nil)
}

func (r *BackgroundJobRunner) Get(ctx context.Context, jobID string) (*BackgroundJob, bool, error) {
	id := strings.TrimSpace(jobID)
	if id == "" {
		return nil, false, nil
	}
	r.mu.Lock()
	var cached *BackgroundJob
	if cur := r.entries[id]; cur != nil && cur.inActive {
		s := cur.job.Clone()
		cached = &s
	} else if rec, ok := r.recent[id]; ok {
		s := rec.Clone()
		cached = &s
	}
	r.mu.Unlock()
	if cached != nil || r.opts.JobStore == nil {
		return cached, cached != nil, nil
	}
	var got *BackgroundJob
	var found bool
	err := r.storageOp(func() error { var e error; got, found, e = r.opts.JobStore.GetJob(ctx, id); return e })
	return got, found, err
}

func (r *BackgroundJobRunner) listMerged(ctx context.Context, activeOnly bool, f ListFilter) ([]BackgroundJob, error) {
	byID := map[string]BackgroundJob{}
	if r.opts.JobStore != nil {
		if err := r.storageOp(func() error {
			fn := r.opts.JobStore.ListJobs
			if activeOnly {
				fn = r.opts.JobStore.ListActiveJobs
			}
			stored, e := fn(ctx)
			for _, j := range stored {
				if j.ID != "" && (!activeOnly || !IsTerminalState(j.State)) {
					byID[j.ID] = j
				}
			}
			return e
		}); err != nil {
			return nil, err
		}
	}
	r.mu.Lock()
	for id, rec := range r.recent {
		if activeOnly && IsTerminalState(rec.State) {
			delete(byID, id)
		} else if !activeOnly {
			byID[id] = rec.Clone()
		}
	}
	for id, cur := range r.entries {
		if cur.inActive && (!activeOnly || !IsTerminalState(cur.job.State)) {
			byID[id] = cur.job.Clone()
		}
	}
	r.mu.Unlock()
	out := make([]BackgroundJob, 0, len(byID))
	for _, j := range byID {
		if activeOnly || ((f.WorkspaceID == "" || j.WorkspaceID == f.WorkspaceID) && (f.PrID == "" || j.PrID == f.PrID) && (f.Kind == "" || j.Kind == f.Kind) && (f.State == "" || j.State == f.State)) {
			out = append(out, j)
		}
	}
	sortJobsDesc(out)
	if !activeOnly && f.Limit > 0 && len(out) > f.Limit {
		out = out[:f.Limit]
	}
	return out, nil
}
func (r *BackgroundJobRunner) List(ctx context.Context, f ListFilter) ([]BackgroundJob, error) {
	return r.listMerged(ctx, false, f)
}
func (r *BackgroundJobRunner) ListActive(ctx context.Context) ([]BackgroundJob, error) {
	return r.listMerged(ctx, true, ListFilter{})
}

func (r *BackgroundJobRunner) Wait(ctx context.Context, jobID string) (*BackgroundJob, error) {
	ctx, id := cmp.Or(ctx, context.Background()), strings.TrimSpace(jobID)
	r.mu.Lock()
	var doneCh chan struct{}
	if cur := r.entries[id]; cur != nil && (cur.inRunning || cur.inActive) {
		doneCh = cur.done
	}
	r.mu.Unlock()
	if doneCh != nil {
		select {
		case <-doneCh:
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	}
	job, found, err := r.Get(ctx, id)
	if err != nil || !found {
		return nil, cmp.Or(err, fmt.Errorf("job %q not found", id))
	}
	r.mu.Lock()
	pErr := r.persistErrs[id]
	r.mu.Unlock()
	return job, pErr
}

func (r *BackgroundJobRunner) MarkOrphanedRunningJobs(ctx context.Context, reason string) (int, error) {
	if r.opts.JobStore == nil {
		return 0, nil
	}
	r.ioMu.Lock()
	r.mu.Lock()
	liveIDs := map[string]struct{}{}
	for id, e := range r.entries {
		if e.inActive {
			liveIDs[id] = struct{}{}
		}
	}
	r.mu.Unlock()
	var marked []BackgroundJob
	if err := r.storageOp(func() error {
		var e error
		marked, e = r.opts.JobStore.MarkOrphanedJobs(ctx, liveIDs, reason, r.nowRFC3339())
		return e
	}); err != nil {
		r.ioMu.Unlock()
		return 0, err
	}
	r.mu.Lock()
	for _, j := range marked {
		r.settleLocked(j.Clone(), false)
	}
	r.mu.Unlock()
	r.ioMu.Unlock()
	r.notify(marked...)
	return len(marked), nil
}

func (r *BackgroundJobRunner) RecordExternalTerminalJobs(terminalJobs []BackgroundJob) {
	if r == nil || len(terminalJobs) == 0 {
		return
	}
	var toNotify []BackgroundJob
	r.mu.Lock()
	for _, j := range terminalJobs {
		if id := strings.TrimSpace(j.ID); id != "" && IsTerminalState(j.State) {
			if e := r.entries[id]; e == nil || !e.inActive {
				cp := j.Clone()
				r.settleLocked(cp, false)
				toNotify = append(toNotify, cp)
			}
		}
	}
	r.mu.Unlock()
	r.notify(toNotify...)
}

func (r *BackgroundJobRunner) Drain(ctx context.Context) error {
	if r == nil {
		return nil
	}
	ctx = cmp.Or(ctx, context.Background())
	waitCtx := ctx
	if _, ok := ctx.Deadline(); !ok && r.opts.ShutdownTimeout > 0 {
		var cancel context.CancelFunc
		waitCtx, cancel = context.WithTimeout(ctx, r.opts.ShutdownTimeout)
		defer cancel()
	}
	r.gate.MarkShuttingDown()
	r.ioMu.Lock()
	r.mu.Lock()
	var cancels []context.CancelFunc
	for _, cur := range r.entries {
		if (cur.inActive || cur.inRunning) && cur.cancel != nil {
			cancels = append(cancels, cur.cancel)
		}
	}
	done := r.gate.DrainDone()
	r.mu.Unlock()
	r.ioMu.Unlock()
	for _, c := range cancels {
		c()
	}
	var waitErr error
	select {
	case <-done:
	case <-waitCtx.Done():
		waitErr = waitCtx.Err()
	}
	var firstID string
	flushErr := r.gate.Fence(func() error {
		now, unfinished, activeIDs := r.nowRFC3339(), []BackgroundJob(nil), []string(nil)
		r.mu.Lock()
		for _, cur := range r.entries {
			if !cur.inActive || IsTerminalState(cur.job.State) {
				continue
			}
			snap := cur.job.Clone()
			if cur.stats != nil {
				snap.PhaseStats = cur.stats.Snapshot()
			}
			snap.UpdatedAt, cur.job, cur.preserved = now, snap, true
			r.recordRecentLocked(snap)
			unfinished = append(unfinished, snap)
		}
		if len(unfinished) > 0 {
			activeIDs = r.activeIDsExcludingLocked("", nil)
		}
		r.mu.Unlock()
		if r.opts.JobStore == nil || len(unfinished) == 0 {
			return nil
		}
		sortJobsDesc(unfinished)
		firstID = unfinished[0].ID
		fCtx, cancel := store.FinalizeContext(ctx, 2*time.Second)
		defer cancel()
		return r.opts.JobStore.SaveJobsAndActiveIndex(fCtx, unfinished, activeIDs)
	})
	r.reportPersistError(firstID, "persist_shutdown_flush", flushErr)
	return errors.Join(waitErr, flushErr)
}
func (r *BackgroundJobRunner) Shutdown(ctx context.Context) error { return r.Drain(ctx) }

func (r *BackgroundJobRunner) recordRecentLocked(job BackgroundJob) {
	r.recent[job.ID] = job
	if len(r.recent) <= maxRecentJobs {
		return
	}
	var oldID, oldAt string
	for id, rec := range r.recent {
		if IsTerminalState(rec.State) && (oldID == "" || rec.StartedAt < oldAt || (rec.StartedAt == oldAt && id < oldID)) {
			oldID, oldAt = id, rec.StartedAt
		}
	}
	delete(r.recent, oldID)
	delete(r.persistErrs, oldID)
}
func (r *BackgroundJobRunner) activeIDsExcludingLocked(excludeID string, exSet map[string]struct{}) []string {
	var ids []string
	for id, e := range r.entries {
		if _, ex := exSet[id]; (e.inActive || e.preserved) && id != excludeID && !ex {
			ids = append(ids, id)
		}
	}
	slices.Sort(ids)
	return ids
}
func (r *BackgroundJobRunner) notify(jobs ...BackgroundJob) {
	if r.opts.OnJobChanged != nil && !r.gate.IsFenced() {
		for _, j := range jobs {
			r.opts.OnJobChanged(j.Clone())
		}
	}
}
func sortJobsDesc(list []BackgroundJob) {
	slices.SortFunc(list, func(a, b BackgroundJob) int {
		return cmp.Or(cmp.Compare(b.StartedAt, a.StartedAt), cmp.Compare(a.ID, b.ID))
	})
}
func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if t := strings.TrimSpace(v); t != "" {
			return t
		}
	}
	return ""
}
func applyStepFields(j *BackgroundJob, phase, label string, completed, total *int, states []string, stats []JobPhaseMetric) {
	j.Phase, j.Label = firstNonEmpty(phase, j.Phase), firstNonEmpty(label, j.Label)
	if total != nil && *total >= 0 {
		j.TotalSteps = *total
	}
	if completed != nil && *completed >= 0 {
		j.CompletedSteps = *completed
	}
	if states != nil {
		j.StepStates = slices.Clone(states)
	}
	if stats != nil {
		j.PhaseStats = slices.Clone(stats)
	}
}
func applyTerminalOutcome(base BackgroundJob, o JobOutcome, now string) BackgroundJob {
	s := base.Clone()
	if st := strings.TrimSpace(o.State); IsTerminalState(st) {
		s.State = st
	} else {
		s.State = StateSucceeded
	}
	applyStepFields(&s, o.Phase, o.Label, o.CompletedSteps, o.TotalSteps, o.StepStates, o.PhaseStats)
	s.ErrorCode, s.ErrorMessage, s.UpdatedAt, s.FinishedAt = strings.TrimSpace(o.ErrorCode), o.ErrorMessage, now, now
	if tr := strings.TrimSpace(o.CreatedTRKORR); tr != "" {
		s.CreatedTRKORR = tr
	}
	if s.State == StateSucceeded {
		s.Pct = 100
		if o.CompletedSteps == nil && s.TotalSteps > 0 {
			s.CompletedSteps = s.TotalSteps
		}
	} else if s.State == StateFailed && s.Phase == "" {
		s.Phase = "failed"
	}
	return s
}
