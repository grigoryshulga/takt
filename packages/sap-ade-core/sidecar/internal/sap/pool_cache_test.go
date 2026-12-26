package sap

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

func TestClientPoolIsolationLRUTTLRotationAndDeferredClose(t *testing.T) {
	t.Parallel()
	now := time.Date(2026, 1, 1, 10, 0, 0, 0, time.UTC)
	var nowMu sync.Mutex
	clock := func() time.Time { nowMu.Lock(); defer nowMu.Unlock(); return now }
	advance := func(d time.Duration) { nowMu.Lock(); now = now.Add(d); nowMu.Unlock() }

	var closedCount atomic.Int32
	pool := NewClientPool(
		WithMaxEntries(3), WithMaxEntriesPerPrincipal(2),
		WithMaxIdle(2*time.Minute), WithMaxAge(5*time.Minute),
		WithNow(clock), withOnClose(func(*API) { closedCount.Add(1) }),
	)
	defer pool.Close()

	spec := func(profile, env, user, pass string) ClientSpec {
		return ClientSpec{ProfileID: profile, Principal: user, BaseURL: "http://127.0.0.1:8080", System: "DEV", Client: "100", Env: env, User: user, Password: pass}
	}

	// Write forbidden on non-DEV and unknown envs
	for _, badEnv := range []string{"TEST", "QAS", "PRD", "PROD", "DEV_DATA", ""} {
		if _, err := pool.AcquireWrite(spec("p1", badEnv, "U1", "P1")); err == nil {
			t.Fatalf("expected write rejection on env %q", badEnv)
		}
	}

	// Read vs Write isolation + shared WorkflowCache
	rWf, err := pool.AcquireRead(spec("p1", "DEV", "U1", "P1"))
	if err != nil || rWf.API.Config.WriteEnabled {
		t.Fatalf("expected read workflow: %v", err)
	}
	wWf, err := pool.AcquireWrite(spec("p1", "DEV", "U1", "P1"))
	if err != nil || !wWf.API.Config.WriteEnabled || rWf == wWf || rWf.Cache() != wWf.Cache() {
		t.Fatalf("expected distinct write workflow sharing WorkflowCache: err=%v", err)
	}

	// Per-principal eviction (maxPerPrincipal=2): adding a 3rd entry for U1 evicts LRU (rWf)
	if _, err := pool.AcquireRead(spec("p1", "DEV", "U1", "P1-other")); err != nil {
		t.Fatal(err)
	}
	// Credential rotation evicts old U1 entries with old password immediately!
	if pool.Len() != 1 {
		t.Fatalf("credential rotation should evict old cred entries, len=%d", pool.Len())
	}

	// Active lease defers final close until release
	_, rel, err := pool.AcquireReadLease(spec("p2", "DEV", "U2", "P2"))
	if err != nil {
		t.Fatal(err)
	}
	beforeClose := closedCount.Load()
	if n := pool.InvalidateProfile("p2"); n != 1 {
		t.Fatalf("expected 1 evicted, got %d", n)
	}
	if closedCount.Load() != beforeClose {
		t.Fatalf("expected close deferred while leased")
	}
	rel()
	if closedCount.Load() != beforeClose+1 {
		t.Fatalf("expected close finalized on release")
	}

	// WithRead / WithWrite helpers + idle TTL + maxAge expiration
	if err := pool.WithWrite(context.Background(), spec("p3", "DEV", "U3", "P3"), func(w *Workflow) error {
		if !w.API.Config.WriteEnabled {
			t.Fatal("expected writable")
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	advance(3 * time.Minute) // exceeds maxIdle (2m)
	if ev := pool.EvictExpired(); ev == 0 {
		t.Fatal("expected idle eviction")
	}

	// Invalidation methods: route, unprofiled, profileEnv, principal, Close
	_, _ = pool.AcquireRead(spec("", "DEV", "U4", "P4"))
	if n := pool.InvalidateUnprofiledRoute("http://127.0.0.1:8080/", "DEV", "100"); n != 1 {
		t.Fatalf("expected 1 unprofiled eviction, got %d", n)
	}
	_, _ = pool.AcquireRead(spec("p5", "TEST", "U5", "P5"))
	if n := pool.InvalidateProfileEnv("p5", "TEST"); n != 1 {
		t.Fatalf("expected 1 profileEnv eviction, got %d", n)
	}
	_, _ = pool.AcquireRead(spec("p6", "DEV", "U6", "P6"))
	if n := pool.InvalidatePrincipal("U6"); n != 1 {
		t.Fatalf("expected 1 principal eviction, got %d", n)
	}
	if err := pool.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := pool.AcquireRead(spec("p7", "DEV", "U7", "P7")); !errors.Is(err, ErrPoolClosed) {
		t.Fatalf("expected ErrPoolClosed, got %v", err)
	}
}

func TestClientPoolConcurrentStressRace(t *testing.T) {
	t.Parallel()
	pool := NewClientPool(WithMaxEntries(4), WithMaxEntriesPerPrincipal(2))
	defer pool.Close()
	var wg sync.WaitGroup
	for i := range 8 {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			sp := ClientSpec{ProfileID: "p", Principal: "U" + string(rune('0'+id%3)), BaseURL: "http://127.0.0.1:8080", System: "DEV", Env: "DEV", User: "U" + string(rune('0'+id%3)), Password: "pw"}
			for range 15 {
				_ = pool.WithRead(context.Background(), sp, func(*Workflow) error { return nil })
				if id%2 == 0 {
					pool.InvalidatePrincipal(sp.Principal)
				}
			}
		}(i)
	}
	wg.Wait()
	if st := pool.Stats(); st.ActiveLeases != 0 {
		t.Fatalf("leaked active leases: %+v", st)
	}
}

func TestWorkflowCacheInvalidationAndCatalogCacheGenerationRace(t *testing.T) {
	t.Parallel()
	// WorkflowCache CTS + buffer check invalidation on write
	f := newFakeSAP()
	var e070Calls, checkCalls atomic.Int32
	src := []string{"REPORT z_cache.", "WRITE 'v1'."}
	f.sources["REPORT/Z_CACHE"] = src
	origOnReq := f.onReq
	f.onReq = func(w http.ResponseWriter, r *http.Request, body Object) bool {
		if r.URL.Path == "/api/ide/tables/E070/data" {
			e070Calls.Add(1)
		}
		if strings.HasPrefix(r.URL.Path, "/api/ide/check/") {
			checkCalls.Add(1)
		}
		return origOnReq != nil && origOnReq(w, r, body)
	}
	wf, _ := newTestWF(t, f, true)
	if _, err := wf.WorkbenchTasks(context.Background(), testTransport); err != nil {
		t.Fatal(err)
	}
	if _, err := wf.WorkbenchTasks(context.Background(), testTransport); err != nil {
		t.Fatal(err)
	}
	if e070Calls.Load() != 1 {
		t.Fatalf("expected cached E070 call, got %d", e070Calls.Load())
	}
	s := "REPORT z_cache.\nWRITE 'v2'."
	if _, err := wf.CheckSource(context.Background(), Target{Type: "REPORT", Name: "Z_CACHE"}, &s); err != nil {
		t.Fatal(err)
	}
	if _, err := wf.CheckSource(context.Background(), Target{Type: "REPORT", Name: "Z_CACHE"}, &s); err != nil {
		t.Fatal(err)
	}
	if checkCalls.Load() != 1 {
		t.Fatalf("expected cached buffer check, got %d", checkCalls.Load())
	}
	wf.Cache().InvalidateObject(testSystem, Target{Type: "REPORT", Name: "Z_CACHE"})
	wf.Cache().InvalidateCTS(testTransport)
	if _, err := wf.WorkbenchTasks(context.Background(), testTransport); err != nil {
		t.Fatal(err)
	}
	if e070Calls.Load() != 2 {
		t.Fatalf("expected E070 refresh after invalidate, got %d", e070Calls.Load())
	}

	// CatalogCache monotonic generation discards stale in-flight fetch on Clear()
	started := make(chan struct{})
	unblock := make(chan struct{})
	var reqNum atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := reqNum.Add(1)
		if n == 1 {
			close(started)
			<-unblock
			writeJSON(w, 200, []CatalogSystem{{ID: "STALE", Client: "100", Label: "Stale"}})
			return
		}
		writeJSON(w, 200, []CatalogSystem{{ID: "FRESH", Client: "200", Label: "Fresh"}})
	}))
	defer srv.Close()
	cc := NewCatalogCache()
	gen0 := cc.Generation()
	done := make(chan []CatalogSystem, 1)
	go func() {
		sys, _ := cc.Lookup(context.Background(), srv.URL, false)
		done <- sys
	}()
	<-started
	cc.Clear(srv.URL)
	if cc.Generation() <= gen0 {
		t.Fatal("expected monotonic generation increment")
	}
	close(unblock)
	<-done
	fresh, err := cc.Lookup(context.Background(), srv.URL, false)
	if err != nil || len(fresh) != 1 || fresh[0].ID != "FRESH" {
		t.Fatalf("stale in-flight fetch poisoned cache: got %+v err=%v", fresh, err)
	}
}
