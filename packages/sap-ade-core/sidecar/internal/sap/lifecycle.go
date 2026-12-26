package sap

import (
	"cmp"
	"context"
	"encoding/base64"
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"sap-ade-sidecar/internal/domain/abap"
)

type MaintenanceDialog struct {
	FunctionGroup      *string `json:"functionGroup,omitempty"`
	AuthorizationGroup *string `json:"authorizationGroup,omitempty"`
}
type objectTypeSpec struct {
	tadir, occType, sourceKind string
	maxLen                     int
	isDDIC, canDelete          bool
	ctsPrefixes, invTypes      []string
}
type future[T any] struct {
	v   T
	err error
}

func goFetch[T any](steps *[]func(), fn func() (T, error)) *future[T] {
	f := &future[T]{}
	*steps = append(*steps, func() { f.v, f.err = fn() })
	return f
}
func goDo(steps *[]func(), fn func() error) *error {
	var err error
	*steps = append(*steps, func() { err = fn() })
	return &err
}

var (
	objectTypeSpecs = map[string]objectTypeSpec{
		"CLASS":          {"CLAS", "CLASS", "CLASS", 30, false, true, []string{"CLAS", "R3TR CLAS"}, []string{"CLASS"}},
		"INTERFACE":      {"INTF", "INTERFACE", "INTERFACE", 30, false, true, []string{"INTF", "R3TR INTF"}, []string{"INTERFACE"}},
		"REPORT":         {"PROG", "REPORT", "REPORT", 40, false, true, []string{"REPS", "LIMU REPS", "PROG", "R3TR PROG"}, []string{"REPORT", "INCLUDE"}},
		"INCLUDE":        {"PROG", "INCLUDE", "INCLUDE", 40, false, true, []string{"REPS", "LIMU REPS", "PROG", "R3TR PROG"}, []string{"REPORT", "INCLUDE"}},
		"FUNCTION":       {"FUNC", "FUNCTION", "FUNCTION", 30, false, false, []string{"FUNC", "LIMU FUNC", "FUGR", "R3TR FUGR"}, []string{"FUNCTION"}},
		"FUNCTION_GROUP": {"FUGR", "FUNCTION_GROUP", "", 26, false, true, []string{"FUGR", "R3TR FUGR"}, []string{"FUGR"}},
		"FUGR":           {"FUGR", "FUNCTION_GROUP", "", 26, false, true, []string{"FUGR", "R3TR FUGR"}, []string{"FUGR"}},
		"DEVC":           {"DEVC", "", "", 30, false, true, nil, []string{"DEVC"}},
		"TABL":           {"TABL", "TABL", "", 16, true, false, nil, []string{"TABL"}},
		"STRUCTURE":      {"TABL", "STRUCTURE", "", 30, true, false, nil, []string{"STRUCTURE", "TABL"}},
		"TTYP":           {"TTYP", "TTYP", "", 30, true, false, nil, []string{"TTYP"}},
		"DTEL":           {"DTEL", "DTEL", "", 30, true, false, nil, []string{"DTEL"}},
		"DOMA":           {"DOMA", "DOMA", "", 30, true, false, nil, []string{"DOMA"}},
		"MSAG":           {"MSAG", "MSAG", "", 20, true, false, nil, []string{"MSAG"}},
		"VIEW":           {"VIEW", "VIEW", "", 16, true, false, nil, []string{"VIEW"}},
		"ENQU":           {"ENQU", "ENQU", "", 16, true, false, nil, []string{"ENQU"}},
		"SHLP":           {"SHLP", "SHLP", "", 30, true, false, nil, []string{"SHLP"}},
		"ENHO":           {"ENHO", "ENHO", "", 30, true, false, nil, []string{"ENHO"}},
		"CCAU":           {"CLAS", "CLASS", "CLASS", 30, false, false, []string{"CINC", "LIMU CINC", "CLAS", "R3TR CLAS"}, []string{"CLASS"}},
	}
	tadirToSpecKey = map[string]string{
		"CLAS": "CLASS", "INTF": "INTERFACE", "PROG": "REPORT", "INCL": "INCLUDE", "FUGR": "FUGR", "FUNC": "FUNCTION",
		"TABL": "TABL", "STRU": "STRUCTURE", "STRUCTURE": "STRUCTURE", "TTYP": "TTYP", "DTEL": "DTEL", "DOMA": "DOMA",
		"MSAG": "MSAG", "VIEW": "VIEW", "ENQU": "ENQU", "SHLP": "SHLP", "ENHO": "ENHO", "DEVC": "DEVC", "CCAU": "CCAU",
	}
	customerFunctionGroupName  = regexp.MustCompile(`^[ZY][A-Z0-9_]{0,25}$`)
	readFunctionGroupName      = regexp.MustCompile(`^[A-Z][A-Z0-9_]{0,25}$`)
	customerFunctionModuleName = regexp.MustCompile(`^[ZY][A-Z0-9_]{0,29}$`)
	plainClassTargetName       = regexp.MustCompile(`^[ZY][A-Z0-9_]{0,29}$`)
	lifecycleComponentName     = regexp.MustCompile(`^[A-Z_/][A-Z0-9_/]{0,29}$`)
	lifecycleRedefinitionName  = regexp.MustCompile(`^(?:[A-Z_/][A-Z0-9_/]{0,29}~)?[A-Z_][A-Z0-9_]{0,29}$`)
	lifecycleParameterName     = regexp.MustCompile(`^[A-Z][A-Z0-9_]{0,29}$`)
	lifecycleParameterType     = regexp.MustCompile(`^[A-Z0-9_/]{1,132}$`)
	lifecycleRepositoryType    = regexp.MustCompile(`^[A-Z0-9]{4}$`)
	lifecyclePackageName       = regexp.MustCompile(`^(?:/[A-Z0-9_]+/)?[A-Z0-9_$]+$`)
	lifecycleObjectName        = regexp.MustCompile(`^(?:[ZY][A-Z0-9_/]{0,39}|/[A-Z0-9_]{1,8}/[A-Z0-9_/]{1,30})$`)
	lifecycleMoveObjectName    = regexp.MustCompile(`^(?:[ZY][A-Z0-9_/]*(?: +[A-Z0-9_/]+)*|/[A-Z0-9_]{1,8}/[A-Z0-9_/]+(?: +[A-Z0-9_/]+)*)$`)
	structureComponentName     = regexp.MustCompile(`^[A-Z][A-Z0-9_]{0,29}$`)
	enhancementCategoryPattern = regexp.MustCompile(`^[0-4]$`)
	visibilityMap              = map[string]string{"PUBLIC": "PUBLIC", "2": "PUBLIC", "PROTECTED": "PROTECTED", "1": "PROTECTED", "PRIVATE": "PRIVATE", "0": "PRIVATE"}
	directionMap               = map[string]string{"": "IMPORTING", "IMPORTING": "IMPORTING", "I": "IMPORTING", "0": "IMPORTING", "EXPORTING": "EXPORTING", "E": "EXPORTING", "1": "EXPORTING", "CHANGING": "CHANGING", "C": "CHANGING", "2": "CHANGING", "RETURNING": "RETURNING", "R": "RETURNING", "3": "RETURNING"}
	methodVisKeyMap            = map[string]string{"PROTECTED": "CPRO", "PRIVATE": "CPRI"}
	overviewListKeys           = map[string]string{"METHOD": "methods", "ATTRIBUTE": "attributes", "EVENT": "events", "TYPE": "types"}
	ccauNoActWarning           = "Backend did not return an activation confirmation for testclasses (CCAU). Verify activation (for example via sap_activate) before running sap_run_unit_tests."

	s1, s0, bType                 = stringSchema(1, 0, ""), stringSchema(0, 0, ""), Object{"type": "boolean"}
	componentWriteResponse        = staticSchema(objS("name:s1,status:s1,etag:s1,sourceVerified:b,?verificationNote:?s,?activation:?o"))
	classPartWriteResponse        = staticSchema(objS("name:s1,part:s1,status:s1,etag:s1,?activation:?o"))
	structureWriteResponse        = staticSchema(objS("structureName:s1,operation=updated,packageName:s,request:s,task:s,activationRc:n,activationLog:a,structure:s,hash:h64", Object{"structure": objS("name:s1,?description:s,?enhancementCategory:s,?packageName:s,components:a")}))
	ddicDeletedResponse           = staticSchema(objS("type:s1,name:s1,operation=deleted,packageName:s,request:s,task:s,log:a"))
	objectPackageResponse         = staticSchema(objS("type:s1,name:s1,oldPackage:s1,newPackage:s1,transport:?s", Object{"type": stringSchema(4, 4, `^[A-Z0-9]{4}$`)}))
	objectDeletedResponse         = staticSchema(objS("name:s1,status=OBJECT_DELETED"))
	functionGroupResponse         = staticSchema(objS("functionGroup:s1,shortText:s,packageName:s"))
	functionModuleCreatedResponse = staticSchema(objS("name:s1,status=CREATED_INACTIVE,etag:s"))
	createdAtFunctionGroup        = staticSchema(objS("functionGroup:s1,packageName:s1,request:s,registrationCompleted:b"))
	newModuleRequestResponse      = staticSchema(objS("functionGroup:s1,holders:a,failure:s", Object{"holders": arraySchema(objS("request:s,owner:s,tasks:as,ownTask:s"))}))
)

type sapAbort struct{ err error }

func runChecked[T any](fn func() (T, error)) (res T, err error) {
	defer func() {
		if r := recover(); r != nil {
			if a, ok := r.(sapAbort); ok {
				err = a.err
				return
			}
			panic(r)
		}
	}()
	return fn()
}
func abortIf(err error) {
	if err != nil {
		panic(sapAbort{err})
	}
}
func abortP(phase string, write any, err error) {
	if err != nil {
		panic(sapAbort{partial(err, phase, write)})
	}
}
func must[T any](v T, err error) T { abortIf(err); return v }
func mustObj(phase string, write any) func(Object, error) Object {
	return func(v Object, err error) Object { abortP(phase, write, err); return v }
}
func mustAny(phase string, write any) func(any, error) any {
	return func(v any, err error) any { abortP(phase, write, err); return v }
}
func failIf(cond bool, code, msg string, details ...Object) {
	if cond {
		panic(sapAbort{problem(code, msg, details...)})
	}
}
func failPIf(cond bool, phase string, write any, code, msg string, details ...Object) {
	if cond {
		panic(sapAbort{partial(problem(code, msg, details...), phase, write)})
	}
}
func specByTADIR(kind string) (objectTypeSpec, bool) {
	s, ok := objectTypeSpecs[tadirToSpecKey[upperTrim(kind)]]
	return s, ok
}
func upperTrim(s string) string { return strings.ToUpper(strings.TrimSpace(s)) }
func lowerTrim(s string) string { return strings.ToLower(strings.TrimSpace(s)) }
func ptr[T any](v T) *T         { return &v }
func derefString(v *string) string {
	if v == nil {
		return ""
	}
	return *v
}
func condStr(cond bool, a, b string) string { return map[bool]string{true: a, false: b}[cond] }
func defaultNow(fn func() time.Time) func() time.Time {
	if fn != nil {
		return fn
	}
	return time.Now
}
func firstErr(errs ...error) error        { return cmp.Or(errs...) }
func setNonEmpty(dst Object, k, v string) { setIf(dst, v != "", k, v) }
func setIf(dst Object, cond bool, k string, v any) {
	if cond {
		dst[k] = v
	}
}
func classPartStatus(part string) string {
	return condStr(part == "testclasses", "TEST_CLASSES_WRITTEN", "CLASS_PART_WRITTEN")
}
func basicAuthHeader(u, p string) string {
	return "Basic " + base64.StdEncoding.EncodeToString([]byte(u+":"+p))
}
func utf16CodeUnits(s string) (u int) {
	for _, r := range s {
		u += map[bool]int{true: 2, false: 1}[r > 0xffff]
	}
	return
}
func truncateRunes(text string, limit int) string {
	if len(text) <= limit {
		return text
	}
	for count, i := 0, 0; i < len(text); count++ {
		if count == limit {
			return text[:i]
		}
		for i++; i < len(text) && text[i]&0xc0 == 0x80; i++ {
		}
	}
	return text
}
func firstNonEmptyStr(m map[string]any, keys ...string) string {
	for _, k := range keys {
		if t := strings.TrimSpace(str(m, k)); t != "" {
			return t
		}
	}
	return ""
}
func ddicReqHeaders(ifMatch, transport string) map[string]string {
	h := map[string]string{}
	if ifMatch != "" {
		h["If-Match"] = ifMatch
	}
	if transport != "" {
		h["X-SAP-Transport"] = transport
	}
	return h
}
func runParallel(fns ...func()) {
	if len(fns) == 0 {
		return
	}
	var wg sync.WaitGroup
	wg.Add(len(fns) - 1)
	for _, fn := range fns[:len(fns)-1] {
		go func(step func()) { defer wg.Done(); step() }(fn)
	}
	fns[len(fns)-1]()
	wg.Wait()
}
func runBounded(ctx context.Context, n, maxWorkers int, fn func(i int)) {
	workers := min(n, max(1, maxWorkers))
	if workers <= 0 {
		return
	}
	var next atomic.Int64
	var wg sync.WaitGroup
	run := func() {
		for idx := int(next.Add(1) - 1); idx < n && (ctx == nil || ctx.Err() == nil); idx = int(next.Add(1) - 1) {
			fn(idx)
		}
	}
	wg.Add(workers - 1)
	for range workers - 1 {
		go func() { defer wg.Done(); run() }()
	}
	run()
	wg.Wait()
}

type (
	locksAndOcc struct {
		locks, occ       Object
		locksErr, occErr error
	}
	ctsReadback struct {
		occ      Object
		occErr   error
		tasks    []string
		tasksErr error
	}
	classMutationPreflight struct {
		source, overview   Object
		status             *objectStatus
		pt                 *prefetchedTransport
		bridgeErr, overErr error
	}
	editorBufferResponse struct {
		FunctionName string   `json:"functionName"`
		Exists       *bool    `json:"exists"`
		SavedAt      *string  `json:"savedAt"`
		File         *string  `json:"file"`
		Include      *string  `json:"include"`
		Lines        []string `json:"lines"`
		ContentHash  *string  `json:"contentHash"`
		Deleted      bool     `json:"deleted"`
		ETag         string   `json:"etag,omitempty"`
	}
	structurePatchPlan struct {
		target                                             Target
		before, payload                                    Object
		after, operations                                  []Object
		status                                             *objectStatus
		transport                                          selectedTransport
		pkg, diff, beforeText, afterText, description, cat string
		changed                                            bool
	}
)

func (lo *locksAndOcc) validate() (*objectStatus, error) {
	if err := cmp.Or(lo.locksErr, lo.occErr); err != nil {
		return nil, err
	}
	if !boolean(lo.occ, "supported") {
		return nil, problem("UNKNOWN_CTS_STATUS", "Backend cannot establish CTS occupancy for this object")
	}
	if boolean(lo.locks, "locked") {
		return nil, problem("OBJECT_LOCKED", "Object is open in an SAP editor; close it before writing", Object{"owner": lo.locks["owner"], "own": lo.locks["own"]})
	}
	return &objectStatus{Locks: lo.locks, Occupancy: lo.occ}, nil
}
func (w *Workflow) requireBridgeCapability(ctx context.Context, name string) error {
	status, err := w.API.cachedBridgeStatus(ctx)
	if err != nil {
		return err
	}
	if !boolean(obj(status, "capabilities"), name) {
		w.API.bridgeLog.Debug(ctx, "bridge capability missing", "capability", name)
		return problem("BRIDGE_UNAVAILABLE", "The SAP bridge does not advertise "+name)
	}
	return nil
}
func (w *Workflow) bridgeInstalled(ctx context.Context, module string) (bool, Object, error) {
	status, err := w.API.cachedBridgeStatus(ctx)
	return err == nil && slices.ContainsFunc(list(status, "installed"), func(item any) bool { s, _ := item.(string); return strings.EqualFold(s, module) }), status, err
}
func (w *Workflow) fullSource(ctx context.Context, kind, name string) (Object, error) {
	res, err := w.API.Source(ctx, Target{Type: kind, Name: name}, "")
	if err == nil && (!strings.EqualFold(str(res, "name"), name) || str(res, "type") != kind || !etagPattern.MatchString(str(res, "etag"))) {
		return nil, problem("INVALID_RESPONSE", "Source response does not identify the requested object and ETag")
	}
	return res, err
}
func (w *Workflow) requireUnlocked(ctx context.Context, t Target) error {
	lock, err := w.locks(ctx, t)
	if err == nil && boolean(lock, "locked") {
		return problem("OBJECT_LOCKED", "Object is open in an SAP editor; close it before writing", Object{"owner": w.API.sanitize(str(lock, "owner")), "own": lock["own"]})
	}
	return err
}
func (w *Workflow) parallelPreflight(ctx context.Context, t Target, transport string, needTasks bool, extra ...func()) (*locksAndOcc, *prefetchedTransport) {
	lo, steps := &locksAndOcc{}, append([]func(){}, extra...)
	steps = append(steps, func() { lo.locks, lo.locksErr = w.locks(ctx, t) }, func() { lo.occ, lo.occErr = w.occupancy(ctx, t) })
	pt := w.appendTransportPrefetch(ctx, &steps, transport, needTasks)
	runParallel(steps...)
	return lo, pt
}
func (w *Workflow) appendCTSReadback(ctx context.Context, steps *[]func(), t Target, selected selectedTransport, alwaysOcc, uncached bool) *ctsReadback {
	rb := &ctsReadback{}
	if alwaysOcc || selected.number != "" {
		*steps = append(*steps, func() { rb.occ, rb.occErr = w.occupancy(ctx, t) })
	}
	if selected.number != "" {
		*steps = append(*steps, func() { rb.tasks, rb.tasksErr = w.fetchEligibleTasks(ctx, selected.parent, uncached) })
	}
	return rb
}
func (w *Workflow) parallelCTSReadback(ctx context.Context, t Target, selected selectedTransport, alwaysOcc, uncached bool, extra ...func()) *ctsReadback {
	steps := append([]func(){}, extra...)
	rb := w.appendCTSReadback(ctx, &steps, t, selected, alwaysOcc, uncached)
	runParallel(steps...)
	return rb
}
func (w *Workflow) validateModifiableTransportHeader(header Object, hdrErr error) error {
	if hdrErr != nil {
		return hdrErr
	}
	if str(header, "status") != "D" {
		return problem("TRANSPORT_NOT_MODIFIABLE", "Transport/task must have status D")
	}
	if str(header, "strkorr") != "" && upperTrim(str(header, "user")) != upperTrim(w.API.Config.User) {
		return problem("TRANSPORT_TASK_NOT_OWNED", "Supply a task owned by the current SAP user")
	}
	return nil
}
func parseClassPartReadError(err error, part string) (bool, error) {
	var e *ToolError
	if errors.As(err, &e) && e.Code == "HTTP_404" {
		if e.objectAbsent {
			return true, nil
		}
		d := Object{"status": http.StatusNotFound, "mutationMayHaveOccurred": false}
		setNonEmpty(d, "part", part)
		return false, problem("GATEWAY_404", "The gateway returned HTTP 404 without confirming the class-pool part is absent", d)
	}
	return false, err
}
func (w *Workflow) putClassPart(ctx context.Context, t Target, transport selectedTransport, part string, partLines []string, ifMatch string, wrapPartial bool) (Object, string, error) {
	wrap := func(err error, phase string, write any) error {
		if wrapPartial {
			return partial(err, phase, write)
		}
		return err
	}
	body := Object{"lines": partLines}
	setNonEmpty(body, "transport", transport.number)
	write, err := w.API.validated(ctx, "PUT", "/api/ide/source/CLASS/"+url.PathEscape(t.Name)+"/part/"+url.PathEscape(part), body, ddicReqHeaders(ifMatch, ""), true, classPartWriteResponse)
	if err != nil {
		return nil, "", wrap(err, "write_class_part", nil)
	}
	w.cache.InvalidateObject(w.API.Config.System, t)
	exp := classPartStatus(part)
	if !strings.EqualFold(str(write, "name"), t.Name) || str(write, "part") != part || str(write, "status") != exp || str(write, "etag") != sourceETag(partLines) {
		return nil, "", wrap(problem("INVALID_RESPONSE", "Class-part response did not confirm the submitted lines", Object{"part": part, "write": write}), "write_class_part", write)
	}
	if write["activation"] != nil {
		if err := checkActivation(write["activation"]); err != nil {
			return nil, "", wrap(err, "activation", write)
		}
	}
	return write, exp, nil
}
func checkReadbackObj(phase string, expected, got Object, readErr error, emptyMsg string) *VerificationResult {
	if readErr != nil {
		return ptr(NewUnverifiableResult(phase, readErr, expected))
	}
	if got == nil {
		return ptr(NewUnverifiableResult(phase, problem("INVALID_RESPONSE", emptyMsg), expected))
	}
	return nil
}
func verifySourceETagReadback(phase string, expected, src Object, srcErr error, expectedETag, emptyMsg, mismatchMsg string) *VerificationResult {
	if fail := checkReadbackObj(phase, expected, src, srcErr, emptyMsg); fail != nil {
		return fail
	}
	if str(src, "etag") == "" {
		return ptr(NewUnverifiableResult(phase, problem("INVALID_RESPONSE", emptyMsg), expected))
	}
	if str(src, "etag") != expectedETag {
		return ptr(NewMismatchResult(phase, "READBACK_MISMATCH", mismatchMsg, expected, Object{"etag": str(src, "etag")}, Object{"actualEtag": str(src, "etag")}))
	}
	return nil
}
func (w *Workflow) probeEndpointSupport(ctx context.Context, method, template, path string) (endpointSupportState, int, error) {
	methodUpper, baseURL, system := upperTrim(method), w.API.Config.BaseURL, w.API.Config.System
	if cached, ok := w.cache.getEndpointSupport(baseURL, system, methodUpper, template); ok {
		return cached, 0, nil
	}
	return w.cache.doEndpointSupport(ctx, baseURL, system, methodUpper, template, func() (endpointSupportState, int, error) {
		if cached, ok := w.cache.getEndpointSupport(baseURL, system, methodUpper, template); ok {
			return cached, 0, nil
		}
		status, allow, objectAbsent, reqErr := w.API.OptionsAllow(ctx, path)
		if reqErr != nil {
			return endpointSupportUnknown, 0, notCancelled(ctx)
		}
		if (status == http.StatusOK || status == http.StatusNoContent || status == http.StatusMethodNotAllowed) && len(allow) > 0 {
			ok := slices.Contains(allow, methodUpper)
			w.cache.setEndpointSupport(baseURL, system, methodUpper, template, ok)
			return map[bool]endpointSupportState{true: endpointSupportYes, false: endpointSupportNo}[ok], status, nil
		}
		if status == http.StatusNotFound && !objectAbsent {
			w.cache.setEndpointSupport(baseURL, system, methodUpper, template, false)
			return endpointSupportNo, status, nil
		}
		return endpointSupportUnknown, status, nil
	})
}
func lifecycleLines(raw []string) ([]string, error) {
	if slices.ContainsFunc(raw, func(l string) bool { return strings.ContainsAny(l, "\r\n\x00") }) {
		return nil, problem("INVALID_SOURCE", "Every line must be free of line breaks and NUL")
	}
	return raw, nil
}
func (w *Workflow) classOverviewObject(ctx context.Context, name string) (Object, error) {
	raw, err := w.API.Request(ctx, "GET", "/api/ide/class/"+url.PathEscape(name)+"/overview", nil, nil, false)
	if err != nil {
		return nil, err
	}
	ov, ok := raw.(Object)
	if !ok || !strings.EqualFold(str(ov, "name"), name) || (str(ov, "objectType") != "CLAS" && str(ov, "objectType") != "INTF") {
		return nil, problem("INVALID_RESPONSE", "Class overview response does not identify the requested object")
	}
	return ov, nil
}
func (w *Workflow) lifecycleClassTarget(kind, raw string, plainOnly bool) (Target, error) {
	t, err := normalize(Target{Type: kind, Name: raw})
	if err == nil && (kind == "CLASS" || kind == "INTERFACE") && len(t.Name) > 30 {
		err = problem("INVALID_TARGET", "A class or interface name is limited to 30 characters")
	}
	if err == nil {
		err = w.API.Config.writable(t)
	}
	if err == nil && plainOnly && !plainClassTargetName.MatchString(t.Name) {
		err = problem("INVALID_TARGET", "This operation requires a plain Z/Y class or interface target")
	}
	return t, err
}
func (w *Workflow) requireTransportable(status *objectStatus, kind string) (string, error) {
	if pkg := str(status.Occupancy, "packageName"); pkg != "" && pkg != "$TMP" {
		return pkg, nil
	}
	return "", problem("CLASS_NOT_TRANSPORTABLE", "This operation requires an existing transportable "+kind)
}
func findOverviewComponent(overview Object, kind, name string) Object {
	kinds := []string{"METHOD", "ATTRIBUTE", "EVENT", "TYPE"}
	if kind != "" {
		kinds = []string{strings.ToUpper(kind)}
	}
	for _, k := range kinds {
		for _, raw := range list(overview, overviewListKeys[k]) {
			if c, _ := raw.(Object); strings.EqualFold(str(c, "name"), name) {
				return c
			}
		}
	}
	return nil
}
func verifyComponentWrite(write Object, expectedName string, validStatuses []string, strictETag bool, phase, msg string) error {
	etag := str(write, "etag")
	if !strings.EqualFold(str(write, "name"), expectedName) || !slices.Contains(validStatuses, str(write, "status")) || etag == "" || (strictETag && !etagPattern.MatchString(etag)) || !boolean(write, "sourceVerified") {
		return partial(problem("INVALID_RESPONSE", msg), phase, write)
	}
	if write["activation"] != nil {
		if err := checkActivation(write["activation"]); err != nil {
			return partial(err, "activation", write)
		}
	}
	return nil
}
func (w *Workflow) finishClassCTS(ctx context.Context, t Target, selected selectedTransport, write Object, vr VerificationResult, covers func(any) bool, allKeys []string, rb *ctsReadback) (Object, error) {
	if !vr.Verified() {
		return nil, vr.ToError(write)
	}
	var occ Object
	var tvr VerificationResult
	if len(allKeys) > 0 {
		occ, tvr = w.verifyAllLifecycleMembershipResult(ctx, t, selected, allKeys, rb)
	} else {
		occ, tvr = w.verifyLifecycleMembershipResult(ctx, t, selected, covers, rb)
	}
	if !tvr.Verified() {
		return nil, tvr.ToError(write)
	}
	return occ, nil
}
func (w *Workflow) preflightClassMutation(ctx context.Context, t Target, in Input, needOverview bool, capability string, extraSteps ...func()) (*classMutationPreflight, error) {
	res, steps := &classMutationPreflight{}, append([]func(){}, extraSteps...)
	srcF := goFetch(&steps, func() (Object, error) { return w.fullSource(ctx, t.Type, t.Name) })
	var ovF *future[Object]
	var brE *error
	if needOverview {
		ovF = goFetch(&steps, func() (Object, error) { return w.classOverviewObject(ctx, t.Name) })
	}
	if capability != "" {
		brE = goDo(&steps, func() error { return w.requireBridgeCapability(ctx, capability) })
	}
	lo, pt := w.parallelPreflight(ctx, t, in.Transport, true, steps...)
	res.source, res.pt = srcF.v, pt
	if ovF != nil {
		res.overview, res.overErr = ovF.v, ovF.err
	}
	if brE != nil {
		res.bridgeErr = *brE
	}
	if capability != "" && !needOverview && res.bridgeErr != nil {
		return nil, res.bridgeErr
	}
	if srcF.err != nil {
		return nil, srcF.err
	}
	if str(res.source, "etag") != in.ExpectedETag {
		return nil, staleETag(in.ExpectedETag, str(res.source, "etag"), Object{})
	}
	var err error
	res.status, err = lo.validate()
	if (!needOverview || res.overErr == nil) && err == nil {
		_, err = w.requireTransportable(res.status, t.Type)
	}
	if !needOverview && err != nil {
		return nil, err
	}
	return res, err
}

func (w *Workflow) WriteClassTexts(ctx context.Context, in Input) (any, error) {
	return w.serialize(ctx, func() (any, error) {
		t, desc := must(w.lifecycleClassTarget("CLASS", in.Name, false)), strings.TrimSpace(in.Description)
		failIf(utf16CodeUnits(desc) > 60, "INVALID_ARGUMENTS", "A class description exceeds 60 UTF-16 code units")
		comps, params := make([]Object, 0, len(in.Components)), make([]Object, 0, len(in.Parameters))
		for _, raw := range in.Components {
			kind, name, text := upperTrim(str(raw, "kind")), upperTrim(str(raw, "name")), strings.TrimSpace(str(raw, "description"))
			failIf(kind != "" && overviewListKeys[kind] == "", "INVALID_ARGUMENTS", "A class-text component kind must be METHOD, ATTRIBUTE, TYPE or EVENT")
			failIf(name == "" || strings.Contains(name, "~") || !lifecycleComponentName.MatchString(name) || text == "" || utf16CodeUnits(text) > 60, "INVALID_ARGUMENTS", "Every class-text component needs a valid name and a 1-60 unit description")
			c := Object{"name": name, "description": text}
			setNonEmpty(c, "kind", kind)
			comps = append(comps, c)
		}
		for _, raw := range in.Parameters {
			method, name, text := upperTrim(str(raw, "method")), upperTrim(str(raw, "name")), strings.TrimSpace(str(raw, "description"))
			failIf(!lifecycleComponentName.MatchString(method) || strings.Contains(method, "~") || !lifecycleParameterName.MatchString(name) || text == "" || utf16CodeUnits(text) > 60, "INVALID_ARGUMENTS", "Every parameter text needs a valid method, name and 1-60 unit description")
			params = append(params, Object{"method": method, "name": name, "description": text})
		}
		failIf(desc == "" && len(comps) == 0 && len(params) == 0, "INVALID_ARGUMENTS", "Supply at least one effective text edit")
		var steps []func()
		ovF := goFetch(&steps, func() (Object, error) { return w.classOverviewObject(ctx, t.Name) })
		brF := goFetch(&steps, func() (Object, error) { return w.API.cachedBridgeStatus(ctx) })
		lo, pt := w.parallelPreflight(ctx, t, in.Transport, true, steps...)
		abortIf(ovF.err)
		objectType := str(ovF.v, "objectType")
		t.Type = condStr(objectType == "INTF", "INTERFACE", "CLASS")
		abortIf(w.API.Config.writable(t))
		confirm := "CONFIRM TEXTS " + strings.ToUpper(t.Name)
		failIf(!strings.EqualFold(strings.TrimSpace(in.Confirmation), confirm), "INVALID_ARGUMENTS", "Confirmation must read "+confirm)
		abortIf(brF.err)
		caps := obj(brF.v, "capabilities")
		failIf((desc != "" || len(comps) > 0) && !boolean(caps, "classTexts"), "BRIDGE_UNAVAILABLE", "The SAP bridge does not advertise classTexts")
		failIf(len(params) > 0 && !boolean(caps, "parameterTexts"), "BRIDGE_UNAVAILABLE", "The SAP bridge does not advertise parameterTexts")
		var status *objectStatus
		if t.Type == "INTERFACE" {
			status = must(w.available(ctx, t))
		} else {
			status = must(lo.validate())
		}
		must(w.requireTransportable(status, t.Type))
		selected := must(w.selectTransportPrefetched(ctx, in.Transport, status.Occupancy, false, requireExistingTask, classEdit{usesResolver: true, isClass: t.Type == "CLASS", wholeReason: condStr(t.Type == "CLASS", "Class descriptions require whole-class CTS registration (R3TR CLAS)", "")}, pt))
		body := Object{"transport": selected.number, "confirmation": confirm}
		setNonEmpty(body, "description", desc)
		setIf(body, len(comps) > 0, "components", comps)
		setIf(body, len(params) > 0, "parameters", params)
		written, ok := mustAny("write_class_texts", nil)(w.API.Request(ctx, "POST", "/api/ide/class/"+url.PathEscape(t.Name)+"/texts", body, nil, true)).(Object)
		failPIf(!ok || !strings.EqualFold(str(written, "name"), t.Name) || str(written, "objectType") != objectType, "write_class_texts", written, "INVALID_RESPONSE", "Class-text response does not identify the requested object")
		var rbSteps []func()
		actF := goFetch(&rbSteps, func() (Object, error) { return w.classOverviewObject(ctx, t.Name) })
		ctsRB := w.parallelCTSReadback(ctx, t, selected, false, false, rbSteps...)
		exp := Object{"name": t.Name}
		setNonEmpty(exp, "description", desc)
		setIf(exp, len(comps) > 0, "components", len(comps))
		setIf(exp, len(params) > 0, "parameters", len(params))
		vr := verifyClassTextsReadback(exp, actF.v, actF.err, desc, comps, params)
		occ := must(w.finishClassCTS(ctx, t, selected, written, vr, func(part any) bool { return part == nil }, nil, ctsRB))
		return Object{"status": "TEXTS_WRITTEN", "mutationPerformed": true, "textsVerified": true, "transportVerified": true, "occupancy": occ, "overview": actF.v, "write": written, "verification": vr}, nil
	})
}
func verifyClassTextsReadback(expected, overview Object, readErr error, desc string, comps, params []Object) VerificationResult {
	if fail := checkReadbackObj("class_text_readback", expected, overview, readErr, "Class overview readback returned an empty response"); fail != nil {
		return *fail
	}
	if desc != "" && str(overview, "description") != desc {
		return NewMismatchResult("class_text_readback", "READBACK_MISMATCH", "The class description was not read back as written", expected, Object{"description": str(overview, "description")}, Object{"expected": desc, "actual": str(overview, "description")})
	}
	for _, exp := range comps {
		if act := findOverviewComponent(overview, str(exp, "kind"), str(exp, "name")); act == nil || str(act, "description") != str(exp, "description") {
			return NewMismatchResult("class_text_readback", "READBACK_MISMATCH", "A class component text was not read back as written", expected, Object{"component": act}, Object{"component": exp})
		}
	}
	for _, exp := range params {
		idx := slices.IndexFunc(list(overview, "parameters"), func(raw any) bool {
			p, _ := raw.(Object)
			return strings.EqualFold(str(p, "method"), str(exp, "method")) && strings.EqualFold(str(p, "name"), str(exp, "name"))
		})
		if idx < 0 || str(list(overview, "parameters")[idx].(Object), "description") != str(exp, "description") {
			var act any
			if idx >= 0 {
				act = list(overview, "parameters")[idx]
			}
			return NewMismatchResult("class_text_readback", "READBACK_MISMATCH", "A parameter text was not read back as written", expected, Object{"parameter": act}, Object{"parameter": exp})
		}
	}
	return NewVerifiedResult("class_text_readback", expected, Object{"name": str(overview, "name"), "description": str(overview, "description")})
}

func (w *Workflow) CreateClassComponent(ctx context.Context, in Input) (any, error) {
	return w.createComponent(ctx, in, "CLASS")
}
func (w *Workflow) CreateInterfaceComponent(ctx context.Context, in Input) (any, error) {
	return w.createComponent(ctx, in, "INTERFACE")
}
func (w *Workflow) createComponent(ctx context.Context, in Input, kind string) (any, error) {
	return w.serialize(ctx, func() (any, error) {
		t := must(w.lifecycleClassTarget(kind, in.Name, true))
		ckind, cname, desc, typeSpec := upperTrim(in.Kind), upperTrim(in.Component), strings.TrimSpace(in.Description), strings.TrimSpace(in.TypeSpec)
		failIf(ckind != "METHOD" && ckind != "TYPE", "INVALID_ARGUMENTS", "kind must be METHOD or TYPE")
		failIf(cname == "", "INVALID_ARGUMENTS", "Supply a component name")
		failIf(in.Redefinition && ckind != "METHOD", "INVALID_ARGUMENTS", "redefinition applies only to METHOD")
		failIf(!map[bool]*regexp.Regexp{true: lifecycleRedefinitionName, false: lifecycleComponentName}[in.Redefinition].MatchString(cname), "INVALID_ARGUMENTS", "The component name is invalid")
		failIf(utf16CodeUnits(desc) > 60, "INVALID_ARGUMENTS", "A component description exceeds 60 UTF-16 code units")
		failIf(ckind == "TYPE" && (typeSpec == "" || desc == ""), "INVALID_ARGUMENTS", "A TYPE component requires typeSpec and description")
		visNorm, ok := visibilityMap[cmp.Or(upperTrim(in.Visibility), "PUBLIC")]
		failIf(!ok, "INVALID_ARGUMENTS", "visibility must be PUBLIC, PROTECTED or PRIVATE (or 2, 1, 0)")
		seenP, returning, params := map[string]bool{}, false, make([]Object, 0, len(in.Parameters))
		for _, item := range in.Parameters {
			pn, ts := upperTrim(str(item, "name")), strings.TrimSpace(str(item, "typeSpec"))
			failIf(!lifecycleParameterName.MatchString(pn) || seenP[pn], "INVALID_ARGUMENTS", "Method parameter names must be distinct SAP identifiers")
			failIf(ts == "", "INVALID_ARGUMENTS", "Every method parameter requires a nonblank typeSpec")
			dir, ok := directionMap[upperTrim(str(item, "direction"))]
			failIf(!ok, "INVALID_ARGUMENTS", "Unknown method parameter direction")
			seenP[pn] = true
			p := Object{"name": pn, "typeSpec": ts, "direction": dir}
			if d := strings.TrimSpace(str(item, "description")); d != "" {
				failIf(utf16CodeUnits(d) > 60, "INVALID_ARGUMENTS", "A parameter description exceeds 60 UTF-16 code units")
				p["description"] = d
			}
			setIf(p, boolean(item, "optional"), "optional", true)
			setIf(p, boolean(item, "byValue"), "byValue", true)
			setNonEmpty(p, "defaultValue", strings.TrimSpace(str(item, "defaultValue")))
			if dir == "RETURNING" {
				failIf(returning || boolean(item, "optional") || p["defaultValue"] != nil, "INVALID_ARGUMENTS", "A RETURNING parameter must be unique and cannot be optional or have a default")
				returning = true
			}
			params = append(params, p)
		}
		seenE, excs := map[string]bool{}, make([]string, 0, len(in.Exceptions))
		for _, v := range in.Exceptions {
			en := upperTrim(v)
			failIf(!lifecycleParameterName.MatchString(en) || seenE[en], "INVALID_ARGUMENTS", "Classic exception names must be distinct SAP identifiers")
			seenE[en], excs = true, append(excs, en)
		}
		compLines, redef := must(lifecycleLines(in.Lines)), in.Redefinition
		if kind == "INTERFACE" {
			visNorm, compLines, redef = "PUBLIC", nil, false
		}
		capName := condStr(ckind == "METHOD", condStr(redef, "methodRedefine", condStr(kind == "INTERFACE", "methodCreate", "")), "")
		failIf(in.ExpectedETag == "" || strings.TrimSpace(in.ExpectedETag) != in.ExpectedETag, "INVALID_ETAG", "Use the exact quoted ETag of the full "+kind+" source")
		pf := must(w.preflightClassMutation(ctx, t, in, false, capName))
		var edit classEdit
		if kind == "CLASS" {
			keys := sectionCTSKeys(visNorm)
			if ckind == "METHOD" {
				keys = append([]string{"METH " + cname}, keys...)
			}
			edit = classEdit{keys: uniqueSortedStrings(keys), usesResolver: true, isClass: true}
		}
		selected := must(w.selectTransportPrefetched(ctx, in.Transport, pf.status.Occupancy, false, requireExistingTask, edit, pf.pt))
		body := Object{"kind": ckind, "name": cname, "visibility": visNorm, "transport": selected.number, "isStatic": in.IsStatic, "isAbstract": in.IsAbstract, "isFinal": in.IsFinal, "redefinition": redef}
		setNonEmpty(body, "description", desc)
		setNonEmpty(body, "typeSpec", typeSpec)
		setIf(body, len(compLines) > 0, "lines", compLines)
		setIf(body, len(params) > 0, "parameters", params)
		setIf(body, len(excs) > 0, "exceptions", excs)
		write := mustObj("create_component", nil)(w.API.validated(ctx, "POST", condStr(kind == "INTERFACE", "/api/ide/interfaces/", "/api/ide/classes/")+url.PathEscape(t.Name)+"/components", body, map[string]string{"If-Match": in.ExpectedETag}, true, componentWriteResponse))
		w.cache.InvalidateObject(w.API.Config.System, t)
		expectedStatus := condStr(ckind == "METHOD", condStr(redef, "METHOD_REDEFINED", "METHOD_CREATED"), "TYPE_CREATED")
		abortIf(verifyComponentWrite(write, t.Name+"=>"+cname, []string{expectedStatus}, true, "create_component", "Component write response did not confirm the expected component"))
		var rbSteps []func()
		actF := goFetch(&rbSteps, func() (Object, error) { return w.fullSource(ctx, kind, t.Name) })
		ovF := goFetch(&rbSteps, func() (Object, error) { return w.classOverviewObject(ctx, t.Name) })
		ctsRB := w.parallelCTSReadback(ctx, t, selected, false, false, rbSteps...)
		expMeta := Object{"name": t.Name, "component": cname, "kind": ckind, "etag": str(write, "etag")}
		vr := NewVerifiedResult("component_readback", expMeta, Object{"etag": str(actF.v, "etag"), "componentPresent": true})
		if fail := verifySourceETagReadback("component_readback", expMeta, actF.v, actF.err, str(write, "etag"), "Component source readback returned an incomplete response", "The full source ETag changed after the component write"); fail != nil {
			vr = *fail
		} else if fail := checkReadbackObj("component_readback", expMeta, ovF.v, ovF.err, "Class overview readback returned an empty response"); fail != nil {
			vr = *fail
		} else if findOverviewComponent(ovF.v, ckind, cname) == nil {
			vr = NewMismatchResult("component_readback", "READBACK_MISMATCH", "The new component is absent from the class overview", expMeta, Object{"etag": str(actF.v, "etag"), "componentPresent": false}, Object{"component": cname})
		}
		secKeys := sectionCTSKeys(visNorm)
		occ := must(w.finishClassCTS(ctx, t, selected, write, vr, func(part any) bool {
			pk := ctsPartKey(part)
			return part == nil || (ckind == "METHOD" && pk == "METH "+cname) || (kind == "CLASS" && slices.Contains(secKeys, pk))
		}, nil, ctsRB))
		return Object{"status": expectedStatus, "mutationPerformed": true, "state": "ACTIVE", "sourceVerified": true, "transportVerified": true, "component": cname, "etag": write["etag"], "overview": ovF.v, "occupancy": occ, "write": write, "verificationNote": write["verificationNote"], "verification": vr}, nil
	})
}

func (w *Workflow) MoveMethodVisibility(ctx context.Context, in Input) (any, error) {
	return w.serialize(ctx, func() (any, error) {
		t, method := must(w.lifecycleClassTarget("CLASS", in.Name, true)), upperTrim(in.Method)
		failIf(!lifecycleComponentName.MatchString(method) || strings.Contains(method, "~"), "INVALID_ARGUMENTS", "Visibility moves require a plain class method name")
		visibility, ok := visibilityMap[upperTrim(in.Visibility)]
		failIf(!ok, "INVALID_ARGUMENTS", "visibility must be PUBLIC, PROTECTED or PRIVATE (or 2, 1, 0)")
		var pfSteps []func()
		befF := goFetch(&pfSteps, func() (Object, error) { return w.readClassBlock(ctx, t, classBlock{Method: method}) })
		pf, statusErr := w.preflightClassMutation(ctx, t, in, true, "methodVisibility", pfSteps...)
		if pf == nil {
			abortIf(statusErr)
		}
		abortIf(pf.overErr)
		current := findOverviewComponent(pf.overview, "METHOD", method)
		failIf(current == nil, "COMPONENT_NOT_FOUND", "The class has no such method")
		if strings.EqualFold(str(current, "exposure"), visibility) {
			return Object{"status": "VISIBILITY_UNCHANGED", "mutationPerformed": false, "component": method, "visibility": visibility}, nil
		}
		abortIf(cmp.Or(pf.bridgeErr, befF.err, statusErr))
		oldKey, newKey := cmp.Or(methodVisKeyMap[upperTrim(str(current, "exposure"))], "CPUB"), cmp.Or(methodVisKeyMap[visibility], "CPUB")
		selected := must(w.selectTransportPrefetched(ctx, in.Transport, pf.status.Occupancy, false, requireExistingTask, classEdit{keys: uniqueSortedStrings(append(sectionCTSKeys(str(current, "exposure")), sectionCTSKeys(visibility)...)), usesResolver: true, isClass: true}, pf.pt))
		write := mustObj("move_method_visibility", nil)(w.API.validated(ctx, "PUT", "/api/ide/classes/"+url.PathEscape(t.Name)+"/components/"+url.PathEscape(method)+"/visibility", Object{"visibility": visibility, "transport": selected.number}, map[string]string{"If-Match": in.ExpectedETag}, true, componentWriteResponse))
		w.cache.InvalidateObject(w.API.Config.System, t)
		abortIf(verifyComponentWrite(write, t.Name+"=>"+method, []string{"VISIBILITY_CHANGED", "VISIBILITY_UNCHANGED"}, false, "move_method_visibility", "Visibility response did not confirm the move"))
		var rbSteps []func()
		aftF := goFetch(&rbSteps, func() (Object, error) { return w.classOverviewObject(ctx, t.Name) })
		bodF := goFetch(&rbSteps, func() (Object, error) { return w.readClassBlock(ctx, t, classBlock{Method: method}) })
		ctsRB := w.parallelCTSReadback(ctx, t, selected, false, false, rbSteps...)
		expMeta := Object{"method": method, "visibility": visibility, "bodyEtag": str(befF.v, "etag")}
		vr := NewVerifiedResult("visibility_readback", expMeta, Object{"exposure": visibility, "bodyEtag": str(bodF.v, "etag")})
		if fail := checkReadbackObj("visibility_readback", expMeta, aftF.v, aftF.err, "Class overview readback returned an empty response"); fail != nil {
			vr = *fail
		} else if moved := findOverviewComponent(aftF.v, "METHOD", method); moved == nil || !strings.EqualFold(str(moved, "exposure"), visibility) {
			vr = NewMismatchResult("visibility_readback", "READBACK_MISMATCH", "The method exposure was not read back as moved", expMeta, Object{"exposure": str(moved, "exposure")}, Object{"method": method, "visibility": visibility})
		} else if fail := checkReadbackObj("visibility_readback", expMeta, bodF.v, bodF.err, "Method body readback returned an empty response"); fail != nil {
			vr = *fail
		} else if _, hasLines := bodF.v["lines"]; !hasLines {
			vr = NewUnverifiableResult("visibility_readback", problem("INVALID_RESPONSE", "Method body readback did not include source lines"), expMeta)
		} else if !slices.Equal(lines(befF.v), lines(bodF.v)) || str(befF.v, "etag") != str(bodF.v, "etag") {
			vr = NewMismatchResult("visibility_readback", "READBACK_MISMATCH", "Moving a method changed its implementation body", expMeta, Object{"bodyEtag": str(bodF.v, "etag")}, Object{"method": method})
		}
		occ := must(w.finishClassCTS(ctx, t, selected, write, vr, nil, []string{oldKey, newKey}, ctsRB))
		return Object{"status": "VISIBILITY_CHANGED", "mutationPerformed": true, "sourceVerified": true, "transportVerified": true, "component": method, "visibility": visibility, "etag": write["etag"], "occupancy": occ, "write": write, "verification": vr}, nil
	})
}

func (w *Workflow) WriteClassPart(ctx context.Context, in Input) (any, error) {
	return w.serialize(ctx, func() (any, error) {
		t, key := must(w.lifecycleClassTarget("CLASS", in.Name, true)), classPartKeys[in.Part]
		failIf(key == "", "INVALID_TARGET", "Choose locals_def, locals_imp, macros or testclasses")
		linesToWrite := must(lifecycleLines(in.Lines))
		failIf(len(linesToWrite) == 0, "INVALID_SOURCE", "Supply a nonempty array of lines")
		var steps []func()
		befF := goFetch(&steps, func() (Object, error) { return w.readClassBlock(ctx, t, classBlock{Part: in.Part}) })
		lo, pt := w.parallelPreflight(ctx, t, in.Transport, true, steps...)
		absent, header := must(parseClassPartReadError(befF.err, "")), ""
		if absent {
			if in.ExpectedETag != "" {
				abortIf(staleETag(in.ExpectedETag, "", Object{"absent": true}))
			}
		} else {
			failIf(!etagPattern.MatchString(in.ExpectedETag), "INVALID_ETAG", "Use the quoted ETag of the existing class-pool part")
			if str(befF.v, "etag") != in.ExpectedETag {
				abortIf(staleETag(in.ExpectedETag, str(befF.v, "etag"), Object{}))
			}
			header = in.ExpectedETag
		}
		status := must(lo.validate())
		must(w.requireTransportable(status, "CLASS"))
		selected := must(w.selectTransportPrefetched(ctx, in.Transport, status.Occupancy, false, requireExistingTask, classEdit{keys: []string{key}, usesResolver: true, isClass: true}, pt))
		write, expectedStatus, err := w.putClassPart(ctx, t, selected, in.Part, linesToWrite, header, true)
		abortIf(err)
		var vr VerificationResult
		ctsRB := w.parallelCTSReadback(ctx, t, selected, false, false, func() { vr = w.verifyClassPartReadback(ctx, t, in.Part, linesToWrite) })
		occ := must(w.finishClassCTS(ctx, t, selected, write, vr, func(part any) bool { return part == nil || ctsPartKey(part) == key }, nil, ctsRB))
		out := Object{"status": expectedStatus, "mutationPerformed": true, "sourceVerified": true, "part": in.Part, "etag": write["etag"], "activation": write["activation"], "occupancy": occ, "write": write, "verification": vr}
		setIf(out, in.Part == "testclasses" && write["activation"] == nil, "warning", ccauNoActWarning)
		return out, nil
	})
}
func (w *Workflow) verifyClassPartReadback(ctx context.Context, t Target, part string, expected []string) VerificationResult {
	expMeta := Object{"name": t.Name, "part": part, "etag": sourceETag(expected), "lineCount": len(expected)}
	actual, err := w.readClassBlock(ctx, t, classBlock{Part: part})
	if err != nil {
		if sapObjectAbsent(err) && !slices.ContainsFunc(expected, abapCodeLine) {
			return NewVerifiedResult("part_readback", expMeta, Object{"part": part, "readback": "NO_CODE"})
		}
		return NewUnverifiableResult("part_readback", err, expMeta)
	}
	if fail := checkReadbackObj("part_readback", expMeta, actual, nil, "Class-pool part readback returned an empty response"); fail != nil {
		return *fail
	}
	if _, hasLines := actual["lines"]; !hasLines {
		return NewUnverifiableResult("part_readback", problem("INVALID_RESPONSE", "Class-pool part readback did not include source lines"), expMeta)
	}
	actualLines := lines(actual)
	actSummary := Object{"part": part, "etag": str(actual, "etag"), "lineCount": len(actualLines)}
	if !slices.Equal(expected, actualLines) {
		return NewMismatchResult("part_readback", "READBACK_MISMATCH", "The class-pool part was not read back as written", expMeta, actSummary)
	}
	return NewVerifiedResult("part_readback", expMeta, actSummary)
}

func (w *Workflow) DeleteClassComponent(ctx context.Context, in Input) (any, error) {
	return w.serialize(ctx, func() (any, error) {
		t, comp := must(w.lifecycleClassTarget("CLASS", in.Name, true)), upperTrim(in.Component)
		failIf(!lifecycleComponentName.MatchString(comp) || strings.Contains(comp, "~"), "INVALID_ARGUMENTS", "Deletion requires a plain class method name")
		failIf(in.Transport == "", "TRANSPORT_REQUIRED", "Supply the modifiable Workbench request/task in transport")
		pf := must(w.preflightClassMutation(ctx, t, in, true, ""))
		abortIf(pf.overErr)
		current := findOverviewComponent(pf.overview, "METHOD", comp)
		failIf(current == nil, "COMPONENT_NOT_FOUND", "The class has no such method")
		deleteKeys := append([]string{"METH " + comp}, sectionCTSKeys(str(current, "exposure"))...)
		selected := must(w.selectTransportPrefetched(ctx, in.Transport, pf.status.Occupancy, false, requireExistingTask, classEdit{keys: uniqueSortedStrings(deleteKeys), usesResolver: true, isClass: true}, pf.pt))
		write := mustObj("delete_class_component", nil)(w.API.validated(ctx, "DELETE", "/api/ide/classes/"+url.PathEscape(t.Name)+"/components/"+url.PathEscape(comp)+"?transport="+url.QueryEscape(selected.number), nil, map[string]string{"If-Match": in.ExpectedETag}, true, componentWriteResponse))
		w.cache.InvalidateObject(w.API.Config.System, t)
		abortIf(verifyComponentWrite(write, t.Name+"=>"+comp, []string{"METHOD_DELETED"}, false, "delete_class_component", "Component deletion did not confirm the method and source readback"))
		var rbSteps []func()
		aftF := goFetch(&rbSteps, func() (Object, error) { return w.classOverviewObject(ctx, t.Name) })
		srcF := goFetch(&rbSteps, func() (Object, error) { return w.fullSource(ctx, "CLASS", t.Name) })
		ctsRB := w.parallelCTSReadback(ctx, t, selected, false, false, rbSteps...)
		expAbs, expSrc := Object{"name": t.Name, "component": comp, "present": false}, Object{"name": t.Name, "component": comp, "present": false, "etag": str(write, "etag")}
		vr := NewVerifiedResult("source_readback", expSrc, Object{"present": false, "etag": str(srcF.v, "etag")})
		if fail := checkReadbackObj("component_absence_readback", expAbs, aftF.v, aftF.err, "Class overview readback returned an empty response"); fail != nil {
			vr = *fail
		} else if _, ok := aftF.v["methods"].([]any); !ok {
			vr = NewUnverifiableResult("component_absence_readback", problem("INVALID_RESPONSE", "Class overview readback did not include a methods list"), expAbs)
		} else if findOverviewComponent(aftF.v, "METHOD", comp) != nil {
			vr = NewMismatchResult("component_absence_readback", "READBACK_MISMATCH", "The deleted method is still present in the class overview", expAbs, Object{"present": true}, Object{"component": comp})
		} else if fail := verifySourceETagReadback("source_readback", expSrc, srcF.v, srcF.err, str(write, "etag"), "Full class source readback returned an incomplete response", "The full class ETag changed after the component deletion"); fail != nil {
			vr = *fail
		}
		occ := must(w.finishClassCTS(ctx, t, selected, write, vr, func(part any) bool { return part == nil || ctsPartKey(part) == "METH "+comp }, nil, ctsRB))
		return Object{"status": "METHOD_DELETED", "mutationPerformed": true, "sourceVerified": true, "transportVerified": true, "component": comp, "etag": write["etag"], "occupancy": occ, "write": write, "verification": vr}, nil
	})
}

func structureComponentKey(c Object, validate bool) (string, error) {
	return runChecked(func() (string, error) {
		if kind := lowerTrim(str(c, "kind")); kind == "include" {
			if inc := strings.ToUpper(firstNonEmptyStr(c, "type", "include")); inc != "" {
				return ".INCLUDE " + inc, nil
			}
			failIf(validate, "INVALID_ARGUMENTS", "An include component requires the included structure name in type")
			return "", nil
		} else if name := upperTrim(str(c, "name")); !validate {
			return name, nil
		} else {
			failIf(!structureComponentName.MatchString(name), "INVALID_ARGUMENTS", "A structure component needs a valid name")
			failIf(slices.Contains([]string{"dataelement", "structure", "tabletype", "reference"}, kind) && strings.TrimSpace(str(c, "type")) == "", "INVALID_ARGUMENTS", "This component kind requires type")
			failIf(kind == "builtin" && strings.TrimSpace(str(c, "dataType")) == "", "INVALID_ARGUMENTS", "A builtIn component requires dataType")
			failIf(!slices.Contains([]string{"dataelement", "structure", "tabletype", "reference", "builtin"}, kind), "INVALID_ARGUMENTS", condStr(kind == "", "A structure component requires kind", "Unknown structure component kind"))
			return name, nil
		}
	})
}
func structureOpSelector(op Object) (string, error) {
	if s := cmp.Or(condStr(upperTrim(str(op, "include")) != "", ".INCLUDE "+upperTrim(str(op, "include")), ""), upperTrim(str(op, "name"))); s != "" {
		return s, nil
	}
	return "", problem("INVALID_ARGUMENTS", "A structure operation needs name or include")
}
func (w *Workflow) selectDDICTransport(ctx context.Context, pkg, transport string, occupancy Object, pt *prefetchedTransport, localMsg string) (selectedTransport, error) {
	if pkg == "$TMP" {
		if transport != "" {
			return selectedTransport{}, problem("INVALID_ARGUMENTS", localMsg)
		}
		return selectedTransport{}, nil
	}
	return w.selectTransportPrefetched(ctx, transport, occupancy, false, requireExistingTask, classEdit{}, pt)
}
func (w *Workflow) readDDICPreflight(ctx context.Context, t Target, expectedETag, transport, capability string, bridgeFirst bool) (Object, Object, *prefetchedTransport, error, error) {
	var steps []func()
	brE := goDo(&steps, func() error { return w.requireBridgeCapability(ctx, capability) })
	befF := goFetch(&steps, func() (Object, error) { return w.readDDIC(ctx, t) })
	occF := goFetch(&steps, func() (Object, error) { return w.occupancy(ctx, t) })
	pt := w.appendTransportPrefetch(ctx, &steps, transport, true)
	runParallel(steps...)
	if bridgeFirst && *brE != nil {
		return nil, nil, nil, nil, *brE
	}
	if befF.err != nil {
		return nil, nil, nil, nil, befF.err
	}
	if !strings.EqualFold(str(befF.v, "etag"), expectedETag) {
		return nil, nil, nil, nil, staleETag(expectedETag, str(befF.v, "etag"), Object{})
	}
	if !bridgeFirst && *brE != nil {
		return nil, nil, nil, nil, *brE
	}
	return befF.v, occF.v, pt, occF.err, nil
}
func (w *Workflow) preflightStructurePatch(ctx context.Context, in Input, withDiff bool) (*structurePatchPlan, error) {
	return runChecked(func() (*structurePatchPlan, error) {
		t := Target{Type: "STRUCTURE", Name: upperTrim(in.Name)}
		failIf(!etagPattern.MatchString(in.ExpectedETag), "INVALID_ETAG", "Use the quoted hash returned by sap_read_ddic for the structure")
		abortIf(w.API.Config.writable(t))
		before, occupancy, pt, occErr, err := w.readDDICPreflight(ctx, t, in.ExpectedETag, in.Transport, "structureWrite", true)
		abortIf(err)
		failIf(boolean(before, "inactiveVersion") || len(list(before, "components")) == 0, "STRUCTURE_NOT_WRITABLE", "The structure has an inactive version or no active components")
		failIf(len(in.Operations) == 0, "INVALID_ARGUMENTS", "Supply at least one structure operation")
		ops := make([]Object, 0, len(in.Operations))
		for _, opObj := range in.Operations {
			op := lowerTrim(str(opObj, "op"))
			norm := Object{"op": op}
			if op == "add" || op == "modify" {
				c, ok := opObj["component"].(map[string]any)
				failIf(!ok || c == nil, "INVALID_ARGUMENTS", "add and modify require a component")
				must(structureComponentKey(c, true))
				norm["component"] = c
			} else {
				failIf(op != "remove", "INVALID_ARGUMENTS", "op must be add, modify or remove")
			}
			for _, f := range []string{"name", "include", "after", "before"} {
				setNonEmpty(norm, f, strings.TrimSpace(str(opObj, f)))
			}
			if _, err := structureOpSelector(opObj); err != nil {
				failIf(op != "add", "INVALID_ARGUMENTS", "A structure operation needs name or include")
				c := opObj["component"].(map[string]any)
				if lowerTrim(str(c, "kind")) == "include" {
					norm["include"] = strings.ToUpper(firstNonEmptyStr(c, "type", "include"))
				} else {
					norm["name"] = upperTrim(str(c, "name"))
				}
			}
			ops = append(ops, norm)
		}
		var beforeComps []Object
		for _, item := range list(before, "components") {
			if c, ok := item.(Object); ok {
				beforeComps = append(beforeComps, c)
			}
		}
		comps := slices.Clone(beforeComps)
		indexOf := func(key string) int {
			return slices.IndexFunc(comps, func(c Object) bool { k, _ := structureComponentKey(c, false); return k == key })
		}
		for _, op := range ops {
			if str(op, "op") == "add" {
				c := op["component"].(map[string]any)
				key := must(structureComponentKey(c, true))
				failIf(indexOf(key) >= 0, "INVALID_ARGUMENTS", "Structure components must have distinct keys", Object{"component": key})
				pos := len(comps)
				for _, anc := range []struct {
					f   string
					off int
				}{{"after", 1}, {"before", 0}} {
					if ref := upperTrim(str(op, anc.f)); ref != "" {
						found := indexOf(ref)
						failIf(found < 0, "INVALID_ARGUMENTS", "The "+anc.f+" component does not exist", Object{"component": ref})
						pos = found + anc.off
						break
					}
				}
				comps = slices.Insert(comps, pos, c)
			} else {
				key := must(structureOpSelector(op))
				found := indexOf(key)
				failIf(found < 0, "INVALID_ARGUMENTS", "The structure component does not exist", Object{"component": key})
				if str(op, "op") == "modify" {
					comps[found] = op["component"].(map[string]any)
				} else {
					comps = slices.Delete(comps, found, found+1)
				}
			}
		}
		failIf(len(comps) == 0, "INVALID_ARGUMENTS", "A structure patch must leave at least one component")
		seen := make(map[string]bool, len(comps))
		for _, c := range comps {
			key, _ := structureComponentKey(c, false)
			failIf(key == "" || seen[key], "INVALID_ARGUMENTS", condStr(key == "", "A structure component has no usable key", "Structure components must have distinct keys"), Object{"component": key})
			seen[key] = true
		}
		desc, cat := strings.TrimSpace(in.Description), strings.TrimSpace(derefString(in.EnhancementCategory))
		failIf(cat != "" && !enhancementCategoryPattern.MatchString(cat), "INVALID_ARGUMENTS", "enhancementCategory must be a digit from 0 to 4")
		failIf(utf16CodeUnits(desc) > 60, "INVALID_ARGUMENTS", "A structure description exceeds 60 UTF-16 code units")
		beforeDoc, afterDoc := Object{"components": beforeComps}, Object{"components": comps}
		for _, pair := range [][2]string{{"description", desc}, {"enhancementCategory", cat}} {
			setNonEmpty(beforeDoc, pair[0], str(before, pair[0]))
			setNonEmpty(afterDoc, pair[0], cmp.Or(pair[1], str(before, pair[0])))
		}
		diff, beforeText, afterText, changed, err := diffJSONDocs(beforeDoc, afterDoc, withDiff)
		abortIf(err)
		pkg := str(before, "packageName")
		abortIf(validateDDICCatalog(pkg, false, occupancy, occErr, "The active structure and CTS catalog do not agree"))
		payload := Object{"operations": ops}
		setNonEmpty(payload, "description", desc)
		setNonEmpty(payload, "enhancementCategory", cat)
		selected := must(w.selectDDICTransport(ctx, pkg, in.Transport, occupancy, pt, "Omit transport for a local structure"))
		return &structurePatchPlan{t, before, payload, comps, ops, &objectStatus{Locks: Object{}, Occupancy: occupancy}, selected, pkg, diff, beforeText, afterText, desc, cat, changed}, nil
	})
}
func (w *Workflow) PreviewStructurePatch(ctx context.Context, in Input) (any, error) {
	p, err := w.preflightStructurePatch(ctx, in, true)
	if err != nil {
		return nil, err
	}
	return Object{"system": w.API.Config.System, "target": p.target, "expectedEtag": in.ExpectedETag, "packageName": p.pkg, "transport": p.transport.number, "changed": p.changed, "operations": p.operations, "components": p.after, "diff": p.diff, "beforeText": p.beforeText, "afterText": p.afterText, "locks": p.status.Locks, "occupancy": p.status.Occupancy, "note": "Read-only simulation. The backend applies the operations to the active INTTAB and rechecks the ETag, CTS and activation."}, nil
}
func (w *Workflow) PatchStructure(ctx context.Context, in Input) (any, error) {
	return w.serialize(ctx, func() (any, error) {
		p := must(w.preflightStructurePatch(ctx, in, false))
		if !p.changed {
			return Object{"status": "UNCHANGED", "mutationPerformed": false, "etag": in.ExpectedETag}, nil
		}
		write := mustObj("patch_structure", nil)(w.API.validated(ctx, "PATCH", "/api/ide/structures/"+url.PathEscape(p.target.Name), p.payload, ddicReqHeaders(in.ExpectedETag, p.transport.number), true, structureWriteResponse))
		hash, err := validateDDICWriteResult(p.target, write, "updated", p.pkg, p.transport)
		abortP("patch_structure", write, err)
		var rbSteps []func()
		actF := goFetch(&rbSteps, func() (Object, error) { return w.readDDIC(ctx, p.target) })
		ctsRB := w.parallelCTSReadback(ctx, p.target, p.transport, false, false, rbSteps...)
		actual, vr := w.retryDDICReadback(ctx, "structure_readback", p.target, hashETag(hash), "", false, "The active structure does not match the patch result", actF.v, actF.err)
		occ := must(w.finishClassCTS(ctx, p.target, p.transport, write, vr, func(part any) bool { return part == nil }, nil, ctsRB))
		return Object{"status": "UPDATED", "mutationPerformed": true, "state": "ACTIVE", "sourceVerified": true, "transportVerified": p.transport.number != "", "etag": actual["etag"], "activationIssues": write["activationRc"].(float64) >= 8, "structure": actual, "occupancy": occ, "write": write, "verification": vr}, nil
	})
}
func (w *Workflow) DeleteDDIC(ctx context.Context, in Input) (any, error) {
	return w.serialize(ctx, func() (any, error) {
		in.Target.Type = upperTrim(in.Target.Type)
		t := must(w.API.Config.ddicTarget(in.Target, true))
		before, occupancy, pt, occErr, err := w.readDDICPreflight(ctx, t, in.ExpectedETag, in.Transport, ddicBridgeCapability(t.Type, true), false)
		abortIf(err)
		pkg := str(before, "packageName")
		if t.Type == "ENHO" {
			abortIf(checkENHOTool(before, "Only BADI_IMPL ENHO objects can be deleted"))
			if pkg == "$TMP" {
				abortIf(markPreWriteRejected(problem("PACKAGE_REQUIRED", "ENHO deletion requires a transportable package and X-SAP-Transport")))
			}
		}
		abortIf(validateDDICCatalog(pkg, false, occupancy, occErr, "The active DDIC definition and CTS catalog do not agree"))
		selected := must(w.selectDDICTransport(ctx, pkg, in.Transport, occupancy, pt, "Omit transport for a local DDIC object"))
		write := mustObj("delete_ddic", nil)(w.API.validated(ctx, "DELETE", "/api/ide/ddic/"+t.Type+"/"+url.PathEscape(t.Name), nil, ddicReqHeaders(in.ExpectedETag, selected.number), true, ddicDeletedResponse))
		failPIf(!strings.EqualFold(str(write, "name"), t.Name) || str(write, "type") != t.Type || str(write, "operation") != "deleted" || str(write, "packageName") != pkg || selected.number == "" && (str(write, "request") != "" || str(write, "task") != ""), "delete_ddic", write, "INVALID_RESPONSE", "DDIC deletion did not confirm the object and transport")
		var rbSteps []func()
		aftF := goFetch(&rbSteps, func() (Object, error) { return w.readDDIC(ctx, t) })
		ctsRB := w.parallelCTSReadback(ctx, t, selected, false, false, rbSteps...)
		expected, vr := Object{"type": t.Type, "name": t.Name, "exists": false}, VerificationResult{}
		if sapObjectAbsent(aftF.err) {
			vr = NewVerifiedResult("ddic_absence_readback", expected, Object{"exists": false})
		} else if aftF.err == nil {
			vr = NewMismatchResult("ddic_absence_readback", "READBACK_MISMATCH", "The DDIC object still exists after deletion", expected, Object{"exists": true, "etag": str(aftF.v, "etag")})
		} else {
			vr = NewUnverifiableResult("ddic_absence_readback", aftF.err, expected)
		}
		occ := must(w.finishClassCTS(ctx, t, selected, write, vr, func(part any) bool { return part == nil }, nil, ctsRB))
		return Object{"status": "DELETED", "mutationPerformed": true, "deleted": true, "sourceVerified": true, "transportVerified": selected.number != "", "type": t.Type, "name": t.Name, "packageName": pkg, "log": write["log"], "occupancy": occ, "write": write, "verification": vr}, nil
	})
}

func (w *Workflow) readTADIROccupancy(ctx context.Context, hasOcc bool, occType, kind, name string) (Object, error) {
	if hasOcc {
		return w.occupancy(ctx, Target{Type: occType, Name: name})
	}
	pkg, err := w.transportObjectPackage(ctx, kind, name)
	return Object{"packageName": pkg, "supported": true, "entries": []any{}}, err
}
func (w *Workflow) verifiedMoveMembership(ctx context.Context, selected selectedTransport, occupancy Object, occSupported bool, kind, name string, tasks []string, err error) (bool, error) {
	if selected.number == "" {
		return false, nil
	}
	if tasks == nil && err == nil {
		tasks, err = w.eligibleTasks(ctx, selected.parent)
	}
	if err != nil {
		return false, err
	}
	if occSupported && boolean(occupancy, "supported") && w.hasMembership(occupancy, selected.parent, selected.task, tasks, func(part any) bool { return part == nil }) {
		return true, nil
	}
	candidates := tasks
	if selected.task != "" {
		candidates = []string{selected.task}
	}
	if len(candidates) == 0 {
		return false, nil
	}
	wanted := []string{kind}
	if spec, ok := specByTADIR(kind); ok && len(spec.invTypes) > 0 {
		wanted = spec.invTypes
	}
	found, errs := make([]bool, len(candidates)), make([]error, len(candidates))
	runBounded(ctx, len(candidates), len(candidates), func(i int) {
		raw, rerr := w.API.Request(ctx, "GET", "/api/ide/transports/"+url.PathEscape(candidates[i])+"/objects", nil, nil, false)
		if rerr != nil {
			errs[i] = rerr
			return
		}
		rows, ok := raw.([]any)
		if !ok {
			errs[i] = problem("INVALID_RESPONSE", "Expected a transport object inventory")
			return
		}
		for _, item := range rows {
			row, ok := item.(Object)
			if !ok {
				errs[i] = problem("INVALID_RESPONSE", "Unexpected transport object row")
				return
			}
			if strings.EqualFold(str(row, "name"), name) && slices.ContainsFunc(wanted, func(wt string) bool { return strings.EqualFold(str(row, "type"), wt) }) {
				found[i] = true
				return
			}
		}
	})
	for i := range candidates {
		if errs[i] != nil {
			return false, errs[i]
		}
		if found[i] {
			return true, nil
		}
	}
	return false, nil
}
func lifecyclePackageLayer(ctx context.Context, w *Workflow, name string) (bool, string, error) {
	if name == "$TMP" || strings.HasPrefix(name, "$") {
		return true, "", nil
	}
	pkg, err := w.ReadPackage(ctx, name)
	if err != nil {
		return false, "", err
	}
	if !boolean(pkg, "exists") {
		return false, "", problem("PACKAGE_NOT_FOUND", "The package does not exist", Object{"packageName": name})
	}
	layer := upperTrim(str(pkg, "transportLayer"))
	return layer == "", layer, nil
}
func (w *Workflow) MoveObjectPackage(ctx context.Context, in Input) (any, error) {
	return w.serialize(ctx, func() (any, error) {
		kind := condStr(upperTrim(in.Type) == "INCLUDE" || upperTrim(in.Type) == "INCL", "PROG", NormalizeATCObjectType(in.Type))
		name, target := upperTrim(in.Name), packageKey(in.PackageName)
		failIf(!lifecycleRepositoryType.MatchString(kind) || kind == "FUNC", "INVALID_TARGET", "Use a four-character TADIR object type; move a FUNC through its FUGR")
		failIf(len(name) > 40 || !lifecycleMoveObjectName.MatchString(name), "INVALID_TARGET", "Package moves require a customer Z/Y or namespaced object")
		failIf(!lifecyclePackageName.MatchString(target), "INVALID_ARGUMENTS", "Supply a valid target package")
		spec, _ := specByTADIR(kind)
		occType, occSupported := spec.occType, spec.occType != "" && kind != "MSAG"
		var targetLocal bool
		var targetLayer string
		var targetErr error
		var pt *prefetchedTransport
		steps := []func(){func() { targetLocal, targetLayer, targetErr = lifecyclePackageLayer(ctx, w, target) }}
		occF := goFetch(&steps, func() (Object, error) { return w.readTADIROccupancy(ctx, occSupported, occType, kind, name) })
		if !(target == "$TMP" || strings.HasPrefix(target, "$")) {
			pt = w.appendTransportPrefetch(ctx, &steps, in.Transport, true)
		}
		runParallel(steps...)
		abortIf(cmp.Or(targetErr, occF.err))
		failIf(!boolean(occF.v, "supported"), "UNKNOWN_CTS_STATUS", "Backend cannot establish CTS occupancy for the object")
		oldPackage := str(occF.v, "packageName")
		failIf(oldPackage == "", "OBJECT_NOT_FOUND", "The object has no active TADIR row")
		failIf(oldPackage == target, "INVALID_ARGUMENTS", "The object is already in the target package")
		sourceLocal, sourceLayer, err := lifecyclePackageLayer(ctx, w, oldPackage)
		abortIf(err)
		failIf(!sourceLocal && targetLocal, "INVALID_ARGUMENTS", "A transportable object cannot be moved to a local package")
		failIf(!sourceLocal && !targetLocal && !strings.EqualFold(sourceLayer, targetLayer), "INVALID_ARGUMENTS", "Source and target packages must share a transport layer")
		var selected selectedTransport
		if targetLocal {
			failIf(in.Transport != "", "INVALID_ARGUMENTS", "Omit transport for a local target package")
		} else {
			selected = must(w.selectTransportPrefetched(ctx, in.Transport, occF.v, false, requireExistingTask, classEdit{}, pt))
		}
		write := mustObj("move_object_package", nil)(w.API.validated(ctx, "PUT", "/api/ide/object/"+kind+"/"+url.PathEscape(name)+"/package", Object{"packageName": target}, ddicReqHeaders("", selected.number), true, objectPackageResponse))
		failPIf(str(write, "type") != kind || !strings.EqualFold(str(write, "name"), name) || str(write, "oldPackage") != oldPackage || str(write, "newPackage") != target || (selected.number == "" && write["transport"] != nil) || (selected.number != "" && str(write, "transport") != selected.parent), "move_object_package", write, "INVALID_RESPONSE", "Package move response did not confirm the object, packages and transport")
		var rbSteps []func()
		aftF := goFetch(&rbSteps, func() (Object, error) { return w.readTADIROccupancy(ctx, occSupported, occType, kind, name) })
		var tasksF *future[[]string]
		if selected.number != "" {
			tasksF = goFetch(&rbSteps, func() ([]string, error) { return w.eligibleTasks(ctx, selected.parent) })
		}
		runParallel(rbSteps...)
		abortP("package_readback", write, aftF.err)
		failPIf(!boolean(aftF.v, "supported") || str(aftF.v, "packageName") != target, "package_readback", write, "READBACK_MISMATCH", "The object package was not read back as moved", Object{"occupancy": aftF.v})
		transportVerified := false
		if selected.number != "" {
			verified, lookupErr := w.verifiedMoveMembership(ctx, selected, aftF.v, occSupported, kind, name, tasksF.v, tasksF.err)
			abortP("transport_readback", write, lookupErr)
			failPIf(!verified, "transport_readback", write, "TRANSPORT_READBACK_MISMATCH", "The moved object is not in the approved task or an eligible child task", Object{"transport": selected.parent, "task": selected.task})
			transportVerified = true
		}
		return Object{"status": "PACKAGE_CHANGED", "mutationPerformed": true, "type": kind, "name": name, "oldPackage": oldPackage, "newPackage": target, "transport": write["transport"], "transportVerified": transportVerified, "occupancy": aftF.v, "write": write}, nil
	})
}

func deleteObjectLifecycle(ctx context.Context, w *Workflow, in Input) (any, error) {
	return w.serialize(ctx, func() (any, error) {
		kind, name := cmp.Or(map[string]string{"INTERFACE": "INTF", "FUNCTION_GROUP": "FUGR"}[upperTrim(in.Type)], upperTrim(in.Type)), upperTrim(in.Name)
		spec, ok := objectTypeSpecs[cmp.Or(map[string]string{"INTF": "INTERFACE"}[kind], kind)]
		failIf(!ok || !spec.canDelete, "INVALID_TARGET", "DeleteObject supports CLASS, REPORT, INCLUDE, INTF, FUGR and DEVC")
		failIf(!lifecycleObjectName.MatchString(name), "INVALID_TARGET", "Repository deletion requires a customer Z/Y object")
		hasOcc, number := spec.occType != "", upperTrim(in.Transport)
		var installed bool
		var bridgeErr error
		preflight := []func(){func() { installed, _, bridgeErr = w.bridgeInstalled(ctx, "Z_MCP_DELETE_OBJECT") }}
		occF := goFetch(&preflight, func() (Object, error) { return w.readTADIROccupancy(ctx, hasOcc, spec.occType, kind, name) })
		var srcF, hdrF *future[Object]
		if spec.sourceKind != "" {
			srcF = goFetch(&preflight, func() (Object, error) { return w.fullSource(ctx, spec.sourceKind, name) })
		}
		if number != "" {
			hdrF = goFetch(&preflight, func() (Object, error) { return w.transport(ctx, number) })
		}
		runParallel(preflight...)
		if hdrF != nil {
			abortIf(w.validateModifiableTransportHeader(hdrF.v, hdrF.err))
		}
		abortIf(bridgeErr)
		failIf(!installed, "BRIDGE_UNAVAILABLE", "The ZMCP_BRIDGE group does not contain Z_MCP_DELETE_OBJECT")
		abortIf(occF.err)
		pkg := upperTrim(str(occF.v, "packageName"))
		failIf(!boolean(occF.v, "supported") || pkg == "", "OBJECT_NOT_FOUND", "The object has no active TADIR row")
		failIf(pkg != "$TMP" && number == "", "TRANSPORT_REQUIRED", "Supply a modifiable Workbench request/task for a transportable object")
		if srcF != nil && srcF.err != nil && !(sapObjectAbsent(srcF.err) && (kind == "REPORT" || kind == "INCLUDE")) {
			abortIf(srcF.err)
		}
		write := mustObj("delete_object", nil)(w.API.validated(ctx, "DELETE", "/api/ide/object/"+kind+"/"+url.PathEscape(name), nil, ddicReqHeaders("", number), true, objectDeletedResponse))
		w.cache.InvalidateObject(w.API.Config.System, Target{Type: cmp.Or(spec.occType, kind), Name: name})
		failPIf(!strings.EqualFold(str(write, "name"), name) || str(write, "status") != "OBJECT_DELETED", "delete_object", write, "INVALID_RESPONSE", "Repository deletion did not confirm the object")
		var rb []func()
		aftF := goFetch(&rb, func() (Object, error) { return w.readTADIROccupancy(ctx, hasOcc, spec.occType, kind, name) })
		var aftSrcF *future[Object]
		if spec.sourceKind != "" {
			aftSrcF = goFetch(&rb, func() (Object, error) { return w.fullSource(ctx, spec.sourceKind, name) })
		}
		runParallel(rb...)
		if aftSrcF != nil && !sapObjectAbsent(aftSrcF.err) {
			abortP("object_absence_readback", write, cmp.Or(aftSrcF.err, problem("READBACK_MISMATCH", "The repository object still exists after deletion")))
		}
		abortP("tadir_absence_readback", write, aftF.err)
		failPIf(!boolean(aftF.v, "supported") || str(aftF.v, "packageName") != "", "tadir_absence_readback", write, "READBACK_MISMATCH", "An unflagged TADIR row remains after deletion", Object{"occupancy": aftF.v})
		return Object{"status": "OBJECT_DELETED", "mutationPerformed": true, "deleted": true, "sourceVerified": spec.sourceKind != "", "type": kind, "name": name, "packageName": pkg, "occupancy": aftF.v, "write": write}, nil
	})
}

func (w *Workflow) readFunctionGroupPath(ctx context.Context, name, suffix string, schema *compiledSchema, errMsg string) (Object, error) {
	return w.API.validatedNamed(ctx, "GET", "/api/ide/function-groups/"+url.PathEscape(name)+suffix, nil, nil, false, schema, "functionGroup", name, "", errMsg)
}
func (w *Workflow) ReadFunctionGroup(ctx context.Context, in Input) (any, error) {
	if name := upperTrim(in.FunctionGroup); !readFunctionGroupName.MatchString(name) {
		return nil, problem("INVALID_TARGET", "A function group name must match [A-Z][A-Z0-9_]{0,25}")
	} else {
		return w.readFunctionGroupPath(ctx, name, "", functionGroupResponse, "Function group response belongs to another group")
	}
}
func (w *Workflow) CheckNewFMRequest(ctx context.Context, in Input) (any, error) {
	if name := upperTrim(in.FunctionGroup); !readFunctionGroupName.MatchString(name) {
		return nil, problem("INVALID_TARGET", "A function group name must match [A-Z][A-Z0-9_]{0,25}")
	} else {
		return w.readFunctionGroupPath(ctx, name, "/new-module-request", newModuleRequestResponse, "New-module request response belongs to another group")
	}
}
func (w *Workflow) CreateFunctionGroup(ctx context.Context, in Input) (any, error) {
	return w.serialize(ctx, func() (any, error) {
		name, shortText, pkg := upperTrim(in.FunctionGroup), strings.TrimSpace(in.ShortText), packageKey(in.PackageName)
		failIf(!customerFunctionGroupName.MatchString(name), "INVALID_TARGET", "A customer function group name must match [ZY][A-Z0-9_]{0,25}")
		failIf(utf16CodeUnits(shortText) < 1 || utf16CodeUnits(shortText) > 40, "INVALID_ARGUMENTS", "shortText must be 1 to 40 UTF-16 code units")
		failIf(pkg == "", "PACKAGE_REQUIRED", "Supply an existing customer or local package")
		var steps []func()
		existF := goFetch(&steps, func() (Object, error) {
			return w.readFunctionGroupPath(ctx, name, "", functionGroupResponse, "Function group response belongs to another group")
		})
		var pkgF *future[Object]
		var pt *prefetchedTransport
		if pkg != "$TMP" {
			pkgF = goFetch(&steps, func() (Object, error) { return w.ReadPackage(ctx, pkg) })
			pt = w.appendTransportPrefetch(ctx, &steps, in.Transport, true)
		}
		runParallel(steps...)
		if pkgF != nil {
			abortIf(pkgF.err)
			failIf(!boolean(pkgF.v, "exists"), "PACKAGE_NOT_FOUND", "The target package does not exist")
		}
		observedShortText := ""
		if existF.err == nil {
			failIf(pkg == "$TMP" || str(existF.v, "packageName") != "", "OBJECT_EXISTS", "The function group already exists")
			observedShortText = strings.TrimSpace(str(existF.v, "shortText"))
		} else if !sapObjectAbsent(existF.err) {
			abortIf(existF.err)
		}
		selected := must(w.selectDDICTransport(ctx, pkg, in.Transport, Object{"packageName": pkg}, pt, "Omit transport for a local function group"))
		body := Object{"functionGroup": name, "shortText": shortText, "packageName": pkg}
		setNonEmpty(body, "transport", selected.number)
		created := mustObj("create_function_group", nil)(w.API.validated(ctx, "POST", "/api/ide/function-groups", body, nil, true, createdAtFunctionGroup))
		failPIf(!strings.EqualFold(str(created, "functionGroup"), name) || str(created, "packageName") != pkg || (selected.number == "") != (str(created, "request") == ""), "create_function_group", created, "INVALID_RESPONSE", "Function group response does not confirm the requested object and transport")
		expectedShortText, target := condStr(boolean(created, "registrationCompleted") && observedShortText != "", observedShortText, shortText), Target{Type: "FUNCTION_GROUP", Name: name}
		var rbSteps []func()
		actF := goFetch(&rbSteps, func() (Object, error) {
			return w.readFunctionGroupPath(ctx, name, "", functionGroupResponse, "Function group response belongs to another group")
		})
		ctsRB := w.parallelCTSReadback(ctx, target, selected, false, false, rbSteps...)
		abortP("function_group_readback", created, actF.err)
		failPIf(str(actF.v, "packageName") != pkg || strings.TrimSpace(str(actF.v, "shortText")) != expectedShortText, "function_group_readback", created, "READBACK_MISMATCH", "The function group readback differs from the requested state", Object{"actual": actF.v})
		occ := mustObj("transport_readback", created)(w.verifyLifecycleMembershipWithPkg(ctx, target, selected, "", func(part any) bool {
			key := ctsPartKey(part)
			return part == nil || key == "FUGR" || strings.HasPrefix(key, "FUGR ")
		}, ctsRB))
		return Object{"status": "CREATED", "mutationPerformed": true, "functionGroup": actF.v, "packageName": pkg, "transportVerified": selected.number != "", "occupancy": occ, "write": created}, nil
	})
}
func (w *Workflow) CreateFunctionModule(ctx context.Context, in Input) (any, error) {
	return w.serialize(ctx, func() (any, error) {
		module, group, shortText := upperTrim(in.FunctionName), upperTrim(in.FunctionGroup), strings.TrimSpace(in.ShortText)
		failIf(!customerFunctionGroupName.MatchString(group) || !customerFunctionModuleName.MatchString(module), "INVALID_TARGET", "Invalid customer function group or module name")
		failIf(utf16CodeUnits(shortText) < 1 || utf16CodeUnits(shortText) > 60, "INVALID_ARGUMENTS", "shortText must be 1 to 60 UTF-16 code units")
		seen, body := map[string]bool{}, Object{"functionName": module, "functionGroup": group, "shortText": shortText, "remoteEnabled": in.RemoteEnabled}
		for key, dir := range map[string][]Object{"importing": in.Importing, "exporting": in.Exporting, "changing": in.Changing, "tables": in.FunctionTables} {
			items := make([]Object, 0, len(dir))
			for _, raw := range dir {
				pn, pt := upperTrim(str(raw, "name")), upperTrim(str(raw, "type"))
				failIf(!lifecycleParameterName.MatchString(pn) || !lifecycleParameterType.MatchString(pt) || seen[pn], "INVALID_ARGUMENTS", "Invalid or duplicate function-module parameter")
				p := Object{"name": pn, "type": pt}
				if boolean(raw, "optional") {
					failIf(key == "exporting", "INVALID_ARGUMENTS", "EXPORTING parameters cannot be optional")
					p["optional"] = true
				}
				seen[pn], items = true, append(items, p)
			}
			setIf(body, len(items) > 0, key, items)
		}
		excs := make([]string, 0, len(in.Exceptions))
		for _, value := range in.Exceptions {
			en := upperTrim(value)
			failIf(!lifecycleParameterName.MatchString(en) || seen[en], "INVALID_ARGUMENTS", "Function-module parameter and exception names must be unique SAP identifiers")
			seen[en], excs = true, append(excs, en)
		}
		setIf(body, len(excs) > 0, "exceptions", excs)
		var steps []func()
		grpF := goFetch(&steps, func() (Object, error) {
			return w.readFunctionGroupPath(ctx, group, "", functionGroupResponse, "Function group response belongs to another group")
		})
		occF := goFetch(&steps, func() (Object, error) { return w.occupancy(ctx, Target{Type: "FUNCTION_GROUP", Name: group}) })
		preF := goFetch(&steps, func() (Object, error) {
			return w.readFunctionGroupPath(ctx, group, "/new-module-request", newModuleRequestResponse, "New-module request response belongs to another group")
		})
		exiF := goFetch(&steps, func() (Object, error) { return w.API.Source(ctx, Target{Type: "FUNCTION", Name: module}, "LATEST") })
		pt := w.appendTransportPrefetch(ctx, &steps, in.Transport, true)
		runParallel(steps...)
		abortIf(grpF.err)
		var selected selectedTransport
		if str(grpF.v, "packageName") == "$TMP" {
			failIf(in.Transport != "", "INVALID_ARGUMENTS", "Omit transport for a function module in a local group")
		} else {
			abortIf(occF.err)
			failIf(!boolean(occF.v, "supported"), "UNKNOWN_CTS_STATUS", "Backend cannot establish CTS occupancy for the function group")
			selected = must(w.selectTransportPrefetched(ctx, in.Transport, occF.v, false, requireExistingTask, classEdit{}, pt))
			abortIf(preF.err)
			if failure := strings.TrimSpace(str(preF.v, "failure")); failure != "" {
				failIf(true, "CTS_PRECHECK_FAILED", "CTS could not verify the UXX include holder", Object{"failure": failure})
			}
			for _, raw := range list(preF.v, "holders") {
				if holder, _ := raw.(Object); upperTrim(str(holder, "request")) != selected.parent {
					abortIf(transportConflict(selected.parent, holder, classEdit{}))
				}
			}
		}
		failIf(exiF.err == nil && exiF.v != nil, "OBJECT_EXISTS", "The function module already exists")
		if exiF.err != nil && !sapObjectAbsent(exiF.err) {
			abortIf(exiF.err)
		}
		setNonEmpty(body, "transport", selected.number)
		created := mustObj("create_function_module", nil)(w.API.validated(ctx, "POST", "/api/ide/function-modules", body, nil, true, functionModuleCreatedResponse))
		failPIf(!strings.EqualFold(str(created, "name"), module) || str(created, "status") != "CREATED_INACTIVE" || str(created, "etag") != "", "create_function_module", created, "INVALID_RESPONSE", "Function module response does not confirm the expected object")
		target := Target{Type: "FUNCTION", Name: module}
		var rbSteps []func()
		actF := goFetch(&rbSteps, func() (Object, error) { return w.API.Source(ctx, target, "LATEST") })
		ctsRB := w.parallelCTSReadback(ctx, target, selected, false, false, rbSteps...)
		abortP("function_module_readback", created, actF.err)
		failPIf(!strings.EqualFold(str(actF.v, "group"), group), "function_module_readback", created, "READBACK_MISMATCH", "The created function module does not report the requested group", Object{"actual": actF.v})
		occ := mustObj("transport_readback", created)(w.verifyLifecycleMembershipWithPkg(ctx, target, selected, "", func(part any) bool {
			key := ctsPartKey(part)
			return part == nil || key == "FUNC" || strings.HasPrefix(key, "FUNC ") || strings.HasPrefix(key, "FUGR ")
		}, ctsRB))
		return Object{"status": "CREATED_INACTIVE", "mutationPerformed": true, "state": "INACTIVE", "functionName": module, "functionGroup": group, "transportVerified": selected.number != "", "occupancy": occ, "write": created, "note": "The module is inactive with an empty implementation; write the body and activate separately."}, nil
	})
}
func (w *Workflow) DeleteEditorBuffer(ctx context.Context, in Input) (any, error) {
	return w.serialize(ctx, func() (any, error) {
		name := upperTrim(in.Name)
		failIf(!customerFunctionModuleName.MatchString(name), "INVALID_TARGET", "Choose a customer function module")
		failIf(!etagPattern.MatchString(in.ExpectedETag), "INVALID_ETAG", "Use the quoted ETag returned by sap_read_editor_buffer")
		var steps []func()
		rawF := goFetch(&steps, func() (any, error) { return w.API.readEditorBuffer(ctx, name) })
		unE := goDo(&steps, func() error { return w.requireUnlocked(ctx, Target{Type: "FUNCTION", Name: name}) })
		runParallel(steps...)
		abortIf(rawF.err)
		buf, ok := rawF.v.(editorBufferResponse)
		failIf(!ok || buf.Exists == nil, "INVALID_RESPONSE", "Editor-buffer response did not report whether a buffer exists")
		failIf(!*buf.Exists, "STALE_SOURCE", "Editor buffer no longer exists; reread before deleting", Object{"expectedEtag": in.ExpectedETag, "mutationMayHaveOccurred": false})
		if !strings.EqualFold(buf.ETag, in.ExpectedETag) {
			abortIf(staleETag(in.ExpectedETag, buf.ETag, Object{}))
		}
		abortIf(*unE)
		var write editorBufferResponse
		if err := w.API.request(ctx, "DELETE", "/api/ide/function-modules/"+url.PathEscape(name)+"/editor-buffer", nil, map[string]string{"If-Match": in.ExpectedETag}, true, maxResponseBytes, &write); err != nil {
			var e *ToolError
			if errors.As(err, &e) && e.Code == "HTTP_404" && !e.objectAbsent {
				failIf(true, e.Code, "The editor-buffer route is not exposed or sap.write-tools-enabled is false", e.Details)
			}
			abortP("delete_editor_buffer", nil, err)
		}
		w.cache.InvalidateObject(w.API.Config.System, Target{Type: "FUNCTION", Name: name})
		failPIf(!write.Deleted || write.Exists == nil || *write.Exists || write.ContentHash == nil || *write.ContentHash != "", "delete_editor_buffer", write, "INVALID_RESPONSE", "The backend did not confirm editor-buffer deletion")
		after, err := w.API.readEditorBufferDirect(ctx, name)
		abortP("editor_buffer_readback", write, err)
		failPIf(after.Exists == nil || *after.Exists, "editor_buffer_readback", write, "READBACK_MISMATCH", "The SE37 editor buffer still exists after deletion")
		return Object{"status": "DELETED", "mutationPerformed": true, "deleted": true, "exists": false, "functionName": name, "write": write}, nil
	})
}

func normalizeObjectStatusTarget(target Target) (Target, bool, error) {
	t := Target{Type: upperTrim(target.Type), Name: upperTrim(target.Name)}
	canonType, ok := abap.NormalizeObjectStatusType(t.Type)
	if !ok {
		return t, false, problem("INVALID_TARGET", "Unsupported object type for status lookup")
	}
	t.Type = canonType
	if _, isSource := abap.NormalizeSourceType(t.Type); isSource {
		norm, err := normalize(t)
		return norm, true, err
	}
	spec, ok := objectTypeSpecs[t.Type]
	if !ok {
		return t, false, problem("INVALID_TARGET", "Unsupported object type for status lookup")
	}
	if pat := map[bool]*regexp.Regexp{true: packageNamePattern, false: ddicNamePattern}[t.Type == "DEVC"]; t.Name == "" || len(t.Name) > spec.maxLen || !pat.MatchString(t.Name) {
		return t, false, problem("INVALID_TARGET", "Invalid object name for this type")
	}
	return t, false, nil
}
func ctsPartCoversTarget(t Target, part any) bool {
	if part == nil {
		return true
	}
	key := ctsPartKey(part)
	return slices.ContainsFunc(objectTypeSpecs[t.Type].ctsPrefixes, func(p string) bool { return key == p || strings.HasPrefix(key, p+" ") })
}

func (a *API) readEditorBuffer(ctx context.Context, name string) (any, error) {
	status, err := a.cachedBridgeStatus(ctx)
	if err != nil {
		return nil, err
	}
	if !boolean(obj(status, "capabilities"), "functionBuffer") {
		a.bridgeLog.Debug(ctx, "bridge capability missing", "capability", "functionBuffer")
		return nil, problem("BRIDGE_UNAVAILABLE", "The SAP bridge does not advertise functionBuffer")
	}
	return a.readEditorBufferDirect(ctx, strings.ToUpper(name))
}
func (a *API) readEditorBufferDirect(ctx context.Context, name string) (editorBufferResponse, error) {
	name = strings.ToUpper(name)
	res, err := requestDTO[editorBufferResponse](ctx, a, "GET", "/api/ide/function-modules/"+url.PathEscape(name)+"/editor-buffer", nil, false, maxResponseBytes)
	if err != nil {
		var e *ToolError
		if errors.As(err, &e) && e.Code == "HTTP_404" && !e.objectAbsent {
			return editorBufferResponse{}, problem(e.Code, "The editor-buffer route returned HTTP 404. Check that the SAP gateway exposes it and that the server has sap.write-tools-enabled=true", e.Details)
		}
		return editorBufferResponse{}, err
	}
	if res.FunctionName != name || res.Exists == nil {
		return editorBufferResponse{}, problem("INVALID_RESPONSE", "Editor buffer response does not match the requested function module")
	}
	if *res.Exists {
		if res.ContentHash == nil || !etagPattern.MatchString(hashETag(*res.ContentHash)) {
			return editorBufferResponse{}, problem("INVALID_RESPONSE", "Editor buffer response is missing a valid content hash")
		}
		res.ETag = hashETag(*res.ContentHash)
	}
	return res, nil
}
func (a *API) functionVersion(ctx context.Context, name, state string) (Object, error) {
	raw, err := a.Request(ctx, "GET", "/api/ide/source/FUNCTION/"+url.PathEscape(name)+"?state="+state, nil, nil, false)
	if err != nil {
		return nil, err
	}
	v, ok := raw.(Object)
	fn := obj(v, "function")
	_, hasInact := fn["inactive"].(bool)
	if !ok || str(v, "name") != name || str(v, "type") != "FUNCTION" || str(fn, "state") != state || !hasInact || len(extractStringSlice(v["lines"])) == 0 || !etagPattern.MatchString(str(v, "etag")) {
		return nil, problem("INVALID_RESPONSE", "Function source response does not match the selected version")
	}
	return v, nil
}
func (w *Workflow) RevertSource(ctx context.Context, in Input) (any, error) {
	return w.serialize(ctx, func() (any, error) {
		target := Target{Type: "FUNCTION", Name: strings.ToUpper(in.Name)}
		name := target.Name
		failIf(in.Type != target.Type || len(name) > 30 || strings.HasPrefix(name, "/") || !customerPattern.MatchString(name) || !etagPattern.MatchString(in.ExpectedETag), "INVALID_TARGET", "Revert requires a customer function module and its exact quoted draft ETag")
		var steps []func()
		brE := goDo(&steps, func() error { return w.requireBridgeCapability(ctx, "functionInactive") })
		actF := goFetch(&steps, func() (Object, error) { return w.API.functionVersion(ctx, name, "ACTIVE") })
		lockE := goDo(&steps, func() error { return w.requireUnlocked(ctx, target) })
		runParallel(steps...)
		abortIf(firstErr(*brE, actF.err))
		failIf(!boolean(obj(actF.v, "function"), "inactive"), "NO_INACTIVE_VERSION", "Function module has no inactive draft")
		abortIf(*lockE)
		inactive := must(w.API.functionVersion(ctx, name, "INACTIVE"))
		failIf(!boolean(obj(inactive, "function"), "inactive") || str(inactive, "etag") != in.ExpectedETag, "STALE_SOURCE", "Inactive draft changed since the read; reread and review it before reverting", Object{"expectedEtag": in.ExpectedETag, "currentEtag": str(inactive, "etag")})
		res, ok := mustAny("revert", nil)(w.API.Request(ctx, "POST", "/api/ide/revert/FUNCTION/"+url.PathEscape(name), nil, nil, true)).(Object)
		w.cache.InvalidateObject(w.API.Config.System, target)
		failPIf(!ok || str(res, "name") != name || (str(res, "status") != "REVERTED" && str(res, "status") != "NOTHING_TO_REVERT"), "revert", nil, "INVALID_RESPONSE", "SAP did not return a recognized revert status for this function module")
		var rbSteps []func()
		inactAfter := goFetch(&rbSteps, func() (Object, error) { return w.API.functionVersion(ctx, name, "INACTIVE") })
		actAfter := goFetch(&rbSteps, func() (Object, error) { return w.API.functionVersion(ctx, name, "ACTIVE") })
		runParallel(rbSteps...)
		if !sapObjectAbsent(inactAfter.err) {
			abortP("inactive_readback", res, firstErr(inactAfter.err, problem("READBACK_MISMATCH", "An inactive draft remains after revert")))
		}
		abortP("active_readback", res, actAfter.err)
		failPIf(boolean(obj(actAfter.v, "function"), "inactive") || str(actF.v, "etag") != str(actAfter.v, "etag") || !slices.Equal(extractStringSlice(actF.v["lines"]), extractStringSlice(actAfter.v["lines"])), "active_readback", res, "READBACK_MISMATCH", "Active function version changed or a draft remains after revert")
		return Object{"name": name, "status": str(res, "status"), "reverted": str(res, "status") == "REVERTED", "sourceVerified": true, "etag": str(actAfter.v, "etag")}, nil
	})
}
