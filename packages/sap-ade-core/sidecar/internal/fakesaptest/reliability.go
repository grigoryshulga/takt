package fakesaptest

import (
	"cmp"
	"maps"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync/atomic"

	"sap-ade-sidecar/internal/operations"
)

type MutationBehavior struct {
	Apply, DropResponse         bool
	ResponseStatus              int
	DelayUntil                  <-chan struct{}
	OnEnter, AfterApply         func()
	RecordCTS                   *bool
	OverrideCTSTR, MutateSource string
}

type ReadBehavior struct {
	ResponseStatus                                     int
	DropResponse, InvalidJSON, Unsupported, EmptyLines bool
	RawBody, OverrideETag                              string
	OverrideLines                                      []string
	DelayUntil                                         <-chan struct{}
	OnEnter                                            func()
}

const (
	cntSourceRead = iota
	cntSourceWrite
	cntCTSRead
	cntCreateTransport
	cntCreateTask
	cntActivate
	cntDelete
	cntTotal
)

type callCounters [cntTotal]atomic.Int64

type SAPCallCounts struct {
	SourceRead, SourceWrite, CTSRead, CreateTransport, CreateTask, Activate, Delete int64
}

func (c *callCounters) snapshot() SAPCallCounts {
	return SAPCallCounts{
		c[cntSourceRead].Load(), c[cntSourceWrite].Load(), c[cntCTSRead].Load(),
		c[cntCreateTransport].Load(), c[cntCreateTask].Load(), c[cntActivate].Load(), c[cntDelete].Load(),
	}
}

func (c *callCounters) reset() {
	for i := range c {
		c[i].Store(0)
	}
}

type SAPObjectSnapshot struct {
	ObjectKey, Source, ETag, Package string
	Active, Exists                   bool
	CTS                              []operations.CTSEntry
}

type behaviorRule[T any] struct {
	method, pathContains string
	behavior             T
}

type behaviorRules[T any] struct{ queue, sticky []behaviorRule[T] }

func (r *behaviorRules[T]) set(method, pathContains string, b T) {
	m := upper(method)
	for i := range r.sticky {
		if r.sticky[i].method == m && r.sticky[i].pathContains == pathContains {
			r.sticky[i].behavior = b
			return
		}
	}
	r.sticky = append(r.sticky, behaviorRule[T]{m, pathContains, b})
}

func (r *behaviorRules[T]) enqueue(method, pathContains string, b T) {
	r.queue = append(r.queue, behaviorRule[T]{upper(method), pathContains, b})
}

func (r *behaviorRules[T]) match(method, path string) (T, bool) {
	ok := func(rule behaviorRule[T]) bool {
		return (rule.method == "" || strings.EqualFold(rule.method, method)) &&
			(rule.pathContains == "" || strings.Contains(path, rule.pathContains))
	}
	for i, rule := range r.queue {
		if ok(rule) {
			r.queue = slices.Delete(r.queue, i, i+1)
			return rule.behavior, true
		}
	}
	for _, rule := range r.sticky {
		if ok(rule) {
			return rule.behavior, true
		}
	}
	var zero T
	return zero, false
}

func BoolPtr(v bool) *bool                 { return &v }
func (b *Backend) Counters() SAPCallCounts { return b.counters.snapshot() }
func (b *Backend) ResetCounters()          { b.counters.reset() }

func (b *Backend) SetMutationBehavior(method, pathContains string, mb MutationBehavior) {
	b.locked(func() { b.mutations.set(method, pathContains, cloneMutationBehavior(mb)) })
}
func (b *Backend) QueueMutationBehavior(method, pathContains string, mb MutationBehavior) {
	b.locked(func() { b.mutations.enqueue(method, pathContains, cloneMutationBehavior(mb)) })
}
func (b *Backend) SetReadBehavior(method, pathContains string, rb ReadBehavior) {
	b.locked(func() { b.reads.set(method, pathContains, cloneReadBehavior(rb)) })
}
func (b *Backend) QueueReadBehavior(method, pathContains string, rb ReadBehavior) {
	b.locked(func() { b.reads.enqueue(method, pathContains, cloneReadBehavior(rb)) })
}
func (b *Backend) ClearReadBehaviors() {
	b.locked(func() { b.reads.queue, b.reads.sticky = nil, nil })
}

func (b *Backend) Snapshot(objType, objName string) SAPObjectSnapshot {
	return lockedVal(b, func() SAPObjectSnapshot {
		nt, tadir, name := normSourceType(objType), normTADIR(objType), upper(objName)
		snap := SAPObjectSnapshot{ObjectKey: nt + ":" + name, Package: b.tadir[tadir+"/"+name]}
		switch {
		case b.sources[nt+"/"+name] != nil:
			e := b.sources[nt+"/"+name]
			snap.Exists, snap.Source, snap.ETag, snap.Active, snap.Package = true, strings.Join(e.lines, "\n"), e.etag, !e.inactive, cmp.Or(snap.Package, e.pkg)
		case b.ddic[nt+"/"+name] != nil:
			d := b.ddic[nt+"/"+name]
			snap.Exists, snap.ETag, snap.Active, snap.Package = true, `"`+strings.ToLower(d.hash)+`"`, !d.inactiveVersion, cmp.Or(snap.Package, d.pkg)
		case tadir == "DEVC" && b.packages[name] != nil:
			snap.Exists, snap.Active = true, true
		case tadir == "FUGR" && b.fugrs[name] != nil:
			snap.Exists, snap.Active, snap.Package = true, true, cmp.Or(snap.Package, b.fugrs[name].pkg)
		case snap.Package != "":
			snap.Exists = true
		}
		snap.CTS = b.ctsEntriesLocked(tadir, name, false)
		return snap
	})
}

func (b *Backend) ctsEntriesLocked(tadir, name string, includeMeth bool) []operations.CTSEntry {
	var out []operations.CTSEntry
	for _, er := range b.e071 {
		if er.OBJ_NAME != name || (er.OBJECT != tadir && !(tadir == "FUNC" && er.OBJECT == "FUGR") && !(includeMeth && tadir == "CLAS" && er.OBJECT == "METH")) {
			continue
		}
		row := b.e070[er.TRKORR]
		if row == nil {
			continue
		}
		trkorr, text, modifiable := row.TRKORR, row.AS4TEXT, row.TRSTATUS == "D"
		var taskPtr, partPtr *string
		if row.STRKORR != "" {
			trkorr = row.STRKORR
			tk := row.TRKORR
			taskPtr = &tk
			if p := b.e070[row.STRKORR]; p != nil {
				modifiable, text = modifiable && p.TRSTATUS == "D", cmp.Or(text, p.AS4TEXT)
			}
		}
		if includeMeth && strings.TrimSpace(er.PART) != "" {
			p := er.PART
			partPtr = &p
		}
		out = append(out, operations.CTSEntry{Trkorr: trkorr, Owner: row.AS4USER, Modifiable: modifiable, Part: partPtr, Task: taskPtr, Text: text})
	}
	return out
}

func (b *Backend) recordE071WithBehaviorLocked(mb *MutationBehavior, defaultTR, pgmid, objType, objName string) {
	b.recordE071PartWithBehaviorLocked(mb, defaultTR, pgmid, objType, objName, "")
}

func (b *Backend) recordE071PartWithBehaviorLocked(mb *MutationBehavior, defaultTR, pgmid, objType, objName, part string) {
	tr := defaultTR
	if mb != nil {
		if mb.RecordCTS != nil && !*mb.RecordCTS {
			return
		}
		tr = cmp.Or(upper(mb.OverrideCTSTR), tr)
	}
	if tr != "" {
		b.recordE071PartLocked(b.ownTaskForLocked(tr), pgmid, objType, objName, part)
	}
}

func cloneMutationBehavior(mb MutationBehavior) MutationBehavior {
	if mb.RecordCTS != nil {
		v := *mb.RecordCTS
		mb.RecordCTS = &v
	}
	return mb
}

func cloneReadBehavior(rb ReadBehavior) ReadBehavior {
	if rb.OverrideLines != nil {
		rb.OverrideLines = slices.Clone(rb.OverrideLines)
	}
	return rb
}

func hasAnyPrefix(s string, prefixes ...string) bool {
	return slices.ContainsFunc(prefixes, func(p string) bool { return strings.HasPrefix(s, p) })
}

func (b *Backend) countRoute(method, path string) {
	switch {
	case (method == http.MethodPost && path == "/api/ide/objects/transport-status") ||
		(method == http.MethodGet && (isCTSTableDataPath(path) || path == "/api/ide/transports" || strings.HasPrefix(path, "/api/ide/transports/"))):
		b.counters[cntCTSRead].Add(1)
	case method == http.MethodPost && path == "/api/ide/transports":
		b.counters[cntCreateTransport].Add(1)
	case method == http.MethodPost && strings.HasPrefix(path, "/api/ide/transports/") && strings.HasSuffix(path, "/tasks"):
		b.counters[cntCreateTask].Add(1)
	case method == http.MethodPost && strings.HasPrefix(path, "/api/ide/transports/") && strings.HasSuffix(path, "/objects"):
		b.counters[cntSourceWrite].Add(1)
	case method == http.MethodPost && strings.HasPrefix(path, "/api/ide/activate/"):
		b.counters[cntActivate].Add(1)
	case method == http.MethodDelete && (hasAnyPrefix(path, "/api/ide/object/", "/api/ide/ddic/", "/api/ide/classes/", "/api/ide/interfaces/") ||
		(strings.HasPrefix(path, "/api/ide/function-modules/") && strings.HasSuffix(path, "/editor-buffer"))):
		b.counters[cntDelete].Add(1)
	case method == http.MethodGet && (hasAnyPrefix(path, "/api/ide/source/", "/api/ide/ddic/", "/api/ide/structures/", "/api/ide/outline/CLASS/", "/api/ide/function-groups/", "/api/ide/function-modules/") ||
		(strings.HasPrefix(path, "/api/ide/class/") && strings.HasSuffix(path, "/overview")) ||
		(strings.HasPrefix(path, "/api/ide/packages/") && strings.HasSuffix(path, "/children"))):
		b.counters[cntSourceRead].Add(1)
	case (method == http.MethodPut || method == http.MethodPost || method == http.MethodPatch) &&
		(hasAnyPrefix(path, "/api/ide/source/", "/api/ide/ddic/", "/api/ide/structures", "/api/ide/classes/", "/api/ide/interfaces/", "/api/ide/object/", "/api/ide/revert/FUNCTION/") ||
			path == "/api/ide/packages" || path == "/api/ide/function-groups" || path == "/api/ide/function-modules" ||
			(strings.HasPrefix(path, "/api/ide/class/") && strings.HasSuffix(path, "/texts"))):
		b.counters[cntSourceWrite].Add(1)
	}
}

func isCTSTableDataPath(path string) bool {
	if !strings.HasPrefix(path, "/api/ide/tables/") || !strings.HasSuffix(path, "/data") {
		return false
	}
	tbl := strings.ToUpper(unescape(strings.TrimSuffix(strings.TrimPrefix(path, "/api/ide/tables/"), "/data")))
	return tbl == "E070" || tbl == "E071"
}

func isReadRoute(method, path string) bool {
	return method == http.MethodGet || (method == http.MethodPost && path == "/api/ide/objects/transport-status")
}

func isMutationRoute(method, path string) bool {
	if isReadRoute(method, path) || (method == http.MethodPost && (strings.HasPrefix(path, "/api/ide/check/") || path == "/api/ide/bridge/install")) {
		return false
	}
	return method == http.MethodPut || method == http.MethodPost || method == http.MethodPatch || method == http.MethodDelete
}

func dropHTTPConn(w http.ResponseWriter) {
	if hj, ok := w.(http.Hijacker); ok {
		if conn, _, err := hj.Hijack(); err == nil {
			_ = conn.Close()
			return
		}
	}
	panic(http.ErrAbortHandler)
}

func waitBehaviorGate(r *http.Request, onEnter func(), delayUntil <-chan struct{}) bool {
	if onEnter != nil {
		onEnter()
	}
	if delayUntil == nil {
		return true
	}
	select {
	case <-delayUntil:
		return true
	case <-r.Context().Done():
		return false
	}
}

func httpErrorPayload(status int) M {
	msg := cmp.Or(http.StatusText(status), "Error")
	return M{"code": "HTTP_" + strconv.Itoa(status), "title": msg, "detail": msg, "message": msg}
}

type bufferedResponse struct {
	header http.Header
	status int
	body   []byte
}

func newBufferedResponse() *bufferedResponse    { return &bufferedResponse{header: make(http.Header)} }
func (b *bufferedResponse) Header() http.Header { return b.header }
func (b *bufferedResponse) WriteHeader(code int) {
	if b.status == 0 {
		b.status = code
	}
}
func (b *bufferedResponse) Write(p []byte) (int, error) {
	b.WriteHeader(http.StatusOK)
	b.body = append(b.body, p...)
	return len(p), nil
}
func (b *bufferedResponse) writeTo(w http.ResponseWriter) {
	maps.Copy(w.Header(), b.header)
	w.WriteHeader(cmp.Or(b.status, http.StatusOK))
	if len(b.body) > 0 {
		_, _ = w.Write(b.body)
	}
}
