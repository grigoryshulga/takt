// Package fakesaptest provides a reusable, race-safe in-memory HTTP backend that
// mirrors the sap-mcp REST contract for tests across sidecar packages.
package fakesaptest

import (
	"cmp"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"slices"
	"sort"
	"strings"
	"sync"
	"unicode"
)

type CTSState string

const (
	CTSNotStarted   CTSState = "not_started"
	CTSInProgress   CTSState = "in_progress"
	CTSPartial      CTSState = "partial"
	CTSCompleted    CTSState = "completed"
	CTSParentClosed CTSState = "parent_closed"
)

var AllCTSStates = []CTSState{CTSNotStarted, CTSInProgress, CTSPartial, CTSCompleted, CTSParentClosed}

type Config struct {
	System, Client, User, DefaultPkg, Transport, Task, OtherUser, OtherTransport, OtherTask string
	EnforceStrictFunctionCheck, RequireInterfacePrefix                                      bool
}

func DefaultConfig() Config {
	return Config{
		"DEV", "100", "TESTUSER", "ZPKG_DEMO", "DEVK900100", "DEVK900101",
		"OTHERUSER", "DEVK900200", "DEVK900201", true, true,
	}
}

type Option func(*Backend)

func WithConfig(cfg Config) Option {
	return func(b *Backend) {
		d := DefaultConfig()
		b.cfg = Config{
			cmp.Or(cfg.System, d.System), cmp.Or(cfg.Client, d.Client), cmp.Or(cfg.User, d.User),
			cmp.Or(cfg.DefaultPkg, d.DefaultPkg), cmp.Or(cfg.Transport, d.Transport), cmp.Or(cfg.Task, d.Task),
			cmp.Or(cfg.OtherUser, d.OtherUser), cmp.Or(cfg.OtherTransport, d.OtherTransport), cmp.Or(cfg.OtherTask, d.OtherTask),
			cfg.EnforceStrictFunctionCheck, cfg.RequireInterfacePrefix,
		}
	}
}

type ObjectRef struct{ Type, Name string }

type E070Row struct {
	TRKORR     string `json:"TRKORR"`
	TRFUNCTION string `json:"TRFUNCTION"`
	TRSTATUS   string `json:"TRSTATUS"`
	STRKORR    string `json:"STRKORR"`
	AS4USER    string `json:"AS4USER"`
	AS4TEXT    string `json:"AS4TEXT"`
}

type E071Row struct {
	TRKORR   string `json:"TRKORR"`
	PGMID    string `json:"PGMID"`
	OBJECT   string `json:"OBJECT"`
	OBJ_NAME string `json:"OBJ_NAME"`
	PART     string `json:"PART,omitempty"`
}

type FailRule struct {
	Method, PathContains, Code, Message string
	OnCall, Remaining, Status, hits     int
}

type RecordedRequest struct {
	Method, Path, Query, IfMatch string
	Headers                      http.Header
	Body                         map[string]any
}

type sourceEntry struct {
	typ, name, pkg, etag, fg, shortTxt string
	lines, active                      []string
	inactive                           bool
	parts                              map[string][]string
	partETag                           map[string]string
	overview                           map[string]any
}

type ddicEntry struct {
	typ, name, pkg, hash, tableClass, description, enhCategory string
	tables                                                     map[string][]map[string]string
	components                                                 []map[string]any
	inactiveVersion                                            bool
}

type packageEntry struct{ devclass, parentcl, pdevclass, shortText string }
type fugrEntry struct{ name, pkg, shortText string }
type messageEntry struct{ number, text string }
type lockEntry struct {
	owner string
	own   bool
}

var (
	defaultBridgeCaps = map[string]bool{
		"ddicWrite": true, "structureWrite": true, "functionBuffer": true, "functionInactive": true,
		"classParts": true, "classWrite": true, "interfaceWrite": true, "packageCreate": true,
		"functionGroupCreate": true, "functionModuleCreate": true, "maintenanceDialog": false,
		"transportCreate": true, "transportTaskCreate": true, "transportDescription": true,
		"objectPackageMove": true, "objectDelete": true, "ddicDelete": true, "messageClassWrite": true,
		"classComponentLifecycle": true, "classTexts": true, "badiImplementation": true,
	}
	tadirMap = map[string]string{
		"CLASS": "CLAS", "CLAS": "CLAS", "INTERFACE": "INTF", "INTF": "INTF",
		"REPORT": "PROG", "INCLUDE": "PROG", "INCL": "PROG", "PROG": "PROG",
		"FUNCTION_GROUP": "FUGR", "FUGR": "FUGR", "FUNCTION": "FUNC", "FUNC": "FUNC",
		"STRUCTURE": "TABL", "STRU": "TABL", "TABL": "TABL",
	}
	sourceTypeMap = map[string]string{
		"CLAS": "CLASS", "INTF": "INTERFACE", "PROG": "REPORT",
		"FUNC": "FUNCTION", "FUGR": "FUNCTION_GROUP", "STRU": "STRUCTURE",
	}
	invTadirMap = map[string]string{"CLAS": "CLASS", "INTF": "INTERFACE", "PROG": "REPORT"}
)

// Backend is a thread-safe in-memory SAP REST backend compatible with internal/sap.
type Backend struct {
	mu, srvMu                                 sync.Mutex
	cfg                                       Config
	srv                                       *httptest.Server
	nextTRSeq, nextTaskSeq                    int
	bridgeCaps, enhoFilteredBAdIs             map[string]bool
	bridgeInst                                []string
	e070                                      map[string]*E070Row
	e071                                      []E071Row
	packages                                  map[string]*packageEntry
	tadir, enhoInactiveSave, enhoInvalidClass map[string]string
	sources                                   map[string]*sourceEntry
	ddic                                      map[string]*ddicEntry
	fugrs                                     map[string]*fugrEntry
	msags                                     map[string]map[string][]messageEntry
	msagMsgBlocked                            map[string]map[string]string
	locks                                     map[string]lockEntry
	editorBufs                                map[string][]string
	ctsStates                                 map[string]CTSState
	failures                                  []*FailRule
	requests                                  []RecordedRequest
	counters                                  callCounters
	mutations                                 behaviorRules[MutationBehavior]
	reads                                     behaviorRules[ReadBehavior]
	syntaxHook                                func(typ, name string, lines []string, parts map[string][]string) (int, any)
	customRouter                              func(w http.ResponseWriter, r *http.Request) bool
}

// New creates an in-memory Backend with a default package, open Workbench transport, and owned task.
func New(opts ...Option) *Backend {
	b := &Backend{
		cfg: DefaultConfig(), nextTRSeq: 900500, nextTaskSeq: 900600,
		bridgeCaps: maps.Clone(defaultBridgeCaps), enhoFilteredBAdIs: map[string]bool{},
		bridgeInst: []string{"ZMCP_CORE", "ZMCP_WRITE"}, e070: map[string]*E070Row{},
		packages: map[string]*packageEntry{}, tadir: map[string]string{},
		enhoInactiveSave: map[string]string{}, enhoInvalidClass: map[string]string{},
		sources: map[string]*sourceEntry{}, ddic: map[string]*ddicEntry{}, fugrs: map[string]*fugrEntry{},
		msags: map[string]map[string][]messageEntry{}, msagMsgBlocked: map[string]map[string]string{},
		locks: map[string]lockEntry{}, editorBufs: map[string][]string{}, ctsStates: map[string]CTSState{},
	}
	for _, opt := range opts {
		if opt != nil {
			opt(b)
		}
	}
	if _, ok := b.packages[b.cfg.DefaultPkg]; !ok {
		b.packages[b.cfg.DefaultPkg] = &packageEntry{b.cfg.DefaultPkg, "", "Z001", "Default test package"}
		b.tadir["DEVC/"+b.cfg.DefaultPkg] = b.cfg.DefaultPkg
	}
	if _, ok := b.e070[b.cfg.Transport]; !ok {
		b.e070[b.cfg.Transport] = &E070Row{b.cfg.Transport, "K", "D", "", b.cfg.User, "Test Workbench Request"}
	}
	if _, ok := b.e070[b.cfg.Task]; !ok {
		b.e070[b.cfg.Task] = &E070Row{b.cfg.Task, "S", "D", b.cfg.Transport, b.cfg.User, "Test Own Task"}
	}
	return b
}

func (b *Backend) locked(fn func())              { b.mu.Lock(); defer b.mu.Unlock(); fn() }
func lockedVal[T any](b *Backend, fn func() T) T { b.mu.Lock(); defer b.mu.Unlock(); return fn() }
func lockedPair[T any](b *Backend, fn func() (T, bool)) (T, bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return fn()
}

func (b *Backend) Config() Config { return lockedVal(b, func() Config { return b.cfg }) }
func (b *Backend) URL() string    { return b.Server().URL }

func (b *Backend) Server() *httptest.Server {
	b.srvMu.Lock()
	defer b.srvMu.Unlock()
	if b.srv == nil {
		b.srv = httptest.NewServer(b)
	}
	return b.srv
}

func (b *Backend) Close() {
	b.srvMu.Lock()
	srv := b.srv
	b.srv = nil
	b.srvMu.Unlock()
	if srv != nil {
		srv.Close()
	}
}

func ComputeETag(lines []string) string {
	sum := sha256.Sum256([]byte(strings.Join(lines, "\n")))
	return `"` + hex.EncodeToString(sum[:]) + `"`
}

func computeHash(v any) string {
	raw, _ := json.Marshal(v)
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func upper(s string) string                          { return strings.ToUpper(strings.TrimSpace(s)) }
func lower(s string) string                          { return strings.ToLower(strings.TrimSpace(s)) }
func mapLookup(m map[string]string, k string) string { return cmp.Or(m[k], k) }
func normTADIR(typ string) string                    { return mapLookup(tadirMap, upper(typ)) }
func normSourceType(typ string) string               { return mapLookup(sourceTypeMap, upper(typ)) }
func invTypeFromTADIR(tadir string) string           { return mapLookup(invTadirMap, tadir) }
func (b *Backend) resolvePkg(pkg string) string      { return cmp.Or(upper(pkg), b.cfg.DefaultPkg) }
func strVal(m map[string]any, key string) string     { v, _ := m[key].(string); return v }

func padMsgNr(s string) string {
	if s = strings.TrimSpace(s); len(s) > 0 && len(s) < 3 {
		return strings.Repeat("0", 3-len(s)) + s
	}
	return s
}

func (b *Backend) SeedPackage(name, parent, layer string) {
	b.locked(func() {
		name = upper(name)
		b.packages[name] = &packageEntry{name, upper(parent), upper(layer), name}
		b.tadir["DEVC/"+name] = name
	})
}

func (b *Backend) SeedSource(typ, name, pkg string, lines []string, active bool) string {
	return lockedVal(b, func() string { return b.seedSourceLocked(typ, name, pkg, lines, active, "") })
}

func (b *Backend) seedSourceLocked(typ, name, pkg string, lines []string, active bool, fg string) string {
	nt, name, pkg := normSourceType(typ), upper(name), b.resolvePkg(pkg)
	cp, et, key := slices.Clone(lines), ComputeETag(lines), nt+"/"+name
	e := b.sources[key]
	if e == nil {
		e = &sourceEntry{typ: nt, name: name, parts: map[string][]string{}, partETag: map[string]string{}}
		b.sources[key] = e
	}
	e.pkg, e.lines, e.etag, e.inactive = pkg, cp, et, !active
	if active || len(e.active) == 0 {
		e.active = slices.Clone(cp)
	}
	if fg != "" {
		e.fg = upper(fg)
	}
	b.tadir[normTADIR(nt)+"/"+name] = pkg
	return et
}

func (b *Backend) ensureClassLocked(name string, seedTadir bool) *sourceEntry {
	if e := b.sources["CLASS/"+name]; e != nil {
		return e
	}
	lo := strings.ToLower(name)
	lines := []string{"CLASS " + lo + " DEFINITION PUBLIC.", "ENDCLASS.", "CLASS " + lo + " IMPLEMENTATION.", "ENDCLASS."}
	e := &sourceEntry{
		typ: "CLASS", name: name, pkg: b.cfg.DefaultPkg,
		lines: lines, active: slices.Clone(lines), etag: ComputeETag(lines),
		parts: map[string][]string{}, partETag: map[string]string{},
	}
	b.sources["CLASS/"+name] = e
	if seedTadir {
		b.tadir["CLAS/"+name] = e.pkg
	}
	return e
}

func (b *Backend) SeedClassPart(name, part string, lines []string) string {
	return lockedVal(b, func() string {
		e := b.ensureClassLocked(upper(name), true)
		cp, et := slices.Clone(lines), ComputeETag(lines)
		e.parts[lower(part)], e.partETag[lower(part)] = cp, et
		return et
	})
}

func (b *Backend) SeedClassOverview(name string, overview map[string]any) {
	b.locked(func() {
		name = upper(name)
		for _, typ := range []string{"CLASS", "INTERFACE"} {
			if e := b.sources[typ+"/"+name]; e != nil {
				e.overview = cloneMap(overview)
				return
			}
		}
		b.ensureClassLocked(name, false).overview = cloneMap(overview)
	})
}

func (b *Backend) SeedDDIC(typ, name, pkg string, tables map[string][]map[string]string) string {
	return lockedVal(b, func() string {
		typ, name, pkg = upper(typ), upper(name), b.resolvePkg(pkg)
		cp := cloneTables(tables)
		h := computeHash(cp)
		b.ddic[typ+"/"+name] = &ddicEntry{typ: typ, name: name, pkg: pkg, hash: h, tables: cp}
		b.tadir[normTADIR(typ)+"/"+name] = pkg
		return `"` + h + `"`
	})
}

func (b *Backend) SeedStructure(name, pkg, description, enhCat string, components []map[string]any) string {
	return lockedVal(b, func() string {
		name, pkg, enhCat = upper(name), b.resolvePkg(pkg), cmp.Or(enhCat, "1")
		cp := make([]map[string]any, len(components))
		for i, c := range components {
			cp[i] = cloneMap(c)
		}
		h := computeHash(M{"description": description, "enhancementCategory": enhCat, "components": cp})
		b.ddic["STRUCTURE/"+name] = &ddicEntry{
			typ: "STRUCTURE", name: name, pkg: pkg, hash: h, tableClass: "INTTAB",
			description: description, enhCategory: enhCat, components: cp,
		}
		b.tadir["TABL/"+name] = pkg
		return `"` + h + `"`
	})
}

func (b *Backend) SeedFunctionGroup(name, pkg, shortText string) {
	b.locked(func() {
		name, pkg = upper(name), b.resolvePkg(pkg)
		b.fugrs[name] = &fugrEntry{name, pkg, shortText}
		b.tadir["FUGR/"+name] = pkg
	})
}

func (b *Backend) SeedFunctionModule(fg, name, pkg, shortText string, lines []string, active bool) string {
	return lockedVal(b, func() string {
		fg, name, pkg = upper(fg), upper(name), b.resolvePkg(pkg)
		if _, ok := b.fugrs[fg]; !ok {
			b.fugrs[fg] = &fugrEntry{fg, pkg, fg}
			b.tadir["FUGR/"+fg] = pkg
		}
		et := b.seedSourceLocked("FUNCTION", name, pkg, lines, active, fg)
		b.sources["FUNCTION/"+name].shortTxt = shortText
		return et
	})
}

func (b *Backend) syncMSAGLocked(name, lang string, rows []map[string]string) {
	entries := make([]messageEntry, 0, len(rows))
	for _, r := range rows {
		entries = append(entries, messageEntry{r["MSGNR"], r["TEXT"]})
	}
	if b.msags[name] == nil {
		b.msags[name] = map[string][]messageEntry{}
	}
	b.msags[name][lang] = entries
}

func (b *Backend) SeedMessageClass(name, pkg, language string, messages []map[string]any) {
	b.locked(func() {
		name, pkg, lang := upper(name), b.resolvePkg(pkg), cmp.Or(upper(language), "R")
		msgRows := make([]map[string]string, 0, len(messages))
		for _, m := range messages {
			num, text := padMsgNr(strVal(m, "number")), strings.TrimRightFunc(strVal(m, "text"), unicode.IsSpace)
			row := map[string]string{"SPRSL": lang, "ARBGB": name, "MSGNR": num}
			if text != "" {
				row["TEXT"] = text
			}
			msgRows = append(msgRows, row)
		}
		sort.Slice(msgRows, func(i, j int) bool { return msgRows[i]["MSGNR"] < msgRows[j]["MSGNR"] })
		b.syncMSAGLocked(name, lang, msgRows)
		tbls := map[string][]map[string]string{"T100A": {{"ARBGB": name, "MASTERLANG": lang, "STEXT": "Message class " + name}}}
		if len(msgRows) > 0 {
			tbls["T100"] = msgRows
		}
		b.ddic["MSAG/"+name] = &ddicEntry{typ: "MSAG", name: name, pkg: pkg, hash: computeHash(tbls), tables: tbls}
		b.tadir["MSAG/"+name] = pkg
	})
}

func (b *Backend) SetMessageConflict(name, msgNr, detail string) {
	b.locked(func() {
		name, num := upper(name), padMsgNr(msgNr)
		if strings.TrimSpace(detail) == "" {
			if m := b.msagMsgBlocked[name]; m != nil {
				delete(m, num)
				if len(m) == 0 {
					delete(b.msagMsgBlocked, name)
				}
			}
			return
		}
		if b.msagMsgBlocked[name] == nil {
			b.msagMsgBlocked[name] = map[string]string{}
		}
		b.msagMsgBlocked[name][num] = detail
	})
}

func (b *Backend) SeedTransport(trkorr, parent, owner, status, fn, text string) {
	b.locked(func() {
		trkorr, parent, owner, status, fn = upper(trkorr), upper(parent), upper(owner), cmp.Or(upper(status), "D"), upper(fn)
		b.e070[trkorr] = &E070Row{trkorr, cmp.Or(fn, map[bool]string{true: "S", false: "K"}[parent != ""]), status, parent, owner, text}
	})
}

func (b *Backend) SeedE071(trkorr, pgmid, objType, objName string) {
	b.SeedE071Part(trkorr, pgmid, objType, objName, "")
}
func (b *Backend) SeedE071Part(trkorr, pgmid, objType, objName, part string) {
	b.locked(func() { b.recordE071PartLocked(trkorr, pgmid, objType, objName, part) })
}
func (b *Backend) recordE071Locked(trkorr, pgmid, objType, objName string) {
	b.recordE071PartLocked(trkorr, pgmid, objType, objName, "")
}

func (b *Backend) recordE071PartLocked(trkorr, pgmid, objType, objName, part string) {
	if trkorr = upper(trkorr); trkorr == "" {
		return
	}
	row := E071Row{trkorr, cmp.Or(pgmid, "R3TR"), normTADIR(objType), upper(objName), strings.ToUpper(strings.Join(strings.Fields(part), " "))}
	if !slices.Contains(b.e071, row) {
		b.e071 = append(b.e071, row)
	}
}

func (b *Backend) SetLock(typ, name, owner string, own bool) {
	b.locked(func() {
		key := normSourceType(typ) + "/" + upper(name)
		if owner == "" {
			delete(b.locks, key)
		} else {
			b.locks[key] = lockEntry{owner, own}
		}
	})
}

func (b *Backend) SetEditorBuffer(name string, lines []string) {
	b.locked(func() {
		if lines == nil {
			delete(b.editorBufs, upper(name))
		} else {
			b.editorBufs[upper(name)] = slices.Clone(lines)
		}
	})
}

func setOrDeleteStr(m map[string]string, key, val string) {
	if strings.TrimSpace(val) == "" {
		delete(m, upper(key))
	} else {
		m[upper(key)] = val
	}
}

func (b *Backend) SetENHOFilteredBAdI(badiName string, filtered bool) {
	b.locked(func() {
		if filtered {
			b.enhoFilteredBAdIs[upper(badiName)] = true
		} else {
			delete(b.enhoFilteredBAdIs, upper(badiName))
		}
	})
}

func (b *Backend) SetENHOSaveInactive(name, warning string) {
	b.locked(func() { setOrDeleteStr(b.enhoInactiveSave, name, warning) })
}
func (b *Backend) SetENHOInvalidImplClass(className, reason string) {
	b.locked(func() { setOrDeleteStr(b.enhoInvalidClass, className, reason) })
}
func (b *Backend) SetBridgeCapabilities(caps map[string]bool) {
	b.locked(func() { maps.Copy(b.bridgeCaps, caps) })
}
func (b *Backend) SetSyntaxCheckHook(fn func(typ, name string, lines []string, parts map[string][]string) (int, any)) {
	b.locked(func() { b.syntaxHook = fn })
}
func (b *Backend) SetCustomRouter(fn func(w http.ResponseWriter, r *http.Request) bool) {
	b.locked(func() { b.customRouter = fn })
}

func (b *Backend) SetCTSState(state CTSState, transport, task string, objects ...ObjectRef) {
	b.locked(func() {
		tr, tk := cmp.Or(upper(transport), b.cfg.Transport), cmp.Or(upper(task), b.cfg.Task)
		b.ctsStates[tr] = state
		meta := map[CTSState][4]string{
			CTSNotStarted:   {"D", "D", "Not started request", "Task"},
			CTSInProgress:   {"D", "D", "In progress request", "Task"},
			CTSPartial:      {"D", "D", "Partial request", "Task"},
			CTSCompleted:    {"R", "R", "Completed request", "Task"},
			CTSParentClosed: {"L", "R", "Parent closed request", "Closed task"},
		}[state]
		switch state {
		case CTSNotStarted:
			b.removeE071Locked(tr, tk)
		case CTSInProgress:
			if len(objects) > 0 {
				b.recordE071Locked(tk, "R3TR", objects[0].Type, objects[0].Name)
			}
		case CTSPartial:
			b.removeE071Locked(tr, tk)
			for i := 0; i < (len(objects)+1)/2 && i < len(objects); i++ {
				b.recordE071Locked(tk, "R3TR", objects[i].Type, objects[i].Name)
			}
		case CTSCompleted:
			for _, o := range objects {
				b.recordE071Locked(tk, "R3TR", o.Type, o.Name)
			}
		}
		b.e070[tr] = &E070Row{tr, "K", cmp.Or(meta[0], "D"), "", b.cfg.User, meta[2]}
		b.e070[tk] = &E070Row{tk, "S", cmp.Or(meta[1], "D"), tr, b.cfg.User, cmp.Or(meta[3], "Task")}
	})
}

func (b *Backend) removeE071Locked(trkorrs ...string) {
	b.e071 = slices.DeleteFunc(b.e071, func(r E071Row) bool { return slices.Contains(trkorrs, r.TRKORR) })
}

func (b *Backend) CTSState(transport string) CTSState {
	return lockedVal(b, func() CTSState { return cmp.Or(b.ctsStates[upper(transport)], CTSNotStarted) })
}

func (b *Backend) InjectFailure(rule FailRule) {
	b.locked(func() {
		rule.Status = cmp.Or(rule.Status, http.StatusBadGateway)
		rule.Code = cmp.Or(rule.Code, fmt.Sprintf("HTTP_%d", rule.Status))
		rule.Message = cmp.Or(rule.Message, http.StatusText(rule.Status))
		if rule.OnCall == 0 && rule.Remaining == 0 {
			rule.Remaining = 1
		}
		b.failures = append(b.failures, &rule)
	})
}

func (b *Backend) ClearFailures() { b.locked(func() { b.failures = nil }) }

func (b *Backend) matchFailureLocked(method, path string) (int, map[string]any, bool) {
	for i, r := range b.failures {
		if (r.Method != "" && !strings.EqualFold(r.Method, method)) || (r.PathContains != "" && !strings.Contains(path, r.PathContains)) {
			continue
		}
		r.hits++
		if !((r.OnCall > 0 && r.hits >= r.OnCall) || (r.OnCall == 0 && r.Remaining > 0)) {
			continue
		}
		if r.Remaining <= 1 {
			b.failures = slices.Delete(b.failures, i, i+1)
		} else {
			r.Remaining--
		}
		return r.Status, M{"code": r.Code, "title": r.Message, "detail": r.Message, "message": r.Message}, true
	}
	return 0, nil, false
}

func (b *Backend) HasSource(typ, name string) bool {
	return lockedVal(b, func() bool { _, ok := b.sources[normSourceType(typ)+"/"+upper(name)]; return ok })
}
func (b *Backend) HasPackage(name string) bool {
	return lockedVal(b, func() bool { _, ok := b.packages[upper(name)]; return ok })
}
func (b *Backend) HasFunctionGroup(name string) bool {
	return lockedVal(b, func() bool { _, ok := b.fugrs[upper(name)]; return ok })
}
func (b *Backend) HasDDIC(typ, name string) bool {
	return lockedVal(b, func() bool { _, ok := b.ddic[upper(typ)+"/"+upper(name)]; return ok })
}
func (b *Backend) ObjectPackage(typ, name string) (string, bool) {
	return lockedPair(b, func() (string, bool) { p, ok := b.tadir[normTADIR(typ)+"/"+upper(name)]; return p, ok })
}
func (b *Backend) E071Rows() []E071Row {
	return lockedVal(b, func() []E071Row { return slices.Clone(b.e071) })
}
func (b *Backend) ResetRequests() { b.locked(func() { b.requests = nil }) }

func (b *Backend) SourceLines(typ, name string) ([]string, bool) {
	return lockedPair(b, func() ([]string, bool) {
		e := b.sources[normSourceType(typ)+"/"+upper(name)]
		if e == nil {
			return nil, false
		}
		return slices.Clone(e.lines), true
	})
}
func (b *Backend) SourceETag(typ, name string) (string, bool) {
	return lockedPair(b, func() (string, bool) {
		e := b.sources[normSourceType(typ)+"/"+upper(name)]
		if e == nil {
			return "", false
		}
		return e.etag, true
	})
}
func (b *Backend) ClassPartLines(name, part string) ([]string, bool) {
	return lockedPair(b, func() ([]string, bool) {
		e := b.sources["CLASS/"+upper(name)]
		if e == nil {
			return nil, false
		}
		lines, ok := e.parts[lower(part)]
		return slices.Clone(lines), ok
	})
}

func (b *Backend) E070Rows() []E070Row {
	return lockedVal(b, func() []E070Row {
		rows := make([]E070Row, 0, len(b.e070))
		for _, r := range b.e070 {
			rows = append(rows, *r)
		}
		sort.Slice(rows, func(i, j int) bool { return rows[i].TRKORR < rows[j].TRKORR })
		return rows
	})
}

func (b *Backend) RecordedRequests() []RecordedRequest {
	return lockedVal(b, func() []RecordedRequest {
		out := make([]RecordedRequest, len(b.requests))
		for i, req := range b.requests {
			req.Headers, req.Body = req.Headers.Clone(), cloneMap(req.Body)
			out[i] = req
		}
		return out
	})
}

func cloneMap(src map[string]any) map[string]any {
	out := M{}
	if src != nil {
		raw, _ := json.Marshal(src)
		_ = json.Unmarshal(raw, &out)
	}
	return out
}

func cloneTables(src map[string][]map[string]string) map[string][]map[string]string {
	out := make(map[string][]map[string]string, len(src))
	for k, rows := range src {
		cp := make([]map[string]string, len(rows))
		for i, row := range rows {
			cp[i] = maps.Clone(row)
		}
		out[k] = cp
	}
	return out
}
