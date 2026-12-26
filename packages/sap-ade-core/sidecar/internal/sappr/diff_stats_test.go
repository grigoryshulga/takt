package sappr

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"

	"sap-ade-sidecar/internal/store"
)

type countingBlobStore struct {
	BlobStore
	gets    atomic.Int64
	failGet atomic.Bool
}

func (c *countingBlobStore) Get(ctx context.Context, sha string) ([]byte, error) {
	c.gets.Add(1)
	if c.failGet.Load() {
		return nil, errors.New("simulated blob read error")
	}
	return c.BlobStore.Get(ctx, sha)
}

func TestManagerDiffPRStats_FastPathCacheInvalidationAndFallback(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	st := store.NewMemoryStore()
	ps := NewPublicationStore(st)
	blobs := &countingBlobStore{BlobStore: ps}
	fixedNow := time.Date(2026, 4, 10, 12, 0, 0, 0, time.UTC)

	mgr, err := NewManager(ManagerOptions{
		PublicationStore: ps,
		Blobs:            blobs,
		Clock:            func() time.Time { return fixedNow },
	})
	if err != nil {
		t.Fatalf("NewManager: %v", err)
	}

	// nil PR and empty commits -> 0, 0, 0.
	if a, d, c := mgr.DiffPRStats(ctx, nil); a != 0 || d != 0 || c != 0 {
		t.Fatalf("nil PR stats = (%d, %d, %d), want (0, 0, 0)", a, d, c)
	}
	if a, d, c := mgr.DiffPRStats(ctx, &SapPullRequest{ID: "empty"}); a != 0 || d != 0 || c != 0 {
		t.Fatalf("empty PR stats = (%d, %d, %d), want (0, 0, 0)", a, d, c)
	}

	actor := SapPrActor{Kind: "agent", ID: "agent", Name: "Agent"}
	c1, err := mgr.Commit(ctx, CommitRequest{
		WorkspaceID: "ws-1",
		ProfileID:   "prof-1",
		BaseEnv:     BaseEnvDEV,
		Title:       "Stats test PR",
		Message:     "commit 1",
		BaseFiles:   map[string][]byte{"src/a.prog.abap": []byte("L1.\nL2.\n")},
		Files:       map[string][]byte{"src/a.prog.abap": []byte("L1.\nL2_MOD.\nL3.\n")},
		Author:      actor,
	})
	if err != nil {
		t.Fatalf("commit 1: %v", err)
	}

	// 1-commit fast-path must not read any blobs.
	blobs.gets.Store(0)
	add, del, changed := mgr.DiffPRStats(ctx, c1.PR)
	if changed != 1 || add != 2 || del != 1 {
		t.Fatalf("1-commit fast-path = (%d files +%d/-%d), want (1 files +2/-1)", changed, add, del)
	}
	if got := blobs.gets.Load(); got != 0 {
		t.Fatalf("1-commit fast-path read %d blobs, want 0", got)
	}

	// 2nd commit -> computes against BaseBaseline and caches result.
	c2, err := mgr.Commit(ctx, CommitRequest{
		PrID:        c1.PR.ID,
		WorkspaceID: "ws-1",
		ProfileID:   "prof-1",
		BaseEnv:     BaseEnvDEV,
		Message:     "commit 2",
		Files:       map[string][]byte{"src/b.prog.abap": []byte("B1.\nB2.\nB3.\n")},
		Author:      actor,
	})
	if err != nil {
		t.Fatalf("commit 2: %v", err)
	}

	// Fallback on blob error returns head stats and does NOT cache the fallback.
	blobs.failGet.Store(true)
	blobs.gets.Store(0)
	fbAdd, fbDel, fbChanged := mgr.DiffPRStats(ctx, c2.PR)
	if fbChanged != 1 || fbAdd != 3 || fbDel != 0 {
		t.Fatalf("blob error fallback = (%d files +%d/-%d), want head (1 files +3/-0)", fbChanged, fbAdd, fbDel)
	}
	blobs.failGet.Store(false)

	// Next call computes full PR stats and populates cache.
	blobs.gets.Store(0)
	add, del, changed = mgr.DiffPRStats(ctx, c2.PR)
	if changed != 2 || add != 5 || del != 1 {
		t.Fatalf("2-commit stats = (%d files +%d/-%d), want (2 files +5/-1)", changed, add, del)
	}
	if got := blobs.gets.Load(); got == 0 {
		t.Fatalf("expected blob reads on first multi-commit stats computation")
	}

	// Repeated call hits cache with zero blob reads.
	blobs.gets.Store(0)
	add2, del2, changed2 := mgr.DiffPRStats(ctx, c2.PR)
	if add2 != add || del2 != del || changed2 != changed {
		t.Fatalf("cached stats mismatch: got (%d, %d, %d), want (%d, %d, %d)", add2, del2, changed2, add, del, changed)
	}
	if got := blobs.gets.Load(); got != 0 {
		t.Fatalf("cache hit read %d blobs, want 0", got)
	}

	// AutoSyncBaseline with the exact same frozen clock timestamp must still invalidate cache via BaseBaseline fingerprint.
	synced, err := mgr.AutoSyncBaseline(ctx, c2.PR.ID, map[string][]byte{
		"src/a.prog.abap": []byte("L1.\nL2_MOD.\nL3.\n"),
	}, nil, nil)
	if err != nil {
		t.Fatalf("AutoSyncBaseline: %v", err)
	}
	blobs.gets.Store(0)
	add3, del3, changed3 := mgr.DiffPRStats(ctx, synced)
	if changed3 != 1 || add3 != 3 || del3 != 0 {
		t.Fatalf("post-AutoSyncBaseline stats = (%d files +%d/-%d), want (1 files +3/-0)", changed3, add3, del3)
	}
	if got := blobs.gets.Load(); got == 0 {
		t.Fatalf("expected cache miss after BaseBaseline changed")
	}
}
