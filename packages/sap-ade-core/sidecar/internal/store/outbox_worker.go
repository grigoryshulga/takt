package store

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"maps"
	"sync"
	"sync/atomic"
	"time"

	"github.com/google/uuid"
)

func FinalizeContext(parent context.Context, timeout time.Duration) (context.Context, context.CancelFunc) {
	return context.WithTimeout(context.WithoutCancel(normalizeCtx(parent)), timeout)
}
func SafeInvoke(label string, fn func() error) (err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("%s panic: %v", label, r)
		}
	}()
	return fn()
}

type ShutdownGate struct {
	shuttingDown atomic.Bool
	storageMu    sync.RWMutex
	fenced       bool
	wg           sync.WaitGroup
	drainOnce    sync.Once
	drainDone    chan struct{}
}

func (g *ShutdownGate) IsShuttingDown() bool { return g == nil || g.shuttingDown.Load() }
func (g *ShutdownGate) MarkShuttingDown()    { g.shuttingDown.Store(true) }
func (g *ShutdownGate) AddWorker()           { g.wg.Add(1) }
func (g *ShutdownGate) DoneWorker()          { g.wg.Done() }
func (g *ShutdownGate) IsFenced() bool {
	g.storageMu.RLock()
	defer g.storageMu.RUnlock()
	return g.fenced
}
func (g *ShutdownGate) RunStorageOp(fencedErr error, op func() error) error {
	g.storageMu.RLock()
	defer g.storageMu.RUnlock()
	if g.fenced {
		return fencedErr
	}
	return op()
}
func (g *ShutdownGate) DrainDone() <-chan struct{} {
	g.drainOnce.Do(func() { g.drainDone = make(chan struct{}); go func() { g.wg.Wait(); close(g.drainDone) }() })
	return g.drainDone
}
func (g *ShutdownGate) Fence(flush func() error) error {
	g.storageMu.Lock()
	defer g.storageMu.Unlock()
	if g.fenced {
		return nil
	}
	var err error
	if flush != nil {
		err = flush()
	}
	g.fenced = true
	return err
}

const (
	DefaultOutboxLeaseTTL     = 30 * time.Second
	DefaultOutboxPollInterval = 250 * time.Millisecond
	DefaultOutboxBaseBackoff  = 1 * time.Second
	DefaultOutboxMaxBackoff   = 5 * time.Minute
)

type OutboxHandler func(context.Context, OutboxRecord) error
type OutboxDispatcher struct {
	Handlers map[OutboxKind]OutboxHandler
	Fallback OutboxHandler
}

func (d *OutboxDispatcher) Dispatch(ctx context.Context, rec OutboxRecord) error {
	if d == nil {
		return ErrOutboxHandlerMissing
	}
	if h := d.Handlers[rec.Kind]; h != nil {
		return h(ctx, rec)
	}
	if d.Fallback != nil {
		return d.Fallback(ctx, rec)
	}
	return fmt.Errorf("no outbox handler registered for kind %q", rec.Kind)
}

type OutboxDrainResult struct{ Leased, Delivered, Failed, LeaseLost int }
type OutboxWorkerOptions struct {
	Owner                                           string
	Handler                                         OutboxHandler
	Dispatcher                                      *OutboxDispatcher
	Now                                             func() time.Time
	LeaseTTL, PollInterval, BaseBackoff, MaxBackoff time.Duration
	BatchSize                                       int
	Backoff                                         func(int) time.Duration
	OnError                                         func(OutboxRecord, error)
}
type OutboxWorker struct {
	store                                           *OutboxStore
	owner                                           string
	handler                                         OutboxHandler
	now                                             func() time.Time
	leaseTTL, pollInterval, baseBackoff, maxBackoff time.Duration
	batchSize                                       int
	backoffFn                                       func(int) time.Duration
	onError                                         func(OutboxRecord, error)
	notifyCh                                        chan struct{}
}

func NewOutboxWorker(outbox *OutboxStore, opts OutboxWorkerOptions) (*OutboxWorker, error) {
	switch {
	case outbox == nil:
		return nil, ErrNilStore
	case opts.Handler == nil && opts.Dispatcher == nil:
		return nil, ErrOutboxHandlerMissing
	case opts.Handler != nil && opts.Dispatcher != nil:
		return nil, errors.New("outbox worker options cannot set both Handler and Dispatcher")
	case opts.LeaseTTL < 0 || opts.BatchSize < 0 || opts.PollInterval < 0 || opts.BaseBackoff < 0 || opts.MaxBackoff < 0:
		return nil, errors.New("outbox worker durations and batchSize must be >= 0")
	}
	handler := opts.Handler
	if handler == nil {
		handler = (&OutboxDispatcher{maps.Clone(opts.Dispatcher.Handlers), opts.Dispatcher.Fallback}).Dispatch
	}
	owner, err := validateOutboxToken("owner", opts.Owner, 256, true)
	if err != nil {
		return nil, err
	}
	nowFn := opts.Now
	if nowFn == nil {
		nowFn = outbox.now
	}
	if nowFn == nil {
		nowFn = time.Now
	}
	base := cmp.Or(opts.BaseBackoff, DefaultOutboxBaseBackoff)
	return &OutboxWorker{outbox, cmp.Or(owner, "outbox-worker-"+uuid.NewString()), handler, nowFn, cmp.Or(opts.LeaseTTL, DefaultOutboxLeaseTTL), cmp.Or(opts.PollInterval, DefaultOutboxPollInterval), base, max(cmp.Or(opts.MaxBackoff, DefaultOutboxMaxBackoff), base), clampPositive(opts.BatchSize, DefaultOutboxLeaseBatchSize, MaxOutboxLeaseBatchSize), opts.Backoff, opts.OnError, make(chan struct{}, 1)}, nil
}
func (w *OutboxWorker) Owner() string {
	if w == nil {
		return ""
	}
	return w.owner
}
func (w *OutboxWorker) Notify() {
	if w != nil && w.notifyCh != nil {
		select {
		case w.notifyCh <- struct{}{}:
		default:
		}
	}
}
func ComputeOutboxBackoff(failedAttempt int, base, maxBackoff time.Duration) time.Duration {
	if base <= 0 {
		base = DefaultOutboxBaseBackoff
	}
	if maxBackoff <= 0 {
		maxBackoff = DefaultOutboxMaxBackoff
	}
	maxBackoff, delay := max(maxBackoff, base), base
	for i := 1; i < failedAttempt; i++ {
		if delay > maxBackoff/2 {
			return maxBackoff
		}
		delay *= 2
	}
	return min(delay, maxBackoff)
}
func (w *OutboxWorker) DrainOnce(ctx context.Context) (res OutboxDrainResult, err error) {
	if w == nil || w.store == nil {
		return res, ErrNilStore
	}
	if ctx = normalizeCtx(ctx); ctx.Err() != nil {
		return res, ctx.Err()
	}
	batch, err := w.store.LeaseBatch(ctx, w.now().UTC(), w.owner, w.leaseTTL, w.batchSize)
	if err != nil {
		return res, err
	}
	res.Leased = len(batch)
	for _, rec := range batch {
		if ctx.Err() != nil {
			return res, ctx.Err()
		}
		hErr := SafeInvoke("outbox handler", func() error { return w.handler(ctx, rec) })
		if hErr != nil && ctx.Err() != nil && (errors.Is(hErr, context.Canceled) || errors.Is(hErr, context.DeadlineExceeded)) {
			return res, ctx.Err()
		}
		markCtx, cancel := FinalizeContext(ctx, 5*time.Second)
		var mErr error
		if hErr == nil {
			mErr = w.store.MarkDelivered(markCtx, rec.OutboxID, w.owner, w.now().UTC())
		} else {
			delay := ComputeOutboxBackoff(rec.Attempts+1, w.baseBackoff, w.maxBackoff)
			if w.backoffFn != nil {
				delay = max(w.backoffFn(rec.Attempts+1), 0)
			}
			mErr = w.store.MarkAttemptFailed(markCtx, rec.OutboxID, w.owner, hErr.Error(), w.now().UTC(), delay)
		}
		cancel()
		switch {
		case mErr == nil && hErr == nil:
			res.Delivered++
		case mErr == nil:
			res.Failed++
			w.reportError(rec, hErr)
		case errors.Is(mErr, ErrOutboxLeaseLost):
			res.LeaseLost++
			w.reportError(rec, mErr)
		default:
			return res, mErr
		}
	}
	return res, nil
}
func (w *OutboxWorker) Run(ctx context.Context) error {
	if w == nil || w.store == nil {
		return ErrNilStore
	}
	for ctx = normalizeCtx(ctx); ctx.Err() == nil; {
		res, err := w.DrainOnce(ctx)
		if errors.Is(err, ErrStoreClosed) {
			return err
		}
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			w.reportError(OutboxRecord{}, err)
		} else if res.Leased >= w.batchSize && res.Delivered > 0 {
			continue
		}
		t := time.NewTimer(w.pollInterval)
		select {
		case <-ctx.Done():
			t.Stop()
			return nil
		case <-w.notifyCh:
			t.Stop()
		case <-t.C:
		}
	}
	return nil
}
func (w *OutboxWorker) reportError(rec OutboxRecord, err error) {
	if w.onError != nil && err != nil {
		_ = SafeInvoke("onError", func() error { w.onError(rec, err); return nil })
	}
}
