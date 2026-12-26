package store

import (
	"cmp"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"strings"
	"sync/atomic"
)

var (
	ErrNilStore    = errors.New("kv store is nil")
	ErrNilTxFunc   = errors.New("transaction callback is nil")
	ErrTxDone      = errors.New("transaction has already been committed or rolled back")
	ErrStoreClosed = errors.New("store is closed")
	ErrReadOnlyTx  = errors.New("transaction is read-only")
	errNilKVTx     = errors.New("kv tx is nil")
	errEmptyKey    = errors.New("storage key must not be empty")
)

type KVTx interface {
	Get(key string) (json.RawMessage, bool, error)
	Set(key string, value json.RawMessage) error
	Delete(key string) (bool, error)
	Keys() ([]string, error)
}
type TransactionalKVStore interface {
	RunInTx(ctx context.Context, fn func(tx KVTx) error) error
}
type ReadTransactionalKVStore interface {
	RunReadTx(ctx context.Context, fn func(tx KVTx) error) error
}
type PreflightReadTransactionalKVStore interface {
	RunReadTxWithPreflight(ctx context.Context, getKeys []string, fn func(tx KVTx) error) error
}
type SQLTxCarrier interface{ SQLTx() *sql.Tx }
type SQLiteProvider interface{ SQLiteStore() *SQLiteStore }
type kvCore interface {
	Get(context.Context, string) (json.RawMessage, bool, error)
	Set(context.Context, string, json.RawMessage) error
	Delete(context.Context, string) (bool, error)
	Keys(context.Context) ([]string, error)
}

func SQLTxFromKVTx(tx KVTx) *sql.Tx {
	if c, ok := tx.(SQLTxCarrier); ok && tx != nil {
		return c.SQLTx()
	}
	return nil
}
func SQLiteStoreFromKV(kv KVStore) *SQLiteStore {
	if p, ok := kv.(SQLiteProvider); ok && kv != nil {
		return p.SQLiteStore()
	}
	return nil
}
func validateTxArgs(ctx context.Context, kv KVStore, fn func(KVTx) error) (context.Context, error) {
	if kv == nil {
		return nil, ErrNilStore
	}
	if fn == nil {
		return nil, ErrNilTxFunc
	}
	return normalizeCtx(ctx), nil
}
func RunInTx(ctx context.Context, kv KVStore, fn func(KVTx) error) error {
	ctx, err := validateTxArgs(ctx, kv, fn)
	if err != nil {
		return err
	}
	if txs, ok := kv.(TransactionalKVStore); ok {
		return txs.RunInTx(ctx, fn)
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	return runUndoTx(ctx, kv, fn)
}
func RunReadTx(ctx context.Context, kv KVStore, getKeys []string, fn func(KVTx) error) error {
	ctx, err := validateTxArgs(ctx, kv, fn)
	if err != nil {
		return err
	}
	if pre, ok := kv.(PreflightReadTransactionalKVStore); ok {
		return pre.RunReadTxWithPreflight(ctx, getKeys, fn)
	}
	if rtx, ok := kv.(ReadTransactionalKVStore); ok {
		return rtx.RunReadTx(ctx, fn)
	}
	return RunInTx(ctx, kv, fn)
}
func GetJSON(tx KVTx, key string, dst any) (bool, error) {
	if tx == nil {
		return false, errNilKVTx
	}
	raw, ok, err := tx.Get(key)
	if err != nil || !ok {
		return false, err
	}
	err = json.Unmarshal(raw, dst)
	return err == nil, err
}
func SetJSON(tx KVTx, key string, value any) error {
	if tx == nil {
		return errNilKVTx
	}
	if key == "" {
		return errEmptyKey
	}
	raw, err := json.Marshal(value)
	if err != nil {
		return err
	}
	return tx.Set(key, raw)
}
func KeysWithPrefix(tx KVTx, prefix string) ([]string, error) {
	if tx == nil {
		return nil, errNilKVTx
	}
	keys, err := tx.Keys()
	if err != nil {
		return nil, err
	}
	out := []string{}
	for _, k := range keys {
		if strings.HasPrefix(k, prefix) {
			out = append(out, k)
		}
	}
	return out, nil
}

type undoEntry struct {
	existed bool
	value   json.RawMessage
}
type undoKVTx struct {
	ctx  context.Context
	kv   kvCore
	undo map[string]undoEntry
	done atomic.Bool
}

func runUndoTx(ctx context.Context, kv kvCore, fn func(KVTx) error) error {
	tx, committed := &undoKVTx{ctx: ctx, kv: kv, undo: map[string]undoEntry{}}, false
	defer func() {
		tx.done.Store(true)
		if !committed {
			rb := context.Background()
			for k, e := range tx.undo {
				if e.existed {
					_ = kv.Set(rb, k, e.value)
				} else {
					_, _ = kv.Delete(rb, k)
				}
			}
		}
	}()
	if err := cmp.Or(fn(tx), ctx.Err()); err != nil {
		return err
	}
	committed = true
	return nil
}
func (t *undoKVTx) check() error {
	if t.done.Load() {
		return ErrTxDone
	}
	return t.ctx.Err()
}
func (t *undoKVTx) prepWrite(key string) error {
	if err := t.check(); err != nil {
		return err
	}
	if _, ok := t.undo[key]; ok {
		return nil
	}
	prev, found, err := t.kv.Get(t.ctx, key)
	if err == nil {
		t.undo[key] = undoEntry{existed: found, value: prev}
	}
	return err
}
func (t *undoKVTx) Get(key string) (json.RawMessage, bool, error) {
	if err := t.check(); err != nil {
		return nil, false, err
	}
	return t.kv.Get(t.ctx, key)
}
func (t *undoKVTx) Set(key string, value json.RawMessage) error {
	if key == "" {
		return cmp.Or(t.check(), errEmptyKey)
	}
	if err := t.prepWrite(key); err != nil {
		return err
	}
	return t.kv.Set(t.ctx, key, value)
}
func (t *undoKVTx) Delete(key string) (bool, error) {
	if err := t.prepWrite(key); err != nil {
		return false, err
	}
	return t.kv.Delete(t.ctx, key)
}
func (t *undoKVTx) Keys() ([]string, error) {
	if err := t.check(); err != nil {
		return nil, err
	}
	return t.kv.Keys(t.ctx)
}
