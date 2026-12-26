package views

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"
	"testing"
)

func TestPackageCacheSingleFlightTTLAndStale(t *testing.T) {
	ctx := context.Background()
	var now atomic.Int64
	now.Store(1000)
	c := NewPackageCache(PackageCacheOptions[string]{TTLMs: 500, RetryMs: 200, Now: now.Load})

	started, release := make(chan struct{}), make(chan struct{})
	var calls atomic.Int32
	var wg sync.WaitGroup
	results := make([]string, 2)
	for i := range 2 {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			v, err := c.Refresh(ctx, "ws", "TR1", func(context.Context) (string, error) {
				if calls.Add(1) == 1 {
					close(started)
				}
				<-release
				return "v1", nil
			}, false)
			if err != nil {
				t.Errorf("Refresh[%d]: %v", idx, err)
				return
			}
			results[idx] = v.Data
		}(i)
	}
	<-started
	close(release)
	wg.Wait()
	if calls.Load() != 1 || results[0] != "v1" || results[1] != "v1" {
		t.Fatalf("expected singleflight calls=1, got calls=%d results=%v", calls.Load(), results)
	}

	v, err := c.Refresh(ctx, "ws", "TR1", func(context.Context) (string, error) {
		return "", errors.New("should not run")
	}, false)
	if err != nil || !v.Fresh || v.Data != "v1" {
		t.Fatalf("expected fresh hit, got %+v err=%v", v, err)
	}

	c.MarkStale("ws", "TR1")
	v, err = c.Refresh(ctx, "ws", "TR1", func(context.Context) (string, error) { return "v2", nil }, false)
	if err != nil || v.Data != "v2" {
		t.Fatalf("expected v2 after MarkStale, got %+v err=%v", v, err)
	}
	if r := c.Read("ws", "TR1"); r == nil || !r.HasData || r.Data != "v2" {
		t.Fatalf("expected Read v2, got %+v", r)
	}
}
