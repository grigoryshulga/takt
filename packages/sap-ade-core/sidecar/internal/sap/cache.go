package sap

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	defaultTransportHeaderTTL         = 10 * time.Second
	defaultWorkbenchTasksTTL          = 10 * time.Second
	defaultBufferCheckTTL             = 30 * time.Second
	defaultLastSourceETagTTL          = 60 * time.Second
	defaultEndpointSupportPositiveTTL = 5 * time.Minute
	defaultEndpointSupportNegativeTTL = 2 * time.Minute
	maxCacheMapEntries                = 256
)

type (
	ctsCacheKey          struct{ system, user, trkorr string }
	bufferCheckCacheKey  struct{ system, user, targetType, targetName, sourceHash, partsHash, targetETag string }
	lastSourceETagKey    struct{ system, targetType, targetName string }
	endpointSupportKey   struct{ baseURL, system, method, template string }
	endpointSupportState int
	ttlEntry[V any]      struct {
		value     V
		expiresAt time.Time
	}
	inflightCall[V any] struct {
		done chan struct{}
		val  V
		err  error
	}
	endpointSupportResult struct {
		state  endpointSupportState
		status int
	}
	WorkflowCache struct {
		mu                                         sync.RWMutex
		now                                        func() time.Time
		transportTTL, workbenchTTL, bufferCheckTTL time.Duration
		transportHeaders, workbenchTasks           map[ctsCacheKey]ttlEntry[Object]
		bufferChecks                               map[bufferCheckCacheKey]ttlEntry[Object]
		lastSourceETags                            map[lastSourceETagKey]ttlEntry[string]
		endpointSupport                            map[endpointSupportKey]ttlEntry[bool]
		inflightMu                                 sync.Mutex
		inflightTransport, inflightWorkbench       map[ctsCacheKey]*inflightCall[Object]
		inflightEndpointSupport                    map[endpointSupportKey]*inflightCall[endpointSupportResult]
	}
)

const (
	endpointSupportUnknown endpointSupportState = iota
	endpointSupportYes
	endpointSupportNo
)

func NewWorkflowCache() *WorkflowCache {
	return &WorkflowCache{
		now: time.Now, transportTTL: defaultTransportHeaderTTL, workbenchTTL: defaultWorkbenchTasksTTL, bufferCheckTTL: defaultBufferCheckTTL,
		transportHeaders: map[ctsCacheKey]ttlEntry[Object]{}, workbenchTasks: map[ctsCacheKey]ttlEntry[Object]{},
		bufferChecks: map[bufferCheckCacheKey]ttlEntry[Object]{}, lastSourceETags: map[lastSourceETagKey]ttlEntry[string]{},
		endpointSupport: map[endpointSupportKey]ttlEntry[bool]{}, inflightTransport: map[ctsCacheKey]*inflightCall[Object]{},
		inflightWorkbench: map[ctsCacheKey]*inflightCall[Object]{}, inflightEndpointSupport: map[endpointSupportKey]*inflightCall[endpointSupportResult]{},
	}
}
func (c *WorkflowCache) nowTime() time.Time {
	if c != nil && c.now != nil {
		return c.now()
	}
	return time.Now()
}
func (c *WorkflowCache) SetNow(fn func() time.Time) {
	if c != nil {
		c.mu.Lock()
		c.now = defaultNow(fn)
		c.mu.Unlock()
	}
}
func ttlGet[K comparable, V any](c *WorkflowCache, m map[K]ttlEntry[V], key K) (V, bool) {
	c.mu.RLock()
	ent, ok := m[key]
	alive := ok && c.nowTime().Before(ent.expiresAt)
	c.mu.RUnlock()
	if !alive {
		var zero V
		return zero, false
	}
	return ent.value, true
}
func ttlSet[K comparable, V any](c *WorkflowCache, m map[K]ttlEntry[V], key K, val V, ttl time.Duration) {
	c.mu.Lock()
	now := c.nowTime()
	if len(m) >= maxCacheMapEntries {
		for k, ent := range m {
			if !now.Before(ent.expiresAt) {
				delete(m, k)
			}
		}
		if len(m) >= maxCacheMapEntries {
			clear(m)
		}
	}
	m[key] = ttlEntry[V]{val, now.Add(ttl)}
	c.mu.Unlock()
}
func isCancelledErr(err error) bool {
	var te *ToolError
	return err != nil && (errors.Is(err, context.Canceled) || (errors.As(err, &te) && te.Code == "CANCELLED"))
}
func doSingleflightCtx[K comparable, V any](ctx context.Context, mu *sync.Mutex, m map[K]*inflightCall[V], key K, fetch func() (V, error)) (V, error) {
	for {
		mu.Lock()
		if call, ok := m[key]; ok {
			mu.Unlock()
			select {
			case <-call.done:
				if ctx.Err() == nil && isCancelledErr(call.err) {
					continue
				}
				return call.val, call.err
			case <-ctx.Done():
				var zero V
				return zero, notCancelled(ctx)
			}
		}
		call := &inflightCall[V]{done: make(chan struct{})}
		m[key] = call
		mu.Unlock()
		call.val, call.err = fetch()
		mu.Lock()
		if m[key] == call {
			delete(m, key)
		}
		mu.Unlock()
		close(call.done)
		return call.val, call.err
	}
}
func ctsKey(s, u, tr string) ctsCacheKey {
	return ctsCacheKey{upperTrim(s), upperTrim(u), upperTrim(tr)}
}
func (c *WorkflowCache) getCTS(m map[ctsCacheKey]ttlEntry[Object], s, u, tr string, clone func(Object) Object) (Object, bool) {
	if key := ctsKey(s, u, tr); c != nil && key.trkorr != "" {
		if val, ok := ttlGet(c, m, key); ok {
			return clone(val), true
		}
	}
	return nil, false
}
func (c *WorkflowCache) setCTS(m map[ctsCacheKey]ttlEntry[Object], s, u, tr string, val Object, ttl, fb time.Duration, clone func(Object) Object) {
	if key := ctsKey(s, u, tr); c != nil && val != nil && key.trkorr != "" {
		ttlSet(c, m, key, clone(val), cmp.Or(ttl, fb))
	}
}
func (c *WorkflowCache) doCTS(m map[ctsCacheKey]*inflightCall[Object], s, u, tr string, fetch func() (Object, error), clone func(Object) Object) (Object, error) {
	if key := ctsKey(s, u, tr); c != nil && key.trkorr != "" {
		val, err := doSingleflightCtx(context.Background(), &c.inflightMu, m, key, fetch)
		return clone(val), err
	}
	return fetch()
}
func (c *WorkflowCache) getTransportHeader(s, u, tr string) (Object, bool) {
	return c.getCTS(c.transportHeaders, s, u, tr, cloneCacheObject)
}
func (c *WorkflowCache) setTransportHeader(s, u, tr string, h Object) {
	c.setCTS(c.transportHeaders, s, u, tr, h, c.transportTTL, defaultTransportHeaderTTL, cloneCacheObject)
}
func (c *WorkflowCache) doTransportHeader(s, u, tr string, f func() (Object, error)) (Object, error) {
	return c.doCTS(c.inflightTransport, s, u, tr, f, cloneCacheObject)
}
func (c *WorkflowCache) getWorkbenchTasks(s, u, tr string) (Object, bool) {
	return c.getCTS(c.workbenchTasks, s, u, tr, cloneWorkbenchTasksObject)
}
func (c *WorkflowCache) setWorkbenchTasks(s, u, tr string, res Object) {
	if tasks, ok := res["tasks"].([]string); ok && len(tasks) > 0 {
		c.setCTS(c.workbenchTasks, s, u, tr, res, c.workbenchTTL, defaultWorkbenchTasksTTL, cloneWorkbenchTasksObject)
	}
}
func (c *WorkflowCache) doWorkbenchTasks(s, u, tr string, f func() (Object, error)) (Object, error) {
	return c.doCTS(c.inflightWorkbench, s, u, tr, f, cloneWorkbenchTasksObject)
}
func (c *WorkflowCache) InvalidateCTS(trkorrs ...string) {
	if c == nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	targets := make(map[string]bool, len(trkorrs))
	for _, tr := range trkorrs {
		if norm := upperTrim(tr); norm != "" {
			targets[norm] = true
		}
	}
	for _, m := range []map[ctsCacheKey]ttlEntry[Object]{c.transportHeaders, c.workbenchTasks} {
		if len(targets) == 0 {
			clear(m)
		} else {
			for k := range m {
				if targets[k.trkorr] {
					delete(m, k)
				}
			}
		}
	}
}
func etagKey(system string, t Target) lastSourceETagKey {
	return lastSourceETagKey{upperTrim(system), upperTrim(t.Type), upperTrim(t.Name)}
}
func (c *WorkflowCache) rememberSourceETag(system string, t Target, etag string) {
	if key := etagKey(system, t); c != nil && t.Method == "" && t.Section == "" && etagPattern.MatchString(etag) && key.targetType != "" && key.targetName != "" {
		ttlSet(c, c.lastSourceETags, key, etag, defaultLastSourceETagTTL)
	}
}
func (c *WorkflowCache) lastSourceETag(system string, t Target) string {
	if c == nil || t.Method != "" || t.Section != "" {
		return ""
	}
	val, _ := ttlGet(c, c.lastSourceETags, etagKey(system, t))
	return val
}
func hashBufferSource(lines []string) string {
	h := sha256.New()
	for _, line := range lines {
		h.Write([]byte(line + "\n"))
	}
	return hex.EncodeToString(h.Sum(nil))
}
func hashClassParts(parts map[string][]string) string {
	var keys []string
	for k, l := range parts {
		if len(l) > 0 {
			keys = append(keys, k)
		}
	}
	if len(keys) == 0 {
		return "empty"
	}
	sort.Strings(keys)
	h := sha256.New()
	for _, k := range keys {
		h.Write([]byte(k + "\x00"))
		for _, line := range parts[k] {
			h.Write([]byte(line + "\n"))
		}
		h.Write([]byte{0})
	}
	return hex.EncodeToString(h.Sum(nil))
}
func (c *WorkflowCache) getBufferCheck(s, u string, t Target, sh, ph, et string) (Object, bool) {
	if c != nil && sh != "" {
		if val, ok := ttlGet(c, c.bufferChecks, bufferCheckCacheKey{upperTrim(s), upperTrim(u), upperTrim(t.Type), upperTrim(t.Name), sh, ph, strings.TrimSpace(et)}); ok {
			return cloneCacheObject(val), true
		}
	}
	return nil, false
}
func (c *WorkflowCache) setBufferCheck(s, u string, t Target, sh, ph, et string, syntax Object) {
	if c != nil && sh != "" && syntaxOK(syntax) && str(syntax, "checkedSource") == "BUFFER" {
		ttlSet(c, c.bufferChecks, bufferCheckCacheKey{upperTrim(s), upperTrim(u), upperTrim(t.Type), upperTrim(t.Name), sh, ph, strings.TrimSpace(et)}, cloneCacheObject(syntax), cmp.Or(c.bufferCheckTTL, defaultBufferCheckTTL))
	}
}
func (c *WorkflowCache) InvalidateObject(system string, t Target) {
	if c == nil {
		return
	}
	key := etagKey(system, t)
	c.mu.Lock()
	for k := range c.bufferChecks {
		if k.system == key.system && k.targetType == key.targetType && k.targetName == key.targetName {
			delete(c.bufferChecks, k)
		}
	}
	delete(c.lastSourceETags, key)
	c.mu.Unlock()
}
func epKey(baseURL, system, method, template string) endpointSupportKey {
	return endpointSupportKey{normalizePoolBaseURL(baseURL), upperTrim(system), upperTrim(method), strings.TrimSpace(template)}
}
func (c *WorkflowCache) getEndpointSupport(baseURL, system, method, template string) (endpointSupportState, bool) {
	if key := epKey(baseURL, system, method, template); c != nil && key.method != "" && key.template != "" {
		if okVal, ok := ttlGet(c, c.endpointSupport, key); ok {
			return map[bool]endpointSupportState{true: endpointSupportYes, false: endpointSupportNo}[okVal], true
		}
	}
	return endpointSupportUnknown, false
}
func (c *WorkflowCache) setEndpointSupport(baseURL, system, method, template string, supported bool) {
	if key := epKey(baseURL, system, method, template); c != nil && key.method != "" && key.template != "" {
		ttlSet(c, c.endpointSupport, key, supported, map[bool]time.Duration{true: defaultEndpointSupportPositiveTTL, false: defaultEndpointSupportNegativeTTL}[supported])
	}
}
func (c *WorkflowCache) doEndpointSupport(ctx context.Context, baseURL, system, method, template string, probe func() (endpointSupportState, int, error)) (endpointSupportState, int, error) {
	key := epKey(baseURL, system, method, template)
	if c == nil || key.method == "" || key.template == "" {
		return probe()
	}
	res, err := doSingleflightCtx(ctx, &c.inflightMu, c.inflightEndpointSupport, key, func() (endpointSupportResult, error) {
		st, status, err := probe()
		return endpointSupportResult{st, status}, err
	})
	return res.state, res.status, err
}
func (c *WorkflowCache) Clear() {
	if c == nil {
		return
	}
	c.mu.Lock()
	clear(c.transportHeaders)
	clear(c.workbenchTasks)
	clear(c.bufferChecks)
	clear(c.lastSourceETags)
	clear(c.endpointSupport)
	c.mu.Unlock()
}
func cloneCacheObject(src Object) Object {
	if src == nil {
		return nil
	}
	var dst Object
	if b, err := json.Marshal(src); err == nil && json.Unmarshal(b, &dst) == nil {
		return dst
	}
	return cloneObject(src)
}
func cloneWorkbenchTasksObject(src Object) Object {
	if src == nil {
		return nil
	}
	out := Object{"transport": src["transport"], "user": src["user"], "tasks": []string{}}
	for _, k := range []string{"owner", "type", "status"} {
		setNonEmpty(out, k, str(src, k))
	}
	if tasks, ok := src["tasks"].([]string); ok {
		out["tasks"] = slices.Clone(tasks)
	}
	return out
}
