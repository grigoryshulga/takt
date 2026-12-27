// Regression ratchet: every production SAP PR incident gets a scenario here before its fix.

package engine

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"sap-ade-sidecar/internal/agentmcp"
	"sap-ade-sidecar/internal/fakesaptest"
	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/sap"
	"sap-ade-sidecar/internal/sappr"
	"sap-ade-sidecar/internal/store"
)

type (
	simClassSections struct{ publicLines, protectedLines, privateLines []string }
	simWriteEvent    struct {
		Method, Path, ObjType, ObjName, Part, NewETag string
		ViaBlocks                                     bool
	}
	simPublicationFailure struct {
		TargetStep, Status, Remaining int
		SAPCode, Title, Detail        string
	}
	simWriteBarrier struct {
		PathContains     string
		Entered, Release chan struct{}
		once             sync.Once
	}
)

type MockSAPSimulator struct {
	fake                                                 *fakesaptest.Backend
	mu                                                   sync.Mutex
	strictAbsentPart404                                  bool
	activeSources                                        map[string][]string
	classParts                                           map[string]map[string][]string
	classSections                                        map[string]*simClassSections
	mutualDeadlock, granularCTSOnly, inactiveObjects     map[string]bool
	etagHistory                                          map[string][]string
	writeLog                                             []simWriteEvent
	preflightProbes, syntaxChecks, syntaxErrors, part404 []string
	blocksPutCount, mainPutCount, partPutCount           map[string]int
	pubLogicalStep                                       int
	lastPubKey                                           string
	pubFail                                              *simPublicationFailure
	writeBarrier                                         *simWriteBarrier
}

func newMockSAPSimulator(fake *fakesaptest.Backend) *MockSAPSimulator {
	sim := &MockSAPSimulator{
		fake: fake, strictAbsentPart404: true,
		activeSources: map[string][]string{}, classParts: map[string]map[string][]string{}, classSections: map[string]*simClassSections{},
		mutualDeadlock: map[string]bool{}, granularCTSOnly: map[string]bool{}, inactiveObjects: map[string]bool{},
		etagHistory: map[string][]string{}, blocksPutCount: map[string]int{}, mainPutCount: map[string]int{}, partPutCount: map[string]int{},
	}
	fake.SetCustomRouter(sim.handleHTTP)
	fake.SetSyntaxCheckHook(sim.handleSyntaxCheck)
	return sim
}

func (s *MockSAPSimulator) SeedSource(objType, name, pkg string, lines []string) string {
	tUp, nUp := strings.ToUpper(strings.TrimSpace(objType)), strings.ToUpper(strings.TrimSpace(name))
	etag := s.fake.SeedSource(tUp, nUp, pkg, lines, true)
	s.mu.Lock()
	s.activeSources[tUp+"/"+nUp], s.inactiveObjects[tUp+"/"+nUp] = slices.Clone(lines), false
	s.etagHistory[tUp+":"+nUp] = append(s.etagHistory[tUp+":"+nUp], etag)
	if tUp == "CLASS" {
		s.classSections[nUp] = parseSimClassSections(lines)
	}
	s.mu.Unlock()
	return etag
}

func (s *MockSAPSimulator) SeedClass(name, pkg string, mainLines []string, parts map[string][]string) (string, map[string]string) {
	upper, etag, partETags := strings.ToUpper(strings.TrimSpace(name)), s.SeedSource("CLASS", name, pkg, mainLines), make(map[string]string, len(parts))
	for part, pLines := range parts {
		pName := strings.ToLower(strings.TrimSpace(part))
		partETags[pName] = s.fake.SeedClassPart(upper, pName, pLines)
	}
	if len(parts) > 0 {
		s.mu.Lock()
		if s.classParts[upper] == nil {
			s.classParts[upper] = map[string][]string{}
		}
		for part, pLines := range parts {
			s.classParts[upper][strings.ToLower(strings.TrimSpace(part))] = slices.Clone(pLines)
		}
		s.mu.Unlock()
	}
	return etag, partETags
}

func (s *MockSAPSimulator) EnableMutualDeadlock(clsName string, granularCTSOnly bool) {
	u := strings.ToUpper(strings.TrimSpace(clsName))
	s.mu.Lock()
	s.mutualDeadlock[u], s.granularCTSOnly[u] = true, granularCTSOnly
	s.mu.Unlock()
}

func (s *MockSAPSimulator) InjectPublicationFailure(f simPublicationFailure) {
	s.mu.Lock()
	cp := f
	s.pubLogicalStep, s.lastPubKey, s.pubFail = 0, "", &cp
	s.mu.Unlock()
}

func (s *MockSAPSimulator) ClearPublicationFailure() { s.mu.Lock(); s.pubFail = nil; s.mu.Unlock() }

func (s *MockSAPSimulator) InstallWriteBarrier(pathContains string) *simWriteBarrier {
	b := &simWriteBarrier{PathContains: strings.ToUpper(strings.TrimSpace(pathContains)), Entered: make(chan struct{}), Release: make(chan struct{})}
	s.mu.Lock()
	s.writeBarrier = b
	s.mu.Unlock()
	return b
}

func (s *MockSAPSimulator) ClearWriteBarrier() { s.mu.Lock(); s.writeBarrier = nil; s.mu.Unlock() }

func (s *MockSAPSimulator) ResetTelemetry() {
	s.mu.Lock()
	s.writeLog, s.preflightProbes, s.syntaxChecks, s.syntaxErrors, s.part404 = nil, nil, nil, nil, nil
	s.mu.Unlock()
}

func (s *MockSAPSimulator) WriteLog() []simWriteEvent {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.writeLog)
}

func (s *MockSAPSimulator) WriteCount(objType, objName string) int {
	tUp, nUp, count := strings.ToUpper(strings.TrimSpace(objType)), strings.ToUpper(strings.TrimSpace(objName)), 0
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, ev := range s.writeLog {
		if ev.ObjType == tUp && ev.ObjName == nUp {
			count++
		}
	}
	return count
}

func (s *MockSAPSimulator) ClassPutStats(clsName string) (blocks, mainPuts, partPuts int) {
	u := strings.ToUpper(strings.TrimSpace(clsName))
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.blocksPutCount[u], s.mainPutCount[u], s.partPutCount[u]
}

func (s *MockSAPSimulator) SyntaxCheckLog() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.syntaxChecks)
}
func (s *MockSAPSimulator) SyntaxErrorsEmitted() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.syntaxErrors)
}
func (s *MockSAPSimulator) Part404Emitted() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.part404)
}
func (s *MockSAPSimulator) PreflightProbeLog() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.preflightProbes)
}
func (s *MockSAPSimulator) ETagHistory(objType, objName string) []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.etagHistory[strings.ToUpper(strings.TrimSpace(objType))+":"+strings.ToUpper(strings.TrimSpace(objName))])
}

func parseSimClassSections(mainLines []string) *simClassSections {
	sec, cur, inDef := &simClassSections{}, "", false
	for _, line := range mainLines {
		u := strings.ToUpper(strings.TrimSpace(line))
		if strings.HasPrefix(u, "CLASS ") && strings.Contains(u, " DEFINITION") {
			inDef, cur, sec.publicLines = true, "public", append(sec.publicLines, line)
			continue
		}
		if !inDef {
			continue
		}
		if u == "ENDCLASS." {
			break
		}
		if u == "PROTECTED SECTION." {
			cur = "protected"
		} else if u == "PRIVATE SECTION." {
			cur = "private"
		}
		switch cur {
		case "public":
			sec.publicLines = append(sec.publicLines, line)
		case "protected":
			sec.protectedLines = append(sec.protectedLines, line)
		case "private":
			sec.privateLines = append(sec.privateLines, line)
		}
	}
	return sec
}

func rebuildSimClassMain(sec *simClassSections, curMain []string) []string {
	implIdx := slices.IndexFunc(curMain, func(l string) bool {
		u := strings.ToUpper(strings.TrimSpace(l))
		return strings.HasPrefix(u, "CLASS ") && strings.Contains(u, " IMPLEMENTATION")
	})
	out := append(append(append([]string{}, sec.publicLines...), sec.protectedLines...), sec.privateLines...)
	out = append(out, "ENDCLASS.")
	if implIdx >= 0 {
		out = append(out, curMain[implIdx:]...)
	}
	return out
}

func spliceSimClassMethod(mainLines []string, method string, newMethodLines []string) []string {
	mUpper, start, end := strings.ToUpper(strings.TrimSpace(method)), -1, -1
	for i, line := range mainLines {
		u := strings.ToUpper(strings.TrimSpace(line))
		if start < 0 && u == "METHOD "+mUpper+"." {
			start = i
		} else if start >= 0 && u == "ENDMETHOD." {
			end = i
			break
		}
	}
	indentLines := func(indent string) []string {
		res := make([]string, len(newMethodLines))
		for i, l := range newMethodLines {
			if indent != "" && l != "" && !strings.HasPrefix(l, "*") {
				res[i] = indent + l
			} else {
				res[i] = l
			}
		}
		return res
	}
	if start < 0 || end < start {
		for i := len(mainLines) - 1; i >= 0; i-- {
			if strings.EqualFold(strings.TrimSpace(mainLines[i]), "ENDCLASS.") {
				return append(append(append([]string{}, mainLines[:i]...), indentLines("  ")...), mainLines[i:]...)
			}
		}
		return mainLines
	}
	indent := leadingMethodIndent(mainLines[start])
	return append(append(append([]string{}, mainLines[:start]...), indentLines(indent)...), mainLines[end+1:]...)
}

func writeSimProblem(w http.ResponseWriter, status int, title, detail, code string) {
	w.Header().Set("Content-Type", "application/problem+json")
	w.WriteHeader(status)
	resp := map[string]any{"type": "about:blank", "title": title, "status": status, "detail": detail}
	setIfNonEmpty(resp, "code", code)
	_ = json.NewEncoder(w).Encode(resp)
}

func (s *MockSAPSimulator) maybeBlockOnBarrier(r *http.Request) {
	s.mu.Lock()
	b := s.writeBarrier
	s.mu.Unlock()
	if b == nil || r.Method != http.MethodPut || !strings.Contains(strings.ToUpper(r.URL.Path), b.PathContains) {
		return
	}
	b.once.Do(func() { close(b.Entered) })
	select {
	case <-b.Release:
	case <-r.Context().Done():
	}
}

func (s *MockSAPSimulator) checkInjectedPubFailure(w http.ResponseWriter, objType, objName string) bool {
	pubKey := objType + "/" + objName
	s.mu.Lock()
	if pubKey != s.lastPubKey {
		s.pubLogicalStep, s.lastPubKey = s.pubLogicalStep+1, pubKey
	}
	pf := s.pubFail
	if pf != nil && (pf.TargetStep == 0 || s.pubLogicalStep == pf.TargetStep) {
		status, title, code, detail := pf.Status, firstNonEmptyStr(pf.Title, "ABAP activation error"), pf.SAPCode, pf.Detail
		if status == 0 {
			status = http.StatusUnprocessableEntity
		}
		if pf.Remaining > 0 {
			if pf.Remaining--; pf.Remaining == 0 {
				s.pubFail = nil
			}
		}
		s.inactiveObjects[pubKey] = true
		s.mu.Unlock()
		writeSimProblem(w, status, title, detail, code)
		return true
	}
	s.mu.Unlock()
	return false
}

func (s *MockSAPSimulator) handleHTTP(w http.ResponseWriter, r *http.Request) bool {
	path := r.URL.Path
	if r.Method == http.MethodGet && strings.HasPrefix(path, "/api/ide/source/") {
		if segs := strings.Split(strings.TrimPrefix(path, "/api/ide/source/"), "/"); len(segs) == 2 {
			s.mu.Lock()
			s.preflightProbes = append(s.preflightProbes, strings.ToUpper(segs[0])+":"+strings.ToUpper(segs[1]))
			s.mu.Unlock()
		}
	}
	if r.Method == http.MethodGet && strings.HasPrefix(path, "/api/ide/source/CLASS/") {
		parts := strings.Split(strings.TrimPrefix(path, "/api/ide/source/CLASS/"), "/")
		if len(parts) == 3 && parts[1] == "part" {
			clsUpper, partLower := strings.ToUpper(parts[0]), strings.ToLower(parts[2])
			s.mu.Lock()
			strict404 := s.strictAbsentPart404
			s.mu.Unlock()
			if strict404 && s.fake.HasSource("CLASS", clsUpper) {
				if existing, ok := s.fake.ClassPartLines(clsUpper, partLower); !ok || len(existing) == 0 {
					s.mu.Lock()
					s.part404 = append(s.part404, clsUpper+"/"+partLower)
					s.mu.Unlock()
					writeSimProblem(w, http.StatusNotFound, "Object not found", fmt.Sprintf("Часть %s класса %s пуста или класс не найден", partLower, clsUpper), "")
					return true
				}
			}
		}
		if len(parts) == 3 && parts[1] == "section" {
			clsUpper, secLower := strings.ToUpper(parts[0]), strings.ToLower(parts[2])
			s.mu.Lock()
			sec := s.classSections[clsUpper]
			if sec == nil {
				if mainLines, ok := s.activeSources["CLASS/"+clsUpper]; ok {
					sec = parseSimClassSections(mainLines)
					s.classSections[clsUpper] = sec
				}
			}
			var secLines []string
			if sec != nil {
				secLines = slices.Clone(map[string][]string{"public": sec.publicLines, "protected": sec.protectedLines, "private": sec.privateLines}[secLower])
			}
			s.mu.Unlock()
			if len(secLines) == 0 {
				writeSimProblem(w, http.StatusNotFound, "Object not found", "section absent", "")
				return true
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{"type": "CLASS", "name": clsUpper, "section": strings.ToUpper(secLower), "lines": secLines, "etag": fakesaptest.ComputeETag(secLines)})
			return true
		}
	}
	if r.Method == http.MethodOptions && strings.HasPrefix(path, "/api/ide/source/CLASS/") && strings.HasSuffix(path, "/blocks") {
		w.Header().Set("Allow", "PUT, OPTIONS")
		w.WriteHeader(http.StatusOK)
		return true
	}
	if r.Method == http.MethodPut && strings.HasPrefix(path, "/api/ide/source/CLASS/") && strings.HasSuffix(path, "/blocks") {
		s.maybeBlockOnBarrier(r)
		clsUpper := strings.ToUpper(strings.TrimSuffix(strings.TrimPrefix(path, "/api/ide/source/CLASS/"), "/blocks"))
		if s.checkInjectedPubFailure(w, "CLASS", clsUpper) {
			return true
		}
		return s.handlePutClassBlocks(w, r, clsUpper)
	}
	if r.Method == http.MethodPut && strings.HasPrefix(path, "/api/ide/source/") {
		s.maybeBlockOnBarrier(r)
		segs := strings.Split(strings.TrimPrefix(path, "/api/ide/source/"), "/")
		if len(segs) == 2 {
			objType, objName := strings.ToUpper(segs[0]), strings.ToUpper(segs[1])
			if objType == "CLASS" {
				s.mu.Lock()
				s.mainPutCount[objName]++
				deadlock := s.mutualDeadlock[objName]
				s.mu.Unlock()
				if deadlock {
					writeSimProblem(w, http.StatusConflict, "SAP rejected the write", objName+"=====CCAU: Parameter RV_TOTAL unknown during activation", "")
					return true
				}
			}
			if s.checkInjectedPubFailure(w, objType, objName) {
				return true
			}
			s.observeStandardWriteBody(r, objType, objName, "")
			return false
		}
		if len(segs) == 4 && strings.EqualFold(segs[0], "CLASS") && segs[2] == "part" {
			clsUpper, partLower := strings.ToUpper(segs[1]), strings.ToLower(segs[3])
			s.mu.Lock()
			s.partPutCount[clsUpper]++
			deadlock := s.mutualDeadlock[clsUpper]
			s.mu.Unlock()
			if deadlock {
				writeSimProblem(w, http.StatusConflict, "SAP rejected the write", clsUpper+"=====CCAU: Parameter EV_TOTAL unknown against old active MAIN", "")
				return true
			}
			if s.checkInjectedPubFailure(w, "CLASS", clsUpper) {
				return true
			}
			s.observeStandardWriteBody(r, "CLASS", clsUpper, partLower)
			return false
		}
	}
	return false
}

func (s *MockSAPSimulator) observeStandardWriteBody(r *http.Request, objType, objName, part string) {
	raw, err := io.ReadAll(r.Body)
	if err != nil {
		return
	}
	r.Body = io.NopCloser(bytes.NewReader(raw))
	var body map[string]any
	if json.Unmarshal(raw, &body) != nil {
		return
	}
	lines := simBodyLines(body)
	newETag, isPhase1 := fakesaptest.ComputeETag(lines), objType == "INTERFACE" && part == "" && strings.EqualFold(strings.TrimSpace(r.Header.Get("If-Match")), "new")
	s.mu.Lock()
	defer s.mu.Unlock()
	if part != "" {
		if s.classParts[objName] == nil {
			s.classParts[objName] = map[string][]string{}
		}
		s.classParts[objName][part] = slices.Clone(lines)
		s.writeLog = append(s.writeLog, simWriteEvent{Method: r.Method, Path: r.URL.Path, ObjType: objType, ObjName: objName, Part: part, NewETag: newETag})
		return
	}
	s.activeSources[objType+"/"+objName], s.inactiveObjects[objType+"/"+objName] = slices.Clone(lines), false
	if objType == "CLASS" {
		s.classSections[objName] = parseSimClassSections(lines)
	}
	if !isPhase1 {
		s.etagHistory[objType+":"+objName] = append(s.etagHistory[objType+":"+objName], newETag)
		s.writeLog = append(s.writeLog, simWriteEvent{Method: r.Method, Path: r.URL.Path, ObjType: objType, ObjName: objName, NewETag: newETag})
	}
}

func (s *MockSAPSimulator) handlePutClassBlocks(w http.ResponseWriter, r *http.Request, clsUpper string) bool {
	var body map[string]any
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return true
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.blocksPutCount[clsUpper]++
	curMain, ok := s.fake.SourceLines("CLASS", clsUpper)
	if !ok {
		http.Error(w, "class missing", http.StatusNotFound)
		return true
	}
	sec := s.classSections[clsUpper]
	if sec == nil {
		sec = parseSimClassSections(curMain)
		s.classSections[clsUpper] = sec
	}
	updatedMain := slices.Clone(curMain)
	var ctsParts []string
	if rawSecs := extractMapRowsOrEmpty(body["sections"]); len(rawSecs) > 0 {
		for _, blk := range rawSecs {
			secName := strings.ToLower(strFromMap(blk, "section"))
			wantETag := ""
			switch secName {
			case "public":
				wantETag, ctsParts = fakesaptest.ComputeETag(sec.publicLines), append(ctsParts, "CLSD", "CPUB")
			case "protected":
				wantETag, ctsParts = fakesaptest.ComputeETag(sec.protectedLines), append(ctsParts, "CPRO")
			case "private":
				wantETag, ctsParts = fakesaptest.ComputeETag(sec.privateLines), append(ctsParts, "CPRI")
			}
			if gotETag := strFromMap(blk, "etag"); wantETag != "" && gotETag != wantETag {
				writeSimProblem(w, http.StatusConflict, "Version conflict", "section ETag mismatch", "")
				return true
			}
			newLines := stringSliceFromAny(blk["lines"])
			switch secName {
			case "public":
				sec.publicLines = newLines
			case "protected":
				sec.protectedLines = newLines
			case "private":
				sec.privateLines = newLines
			}
		}
		updatedMain = rebuildSimClassMain(sec, updatedMain)
	}
	for _, blk := range extractMapRowsOrEmpty(body["methods"]) {
		meth := strings.ToUpper(strFromMap(blk, "method"))
		updatedMain, ctsParts = spliceSimClassMethod(updatedMain, meth, stringSliceFromAny(blk["lines"])), append(ctsParts, "METH "+meth)
	}
	partTags := map[string]any{}
	for _, blk := range extractMapRowsOrEmpty(body["parts"]) {
		partName := strings.ToLower(strFromMap(blk, "part"))
		if existing, ok := s.fake.ClassPartLines(clsUpper, partName); ok && len(existing) > 0 && strFromMap(blk, "etag") != fakesaptest.ComputeETag(existing) {
			writeSimProblem(w, http.StatusConflict, "Version conflict", "part ETag mismatch", "")
			return true
		}
		newLines := stringSliceFromAny(blk["lines"])
		partTags[partName] = s.fake.SeedClassPart(clsUpper, partName, newLines)
		if s.classParts[clsUpper] == nil {
			s.classParts[clsUpper] = map[string][]string{}
		}
		s.classParts[clsUpper][partName] = slices.Clone(newLines)
		if pk := map[string]string{"locals_def": "CINC CCDEF", "locals_imp": "CINC CCIMP", "macros": "CINC CCMAC", "testclasses": "CINC CCAU"}[partName]; pk != "" {
			ctsParts = append(ctsParts, pk)
		}
	}
	newMainETag := s.fake.SeedSource("CLASS", clsUpper, s.fake.Config().DefaultPkg, updatedMain, true)
	s.activeSources["CLASS/"+clsUpper], s.classSections[clsUpper], s.inactiveObjects["CLASS/"+clsUpper] = slices.Clone(updatedMain), parseSimClassSections(updatedMain), false
	s.etagHistory["CLASS:"+clsUpper] = append(s.etagHistory["CLASS:"+clsUpper], newMainETag)
	tr := strings.ToUpper(strFromMap(body, "transport"))
	task := s.fake.Config().Task
	if tr != "" && tr != s.fake.Config().Transport {
		task = tr
	}
	if !s.granularCTSOnly[clsUpper] {
		s.fake.SeedE071(task, "R3TR", "CLAS", clsUpper)
	} else {
		for _, cp := range ctsParts {
			s.fake.SeedE071Part(task, "LIMU", "CLAS", clsUpper, cp)
		}
	}
	s.writeLog = append(s.writeLog, simWriteEvent{Method: r.Method, Path: r.URL.Path, ObjType: "CLASS", ObjName: clsUpper, ViaBlocks: true, NewETag: newMainETag})
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"name": clsUpper, "status": "CLASS_BLOCKS_WRITTEN", "etag": newMainETag, "parts": partTags,
		"activation": map[string]any{"name": clsUpper, "status": "ACTIVATED", "errors": []any{}},
		"check":      map[string]any{"status": "OK", "subrc": 0, "checkedSource": "REPOSITORY", "program": clsUpper, "errors": []any{}, "warnings": []any{}},
	})
	return true
}

var (
	reSimMethodImpl = regexp.MustCompile(`(?i)^\s*METHOD\s+([a-z0-9_]+)~([a-z0-9_]+)\s*\.`)
	reSimIntfMethod = regexp.MustCompile(`(?i)\bMETHODS\s+([a-z0-9_]+)\b`)
)

func (s *MockSAPSimulator) handleSyntaxCheck(typ, name string, lines []string, _ map[string][]string) (int, any) {
	tUp, nUp := strings.ToUpper(strings.TrimSpace(typ)), strings.ToUpper(strings.TrimSpace(name))
	s.mu.Lock()
	s.syntaxChecks = append(s.syntaxChecks, tUp+":"+nUp)
	activeSnap := make(map[string][]string, len(s.activeSources))
	for k, v := range s.activeSources {
		activeSnap[k] = slices.Clone(v)
	}
	s.mu.Unlock()

	var syntaxErrs []any
	if tUp == "CLASS" {
		for idx, line := range lines {
			m := reSimMethodImpl.FindStringSubmatch(line)
			if len(m) != 3 {
				continue
			}
			intfName, methName := strings.ToUpper(m[1]), strings.ToUpper(m[2])
			if intfLines, ok := activeSnap["INTERFACE/"+intfName]; !ok {
				syntaxErrs = append(syntaxErrs, map[string]any{"line": idx + 1, "severity": "E", "message": fmt.Sprintf(`Interface "%s" does not exist`, intfName)})
			} else if !slices.ContainsFunc(intfLines, func(l string) bool {
				sm := reSimIntfMethod.FindStringSubmatch(l)
				return len(sm) == 2 && strings.EqualFold(sm[1], methName)
			}) {
				syntaxErrs = append(syntaxErrs, map[string]any{"line": idx + 1, "severity": "E", "message": fmt.Sprintf(`Method "%s" is unknown in interface "%s"`, methName, intfName)})
			}
		}
	}
	if len(syntaxErrs) > 0 {
		s.mu.Lock()
		for _, item := range syntaxErrs {
			s.syntaxErrors = append(s.syntaxErrors, nUp+": "+strFromMap(item.(map[string]any), "message"))
		}
		s.mu.Unlock()
		return http.StatusOK, map[string]any{"checked": true, "subrc": 4, "checkedSource": "BUFFER", "program": nUp, "status": "ERROR", "errors": syntaxErrs, "warnings": []any{}}
	}
	return http.StatusOK, map[string]any{"checked": true, "subrc": 0, "checkedSource": "BUFFER", "program": nUp, "status": "OK", "errors": []any{}, "warnings": []any{}}
}

func simBodyLines(body map[string]any) []string {
	if lines := stringSliceFromAny(body["lines"]); len(lines) > 0 {
		return lines
	}
	if src, ok := body["source"].(string); ok && src != "" {
		return strings.Split(strings.TrimSuffix(strings.ReplaceAll(src, "\r\n", "\n"), "\n"), "\n")
	}
	return []string{}
}

type scenarioEnv struct {
	h             *reliabilityHarness
	sim           *MockSAPSimulator
	client        *issue276MCPClient
	rec           *recordingPrChangedNotifier
	human         *protocol.RpcCaller
	tr, task, pkg string
}

func setupScenarioEnv(t *testing.T, tr, task string) *scenarioEnv {
	t.Helper()
	h := setupReliabilityHarness(t, 1, []time.Duration{time.Millisecond})
	rec := &recordingPrChangedNotifier{Notifier: h.eng.notifier}
	h.eng.notifier = rec
	sim := newMockSAPSimulator(h.fake)
	h.fake.SeedTransport(tr, "", "TESTUSER", "D", "K", "Scenario synthetic TR")
	h.fake.SeedTransport(task, tr, "TESTUSER", "D", "S", "Scenario synthetic task")
	h.fake.SetCTSState(fakesaptest.CTSInProgress, tr, task)
	return &scenarioEnv{h: h, sim: sim, client: newIssue276MCPClient(t, h, agentmcp.ProfileFull), rec: rec, human: &protocol.RpcCaller{Surface: "ui", ThreadId: h.scope.ThreadID}, tr: tr, task: task, pkg: "ZPKG_DEMO"}
}

func (e *scenarioEnv) writeLines(t *testing.T, relPath string, lines []string) string {
	t.Helper()
	text := strings.Join(lines, "\n") + "\n"
	writeWorktreeFile(t, e.h.wsDir, relPath, text)
	return text
}

func (e *scenarioEnv) seedThreadBaseline(t *testing.T, ctx context.Context, objKey, etag, text, relPath string) {
	t.Helper()
	if err := store.RunInTx(ctx, e.h.eng.kv, func(tx store.KVTx) error {
		rec, err := loadThreadBindingFromTx(tx, e.h.scope.ThreadID)
		if err != nil {
			return err
		}
		act := rec.activeContext()
		if act.Baselines == nil {
			act.Baselines = map[string]BindingBaseline{}
		}
		act.Baselines[objKey] = BindingBaseline{Etag: etag, SHA: takt165SHA(text), Transport: e.tr, PackageName: e.pkg, Paths: []string{relPath}}
		rec.saveActiveContext(*act)
		return saveThreadBindingInTx(tx, *rec)
	}); err != nil {
		t.Fatalf("seedThreadBaseline(%s): %v", objKey, err)
	}
}

func (e *scenarioEnv) runChecks(t *testing.T, ctx context.Context, prID string, kinds ...string) *sappr.SapPullRequest {
	t.Helper()
	job, err := e.h.eng.StartPrChecks(ctx, prID, kinds)
	if err != nil {
		t.Fatalf("StartPrChecks: %v", err)
	}
	if _, err := e.h.eng.jobRunner.Wait(ctx, job.ID); err != nil {
		t.Fatalf("jobRunner.Wait: %v", err)
	}
	pr, err := e.h.eng.prMgr.Get(ctx, prID)
	if err != nil {
		t.Fatal(err)
	}
	return pr
}

func (e *scenarioEnv) waitForPRCondition(t *testing.T, ctx context.Context, prID, desc string, pred func(*sappr.SapPullRequest) bool) *sappr.SapPullRequest {
	t.Helper()
	ch, unsub := e.h.subscribePR(prID)
	defer unsub()
	for {
		e.h.waitForActiveJobs(t, ctx, prID)
		pr, err := e.h.eng.prMgr.Get(ctx, prID)
		if err != nil {
			t.Fatal(err)
		}
		if pred(pr) {
			return pr
		}
		select {
		case <-ch:
		case <-ctx.Done():
			t.Fatalf("timed out waiting for PR %s (%s): %v", prID, desc, ctx.Err())
		}
	}
}

func (e *scenarioEnv) prRPCAndWait(t *testing.T, ctx context.Context, method, prID string) *sappr.SapPullRequest {
	t.Helper()
	params, _ := json.Marshal(map[string]any{"prId": prID})
	if res := e.h.eng.CallRPC(ctx, method, params, e.human); !res.OK {
		t.Fatalf("%s(%s) failed: code=%q err=%q", method, prID, res.Code, res.Error)
	}
	return e.h.waitForPRSettled(t, ctx, prID)
}

func scenarioFindCheck(pr *sappr.SapPullRequest, kind string) *sappr.SapPrCheck {
	if pr == nil {
		return nil
	}
	for i := range pr.Checks {
		if pr.Checks[i].Kind == kind {
			cp := pr.Checks[i]
			return &cp
		}
	}
	return nil
}

func scenarioSourceStep(t *testing.T, objType, objName, expectedETag, tr, source, fileRef string, isCommitPath bool) map[string]any {
	t.Helper()
	args := map[string]any{"type": objType, "name": objName, "expectedEtag": expectedETag, "source": source}
	if strings.EqualFold(expectedETag, "new") {
		args["packageName"] = "ZPKG_DEMO"
	}
	validateArgs := maps.Clone(args)
	validateArgs["transport"] = tr
	if err := sap.ValidateToolInput("sap_write_source", validateArgs); err != nil {
		t.Fatalf("strictObject sap_write_source(%s:%s): %v", objType, objName, err)
	}
	step := map[string]any{"tool": "sap_write_source", "args": args}
	if fileRef != "" {
		if isCommitPath {
			step["path"] = fileRef
		} else {
			step["sourceFile"] = fileRef
			delete(args, "source")
		}
	}
	return step
}

func scenarioMCPClassPartStep(t *testing.T, clsName, part, expectedETag, tr string, lines []string, sourceFile string) map[string]any {
	t.Helper()
	args := map[string]any{"name": clsName, "part": part, "lines": lines}
	setIfNonEmpty(args, "expectedEtag", expectedETag)
	validateArgs := maps.Clone(args)
	validateArgs["transport"] = tr
	if err := sap.ValidateToolInput("sap_write_class_part", validateArgs); err != nil {
		t.Fatalf("strictObject sap_write_class_part(%s/%s): %v", clsName, part, err)
	}
	step := map[string]any{"tool": "sap_write_class_part", "args": args}
	if sourceFile != "" {
		step["sourceFile"] = sourceFile
		delete(args, "lines")
	}
	return step
}

// Scenario 1 (#290): CLASS MAIN + CCAU atomic /blocks without activation deadlock.
func TestScenario_ClassWithCCAU_AtomicBlocksNoDeadlock(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	const clsUpper, clsLower, tr, task = "ZCL_ORDER_SVC", "zcl_order_svc", "DEVK900101", "DEVK900102"
	env := setupScenarioEnv(t, tr, task)

	initialMain := []string{"CLASS " + clsLower + " DEFINITION PUBLIC FINAL CREATE PUBLIC.", "  PUBLIC SECTION.", "    METHODS calc_total RETURNING VALUE(rv_total) TYPE i.", "ENDCLASS.", "CLASS " + clsLower + " IMPLEMENTATION.", "  METHOD calc_total.", "    rv_total = 10.", "  ENDMETHOD.", "ENDCLASS."}
	newMain := []string{"CLASS " + clsLower + " DEFINITION PUBLIC FINAL CREATE PUBLIC.", "  PUBLIC SECTION.", "    METHODS calc_total EXPORTING ev_total TYPE i.", "ENDCLASS.", "CLASS " + clsLower + " IMPLEMENTATION.", "  METHOD calc_total.", "    ev_total = 25.", "  ENDMETHOD.", "ENDCLASS."}
	initialCCAU := []string{"CLASS ltcl_order_svc DEFINITION FOR TESTING DURATION SHORT RISK LEVEL HARMLESS.", "  PRIVATE SECTION.", "    METHODS test_calc_total FOR TESTING.", "ENDCLASS.", "CLASS ltcl_order_svc IMPLEMENTATION.", "  METHOD test_calc_total.", "    DATA(lv_val) = NEW " + clsLower + "( )->calc_total( ).", "  ENDMETHOD.", "ENDCLASS."}
	newCCAU := []string{"CLASS ltcl_order_svc DEFINITION FOR TESTING DURATION SHORT RISK LEVEL HARMLESS.", "  PRIVATE SECTION.", "    METHODS test_calc_total FOR TESTING.", "ENDCLASS.", "CLASS ltcl_order_svc IMPLEMENTATION.", "  METHOD test_calc_total.", "    NEW " + clsLower + "( )->calc_total( IMPORTING ev_total = DATA(lv_val) ).", "  ENDMETHOD.", "ENDCLASS."}

	etag0, partETags := env.sim.SeedClass(clsUpper, env.pkg, initialMain, map[string][]string{"testclasses": initialCCAU})
	env.sim.EnableMutualDeadlock(clsUpper, true)

	// Confirm simulator reproduces 409 deadlock on separate MAIN PUT.
	req, _ := http.NewRequestWithContext(ctx, http.MethodPut, env.h.fake.URL()+"/api/ide/source/CLASS/"+clsUpper, strings.NewReader(`{"lines":["CLASS x."]}`))
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusConflict {
		t.Fatalf("expected 409 deadlock, got %d", resp.StatusCode)
	}
	env.sim.mu.Lock()
	env.sim.mainPutCount[clsUpper] = 0
	env.sim.mu.Unlock()

	mainRel, ccauRel := "src/"+clsLower+".clas.abap", "src/"+clsLower+".clas.testclasses.abap"
	mainText := env.writeLines(t, mainRel, newMain)
	_ = env.writeLines(t, ccauRel, newCCAU)
	prID := env.client.callOK(ctx, "sap_pr_commit", map[string]any{
		"title": "Change ZCL_ORDER_SVC signature and CCAU atomically", "message": "RETURNING -> EXPORTING", "transport": tr,
		"steps": []any{scenarioSourceStep(t, "CLASS", clsUpper, etag0, tr, mainText, mainRel, false), scenarioMCPClassPartStep(t, clsUpper, "testclasses", partETags["testclasses"], tr, newCCAU, ccauRel)},
	})["prId"].(string)
	waitAllActiveJobs(t, ctx, env.h.eng)

	checkedPR := env.runChecks(t, ctx, prID, sappr.CheckKindPreflightEtag, sappr.CheckKindSyntaxArch)
	for _, kind := range []string{sappr.CheckKindPreflightEtag, sappr.CheckKindSyntaxArch} {
		if chk := scenarioFindCheck(checkedPR, kind); chk == nil || chk.Status != sappr.CheckStatusSuccess || chk.Blocking {
			t.Fatalf("expected %s=success, got %+v", kind, chk)
		}
	}
	if merged := env.prRPCAndWait(t, ctx, "sap.pr.merge", prID); merged.State != sappr.StateMerged {
		t.Fatalf("expected StateMerged, got %s (%+v)", merged.State, merged.LastMergeJob)
	}
	if b, m, p := env.sim.ClassPutStats(clsUpper); b != 1 || m != 0 || p != 0 {
		t.Fatalf("expected blocks=1 main=0 part=0, got %d/%d/%d", b, m, p)
	}
	if gotMain, ok := env.h.fake.SourceLines("CLASS", clsUpper); !ok || !slices.Equal(gotMain, newMain) {
		t.Fatalf("SAP MAIN mismatch: %#v", gotMain)
	}
	if gotCCAU, ok := env.h.fake.ClassPartLines(clsUpper, "testclasses"); !ok || !slices.Equal(gotCCAU, newCCAU) {
		t.Fatalf("SAP CCAU mismatch: %#v", gotCCAU)
	}
	if etags := env.sim.ETagHistory("CLASS", clsUpper); len(etags) < 2 || etags[0] == etags[len(etags)-1] {
		t.Fatalf("expected ETag change, history=%v", etags)
	}
}

func TestAttachClassPartsForWriteSource_FoldsSiblingTestclassesWhenBlocksUnsupported(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	const clsUpper, clsLower, tr, task = "ZCL_ORDER_SVC", "zcl_order_svc", "DEVK900111", "DEVK900112"
	env := setupScenarioEnv(t, tr, task)

	initialMain := []string{"CLASS " + clsLower + " DEFINITION PUBLIC FINAL CREATE PUBLIC.", "  PUBLIC SECTION.", "    METHODS calc_total RETURNING VALUE(rv_total) TYPE i.", "ENDCLASS.", "CLASS " + clsLower + " IMPLEMENTATION.", "  METHOD calc_total.", "    rv_total = 10.", "  ENDMETHOD.", "ENDCLASS."}
	newMain := []string{"CLASS " + clsLower + " DEFINITION PUBLIC FINAL CREATE PUBLIC.", "  PUBLIC SECTION.", "    METHODS calc_total EXPORTING ev_total TYPE i.", "ENDCLASS.", "CLASS " + clsLower + " IMPLEMENTATION.", "  METHOD calc_total.", "    ev_total = 25.", "  ENDMETHOD.", "ENDCLASS."}
	initialCCAU := []string{"CLASS ltcl_order_svc DEFINITION FOR TESTING DURATION SHORT RISK LEVEL HARMLESS.", "  PRIVATE SECTION.", "    METHODS test_calc_total FOR TESTING.", "ENDCLASS.", "CLASS ltcl_order_svc IMPLEMENTATION.", "  METHOD test_calc_total.", "    DATA(lv_val) = NEW " + clsLower + "( )->calc_total( ).", "  ENDMETHOD.", "ENDCLASS."}
	newCCAU := []string{"CLASS ltcl_order_svc DEFINITION FOR TESTING DURATION SHORT RISK LEVEL HARMLESS.", "  PRIVATE SECTION.", "    METHODS test_calc_total FOR TESTING.", "ENDCLASS.", "CLASS ltcl_order_svc IMPLEMENTATION.", "  METHOD test_calc_total.", "    NEW " + clsLower + "( )->calc_total( IMPORTING ev_total = DATA(lv_val) ).", "  ENDMETHOD.", "ENDCLASS."}

	etag0, partETags := env.sim.SeedClass(clsUpper, env.pkg, initialMain, map[string][]string{"testclasses": initialCCAU})
	prevHandler := env.sim.handleHTTP
	env.h.fake.SetCustomRouter(func(w http.ResponseWriter, r *http.Request) bool {
		if r.Method == http.MethodOptions && strings.HasSuffix(r.URL.Path, "/blocks") {
			w.Header().Set("Allow", "GET")
			w.WriteHeader(http.StatusMethodNotAllowed)
			return true
		}
		return prevHandler(w, r)
	})

	mainRel, ccauRel := "src/"+clsLower+".clas.abap", "src/"+clsLower+".clas.testclasses.abap"
	mainText := env.writeLines(t, mainRel, newMain)
	_ = env.writeLines(t, ccauRel, newCCAU)
	prID := env.client.callOK(ctx, "sap_pr_commit", map[string]any{
		"title": "Fold CCAU when /blocks unsupported", "message": "RETURNING -> EXPORTING", "transport": tr,
		"steps": []any{
			scenarioSourceStep(t, "CLASS", clsUpper, etag0, tr, mainText, mainRel, false),
			scenarioMCPClassPartStep(t, clsUpper, "testclasses", partETags["testclasses"], tr, newCCAU, ccauRel),
		},
	})["prId"].(string)
	waitAllActiveJobs(t, ctx, env.h.eng)

	pr, err := env.h.eng.prMgr.Get(ctx, prID)
	if err != nil {
		t.Fatalf("Get PR: %v", err)
	}
	backend := &engineMergeBackend{engine: env.h.eng}
	opCtx, err := backend.loadOpContext(ctx, pr)
	if err != nil {
		t.Fatalf("loadOpContext: %v", err)
	}
	steps := sappr.ExtractMergeSteps(pr)
	var mainStep sappr.MergeStep
	for _, st := range steps {
		if parseTypedStep(st).opName == "sap_write_source" {
			mainStep = st
			break
		}
	}
	if mainStep.ObjectKey == "" {
		t.Fatalf("missing sap_write_source step in %+v", steps)
	}
	args := map[string]any{"type": "CLASS", "name": clsUpper, "source": mainText, "expectedEtag": etag0, "transport": tr}
	if err := backend.attachClassPartsForWriteSource(ctx, opCtx, pr, mainStep, parseTypedStep(mainStep), args, etag0); err != nil {
		t.Fatalf("attachClassPartsForWriteSource failed: %v", err)
	}
	gotParts, ok := args["classParts"].(map[string][]string)
	if !ok || !slices.Equal(gotParts["testclasses"], newCCAU) {
		t.Fatalf("expected sibling testclasses folded into classParts even when /blocks unsupported, got classParts=%#v syntaxClassParts=%#v", args["classParts"], args["syntaxClassParts"])
	}
}

// Scenario 2 (#291): dependsOn stack PR1 -> PR2 -> PR3 ETag deferral & real conflict.
func TestScenario_DependsOnStack_ETagDeferAndRealConflict(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
	defer cancel()

	const sharedUpper, sharedLower, indepUpper, indepLower, tr, task = "ZCL_ORDER_SVC", "zcl_order_svc", "ZCL_ORDER_AUDIT", "zcl_order_audit", "DEVK900201", "DEVK900202"
	env := setupScenarioEnv(t, tr, task)
	mkClass := func(name, meth, varName, val string) []string {
		return []string{"CLASS " + name + " DEFINITION PUBLIC.", "  PUBLIC SECTION.", "    METHODS " + meth + ".", "ENDCLASS.", "CLASS " + name + " IMPLEMENTATION.", "  METHOD " + meth + ".", "    DATA(" + varName + ") = '" + val + "'.", "  ENDMETHOD.", "ENDCLASS."}
	}
	sharedV0, sharedV1, sharedV2 := mkClass(sharedLower, "run", "lv_ver", "v0"), mkClass(sharedLower, "run", "lv_ver", "v1_pr1"), mkClass(sharedLower, "run", "lv_ver", "v2_pr2")
	indepV0, indepExt, indepV1 := mkClass(indepLower, "log", "lv_tag", "audit_v0"), mkClass(indepLower, "log", "lv_tag", "audit_external_edit"), mkClass(indepLower, "log", "lv_tag", "audit_v1_pr3")

	sharedETag0, _ := env.sim.SeedClass(sharedUpper, env.pkg, sharedV0, nil)
	indepETag0, _ := env.sim.SeedClass(indepUpper, env.pkg, indepV0, nil)
	sharedRel, indepRel := "src/"+sharedLower+".clas.abap", "src/"+indepLower+".clas.abap"
	env.seedThreadBaseline(t, ctx, "CLASS:"+sharedUpper, sharedETag0, strings.Join(sharedV0, "\n")+"\n", sharedRel)
	env.seedThreadBaseline(t, ctx, "CLASS:"+indepUpper, indepETag0, strings.Join(indepV0, "\n")+"\n", indepRel)

	commitStackPR := func(prID, branch, dep, title, reqTr, objName, rel, etag string, base, target []string, replace bool) string {
		t.Helper()
		tTxt := strings.Join(target, "\n") + "\n"
		res, err := env.h.eng.prMgr.Commit(ctx, sappr.CommitRequest{
			PrID: prID, WorkspaceID: env.h.wsID, WorktreePath: env.h.wsDir, Branch: branch, ProfileID: env.h.profileID,
			OwnerThreadID: env.h.scope.ThreadID, BaseEnv: sappr.BaseEnvDEV, DependsOn: dep, Title: title, Message: title,
			RequestedTransport: reqTr, ReplaceSteps: replace,
			Files: map[string][]byte{rel: []byte(tTxt)}, BaseFiles: map[string][]byte{rel: []byte(strings.Join(base, "\n") + "\n")},
			Steps:  []json.RawMessage{mustMarshalRaw(t, scenarioSourceStep(t, "CLASS", objName, etag, tr, tTxt, rel, true))},
			Author: sappr.SapPrActor{Kind: "agent", ID: "agent", Name: "Agent"},
		})
		if err != nil {
			t.Fatalf("Commit %s: %v", title, err)
		}
		return res.PR.ID
	}

	pr1ID := commitStackPR("", "feat/stack-pr1", "", "Stack PR1", tr, sharedUpper, sharedRel, sharedETag0, sharedV0, sharedV1, false)
	pr2ID := commitStackPR("", "feat/stack-pr2", pr1ID, "Stack PR2", sappr.InheritParentTransport, sharedUpper, sharedRel, "etag-future-after-pr1", sharedV1, sharedV2, false)
	pr3ID := commitStackPR("", "feat/stack-pr3", pr2ID, "Stack PR3", sappr.InheritParentTransport, indepUpper, indepRel, indepETag0, indepV0, indepV1, false)

	// 1. Before PR1 merges: PR2 preflight_etag skipped & non-blocking.
	if pf2 := scenarioFindCheck(env.runChecks(t, ctx, pr2ID, sappr.CheckKindPreflightEtag, sappr.CheckKindStackDependency), sappr.CheckKindPreflightEtag); pf2 == nil || pf2.Status != sappr.CheckStatusSkipped || pf2.Blocking || pf2.Reason == sappr.CheckReasonStaleSource {
		t.Fatalf("expected PR2 preflight skipped: %+v", pf2)
	}
	// 2. External update on independent object -> PR3 fails with stale_source, then rebase resolves.
	indepETagExt := env.sim.SeedSource("CLASS", indepUpper, env.pkg, indepExt)
	if pf3 := scenarioFindCheck(env.runChecks(t, ctx, pr3ID, sappr.CheckKindPreflightEtag), sappr.CheckKindPreflightEtag); pf3 == nil || pf3.Status != sappr.CheckStatusFailure || !pf3.Blocking || pf3.Reason != sappr.CheckReasonStaleSource {
		t.Fatalf("expected PR3 stale_source failure: %+v", pf3)
	}
	commitStackPR(pr3ID, "feat/stack-pr3", "", "rebase PR3", sappr.InheritParentTransport, indepUpper, indepRel, indepETagExt, indepExt, indepV1, true)

	// 3. Merge PR1 -> PR2 auto-rechecks & merges -> PR3 auto-rechecks & merges.
	if pr1M := env.prRPCAndWait(t, ctx, "sap.pr.merge", pr1ID); pr1M.State != sappr.StateMerged {
		t.Fatalf("PR1 merge failed: %s", pr1M.State)
	}
	waitGreen := func(id, desc string) {
		env.waitForPRCondition(t, ctx, id, desc, func(pr *sappr.SapPullRequest) bool {
			pf, dep := scenarioFindCheck(pr, sappr.CheckKindPreflightEtag), scenarioFindCheck(pr, sappr.CheckKindStackDependency)
			return pf != nil && pf.Status == sappr.CheckStatusSuccess && dep != nil && dep.Status == sappr.CheckStatusSuccess
		})
	}
	waitGreen(pr2ID, "PR2 green")
	if pr2M := env.prRPCAndWait(t, ctx, "sap.pr.merge", pr2ID); pr2M.State != sappr.StateMerged {
		t.Fatalf("PR2 merge failed: %s", pr2M.State)
	}
	waitGreen(pr3ID, "PR3 green")
	if pr3M := env.prRPCAndWait(t, ctx, "sap.pr.merge", pr3ID); pr3M.State != sappr.StateMerged {
		t.Fatalf("PR3 merge failed: %s", pr3M.State)
	}
	if got, ok := env.h.fake.SourceLines("CLASS", sharedUpper); !ok || !slices.Equal(got, sharedV2) {
		t.Fatalf("final %s mismatch: %#v", sharedUpper, got)
	}
	if got, ok := env.h.fake.SourceLines("CLASS", indepUpper); !ok || !slices.Equal(got, indepV1) {
		t.Fatalf("final %s mismatch: %#v", indepUpper, got)
	}
}

// Scenario 3 (#293): Cross-object syntax_arch deferral + absent CCAU 404.
func TestScenario_CrossObjectSyntaxDefer_AndEmptyClassPart404(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	const intfUpper, intfLower, clsUpper, clsLower, tr, task = "ZIF_ORDER_API", "zif_order_api", "ZCL_ORDER_SVC", "zcl_order_svc", "DEVK900301", "DEVK900302"
	env := setupScenarioEnv(t, tr, task)

	oldIntf := []string{"INTERFACE " + intfLower + " PUBLIC.", "  METHODS get_status RETURNING VALUE(rv_status) TYPE string.", "ENDINTERFACE."}
	newIntf := []string{"INTERFACE " + intfLower + " PUBLIC.", "  METHODS get_status RETURNING VALUE(rv_status) TYPE string.", "  METHODS calc_total IMPORTING iv_qty TYPE i RETURNING VALUE(rv_total) TYPE i.", "ENDINTERFACE."}
	oldCls := []string{"CLASS " + clsLower + " DEFINITION PUBLIC FINAL CREATE PUBLIC.", "  PUBLIC SECTION.", "    INTERFACES " + intfLower + ".", "ENDCLASS.", "CLASS " + clsLower + " IMPLEMENTATION.", "  METHOD " + intfLower + "~get_status.", "    rv_status = 'OPEN'.", "  ENDMETHOD.", "ENDCLASS."}
	newCls := []string{"CLASS " + clsLower + " DEFINITION PUBLIC FINAL CREATE PUBLIC.", "  PUBLIC SECTION.", "    INTERFACES " + intfLower + ".", "ENDCLASS.", "CLASS " + clsLower + " IMPLEMENTATION.", "  METHOD " + intfLower + "~get_status.", "    rv_status = 'OPEN'.", "  ENDMETHOD.", "  METHOD " + intfLower + "~calc_total.", "    rv_total = iv_qty * 10.", "  ENDMETHOD.", "ENDCLASS."}
	newCCAU := []string{"CLASS ltcl_order_api DEFINITION FOR TESTING DURATION SHORT RISK LEVEL HARMLESS.", "  PRIVATE SECTION.", "    METHODS test_calc FOR TESTING.", "ENDCLASS.", "CLASS ltcl_order_api IMPLEMENTATION.", "  METHOD test_calc.", "    DATA(lo_svc) = NEW " + clsLower + "( ).", "    DATA(lv_res) = lo_svc->" + intfLower + "~calc_total( iv_qty = 3 ).", "  ENDMETHOD.", "ENDCLASS."}

	intfETag0 := env.sim.SeedSource("INTERFACE", intfUpper, env.pkg, oldIntf)
	clsETag0, _ := env.sim.SeedClass(clsUpper, env.pkg, oldCls, nil)
	intfRel, clsRel, ccauRel := "src/"+intfLower+".intf.abap", "src/"+clsLower+".clas.abap", "src/"+clsLower+".clas.testclasses.abap"
	newIntfText, newClsText := env.writeLines(t, intfRel, newIntf), env.writeLines(t, clsRel, newCls)
	_ = env.writeLines(t, ccauRel, newCCAU)

	prID := env.client.callOK(ctx, "sap_pr_commit", map[string]any{
		"title": "Cross-object interface/class + new CCAU", "message": "update", "transport": tr,
		"steps": []any{
			scenarioSourceStep(t, "CLASS", clsUpper, clsETag0, tr, newClsText, clsRel, false),
			scenarioSourceStep(t, "INTERFACE", intfUpper, intfETag0, tr, newIntfText, intfRel, false),
			scenarioMCPClassPartStep(t, clsUpper, "testclasses", "", tr, newCCAU, ccauRel),
		},
	})["prId"].(string)
	waitAllActiveJobs(t, ctx, env.h.eng)
	env.sim.ResetTelemetry()

	checkedPR := env.runChecks(t, ctx, prID, sappr.CheckKindPreflightEtag, sappr.CheckKindSyntaxArch)
	if pf := scenarioFindCheck(checkedPR, sappr.CheckKindPreflightEtag); pf == nil || pf.Status != sappr.CheckStatusSuccess || pf.Blocking {
		t.Fatalf("expected preflight success: %+v", pf)
	}
	syn := scenarioFindCheck(checkedPR, sappr.CheckKindSyntaxArch)
	if syn == nil || syn.Status != sappr.CheckStatusSuccess || syn.Blocking || !strings.Contains(syn.Summary, "Кросс-объектные ссылки на объекты из этого же PR") ||
		!slices.Contains(env.sim.Part404Emitted(), clsUpper+"/testclasses") || len(env.sim.SyntaxErrorsEmitted()) == 0 {
		t.Fatalf("unexpected syntax_arch/telemetry: syn=%+v p404=%v synErrs=%v", syn, env.sim.Part404Emitted(), env.sim.SyntaxErrorsEmitted())
	}

	if merged := env.prRPCAndWait(t, ctx, "sap.pr.merge", prID); merged.State != sappr.StateMerged {
		t.Fatalf("expected StateMerged, got %s", merged.State)
	}
	writes := env.sim.WriteLog()
	intfIdx := slices.IndexFunc(writes, func(w simWriteEvent) bool { return w.ObjType == "INTERFACE" && w.ObjName == intfUpper })
	clsIdx := slices.IndexFunc(writes, func(w simWriteEvent) bool { return w.ObjType == "CLASS" && w.ObjName == clsUpper })
	if intfIdx < 0 || clsIdx < 0 || intfIdx >= clsIdx {
		t.Fatalf("expected INTERFACE written before CLASS: %+v", writes)
	}
	if got, ok := env.h.fake.SourceLines("INTERFACE", intfUpper); !ok || !slices.Equal(got, newIntf) {
		t.Fatalf("INTERFACE mismatch")
	}
	if got, ok := env.h.fake.SourceLines("CLASS", clsUpper); !ok || !slices.Equal(got, newCls) {
		t.Fatalf("CLASS mismatch")
	}
	if got, ok := env.h.fake.ClassPartLines(clsUpper, "testclasses"); !ok || !slices.Equal(got, newCCAU) {
		t.Fatalf("CCAU mismatch")
	}
	if _, resp := env.sim.handleSyntaxCheck("CLASS", clsUpper, newCls, nil); strFromMap(resp.(map[string]any), "status") != "OK" {
		t.Fatalf("post-merge syntax check failed: %+v", resp)
	}
}

// Scenario 4 (#294): replaceSteps idempotency, fail-closed guards & actorKind.
func TestScenario_ReplaceSteps_FailClosedAndIdempotency(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithTimeout(context.Background(), 35*time.Second)
	defer cancel()

	const tr, task = "DEVK900401", "DEVK900402"
	env := setupScenarioEnv(t, tr, task)

	intfV1, intfV2, intfV3 := "INTERFACE zif_order_api PUBLIC.\n  DATA gv_v1 TYPE i.\nENDINTERFACE.\n", "INTERFACE zif_order_api PUBLIC.\n  DATA gv_v2 TYPE i.\nENDINTERFACE.\n", "INTERFACE zif_order_api PUBLIC.\n  DATA gv_v3 TYPE i.\nENDINTERFACE.\n"
	ghostA := "CLASS zcl_order_ghost_a DEFINITION PUBLIC.\nENDCLASS.\nCLASS zcl_order_ghost_a IMPLEMENTATION.\nENDCLASS.\n"
	ghostB := "CLASS zcl_order_ghost_b DEFINITION PUBLIC.\nENDCLASS.\nCLASS zcl_order_ghost_b IMPLEMENTATION.\nENDCLASS.\n"

	pr1ID := env.client.callOK(ctx, "sap_pr_commit", map[string]any{
		"title": "PR1 replaceSteps", "message": "c1", "transport": tr,
		"steps": []any{scenarioSourceStep(t, "INTERFACE", "ZIF_ORDER_API", "new", tr, intfV1, "", false), scenarioSourceStep(t, "CLASS", "ZCL_ORDER_GHOST_A", "new", tr, ghostA, "", false)},
	})["prId"].(string)
	waitAllActiveJobs(t, ctx, env.h.eng)
	env.client.callOK(ctx, "sap_pr_commit", map[string]any{
		"prId": pr1ID, "message": "c2", "replaceSteps": true,
		"steps": []any{scenarioSourceStep(t, "INTERFACE", "ZIF_ORDER_API", "new", tr, intfV2, "", false), scenarioSourceStep(t, "CLASS", "ZCL_ORDER_GHOST_B", "new", tr, ghostB, "", false)},
	})
	waitAllActiveJobs(t, ctx, env.h.eng)
	env.client.callOK(ctx, "sap_pr_commit", map[string]any{
		"prId": pr1ID, "message": "c3", "replaceSteps": true,
		"steps": []any{scenarioSourceStep(t, "INTERFACE", "ZIF_ORDER_API", "new", tr, intfV3, "", false)},
	})
	waitAllActiveJobs(t, ctx, env.h.eng)

	pr1, _ := env.h.eng.prMgr.Get(ctx, pr1ID)
	if steps := sappr.ExtractMergeSteps(pr1); len(pr1.Commits) != 3 || len(steps) != 1 || steps[0].ObjectKey != "INTERFACE:ZIF_ORDER_API" {
		t.Fatalf("unexpected commits/plan: commits=%d steps=%+v", len(pr1.Commits), steps)
	}
	env.sim.ResetTelemetry()
	if m := env.prRPCAndWait(t, ctx, "sap.pr.merge", pr1ID); m.State != sappr.StateMerged || env.sim.WriteCount("INTERFACE", "ZIF_ORDER_API") != 1 || env.h.fake.HasSource("CLASS", "ZCL_ORDER_GHOST_A") || env.h.fake.HasSource("CLASS", "ZCL_ORDER_GHOST_B") {
		t.Fatalf("unexpected PR1 merge: state=%s writes=%d", m.State, env.sim.WriteCount("INTERFACE", "ZIF_ORDER_API"))
	}

	// 2a. Fail-closed while merging (deterministic barrier).
	prActiveID := env.client.callOK(ctx, "sap_pr_commit", map[string]any{
		"createNew": true, "title": "PR2 barrier", "message": "init", "transport": tr,
		"steps": []any{scenarioSourceStep(t, "REPORT", "ZREP_ORDER_INFLIGHT", "new", tr, "REPORT zrep_order_inflight.\n", "", false)},
	})["prId"].(string)
	waitAllActiveJobs(t, ctx, env.h.eng)
	barrier := env.sim.InstallWriteBarrier("/REPORT/ZREP_ORDER_INFLIGHT")
	mergeParams, _ := json.Marshal(map[string]any{"prId": prActiveID})
	if res := env.h.eng.CallRPC(ctx, "sap.pr.merge", mergeParams, env.human); !res.OK {
		t.Fatalf("start merge PR2: %s", res.Error)
	}
	select {
	case <-barrier.Entered:
	case <-ctx.Done():
		t.Fatal("barrier timeout")
	}
	env.client.callExpectToolErr(ctx, env.client.identity, "sap_pr_commit", map[string]any{
		"prId": prActiveID, "message": "illegal", "replaceSteps": true,
		"steps": []any{scenarioSourceStep(t, "REPORT", "ZREP_ORDER_INFLIGHT", "new", tr, "REPORT zrep_order_inflight.\nWRITE 'x'.\n", "", false)},
	}, sappr.ErrCodePendingPublication)
	close(barrier.Release)
	env.sim.ClearWriteBarrier()
	if settled := env.h.waitForPRSettled(t, ctx, prActiveID); settled.State != sappr.StateMerged {
		t.Fatalf("expected PR2 merged, got %s", settled.State)
	}

	// 2b. Fail-closed after step 1 written (StateNeedsAttention).
	prPartialID := env.client.callOK(ctx, "sap_pr_commit", map[string]any{
		"createNew": true, "title": "PR3 partial", "message": "two-step", "transport": tr,
		"steps": []any{scenarioSourceStep(t, "REPORT", "ZREP_ORDER_PART1", "new", tr, "REPORT zrep_order_part1.\n", "", false), scenarioSourceStep(t, "REPORT", "ZREP_ORDER_PART2", "new", tr, "REPORT zrep_order_part2.\n", "", false)},
	})["prId"].(string)
	waitAllActiveJobs(t, ctx, env.h.eng)
	env.sim.InjectPublicationFailure(simPublicationFailure{TargetStep: 2, Status: http.StatusUnprocessableEntity, Title: "ABAP activation error", Detail: "ZREP_ORDER_PART2: Syntax error", Remaining: 1})
	if s := env.prRPCAndWait(t, ctx, "sap.pr.merge", prPartialID); s.State != sappr.StateNeedsAttention {
		t.Fatalf("expected needs_attention, got %s", s.State)
	}
	env.client.callExpectToolErr(ctx, env.client.identity, "sap_pr_commit", map[string]any{
		"prId": prPartialID, "message": "illegal after step1", "replaceSteps": true,
		"steps": []any{scenarioSourceStep(t, "REPORT", "ZREP_ORDER_PART2", "new", tr, "REPORT zrep_order_part2.\nWRITE 'fixed'.\n", "", false)},
	}, sappr.ErrCodePendingPublication)

	// 3. Close event actorKind: agent vs user.
	prAgentID := env.client.callOK(ctx, "sap_pr_commit", map[string]any{"createNew": true, "title": "PR4", "message": "init", "transport": tr, "steps": []any{scenarioSourceStep(t, "REPORT", "ZREP_ORDER_CLOSE_A", "new", tr, "REPORT zrep_order_close_a.\n", "", false)}})["prId"].(string)
	prUserID := env.client.callOK(ctx, "sap_pr_commit", map[string]any{"createNew": true, "title": "PR5", "message": "init", "transport": tr, "steps": []any{scenarioSourceStep(t, "REPORT", "ZREP_ORDER_CLOSE_B", "new", tr, "REPORT zrep_order_close_b.\n", "", false)}})["prId"].(string)
	waitAllActiveJobs(t, ctx, env.h.eng)
	env.client.callOK(ctx, "sap_pr_update", map[string]any{"prId": prAgentID, "state": "closed", "reason": "superseded"})
	if ev, ok := env.rec.lastClosedEventForPR(prAgentID); !ok || ev["actorKind"] != "agent" {
		t.Fatalf("expected actorKind=agent, got %+v", ev)
	}
	closeParams, _ := json.Marshal(map[string]any{"prId": prUserID, "reason": "human close"})
	if res := env.h.eng.CallRPC(ctx, "sap.pr.close", closeParams, env.human); !res.OK {
		t.Fatalf("sap.pr.close: %s", res.Error)
	}
	if ev, ok := env.rec.lastClosedEventForPR(prUserID); !ok || ev["actorKind"] != "user" {
		t.Fatalf("expected actorKind=user, got %+v", ev)
	}
}

// Scenario 5 (#292 + recovery): Partial failure -> needs_attention error -> reconcile -> resume.
func TestScenario_PartialFailure_NeedsAttentionErrorAndResume(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithTimeout(context.Background(), 35*time.Second)
	defer cancel()

	const tr, task, abapErr = "DEVK900501", "DEVK900502", "ZCL_ORDER_SVC: Field LV_ORDER_TAX is unknown at line 6"
	env := setupScenarioEnv(t, tr, task)
	intfSrc := "INTERFACE zif_order_api PUBLIC.\n  METHODS calc RETURNING VALUE(rv_val) TYPE i.\nENDINTERFACE.\n"
	clsSrc := "CLASS zcl_order_svc DEFINITION PUBLIC.\n  PUBLIC SECTION.\n    INTERFACES zif_order_api.\nENDCLASS.\nCLASS zcl_order_svc IMPLEMENTATION.\n  METHOD zif_order_api~calc.\n    rv_val = 42.\n  ENDMETHOD.\nENDCLASS.\n"
	repSrc := "REPORT zrep_order_run.\nDATA(lo_svc) = NEW zcl_order_svc( ).\n"

	prID := env.client.callOK(ctx, "sap_pr_commit", map[string]any{
		"title": "3-step partial failure recovery", "message": "create 3 objects", "transport": tr,
		"steps": []any{
			scenarioSourceStep(t, "INTERFACE", "ZIF_ORDER_API", "new", tr, intfSrc, "", false),
			scenarioSourceStep(t, "CLASS", "ZCL_ORDER_SVC", "new", tr, clsSrc, "", false),
			scenarioSourceStep(t, "REPORT", "ZREP_ORDER_RUN", "new", tr, repSrc, "", false),
		},
	})["prId"].(string)
	waitAllActiveJobs(t, ctx, env.h.eng)

	env.sim.InjectPublicationFailure(simPublicationFailure{TargetStep: 2, Status: http.StatusUnprocessableEntity, Title: "ABAP activation error", Detail: abapErr, Remaining: 1})
	failed := env.prRPCAndWait(t, ctx, "sap.pr.merge", prID)
	statusJSON, _ := json.Marshal(env.client.callOK(ctx, "sap_pr_status", map[string]any{"prId": prID}))
	if failed.State != sappr.StateNeedsAttention || failed.LastMergeJob == nil || !strings.Contains(failed.LastMergeJob.ErrorMessage, abapErr) ||
		failed.LastReconcile == nil || !strings.Contains(failed.LastReconcile.Summary, abapErr) || !strings.Contains(string(statusJSON), abapErr) ||
		env.sim.WriteCount("INTERFACE", "ZIF_ORDER_API") != 1 || env.sim.WriteCount("CLASS", "ZCL_ORDER_SVC") != 0 || env.sim.WriteCount("REPORT", "ZREP_ORDER_RUN") != 0 {
		t.Fatalf("unexpected partial failure state: %+v", failed)
	}

	env.sim.ClearPublicationFailure()
	if rec := env.prRPCAndWait(t, ctx, "sap.pr.reconcile", prID); rec.LastReconcile == nil || rec.LastReconcile.RecordedSteps != 1 || rec.LastReconcile.UnknownSteps != 0 {
		t.Fatalf("unexpected reconcile: %+v", rec.LastReconcile)
	}
	if resumed := env.prRPCAndWait(t, ctx, "sap.pr.resumeMerge", prID); resumed.State != sappr.StateMerged ||
		env.sim.WriteCount("INTERFACE", "ZIF_ORDER_API") != 1 || env.sim.WriteCount("CLASS", "ZCL_ORDER_SVC") != 1 || env.sim.WriteCount("REPORT", "ZREP_ORDER_RUN") != 1 {
		t.Fatalf("unexpected resume outcome: state=%s writes=%+v", resumed.State, env.sim.WriteLog())
	}
	for _, c := range [][3]string{{"INTERFACE", "ZIF_ORDER_API", intfSrc}, {"CLASS", "ZCL_ORDER_SVC", clsSrc}, {"REPORT", "ZREP_ORDER_RUN", repSrc}} {
		if lines, ok := env.h.fake.SourceLines(c[0], c[1]); !ok || strings.Join(lines, "\n")+"\n" != c[2] {
			t.Fatalf("SAP %s:%s mismatch", c[0], c[1])
		}
	}
}

// Scenario 6: Preflight vs Merge plan parity invariant.
func TestScenario_PreflightMergePlanParity(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithTimeout(context.Background(), 35*time.Second)
	defer cancel()

	const tr, task = "DEVK900601", "DEVK900602"
	env := setupScenarioEnv(t, tr, task)

	intfETag := env.sim.SeedSource("INTERFACE", "ZIF_ORDER_API", env.pkg, []string{"INTERFACE zif_order_api PUBLIC.", "  METHODS get_id RETURNING VALUE(rv_id) TYPE i.", "ENDINTERFACE."})
	svcETag, _ := env.sim.SeedClass("ZCL_ORDER_SVC", env.pkg, []string{"CLASS zcl_order_svc DEFINITION PUBLIC.", "  PUBLIC SECTION.", "    INTERFACES zif_order_api.", "ENDCLASS.", "CLASS zcl_order_svc IMPLEMENTATION.", "  METHOD zif_order_api~get_id.", "    rv_id = 1.", "  ENDMETHOD.", "ENDCLASS."}, nil)
	ctrlETag, _ := env.sim.SeedClass("ZCL_ORDER_CTRL", env.pkg, []string{"CLASS zcl_order_ctrl DEFINITION PUBLIC.", "  PUBLIC SECTION.", "    METHODS exec IMPORTING io_svc TYPE REF TO zcl_order_svc.", "ENDCLASS.", "CLASS zcl_order_ctrl IMPLEMENTATION.", "  METHOD exec.", "  ENDMETHOD.", "ENDCLASS."}, nil)
	repETag := env.sim.SeedSource("REPORT", "ZREP_ORDER_RUN", env.pkg, []string{"REPORT zrep_order_run.", "DATA lo_ctrl TYPE REF TO zcl_order_ctrl."})

	intfText := env.writeLines(t, "src/zif_order_api.intf.abap", []string{"INTERFACE zif_order_api PUBLIC.", "  METHODS get_id RETURNING VALUE(rv_id) TYPE i.", "  METHODS get_code RETURNING VALUE(rv_code) TYPE string.", "ENDINTERFACE."})
	svcText := env.writeLines(t, "src/zcl_order_svc.clas.abap", []string{"CLASS zcl_order_svc DEFINITION PUBLIC.", "  PUBLIC SECTION.", "    INTERFACES zif_order_api.", "ENDCLASS.", "CLASS zcl_order_svc IMPLEMENTATION.", "  METHOD zif_order_api~get_id.", "    rv_id = 2.", "  ENDMETHOD.", "  METHOD zif_order_api~get_code.", "    rv_code = 'ORD'.", "  ENDMETHOD.", "ENDCLASS."})
	ctrlText := env.writeLines(t, "src/zcl_order_ctrl.clas.abap", []string{"CLASS zcl_order_ctrl DEFINITION PUBLIC.", "  PUBLIC SECTION.", "    METHODS exec IMPORTING io_svc TYPE REF TO zcl_order_svc.", "ENDCLASS.", "CLASS zcl_order_ctrl IMPLEMENTATION.", "  METHOD exec.", "    DATA(lv_c) = io_svc->zif_order_api~get_code( ).", "  ENDMETHOD.", "ENDCLASS."})
	repText := env.writeLines(t, "src/zrep_order_run.prog.abap", []string{"REPORT zrep_order_run.", "DATA(lo_ctrl) = NEW zcl_order_ctrl( ).", "lo_ctrl->exec( NEW zcl_order_svc( ) )."})

	prID := env.client.callOK(ctx, "sap_pr_commit", map[string]any{
		"title": "Parity multi-object flow", "message": "draft", "transport": tr,
		"steps": []any{scenarioSourceStep(t, "REPORT", "ZREP_ORDER_DROPPED", "new", tr, "REPORT zrep_order_dropped.\n", "", false)},
	})["prId"].(string)
	waitAllActiveJobs(t, ctx, env.h.eng)

	env.sim.ResetTelemetry()
	env.client.callOK(ctx, "sap_pr_commit", map[string]any{
		"prId": prID, "message": "reverse 4-object chain", "replaceSteps": true,
		"steps": []any{
			scenarioSourceStep(t, "REPORT", "ZREP_ORDER_RUN", repETag, tr, repText, "src/zrep_order_run.prog.abap", false),
			scenarioSourceStep(t, "CLASS", "ZCL_ORDER_CTRL", ctrlETag, tr, ctrlText, "src/zcl_order_ctrl.clas.abap", false),
			scenarioSourceStep(t, "CLASS", "ZCL_ORDER_SVC", svcETag, tr, svcText, "src/zcl_order_svc.clas.abap", false),
			scenarioSourceStep(t, "INTERFACE", "ZIF_ORDER_API", intfETag, tr, intfText, "src/zif_order_api.intf.abap", false),
		},
	})
	waitAllActiveJobs(t, ctx, env.h.eng)

	pr, _ := env.h.eng.prMgr.Get(ctx, prID)
	plannedSteps, _ := sappr.ExtractMergeStepsWithBlobs(pr, func(sha string) ([]byte, error) { return env.h.eng.prMgr.ReadBlob(ctx, sha) })
	expectedOrder := []string{"INTERFACE:ZIF_ORDER_API", "CLASS:ZCL_ORDER_SVC", "CLASS:ZCL_ORDER_CTRL", "REPORT:ZREP_ORDER_RUN"}
	planOrder := mapSlice(plannedSteps, func(st sappr.MergeStep) string { return st.ObjectKey })
	preflightSyntaxOrder := env.sim.SyntaxCheckLog()
	preflightProbeOrder := uniqueStrings(env.sim.PreflightProbeLog(), false, false)
	if !slices.Equal(planOrder, expectedOrder) || !slices.Equal(preflightProbeOrder, expectedOrder) || !slices.Equal(preflightSyntaxOrder, expectedOrder) {
		t.Fatalf("order mismatch: plan=%v probe=%v syntax=%v want=%v", planOrder, preflightProbeOrder, preflightSyntaxOrder, expectedOrder)
	}
	for _, kind := range []string{sappr.CheckKindPreflightEtag, sappr.CheckKindSyntaxArch} {
		if chk := scenarioFindCheck(pr, kind); chk == nil || chk.Status != sappr.CheckStatusSuccess || chk.Blocking {
			t.Fatalf("expected %s=success: %+v", kind, chk)
		}
	}

	env.sim.ResetTelemetry()
	merged := env.prRPCAndWait(t, ctx, "sap.pr.merge", prID)
	mergeOrder := mapSlice(env.sim.WriteLog(), func(w simWriteEvent) string { return w.ObjType + ":" + w.ObjName })
	if merged.State != sappr.StateMerged || !slices.Equal(mergeOrder, expectedOrder) || env.h.fake.HasSource("REPORT", "ZREP_ORDER_DROPPED") {
		t.Fatalf("merge parity failed: state=%s order=%v", merged.State, mergeOrder)
	}
	if merged.LastReconcile != nil && len(merged.LastReconcile.StepStatuses) > 0 {
		recOrder := mapSlice(merged.LastReconcile.StepStatuses, func(ss sappr.ReconcileStepStatus) string { return ss.ObjectKey })
		if !slices.Equal(recOrder, mergeOrder) {
			t.Fatalf("reconcile parity drift: %v != %v", recOrder, mergeOrder)
		}
	}
}

func mustMarshalRaw(t *testing.T, v any) json.RawMessage {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// Scenario (#316): sap_write_source with args.classParts.testclasses on new class creation (expectedEtag="new")
// and on updating an existing class with unchanged MAIN must persist TESTCLASSES and report changedFiles >= 1.
func TestScenario_Issue316_WriteSourceClassParts_CreateNewAndUpdateUnchangedMain(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
	defer cancel()

	const clsNewUpper, clsNewLower, clsUpdUpper, clsUpdLower, tr, task = "ZCL_316_NEW", "zcl_316_new", "ZCL_316_UPD", "zcl_316_upd", "DEVK900316", "DEVK900317"
	env := setupScenarioEnv(t, tr, task)

	newMain := []string{
		"CLASS " + clsNewLower + " DEFINITION PUBLIC FINAL CREATE PUBLIC.",
		"  PUBLIC SECTION.",
		"    METHODS run RETURNING VALUE(rv_val) TYPE i.",
		"ENDCLASS.",
		"CLASS " + clsNewLower + " IMPLEMENTATION.",
		"  METHOD run.",
		"    rv_val = 42.",
		"  ENDMETHOD.",
		"ENDCLASS.",
	}
	newCCAU := []string{
		"CLASS ltcl_316_new DEFINITION FOR TESTING DURATION SHORT RISK LEVEL HARMLESS.",
		"  PRIVATE SECTION.",
		"    METHODS test_run FOR TESTING.",
		"ENDCLASS.",
		"CLASS ltcl_316_new IMPLEMENTATION.",
		"  METHOD test_run.",
		"    DATA(lv_res) = NEW " + clsNewLower + "( )->run( ).",
		"  ENDMETHOD.",
		"ENDCLASS.",
	}

	// Case 1: New class creation (type="CLAS", expectedEtag="new") with inline args.classParts.testclasses.
	createCommit := env.client.callOK(ctx, "sap_pr_commit", map[string]any{
		"createNew": true, "title": "Create ZCL_316_NEW with inline testclasses", "message": "create with CCAU", "transport": tr,
		"steps": []any{map[string]any{
			"tool": "sap_write_source",
			"args": map[string]any{
				"type": "CLAS", "name": clsNewUpper, "expectedEtag": "new", "packageName": env.pkg, "transport": tr,
				"source":     strings.Join(newMain, "\n") + "\n",
				"classParts": map[string]any{"testclasses": newCCAU},
			},
		}},
	})
	createPRID := createCommit["prId"].(string)
	if cf, _ := createCommit["changedFiles"].(float64); cf < 2 {
		t.Fatalf("create PR: expected changedFiles >= 2 (main + testclasses), got %v (%#v)", createCommit["changedFiles"], createCommit)
	}
	waitAllActiveJobs(t, ctx, env.h.eng)
	if merged := env.prRPCAndWait(t, ctx, "sap.pr.merge", createPRID); merged.State != sappr.StateMerged {
		t.Fatalf("create PR: expected StateMerged, got %s (%+v)", merged.State, merged.LastMergeJob)
	}
	if gotMain, ok := env.h.fake.SourceLines("CLASS", clsNewUpper); !ok || !slices.Equal(gotMain, newMain) {
		t.Fatalf("create PR: SAP MAIN mismatch: ok=%v got=%#v", ok, gotMain)
	}
	if gotCCAU, ok := env.h.fake.ClassPartLines(clsNewUpper, "testclasses"); !ok || !slices.Equal(gotCCAU, newCCAU) {
		t.Fatalf("create PR: expected TESTCLASSES persisted in SAP, got ok=%v lines=%#v", ok, gotCCAU)
	}

	// Case 2: Existing class update with unchanged MAIN and populated args.classParts.testclasses.
	updMain := []string{
		"CLASS " + clsUpdLower + " DEFINITION PUBLIC FINAL CREATE PUBLIC.",
		"  PUBLIC SECTION.",
		"    METHODS run RETURNING VALUE(rv_val) TYPE i.",
		"ENDCLASS.",
		"CLASS " + clsUpdLower + " IMPLEMENTATION.",
		"  METHOD run.",
		"    rv_val = 7.",
		"  ENDMETHOD.",
		"ENDCLASS.",
	}
	updCCAU := []string{
		"CLASS ltcl_316_upd DEFINITION FOR TESTING DURATION SHORT RISK LEVEL HARMLESS.",
		"  PRIVATE SECTION.",
		"    METHODS test_run FOR TESTING.",
		"ENDCLASS.",
		"CLASS ltcl_316_upd IMPLEMENTATION.",
		"  METHOD test_run.",
		"    DATA(lv_res) = NEW " + clsUpdLower + "( )->run( ).",
		"  ENDMETHOD.",
		"ENDCLASS.",
	}
	updETag, _ := env.sim.SeedClass(clsUpdUpper, env.pkg, updMain, nil)
	updMainText := strings.Join(updMain, "\n") + "\n"
	env.seedThreadBaseline(t, ctx, "CLASS:"+clsUpdUpper, updETag, updMainText, "src/"+clsUpdLower+".clas.abap")

	updCommit := env.client.callOK(ctx, "sap_pr_commit", map[string]any{
		"createNew": true, "title": "Add testclasses to ZCL_316_UPD with unchanged MAIN", "message": "add CCAU", "transport": tr,
		"steps": []any{map[string]any{
			"tool": "sap_write_source",
			"args": map[string]any{
				"type": "CLAS", "name": clsUpdUpper, "expectedEtag": updETag, "transport": tr,
				"source":     updMainText,
				"classParts": map[string]any{"testclasses": updCCAU},
			},
		}},
	})
	updPRID := updCommit["prId"].(string)
	if cf, _ := updCommit["changedFiles"].(float64); cf < 1 {
		t.Fatalf("update PR: expected changedFiles >= 1 for unchanged MAIN + testclasses, got %v (%#v)", updCommit["changedFiles"], updCommit)
	}
	waitAllActiveJobs(t, ctx, env.h.eng)
	if merged := env.prRPCAndWait(t, ctx, "sap.pr.merge", updPRID); merged.State != sappr.StateMerged {
		t.Fatalf("update PR: expected StateMerged, got %s (%+v)", merged.State, merged.LastMergeJob)
	}
	if gotCCAU, ok := env.h.fake.ClassPartLines(clsUpdUpper, "testclasses"); !ok || !slices.Equal(gotCCAU, updCCAU) {
		t.Fatalf("update PR: expected TESTCLASSES persisted in SAP, got ok=%v lines=%#v", ok, gotCCAU)
	}
}

// Scenario (#321): follow-up testclasses-only PR after PR #1 merges CLASS + testclasses
// and sap_checkout(force=true, refreshBaseline=true) refreshes baseline must pass preflight_etag
// using the per-part testclasses ETag rather than the main class ETag.
func TestIssue321_FollowUpTestclassesOnlyPR_PreflightUsesPerPartETag(t *testing.T) {
	t.Parallel()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	const clsUpper, clsLower, tr, task = "ZCL_ORDER_SERVICE", "zcl_order_service", "DEVK900321", "DEVK900322"
	env := setupScenarioEnv(t, tr, task)

	mainV1 := []string{
		"CLASS " + clsLower + " DEFINITION PUBLIC FINAL CREATE PUBLIC.",
		"  PUBLIC SECTION.",
		"    METHODS calc_total RETURNING VALUE(rv_total) TYPE i.",
		"ENDCLASS.",
		"CLASS " + clsLower + " IMPLEMENTATION.",
		"  METHOD calc_total.",
		"    rv_total = 10.",
		"  ENDMETHOD.",
		"ENDCLASS.",
	}
	mainV2 := []string{
		"CLASS " + clsLower + " DEFINITION PUBLIC FINAL CREATE PUBLIC.",
		"  PUBLIC SECTION.",
		"    METHODS calc_total RETURNING VALUE(rv_total) TYPE i.",
		"ENDCLASS.",
		"CLASS " + clsLower + " IMPLEMENTATION.",
		"  METHOD calc_total.",
		"    rv_total = 20.",
		"  ENDMETHOD.",
		"ENDCLASS.",
	}
	ccauV1 := []string{
		"CLASS ltcl_order_service DEFINITION FOR TESTING DURATION SHORT RISK LEVEL HARMLESS.",
		"  PRIVATE SECTION.",
		"    METHODS test_calc_total FOR TESTING.",
		"ENDCLASS.",
		"CLASS ltcl_order_service IMPLEMENTATION.",
		"  METHOD test_calc_total.",
		"    DATA(lv_val) = NEW " + clsLower + "( )->calc_total( ).",
		"    cl_abap_unit_assert=>assert_equals( act = lv_val exp = 10 ).",
		"  ENDMETHOD.",
		"ENDCLASS.",
	}
	ccauV2 := []string{
		"CLASS ltcl_order_service DEFINITION FOR TESTING DURATION SHORT RISK LEVEL HARMLESS.",
		"  PRIVATE SECTION.",
		"    METHODS test_calc_total FOR TESTING.",
		"ENDCLASS.",
		"CLASS ltcl_order_service IMPLEMENTATION.",
		"  METHOD test_calc_total.",
		"    DATA(lv_val) = NEW " + clsLower + "( )->calc_total( ).",
		"    cl_abap_unit_assert=>assert_equals( act = lv_val exp = 20 ).",
		"  ENDMETHOD.",
		"ENDCLASS.",
	}
	ccauV3 := []string{
		"CLASS ltcl_order_service DEFINITION FOR TESTING DURATION SHORT RISK LEVEL HARMLESS.",
		"  PRIVATE SECTION.",
		"    METHODS test_calc_total FOR TESTING.",
		"ENDCLASS.",
		"CLASS ltcl_order_service IMPLEMENTATION.",
		"  METHOD test_calc_total.",
		"    DATA(lv_actual) = NEW " + clsLower + "( )->calc_total( ).",
		"    cl_abap_unit_assert=>assert_equals( act = lv_actual exp = 20 msg = 'total' ).",
		"    cl_abap_unit_assert=>assert_not_initial( lv_actual ).",
		"  ENDMETHOD.",
		"ENDCLASS.",
	}

	env.sim.SeedClass(clsUpper, env.pkg, mainV1, map[string][]string{"testclasses": ccauV1})

	// Initial checkout creates main + testclasses files in worktree and records baseline.
	co1 := env.client.callOK(ctx, "sap_checkout", map[string]any{
		"type": "CLASS", "name": clsUpper, "transport": tr,
	})
	if co1["status"] != "ready" {
		t.Fatalf("initial sap_checkout expected ready, got %#v", co1)
	}
	co1BL, _ := co1["baseline"].(map[string]any)
	co1PartETags, _ := co1BL["partEtags"].(map[string]any)
	ccauETagV1, _ := co1PartETags["testclasses"].(string)
	if ccauETagV1 == "" || ccauETagV1 == co1BL["etag"] {
		t.Fatalf("initial sap_checkout expected distinct testclasses partEtag, got baseline=%#v", co1BL)
	}

	mainRel, ccauRel := "src/"+clsLower+".clas.abap", "src/"+clsLower+".clas.testclasses.abap"

	// PR #1: edit both MAIN and testclasses and merge.
	env.writeLines(t, mainRel, mainV2)
	env.writeLines(t, ccauRel, ccauV2)
	pr1ID := env.client.callOK(ctx, "sap_pr_commit", map[string]any{
		"createNew": true, "title": "Update ZCL_ORDER_SERVICE and tests", "message": "v2", "transport": tr,
		"paths": []any{mainRel, ccauRel},
	})["prId"].(string)
	waitAllActiveJobs(t, ctx, env.h.eng)
	checkedPR1 := env.runChecks(t, ctx, pr1ID, sappr.CheckKindPreflightEtag)
	if chk := scenarioFindCheck(checkedPR1, sappr.CheckKindPreflightEtag); chk == nil || chk.Status != sappr.CheckStatusSuccess || chk.Blocking {
		t.Fatalf("PR #1 expected preflight_etag=success, got %+v", chk)
	}
	if merged := env.prRPCAndWait(t, ctx, "sap.pr.merge", pr1ID); merged.State != sappr.StateMerged {
		t.Fatalf("PR #1 expected StateMerged, got %s (%+v)", merged.State, merged.LastMergeJob)
	}

	// Refresh baseline via sap_checkout(force=true, refreshBaseline=true).
	co2 := env.client.callOK(ctx, "sap_checkout", map[string]any{
		"type": "CLASS", "name": clsUpper, "transport": tr, "force": true, "refreshBaseline": true,
	})
	if co2["status"] != "ready" {
		t.Fatalf("refresh sap_checkout expected ready, got %#v", co2)
	}
	co2BL, _ := co2["baseline"].(map[string]any)
	co2PartETags, _ := co2BL["partEtags"].(map[string]any)
	ccauETagV2, _ := co2PartETags["testclasses"].(string)
	if ccauETagV2 == "" || ccauETagV2 == ccauETagV1 || ccauETagV2 == co2BL["etag"] {
		t.Fatalf("refresh sap_checkout expected updated distinct testclasses partEtag, got baseline=%#v (v1=%q)", co2BL, ccauETagV1)
	}

	// PR #2: edit only testclasses (3 lines) and commit via paths[].
	env.writeLines(t, ccauRel, ccauV3)
	pr2ID := env.client.callOK(ctx, "sap_pr_commit", map[string]any{
		"createNew": true, "title": "Refine ZCL_ORDER_SERVICE testclasses", "message": "v3", "transport": tr,
		"paths": []any{ccauRel},
	})["prId"].(string)
	waitAllActiveJobs(t, ctx, env.h.eng)

	pr2, err := env.h.eng.prMgr.Get(ctx, pr2ID)
	if err != nil {
		t.Fatalf("get PR #2: %v", err)
	}
	if got := pr2.StepBaseETags[ccauRel]; got != ccauETagV2 {
		t.Fatalf("PR #2 StepBaseETags[%q] = %q, want testclasses ETag %q (main=%q)", ccauRel, got, ccauETagV2, co2BL["etag"])
	}
	if got := pr2.StepBaseETags["CLASS:"+clsUpper+":part:testclasses"]; got != ccauETagV2 {
		t.Fatalf("PR #2 StepBaseETags[part] = %q, want %q", got, ccauETagV2)
	}

	checkedPR2 := env.runChecks(t, ctx, pr2ID, sappr.CheckKindPreflightEtag)
	if chk := scenarioFindCheck(checkedPR2, sappr.CheckKindPreflightEtag); chk == nil || chk.Status != sappr.CheckStatusSuccess || chk.Blocking {
		t.Fatalf("PR #2 expected preflight_etag=success, got %+v", chk)
	}
	if merged := env.prRPCAndWait(t, ctx, "sap.pr.merge", pr2ID); merged.State != sappr.StateMerged {
		t.Fatalf("PR #2 expected StateMerged, got %s (%+v)", merged.State, merged.LastMergeJob)
	}
	if gotCCAU, ok := env.h.fake.ClassPartLines(clsUpper, "testclasses"); !ok || !slices.Equal(gotCCAU, ccauV3) {
		t.Fatalf("PR #2 SAP CCAU mismatch: ok=%v got=%#v", ok, gotCCAU)
	}
}
