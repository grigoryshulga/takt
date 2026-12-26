package sap

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

const (
	testUser      = "TESTUSER"
	testPassword  = "test-password"
	testSystem    = "DEV"
	testTransport = "RD0K900001"
	testTask      = "RD0K900002"
)

type recordedReq struct {
	Method, Path, Query string
	Headers             http.Header
	Body                Object
}

type fakeSAP struct {
	mu           sync.Mutex
	reqs         []recordedReq
	sources      map[string][]string
	funcActive   map[string][]string
	funcInactive map[string][]string
	ddic         map[string]Object
	structures   map[string]Object
	overviews    map[string]Object
	packages     map[string]Object // DEVCLASS -> {PARENTCL, PDEVCLASS}
	tadir        map[string]string // KIND/NAME -> pkg
	funcGroups   map[string]Object
	newModReq    map[string]Object
	editorBuf    map[string]Object
	capabilities Object
	installed    []string
	missing      []any
	locked       bool
	ownLock      bool
	lockOwner    string
	unsupported  bool
	pkg          string
	ctsEntries   []any
	transports   map[string]Object // TRKORR -> header
	e070Rows     []Object
	trObjects    map[string][]any
	syntaxRes    Object
	activateRes  Object
	onReq        func(w http.ResponseWriter, r *http.Request, body Object) bool
}

func newFakeSAP() *fakeSAP {
	return &fakeSAP{
		sources:      map[string][]string{},
		funcActive:   map[string][]string{},
		funcInactive: map[string][]string{},
		ddic:         map[string]Object{},
		structures:   map[string]Object{},
		overviews:    map[string]Object{},
		packages:     map[string]Object{"ZPKG": {"DEVCLASS": "ZPKG", "PARENTCL": "", "PDEVCLASS": "ZDEV"}},
		tadir:        map[string]string{},
		funcGroups:   map[string]Object{},
		newModReq:    map[string]Object{},
		editorBuf:    map[string]Object{},
		capabilities: Object{
			"ddicWrite": true, "ddicDelete": true, "structureWrite": true, "messageClassWrite": true,
			"badiImplementation": true, "maintenanceDialog": true, "classTexts": true, "parameterTexts": true,
			"classCheck": true, "methodCreate": true, "methodRedefine": true, "methodVisibility": true,
			"functionBuffer": true, "functionInactive": true,
		},
		installed: []string{"Z_MCP_DELETE_OBJECT", "Z_MCP_DDIC_WRITE"},
		missing:   []any{},
		pkg:       "ZPKG",
		transports: map[string]Object{
			testTransport: {"trkorr": testTransport, "status": "D", "strkorr": "", "user": testUser, "text": "Dev transport"},
			testTask:      {"trkorr": testTask, "status": "D", "strkorr": testTransport, "user": testUser, "text": "Dev task"},
		},
		e070Rows: []Object{
			{"TRKORR": testTransport, "TRFUNCTION": "K", "TRSTATUS": "D", "STRKORR": "", "AS4USER": testUser},
			{"TRKORR": testTask, "TRFUNCTION": "S", "TRSTATUS": "D", "STRKORR": testTransport, "AS4USER": testUser},
		},
		trObjects: map[string][]any{},
	}
}

func (f *fakeSAP) snapshot() []recordedReq {
	f.mu.Lock()
	defer f.mu.Unlock()
	return slices.Clone(f.reqs)
}

func (f *fakeSAP) recordCTS(part any) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.ctsEntries = append(f.ctsEntries, Object{"trkorr": testTransport, "task": testTask, "owner": testUser, "modifiable": true, "part": part})
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

func writeAbsent(w http.ResponseWriter, detail, rfcKey string) {
	body := Object{"status": float64(http.StatusNotFound), "title": "Object not found", "detail": detail}
	if rfcKey != "" {
		body["rfcKey"] = rfcKey
	}
	writeJSON(w, http.StatusNotFound, body)
}

func testHash(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

func testETag(ls []string) string { return sourceETag(ls) }

func (f *fakeSAP) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	var body Object
	if r.Body != nil {
		if raw, err := io.ReadAll(r.Body); err == nil && len(raw) > 0 {
			_ = json.Unmarshal(raw, &body)
		}
	}
	f.mu.Lock()
	f.reqs = append(f.reqs, recordedReq{r.Method, r.URL.EscapedPath(), r.URL.RawQuery, r.Header.Clone(), body})
	hook := f.onReq
	f.mu.Unlock()
	if hook != nil && hook(w, r, body) {
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	p := r.URL.Path
	switch {
	case r.Method == http.MethodGet && p == "/api/ide/bridge/status":
		writeJSON(w, 200, Object{"group": "ZMCP_BRIDGE", "installed": f.installed, "missing": f.missing, "capabilities": f.capabilities})
	case r.Method == http.MethodGet && strings.HasPrefix(p, "/api/ide/locks/"):
		parts := strings.SplitN(strings.TrimPrefix(p, "/api/ide/locks/"), "/", 2)
		if len(parts) != 2 {
			writeJSON(w, 404, Object{})
			return
		}
		var owner any
		if f.locked {
			owner = f.lockOwner
			if owner == "" {
				owner = condStr(f.ownLock, testUser, "OTHERUSER")
			}
		}
		writeJSON(w, 200, Object{"type": parts[0], "name": parts[1], "locked": f.locked, "owner": owner, "own": f.ownLock})
	case r.Method == http.MethodPost && p == "/api/ide/objects/transport-status":
		var out []any
		for _, item := range list(body, "objects") {
			o := item.(Object)
			entries := f.ctsEntries
			if entries == nil {
				entries = []any{}
			}
			out = append(out, Object{"type": o["type"], "name": o["name"], "packageName": f.pkg, "supported": !f.unsupported, "entries": entries})
		}
		writeJSON(w, 200, out)
	case r.Method == http.MethodGet && p == "/api/ide/tables/E070/data":
		where := r.URL.Query().Get("where")
		rows := f.e070Rows
		if m := regexp.MustCompile(`TRKORR = '([^']+)'`).FindStringSubmatch(where); m != nil {
			tr := m[1]
			rows = nil
			for _, row := range f.e070Rows {
				if str(row, "TRKORR") == tr || str(row, "STRKORR") == tr {
					rows = append(rows, row)
				}
			}
		}
		writeJSON(w, 200, Object{"name": "E070", "rows": rows})
	case r.Method == http.MethodGet && p == "/api/ide/tables/TDEVC/data":
		where := r.URL.Query().Get("where")
		rows := []Object{}
		for _, m := range regexp.MustCompile(`DEVCLASS = '([^']+)'`).FindAllStringSubmatch(where, -1) {
			if row, ok := f.packages[m[1]]; ok {
				rows = append(rows, row)
			}
		}
		writeJSON(w, 200, Object{"name": "TDEVC", "rows": rows})
	case r.Method == http.MethodGet && p == "/api/ide/transports":
		var listOut []any
		for _, h := range f.transports {
			listOut = append(listOut, h)
		}
		writeJSON(w, 200, listOut)
	case r.Method == http.MethodGet && strings.HasPrefix(p, "/api/ide/transports/") && strings.HasSuffix(p, "/objects"):
		tr := strings.TrimSuffix(strings.TrimPrefix(p, "/api/ide/transports/"), "/objects")
		rows := f.trObjects[tr]
		if rows == nil {
			rows = []any{}
		}
		writeJSON(w, 200, rows)
	case r.Method == http.MethodGet && strings.HasPrefix(p, "/api/ide/transports/"):
		tr := strings.TrimPrefix(p, "/api/ide/transports/")
		if h, ok := f.transports[tr]; ok {
			writeJSON(w, 200, h)
			return
		}
		writeAbsent(w, "Transport not found", "NOT_FOUND")
	case r.Method == http.MethodGet && p == "/api/ide/objects/search":
		q, kind := upperTrim(r.URL.Query().Get("q")), upperTrim(r.URL.Query().Get("type"))
		rows := []any{}
		if pkg, ok := f.tadir[kind+"/"+q]; ok {
			rows = append(rows, Object{"name": q, "type": kind, "devclass": pkg, "description": ""})
		}
		writeJSON(w, 200, rows)
	case r.Method == http.MethodPost && strings.HasPrefix(p, "/api/ide/check/"):
		if f.syntaxRes != nil {
			writeJSON(w, 200, f.syntaxRes)
			return
		}
		_, prog, _ := strings.Cut(strings.TrimPrefix(p, "/api/ide/check/"), "/")
		src := condStr(body != nil, "BUFFER", "REPOSITORY")
		writeJSON(w, 200, Object{"subrc": float64(0), "status": "OK", "checkedSource": src, "program": prog, "errors": []any{}, "warnings": []any{}})
	case r.Method == http.MethodPost && strings.HasPrefix(p, "/api/ide/activate/"):
		parts := strings.Split(strings.TrimPrefix(p, "/api/ide/activate/"), "/")
		if f.activateRes != nil {
			writeJSON(w, 200, f.activateRes)
			return
		}
		writeJSON(w, 200, Object{"name": parts[len(parts)-1], "status": "ACTIVATED", "errors": []any{}})
	case r.Method == http.MethodGet && strings.HasPrefix(p, "/api/ide/source/FUNCTION/"):
		name, _ := url.PathUnescape(strings.TrimPrefix(p, "/api/ide/source/FUNCTION/"))
		st := r.URL.Query().Get("state")
		if st == "" {
			st = "LATEST"
		}
		var ls []string
		resState := "ACTIVE"
		hasInact := f.funcInactive[name] != nil
		switch st {
		case "INACTIVE":
			ls, resState = f.funcInactive[name], "INACTIVE"
		case "ACTIVE":
			ls, resState = f.funcActive[name], "ACTIVE"
		default:
			if hasInact {
				ls, resState = f.funcInactive[name], "INACTIVE"
			} else {
				ls, resState = f.funcActive[name], "ACTIVE"
			}
		}
		if ls == nil {
			writeAbsent(w, "Function not found", "FUNCTION_NOT_FOUND")
			return
		}
		writeJSON(w, 200, Object{"name": name, "type": "FUNCTION", "group": "ZTEST_FG", "lines": ls, "etag": testETag(ls), "function": Object{"state": resState, "inactive": hasInact}})
	case r.Method == http.MethodGet && strings.HasPrefix(p, "/api/ide/source/"):
		key := strings.TrimPrefix(p, "/api/ide/source/")
		ls, ok := f.sources[key]
		if !ok {
			writeAbsent(w, "Source not found", "OBJECT_NOT_EXISTING")
			return
		}
		kind, rest, _ := strings.Cut(key, "/")
		resp := Object{"type": kind, "name": rest, "lines": ls, "etag": testETag(ls)}
		if parts := strings.Split(key, "/"); len(parts) == 4 && parts[2] == "part" {
			resp["name"], resp["part"] = parts[1], parts[3]
		} else if len(parts) == 4 && parts[2] == "method" {
			resp["type"], resp["name"] = "METHOD", parts[1]+"."+parts[3]
		} else if len(parts) == 4 && parts[2] == "section" {
			resp["name"], resp["section"] = parts[1], parts[3]
		}
		writeJSON(w, 200, resp)
	case r.Method == http.MethodPut && strings.HasPrefix(p, "/api/ide/source/"):
		key := strings.TrimPrefix(p, "/api/ide/source/")
		ls := extractStringSlice(body["lines"])
		parts := strings.Split(key, "/")
		if parts[0] == "FUNCTION" {
			f.funcInactive[parts[1]] = ls
			f.ctsEntries = append(f.ctsEntries, Object{"trkorr": testTransport, "task": testTask, "owner": testUser, "modifiable": true, "part": nil})
			writeJSON(w, 200, Object{"status": "UPDATED_INACTIVE", "etag": testETag(ls), "syntaxCheck": Object{"checked": true, "errors": []any{}}})
			return
		}
		f.sources[key] = ls
		if len(parts) == 4 && parts[2] == "part" {
			part := parts[3]
			f.ctsEntries = append(f.ctsEntries, Object{"trkorr": testTransport, "task": testTask, "owner": testUser, "modifiable": true, "part": classPartKeys[part]})
			writeJSON(w, 200, Object{"name": parts[1], "part": part, "status": classPartStatus(part), "etag": testETag(ls), "activation": Object{"status": "ACTIVATED", "errors": []any{}}})
			return
		}
		var ctsPart any
		if len(parts) == 4 && parts[2] == "method" {
			ctsPart = "METH " + parts[3]
		} else if len(parts) == 4 && parts[2] == "section" {
			ctsPart = sectionKeys[parts[3]]
		}
		f.ctsEntries = append(f.ctsEntries, Object{"trkorr": testTransport, "task": testTask, "owner": testUser, "modifiable": true, "part": ctsPart})
		writeJSON(w, 200, Object{"status": "WRITTEN_ACTIVE", "etag": testETag(ls)})
	case r.Method == http.MethodGet && strings.HasPrefix(p, "/api/ide/ddic/"):
		key := strings.TrimPrefix(p, "/api/ide/ddic/")
		if v, ok := f.ddic[key]; ok {
			writeJSON(w, 200, v)
			return
		}
		writeAbsent(w, "DDIC missing", "NOT_FOUND")
	case r.Method == http.MethodGet && strings.HasPrefix(p, "/api/ide/structures/"):
		name := strings.TrimPrefix(p, "/api/ide/structures/")
		if v, ok := f.structures[name]; ok {
			writeJSON(w, 200, v)
			return
		}
		writeAbsent(w, "Structure missing", "NOT_FOUND")
	case r.Method == http.MethodGet && strings.HasPrefix(p, "/api/ide/class/") && strings.HasSuffix(p, "/overview"):
		name := strings.TrimSuffix(strings.TrimPrefix(p, "/api/ide/class/"), "/overview")
		if v, ok := f.overviews[name]; ok {
			writeJSON(w, 200, v)
			return
		}
		writeAbsent(w, "Class overview missing", "NOT_FOUND")
	case r.Method == http.MethodGet && strings.HasPrefix(p, "/api/ide/function-groups/") && strings.HasSuffix(p, "/new-module-request"):
		fg := strings.TrimSuffix(strings.TrimPrefix(p, "/api/ide/function-groups/"), "/new-module-request")
		if v, ok := f.newModReq[fg]; ok {
			writeJSON(w, 200, v)
			return
		}
		writeAbsent(w, "FG missing", "NOT_FOUND")
	case r.Method == http.MethodGet && strings.HasPrefix(p, "/api/ide/function-groups/"):
		fg := strings.TrimPrefix(p, "/api/ide/function-groups/")
		if v, ok := f.funcGroups[fg]; ok {
			writeJSON(w, 200, v)
			return
		}
		writeAbsent(w, "FG missing", "NOT_FOUND")
	case r.Method == http.MethodGet && strings.HasPrefix(p, "/api/ide/function-modules/") && strings.HasSuffix(p, "/editor-buffer"):
		fm := strings.TrimSuffix(strings.TrimPrefix(p, "/api/ide/function-modules/"), "/editor-buffer")
		if v, ok := f.editorBuf[fm]; ok {
			writeJSON(w, 200, v)
			return
		}
		writeAbsent(w, "Editor buffer missing", "NOT_FOUND")
	default:
		writeJSON(w, 404, Object{"title": "Unmocked route", "detail": r.Method + " " + p})
	}
}

func newTestWF(t *testing.T, f *fakeSAP, writeEnabled bool, ns ...string) (*Workflow, *httptest.Server) {
	t.Helper()
	srv := httptest.NewServer(f)
	t.Cleanup(srv.Close)
	allowed := map[string]bool{}
	for _, n := range ns {
		allowed[strings.ToUpper(n)] = true
	}
	api := NewAPI(Config{
		BaseURL: srv.URL, System: testSystem, User: testUser, Password: testPassword,
		WriteEnabled: writeEnabled, Timeout: 5 * time.Second, AllowedNamespaces: allowed,
		ReadbackRetryDelay: time.Millisecond, Retry503BaseDelay: time.Millisecond,
		Logger: NewLoggerWithWriter(LogConfig{Level: LevelSilent}, nil, io.Discard),
	})
	t.Cleanup(api.Close)
	return NewWorkflow(api), srv
}

func callTool(t *testing.T, wf *Workflow, name string, args map[string]any) (Object, bool) {
	t.Helper()
	raw, isErr, err := InvokeToolInMemory(context.Background(), wf, name, args)
	if err != nil {
		t.Fatalf("InvokeToolInMemory(%s) returned transport err: %v", name, err)
	}
	res, ok := raw.(Object)
	if !ok {
		t.Fatalf("InvokeToolInMemory(%s) returned non-object %T: %#v", name, raw, raw)
	}
	return res, isErr
}

func mustCallOK(t *testing.T, wf *Workflow, name string, args map[string]any) Object {
	t.Helper()
	res, isErr := callTool(t, wf, name, args)
	if isErr {
		t.Fatalf("%s unexpected error: %#v", name, res)
	}
	return res
}

func mustCallErr(t *testing.T, wf *Workflow, name string, args map[string]any, wantCode string) Object {
	t.Helper()
	res, isErr := callTool(t, wf, name, args)
	if !isErr {
		t.Fatalf("%s expected error %s, got ok: %#v", name, wantCode, res)
	}
	if wantCode != "" && str(res, "code") != wantCode {
		t.Fatalf("%s expected code %s, got %q: %#v", name, wantCode, str(res, "code"), res)
	}
	return res
}
