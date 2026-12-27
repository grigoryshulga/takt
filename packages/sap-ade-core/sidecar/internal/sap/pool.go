package sap

import (
	"cmp"
	clist "container/list"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	defaultPoolMaxEntries = 16
	defaultPoolMaxIdle    = 5 * time.Minute
	defaultPoolMaxAge     = 15 * time.Minute
	defaultClientTimeout  = 120 * time.Second
)

var ErrPoolClosed = errors.New("SAP client pool is closed")

type (
	ClientSpec struct {
		ProfileID, Principal, BaseURL, System, Client, Env, User, Password string
		Timeout, ReadbackRetryDelay, Retry503BaseDelay                     time.Duration
		AllowedNamespaces                                                  map[string]bool
	}
	PoolStats struct {
		Entries, ActiveLeases, SharedCaches int
		EvictedTotal, ClosedTotal           uint64
	}
	PoolOption func(*ClientPool)
	poolEntry  struct {
		key, profileID, env, baseURL, system, client      string
		principalDigest, userDigest, credDigest, cacheKey string
		writeEnabled, evicted, closed                     bool
		api                                               *API
		workflow                                          *Workflow
		createdAt, lastUsedAt                             time.Time
		inUse                                             int
	}
	evictedEntry struct {
		entry    *poolEntry
		finalize bool
	}
	ClientPool struct {
		maxEntries, maxPerPrincipal int
		maxIdle, maxAge             time.Duration
		now                         func() time.Time
		onClose                     func(*API)
		mu                          sync.Mutex
		closed                      bool
		hmacKey                     [32]byte
		lru                         *clist.List
		entries                     map[string]*clist.Element
		sharedCaches                map[string]*WorkflowCache
		cacheRefs                   map[string]int
		activeLeases                int
		evictedTotal, closedTotal   uint64
	}
)

func WithMaxEntries(n int) PoolOption {
	return func(p *ClientPool) { p.maxEntries = cmp.Or(max(0, n), p.maxEntries) }
}
func WithMaxEntriesPerPrincipal(n int) PoolOption {
	return func(p *ClientPool) { p.maxPerPrincipal = cmp.Or(max(0, n), p.maxPerPrincipal) }
}
func WithMaxIdle(d time.Duration) PoolOption {
	return func(p *ClientPool) { p.maxIdle = cmp.Or(max(0, d), p.maxIdle) }
}
func WithMaxAge(d time.Duration) PoolOption {
	return func(p *ClientPool) { p.maxAge = cmp.Or(max(0, d), p.maxAge) }
}
func WithNow(fn func() time.Time) PoolOption { return func(p *ClientPool) { p.now = defaultNow(fn) } }
func withOnClose(fn func(*API)) PoolOption   { return func(p *ClientPool) { p.onClose = fn } }

func NewClientPool(opts ...PoolOption) *ClientPool {
	p := &ClientPool{maxEntries: defaultPoolMaxEntries, maxIdle: defaultPoolMaxIdle, maxAge: defaultPoolMaxAge, now: time.Now, lru: clist.New(), entries: map[string]*clist.Element{}, sharedCaches: map[string]*WorkflowCache{}, cacheRefs: map[string]int{}}
	if _, err := rand.Read(p.hmacKey[:]); err != nil {
		panic(fmt.Sprintf("sap.NewClientPool: failed to generate HMAC key: %v", err))
	}
	for _, opt := range opts {
		if opt != nil {
			opt(p)
		}
	}
	return p
}

func (p *ClientPool) AcquireRead(spec ClientSpec) (*Workflow, error) {
	wf, _, err := p.acquire(spec, false, false)
	return wf, err
}
func (p *ClientPool) AcquireReadLease(spec ClientSpec) (*Workflow, func(), error) {
	return p.acquire(spec, false, true)
}
func (p *ClientPool) AcquireWrite(spec ClientSpec) (*Workflow, error) {
	wf, _, err := p.acquireWrite(spec, false)
	return wf, err
}
func (p *ClientPool) AcquireWriteLease(spec ClientSpec) (*Workflow, func(), error) {
	return p.acquireWrite(spec, true)
}
func (p *ClientPool) WithRead(ctx context.Context, s ClientSpec, fn func(*Workflow) error) error {
	return p.withLeased(ctx, func() (*Workflow, func(), error) { return p.AcquireReadLease(s) }, fn)
}
func (p *ClientPool) WithWrite(ctx context.Context, s ClientSpec, fn func(*Workflow) error) error {
	return p.withLeased(ctx, func() (*Workflow, func(), error) { return p.AcquireWriteLease(s) }, fn)
}
func (p *ClientPool) acquireWrite(spec ClientSpec, lease bool) (*Workflow, func(), error) {
	switch env := upperTrim(spec.Env); env {
	case "DEV", "SAND":
		return p.acquire(spec, true, lease)
	case "DEV_DATA", "TEST", "QAS", "PRD", "PROD":
		return nil, nil, fmt.Errorf("write sessions are physically forbidden on %s [LANDSCAPE_WRITE_FORBIDDEN]", env)
	default:
		return nil, nil, fmt.Errorf("write sessions require confirmed DEV or SAND environment, got %q [LANDSCAPE_ENV_UNKNOWN]", env)
	}
}
func (p *ClientPool) withLeased(ctx context.Context, acquire func() (*Workflow, func(), error), fn func(*Workflow) error) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	wf, release, err := acquire()
	if err != nil {
		return err
	}
	defer release()
	return fn(wf)
}

func (p *ClientPool) acquire(spec ClientSpec, writeEnabled, lease bool) (*Workflow, func(), error) {
	if p == nil {
		return nil, nil, ErrPoolClosed
	}
	profileID, env, baseURL, system, client, userNorm := strings.TrimSpace(spec.ProfileID), upperTrim(spec.Env), normalizePoolBaseURL(spec.BaseURL), strings.TrimSpace(spec.System), strings.TrimSpace(spec.Client), upperTrim(spec.User)
	if baseURL == "" || system == "" || userNorm == "" || spec.Password == "" {
		return nil, nil, errors.New("SAP BaseURL, System and credentials are required")
	}
	principalNorm, timeout := cmp.Or(upperTrim(spec.Principal), userNorm), cmp.Or(max(0, spec.Timeout), defaultClientTimeout)
	namespaces, nsList := cloneAndSortNamespaces(spec.AllowedNamespaces)
	var evicted []evictedEntry
	var release func()
	p.mu.Lock()
	if p.closed {
		p.mu.Unlock()
		return nil, nil, ErrPoolClosed
	}
	now := p.now()
	evicted = append(evicted, p.removeMatchingLocked(func(e *poolEntry) bool { return p.isExpired(e, now) })...)
	principalDigest, userDigest, credDigest := p.hmacHex("principal-v1", principalNorm), p.hmacHex("user-v1", userNorm), p.hmacHex("cred-v1", spec.User, spec.Password)
	evicted = append(evicted, p.removeMatchingLocked(func(e *poolEntry) bool {
		return e.profileID == profileID && e.env == env && e.baseURL == baseURL && e.system == system && e.client == client && e.principalDigest == principalDigest && e.userDigest == userDigest && e.credDigest != credDigest
	})...)
	entryKey := p.hmacHex("entry-v2", profileID, env, baseURL, system, client, principalDigest, userDigest, credDigest, strconv.FormatBool(writeEnabled), strconv.FormatInt(timeout.Milliseconds(), 10), strings.Join(nsList, ","))
	if elem, ok := p.entries[entryKey]; ok {
		entry := elem.Value.(*poolEntry)
		entry.lastUsedAt = now
		p.lru.MoveToFront(elem)
		if lease {
			entry.inUse, p.activeLeases, release = entry.inUse+1, p.activeLeases+1, p.makeRelease(entry)
		}
		p.mu.Unlock()
		p.closeEvictedEntries(evicted)
		return entry.workflow, release, nil
	}
	api := NewAPI(Config{BaseURL: baseURL, System: system, User: spec.User, Password: spec.Password, WriteEnabled: writeEnabled, Timeout: timeout, AllowedNamespaces: namespaces, ReadbackRetryDelay: spec.ReadbackRetryDelay, Retry503BaseDelay: spec.Retry503BaseDelay})
	wf := NewWorkflow(api)
	cacheKey := p.hmacHex("cache-v2", profileID, env, baseURL, system, client, principalDigest, userDigest, credDigest)
	if p.sharedCaches[cacheKey] == nil {
		sc := NewWorkflowCache()
		sc.SetNow(p.now)
		p.sharedCaches[cacheKey] = sc
	}
	p.cacheRefs[cacheKey]++
	wf.cache = p.sharedCaches[cacheKey]
	entry := &poolEntry{entryKey, profileID, env, baseURL, system, client, principalDigest, userDigest, credDigest, cacheKey, writeEnabled, false, false, api, wf, now, now, 0}
	if lease {
		entry.inUse, p.activeLeases, release = 1, p.activeLeases+1, p.makeRelease(entry)
	}
	newElem := p.lru.PushFront(entry)
	p.entries[entryKey] = newElem
	evictToLimit := func(limit int, match func(*poolEntry) bool) {
		for {
			cnt := 0
			var victim, fallback *clist.Element
			for elem := p.lru.Back(); elem != nil; elem = elem.Prev() {
				e := elem.Value.(*poolEntry)
				if match != nil && !match(e) {
					continue
				}
				cnt++
				if elem != newElem {
					if e.inUse == 0 && victim == nil {
						victim = elem
					} else if fallback == nil {
						fallback = elem
					}
				}
			}
			if cnt <= limit || cmp.Or(victim, fallback) == nil {
				break
			}
			evicted = append(evicted, p.removeElementLocked(cmp.Or(victim, fallback)))
		}
	}
	if p.maxPerPrincipal > 0 {
		evictToLimit(p.maxPerPrincipal, func(e *poolEntry) bool { return e.principalDigest == principalDigest })
	}
	evictToLimit(p.maxEntries, nil)
	p.mu.Unlock()
	p.closeEvictedEntries(evicted)
	return wf, release, nil
}

func (p *ClientPool) isExpired(e *poolEntry, now time.Time) bool {
	return (e.inUse == 0 && now.Sub(e.lastUsedAt) >= p.maxIdle) || now.Sub(e.createdAt) >= p.maxAge
}
func (p *ClientPool) InvalidateRoute(baseURL, system, client string) {
	b, s, cl := normalizePoolBaseURL(baseURL), strings.TrimSpace(system), strings.TrimSpace(client)
	p.evictMatching(func(e *poolEntry) bool { return e.baseURL == b && e.system == s && e.client == cl })
}
func (p *ClientPool) InvalidateUnprofiledRoute(baseURL, system, client string) int {
	b, s, cl := normalizePoolBaseURL(baseURL), strings.TrimSpace(system), strings.TrimSpace(client)
	return p.evictMatching(func(e *poolEntry) bool { return e.profileID == "" && e.baseURL == b && e.system == s && e.client == cl })
}
func (p *ClientPool) InvalidateProfile(profileID string) int {
	if id := strings.TrimSpace(profileID); id != "" {
		return p.evictMatching(func(e *poolEntry) bool { return e.profileID == id })
	}
	return 0
}
func (p *ClientPool) InvalidateProfileEnv(profileID, env string) int {
	if id, ne := strings.TrimSpace(profileID), upperTrim(env); id != "" && ne != "" {
		return p.evictMatching(func(e *poolEntry) bool { return e.profileID == id && e.env == ne })
	}
	return 0
}
func (p *ClientPool) InvalidatePrincipal(principal string) int {
	if norm := upperTrim(principal); p != nil && norm != "" {
		return p.evictMatching(func(e *poolEntry) bool {
			return e.principalDigest == p.hmacHex("principal-v1", norm) || e.userDigest == p.hmacHex("user-v1", norm)
		})
	}
	return 0
}
func (p *ClientPool) EvictExpired() int {
	if p == nil {
		return 0
	}
	now := p.now()
	return p.evictMatching(func(e *poolEntry) bool { return p.isExpired(e, now) })
}
func (p *ClientPool) evictMatching(match func(*poolEntry) bool) int {
	if p == nil {
		return 0
	}
	p.mu.Lock()
	if p.closed {
		p.mu.Unlock()
		return 0
	}
	evicted := p.removeMatchingLocked(match)
	p.mu.Unlock()
	p.closeEvictedEntries(evicted)
	return len(evicted)
}
func (p *ClientPool) removeMatchingLocked(match func(*poolEntry) bool) (evicted []evictedEntry) {
	for elem := p.lru.Front(); elem != nil; {
		next := elem.Next()
		if match(elem.Value.(*poolEntry)) {
			evicted = append(evicted, p.removeElementLocked(elem))
		}
		elem = next
	}
	return
}
func (p *ClientPool) Len() int {
	if p == nil {
		return 0
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	return len(p.entries)
}
func (p *ClientPool) Stats() PoolStats {
	if p == nil {
		return PoolStats{}
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	return PoolStats{len(p.entries), p.activeLeases, len(p.sharedCaches), p.evictedTotal, p.closedTotal}
}
func (p *ClientPool) Close() error {
	if p == nil {
		return nil
	}
	p.mu.Lock()
	if p.closed {
		p.mu.Unlock()
		return nil
	}
	p.closed = true
	evicted := p.removeMatchingLocked(func(*poolEntry) bool { return true })
	for _, sc := range p.sharedCaches {
		sc.Clear()
	}
	clear(p.sharedCaches)
	clear(p.cacheRefs)
	clear(p.hmacKey[:])
	p.mu.Unlock()
	p.closeEvictedEntries(evicted)
	return nil
}
func (p *ClientPool) removeElementLocked(elem *clist.Element) evictedEntry {
	entry := elem.Value.(*poolEntry)
	p.lru.Remove(elem)
	delete(p.entries, entry.key)
	entry.evicted = true
	p.evictedTotal++
	if entry.cacheKey != "" {
		if refs := p.cacheRefs[entry.cacheKey]; refs <= 1 {
			delete(p.cacheRefs, entry.cacheKey)
			if sc, ok := p.sharedCaches[entry.cacheKey]; ok {
				sc.Clear()
				delete(p.sharedCaches, entry.cacheKey)
			}
		} else {
			p.cacheRefs[entry.cacheKey] = refs - 1
		}
	}
	finalize := entry.inUse == 0 && !entry.closed
	if finalize {
		entry.closed = true
		p.closedTotal++
	}
	return evictedEntry{entry, finalize}
}
func (p *ClientPool) makeRelease(entry *poolEntry) func() {
	var once sync.Once
	return func() {
		once.Do(func() {
			p.mu.Lock()
			entry.inUse, p.activeLeases = max(0, entry.inUse-1), max(0, p.activeLeases-1)
			if !entry.evicted && !p.closed {
				entry.lastUsedAt = p.now()
			}
			finalize := entry.evicted && entry.inUse == 0 && !entry.closed
			if finalize {
				entry.closed = true
				p.closedTotal++
			}
			p.mu.Unlock()
			if finalize {
				p.closeEntry(entry, true)
			}
		})
	}
}
func (p *ClientPool) closeEvictedEntries(evicted []evictedEntry) {
	for _, ev := range evicted {
		p.closeEntry(ev.entry, ev.finalize)
	}
}
func (p *ClientPool) closeEntry(entry *poolEntry, finalize bool) {
	if entry == nil || entry.api == nil {
		return
	}
	entry.api.Close()
	entry.api.invalidateBridgeStatus(context.Background())
	if finalize && p.onClose != nil {
		p.onClose(entry.api)
	}
}
func (p *ClientPool) hmacHex(parts ...string) string {
	mac := hmac.New(sha256.New, p.hmacKey[:])
	var lenBuf [8]byte
	for _, part := range parts {
		binary.BigEndian.PutUint64(lenBuf[:], uint64(len(part)))
		mac.Write(lenBuf[:])
		mac.Write([]byte(part))
	}
	return hex.EncodeToString(mac.Sum(nil))
}
func normalizePoolBaseURL(raw string) string { return strings.TrimRight(strings.TrimSpace(raw), "/") }
func cloneAndSortNamespaces(in map[string]bool) (map[string]bool, []string) {
	out, keys := make(map[string]bool, len(in)), make([]string, 0, len(in))
	for k, v := range in {
		if up := upperTrim(k); v && up != "" && !out[up] {
			out[up], keys = true, append(keys, up)
		}
	}
	sort.Strings(keys)
	return out, keys
}
