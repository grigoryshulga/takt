package engine

import (
	"context"
	"encoding/json"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/sappr"
	"sap-ade-sidecar/internal/store"
)

type countingKVStore struct {
	store.KVStore
	getCalls  atomic.Int64
	keysCalls atomic.Int64
}

func (c *countingKVStore) Get(ctx context.Context, key string) (json.RawMessage, bool, error) {
	c.getCalls.Add(1)
	return c.KVStore.Get(ctx, key)
}

func (c *countingKVStore) Keys(ctx context.Context) ([]string, error) {
	c.keysCalls.Add(1)
	return c.KVStore.Keys(ctx)
}

func (c *countingKVStore) SQLiteStore() *store.SQLiteStore {
	return store.SQLiteStoreFromKV(c.KVStore)
}

func (c *countingKVStore) RunInTx(ctx context.Context, fn func(tx store.KVTx) error) error {
	return store.RunInTx(ctx, c.KVStore, fn)
}

func (c *countingKVStore) RunReadTx(ctx context.Context, fn func(tx store.KVTx) error) error {
	return store.RunReadTx(ctx, c.KVStore, nil, fn)
}

type countingSecretStore struct {
	mu          sync.Mutex
	values      map[string]string
	deleteCalls atomic.Int64
	deletedKeys []string
}

func (s *countingSecretStore) ProtectionStatus(_ context.Context) (protocol.SecretProtectionStatus, error) {
	return protocol.SecretProtectionStatus{Protected: true}, nil
}

func (s *countingSecretStore) Get(_ context.Context, key string) (string, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	v, ok := s.values[key]
	return v, ok, nil
}

func (s *countingSecretStore) Set(_ context.Context, key, value string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.values == nil {
		s.values = make(map[string]string)
	}
	s.values[key] = value
	return nil
}

func (s *countingSecretStore) Delete(_ context.Context, key string) error {
	s.deleteCalls.Add(1)
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.values, key)
	s.deletedKeys = append(s.deletedKeys, key)
	return nil
}

type countingProjectsWorkspace struct {
	protocol.WorkspaceProvider
	listProjectsCalls atomic.Int64
}

func (w *countingProjectsWorkspace) ListProjects(_ context.Context) (protocol.ListProjectsResult, error) {
	w.listProjectsCalls.Add(1)
	return protocol.ListProjectsResult{
		Projects: []protocol.ProjectRef{
			{ID: "proj-1", Name: "Demo", Path: "/tmp/demo", HostId: "local"},
		},
	}, nil
}

func (w *countingProjectsWorkspace) ReadFocusedContext(_ context.Context) (*protocol.FocusedContext, error) {
	return nil, nil
}

func (w *countingProjectsWorkspace) ListWorkspaces(_ context.Context) (protocol.ListWorkspacesResult, error) {
	return protocol.ListWorkspacesResult{}, nil
}

func TestPerf_RpcPrListAndGet_NoDuplicatePayload(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	eng, wsID, wsDir, profileID, _, _ := setupSapPrTestEngine(t)

	// Empty list (prMgr == nil) must still omit legacy aliases.
	emptyEng, err := New(Options{StateDir: t.TempDir(), KVStore: openTestMemorySQLite(t)})
	if err != nil {
		t.Fatalf("New empty eng: %v", err)
	}
	t.Cleanup(func() { _ = emptyEng.Close() })
	savedMgr := emptyEng.prMgr
	emptyEng.prMgr = nil
	emptyRes := emptyEng.CallRPC(ctx, "sap.pr.list", json.RawMessage(`{}`), &protocol.RpcCaller{Surface: "pr-ui"})
	emptyEng.prMgr = savedMgr
	if !emptyRes.OK {
		t.Fatalf("empty sap.pr.list failed: %s", emptyRes.Error)
	}
	emptyData := mustDecodeMap(t, emptyRes.Data)
	if _, ok := emptyData["items"]; ok {
		t.Fatalf("empty sap.pr.list must omit items")
	}
	if _, ok := emptyData["pullRequests"]; ok {
		t.Fatalf("empty sap.pr.list must omit pullRequests")
	}
	if prs, ok := emptyData["prs"].([]any); !ok || len(prs) != 0 {
		t.Fatalf("empty sap.pr.list prs = %#v, want []", emptyData["prs"])
	}

	// Non-empty list & get.
	created, err := eng.prMgr.Commit(ctx, sappr.CommitRequest{
		WorkspaceID:  wsID,
		WorktreePath: wsDir,
		Branch:       "feat/dedup",
		ProfileID:    profileID,
		BaseEnv:      sappr.BaseEnvDEV,
		Title:        "Dedup test",
		Message:      "init",
		Files:        map[string][]byte{"src/zrep_dedup.prog.abap": []byte("REPORT zrep_dedup.\n")},
		Author:       sappr.SapPrActor{Kind: "agent", ID: "agent", Name: "Agent"},
	})
	if err != nil {
		t.Fatalf("Commit: %v", err)
	}

	listRes := eng.CallRPC(ctx, "sap.pr.list", json.RawMessage(`{}`), &protocol.RpcCaller{Surface: "pr-ui"})
	if !listRes.OK {
		t.Fatalf("sap.pr.list failed: %s", listRes.Error)
	}
	listData := mustDecodeMap(t, listRes.Data)
	for _, legacyKey := range []string{"items", "pullRequests"} {
		if _, ok := listData[legacyKey]; ok {
			t.Fatalf("sap.pr.list must omit %q", legacyKey)
		}
	}
	if listData["total"].(float64) != 1 || listData["truncated"].(bool) {
		t.Fatalf("unexpected total/truncated: %+v", listData)
	}
	prs, ok := listData["prs"].([]any)
	if !ok || len(prs) != 1 {
		t.Fatalf("sap.pr.list prs len = %d, want 1", len(prs))
	}

	getParams, _ := json.Marshal(map[string]any{"prId": created.PR.ID})
	getRes := eng.CallRPC(ctx, "sap.pr.get", getParams, &protocol.RpcCaller{Surface: "pr-ui"})
	if !getRes.OK {
		t.Fatalf("sap.pr.get failed: %s", getRes.Error)
	}
	getData := mustDecodeMap(t, getRes.Data)
	if _, ok := getData["pullRequest"]; ok {
		t.Fatalf("sap.pr.get must omit pullRequest")
	}
	prObj, ok := getData["pr"].(map[string]any)
	if !ok || prObj["id"] != created.PR.ID {
		t.Fatalf("sap.pr.get pr mismatch: %+v", getData)
	}
}

func TestPerf_RpcPrList_NoNPlusOneParentLookup(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	eng, wsID, wsDir, profileID, _, _ := setupSapPrTestEngine(t)

	// Build a 5-layer stack: pr[0] -> pr[1] -> pr[2] -> pr[3] -> pr[4].
	const stackSize = 5
	prs := make([]*sappr.SapPullRequest, 0, stackSize)
	var parentID string
	for i := 0; i < stackSize; i++ {
		res, err := eng.prMgr.Commit(ctx, sappr.CommitRequest{
			WorkspaceID:  wsID,
			WorktreePath: wsDir,
			Branch:       fmt.Sprintf("feat/stack-%d", i),
			ProfileID:    profileID,
			BaseEnv:      sappr.BaseEnvDEV,
			DependsOn:    parentID,
			Title:        fmt.Sprintf("Layer %d", i),
			Message:      fmt.Sprintf("commit %d", i),
			Files:        map[string][]byte{fmt.Sprintf("src/zrep_s%d.prog.abap", i): []byte("REPORT zrep.\n")},
			Author:       sappr.SapPrActor{Kind: "agent", ID: "agent", Name: "Agent"},
		})
		if err != nil {
			t.Fatalf("Commit layer %d: %v", i, err)
		}
		prs = append(prs, res.PR)
		parentID = res.PR.ID
	}

	// Merge root PR so includeClosed=false excludes parent from `out`,
	// verifying parent/stack metadata is still resolved from the unfiltered map.
	if _, _, err := eng.prMgr.TransitionState(ctx, prs[0].ID, sappr.StateMerged, sappr.TransitionOptions{}); err != nil {
		t.Fatalf("merge root: %v", err)
	}

	// Drain outbox delivery and any triggered child-recheck jobs before swapping
	// eng.prMgr so async workers do not race with the test's field replacement.
	if ob := eng.pubStore.Outbox(); ob != nil {
		deadline := time.Now().Add(10 * time.Second)
		for {
			st, err := ob.Stats(ctx)
			if err != nil {
				t.Fatalf("outbox stats: %v", err)
			}
			active, err := eng.jobRunner.ListActive(ctx)
			if err != nil {
				t.Fatalf("list active jobs: %v", err)
			}
			if st.Pending == 0 && st.InFlight == 0 && len(active) == 0 {
				break
			}
			for _, j := range active {
				_, _ = eng.jobRunner.Wait(ctx, j.ID)
			}
			if time.Now().After(deadline) {
				t.Fatalf("timed out draining outbox/jobs before prMgr swap (pending=%d inFlight=%d activeJobs=%d)", st.Pending, st.InFlight, len(active))
			}
			if st.Pending > 0 || st.InFlight > 0 {
				eng.outboxWorker.Notify()
				time.Sleep(10 * time.Millisecond)
			}
		}
	}

	// Swap in a counting KVStore around the existing store inside prMgr.
	countedKV := &countingKVStore{KVStore: eng.kv}
	prMgr, err := sappr.NewManager(sappr.ManagerOptions{
		Storage: countedKV,
		Blobs:   sappr.NewMemoryBlobStore(nil),
	})
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}
	origMgr := eng.prMgr
	eng.prMgr = prMgr
	t.Cleanup(func() { eng.prMgr = origMgr })

	// First call: filtered by profileId and includeClosed=false (4 open PRs, root excluded).
	countedKV.getCalls.Store(0)
	countedKV.keysCalls.Store(0)
	params, _ := json.Marshal(map[string]any{
		"profileId":     profileID,
		"includeClosed": false,
	})
	res := eng.CallRPC(ctx, "sap.pr.list", params, &protocol.RpcCaller{Surface: "pr-ui"})
	if !res.OK {
		t.Fatalf("sap.pr.list failed: %s", res.Error)
	}
	data := mustDecodeMap(t, res.Data)
	gotPRs, _ := data["prs"].([]any)
	if len(gotPRs) != stackSize-1 {
		t.Fatalf("expected %d open PRs, got %d", stackSize-1, len(gotPRs))
	}

	// With the single loadProfilePRMap call: 1 Keys/index read + stackSize PR reads.
	// Previously N+1 called Get(parent) + ComputeStack (Get(pr) + full loadProfilePRMap) per item,
	// producing > 30 KV reads for a 5-PR stack.
	getCount := countedKV.getCalls.Load()
	keysCount := countedKV.keysCalls.Load()
	if getCount > stackSize+1 {
		t.Fatalf("N+1 detected: got %d KV Get calls for %d PRs (expected <= %d)", getCount, stackSize, stackSize+1)
	}
	if keysCount > 1 {
		t.Fatalf("expected at most 1 KV Keys call, got %d", keysCount)
	}

	// Verify layer 1 still has dependsOnNumber pointing to the filtered-out merged root
	// and a full 5-layer stack membership with blockedByParent=false.
	foundLayer1 := false
	for _, raw := range gotPRs {
		m := raw.(map[string]any)
		if m["id"] != prs[1].ID {
			continue
		}
		foundLayer1 = true
		if num, ok := m["dependsOnNumber"].(float64); !ok || int(num) != prs[0].Number {
			t.Fatalf("layer 1 dependsOnNumber = %v, want %d", m["dependsOnNumber"], prs[0].Number)
		}
		st, _ := m["stack"].(map[string]any)
		if st == nil {
			t.Fatalf("layer 1 missing stack metadata")
		}
		mem, _ := st["membership"].(map[string]any)
		if mem == nil || int(mem["totalInChain"].(float64)) != stackSize || int(mem["depth"].(float64)) != 1 {
			t.Fatalf("unexpected stack membership for layer 1: %+v", mem)
		}
		if mem["blockedByParent"] != false {
			t.Fatalf("expected blockedByParent=false after root merged, got %+v", mem)
		}
	}
	if !foundLayer1 {
		t.Fatalf("layer 1 not found in open PR list")
	}

	// Also verify branch filter retains parent/stack metadata.
	countedKV.getCalls.Store(0)
	branchParams, _ := json.Marshal(map[string]any{
		"profileId": profileID,
		"branch":    "feat/stack-3",
	})
	branchRes := eng.CallRPC(ctx, "sap.pr.list", branchParams, &protocol.RpcCaller{Surface: "pr-ui"})
	if !branchRes.OK {
		t.Fatalf("branch sap.pr.list failed: %s", branchRes.Error)
	}
	branchData := mustDecodeMap(t, branchRes.Data)
	branchPRs, _ := branchData["prs"].([]any)
	if len(branchPRs) != 1 {
		t.Fatalf("expected 1 PR for branch filter, got %d", len(branchPRs))
	}
	l3 := branchPRs[0].(map[string]any)
	if num, ok := l3["dependsOnNumber"].(float64); !ok || int(num) != prs[2].Number {
		t.Fatalf("layer 3 dependsOnNumber = %v, want %d", l3["dependsOnNumber"], prs[2].Number)
	}
	st3, _ := l3["stack"].(map[string]any)
	mem3, _ := st3["membership"].(map[string]any)
	if mem3 == nil || int(mem3["totalInChain"].(float64)) != stackSize || int(mem3["depth"].(float64)) != 3 {
		t.Fatalf("unexpected stack membership for layer 3: %+v", mem3)
	}
}

func TestPerf_Settings_NoSyncDrainOnReadAndTTLCacheInvalidation(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	secrets := &countingSecretStore{
		values: map[string]string{
			"stale-secret-key": `{"user":"u","password":"p"}`,
		},
	}
	ws := &countingProjectsWorkspace{}
	eng, err := New(Options{
		StateDir:  t.TempDir(),
		Secrets:   secrets,
		Workspace: ws,
		KVStore:   openTestMemorySQLite(t),
	})
	if err != nil {
		t.Fatalf("New: %v", err)
	}
	t.Cleanup(func() { _ = eng.Close() })

	// Seed a stale secret cleanup entry directly in KV.
	reg := SettingsRegistry{
		SchemaVersion: settingsSchemaVersion,
		Revision:      1,
		SecretCleanup: []string{"stale-secret-key"},
	}
	rawReg, err := json.Marshal(reg)
	if err != nil {
		t.Fatalf("marshal reg: %v", err)
	}
	if err := eng.kv.Set(ctx, settingsRegistryKey, rawReg); err != nil {
		t.Fatalf("seed reg: %v", err)
	}

	// Deterministic clock for TTL testing.
	var clockMu sync.Mutex
	now := time.Date(2026, 12, 20, 12, 0, 0, 0, time.UTC)
	eng.settingsMgr.snapshotClock = func() time.Time {
		clockMu.Lock()
		defer clockMu.Unlock()
		return now
	}
	advanceClock := func(d time.Duration) {
		clockMu.Lock()
		now = now.Add(d)
		clockMu.Unlock()
	}

	// 1. First read populates cache and MUST NOT drain secret cleanup synchronously.
	res1 := eng.CallRPC(ctx, "sap.settings", json.RawMessage(`{}`), nil)
	if !res1.OK {
		t.Fatalf("sap.settings #1 failed: %s", res1.Error)
	}
	if secrets.deleteCalls.Load() != 0 {
		t.Fatalf("sap.settings must not run drainSecretCleanup synchronously, deleteCalls=%d", secrets.deleteCalls.Load())
	}
	if got := ws.listProjectsCalls.Load(); got != 1 {
		t.Fatalf("expected 1 ListProjects call on cache miss, got %d", got)
	}

	// 2. Second read within TTL hits cache without calling ListProjects.
	advanceClock(1 * time.Second)
	res2 := eng.CallRPC(ctx, "sap.settings", json.RawMessage(`{}`), nil)
	if !res2.OK {
		t.Fatalf("sap.settings #2 failed: %s", res2.Error)
	}
	if got := ws.listProjectsCalls.Load(); got != 1 {
		t.Fatalf("expected cache hit within TTL (1 ListProjects call), got %d", got)
	}

	// 3. After TTL expires, next read refreshes snapshot.
	advanceClock(settingsSnapshotCacheTTL)
	res3 := eng.CallRPC(ctx, "sap.settings", json.RawMessage(`{}`), nil)
	if !res3.OK {
		t.Fatalf("sap.settings #3 failed: %s", res3.Error)
	}
	if got := ws.listProjectsCalls.Load(); got != 2 {
		t.Fatalf("expected cache refresh after TTL expiry (2 ListProjects calls), got %d", got)
	}

	// 4. Mutation synchronously invalidates cache so immediate read reflects new value.
	mutRes := eng.CallRPC(ctx, "sap.settingsSetAdapter", json.RawMessage(`{"revision":1,"timeoutSeconds":45}`), nil)
	if !mutRes.OK {
		t.Fatalf("sap.settingsSetAdapter failed: %s", mutRes.Error)
	}
	res4 := eng.CallRPC(ctx, "sap.settings", json.RawMessage(`{}`), nil)
	if !res4.OK {
		t.Fatalf("sap.settings #4 failed: %s", res4.Error)
	}
	snap4 := decodeRPCData[SettingsSnapshot](t, res4)
	if snap4.TimeoutSeconds != 45 {
		t.Fatalf("expected timeoutSeconds=45 after invalidation, got %d", snap4.TimeoutSeconds)
	}
	if snap4.Revision != 2 {
		t.Fatalf("expected revision=2 after invalidation, got %d", snap4.Revision)
	}
	if got := ws.listProjectsCalls.Load(); got != 4 {
		// 1 (read#1) + 1 (read#3) + 1 (mut) + 1 (read#4 after invalidation)
		t.Fatalf("expected 4 ListProjects calls after invalidation, got %d", got)
	}

	// 5. Engine.Start runs drainSecretCleanup in lifecycle recovery.
	if err := eng.Start(ctx); err != nil {
		t.Fatalf("Engine.Start: %v", err)
	}
	if secrets.deleteCalls.Load() != 1 {
		t.Fatalf("expected Engine.Start to drain stale secret once, deleteCalls=%d", secrets.deleteCalls.Load())
	}

	// 6. Concurrent reads + writes stay race-free and leak-free.
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for j := 0; j < 10; j++ {
				r := eng.CallRPC(ctx, "sap.settings", json.RawMessage(`{}`), nil)
				if !r.OK {
					t.Errorf("reader %d iter %d failed: %s", id, j, r.Error)
				}
			}
		}(i)
	}
	wg.Add(1)
	go func() {
		defer wg.Done()
		for j := 0; j < 5; j++ {
			mode := "inherit"
			if j%2 == 0 {
				mode = "custom"
			}
			payload, _ := json.Marshal(map[string]any{
				"mode":               mode,
				"customInstructions": fmt.Sprintf("style %d", j),
			})
			r := eng.CallRPC(ctx, "sap.settingsSetPrWritingStyle", payload, nil)
			if !r.OK {
				t.Errorf("writer iter %d failed: %s", j, r.Error)
			}
		}
	}()
	wg.Wait()
}
