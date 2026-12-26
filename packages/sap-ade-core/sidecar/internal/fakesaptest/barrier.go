package fakesaptest

import (
	"context"
	"sync"
	"testing"
	"time"
)

// Barrier is a deterministic, race-safe synchronization gate for concurrency tests.
type Barrier struct {
	Entered, Release         chan struct{}
	enteredOnce, releaseOnce sync.Once
}

func NewBarrier() *Barrier {
	return &Barrier{Entered: make(chan struct{}), Release: make(chan struct{})}
}

func (b *Barrier) SignalEntered() {
	if b != nil {
		b.enteredOnce.Do(func() { close(b.Entered) })
	}
}

func (b *Barrier) Allow() {
	if b != nil {
		b.releaseOnce.Do(func() { close(b.Release) })
	}
}

func (b *Barrier) WaitEntered(t testing.TB, timeout time.Duration) {
	t.Helper()
	if b == nil {
		t.Fatal("fakesaptest.Barrier.WaitEntered called on nil barrier")
	}
	if timeout <= 0 {
		timeout = 5 * time.Second
	}
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case <-b.Entered:
	case <-timer.C:
		t.Fatalf("timed out after %s waiting for barrier entry", timeout)
	}
}

func (b *Barrier) WaitRelease(ctx context.Context) error {
	if b == nil {
		return nil
	}
	if ctx == nil {
		ctx = context.Background()
	}
	select {
	case <-b.Release:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}
