package fakesaptest

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"sync/atomic"

	"sap-ade-sidecar/internal/store"
)

var errNilBaseKV = errors.New("base kv store is nil")

type FaultPoint struct {
	Operation, KeyPrefix string
	NthCall, hits        int
	Err                  error
	Panic                any
	Barrier              *Barrier
}

type FaultKVStore struct {
	base   store.KVStore
	mu     sync.Mutex
	faults []*FaultPoint
	counts map[string]int
}

var (
	_ store.KVStore                           = (*FaultKVStore)(nil)
	_ store.TransactionalKVStore              = (*FaultKVStore)(nil)
	_ store.ReadTransactionalKVStore          = (*FaultKVStore)(nil)
	_ store.PreflightReadTransactionalKVStore = (*FaultKVStore)(nil)
	_ store.SQLiteProvider                    = (*FaultKVStore)(nil)
	_ store.SQLTxCarrier                      = (*faultKVTx)(nil)
)

func NewFaultKVStore(base store.KVStore) *FaultKVStore {
	return &FaultKVStore{base: base, counts: map[string]int{}}
}

func (f *FaultKVStore) Base() store.KVStore { return f.base }
func (f *FaultKVStore) ClearFaults()        { f.mu.Lock(); f.faults = nil; f.mu.Unlock() }

func (f *FaultKVStore) SQLiteStore() *store.SQLiteStore {
	if f == nil || f.base == nil {
		return nil
	}
	return store.SQLiteStoreFromKV(f.base)
}

func (f *FaultKVStore) AddFault(fp FaultPoint) {
	f.mu.Lock()
	fp.hits = 0
	f.faults = append(f.faults, &fp)
	f.mu.Unlock()
}

func (f *FaultKVStore) CallCount(op string) int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return f.counts[lower(op)]
}

func (f *FaultKVStore) matchFault(ctx context.Context, op, key string) error {
	if ctx == nil {
		ctx = context.Background()
	}
	opKey := lower(op)
	type firedFault struct {
		err      error
		panicVal any
		barrier  *Barrier
	}
	f.mu.Lock()
	f.counts[opKey]++
	var fired []firedFault
	for _, fp := range f.faults {
		if fpOp := lower(fp.Operation); fpOp != "" && fpOp != opKey {
			continue
		}
		if fp.KeyPrefix != "" && (opKey == "keys" || opKey == "runintx" || opKey == "commit" || !strings.HasPrefix(key, fp.KeyPrefix)) {
			continue
		}
		fp.hits++
		if fp.hits == max(fp.NthCall, 1) {
			fired = append(fired, firedFault{fp.Err, fp.Panic, fp.Barrier})
		}
	}
	f.mu.Unlock()

	var firstErr error
	for _, ff := range fired {
		if ff.barrier != nil {
			ff.barrier.SignalEntered()
			if err := ff.barrier.WaitRelease(ctx); err != nil {
				return err
			}
		}
		if ff.panicVal != nil {
			panic(ff.panicVal)
		}
		if firstErr == nil {
			firstErr = ff.err
		}
	}
	return firstErr
}

func (f *FaultKVStore) prep(ctx context.Context, op, key string) error {
	if err := f.matchFault(ctx, op, key); err != nil {
		return err
	}
	if f.base == nil {
		return errNilBaseKV
	}
	return nil
}

func kvCall[T any](f *FaultKVStore, ctx context.Context, op, key string, fn func() (T, error)) (T, error) {
	if err := f.prep(ctx, op, key); err != nil {
		var zero T
		return zero, err
	}
	return fn()
}

func kvErr(f *FaultKVStore, ctx context.Context, op, key string, fn func() error) error {
	if err := f.prep(ctx, op, key); err != nil {
		return err
	}
	return fn()
}

func (f *FaultKVStore) Get(ctx context.Context, key string) (json.RawMessage, bool, error) {
	if err := f.prep(ctx, "Get", key); err != nil {
		return nil, false, err
	}
	return f.base.Get(ctx, key)
}
func (f *FaultKVStore) Set(ctx context.Context, key string, value json.RawMessage) error {
	return kvErr(f, ctx, "Set", key, func() error { return f.base.Set(ctx, key, value) })
}
func (f *FaultKVStore) Delete(ctx context.Context, key string) (bool, error) {
	return kvCall(f, ctx, "Delete", key, func() (bool, error) { return f.base.Delete(ctx, key) })
}
func (f *FaultKVStore) Keys(ctx context.Context) ([]string, error) {
	return kvCall(f, ctx, "Keys", "", func() ([]string, error) { return f.base.Keys(ctx) })
}
func (f *FaultKVStore) AppendLine(ctx context.Context, stream, line string) error {
	return kvErr(f, ctx, "AppendLine", stream, func() error { return f.base.AppendLine(ctx, stream, line) })
}
func (f *FaultKVStore) ReadLines(ctx context.Context, stream string, maxLines int) ([]string, error) {
	return kvCall(f, ctx, "ReadLines", stream, func() ([]string, error) { return f.base.ReadLines(ctx, stream, maxLines) })
}
func (f *FaultKVStore) Close() error {
	if f.base == nil {
		return nil
	}
	return f.base.Close()
}

func (f *FaultKVStore) validateTx(fn func(store.KVTx) error) error {
	if f.base == nil {
		return errNilBaseKV
	}
	if fn == nil {
		return store.ErrNilTxFunc
	}
	return nil
}

func (f *FaultKVStore) RunInTx(ctx context.Context, fn func(tx store.KVTx) error) error {
	if f == nil {
		return store.ErrNilStore
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if err := f.matchFault(ctx, "RunInTx", ""); err != nil {
		return err
	}
	if err := f.validateTx(fn); err != nil {
		return err
	}
	return store.RunInTx(ctx, f.base, func(tx store.KVTx) error {
		ftx := &faultKVTx{ctx: ctx, owner: f, tx: tx}
		defer ftx.done.Store(true)
		if err := fn(ftx); err != nil {
			return err
		}
		if err := ctx.Err(); err != nil {
			return err
		}
		return f.matchFault(ctx, "Commit", "")
	})
}

func (f *FaultKVStore) RunReadTx(ctx context.Context, fn func(tx store.KVTx) error) error {
	return f.RunReadTxWithPreflight(ctx, nil, fn)
}

func (f *FaultKVStore) RunReadTxWithPreflight(ctx context.Context, getKeys []string, fn func(tx store.KVTx) error) error {
	if f == nil {
		return store.ErrNilStore
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if err := f.validateTx(fn); err != nil {
		return err
	}
	var preflightGet map[string]int
	if len(getKeys) > 0 {
		preflightGet = make(map[string]int, len(getKeys))
		for _, key := range getKeys {
			if key == "" {
				continue
			}
			if err := f.matchFault(ctx, "Get", key); err != nil {
				return err
			}
			preflightGet[key]++
		}
	}
	return store.RunReadTx(ctx, f.base, nil, func(tx store.KVTx) error {
		ftx := &faultKVTx{ctx: ctx, owner: f, tx: tx, preflightGet: preflightGet}
		defer ftx.done.Store(true)
		if err := fn(ftx); err != nil {
			return err
		}
		return ctx.Err()
	})
}

type faultKVTx struct {
	ctx          context.Context
	owner        *FaultKVStore
	tx           store.KVTx
	preflightGet map[string]int
	done         atomic.Bool
}

func (t *faultKVTx) SQLTx() *sql.Tx {
	if t == nil || t.done.Load() {
		return nil
	}
	return store.SQLTxFromKVTx(t.tx)
}

func (t *faultKVTx) check(op, key string) error {
	if t.done.Load() {
		return store.ErrTxDone
	}
	return t.owner.matchFault(t.ctx, op, key)
}

func (t *faultKVTx) Get(key string) (json.RawMessage, bool, error) {
	if t.done.Load() {
		return nil, false, store.ErrTxDone
	}
	if t.preflightGet != nil && t.preflightGet[key] > 0 {
		t.preflightGet[key]--
	} else if err := t.owner.matchFault(t.ctx, "Get", key); err != nil {
		return nil, false, err
	}
	return t.tx.Get(key)
}

func txCall[T any](t *faultKVTx, op, key string, fn func() (T, error)) (T, error) {
	if err := t.check(op, key); err != nil {
		var zero T
		return zero, err
	}
	return fn()
}
func (t *faultKVTx) Set(key string, value json.RawMessage) error {
	if err := t.check("Set", key); err != nil {
		return err
	}
	return t.tx.Set(key, value)
}
func (t *faultKVTx) Delete(key string) (bool, error) {
	return txCall(t, "Delete", key, func() (bool, error) { return t.tx.Delete(key) })
}
func (t *faultKVTx) Keys() ([]string, error) {
	return txCall(t, "Keys", "", t.tx.Keys)
}
