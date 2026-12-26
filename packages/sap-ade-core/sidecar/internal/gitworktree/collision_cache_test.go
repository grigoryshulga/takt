package gitworktree

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/store"
)

const radarClassSource = `CLASS zcl_order DEFINITION PUBLIC.
  PUBLIC SECTION.
    METHODS run.
    METHODS save.
ENDCLASS.
CLASS zcl_order IMPLEMENTATION.
  METHOD run.
    WRITE / 'a'.
  ENDMETHOD.
  METHOD save.
    WRITE / 'a'.
  ENDMETHOD.
ENDCLASS.
`

func TestScanCollisionsMethodsDriftAndDeletedSibling(t *testing.T) {
	t.Parallel()
	route := testRoute()
	classPath := "src/zcl_order.clas.abap"

	// 1. Same method -> collision; disjoint methods -> no collision; deleted sibling -> filtered & cache invalidated.
	curRoot, _ := initTestRepo(t)
	curSHA := commitTestFile(t, curRoot, classPath, radarClassSource, "base")
	sibRoot, _ := initTestRepo(t)
	sibSHA := commitTestFile(t, sibRoot, classPath, radarClassSource, "base")

	writeTestFile(t, curRoot, classPath, strings.Replace(radarClassSource, "  METHOD run.\n    WRITE / 'a'.", "  METHOD run.\n    WRITE / 'cur'.", 1))
	writeTestFile(t, sibRoot, classPath, strings.Replace(radarClassSource, "  METHOD run.\n    WRITE / 'a'.", "  METHOD run.\n    WRITE / 'sib'.", 1))

	curWS := WorkspaceRef{ID: "cur", Kind: "worktree", HostID: "local", Path: curRoot, Name: "Current", Branch: "feat/cur"}
	sibWS := WorkspaceRef{ID: "sib", Kind: "worktree", HostID: "local", Path: sibRoot, Name: "Sibling", Branch: "feat/sib"}
	curSaved := &WorkspaceBinding{Profile: &route, Baselines: map[string]Baseline{"CLASS:ZCL_ORDER": {SHA: curSHA, Paths: []string{classPath}}}}
	sibSaved := &WorkspaceBinding{Profile: &route, Baselines: map[string]Baseline{"CLASS:ZCL_ORDER": {SHA: sibSHA, Paths: []string{classPath}}}}

	kv := store.NewMemoryStore()
	sibJSON, _ := json.Marshal(sibSaved)
	_ = kv.Set(testCtx(), canonical.StorageKey("sib"), sibJSON)
	cache := NewLocalCache()
	opts := CollisionOptions{
		ListWorkspaces: func(context.Context) ([]WorkspaceRef, error) { return []WorkspaceRef{curWS, sibWS}, nil },
		Storage:        kv,
		LocalCache:     cache,
	}

	res, err := ScanCollisions(testCtx(), CollisionInput{Workspace: curWS, Saved: curSaved}, opts)
	if err != nil || res.ScannedWorktrees != 1 || len(res.Collisions) != 1 || len(res.Collisions[0].Methods) != 1 || res.Collisions[0].Methods[0] != "RUN" {
		t.Fatalf("same-method collision failed: %+v err=%v", res, err)
	}
	writeTestFile(t, sibRoot, classPath, strings.Replace(radarClassSource, "  METHOD save.\n    WRITE / 'a'.", "  METHOD save.\n    WRITE / 'sib'.", 1))
	cache.InvalidateAll()
	if res2, err := ScanCollisions(testCtx(), CollisionInput{Workspace: curWS, Saved: curSaved}, opts); err != nil || len(res2.Collisions) != 0 {
		t.Fatalf("disjoint methods should not collide: %+v err=%v", res2, err)
	}
	_ = os.RemoveAll(sibRoot)
	if res3, err := ScanCollisions(testCtx(), CollisionInput{Workspace: curWS, Saved: curSaved}, opts); err != nil || res3.ScannedWorktrees != 0 || len(res3.Collisions) != 0 {
		t.Fatalf("deleted sibling should be filtered: %+v err=%v", res3, err)
	}

	// 2. Foreign main commit drift & stale checkpoint ignored; real branch commit detected.
	curRoot2, _ := initTestRepo(t)
	oldBaseSHA := commitTestFile(t, curRoot2, classPath, radarClassSource, "C1")
	mainV2 := strings.Replace(radarClassSource, "  METHOD run.\n    WRITE / 'a'.", "  METHOD run.\n    WRITE / 'main-v2'.", 1)
	_ = commitTestFile(t, curRoot2, classPath, mainV2, "C2")
	runGitSync(t, curRoot2, "checkout", "-qb", "feat/cur2")
	sibRoot2, _ := initTestRepo(t)
	sibSHA2 := commitTestFile(t, sibRoot2, classPath, radarClassSource, "base")
	writeTestFile(t, sibRoot2, classPath, strings.Replace(radarClassSource, "  METHOD run.\n    WRITE / 'a'.", "  METHOD run.\n    WRITE / 'sib'.", 1))

	curWS2 := WorkspaceRef{ID: "cur2", Kind: "worktree", HostID: "local", Path: curRoot2, Name: "Cur2", Branch: "feat/cur2"}
	sibWS2 := WorkspaceRef{ID: "sib2", Kind: "worktree", HostID: "local", Path: sibRoot2, Name: "Sib2", Branch: "feat/sib2"}
	curSaved2 := &WorkspaceBinding{Profile: &route, Baselines: map[string]Baseline{"CLASS:ZCL_ORDER": {SHA: oldBaseSHA, Paths: []string{classPath}}}}
	sibJSON2, _ := json.Marshal(&WorkspaceBinding{Profile: &route, Baselines: map[string]Baseline{"CLASS:ZCL_ORDER": {SHA: sibSHA2, Paths: []string{classPath}}}})
	_ = kv.Set(testCtx(), canonical.StorageKey("sib2"), sibJSON2)
	opts2 := CollisionOptions{
		ListWorkspaces: func(context.Context) ([]WorkspaceRef, error) { return []WorkspaceRef{curWS2, sibWS2}, nil },
		Storage:        kv,
		PublicationCheckpoints: func(_ context.Context, ws WorkspaceRef, _ *WorkspaceBinding) (map[string]PublicationCheckpoint, error) {
			if ws.ID != curWS2.ID {
				return nil, nil
			}
			return map[string]PublicationCheckpoint{classPath: {Object: "CLASS:ZCL_ORDER", Kind: "source", Hash: strings.Repeat("f", 64), Active: true}}, nil
		},
	}
	if res, err := ScanCollisions(testCtx(), CollisionInput{Workspace: curWS2, Saved: curSaved2}, opts2); err != nil || len(res.Collisions) != 0 {
		t.Fatalf("foreign drift/stale cp should not collide: %+v err=%v", res, err)
	}
	_ = commitTestFile(t, curRoot2, classPath, strings.Replace(mainV2, "main-v2", "cur-edit", 1), "branch edit")
	if res, err := ScanCollisions(testCtx(), CollisionInput{Workspace: curWS2, Saved: curSaved2}, opts2); err != nil || len(res.Collisions) != 1 {
		t.Fatalf("real branch edit should collide: %+v err=%v", res, err)
	}

	// 3. WorktreeExistsOnDisk with broken/valid gitdir pointer and deleted dir.
	dir := t.TempDir()
	missingGitDir := filepath.Join(t.TempDir(), "pruned")
	_ = os.WriteFile(filepath.Join(dir, ".git"), []byte("gitdir: "+missingGitDir+"\n"), 0o644)
	if WorktreeExistsOnDisk(dir) {
		t.Fatal("expected broken gitdir false")
	}
	_ = os.MkdirAll(missingGitDir, 0o755)
	if !WorktreeExistsOnDisk(dir) {
		t.Fatal("expected valid gitdir true")
	}
	_ = os.RemoveAll(dir)
	if WorktreeExistsOnDisk(dir) {
		t.Fatal("expected deleted dir false")
	}
}

func TestLocalCacheSingleflightTTLStampAndInvalidate(t *testing.T) {
	t.Parallel()
	nowTime, mu := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC), sync.Mutex{}
	cache := NewLocalCache(LocalCacheOptions{
		WorktreeTTL: 2 * time.Second, MaxEntries: 4,
		Now: func() time.Time { mu.Lock(); defer mu.Unlock(); return nowTime },
	})
	var calls atomic.Int32
	started, gate := make(chan struct{}, 1), make(chan struct{})
	var wg sync.WaitGroup
	results := make([]int, 3)
	for i := range 3 {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			v, err := cache.GetOrLoad(testCtx(), "worktreeSnapshot", "ws-1", "k1", CacheLoadOptions{Stamp: "s1"}, func(context.Context) (any, error) {
				n := int(calls.Add(1))
				select {
				case started <- struct{}{}:
				default:
				}
				<-gate
				return n, nil
			})
			if err != nil {
				t.Errorf("GetOrLoad[%d]: %v", idx, err)
				return
			}
			results[idx] = v.(int)
		}(i)
	}
	<-started
	close(gate)
	wg.Wait()
	if calls.Load() > 3 || results[0] == 0 {
		t.Fatalf("unexpected calls=%d results=%v", calls.Load(), results)
	}
	baseCalls := calls.Load()
	load := func(stamp string) int {
		v, err := cache.GetOrLoad(testCtx(), "worktreeSnapshot", "ws-1", "k1", CacheLoadOptions{Stamp: stamp}, func(context.Context) (any, error) {
			return int(calls.Add(1)), nil
		})
		if err != nil {
			t.Fatalf("GetOrLoad(%s): %v", stamp, err)
		}
		return v.(int)
	}
	if load("s1") != 1 || calls.Load() != baseCalls {
		t.Fatal("expected cache hit within TTL")
	}
	if load("s2") != int(baseCalls+1) {
		t.Fatal("expected miss on stamp change")
	}
	mu.Lock()
	nowTime = nowTime.Add(3 * time.Second)
	mu.Unlock()
	if load("s2") != int(baseCalls+2) {
		t.Fatal("expected miss on TTL expiry")
	}
	cache.Invalidate("ws-1", "")
	if load("s2") != int(baseCalls+3) {
		t.Fatal("expected miss after Invalidate")
	}
	root, _ := initTestRepo(t)
	writeTestFile(t, root, "src/a.abap", "v1\n")
	st1 := cache.WorktreeStamp(root, "extra", []string{"src/a.abap"})
	writeTestFile(t, root, "src/a.abap", "v2-longer\n")
	if st2 := cache.WorktreeStamp(root, "extra", []string{"src/a.abap"}); st1 == st2 {
		t.Fatalf("expected WorktreeStamp to change: %s", st1)
	}
}
