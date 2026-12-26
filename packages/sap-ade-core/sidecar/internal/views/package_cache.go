package views

import (
	"context"
	"errors"
	"sync"
	"time"
	"unicode/utf8"
)

var ErrCacheInvalidated = errors.New("Cache entry invalidated")

type PackageCacheOptions[T any] struct {
	TTLMs, RetryMs int64
	Now            func() int64
}
type PackageCacheView[T any] struct {
	Data              T
	HasData           bool
	Failure           string
	UpdatedAt         *int64
	Fresh, RefreshDue bool
}
type cacheTask[T any] struct {
	done    chan struct{}
	cancel  context.CancelFunc
	gen     uint64
	waiters int
	result  *PackageCacheView[T]
	aborted bool
}
type cacheEntry[T any] struct {
	data                T
	hasData, stale      bool
	updatedAt, failedAt *int64
	failure             string
	task                *cacheTask[T]
}
type PackageCache[T any] struct {
	ttlMs, retryMs int64
	now            func() int64
	mu             sync.Mutex
	gen            uint64
	keyGen         map[string]uint64
	entries        map[string]*cacheEntry[T]
}

func NewPackageCache[T any](opts PackageCacheOptions[T]) *PackageCache[T] {
	if opts.Now == nil {
		opts.Now = func() int64 { return time.Now().UnixMilli() }
	}
	ttl, retry := opts.TTLMs, opts.RetryMs
	if ttl <= 0 {
		ttl = 60_000
	}
	if retry <= 0 {
		retry = 15_000
	}
	return &PackageCache[T]{ttlMs: ttl, retryMs: retry, now: opts.Now, keyGen: make(map[string]uint64), entries: make(map[string]*cacheEntry[T])}
}
func (c *PackageCache[T]) entryLocked(key string, create bool) *cacheEntry[T] {
	if c.entries[key] == nil && create {
		c.entries[key] = &cacheEntry[T]{}
	}
	return c.entries[key]
}
func (c *PackageCache[T]) describeLocked(e *cacheEntry[T]) *PackageCacheView[T] {
	if e == nil || (e.updatedAt == nil && e.failedAt == nil) {
		return nil
	}
	now := c.now()
	fresh := !e.stale && e.failedAt == nil && e.updatedAt != nil && (now-*e.updatedAt) < c.ttlMs
	refreshDue := !fresh && (e.failedAt == nil || (now-*e.failedAt) >= c.retryMs)
	var up *int64
	if e.updatedAt != nil {
		v := *e.updatedAt
		up = &v
	}
	return &PackageCacheView[T]{e.data, e.hasData, e.failure, up, fresh, refreshDue}
}
func (c *PackageCache[T]) Read(wsID, num string) *PackageCacheView[T] {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.describeLocked(c.entryLocked(wsID+"\x00"+num, false))
}
func (c *PackageCache[T]) MarkStale(wsID, num string) {
	key := wsID + "\x00" + num
	c.mu.Lock()
	c.gen++
	c.keyGen[key] = c.gen
	e := c.entryLocked(key, false)
	if e == nil {
		c.mu.Unlock()
		return
	}
	task := e.task
	e.task, e.stale, e.failedAt, e.failure = nil, true, nil, ""
	c.mu.Unlock()
	if task != nil {
		task.cancel()
	}
}
func (c *PackageCache[T]) Refresh(ctx context.Context, wsID, num string, load func(context.Context) (T, error), force bool) (*PackageCacheView[T], error) {
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	key := wsID + "\x00" + num
	c.mu.Lock()
	startGen, e := c.keyGen[key], c.entryLocked(key, true)
	if ex := c.describeLocked(e); !force && ex != nil && !ex.RefreshDue {
		c.mu.Unlock()
		return ex, nil
	}
	if e.task == nil {
		taskCtx, cancel := context.WithCancel(context.WithoutCancel(ctx))
		t := &cacheTask[T]{done: make(chan struct{}), cancel: cancel, gen: startGen}
		e.task = t
		go func() {
			defer close(t.done)
			defer func() {
				c.mu.Lock()
				if e.task == t {
					e.task = nil
				}
				c.mu.Unlock()
			}()
			data, err := load(taskCtx)
			if taskCtx.Err() != nil {
				t.aborted = true
				return
			}
			c.mu.Lock()
			defer c.mu.Unlock()
			if e.task != t || c.keyGen[key] != t.gen {
				t.aborted = true
				return
			}
			ts := c.now()
			if err != nil {
				msg := firstNonEmptyStr(err.Error(), "Операция SAP не выполнена.")
				if utf8.RuneCountInString(msg) > 240 {
					msg = string([]rune(msg)[:240])
				}
				e.failure, e.failedAt = msg, &ts
				t.result = c.describeLocked(e)
				return
			}
			e.data, e.hasData, e.updatedAt, e.stale, e.failure, e.failedAt = data, true, &ts, false, "", nil
			t.result = c.describeLocked(e)
		}()
	}
	t := e.task
	t.waiters++
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		t.waiters--
		shouldCancel := t.waiters == 0 && e.task == t
		if shouldCancel {
			e.task = nil
		}
		c.mu.Unlock()
		if shouldCancel {
			t.cancel()
		}
	}()
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-t.done:
		if t.aborted {
			return nil, ErrCacheInvalidated
		}
		return t.result, nil
	}
}
