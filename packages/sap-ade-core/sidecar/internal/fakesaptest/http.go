package fakesaptest

import (
	"cmp"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"sort"
	"strings"
	"unicode"

	"sap-ade-sidecar/internal/domain/abap"
)

type M = map[string]any

var (
	interfacePhase2NameRe = regexp.MustCompile(`^[ZY]IF_[A-Z0-9_]{1,26}$`)
	fakeMsagNumRe         = regexp.MustCompile(`^[0-9]{1,3}$`)
	fakeMsagLangRe        = regexp.MustCompile(`^[A-Z0-9]$`)
	whereEqRe             = regexp.MustCompile(`(?i)\b([A-Z0-9_]+)\s*=\s*'([^']*)'`)
	orSplitRe             = regexp.MustCompile(`(?i)\s+OR\s+`)
)

type reqCtx struct {
	w      http.ResponseWriter
	r      *http.Request
	path   string
	body   M
	mb     *MutationBehavior
	rb     *ReadBehavior
	params []string
}

type routeSpec struct {
	method, pattern string
	handler         func(*Backend, *reqCtx) (int, any)
}

var routeTable = []routeSpec{
	{http.MethodGet, "/system/systems", (*Backend).handleSystems},
	{http.MethodGet, "/api/ide/bridge/status", (*Backend).handleBridgeStatus},
	{http.MethodPost, "/api/ide/bridge/install", (*Backend).handleBridgeInstall},
	{http.MethodGet, "/api/ide/locks/{}/{}", (*Backend).handleLocks},
	{http.MethodPost, "/api/ide/objects/transport-status", (*Backend).handleTransportStatus},
	{http.MethodGet, "/api/ide/objects/search", (*Backend).handleSearchObjects},
	{http.MethodGet, "/api/ide/tables/{*}/data", (*Backend).handleTableData},
	{http.MethodGet, "/api/ide/transports", (*Backend).handleListTransports},
	{http.MethodPost, "/api/ide/transports", (*Backend).handleCreateTransport},
	{"", "/api/ide/transports/{}/tasks", (*Backend).handleTransportSub},
	{"", "/api/ide/transports/{}/objects", (*Backend).handleTransportSub},
	{"", "/api/ide/transports/{}", (*Backend).handleTransportSub},
	{http.MethodPost, "/api/ide/packages", (*Backend).handleCreatePackage},
	{http.MethodGet, "/api/ide/packages/{*}/children", (*Backend).handlePackageChildren},
	{http.MethodPost, "/api/ide/function-groups", (*Backend).handleCreateFunctionGroup},
	{"", "/api/ide/function-groups/{}/new-module-request", (*Backend).handleFunctionGroupGet},
	{"", "/api/ide/function-groups/{}", (*Backend).handleFunctionGroupGet},
	{http.MethodPost, "/api/ide/function-modules", (*Backend).handleCreateFunctionModule},
	{"", "/api/ide/function-modules/{*}/editor-buffer", (*Backend).handleEditorBuffer},
	{http.MethodPost, "/api/ide/check/{}/{}", (*Backend).handleSyntaxCheck},
	{http.MethodPost, "/api/ide/activate/{}/{}", (*Backend).handleActivate},
	{http.MethodPost, "/api/ide/revert/FUNCTION/{*}", (*Backend).handleRevertFunction},
	{"", "/api/ide/source/{}/{}/part/{}", (*Backend).handleSourcePartOrMethod},
	{"", "/api/ide/source/{}/{}/method/{}", (*Backend).handleSourcePartOrMethod},
	{"", "/api/ide/source/{}/{}", (*Backend).handleSource},
	{http.MethodGet, "/api/ide/outline/CLASS/{*}", (*Backend).handleOutline},
	{http.MethodGet, "/api/ide/class/{*}/overview", (*Backend).handleClassOverview},
	{http.MethodPost, "/api/ide/class/{*}/texts", (*Backend).handleClassTexts},
	{http.MethodPost, "/api/ide/classes/{}/components", (*Backend).handleClassComponents},
	{http.MethodPost, "/api/ide/interfaces/{}/components", (*Backend).handleClassComponents},
	{http.MethodDelete, "/api/ide/classes/{}/components/{}", (*Backend).handleClassComponents},
	{http.MethodDelete, "/api/ide/interfaces/{}/components/{}", (*Backend).handleClassComponents},
	{"", "/api/ide/classes/{}/components/{}/visibility", (*Backend).handleClassComponents},
	{"", "/api/ide/interfaces/{}/components/{}/visibility", (*Backend).handleClassComponents},
	{http.MethodPost, "/api/ide/structures", (*Backend).handleCreateStructure},
	{"", "/api/ide/structures/{*}", (*Backend).handleStructureItem},
	{"", "/api/ide/ddic/{}/{}", (*Backend).handleDDIC},
	{http.MethodPut, "/api/ide/object/{}/{}/package", (*Backend).handleObjectPackage},
	{http.MethodDelete, "/api/ide/object/{}/{}", (*Backend).handleObjectDelete},
}

func matchRoute(pattern, path string) ([]string, bool) {
	if !strings.Contains(pattern, "{") {
		return nil, pattern == path
	}
	if pre, suf, ok := strings.Cut(pattern, "{*}"); ok {
		if !strings.HasPrefix(path, pre) || !strings.HasSuffix(path, suf) || len(path) <= len(pre)+len(suf) {
			return nil, false
		}
		return []string{unescape(path[len(pre) : len(path)-len(suf)])}, true
	}
	pSegs, sSegs := strings.Split(pattern, "/"), strings.Split(path, "/")
	if len(pSegs) != len(sSegs) {
		return nil, false
	}
	var params []string
	for i, p := range pSegs {
		if p == "{}" {
			params = append(params, unescape(sSegs[i]))
		} else if p != sSegs[i] {
			return nil, false
		}
	}
	return params, true
}

func (b *Backend) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if custom := lockedVal(b, func() func(http.ResponseWriter, *http.Request) bool { return b.customRouter }); custom != nil && custom(w, r) {
		return
	}
	var body M
	if r.Body != nil {
		_ = json.NewDecoder(r.Body).Decode(&body)
	}
	path := r.URL.Path
	var mb MutationBehavior
	var rb ReadBehavior
	var hasMB, hasRB, hasFail bool
	var failCode int
	var failBody M
	b.locked(func() {
		b.requests = append(b.requests, RecordedRequest{r.Method, path, r.URL.RawQuery, r.Header.Get("If-Match"), r.Header.Clone(), cloneMap(body)})
		b.countRoute(r.Method, path)
		if isMutationRoute(r.Method, path) {
			if mb, hasMB = b.mutations.match(r.Method, path); hasMB {
				return
			}
		}
		if isReadRoute(r.Method, path) {
			if rb, hasRB = b.reads.match(r.Method, path); hasRB {
				return
			}
		}
		failCode, failBody, hasFail = b.matchFailureLocked(r.Method, path)
	})

	switch {
	case hasMB:
		if !waitBehaviorGate(r, mb.OnEnter, mb.DelayUntil) {
			return
		}
		var buf *bufferedResponse
		var noOpETag, noOpTR string
		b.locked(func() {
			if mb.Apply {
				buf = newBufferedResponse()
				b.dispatchRoute(buf, r, path, body, &mb, nil)
			} else if mb.ResponseStatus == 0 && !mb.DropResponse {
				noOpTR, noOpETag = upper(strVal(body, "transport")), b.currentSourceETagForNoOpLocked(path)
			}
		})
		if mb.Apply && mb.AfterApply != nil && (buf == nil || buf.status < 400) {
			mb.AfterApply()
		}
		switch {
		case mb.DropResponse:
			dropHTTPConn(w)
		case mb.ResponseStatus != 0:
			writeJSON(w, mb.ResponseStatus, httpErrorPayload(mb.ResponseStatus))
		case mb.Apply:
			buf.writeTo(w)
		default:
			writeJSON(w, http.StatusOK, M{"status": "WRITTEN_ACTIVE", "etag": noOpETag, "transport": noOpTR})
		}
	case hasRB:
		if !waitBehaviorGate(r, rb.OnEnter, rb.DelayUntil) {
			return
		}
		switch {
		case rb.DropResponse:
			dropHTTPConn(w)
		case rb.InvalidJSON || rb.RawBody != "":
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(cmp.Or(rb.ResponseStatus, http.StatusOK))
			_, _ = w.Write([]byte(cmp.Or(rb.RawBody, "{invalid-json")))
		case rb.ResponseStatus != 0:
			writeJSON(w, rb.ResponseStatus, httpErrorPayload(rb.ResponseStatus))
		default:
			b.dispatchLocked(r, path, body, nil, &rb).writeTo(w)
		}
	case hasFail:
		writeJSON(w, failCode, failBody)
	default:
		b.dispatchLocked(r, path, body, nil, nil).writeTo(w)
	}
}

func (b *Backend) dispatchLocked(r *http.Request, path string, body M, mb *MutationBehavior, rb *ReadBehavior) *bufferedResponse {
	buf := newBufferedResponse()
	b.locked(func() { b.dispatchRoute(buf, r, path, body, mb, rb) })
	return buf
}

func (b *Backend) dispatchRoute(w http.ResponseWriter, r *http.Request, path string, body M, mb *MutationBehavior, rb *ReadBehavior) {
	for _, rt := range routeTable {
		if rt.method != "" && rt.method != r.Method {
			continue
		}
		if params, ok := matchRoute(rt.pattern, path); ok {
			if status, payload := rt.handler(b, &reqCtx{w, r, path, body, mb, rb, params}); status != 0 {
				writeJSON(w, status, payload)
			}
			return
		}
	}
	writeJSON(w, http.StatusNotFound, M{"code": "HTTP_404", "title": "Not found", "detail": path})
}

func (b *Backend) currentSourceETagForNoOpLocked(path string) string {
	if rest, ok := strings.CutPrefix(path, "/api/ide/source/"); ok {
		if parts := strings.Split(rest, "/"); len(parts) == 4 && normSourceType(unescape(parts[0])) == "CLASS" {
			if e := b.sources["CLASS/"+upper(unescape(parts[1]))]; e != nil {
				if parts[2] == "part" && e.partETag[lower(unescape(parts[3]))] != "" {
					return e.partETag[lower(unescape(parts[3]))]
				}
				if parts[2] == "method" {
					if mLines, _, _, ok := extractFakeClassMethod(e.lines, upper(unescape(parts[3]))); ok {
						return ComputeETag(mLines)
					}
				}
			}
		} else if len(parts) >= 2 {
			if e := b.sources[normSourceType(unescape(parts[0]))+"/"+upper(unescape(parts[1]))]; e != nil && e.etag != "" {
				return e.etag
			}
		}
	}
	return `"` + strings.Repeat("0", 64) + `"`
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func okJSON(v any) (int, any) { return http.StatusOK, v }
func err404(title string) (int, any) {
	return http.StatusNotFound, M{"code": "HTTP_404", "title": title}
}
func err405() (int, any) { return http.StatusMethodNotAllowed, M{"code": "METHOD_NOT_ALLOWED"} }
func errConflict(diff string) (int, any) {
	return http.StatusConflict, M{"title": "Version conflict", "diff": diff}
}
func errCode(st int, code, msg string) (int, any) {
	return st, M{"code": code, "message": msg, "detail": msg}
}
func errDetail(st int, title, detail string) (int, any) {
	return st, M{"status": st, "title": title, "detail": detail}
}

func (b *Backend) handleSystems(*reqCtx) (int, any) {
	return okJSON([]M{{"id": b.cfg.System, "client": b.cfg.Client, "label": b.cfg.System + " " + b.cfg.Client}})
}
func (b *Backend) bridgePayload(install bool) (int, any) {
	out := M{"group": "ZMCP_BRIDGE", "installed": slices.Clone(b.bridgeInst), "missing": []any{}, "capabilities": maps.Clone(b.bridgeCaps)}
	if install {
		out["created"], out["groupCreated"] = []string{}, false
	}
	return okJSON(out)
}
func (b *Backend) handleBridgeStatus(*reqCtx) (int, any)  { return b.bridgePayload(false) }
func (b *Backend) handleBridgeInstall(*reqCtx) (int, any) { return b.bridgePayload(true) }

func (b *Backend) handleLocks(c *reqCtx) (int, any) {
	typ, name := upper(c.params[0]), upper(c.params[1])
	lk, ok := b.locks[normSourceType(typ)+"/"+name]
	var owner any
	if ok && lk.owner != "" {
		owner = lk.owner
	}
	return okJSON(M{"type": typ, "name": name, "locked": owner != nil, "owner": owner, "own": ok && lk.own})
}

func (b *Backend) handleTransportStatus(c *reqCtx) (int, any) {
	objs, _ := c.body["objects"].([]any)
	rows := make([]M, 0, len(objs))
	deref := func(p *string) any {
		if p != nil {
			return *p
		}
		return nil
	}
	for _, raw := range objs {
		m, _ := raw.(M)
		typ, name := upper(strVal(m, "type")), upper(strVal(m, "name"))
		tadir, supported, entries := normTADIR(typ), c.rb == nil || !c.rb.Unsupported, []M{}
		if supported {
			for _, e := range b.ctsEntriesLocked(tadir, name, true) {
				entries = append(entries, M{"trkorr": e.Trkorr, "task": deref(e.Task), "owner": e.Owner, "modifiable": e.Modifiable, "part": deref(e.Part)})
			}
		}
		rows = append(rows, M{"type": typ, "name": name, "packageName": b.tadir[tadir+"/"+name], "supported": supported, "entries": entries})
	}
	return okJSON(rows)
}

func (b *Backend) handleSearchObjects(c *reqCtx) (int, any) {
	q := c.r.URL.Query()
	pattern, typFilter, results := upper(q.Get("query")), upper(q.Get("type")), []M{}
	for key, pkg := range b.tadir {
		if t, n, ok := strings.Cut(key, "/"); ok && (typFilter == "" || t == typFilter) && (pattern == "" || matchSimpleWildcard(pattern, n)) {
			results = append(results, M{"type": t, "name": n, "packageName": pkg, "description": n})
		}
	}
	sort.Slice(results, func(i, j int) bool { return strVal(results[i], "name") < strVal(results[j], "name") })
	return okJSON(M{"objects": results, "total": len(results)})
}

func (b *Backend) handleTableData(c *reqCtx) (int, any) {
	table, where, rows := upper(c.params[0]), c.r.URL.Query().Get("where"), []map[string]string{}
	add := func(m map[string]string) {
		if matchesWhere(m, where) {
			rows = append(rows, m)
		}
	}
	switch table {
	case "E070":
		for _, r := range b.e070 {
			add(map[string]string{"TRKORR": r.TRKORR, "TRFUNCTION": r.TRFUNCTION, "TRSTATUS": r.TRSTATUS, "STRKORR": r.STRKORR, "AS4USER": r.AS4USER, "AS4TEXT": r.AS4TEXT})
		}
		sort.Slice(rows, func(i, j int) bool { return rows[i]["TRKORR"] < rows[j]["TRKORR"] })
	case "E071":
		for _, r := range b.e071 {
			m := map[string]string{"TRKORR": r.TRKORR, "PGMID": r.PGMID, "OBJECT": r.OBJECT, "OBJ_NAME": r.OBJ_NAME}
			if r.PART != "" {
				m["PART"] = r.PART
			}
			add(m)
		}
	case "TDEVC":
		for _, p := range b.packages {
			add(map[string]string{"DEVCLASS": p.devclass, "PARENTCL": p.parentcl, "PDEVCLASS": p.pdevclass})
		}
	case "T100":
		for arbgb, byLang := range b.msags {
			for sprsl, msgs := range byLang {
				for _, msg := range msgs {
					add(map[string]string{"ARBGB": arbgb, "SPRSL": sprsl, "MSGNR": msg.number, "TEXT": msg.text})
				}
			}
		}
	}
	return okJSON(M{"name": table, "rows": rows, "truncated": false})
}

func taskJSON(t *E070Row) M {
	return M{"trkorr": t.TRKORR, "owner": t.AS4USER, "user": t.AS4USER, "status": t.TRSTATUS, "strkorr": t.STRKORR, "text": t.AS4TEXT}
}

func (b *Backend) tasksForLocked(tr string) []M {
	tasks := []M{}
	for _, t := range b.e070 {
		if t.STRKORR == tr {
			tasks = append(tasks, taskJSON(t))
		}
	}
	return tasks
}

func (b *Backend) transportJSONLocked(r *E070Row) M {
	var strkorr any
	if r.STRKORR != "" {
		strkorr = r.STRKORR
	}
	return M{
		"trkorr": r.TRKORR, "status": r.TRSTATUS, "user": r.AS4USER, "owner": r.AS4USER,
		"text": r.AS4TEXT, "strkorr": strkorr, "type": r.TRFUNCTION, "tasks": b.tasksForLocked(r.TRKORR),
		"header": M{"trkorr": r.TRKORR, "trstatus": r.TRSTATUS, "trfunction": r.TRFUNCTION, "as4user": r.AS4USER, "as4text": r.AS4TEXT},
	}
}

func (b *Backend) ownTaskForLocked(tr string) string {
	if row := b.e070[tr]; row != nil && row.STRKORR != "" {
		return tr
	}
	for _, t := range b.e070 {
		if t.STRKORR == tr && t.AS4USER == b.cfg.User && t.TRSTATUS == "D" {
			return t.TRKORR
		}
	}
	return tr
}

func (b *Backend) parentRequestForLocked(tr string) string {
	if row := b.e070[tr]; row != nil && row.STRKORR != "" {
		return row.STRKORR
	}
	return tr
}

func (b *Backend) handleListTransports(c *reqCtx) (int, any) {
	sf, out := upper(c.r.URL.Query().Get("status")), []M{}
	for _, r := range b.e070 {
		if r.STRKORR == "" && (sf == "" || r.TRSTATUS == sf) {
			out = append(out, b.transportJSONLocked(r))
		}
	}
	sort.Slice(out, func(i, j int) bool { return strVal(out[i], "trkorr") < strVal(out[j], "trkorr") })
	return okJSON(out)
}

func (b *Backend) handleCreateTransport(c *reqCtx) (int, any) {
	b.nextTRSeq++
	b.nextTaskSeq++
	tr, tk, text := fmt.Sprintf("DEVK%d", b.nextTRSeq), fmt.Sprintf("DEVK%d", b.nextTaskSeq), cmp.Or(strVal(c.body, "text"), strVal(c.body, "description"))
	row := &E070Row{tr, "K", "D", "", b.cfg.User, text}
	b.e070[tr], b.e070[tk] = row, &E070Row{tk, "S", "D", tr, b.cfg.User, text}
	return okJSON(b.transportJSONLocked(row))
}

func (b *Backend) handleTransportSub(c *reqCtx) (int, any) {
	tr := upper(c.params[0])
	row := b.e070[tr]
	if row == nil {
		return err404("Transport not found")
	}
	switch {
	case strings.HasSuffix(c.path, "/tasks"):
		if c.r.Method == http.MethodGet {
			return okJSON(M{"transport": tr, "tasks": b.tasksForLocked(tr)})
		}
		if c.r.Method != http.MethodPost {
			return err404("Not found")
		}
		for _, t := range b.e070 {
			if t.STRKORR == tr && t.AS4USER == b.cfg.User && t.TRSTATUS == "D" {
				return okJSON(taskJSON(t))
			}
		}
		b.nextTaskSeq++
		tk := fmt.Sprintf("DEVK%d", b.nextTaskSeq)
		b.e070[tk] = &E070Row{tk, "S", "D", tr, b.cfg.User, row.AS4TEXT}
		return okJSON(taskJSON(b.e070[tk]))
	case strings.HasSuffix(c.path, "/objects"):
		if c.r.Method == http.MethodGet {
			parent, rows := cmp.Or(row.STRKORR, tr), []M{}
			for _, er := range b.e071 {
				if er.TRKORR == tr || (row.STRKORR == "" && b.e070[er.TRKORR] != nil && b.e070[er.TRKORR].STRKORR == parent) {
					rows = append(rows, M{"pgmid": er.PGMID, "type": invTypeFromTADIR(er.OBJECT), "name": er.OBJ_NAME})
				}
			}
			return okJSON(rows)
		}
		if c.r.Method != http.MethodPost {
			return err404("Not found")
		}
		typ, name := strVal(c.body, "type"), strVal(c.body, "name")
		b.recordE071WithBehaviorLocked(c.mb, tr, "R3TR", typ, name)
		return okJSON(M{"status": "RECORDED", "transport": tr, "type": typ, "name": name})
	default:
		if c.r.Method == http.MethodGet {
			return okJSON(b.transportJSONLocked(row))
		}
		if c.r.Method == http.MethodPatch || c.r.Method == http.MethodPut {
			row.AS4TEXT = cmp.Or(strings.TrimSpace(strVal(c.body, "text")), row.AS4TEXT)
			return okJSON(b.transportJSONLocked(row))
		}
		return err405()
	}
}

func (b *Backend) handleCreatePackage(c *reqCtx) (int, any) {
	name := upper(strVal(c.body, "packageName"))
	if name == "" {
		return errCode(http.StatusBadRequest, "INVALID_ARGUMENTS", "packageName required")
	}
	if _, exists := b.packages[name]; exists {
		return errCode(http.StatusConflict, "PACKAGE_EXISTS", "package already exists")
	}
	b.packages[name] = &packageEntry{name, upper(strVal(c.body, "superPackage")), upper(strVal(c.body, "transportLayer")), strVal(c.body, "shortText")}
	b.tadir["DEVC/"+name] = name
	b.recordE071WithBehaviorLocked(c.mb, upper(strVal(c.body, "transport")), "R3TR", "DEVC", name)
	return okJSON(M{"packageName": name, "status": "PACKAGE_CREATED"})
}

func (b *Backend) handlePackageChildren(c *reqCtx) (int, any) {
	pkg, entries := upper(c.params[0]), []M{}
	for key, p := range b.tadir {
		if t, n, ok := strings.Cut(key, "/"); ok && p == pkg && !(t == "DEVC" && n == pkg) {
			entries = append(entries, M{"type": t, "name": n, "packageName": pkg})
		}
	}
	sort.Slice(entries, func(i, j int) bool { return strVal(entries[i], "name") < strVal(entries[j], "name") })
	return okJSON(M{"packageName": pkg, "entries": entries})
}

func (b *Backend) handleCreateFunctionGroup(c *reqCtx) (int, any) {
	name, pkg, tr := upper(strVal(c.body, "functionGroup")), upper(strVal(c.body, "packageName")), upper(strVal(c.body, "transport"))
	if pkg == "" || pkg == "$TMP" {
		return errCode(http.StatusBadRequest, "PACKAGE_REQUIRED", "transportable package required")
	}
	if _, exists := b.fugrs[name]; exists {
		return errCode(http.StatusConflict, "OBJECT_EXISTS", "function group already exists")
	}
	b.fugrs[name], b.tadir["FUGR/"+name] = &fugrEntry{name, pkg, strVal(c.body, "shortText")}, pkg
	b.recordE071WithBehaviorLocked(c.mb, tr, "R3TR", "FUGR", name)
	return okJSON(M{"functionGroup": name, "packageName": pkg, "request": tr, "registrationCompleted": true})
}

func (b *Backend) handleFunctionGroupGet(c *reqCtx) (int, any) {
	name := upper(c.params[0])
	fg := b.fugrs[name]
	if fg == nil {
		return err404("Function group not found")
	}
	if strings.HasSuffix(c.path, "/new-module-request") {
		return okJSON(M{"functionGroup": name, "holders": []any{}, "failure": ""})
	}
	return okJSON(M{"functionGroup": fg.name, "shortText": fg.shortText, "packageName": fg.pkg})
}

func (b *Backend) handleCreateFunctionModule(c *reqCtx) (int, any) {
	name := upper(cmp.Or(strVal(c.body, "functionName"), strVal(c.body, "name")))
	fg, tr := upper(strVal(c.body, "functionGroup")), upper(strVal(c.body, "transport"))
	fgEntry := b.fugrs[fg]
	switch {
	case fgEntry == nil:
		return err404("Function group not found")
	case fgEntry.pkg == "$TMP":
		return errCode(http.StatusBadRequest, "INVALID_ARGUMENTS", "FUGR must be transportable")
	case b.sources["FUNCTION/"+name] != nil:
		return errCode(http.StatusConflict, "FUNCTION_ALREADY_EXISTS", "Function module already exists")
	}
	lines := toLines(c.body["source"])
	if len(lines) == 0 {
		lines = []string{"FUNCTION " + strings.ToLower(name) + ".", "ENDFUNCTION."}
	}
	et := b.seedSourceLocked("FUNCTION", name, fgEntry.pkg, lines, false, fg)
	b.sources["FUNCTION/"+name].shortTxt = strVal(c.body, "shortText")
	b.recordE071WithBehaviorLocked(c.mb, tr, "R3TR", "FUGR", fg)
	return okJSON(M{"name": name, "status": "CREATED_INACTIVE", "etag": et})
}

func (b *Backend) handleEditorBuffer(c *reqCtx) (int, any) {
	name := upper(c.params[0])
	if c.r.Method == http.MethodDelete {
		delete(b.editorBufs, name)
		return okJSON(M{"functionName": name, "exists": false, "deleted": true})
	}
	lines, exists := b.editorBufs[name]
	if !exists {
		return okJSON(M{"functionName": name, "exists": false, "deleted": false})
	}
	return okJSON(M{"functionName": name, "exists": true, "savedAt": "2026-12-21T10:00:00Z", "file": name + ".abap", "lines": lines, "contentHash": strings.Trim(ComputeETag(lines), `"`), "deleted": false})
}

func extractBodyLines(body M, mb *MutationBehavior, trimTrailingNL bool) []string {
	lines := toLines(body["lines"])
	splitSrc := func(src string, normCRLF bool) []string {
		if normCRLF {
			src = strings.ReplaceAll(src, "\r\n", "\n")
		}
		if trimTrailingNL {
			src = strings.TrimSuffix(src, "\n")
		}
		return strings.Split(src, "\n")
	}
	if len(lines) == 0 && strVal(body, "source") != "" {
		lines = splitSrc(strVal(body, "source"), trimTrailingNL)
	}
	if mb != nil && mb.MutateSource != "" {
		lines = splitSrc(mb.MutateSource, true)
	}
	return lines
}

func applyReadBehavior(lines []string, etag string, rb *ReadBehavior) ([]string, string) {
	if rb != nil && len(rb.OverrideLines) > 0 {
		lines, etag = rb.OverrideLines, ComputeETag(rb.OverrideLines)
	}
	out := slices.Clone(lines)
	if out == nil || (rb != nil && rb.EmptyLines) {
		out = []string{}
	}
	if rb != nil && rb.OverrideETag != "" {
		return out, rb.OverrideETag
	}
	return out, cmp.Or(etag, ComputeETag(lines))
}

func (b *Backend) handleSyntaxCheck(c *reqCtx) (int, any) {
	typ, name, lines := upper(c.params[0]), upper(c.params[1]), extractBodyLines(c.body, nil, false)
	if b.syntaxHook != nil {
		if code, payload := b.syntaxHook(typ, name, lines, extractPartsMap(c.body["parts"])); code != 0 {
			return code, payload
		}
	}
	if typ == "FUNCTION" && b.cfg.EnforceStrictFunctionCheck && b.sources["FUNCTION/"+name] == nil {
		return errCode(http.StatusBadRequest, "FUNCTION_NOT_FOUND", "Функциональный модуль не найден")
	}
	src := "BUFFER"
	if len(lines) == 0 {
		src = "REPOSITORY"
	}
	return okJSON(M{"status": "OK", "checked": true, "subrc": 0, "checkedSource": src, "program": name, "errors": []any{}, "warnings": []any{}})
}

func (b *Backend) handleActivate(c *reqCtx) (int, any) {
	typ, name := normSourceType(c.params[0]), upper(c.params[1])
	e := b.sources[typ+"/"+name]
	if e == nil {
		return err404("Object not found")
	}
	e.inactive, e.active = false, slices.Clone(e.lines)
	return okJSON(M{"name": name, "type": typ, "status": "ACTIVATED", "etag": e.etag, "inactive": false})
}

func (b *Backend) handleRevertFunction(c *reqCtx) (int, any) {
	name := upper(c.params[0])
	e := b.sources["FUNCTION/"+name]
	if e == nil {
		return err404("Function not found")
	}
	e.lines, e.etag, e.inactive = slices.Clone(e.active), ComputeETag(e.active), false
	return okJSON(M{"name": name, "status": "REVERTED"})
}

func (b *Backend) handleSourcePartOrMethod(c *reqCtx) (int, any) {
	if normSourceType(c.params[0]) != "CLASS" {
		return b.handleSource(c)
	}
	if strings.Contains(c.path, "/part/") {
		return b.handleClassPart(c, upper(c.params[1]), lower(c.params[2]))
	}
	return b.handleClassMethod(c, upper(c.params[1]), upper(c.params[2]))
}

func readSourceResp(base M, lines []string, etag string, rb *ReadBehavior) (int, any) {
	if rb != nil && rb.Unsupported {
		base["supported"], base["lines"], base["etag"] = false, []string{}, ""
		return okJSON(base)
	}
	base["lines"], base["etag"] = applyReadBehavior(lines, etag, rb)
	return okJSON(base)
}

func (b *Backend) handleSource(c *reqCtx) (int, any) {
	typ, name := normSourceType(c.params[0]), upper(c.params[1])
	key := typ + "/" + name
	if c.r.Method == http.MethodGet {
		if c.rb != nil && c.rb.Unsupported {
			return readSourceResp(M{"name": name, "type": typ}, nil, "", c.rb)
		}
		e := b.sources[key]
		if e == nil {
			return errDetail(http.StatusNotFound, "Object not found", "Object does not exist")
		}
		state := cmp.Or(upper(c.r.URL.Query().Get("state")), map[bool]string{true: "INACTIVE", false: "ACTIVE"}[e.inactive])
		lines := e.lines
		if state == "ACTIVE" && len(e.active) > 0 {
			lines = e.active
		}
		resp := M{"name": name, "type": typ, "state": state}
		if typ == "FUNCTION" {
			resp["function"] = M{"state": state, "inactive": e.inactive}
		}
		return readSourceResp(resp, lines, ComputeETag(lines), c.rb)
	}
	if c.r.Method != http.MethodPut {
		return err405()
	}

	lines, tr, pkg := extractBodyLines(c.body, c.mb, false), upper(strVal(c.body, "transport")), upper(strVal(c.body, "packageName"))
	ifMatch, existing := strings.TrimSpace(c.r.Header.Get("If-Match")), b.sources[key]
	if existing == nil {
		if (typ == "CLASS" || typ == "INTERFACE") && (pkg == "" || pkg == "$TMP" || tr == "") {
			return errCode(http.StatusBadRequest, "INVALID_ARGUMENTS", "transportable packageName and transport required")
		}
		if ifMatch != "new" {
			return errConflict("new")
		}
		if typ == "INTERFACE" {
			shell := []string{"INTERFACE " + strings.ToLower(name) + " PUBLIC.", "ENDINTERFACE."}
			if len(lines) != 2 || !strings.EqualFold(strings.TrimSpace(lines[0]), shell[0]) || !strings.EqualFold(strings.TrimSpace(lines[1]), shell[1]) {
				return http.StatusConflict, M{"title": "SAP rejected the write", "detail": "New interface requires empty shell"}
			}
			et := b.seedSourceLocked(typ, name, pkg, lines, true, "")
			b.recordE071WithBehaviorLocked(c.mb, tr, "R3TR", "INTF", name)
			return okJSON(M{"status": "DEFINITION_CREATED", "etag": et, "transport": tr})
		}
		et := b.seedSourceLocked(typ, name, pkg, lines, true, "")
		if typ == "CLASS" {
			for p, pLines := range extractPartsMap(c.body["parts"]) {
				b.sources[key].parts[p], b.sources[key].partETag[p] = pLines, ComputeETag(pLines)
			}
		}
		b.recordE071WithBehaviorLocked(c.mb, tr, "R3TR", typ, name)
		return okJSON(M{"status": "CREATED_ACTIVE", "etag": et, "transport": tr})
	}

	if ifMatch != "" && !strings.EqualFold(ifMatch, existing.etag) {
		return errConflict(existing.etag)
	}
	if typ == "INTERFACE" {
		if b.cfg.RequireInterfacePrefix && !interfacePhase2NameRe.MatchString(name) {
			return errCode(http.StatusBadRequest, "INVALID_TARGET", "Interface name must match ^[ZY]IF_[A-Z0-9_]{1,26}$")
		}
		if pkg != "" {
			return errCode(http.StatusBadRequest, "INVALID_ARGUMENTS", "packageName must be omitted on phase 2 update")
		}
	}
	et := b.seedSourceLocked(typ, name, existing.pkg, lines, typ != "FUNCTION", existing.fg)
	b.recordE071WithBehaviorLocked(c.mb, tr, "R3TR", typ, name)
	resp := M{"status": cmp.Or(map[string]string{"INTERFACE": "INTERFACE_SOURCE_WRITTEN", "CLASS": "CLASS_SOURCE_WRITTEN", "FUNCTION": "UPDATED_INACTIVE"}[typ], "WRITTEN_ACTIVE"), "etag": et, "transport": tr}
	if typ == "FUNCTION" {
		resp["syntaxCheck"] = M{"checked": true, "status": "OK", "errors": []any{}, "warnings": []any{}}
	}
	return okJSON(resp)
}

func (b *Backend) handleClassPart(c *reqCtx, name, part string) (int, any) {
	e := b.sources["CLASS/"+name]
	if e == nil {
		return err404("Class not found")
	}
	switch c.r.Method {
	case http.MethodGet:
		return readSourceResp(M{"type": "CLASS", "name": name, "part": part}, e.parts[part], e.partETag[part], c.rb)
	case http.MethodPut, http.MethodPost:
		curETag := e.partETag[part]
		if ifMatch := strings.TrimSpace(c.r.Header.Get("If-Match")); ifMatch != "" && curETag != "" && !strings.EqualFold(ifMatch, curETag) {
			return errConflict(curETag)
		}
		lines := extractBodyLines(c.body, c.mb, false)
		et := ComputeETag(lines)
		e.parts[part], e.partETag[part] = slices.Clone(lines), et
		b.recordE071WithBehaviorLocked(c.mb, upper(strVal(c.body, "transport")), "R3TR", "CLAS", name)
		return okJSON(M{"name": name, "part": part, "status": map[bool]string{true: "TEST_CLASSES_WRITTEN", false: "CLASS_PART_WRITTEN"}[part == "testclasses"], "etag": et})
	}
	return err405()
}

func fakeLeadingIndent(line string) string {
	return line[:len(line)-len(strings.TrimLeft(line, " \t"))]
}

func extractFakeClassMethod(lines []string, method string) ([]string, int, int, bool) {
	if parsed, err := abap.ClassMethods(lines); err != nil {
		return nil, 0, 0, false
	} else if _, exists := parsed.Methods[method]; !exists {
		return nil, 0, 0, false
	}
	methodRe, endRe := regexp.MustCompile(`(?i)^\s*METHOD\s+`+regexp.QuoteMeta(method)+`\s*\.\s*$`), regexp.MustCompile(`(?i)^\s*ENDMETHOD\s*\.\s*$`)
	start, end := -1, -1
	for i, l := range lines {
		if start < 0 && methodRe.MatchString(l) {
			start = i
		} else if start >= 0 && endRe.MatchString(l) {
			end = i
			break
		}
	}
	if start < 0 || end < start {
		return nil, 0, 0, false
	}
	indent, out := fakeLeadingIndent(lines[start]), make([]string, end-start+1)
	for i, l := range lines[start : end+1] {
		out[i] = strings.TrimPrefix(l, indent)
	}
	return out, start, end, true
}

func spliceFakeClassMethod(classLines []string, start, end int, newLines []string) []string {
	indent, indented := fakeLeadingIndent(classLines[start]), make([]string, len(newLines))
	for i, l := range newLines {
		if indent != "" && l != "" && !strings.HasPrefix(l, "*") {
			l = indent + l
		}
		indented[i] = l
	}
	return slices.Concat(classLines[:start], indented, classLines[end+1:])
}

func (b *Backend) handleClassMethod(c *reqCtx, name, method string) (int, any) {
	e := b.sources["CLASS/"+name]
	if e == nil {
		return err404("Class not found")
	}
	mLines, start, end, ok := extractFakeClassMethod(e.lines, method)
	if !ok {
		return err404("Method not found")
	}
	curETag := ComputeETag(mLines)
	if c.r.Method == http.MethodGet {
		return readSourceResp(M{"type": "METHOD", "name": name + "." + method}, mLines, curETag, c.rb)
	}
	if c.r.Method != http.MethodPut {
		return err405()
	}
	if ifMatch := strings.TrimSpace(c.r.Header.Get("If-Match")); ifMatch != "" && !strings.EqualFold(ifMatch, curETag) {
		return errConflict(curETag)
	}
	newLines := extractBodyLines(c.body, c.mb, true)
	updated := spliceFakeClassMethod(e.lines, start, end, newLines)
	e.lines, e.active, e.etag = updated, slices.Clone(updated), ComputeETag(updated)
	tr := upper(strVal(c.body, "transport"))
	b.recordE071PartWithBehaviorLocked(c.mb, tr, "LIMU", "METH", name, "METH "+method)
	return okJSON(M{"status": "METHOD_WRITTEN", "etag": ComputeETag(newLines), "transport": tr})
}

func (b *Backend) lookupClassOrIntf(name string) (*sourceEntry, string) {
	if e := b.sources["CLASS/"+name]; e != nil {
		return e, "CLAS"
	}
	if e := b.sources["INTERFACE/"+name]; e != nil {
		return e, "INTF"
	}
	return nil, ""
}

func defaultOverviewMap(name, objType string) M {
	return M{"name": name, "objectType": objType, "methods": []any{}, "attributes": []any{}, "events": []any{}, "types": []any{}, "interfaces": []any{}, "aliases": []any{}, "parameters": []any{}}
}

func (b *Backend) handleOutline(c *reqCtx) (int, any) {
	name := upper(c.params[0])
	e, objType := b.lookupClassOrIntf(name)
	if e == nil {
		return err404("Class not found")
	}
	sliceOf := func(k string) []any {
		if e.overview != nil {
			if s, _ := e.overview[k].([]any); s != nil {
				return s
			}
		}
		return []any{}
	}
	methods, attrs, events, types := sliceOf("methods"), sliceOf("attributes"), sliceOf("events"), sliceOf("types")
	return okJSON(M{
		"objectType": objType, "objectName": name, "exists": true, "status": "OK",
		"info":    M{"objectType": objType, "objectName": name, "exists": true, "devclass": e.pkg, "author": b.cfg.User, "createdOn": "20261221"},
		"methods": methods, "attributes": attrs, "events": events, "types": types, "interfaces": []any{}, "aliases": []any{},
		"methodCount": len(methods), "attributeCount": len(attrs), "eventCount": len(events), "typeCount": len(types), "interfaceCount": 0, "aliasCount": 0,
	})
}

func (b *Backend) handleClassOverview(c *reqCtx) (int, any) {
	name := upper(c.params[0])
	e, objType := b.lookupClassOrIntf(name)
	if e == nil {
		return err404("Class not found")
	}
	if e.overview != nil {
		out := cloneMap(e.overview)
		out["name"], out["objectType"] = name, cmp.Or(strVal(out, "objectType"), objType)
		return okJSON(out)
	}
	out := defaultOverviewMap(name, objType)
	out["packageName"], out["description"], out["author"], out["createdOn"], out["final"], out["abstract"], out["inactive"] = e.pkg, e.shortTxt, b.cfg.User, "20261221", false, false, e.inactive
	return okJSON(out)
}

func (b *Backend) handleClassTexts(c *reqCtx) (int, any) {
	name := upper(c.params[0])
	e, objType := b.lookupClassOrIntf(name)
	if e == nil {
		return err404("Class not found")
	}
	if desc := strVal(c.body, "description"); desc != "" {
		e.shortTxt = desc
		if e.overview == nil {
			e.overview = defaultOverviewMap(name, objType)
		}
		e.overview["description"] = desc
	}
	return okJSON(M{"name": name, "objectType": objType, "description": e.shortTxt})
}

func (b *Backend) handleClassComponents(c *reqCtx) (int, any) {
	objType := map[bool]string{true: "INTERFACE", false: "CLASS"}[strings.HasPrefix(c.path, "/api/ide/interfaces/")]
	name := upper(c.params[0])
	e := b.sources[objType+"/"+name]
	if e == nil {
		return err404("Not found")
	}
	if e.overview == nil {
		e.overview = defaultOverviewMap(name, normTADIR(objType))
	}
	b.recordE071WithBehaviorLocked(c.mb, upper(strVal(c.body, "transport")), "R3TR", normTADIR(objType), name)

	var status, comment string
	switch {
	case strings.HasSuffix(c.path, "/visibility"):
		methodName, vis := upper(c.params[1]), upper(strVal(c.body, "visibility"))
		for _, item := range e.overview["methods"].([]any) {
			if m, ok := item.(M); ok && strings.EqualFold(strVal(m, "name"), methodName) {
				m["exposure"] = vis
			}
		}
		status, comment = "VISIBILITY_CHANGED", "* vis "+methodName+"="+vis
	case c.r.Method == http.MethodPost:
		compName, vis, kind := upper(cmp.Or(strVal(c.body, "component"), strVal(c.body, "name"))), cmp.Or(upper(strVal(c.body, "visibility")), "PUBLIC"), cmp.Or(upper(strVal(c.body, "kind")), "METHOD")
		key := cmp.Or(map[string]string{"ATTRIBUTE": "attributes", "EVENT": "events", "TYPE": "types"}[kind], "methods")
		list, _ := e.overview[key].([]any)
		e.overview[key] = append(list, M{"name": compName, "exposure": vis, "kind": kind, "static": false, "redefinition": false})
		status, comment = "COMPONENT_CREATED", "* component "+compName
	default:
		compName := upper(c.params[1])
		for _, k := range []string{"methods", "attributes", "events", "types"} {
			list, _ := e.overview[k].([]any)
			e.overview[k] = slices.DeleteFunc(slices.Clone(list), func(item any) bool { m, _ := item.(M); return strings.EqualFold(strVal(m, "name"), compName) })
		}
		status, comment = "COMPONENT_DELETED", "* deleted "+compName
	}
	e.lines = append(e.lines, comment)
	e.etag = ComputeETag(e.lines)
	return okJSON(M{"name": name, "status": status, "etag": e.etag, "sourceVerified": true})
}

func (b *Backend) structureWriteResp(e *ddicEntry, op, tr string) (int, any) {
	return okJSON(M{
		"structureName": e.name, "operation": op, "packageName": e.pkg, "request": tr, "task": b.ownTaskForLocked(tr),
		"activationRc": 0, "activationLog": []any{}, "hash": e.hash,
		"structure": M{"name": e.name, "description": e.description, "enhancementCategory": e.enhCategory, "packageName": e.pkg, "components": e.components},
	})
}

func (b *Backend) handleCreateStructure(c *reqCtx) (int, any) {
	name, pkg := upper(strVal(c.body, "name")), upper(strVal(c.body, "packageName"))
	if pkg == "" || pkg == "$TMP" {
		return errCode(http.StatusBadRequest, "PACKAGE_REQUIRED", "transportable package required")
	}
	comps, desc, enh := toMapSlice(c.body["components"]), strVal(c.body, "description"), cmp.Or(strVal(c.body, "enhancementCategory"), "1")
	e := &ddicEntry{typ: "STRUCTURE", name: name, pkg: pkg, hash: computeHash(M{"description": desc, "enhancementCategory": enh, "components": comps}), tableClass: "INTTAB", description: desc, enhCategory: enh, components: comps}
	b.ddic["STRUCTURE/"+name], b.tadir["TABL/"+name] = e, pkg
	tr := upper(c.r.Header.Get("X-SAP-Transport"))
	b.recordE071WithBehaviorLocked(c.mb, tr, "R3TR", "TABL", name)
	return b.structureWriteResp(e, "created", tr)
}

func (b *Backend) handleStructureItem(c *reqCtx) (int, any) {
	name := upper(c.params[0])
	e := b.ddic["STRUCTURE/"+name]
	if e == nil {
		return err404("Structure not found")
	}
	switch c.r.Method {
	case http.MethodGet:
		return okJSON(M{"name": e.name, "packageName": e.pkg, "hash": e.hash, "tableClass": e.tableClass, "inactiveVersion": e.inactiveVersion, "components": e.components, "description": e.description, "enhancementCategory": e.enhCategory})
	case http.MethodPut, http.MethodPatch:
		curETag := `"` + strings.ToLower(e.hash) + `"`
		if ifMatch := strings.TrimSpace(c.r.Header.Get("If-Match")); ifMatch != "" && !strings.EqualFold(ifMatch, curETag) {
			return errConflict(curETag)
		}
		if comps := toMapSlice(c.body["components"]); len(comps) > 0 {
			e.components = comps
		} else if ops, ok := c.body["operations"].([]any); ok {
			for _, raw := range ops {
				if m, _ := raw.(M); strVal(m, "op") == "add" {
					if comp, ok := m["component"].(M); ok {
						e.components = append(e.components, cloneMap(comp))
					}
				}
			}
		}
		e.description = cmp.Or(strVal(c.body, "description"), e.description)
		e.hash = computeHash(M{"description": e.description, "enhancementCategory": e.enhCategory, "components": e.components})
		tr := upper(cmp.Or(c.r.Header.Get("X-SAP-Transport"), strVal(c.body, "transport")))
		b.recordE071WithBehaviorLocked(c.mb, tr, "R3TR", "TABL", name)
		return b.structureWriteResp(e, "updated", tr)
	}
	return err405()
}

func fakeUTF16Len(s string) (units int) {
	for _, r := range s {
		units++
		if r > 0xffff {
			units++
		}
	}
	return
}

func firstDisallowedKey[V any](m map[string]V, allowed ...string) string {
	for k := range m {
		if !slices.Contains(allowed, k) {
			return k
		}
	}
	return ""
}

type ruleCheck struct {
	bad bool
	msg string
}

func firstRuleErr(checks ...ruleCheck) string {
	for _, c := range checks {
		if c.bad {
			return c.msg
		}
	}
	return ""
}

func normalizeFakeMSAGTables(name string, raw map[string][]map[string]string, curMaster string) (map[string][]map[string]string, string, string) {
	if bad := firstDisallowedKey(raw, "T100A", "T100"); bad != "" {
		return nil, "", "unsupported MSAG section: " + bad
	}
	if len(raw["T100A"]) != 1 {
		return nil, "", "T100A must have exactly one row"
	}
	head := raw["T100A"][0]
	stext, ml, badHead := strings.TrimRightFunc(head["STEXT"], unicode.IsSpace), upper(head["MASTERLANG"]), firstDisallowedKey(head, "ARBGB", "MASTERLANG", "STEXT")
	if err := firstRuleErr(
		ruleCheck{badHead != "", "unsupported T100A field: " + badHead},
		ruleCheck{upper(head["ARBGB"]) != "" && upper(head["ARBGB"]) != name, "T100A-ARBGB does not match " + name},
		ruleCheck{strings.TrimSpace(stext) == "", "T100A-STEXT is required"},
		ruleCheck{fakeUTF16Len(stext) > 60, "T100A-STEXT exceeds 60 characters"},
		ruleCheck{ml != "" && !fakeMsagLangRe.MatchString(ml), "invalid T100A-MASTERLANG"},
		ruleCheck{curMaster != "" && ml != "" && ml != curMaster, "changing MASTERLANG is not supported"},
	); err != "" {
		return nil, "", err
	}
	ml = cmp.Or(ml, curMaster, "R")

	seen, msgRows := make(map[string]bool, len(raw["T100"])), make([]map[string]string, 0, len(raw["T100"]))
	for _, r := range raw["T100"] {
		rawNum, text, badCol := strings.TrimSpace(r["MSGNR"]), strings.TrimRightFunc(r["TEXT"], unicode.IsSpace), firstDisallowedKey(r, "SPRSL", "ARBGB", "MSGNR", "TEXT")
		num := padMsgNr(rawNum)
		if err := firstRuleErr(
			ruleCheck{badCol != "", "unsupported T100 field: " + badCol},
			ruleCheck{upper(r["ARBGB"]) != "" && upper(r["ARBGB"]) != name, "T100-ARBGB does not match " + name},
			ruleCheck{upper(r["SPRSL"]) != "" && upper(r["SPRSL"]) != ml, "only master language messages are supported"},
			ruleCheck{!fakeMsagNumRe.MatchString(rawNum), "MSGNR must be 1 to 3 digits"},
			ruleCheck{seen[num], "duplicate MSGNR: " + num},
			ruleCheck{fakeUTF16Len(text) > 73, "T100-TEXT exceeds 73 characters"},
		); err != "" {
			return nil, "", err
		}
		seen[num] = true
		row := map[string]string{"SPRSL": ml, "ARBGB": name, "MSGNR": num}
		if text != "" {
			row["TEXT"] = text
		}
		msgRows = append(msgRows, row)
	}
	sort.Slice(msgRows, func(i, j int) bool { return msgRows[i]["MSGNR"] < msgRows[j]["MSGNR"] })
	out := map[string][]map[string]string{"T100A": {{"ARBGB": name, "MASTERLANG": ml, "STEXT": stext}}}
	if len(msgRows) > 0 {
		out["T100"] = msgRows
	}
	return out, ml, ""
}

func ddicSnapshot(e *ddicEntry) M {
	snap := M{"name": e.name, "type": e.typ, "packageName": e.pkg, "hash": e.hash, "tables": cloneTables(e.tables)}
	if e.inactiveVersion {
		snap["inactiveVersion"] = true
	}
	return snap
}

func msagTransportErr(pkg, tr string) (int, any) {
	if pkg != "$TMP" && tr == "" {
		return errDetail(http.StatusBadRequest, "Bad request", "X-SAP-Transport is required")
	}
	if pkg == "$TMP" && tr != "" {
		return errDetail(http.StatusBadRequest, "Bad request", "Omit X-SAP-Transport for $TMP")
	}
	return 0, nil
}

func (b *Backend) msagBlockedErr(name string, kept map[string]bool) (int, any) {
	var details []string
	for _, num := range slices.Sorted(maps.Keys(b.msagMsgBlocked[name])) {
		if !kept[num] {
			details = append(details, b.msagMsgBlocked[name][num])
		}
	}
	if len(details) > 0 {
		return errDetail(http.StatusConflict, "SAP rejected the write", strings.Join(details, "; "))
	}
	return 0, nil
}

func (b *Backend) recordDDICTransportLocked(mb *MutationBehavior, tr, typ, name string, isMSAG bool) (string, string) {
	if tr == "" {
		return "", ""
	}
	reqOut, taskOut := b.parentRequestForLocked(tr), b.ownTaskForLocked(tr)
	recordTR := tr
	if !isMSAG && taskOut != "" {
		recordTR = taskOut
	}
	b.recordE071WithBehaviorLocked(mb, recordTR, "R3TR", normTADIR(typ), name)
	return reqOut, taskOut
}

func (b *Backend) validateENHOWrite(method, pkg string, existing *ddicEntry, tbls map[string][]map[string]string) (int, any) {
	if pkg == "$TMP" {
		return errCode(http.StatusBadRequest, "PACKAGE_REQUIRED", "ENHO in $TMP is forbidden")
	}
	headers := tbls["ENHO"]
	if len(headers) != 1 {
		return errCode(http.StatusBadRequest, "INVALID_DDIC_DEFINITION", "ENHO header row is required")
	}
	spot := upper(headers[0]["SPOT_NAME"])
	if err := firstRuleErr(
		ruleCheck{upper(headers[0]["TOOL"]) != "BADI_IMPL", "Only TOOL=BADI_IMPL is supported"},
		ruleCheck{spot == "", "SPOT_NAME is required"},
		ruleCheck{method == http.MethodPut && existing != nil && len(existing.tables["ENHO"]) == 1 && upper(existing.tables["ENHO"][0]["SPOT_NAME"]) != "" && upper(existing.tables["ENHO"][0]["SPOT_NAME"]) != spot, "Changing SPOT_NAME is forbidden"},
	); err != "" {
		return errCode(http.StatusBadRequest, "INVALID_DDIC_DEFINITION", err)
	}
	for _, row := range tbls["ENH_BADI_IMPL_DATA"] {
		implName, badi := upper(row["IMPL_NAME"]), upper(row["BADI_NAME"])
		if err := firstRuleErr(
			ruleCheck{implName == "" || (!strings.HasPrefix(implName, "Z") && !strings.HasPrefix(implName, "Y")), "IMPL_NAME must start with Z or Y"},
			ruleCheck{row["ACTIVE"] != "" && row["ACTIVE"] != "X", "ACTIVE must be X or empty"},
			ruleCheck{row["IS_DEFAULT"] != "" && row["IS_DEFAULT"] != "X", "IS_DEFAULT must be X or empty"},
		); err != "" {
			return errCode(http.StatusBadRequest, "INVALID_DDIC_DEFINITION", err)
		}
		if b.enhoFilteredBAdIs[badi] {
			return http.StatusConflict, M{"title": "SAP rejected the write", "code": 42, "detail": "BAdI with filters is not supported: " + badi}
		}
		if reason := b.enhoInvalidClass[upper(row["IMPL_CLASS"])]; reason != "" {
			return http.StatusBadRequest, M{"title": "Bad request", "detail": reason}
		}
	}
	return 0, nil
}

func (b *Backend) handleDDIC(c *reqCtx) (int, any) {
	typ, name := upper(c.params[0]), upper(c.params[1])
	key, tr, isMSAG, isENHO := typ+"/"+name, upper(c.r.Header.Get("X-SAP-Transport")), typ == "MSAG", typ == "ENHO"
	notFound := func() (int, any) {
		if isMSAG {
			return http.StatusNotFound, M{"status": 404, "title": "Object not found", "detail": "Message class not found: " + name, "rfcKey": "NOT_FOUND"}
		}
		return errDetail(http.StatusNotFound, "Object not found", "DDIC object not found")
	}

	if c.r.Method == http.MethodGet {
		e := b.ddic[key]
		if e == nil {
			return notFound()
		}
		c.w.Header().Set("ETag", `"`+strings.ToLower(e.hash)+`"`)
		return okJSON(ddicSnapshot(e))
	}
	if c.r.Method != http.MethodPost && c.r.Method != http.MethodPut && c.r.Method != http.MethodDelete {
		return err405()
	}
	if isMSAG && !b.bridgeCaps["messageClassWrite"] {
		return errDetail(http.StatusConflict, "SAP rejected the write", "Bridge capability messageClassWrite is not installed")
	}

	ifMatch := strings.TrimSpace(c.r.Header.Get("If-Match"))
	if c.r.Method == http.MethodDelete {
		e := b.ddic[key]
		if e == nil {
			return notFound()
		}
		curETag := `"` + strings.ToLower(e.hash) + `"`
		switch {
		case isMSAG && ifMatch == "":
			return errDetail(http.StatusBadRequest, "Bad request", "If-Match header is required")
		case isMSAG && !strings.EqualFold(ifMatch, curETag):
			return errConflict(curETag)
		case isENHO && tr == "":
			return errCode(http.StatusBadRequest, "TRANSPORT_REQUIRED", "X-SAP-Transport is required for ENHO deletion")
		case isENHO && e.pkg == "$TMP":
			return errCode(http.StatusBadRequest, "PACKAGE_REQUIRED", "ENHO in $TMP cannot be deleted via DDIC API")
		case isENHO && ifMatch == "":
			return errCode(http.StatusBadRequest, "INVALID_ETAG", "If-Match is required for ENHO deletion")
		case isENHO && !strings.EqualFold(ifMatch, curETag):
			return errConflict(curETag)
		case isENHO && len(e.tables["ENHO"]) == 1 && upper(e.tables["ENHO"][0]["TOOL"]) != "" && upper(e.tables["ENHO"][0]["TOOL"]) != "BADI_IMPL":
			return errCode(http.StatusBadRequest, "INVALID_DDIC_DEFINITION", "Only TOOL=BADI_IMPL is supported")
		}
		if isMSAG {
			if st, p := msagTransportErr(e.pkg, tr); st != 0 {
				return st, p
			}
			if st, p := b.msagBlockedErr(name, nil); st != 0 {
				return st, p
			}
			delete(b.msags, name)
		}
		delete(b.ddic, key)
		delete(b.tadir, normTADIR(typ)+"/"+name)
		reqOut, taskOut := b.recordDDICTransportLocked(c.mb, tr, typ, name, isMSAG)
		return okJSON(M{"type": typ, "name": name, "operation": "deleted", "packageName": e.pkg, "request": reqOut, "task": taskOut, "log": []any{}})
	}

	pkg, existing, curMaster := upper(strVal(c.body, "packageName")), b.ddic[key], ""
	if c.r.Method == http.MethodPost {
		switch {
		case pkg == "" || pkg == "$TMP":
			return errCode(http.StatusBadRequest, "PACKAGE_REQUIRED", "transportable package required")
		case isMSAG && tr == "":
			return errDetail(http.StatusBadRequest, "Bad request", "X-SAP-Transport is required")
		case isMSAG && existing != nil:
			return errDetail(http.StatusConflict, "SAP rejected the write", "Message class already exists: "+name)
		case isENHO && tr == "":
			return errCode(http.StatusBadRequest, "TRANSPORT_REQUIRED", "X-SAP-Transport is required for ENHO")
		}
	} else {
		switch {
		case isENHO && tr == "":
			return errCode(http.StatusBadRequest, "TRANSPORT_REQUIRED", "X-SAP-Transport is required for ENHO")
		case isENHO && ifMatch == "":
			return errCode(http.StatusBadRequest, "INVALID_ETAG", "If-Match is required for ENHO")
		case existing == nil && isMSAG:
			return notFound()
		}
		if existing != nil {
			curETag := `"` + strings.ToLower(existing.hash) + `"`
			if isMSAG && ifMatch == "" {
				return errDetail(http.StatusBadRequest, "Bad request", "If-Match header is required")
			}
			if ifMatch != "" && !strings.EqualFold(ifMatch, curETag) {
				return errConflict(curETag)
			}
			pkg = existing.pkg
			if isMSAG {
				if st, p := msagTransportErr(pkg, tr); st != 0 {
					return st, p
				}
				if hdr := existing.tables["T100A"]; len(hdr) == 1 {
					curMaster = upper(hdr[0]["MASTERLANG"])
				}
			}
		}
	}

	tbls := extractStringTables(c.body["tables"])
	activationRc, activationLog, warnings, inactiveVersion := 0, []any{}, []any{}, false
	if isMSAG {
		var masterLang, errMsg string
		if tbls, masterLang, errMsg = normalizeFakeMSAGTables(name, tbls, curMaster); errMsg != "" {
			return errDetail(http.StatusBadRequest, "Bad request", errMsg)
		}
		if c.r.Method == http.MethodPut && len(b.msagMsgBlocked[name]) > 0 {
			kept := map[string]bool{}
			for _, row := range tbls["T100"] {
				kept[row["MSGNR"]] = true
			}
			if st, p := b.msagBlockedErr(name, kept); st != 0 {
				return st, p
			}
		}
		b.syncMSAGLocked(name, masterLang, tbls["T100"])
	}
	if isENHO {
		if st, p := b.validateENHOWrite(c.r.Method, pkg, existing, tbls); st != 0 {
			return st, p
		}
		if msg := b.enhoInactiveSave[name]; msg != "" {
			activationRc, inactiveVersion, activationLog, warnings = 50, true, []any{msg}, []any{msg}
		}
	}

	h := computeHash(tbls)
	entry := &ddicEntry{typ: typ, name: name, pkg: pkg, hash: h, tables: tbls, inactiveVersion: inactiveVersion}
	b.ddic[key], b.tadir[normTADIR(typ)+"/"+name] = entry, pkg
	reqOut, taskOut := b.recordDDICTransportLocked(c.mb, tr, typ, name, isMSAG)
	op := map[bool]string{true: "created", false: "updated"}[c.r.Method == http.MethodPost]
	c.w.Header().Set("ETag", `"`+strings.ToLower(h)+`"`)
	return okJSON(M{
		"name": name, "type": typ, "operation": op, "packageName": pkg, "hash": h,
		"request": reqOut, "task": taskOut, "activationRc": activationRc, "activationLog": activationLog, "warnings": warnings, "object": ddicSnapshot(entry),
	})
}

func (b *Backend) handleObjectPackage(c *reqCtx) (int, any) {
	kind, name := normTADIR(c.params[0]), upper(c.params[1])
	oldPkg, newPkg, tr := cmp.Or(b.tadir[kind+"/"+name], b.cfg.DefaultPkg), upper(cmp.Or(strVal(c.body, "newPackage"), strVal(c.body, "packageName"))), upper(strVal(c.body, "transport"))
	b.tadir[kind+"/"+name] = newPkg
	if e := b.sources[normSourceType(kind)+"/"+name]; e != nil {
		e.pkg = newPkg
	}
	b.recordE071WithBehaviorLocked(c.mb, tr, "R3TR", kind, name)
	var trOut any
	if tr != "" {
		trOut = tr
	}
	return okJSON(M{"type": kind, "name": name, "oldPackage": oldPkg, "newPackage": newPkg, "transport": trOut})
}

func (b *Backend) handleObjectDelete(c *reqCtx) (int, any) {
	kind, name := normTADIR(c.params[0]), upper(c.params[1])
	delete(b.tadir, kind+"/"+name)
	delete(b.sources, normSourceType(kind)+"/"+name)
	return okJSON(M{"name": name, "status": "OBJECT_DELETED"})
}

func unescape(s string) string {
	if u, err := url.PathUnescape(s); err == nil {
		return u
	}
	return s
}

func toLines(v any) []string {
	switch x := v.(type) {
	case []string:
		return slices.Clone(x)
	case []any:
		out := make([]string, 0, len(x))
		for _, item := range x {
			if s, ok := item.(string); ok {
				out = append(out, s)
			}
		}
		return out
	case string:
		if x != "" {
			return strings.Split(strings.ReplaceAll(x, "\r\n", "\n"), "\n")
		}
	}
	return nil
}

func toMapSlice(v any) []M {
	raw, _ := v.([]any)
	out := make([]M, 0, len(raw))
	for _, item := range raw {
		if m, ok := item.(M); ok {
			out = append(out, cloneMap(m))
		}
	}
	return out
}

func extractPartsMap(v any) map[string][]string {
	raw, ok := v.(M)
	if !ok {
		return nil
	}
	out := make(map[string][]string, len(raw))
	for k, item := range raw {
		out[strings.ToLower(k)] = toLines(item)
	}
	return out
}

func extractStringTables(v any) map[string][]map[string]string {
	raw, ok := v.(M)
	if !ok {
		return map[string][]map[string]string{}
	}
	out := make(map[string][]map[string]string, len(raw))
	for tName, tVal := range raw {
		rowsAny, _ := tVal.([]any)
		rows := make([]map[string]string, 0, len(rowsAny))
		for _, rAny := range rowsAny {
			rMap, _ := rAny.(M)
			row := make(map[string]string, len(rMap))
			for rk, rv := range rMap {
				row[rk] = fmt.Sprint(rv)
			}
			rows = append(rows, row)
		}
		out[tName] = rows
	}
	return out
}

func matchesWhere(row map[string]string, where string) bool {
	trimmed := strings.TrimSpace(where)
	if trimmed == "" {
		return true
	}
	for _, branch := range orSplitRe.Split(trimmed, -1) {
		matches := whereEqRe.FindAllStringSubmatch(branch, -1)
		if len(matches) > 0 && !slices.ContainsFunc(matches, func(m []string) bool {
			return len(m) == 3 && !strings.EqualFold(row[strings.ToUpper(m[1])], strings.ToUpper(m[2]))
		}) {
			return true
		}
	}
	return false
}

func matchSimpleWildcard(pattern, s string) bool {
	if !strings.Contains(pattern, "*") {
		return strings.Contains(s, pattern)
	}
	parts := strings.Split(pattern, "*")
	if (parts[0] != "" && !strings.HasPrefix(s, parts[0])) || (parts[len(parts)-1] != "" && !strings.HasSuffix(s, parts[len(parts)-1])) {
		return false
	}
	idx := 0
	for _, p := range parts {
		if p == "" {
			continue
		}
		pos := strings.Index(s[idx:], p)
		if pos < 0 {
			return false
		}
		idx += pos + len(p)
	}
	return true
}
