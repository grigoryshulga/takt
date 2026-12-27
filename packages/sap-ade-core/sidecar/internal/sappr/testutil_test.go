package sappr

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"sap-ade-sidecar/internal/fakesaptest"
	"sap-ade-sidecar/internal/jobs"
	"sap-ade-sidecar/internal/store"
)

var testActor = SapPrActor{Kind: "user", ID: "dev1", Name: "Dev One"}

func boolPtr(v bool) *bool    { return &v }
func strPtr(s string) *string { return &s }

type fakeCodedError struct {
	code string
	msg  string
}

func (e *fakeCodedError) Error() string        { return e.msg }
func (e *fakeCodedError) SAPErrorCode() string { return e.code }

type fakeMutationOutcomeErr struct {
	code     string
	msg      string
	mayOccur *bool
}

func (e fakeMutationOutcomeErr) Error() string                  { return e.msg }
func (e fakeMutationOutcomeErr) SAPErrorCode() string           { return e.code }
func (e fakeMutationOutcomeErr) MutationMayHaveOccurred() *bool { return e.mayOccur }

type fakeMergeBackend struct {
	mu sync.Mutex

	preflightFn       func(ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, step MergeStep) (*StepPreflightResult, error)
	verifyWorkbenchFn func(ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, transport string) error
	syntaxATCFn       func(ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, steps []MergeStep) error
	createTransportFn func(ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, description string) (string, error)
	findTransportsFn  func(ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, since time.Time, description string) ([]string, error)
	executeStepFn     func(ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, step MergeStep, transport, expectedETag string, skipBufferCheck bool) (*StepWriteResult, error)
	readbackStepFn    func(ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, step MergeStep) (*StepReadbackResult, error)
	inspectStepFn     func(ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, step MergeStep, transport string) (*StepReconcileStatus, error)
	checkpointsFn     func(ctx context.Context, pr *SapPullRequest, results []StepWriteResult) (map[string]string, error)
	readBlobFn        func(ctx context.Context, sha string) ([]byte, error)

	preflightCalls       atomic.Int32
	verifyWorkbenchCalls atomic.Int32
	syntaxATCCalls       atomic.Int32
	createTransportCalls atomic.Int32
	findTransportCalls   atomic.Int32
	executeCalls         atomic.Int32
	readbackCalls        atomic.Int32
	inspectCalls         atomic.Int32
	checkpointCalls      atomic.Int32

	executedSteps   []int
	recheckedChilds []string
	prChangedEvents []PrState
	progressEvents  []MergeProgressEvent
	auditEvents     []MergeAuditEvent
}

type readBlobSetter interface {
	setReadBlobFn(func(context.Context, string) ([]byte, error))
}

func (f *fakeMergeBackend) setReadBlobFn(fn func(context.Context, string) ([]byte, error)) {
	if f.readBlobFn == nil {
		f.readBlobFn = fn
	}
}

func (f *fakeMergeBackend) ReadPRBlob(ctx context.Context, sha string) ([]byte, error) {
	if f.readBlobFn != nil {
		return f.readBlobFn(ctx, sha)
	}
	return nil, NewDomainError(ErrCodeBlobNotFound, "blob reader not configured", map[string]any{"sha": sha})
}

func (f *fakeMergeBackend) PreflightStep(ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, step MergeStep) (*StepPreflightResult, error) {
	f.preflightCalls.Add(1)
	if f.preflightFn != nil {
		return f.preflightFn(ctx, jc, pr, step)
	}
	return &StepPreflightResult{ObjectKey: step.ObjectKey, CurrentETag: step.ExpectedETag, HTTPCalls: 1, SkipBufferHint: true}, nil
}

func (f *fakeMergeBackend) VerifyWorkbenchTasks(ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, transport string) error {
	f.verifyWorkbenchCalls.Add(1)
	if f.verifyWorkbenchFn != nil {
		return f.verifyWorkbenchFn(ctx, jc, pr, transport)
	}
	return nil
}

func (f *fakeMergeBackend) RunSyntaxAndATC(ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, steps []MergeStep) error {
	f.syntaxATCCalls.Add(1)
	if f.syntaxATCFn != nil {
		return f.syntaxATCFn(ctx, jc, pr, steps)
	}
	return nil
}

func (f *fakeMergeBackend) CreateTransport(ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, description string) (string, error) {
	f.createTransportCalls.Add(1)
	if f.createTransportFn != nil {
		return f.createTransportFn(ctx, jc, pr, description)
	}
	return "DEVK900999", nil
}

func (f *fakeMergeBackend) FindRecentTransports(ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, since time.Time, description string) ([]string, error) {
	f.findTransportCalls.Add(1)
	if f.findTransportsFn != nil {
		return f.findTransportsFn(ctx, jc, pr, since, description)
	}
	return nil, nil
}

func (f *fakeMergeBackend) ExecuteStep(ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, step MergeStep, transport, expectedETag string, skipBufferCheck bool) (*StepWriteResult, error) {
	f.executeCalls.Add(1)
	f.mu.Lock()
	f.executedSteps = append(f.executedSteps, step.Index)
	f.mu.Unlock()
	if f.executeStepFn != nil {
		return f.executeStepFn(ctx, jc, pr, step, transport, expectedETag, skipBufferCheck)
	}
	return &StepWriteResult{
		StepIndex: step.Index, ObjectKey: step.ObjectKey, Path: step.Path,
		ActualETag: fmt.Sprintf("etag-after-%d", step.Index), NormalizedReadback: true,
		ReadbackLines: []string{"REPORT z_test."}, CTS: &CTSEvidence{Outcome: CTSConfirmed, Transport: transport}, HTTPCalls: 2,
	}, nil
}

func (f *fakeMergeBackend) ReadbackStep(ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, step MergeStep) (*StepReadbackResult, error) {
	f.readbackCalls.Add(1)
	if f.readbackStepFn != nil {
		return f.readbackStepFn(ctx, jc, pr, step)
	}
	return &StepReadbackResult{
		StepIndex: step.Index, ObjectKey: step.ObjectKey, Path: step.Path,
		ActualETag: fmt.Sprintf("etag-rb-%d", step.Index), ReadbackLines: []string{"REPORT z_test."}, HTTPCalls: 1,
	}, nil
}

func (f *fakeMergeBackend) InspectStepInSAP(ctx context.Context, jc *jobs.JobContext, pr *SapPullRequest, step MergeStep, transport string) (*StepReconcileStatus, error) {
	f.inspectCalls.Add(1)
	if f.inspectStepFn != nil {
		return f.inspectStepFn(ctx, jc, pr, step, transport)
	}
	return &StepReconcileStatus{
		StepIndex: step.Index, ObjectKey: step.ObjectKey, Path: step.Path,
		State: "remaining", Outcome: ReconcileConfirmedNotApplied, ActualETag: step.ExpectedETag, HTTPCalls: 1,
	}, nil
}

func (f *fakeMergeBackend) UpdateCheckpoints(ctx context.Context, pr *SapPullRequest, results []StepWriteResult) (map[string]string, error) {
	f.checkpointCalls.Add(1)
	if f.checkpointsFn != nil {
		return f.checkpointsFn(ctx, pr, results)
	}
	etags := make(map[string]string, len(results)*2)
	for _, r := range results {
		if r.ActualETag == "" || r.Method != "" {
			continue
		}
		if r.ObjectKey != "" {
			etags[r.ObjectKey] = r.ActualETag
		}
		if r.Path != "" {
			etags[r.Path] = r.ActualETag
		}
	}
	return etags, nil
}

func (f *fakeMergeBackend) TriggerChildRecheck(_ context.Context, childPR *SapPullRequest) {
	f.mu.Lock()
	f.recheckedChilds = append(f.recheckedChilds, childPR.ID)
	f.mu.Unlock()
}
func (f *fakeMergeBackend) RecordAudit(_ context.Context, ev MergeAuditEvent) {
	f.mu.Lock()
	f.auditEvents = append(f.auditEvents, ev)
	f.mu.Unlock()
}
func (f *fakeMergeBackend) EmitPrChanged(pr *SapPullRequest) {
	if pr == nil {
		return
	}
	f.mu.Lock()
	f.prChangedEvents = append(f.prChangedEvents, pr.State)
	f.mu.Unlock()
}
func (f *fakeMergeBackend) EmitMergeProgress(ev MergeProgressEvent) {
	f.mu.Lock()
	f.progressEvents = append(f.progressEvents, ev)
	f.mu.Unlock()
}

type blobErrBackend struct {
	*fakeMergeBackend
	readBlobFn func(ctx context.Context, sha string) ([]byte, error)
}

func (b *blobErrBackend) ReadPRBlob(ctx context.Context, sha string) ([]byte, error) {
	if b.readBlobFn != nil {
		return b.readBlobFn(ctx, sha)
	}
	return nil, errors.New("unexpected ReadPRBlob call")
}

func defaultConfirmedMergeBackend() *fakeMergeBackend {
	return &fakeMergeBackend{
		executeStepFn: func(_ context.Context, _ *jobs.JobContext, _ *SapPullRequest, step MergeStep, tr, _ string, _ bool) (*StepWriteResult, error) {
			return &StepWriteResult{
				StepIndex: step.Index, ObjectKey: step.ObjectKey, Path: step.Path, ActualETag: "etag-after",
				NormalizedReadback: true, ReadbackLines: []string{"REPORT ok."}, CTS: &CTSEvidence{Outcome: CTSConfirmed, Transport: tr}, HTTPCalls: 1,
			}, nil
		},
	}
}

func newTestMergeHarness(t *testing.T, backend *fakeMergeBackend, clk func() time.Time) (*Manager, *jobs.BackgroundJobRunner, *MergeRunner) {
	t.Helper()
	if clk == nil {
		now := time.Date(2026, 12, 20, 10, 0, 0, 0, time.UTC)
		clk = func() time.Time { return now }
	}
	kv := store.NewMemoryStore()
	mgr, err := NewManager(ManagerOptions{Storage: kv, Clock: clk})
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	if backend != nil && backend.readBlobFn == nil {
		backend.readBlobFn = mgr.ReadBlob
	}
	jr := jobs.NewRunner(jobs.RunnerOptions{Storage: kv, Clock: clk})
	t.Cleanup(func() { _ = jr.Shutdown(context.Background()) })
	runner, err := NewMergeRunner(MergeRunnerOptions{
		Manager: mgr, Jobs: jr, Backend: backend,
		BackoffSchedule: []time.Duration{0, 0, 0}, JitterFn: func(d time.Duration) time.Duration { return d }, Clock: clk,
	})
	if err != nil {
		t.Fatalf("NewMergeRunner: %v", err)
	}
	return mgr, jr, runner
}

func makeStepJSON(objType, objName, path, etag string) json.RawMessage {
	raw, _ := json.Marshal(map[string]any{
		"tool": "sap_write_source", "objectType": objType, "objectName": objName,
		"path": path, "expectedEtag": etag,
		"args": map[string]any{"type": objType, "name": objName, "expectedEtag": etag},
	})
	return raw
}

func makeToolStepJSON(tool string, args map[string]any) json.RawMessage {
	raw, _ := json.Marshal(map[string]any{"tool": tool, "args": args})
	return raw
}

func commitOneStepPR(t *testing.T, ctx context.Context, mgr *Manager, ws, name, tr string) *SapPullRequest {
	t.Helper()
	path := fmt.Sprintf("src/%s.prog.abap", name)
	res, err := mgr.Commit(ctx, CommitRequest{
		WorkspaceID: ws, ProfileID: "dev", BaseEnv: BaseEnvDEV, Title: "PR " + name, RequestedTransport: tr,
		Files: map[string][]byte{path: []byte("REPORT " + name + ".")},
		Steps: []json.RawMessage{makeStepJSON("PROG", name, path, "etag-0")},
	})
	if err != nil {
		t.Fatalf("Commit(%s): %v", name, err)
	}
	return res.PR
}

func waitPRState(t *testing.T, ctx context.Context, mgr *Manager, prID string, want PrState, timeout time.Duration) *SapPullRequest {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		pr, err := mgr.Get(ctx, prID)
		if err == nil && pr.State == want {
			return pr
		}
		time.Sleep(5 * time.Millisecond)
	}
	pr, _ := mgr.Get(ctx, prID)
	t.Fatalf("PR %s did not reach %q within %s (got %q)", prID, want, timeout, pr.State)
	return nil
}

func waitAllPRJobs(t *testing.T, ctx context.Context, jr *jobs.BackgroundJobRunner, prID string) {
	t.Helper()
	for {
		active, err := jr.ListActive(ctx)
		if err != nil {
			t.Fatalf("ListActive: %v", err)
		}
		var found string
		for _, j := range active {
			if j.PrID == prID {
				found = j.ID
				break
			}
		}
		if found == "" {
			return
		}
		_, _ = jr.Wait(ctx, found)
	}
}

type sqliteLifecycleEnv struct {
	dir     string
	sq      *store.SQLiteStore
	fkv     *fakesaptest.FaultKVStore
	pub     *PublicationStore
	blobs   BlobStore
	mgr     *Manager
	jr      *jobs.BackgroundJobRunner
	runner  *MergeRunner
	persist chan error
	clock   func() time.Time
}

func openSQLiteLifecycleEnv(t *testing.T, dir string, backend MergeBackend, maxResume int) *sqliteLifecycleEnv {
	t.Helper()
	if dir == "" {
		dir = t.TempDir()
	}
	sq, err := store.OpenFastDiskSQLiteStore(dir)
	if err != nil {
		t.Fatalf("OpenFastDiskSQLiteStore(%s): %v", dir, err)
	}
	fkv := fakesaptest.NewFaultKVStore(sq)
	pub := NewPublicationStore(fkv)
	fixedNow := time.Date(2026, 12, 25, 10, 0, 0, 0, time.UTC)
	clk := func() time.Time { return fixedNow }
	mgr, err := NewManager(ManagerOptions{PublicationStore: pub, Clock: clk})
	if err != nil {
		_ = sq.Close()
		t.Fatalf("NewManager: %v", err)
	}
	persistCh := make(chan error, 8)
	jr := jobs.NewRunner(jobs.RunnerOptions{
		JobStore: pub, ServerCtx: context.Background(), Clock: clk,
		OnPersistError: func(_, _ string, err error) {
			select {
			case persistCh <- err:
			default:
			}
		},
	})
	if backend == nil {
		backend = defaultConfirmedMergeBackend()
	}
	if setter, ok := backend.(readBlobSetter); ok {
		setter.setReadBlobFn(mgr.ReadBlob)
	}
	if maxResume <= 0 {
		maxResume = 1
	}
	runner, err := NewMergeRunner(MergeRunnerOptions{
		Manager: mgr, Jobs: jr, Backend: backend, MaxResumeAttempts: maxResume,
		BackoffSchedule: []time.Duration{0}, JitterFn: func(d time.Duration) time.Duration { return d }, Clock: clk,
	})
	if err != nil {
		_ = jr.Shutdown(context.Background())
		_ = sq.Close()
		t.Fatalf("NewMergeRunner: %v", err)
	}
	env := &sqliteLifecycleEnv{dir: dir, sq: sq, fkv: fkv, pub: pub, blobs: mgr.Blobs(), mgr: mgr, jr: jr, runner: runner, persist: persistCh, clock: clk}
	t.Cleanup(func() { env.close() })
	return env
}

func (e *sqliteLifecycleEnv) close() {
	if e == nil {
		return
	}
	if e.jr != nil {
		_ = e.jr.Shutdown(context.Background())
		e.jr = nil
	}
	if e.sq != nil {
		_ = e.sq.Close()
		e.sq = nil
	}
}

func assertPublicationStorageInvariants(t *testing.T, ctx context.Context, pub *PublicationStore) {
	t.Helper()
	prs, err := pub.ListAllPRs(ctx)
	if err != nil {
		t.Fatalf("ListAllPRs: %v", err)
	}
	prByID := make(map[string]*SapPullRequest, len(prs))
	for _, pr := range prs {
		prByID[pr.ID] = pr
	}
	activeIDs, err := pub.ListActiveJobIDs(ctx)
	if err != nil {
		t.Fatalf("ListActiveJobIDs: %v", err)
	}
	activeSet := make(map[string]struct{}, len(activeIDs))
	for _, id := range activeIDs {
		activeSet[id] = struct{}{}
	}
	allJobs, err := pub.ListJobs(ctx)
	if err != nil {
		t.Fatalf("ListJobs: %v", err)
	}
	jobByID := make(map[string]jobs.BackgroundJob, len(allJobs))
	for _, j := range allJobs {
		jobByID[j.ID] = j
	}
	for _, id := range activeIDs {
		j, ok := jobByID[id]
		if !ok || jobs.IsTerminalState(j.State) {
			t.Fatalf("invalid active job %q: ok=%v job=%+v", id, ok, j)
		}
		if j.Kind != jobs.KindPrMerge && j.Kind != jobs.KindPrReconcile {
			continue
		}
		pr := prByID[j.PrID]
		wantState := StateMerging
		if j.Kind == jobs.KindPrReconcile {
			wantState = StateReconciling
		}
		if pr == nil || pr.State != wantState || pr.ActiveJobID != j.ID {
			t.Fatalf("active job %q (%s) mismatches PR %+v", j.ID, j.Kind, pr)
		}
	}
	for _, pr := range prs {
		grant, hasGrant, err := pub.GetGrant(ctx, pr.ID)
		if err != nil {
			t.Fatalf("GetGrant(%s): %v", pr.ID, err)
		}
		if pr.State == StateMerging || pr.State == StateReconciling {
			if _, indexed := activeSet[pr.ActiveJobID]; pr.ActiveJobID == "" || !indexed || jobs.IsTerminalState(jobByID[pr.ActiveJobID].State) {
				t.Fatalf("active PR %q missing live indexed job (activeJobId=%q)", pr.ID, pr.ActiveJobID)
			}
			if pr.State == StateMerging && (!hasGrant || grant == nil || grant.Revoked) {
				t.Fatalf("merging PR %q lacks active grant", pr.ID)
			}
		} else if pr.ActiveJobID != "" || (hasGrant && grant != nil && !grant.Revoked) {
			t.Fatalf("non-active PR %q (%s) has activeJobId=%q or unrevoked grant=%+v", pr.ID, pr.State, pr.ActiveJobID, grant)
		}
	}
	if pub.ReadMode() == ReadModeSQLOnly {
		if keys, err := pub.KV().Keys(ctx); err != nil {
			t.Fatalf("KV.Keys: %v", err)
		} else {
			for _, k := range keys {
				if IsLegacyPublicationKVKey(k) {
					t.Fatalf("legacy KV key %q present in sql_only mode", k)
				}
			}
		}
	}
}
