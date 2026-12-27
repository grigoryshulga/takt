package sap

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/pmezard/go-difflib/difflib"
	"sap-ade-sidecar/internal/domain/abap"
	"sap-ade-sidecar/internal/domain/diagnostics"
)

const (
	defaultReadbackRetryDelay = 150 * time.Millisecond
	maxReadbackRetries        = 3
	maxCompactDiffLines       = 24
	maxCompactDiffRunes       = 1200
)

var (
	etagPattern                = regexp.MustCompile(`^"[a-fA-F0-9]{64}"$`)
	functionPattern            = regexp.MustCompile(`(?i)^\s*FUNCTION\s+`)
	crossObjectDepNameRe       = regexp.MustCompile(`(?i)(?:^|[^A-Za-z0-9_/])((?:/[A-Z0-9_]+/[A-Z0-9_]+|[ZY](?:IF|CL|CX|TT|S|T)_[A-Z0-9_]+))(?:$|[^A-Za-z0-9_])`)
	newInterfaceNamePattern    = regexp.MustCompile(`^[ZY]IF_[A-Z0-9_]{1,26}$`)
	classPartWriteOrder        = []string{"macros", "locals_def", "locals_imp", "testclasses"}
	classTestClassesBridgeStub = []string{"* temporary bridge during method signature update"}
	activeWriteStatuses        = []string{"WRITTEN_ACTIVE", "CREATED_ACTIVE", "ORPHAN_REPOSITORY_SOURCE_RECOVERED_ACTIVE", "METHOD_WRITTEN", "CLASS_SOURCE_WRITTEN", "CLASS_SECTION_WRITTEN_ACTIVE", "INTERFACE_SOURCE_WRITTEN"}
)

type (
	Workflow struct {
		API         *API
		mutations   chan struct{}
		taskMu      sync.RWMutex
		taskParents map[string]string
		retryDelay  time.Duration
		cache       *WorkflowCache
	}
	prefetchedTransport struct {
		number, parent, tasksFor string
		header, parentHdr        Object
		headerErr, parentErr     error
		tasks                    []string
		tasksErr                 error
	}
	objectStatus struct {
		Locks             Object  `json:"locks"`
		Occupancy         Object  `json:"occupancy"`
		HasTestClasses    *bool   `json:"hasTestClasses,omitempty"`
		TestClassesStatus *string `json:"testClassesStatus,omitempty"`
		TestClassesActive *bool   `json:"testClassesActive,omitempty"`
		Diagnostic        *string `json:"diagnostic,omitempty"`
	}
	selectedTransport struct {
		number, parent, task string
		eligibleTasks        []string
	}
	workbenchTaskPolicy int
	classEdit           struct {
		keys                  []string
		usesResolver, isClass bool
		wholeReason           string
	}
	plan struct {
		target                         Target
		lines, ctsKeys, classPartOrder []string
		current, activeBefore, syntax  Object
		reusedShell                    bool
		activeErr                      error
		status                         *objectStatus
		transport                      selectedTransport
		classParts                     map[string][]string
		classPartsBefore               map[string]Object
	}
	prefetchedOccupanciesKey struct{}
)

const (
	skipWorkbenchCheck workbenchTaskPolicy = iota
	requireExistingTask
	allowFirstTask
)

func httpStatus(n int) string { return strconv.Itoa(n) }
func sourceToLines(source string) ([]string, error) {
	if strings.IndexByte(source, '\r') >= 0 {
		source = strings.ReplaceAll(strings.ReplaceAll(source, "\r\n", "\n"), "\r", "\n")
	}
	if strings.TrimSpace(source) == "" || strings.IndexByte(source, 0) >= 0 {
		return nil, problem("INVALID_SOURCE", "Source must be nonempty text without NUL")
	}
	return strings.Split(strings.TrimSuffix(source, "\n"), "\n"), nil
}
func (c Config) writable(t Target) error {
	if !c.ownsObjectName(t.Name) || len(t.Name) > 40 || (t.Type == "CLASS" || t.Type == "INTERFACE") && len(t.Name) > 30 {
		return problem("INVALID_TARGET", "Writes require a Z/Y object or a namespace configured in SAP_ALLOWED_NAMESPACES")
	}
	return nil
}
func (w *Workflow) normalizeWritable(raw Target) (Target, error) {
	t, err := normalize(raw)
	if err == nil {
		err = w.API.Config.writable(t)
	}
	return t, err
}
func syntaxOK(s Object) bool {
	return str(s, "status") == "OK" && s["subrc"] == float64(0) && len(list(s, "errors")) == 0
}
func syntheticActivationCheck(program string) Object {
	return Object{"status": "OK", "subrc": float64(0), "checkedSource": "REPOSITORY", "program": program, "errors": []any{}, "warnings": []any{}, "activationVerified": true}
}
func isEmptyShell(t Target, src []string) bool {
	return (t.Type == "INTERFACE" && IsEmptyInterfaceShell(t.Name, src)) || (t.Type == "CLASS" && IsEmptyClassShell(t.Name, src))
}
func formatSyntaxFailure(target Target, syntax Object, baseMessage string) (string, Object) {
	details := Object{"syntax": syntax}
	if syntax == nil {
		return baseMessage, details
	}
	synCopy := cloneObject(syntax)
	setIf(synCopy, str(synCopy, "program") == "" && target.Name != "", "program", target.Name)
	if summary := diagnostics.FormatSyntaxErrors(synCopy, diagnostics.Credentials{}, 5); summary != "" {
		if diags := diagnostics.ToolDiagnostics(Object{"syntax": synCopy}, diagnostics.Credentials{}, diagnostics.ToolDiagnosticsOptions{}); len(diags) > 0 {
			if synMap, ok := diags["syntax"].(map[string]any); ok {
				setIf(details, synMap["errors"] != nil, "syntaxErrors", synMap["errors"])
			}
		}
		return baseMessage + ": " + summary, details
	}
	if cs := str(syntax, "checkedSource"); cs != "" && cs != "BUFFER" {
		return baseMessage + " (checkedSource=" + cs + condStr(str(syntax, "status") != "", ", status="+str(syntax, "status"), "") + ")", details
	}
	return baseMessage, details
}

func NewWorkflow(a *API) *Workflow {
	var delay time.Duration
	if a != nil {
		delay = a.Config.ReadbackRetryDelay
	}
	return &Workflow{API: a, mutations: make(chan struct{}, 1), taskParents: map[string]string{}, retryDelay: delay, cache: NewWorkflowCache()}
}
func (w *Workflow) Cache() *WorkflowCache {
	if w == nil {
		return nil
	}
	return w.cache
}
func (w *Workflow) readbackRetryDelay() time.Duration {
	if w != nil && w.retryDelay > 0 {
		return w.retryDelay
	}
	return defaultReadbackRetryDelay
}
func waitRetry(ctx context.Context, d time.Duration) error {
	if d > 0 {
		timer := time.NewTimer(d)
		defer timer.Stop()
		select {
		case <-timer.C:
		case <-ctx.Done():
		}
	}
	return notCancelled(ctx)
}
func (w *Workflow) retryReadback(ctx context.Context, retryFn func(attempt int) bool) error {
	for attempt := 1; attempt <= maxReadbackRetries; attempt++ {
		if err := waitRetry(ctx, w.readbackRetryDelay()*time.Duration(attempt)); err != nil {
			return err
		}
		if retryFn(attempt) {
			return nil
		}
	}
	return nil
}
func (w *Workflow) rememberTaskParent(task, parent string) {
	if task == "" || parent == "" || task == parent {
		return
	}
	w.taskMu.RLock()
	same := w.taskParents[task] == parent
	w.taskMu.RUnlock()
	if !same {
		w.taskMu.Lock()
		w.taskParents[task] = parent
		w.taskMu.Unlock()
	}
}
func (w *Workflow) knownTaskParent(task string) (string, bool) {
	if task == "" {
		return "", false
	}
	w.taskMu.RLock()
	p, ok := w.taskParents[task]
	w.taskMu.RUnlock()
	return p, ok
}
func (w *Workflow) appendTransportPrefetch(ctx context.Context, steps *[]func(), number string, needTasks bool) *prefetchedTransport {
	if number == "" {
		return nil
	}
	pt, num := &prefetchedTransport{number: number}, upperTrim(number)
	*steps = append(*steps, func() { pt.header, pt.headerErr = w.transport(ctx, number) })
	taskTarget := num
	if parent, ok := w.knownTaskParent(num); ok && parent != "" {
		pt.parent, taskTarget = parent, parent
		*steps = append(*steps, func() { pt.parentHdr, pt.parentErr = w.transport(ctx, parent) })
	}
	if needTasks && workbenchNumber.MatchString(taskTarget) {
		pt.tasksFor = taskTarget
		*steps = append(*steps, func() { pt.tasks, pt.tasksErr = w.eligibleTasks(ctx, taskTarget) })
	}
	return pt
}
func (w *Workflow) serialize(ctx context.Context, action func() (any, error)) (any, error) {
	if !w.API.Config.WriteEnabled {
		return nil, markPreWriteRejected(problem("WRITES_DISABLED", "Start this adapter with SAP_WRITE_ENABLED=true to use mutations"))
	}
	select {
	case w.mutations <- struct{}{}:
	default:
		select {
		case w.mutations <- struct{}{}:
		case <-ctx.Done():
			return nil, notCancelled(ctx)
		}
	}
	defer func() { <-w.mutations }()
	if err := notCancelled(ctx); err != nil {
		return nil, err
	}
	return runChecked(action)
}
func (w *Workflow) ConnectionInfo() Object {
	return Object{
		"baseUrl": w.API.Config.BaseURL, "system": w.API.Config.System, "writeEnabled": w.API.Config.WriteEnabled,
		"transport": "stdio", "backend": "REST /api/ide",
		"support": []string{"REPORT", "INCLUDE", "CLASS", "CLASS method", "CLASS section", "INTERFACE", "FUNCTION source-only", "DDIC", "CLASS blocks"},
		"note":    "Configuration only; backend and SAP write permissions are checked by the backend during a mutation.",
	}
}
func (w *Workflow) transport(ctx context.Context, number string) (Object, error) {
	if cached, ok := w.cache.getTransportHeader(w.API.Config.System, w.API.Config.User, number); ok {
		w.rememberTaskParent(upperTrim(str(cached, "trkorr")), upperTrim(str(cached, "strkorr")))
		return cached, nil
	}
	return w.cache.doTransportHeader(w.API.Config.System, w.API.Config.User, number, func() (Object, error) {
		if cached, ok := w.cache.getTransportHeader(w.API.Config.System, w.API.Config.User, number); ok {
			return cached, nil
		}
		return w.transportUncached(ctx, number)
	})
}
func (w *Workflow) transportUncached(ctx context.Context, number string) (Object, error) {
	header, err := w.API.validatedNamed(ctx, "GET", "/api/ide/transports/"+url.PathEscape(strings.ToUpper(number)), nil, nil, false, transportResponse, "trkorr", number, "", "Transport response belongs to another request or task")
	if err == nil {
		w.rememberTaskParent(upperTrim(str(header, "trkorr")), upperTrim(str(header, "strkorr")))
		w.cache.setTransportHeader(w.API.Config.System, w.API.Config.User, number, header)
	}
	return header, err
}
func (w *Workflow) GetTransportHeader(ctx context.Context, number string) (any, error) {
	h, err := w.transport(ctx, upperTrim(number))
	if err != nil {
		return nil, err
	}
	return Object{"header": h}, nil
}
func (w *Workflow) GetTransport(ctx context.Context, number string, withPackages bool) (any, error) {
	return runChecked(func() (any, error) {
		trimmed := upperTrim(number)
		var steps []func()
		hF := goFetch(&steps, func() (Object, error) {
			return w.transport(ctx, condStr(workbenchNumber.MatchString(trimmed), trimmed, number))
		})
		var objF *future[any]
		if workbenchNumber.MatchString(trimmed) {
			objF = goFetch(&steps, func() (any, error) {
				return w.API.Request(ctx, "GET", "/api/ide/transports/"+url.PathEscape(trimmed)+"/objects", nil, nil, false)
			})
		}
		runParallel(steps...)
		abortIf(hF.err)
		var objects any
		if objF != nil {
			objects = must(objF.v, objF.err)
		} else {
			objects = must(w.API.Request(ctx, "GET", "/api/ide/transports/"+url.PathEscape(str(hF.v, "trkorr"))+"/objects", nil, nil, false))
		}
		res := Object{"header": hF.v, "objects": objects}
		if withPackages {
			rows, ok := objects.([]any)
			failIf(!ok, "INVALID_RESPONSE", "Expected the transport object inventory")
			res["packageLookupIncomplete"] = w.addTransportPackages(ctx, rows)
			res["packageParents"], res["packageHierarchyIncomplete"] = w.transportPackageParents(ctx, rows)
			abortIf(notCancelled(ctx))
		}
		return res, nil
	})
}

func sliceMentionsCCAU(raw any) bool {
	items, _ := raw.([]any)
	isCCAU := func(s string) bool { u := upperTrim(s); return strings.Contains(u, "CCAU") || u == "TESTCLASSES" }
	return slices.ContainsFunc(items, func(it any) bool {
		if s, ok := it.(string); ok {
			return isCCAU(s)
		}
		if m, ok := it.(map[string]any); ok {
			return slices.ContainsFunc([]string{"part", "name", "include", "object", "objName", "obj_name"}, func(k string) bool { return isCCAU(str(m, k)) })
		}
		return false
	})
}
func deriveCCAUStatus(t Target, locks, occupancy Object) (*bool, *string, *bool, *string) {
	if t.Type != "CLASS" {
		return nil, nil, nil, nil
	}
	var explicitHas, explicitActive *bool
	var explicitStatus string
	var inactiveInParts, presentInParts bool
	for _, src := range []Object{occupancy, locks} {
		if src == nil {
			continue
		}
		if b, ok := src["hasTestClasses"].(bool); ok && explicitHas == nil {
			explicitHas = &b
		}
		if b, ok := src["testClassesActive"].(bool); ok && explicitActive == nil {
			explicitActive = &b
		}
		explicitStatus = cmp.Or(explicitStatus, upperTrim(str(src, "testClassesStatus")))
		inactiveInParts = inactiveInParts || sliceMentionsCCAU(src["inactiveParts"])
		presentInParts = presentInParts || sliceMentionsCCAU(src["parts"]) || sliceMentionsCCAU(src["openParts"])
	}
	switch {
	case inactiveInParts || explicitStatus == "INACTIVE" || (explicitActive != nil && !*explicitActive):
		return ptr(true), ptr("INACTIVE"), ptr(false), ptr("Class testclasses include (CCAU) is inactive. Activate the class/CCAU (for example via sap_activate) before running sap_run_unit_tests.")
	case explicitStatus == "ACTIVE" || (explicitActive != nil && *explicitActive):
		return ptr(true), ptr("ACTIVE"), ptr(true), nil
	case presentInParts:
		return ptr(true), ptr("PRESENT"), nil, nil
	default:
		return explicitHas, nil, nil, nil
	}
}
func WithPrefetchedOccupancies(ctx context.Context, occ map[string]Object) context.Context {
	if ctx == nil || len(occ) == 0 {
		return ctx
	}
	return context.WithValue(ctx, prefetchedOccupanciesKey{}, occ)
}
func prefetchedOccupancy(ctx context.Context, t Target) (Object, bool) {
	if ctx != nil {
		if m, ok := ctx.Value(prefetchedOccupanciesKey{}).(map[string]Object); ok && m[t.Type+":"+t.Name] != nil {
			return cloneCacheObject(m[t.Type+":"+t.Name]), true
		}
	}
	return nil, false
}
func (w *Workflow) ObjectStatus(ctx context.Context, target Target) (*objectStatus, error) {
	return runChecked(func() (*objectStatus, error) {
		t, isSource, err := normalizeObjectStatusTarget(target)
		abortIf(err)
		occ, hasPrefetch := prefetchedOccupancy(ctx, t)
		if !isSource {
			if !hasPrefetch {
				occ = must(w.occupancy(ctx, t))
			}
			return &objectStatus{Locks: Object{"type": t.Type, "name": t.Name, "locked": false, "unsupported": true}, Occupancy: occ}, nil
		}
		var steps []func()
		lockF := goFetch(&steps, func() (Object, error) { return w.locks(ctx, t) })
		var occF *future[Object]
		if !hasPrefetch {
			occF = goFetch(&steps, func() (Object, error) { return w.occupancy(ctx, t) })
		}
		runParallel(steps...)
		abortIf(lockF.err)
		if occF != nil {
			occ = must(occF.v, occF.err)
		}
		hasTC, tcStatus, tcActive, tcDiag := deriveCCAUStatus(t, lockF.v, occ)
		return &objectStatus{lockF.v, occ, hasTC, tcStatus, tcActive, tcDiag}, nil
	})
}
func (w *Workflow) locks(ctx context.Context, t Target) (Object, error) {
	return w.API.validatedNamed(ctx, "GET", "/api/ide/locks/"+t.Type+"/"+url.PathEscape(t.Name), nil, nil, false, lockResponse, "name", t.Name, t.Type, "Lock response belongs to another object")
}
func (w *Workflow) postOccupancies(ctx context.Context, targets []Target, schema *compiledSchema) ([]any, error) {
	reqObjs := make([]Object, len(targets))
	for i, t := range targets {
		reqObjs[i] = Object{"type": t.Type, "name": t.Name}
	}
	raw, err := w.API.Request(ctx, "POST", "/api/ide/objects/transport-status", Object{"objects": reqObjs}, nil, false)
	if err = cmp.Or(err, w.API.validateResponse(ctx, "POST", "/api/ide/objects/transport-status", raw, schema)); err != nil {
		return nil, err
	}
	return raw.([]any), nil
}
func (w *Workflow) occupancy(ctx context.Context, t Target) (Object, error) {
	rows, err := w.postOccupancies(ctx, []Target{t}, occupancyListResponse)
	if err != nil {
		return nil, err
	}
	status := rows[0].(Object)
	if !strings.EqualFold(str(status, "name"), t.Name) || str(status, "type") != t.Type {
		return nil, problem("INVALID_RESPONSE", "CTS response belongs to another object")
	}
	return status, nil
}
func (w *Workflow) Occupancies(ctx context.Context, targets []Target) (map[string]Object, error) {
	return runChecked(func() (map[string]Object, error) {
		if len(targets) == 0 {
			return map[string]Object{}, nil
		}
		unique, seen := make([]Target, 0, len(targets)), make(map[string]bool, len(targets))
		for _, rawT := range targets {
			norm, _, err := normalizeObjectStatusTarget(rawT)
			abortIf(err)
			if key := norm.Type + ":" + norm.Name; !seen[key] {
				seen[key], unique = true, append(unique, norm)
			}
		}
		if len(unique) == 1 {
			return map[string]Object{unique[0].Type + ":" + unique[0].Name: must(w.occupancy(ctx, unique[0]))}, nil
		}
		out := make(map[string]Object, len(unique))
		for _, item := range must(w.postOccupancies(ctx, unique, occupancyBatchResponse)) {
			status, ok := item.(Object)
			failIf(!ok, "INVALID_RESPONSE", "CTS batch response contains an invalid entry")
			key := upperTrim(str(status, "type")) + ":" + upperTrim(str(status, "name"))
			failIf(!seen[key], "INVALID_RESPONSE", "CTS batch response belongs to an unexpected object")
			out[key] = status
		}
		failIf(len(out) != len(unique), "INVALID_RESPONSE", "CTS batch response did not cover all requested objects")
		return out, nil
	})
}
func (w *Workflow) available(ctx context.Context, t Target) (*objectStatus, error) {
	s, err := w.ObjectStatus(ctx, t)
	if err == nil {
		_, err = (&locksAndOcc{locks: s.Locks, occ: s.Occupancy}).validate()
	}
	return s, err
}

func ctsConflictDetails(parent string, holder Object, edit classEdit) Object {
	normKeys := uniqueSortedStrings(edit.keys)
	ctsScope, partKey := condStr(len(normKeys) > 0, "granular", "whole"), ctsPartKey(holder["part"])
	conflictingPart := cmp.Or(partKey, condStr(edit.isClass || len(normKeys) > 0 || edit.wholeReason != "", "R3TR CLAS", "WHOLE_OBJECT"))
	holderDesc := "open request " + upperTrim(str(holder, "trkorr")) + condStr(strings.TrimSpace(str(holder, "owner")) != "", " (owner "+strings.TrimSpace(str(holder, "owner"))+")", "")
	reason := fmt.Sprintf("%s holds overlapping part %s", holderDesc, conflictingPart)
	if ctsScope == "whole" {
		reason = fmt.Sprintf("%s; %s holds %s", cmp.Or(edit.wholeReason, condStr(edit.isClass, "Whole-class write requires R3TR CLAS", "Write requires whole-object CTS registration")), holderDesc, conflictingPart)
	} else if partKey == "" {
		reason = fmt.Sprintf("%s holds %s, blocking granular edit of %s", holderDesc, conflictingPart, strings.Join(normKeys, ", "))
	}
	d := Object{"requestedTransport": parent, "existingTransport": holder["trkorr"], "existingOwner": holder["owner"], "part": holder["part"], "conflictingPart": conflictingPart, "ctsScope": ctsScope, "reason": reason}
	setNonEmpty(d, "existingTask", upperTrim(str(holder, "task")))
	return d
}
func transportConflict(parent string, holder Object, edit classEdit) error {
	return problem("TRANSPORT_CONFLICT", "Object or edited part belongs to another open request", ctsConflictDetails(parent, holder, edit))
}
func skipCTSHolder(holder Object, edit classEdit) bool {
	return !boolean(holder, "modifiable") || (edit.usesResolver || edit.isClass) && strings.HasPrefix(ctsPartKey(holder["part"]), "REPT")
}

func (w *Workflow) selectTransportPrefetched(ctx context.Context, number string, occupancy Object, allowLocal bool, taskPolicy workbenchTaskPolicy, edit classEdit, pt *prefetchedTransport) (selectedTransport, error) {
	return runChecked(func() (selectedTransport, error) {
		entries := list(occupancy, "entries")
		if number == "" {
			failIf(str(occupancy, "packageName") != "$TMP" || !allowLocal, "TRANSPORT_REQUIRED", "Supply a modifiable Workbench request/task")
			for _, raw := range entries {
				if holder := raw.(Object); !skipCTSHolder(holder, edit) && classCTSPartOverlaps(holder, edit.keys) {
					abortIf(transportConflict("", holder, edit))
				}
			}
			return selectedTransport{}, nil
		}
		var h Object
		if pt != nil && (pt.header != nil || pt.headerErr != nil) {
			h = must(pt.header, pt.headerErr)
		} else {
			h = must(w.transport(ctx, number))
		}
		failIf(str(h, "status") != "D", "TRANSPORT_NOT_MODIFIABLE", "Transport/task must have status D", Object{"transport": h["trkorr"]})
		selected := selectedTransport{number: upperTrim(str(h, "trkorr")), parent: upperTrim(str(h, "strkorr"))}
		rowHeaders := map[string]Object{selected.number: h}
		var parentTasks []string
		var parentTasksErr error
		if selected.parent == "" {
			selected.parent = selected.number
		} else {
			selected.task = selected.number
			failIf(taskPolicy != skipWorkbenchCheck && upperTrim(str(h, "user")) != upperTrim(w.API.Config.User), "TRANSPORT_TASK_NOT_OWNED", "Supply a task owned by the current SAP user or its parent request")
			var steps []func()
			var pF *future[Object]
			var tF *future[[]string]
			var p Object
			var pErr error
			if pt != nil && pt.parent == selected.parent && (pt.parentHdr != nil || pt.parentErr != nil) {
				p, pErr = pt.parentHdr, pt.parentErr
			} else {
				pF = goFetch(&steps, func() (Object, error) { return w.transport(ctx, selected.parent) })
			}
			if pt != nil && pt.tasksFor == selected.parent && (pt.tasks != nil || pt.tasksErr != nil) {
				parentTasks, parentTasksErr = pt.tasks, pt.tasksErr
			} else if taskPolicy != skipWorkbenchCheck && workbenchNumber.MatchString(selected.parent) {
				tF = goFetch(&steps, func() ([]string, error) { return w.eligibleTasks(ctx, selected.parent) })
			}
			runParallel(steps...)
			if pF != nil {
				p, pErr = pF.v, pF.err
			}
			if tF != nil {
				parentTasks, parentTasksErr = tF.v, tF.err
			}
			abortIf(pErr)
			failIf(str(p, "status") != "D", "TRANSPORT_NOT_MODIFIABLE", "Parent request must have status D")
			rowHeaders[selected.parent] = p
		}
		ownedHolderTasks := must(w.validateCTSHolders(ctx, entries, selected, edit, rowHeaders))
		if taskPolicy != skipWorkbenchCheck {
			var tasks []string
			switch {
			case pt != nil && pt.tasksFor == selected.parent && (pt.tasks != nil || pt.tasksErr != nil):
				tasks = must(pt.tasks, pt.tasksErr)
			case parentTasks != nil || parentTasksErr != nil:
				tasks = must(parentTasks, parentTasksErr)
			default:
				tasks = must(w.eligibleTasks(ctx, selected.parent))
			}
			failIf(slices.ContainsFunc(ownedHolderTasks, func(task string) bool { return !slices.Contains(tasks, task) }), "TRANSPORT_CONFLICT", "The class resolver can select a holder outside the eligible Workbench tasks")
			failIf(taskPolicy == requireExistingTask && len(tasks) == 0 || selected.task != "" && !slices.Contains(tasks, selected.task), "OWN_TASK_REQUIRED", "Choose a Workbench request with a modifiable task owned by the SAP user")
			selected.eligibleTasks = slices.Clone(tasks)
		}
		return selected, nil
	})
}
func (w *Workflow) validateCTSHolders(ctx context.Context, entries []any, selected selectedTransport, edit classEdit, rowHeaders map[string]Object) ([]string, error) {
	return runChecked(func() ([]string, error) {
		type parsedHolder struct {
			obj                      Object
			parent, task, row, owner string
			overlaps, owned          bool
		}
		curUser, seenMissing := upperTrim(w.API.Config.User), map[string]bool{}
		holders, missing := make([]parsedHolder, 0, len(entries)), []string(nil)
		for _, raw := range entries {
			h := raw.(Object)
			if skipCTSHolder(h, edit) {
				continue
			}
			parent, task, owner := upperTrim(str(h, "trkorr")), upperTrim(str(h, "task")), upperTrim(str(h, "owner"))
			overlaps, owned, row := classCTSPartOverlaps(h, edit.keys), owner == curUser, cmp.Or(task, parent)
			if overlaps && parent != selected.parent {
				abortIf(transportConflict(selected.parent, h, edit))
			}
			if !edit.usesResolver {
				continue
			}
			holders = append(holders, parsedHolder{h, parent, task, row, owner, overlaps, owned})
			if !(overlaps && !owned) && workbenchNumber.MatchString(row) && rowHeaders[row] == nil && !seenMissing[row] {
				seenMissing[row], missing = true, append(missing, row)
			}
		}
		rowErrs := map[string]error{}
		if len(missing) > 0 {
			fetched, errs := make([]Object, len(missing)), make([]error, len(missing))
			runBounded(ctx, len(missing), len(missing), func(i int) { fetched[i], errs[i] = w.transport(ctx, missing[i]) })
			for i, rn := range missing {
				if errs[i] != nil {
					rowErrs[rn] = errs[i]
				} else {
					rowHeaders[rn] = fetched[i]
				}
			}
		}
		var disjointHolder, overlapHolder Object
		var ownedHolderTasks []string
		var hasOverlap, hasOwnedParentHolder bool
		for _, h := range holders {
			if h.overlaps {
				hasOverlap = true
				if overlapHolder == nil || !h.owned {
					overlapHolder = h.obj
				}
				if !h.owned {
					continue
				}
			}
			failIf(!workbenchNumber.MatchString(h.row), "INVALID_RESPONSE", "CTS holder has an invalid transport number")
			abortIf(rowErrs[h.row])
			header := rowHeaders[h.row]
			if header == nil {
				header = must(w.transport(ctx, h.row))
				rowHeaders[h.row] = header
			}
			failIf(upperTrim(str(header, "strkorr")) != condStr(h.task != "", h.parent, "") || upperTrim(str(header, "user")) != h.owner, "INVALID_RESPONSE", "CTS holder does not match its transport header")
			if str(header, "status") != "D" {
				continue
			}
			if !h.owned {
				disjointHolder = h.obj
				continue
			}
			if h.parent != selected.parent {
				abortIf(transportConflict(selected.parent, h.obj, edit))
			}
			if h.task == "" {
				hasOwnedParentHolder = true
			} else {
				failIf(selected.task != "" && h.task != selected.task, "TRANSPORT_CONFLICT", "SAP may select a different task for the class edit")
				ownedHolderTasks = append(ownedHolderTasks, h.task)
			}
		}
		if disjointHolder != nil {
			status, err := w.API.cachedBridgeStatus(ctx)
			abortIf(notCancelled(ctx))
			caps := obj(status, "capabilities")
			_, rKnown := caps["parameterTexts"].(bool)
			_, cKnown := caps["classCheck"].(bool)
			if err != nil || (!rKnown && !cKnown) {
				msg := "Server does not confirm part-aware CTS routing for this class edit"
				d := ctsConflictDetails(selected.parent, disjointHolder, edit)
				d["reason"] = msg
				return nil, problem("TRANSPORT_CONFLICT", msg, d)
			}
		}
		if hasOverlap && len(ownedHolderTasks) == 0 && !hasOwnedParentHolder {
			msg := "The edited class part has an open CTS holder without a modifiable task owned by the current SAP user"
			if overlapHolder != nil {
				d := ctsConflictDetails(selected.parent, overlapHolder, edit)
				d["reason"] = msg
				return nil, problem("TRANSPORT_CONFLICT", msg, d)
			}
			return nil, problem("TRANSPORT_CONFLICT", msg)
		}
		return ownedHolderTasks, nil
	})
}

func (w *Workflow) eligibleTasks(ctx context.Context, parent string) ([]string, error) {
	return w.fetchEligibleTasks(ctx, parent, false)
}
func (w *Workflow) eligibleTasksUncached(ctx context.Context, parent string) ([]string, error) {
	return w.fetchEligibleTasks(ctx, parent, true)
}
func (w *Workflow) fetchEligibleTasks(ctx context.Context, parent string, uncached bool) ([]string, error) {
	req, err := w.workbenchTasks(ctx, parent, uncached)
	if err != nil {
		return nil, err
	}
	return req["tasks"].([]string), nil
}
func (w *Workflow) CheckSource(ctx context.Context, target Target, source *string) (Object, error) {
	return w.checkSourceWithETag(ctx, target, source, nil, "")
}
func (w *Workflow) checkSource(ctx context.Context, target Target, source *string, parts map[string][]string) (Object, error) {
	return w.checkSourceWithETag(ctx, target, source, parts, "")
}

func DetectCrossObjectCheckDiagnostic(check map[string]any) (bool, string, []string) {
	if check == nil || strings.EqualFold(strings.TrimSpace(str(check, "status")), "OK") {
		return false, "", nil
	}
	seen, deps, interrupted := map[string]bool{}, []string{}, false
	depTokens := []string{"not active", "not activated", "inactive", "does not exist", "is unknown", "не актив", "неактив", "не существует", "неизвестн"}
	for _, key := range []string{"errors", "warnings"} {
		for _, raw := range list(check, key) {
			msg, _ := raw.(string)
			if m, ok := raw.(map[string]any); ok {
				msg = firstNonEmptyStr(m, "message", "text")
			}
			low := strings.ToLower(msg)
			if msg == "" || !slices.ContainsFunc(depTokens, func(tok string) bool { return strings.Contains(low, tok) }) {
				continue
			}
			submatches := crossObjectDepNameRe.FindAllStringSubmatch(strings.ToUpper(msg), -1)
			if len(submatches) == 0 && (strings.Contains(low, "interface") || strings.Contains(low, "интерфейс")) &&
				(slices.ContainsFunc(depTokens[:3], func(tok string) bool { return strings.Contains(low, tok) }) || strings.Contains(low, "не актив") || strings.Contains(low, "неактив")) {
				interrupted = true
				continue
			}
			for _, sm := range submatches {
				interrupted = true
				if !seen[sm[1]] {
					seen[sm[1]], deps = true, append(deps, sm[1])
				}
			}
		}
	}
	if !interrupted {
		return false, "", nil
	}
	if len(deps) > 0 {
		return true, "Cross-object check was interrupted or may be incomplete because dependent interface/object(s) are not active or missing in SAP: " + strings.Join(deps, ", ") + ". Activate them first and re-run sap_check.", deps
	}
	return true, "Cross-object check was interrupted or may be incomplete because a dependent interface/object is not active in SAP. Activate the referenced object(s) first and re-run sap_check.", deps
}

func (w *Workflow) checkSourceWithETag(ctx context.Context, target Target, source *string, parts map[string][]string, targetETag string) (Object, error) {
	return runChecked(func() (Object, error) {
		t := must(normalize(target))
		failIf(source != nil && (t.Method != "" || t.Section != ""), "BUFFER_CHECK_UNSUPPORTED", "A method/section is not a full class. Supply a whole CLASS source or run a repository check.")
		failIf(parts != nil && (source == nil || t.Type != "CLASS"), "INVALID_ARGUMENTS", "Class-pool parts require a complete CLASS buffer")
		path := "/api/ide/check/" + t.Type + "/" + url.PathEscape(t.Name) + condStr(t.Method != "", "?method="+url.QueryEscape(t.Method), "")
		var body any
		var sourceHash, partsHash, cacheETag string
		if source != nil {
			l := must(sourceToLines(*source))
			sourceHash, partsHash, cacheETag = hashBufferSource(l), hashClassParts(parts), cmp.Or(strings.TrimSpace(targetETag), w.cache.lastSourceETag(w.API.Config.System, t))
			if cached, ok := w.cache.getBufferCheck(w.API.Config.System, w.API.Config.User, t, sourceHash, partsHash, cacheETag); ok {
				return cached, nil
			}
			buf := Object{"lines": l}
			setIf(buf, len(parts) > 0, "parts", parts)
			body = buf
		}
		res := must(w.API.validated(ctx, "POST", path, body, nil, false, syntaxResponse))
		if interrupted, warning, deps := DetectCrossObjectCheckDiagnostic(res); interrupted {
			res["crossObjectInterrupted"], res["crossObjectWarning"] = true, warning
			setIf(res, len(deps) > 0, "inactiveDependencies", deps)
		}
		if source != nil {
			w.cache.setBufferCheck(w.API.Config.System, w.API.Config.User, t, sourceHash, partsHash, cacheETag, res)
		}
		return res, nil
	})
}

func (w *Workflow) readExpected(ctx context.Context, in Input) (Object, error) {
	if !etagPattern.MatchString(in.ExpectedETag) && in.ExpectedETag != "new" {
		return nil, problem("INVALID_ETAG", "Use the exact quoted ETag returned by sap_read_source, or new for explicit creation")
	}
	current, err := w.API.Source(ctx, in.Target, "")
	if err != nil {
		if sapObjectAbsent(err) && in.ExpectedETag == "new" && in.Method == "" && in.Section == "" && in.Type != "FUNCTION" {
			return nil, nil
		}
		return nil, err
	}
	if in.ExpectedETag == "new" && in.Method == "" && in.Section == "" && isEmptyShell(in.Target, lines(current)) {
		w.cache.rememberSourceETag(w.API.Config.System, in.Target, str(current, "etag"))
		return current, nil
	}
	if str(current, "etag") != in.ExpectedETag {
		return nil, problem("STALE_SOURCE", "Source changed since the read; reread and review the diff before writing", Object{"expectedEtag": in.ExpectedETag, "currentEtag": current["etag"]})
	}
	w.cache.rememberSourceETag(w.API.Config.System, in.Target, str(current, "etag"))
	return current, nil
}
func validateClassPartsMap(t Target, raw map[string][]string, requireNonEmpty bool) ([]string, error) {
	return runChecked(func() ([]string, error) {
		if raw != nil {
			failIf(t.Type != "CLASS" || t.Method != "" || t.Section != "", "INVALID_ARGUMENTS", "Class-pool parts require a complete CLASS buffer")
		}
		for name, partLines := range raw {
			failIf(classPartKeys[name] == "", "INVALID_ARGUMENTS", fmt.Sprintf("Unsupported class-pool part %q; choose locals_def, locals_imp, macros or testclasses", name))
			failIf(requireNonEmpty && len(partLines) == 0, "INVALID_SOURCE", fmt.Sprintf("Class-pool part %q requires a nonempty array of lines", name))
			must(lifecycleLines(partLines))
		}
		var ordered []string
		for _, name := range classPartWriteOrder {
			if _, ok := raw[name]; ok {
				ordered = append(ordered, name)
			}
		}
		return ordered, nil
	})
}
func mergeSyntaxCheckClassParts(syntaxOnly, writeParts map[string][]string) map[string][]string {
	merged := map[string][]string{}
	for _, m := range []map[string][]string{syntaxOnly, writeParts} {
		for k, v := range m {
			if len(v) > 0 {
				merged[k] = v
			}
		}
	}
	if len(merged) == 0 {
		return nil
	}
	return merged
}

func (w *Workflow) preflight(ctx context.Context, in Input, forWrite bool) (*plan, error) {
	p, err := runChecked(func() (*plan, error) {
		t := must(w.normalizeWritable(in.Target))
		failIf(in.Source == nil, "INVALID_SOURCE", "Source is required")
		l := must(sourceToLines(*in.Source))
		failIf(t.Type == "FUNCTION" && !functionPattern.MatchString(*in.Source), "INVALID_SOURCE", "Supply the complete FUNCTION/ENDFUNCTION source read by sap_read_source")
		classPartOrder := must(validateClassPartsMap(t, in.ClassParts, true))
		must(validateClassPartsMap(t, in.SyntaxClassParts, false))
		failIf(!etagPattern.MatchString(in.ExpectedETag) && in.ExpectedETag != "new", "INVALID_ETAG", "Use the exact quoted ETag returned by sap_read_source, or new for explicit creation")
		in.Target = t
		if in.ExpectedETag == "new" && t.Method == "" && t.Section == "" {
			failIf(t.Type == "INTERFACE" && !newInterfaceNamePattern.MatchString(t.Name), "INVALID_TARGET", fmt.Sprintf("New INTERFACE name %q must match ^[ZY]IF_[A-Z0-9_]{1,26}$ for the SAP backend", t.Name))
			failIf((t.Type == "INTERFACE" || t.Type == "CLASS") && strings.EqualFold(strings.TrimSpace(in.PackageName), "$TMP"), "LOCAL_PACKAGE_UNSUPPORTED", fmt.Sprintf("New %s objects require a transportable package and Workbench transport; $TMP is not supported by the SAP backend", t.Type))
		}
		var current Object
		var curF, actF, synF *future[Object]
		partF := make([]*future[Object], len(classPartOrder))
		var steps []func()
		if in.ExpectedETag == "new" {
			current = must(w.readExpected(ctx, in))
		} else {
			curF = goFetch(&steps, func() (Object, error) { return w.readExpected(ctx, in) })
			if forWrite && t.Type == "FUNCTION" {
				actF = goFetch(&steps, func() (Object, error) { return w.API.Source(ctx, t, "ACTIVE") })
			}
			for i, pn := range classPartOrder {
				partName := pn
				partF[i] = goFetch(&steps, func() (Object, error) { return w.readClassBlock(ctx, t, classBlock{Part: partName}) })
			}
		}
		if t.Method == "" && t.Section == "" {
			parts := mergeSyntaxCheckClassParts(in.SyntaxClassParts, in.ClassParts)
			synF = goFetch(&steps, func() (Object, error) { return w.checkSourceWithETag(ctx, t, in.Source, parts, in.ExpectedETag) })
		}
		lo, pt := w.parallelPreflight(ctx, t, in.Transport, true, steps...)
		if curF != nil {
			current = must(curF.v, curF.err)
		}
		var classPartsBefore map[string]Object
		if in.ExpectedETag != "new" && len(classPartOrder) > 0 {
			classPartsBefore = make(map[string]Object, len(classPartOrder))
			for i, pn := range classPartOrder {
				if absent := must(parseClassPartReadError(partF[i].err, pn)); !absent {
					classPartsBefore[pn] = partF[i].v
				}
			}
		}
		failIf(current == nil && in.PackageName == "", "PACKAGE_REQUIRED", "Explicit creation requires packageName, including $TMP for a local object")
		status := must(lo.validate())
		occupancy := status.Occupancy
		if current == nil && in.PackageName == "$TMP" {
			occupancy = cloneObject(status.Occupancy)
			occupancy["packageName"] = "$TMP"
		}
		failIf(current != nil && len(classPartOrder) > 0 && str(occupancy, "packageName") == "", "CLASS_NOT_TRANSPORTABLE", "Writing class-pool parts requires an existing CLASS with a known package")
		ctsKeys := uniqueSortedStrings(classBlock{Method: t.Method, Section: t.Section}.ctsKeys())
		reusedShell := in.ExpectedETag == "new" && current != nil && t.Method == "" && t.Section == "" && isEmptyShell(t, lines(current))
		allowLocal := t.Method == "" && !(in.ExpectedETag == "new" && (t.Type == "INTERFACE" || t.Type == "CLASS"))
		transport := must(w.selectTransportPrefetched(ctx, in.Transport, occupancy, allowLocal, requireExistingTask, classEdit{keys: ctsKeys, usesResolver: t.Section != "", isClass: t.Type == "CLASS"}, pt))
		var syntax Object
		if synF != nil {
			syntax = must(synF.v, synF.err)
			if !syntaxOK(syntax) || str(syntax, "checkedSource") != "BUFFER" {
				msg, details := formatSyntaxFailure(t, syntax, "Target buffer did not pass a confirmed BUFFER syntax check")
				return nil, problem("SYNTAX_CHECK_FAILED", msg, details)
			}
		} else {
			syntax = Object{"status": "BACKEND_POST_WRITE_CHECK", "checkedSource": "NOT_CHECKED", "note": "Backend writes ACTIVE and checks/restores the class afterwards. No pre-write buffer syntax guarantee for a narrow method/section."}
		}
		var activeBefore Object
		var activeErr error
		if actF != nil {
			activeBefore, activeErr = actF.v, actF.err
		}
		return &plan{t, l, ctsKeys, classPartOrder, current, activeBefore, syntax, reusedShell, activeErr, status, transport, in.ClassParts, classPartsBefore}, nil
	})
	if forWrite && err != nil {
		err = markPreWriteRejected(err)
	}
	return p, err
}

func withNewlines(src []string) []string {
	out := make([]string, len(src))
	for i, line := range src {
		out[i] = line + "\n"
	}
	return out
}
func linesToText(src []string) string { return condStr(len(src) > 0, strings.Join(src, "\n")+"\n", "") }
func unifiedDiffLines(before, after []string) (string, error) {
	if slices.Equal(before, after) {
		return "", nil
	}
	return difflib.GetUnifiedDiffString(difflib.UnifiedDiff{A: withNewlines(before), B: withNewlines(after), FromFile: "SAP before", ToFile: "proposed", Context: 4})
}
func unifiedDiff(before, after string) (string, error) {
	split := func(t string) []string {
		if t == "" {
			return nil
		}
		return strings.SplitAfter(t, "\n")[:strings.Count(t, "\n")]
	}
	return difflib.GetUnifiedDiffString(difflib.UnifiedDiff{A: split(before), B: split(after), FromFile: "SAP before", ToFile: "proposed", Context: 4})
}
func (p *plan) anyClassPartChanged() bool {
	return len(p.classPartOrder) > 0 && (p.current == nil || slices.ContainsFunc(p.classPartOrder, func(pn string) bool {
		b := p.classPartsBefore[pn]
		return b == nil || !slices.Equal(lines(b), p.classParts[pn])
	}))
}
func (w *Workflow) PreviewWrite(ctx context.Context, in Input) (any, error) {
	return runChecked(func() (any, error) {
		p := must(w.preflight(ctx, in, false))
		beforeLines := lines(p.current)
		diff := must(unifiedDiffLines(beforeLines, p.lines))
		var transport any
		if p.transport.number != "" {
			transport = p.transport.number
		}
		ctsScope, ctsParts, foreignDisjoint := ctsScopeMetadata(p.status.Occupancy, p.transport.parent, p.ctsKeys)
		out := Object{
			"system": w.API.Config.System, "target": p.target, "expectedEtag": in.ExpectedETag, "transport": transport,
			"writeState": condStr(p.target.Type == "FUNCTION", "INACTIVE", "ACTIVE"), "syntax": p.syntax,
			"locks": p.status.Locks, "occupancy": p.status.Occupancy, "ctsScope": ctsScope,
			"creation": p.current == nil, "changed": p.current == nil || !slices.Equal(beforeLines, p.lines) || p.anyClassPartChanged(),
			"diff":       "===================================================================\n" + cmp.Or(diff, "--- SAP before\n+++ proposed\n"),
			"beforeText": linesToText(beforeLines), "afterText": linesToText(p.lines),
			"note": "Read-only preview, no reservation. sap_write_source repeats these checks. CTS registration and writes are not atomic.",
		}
		setIf(out, len(ctsParts) > 0, "ctsParts", ctsParts)
		setIf(out, len(foreignDisjoint) > 0, "foreignDisjointParts", foreignDisjoint)
		return out, nil
	})
}

func (w *Workflow) writeSourceClassPart(ctx context.Context, t Target, transport selectedTransport, part string, partLines []string) (Object, error) {
	before, readErr := w.readClassBlock(ctx, t, classBlock{Part: part})
	absent, parseErr := parseClassPartReadError(readErr, part)
	if parseErr != nil {
		return nil, parseErr
	}
	return w.writeSourceClassPartWithETag(ctx, t, transport, part, partLines, condStr(!absent && before != nil, str(before, "etag"), ""))
}
func (w *Workflow) writeSourceClassPartWithETag(ctx context.Context, t Target, transport selectedTransport, part string, partLines []string, ifMatch string) (Object, error) {
	partWrite, expectedStatus, err := w.putClassPart(ctx, t, transport, part, partLines, ifMatch, false)
	if err != nil {
		return nil, err
	}
	vr := w.verifyClassPartReadback(ctx, t, part, partLines)
	if !vr.Verified() {
		if err := w.retryReadback(ctx, func(_ int) bool { vr = w.verifyClassPartReadback(ctx, t, part, partLines); return vr.Verified() }); err != nil {
			return nil, err
		}
	}
	if !vr.Verified() {
		return nil, vr.ToError(partWrite)
	}
	out := Object{"status": expectedStatus, "part": part, "etag": partWrite["etag"], "sourceVerified": true, "write": partWrite}
	setIf(out, partWrite["activation"] != nil, "activation", partWrite["activation"])
	setIf(out, part == "testclasses" && partWrite["activation"] == nil, "warning", ccauNoActWarning)
	return out, nil
}
func sourcePutBody(srcLines []string, transport, pkg, desc string) Object {
	body := Object{"lines": srcLines}
	setNonEmpty(body, "transport", transport)
	setNonEmpty(body, "packageName", pkg)
	setNonEmpty(body, "description", desc)
	return body
}
func (w *Workflow) createEmptyShell(ctx context.Context, path string, p *plan, in Input, shellLines, okStatuses []string, createPhase, readbackPhase, label string, shellOnly bool, phase *string, writeOut, shellWriteOut *any) (map[string]any, string, error) {
	*phase = createPhase
	rawShell, err := w.API.Request(ctx, "PUT", path, sourcePutBody(shellLines, p.transport.number, in.PackageName, in.Description), map[string]string{"If-Match": in.ExpectedETag}, true)
	if err != nil {
		return nil, "", err
	}
	w.cache.InvalidateObject(w.API.Config.System, p.target)
	*writeOut = rawShell
	if err = w.API.validateResponse(ctx, "PUT", path, rawShell, sourcePutResponse); err != nil {
		return nil, "", err
	}
	*shellWriteOut = rawShell
	shellResult := rawShell.(map[string]any)
	if !slices.Contains(okStatuses, str(shellResult, "status")) {
		return nil, "", problem("WRITE_NOT_CONFIRMED", "Backend did not report a supported successful "+label+" creation status", Object{"write": shellResult})
	}
	if shellOnly {
		return shellResult, "", nil
	}
	*phase = readbackPhase
	shellCurrent, shellReadErr := w.API.Source(ctx, p.target, "")
	if sapObjectAbsent(shellReadErr) {
		if err := w.retryReadback(ctx, func(_ int) bool {
			shellCurrent, shellReadErr = w.API.Source(ctx, p.target, "")
			return shellReadErr == nil
		}); err != nil {
			return nil, "", err
		}
	}
	if shellReadErr != nil {
		return nil, "", shellReadErr
	}
	if et := str(shellCurrent, "etag"); etagPattern.MatchString(et) {
		return shellResult, et, nil
	}
	return nil, "", problem("INVALID_RESPONSE", "Created "+label+" did not return a valid ETag", Object{"shellWrite": *shellWriteOut})
}
func (w *Workflow) verifySourceReadback(ctx context.Context, target Target, state string, expected []string, inactive bool, path string) (Object, []string, bool, error) {
	actual, actualErr := w.API.Source(ctx, target, state)
	return w.verifySourceReadbackWithInitial(ctx, target, state, expected, inactive, path, actual, actualErr)
}
func (w *Workflow) verifySourceReadbackWithInitial(ctx context.Context, target Target, state string, expected []string, inactive bool, path string, actual Object, actualErr error) (Object, []string, bool, error) {
	eval := func(src Object, srcErr error) (bool, bool, []string, error) {
		if srcErr != nil {
			return false, false, nil, srcErr
		}
		if inactive {
			if err := w.API.validateResponse(ctx, "GET", path, src, functionInactiveResponse); err != nil {
				return false, false, nil, err
			}
		}
		srcLines := lines(src)
		matched, normalized := sourceReadbackMatches(target, expected, srcLines)
		return matched, normalized, srcLines, nil
	}
	matched, normalized, actualLines, rbErr := eval(actual, actualErr)
	if !matched {
		if err := w.retryReadback(ctx, func(_ int) bool {
			actual, actualErr = w.API.Source(ctx, target, state)
			matched, normalized, actualLines, rbErr = eval(actual, actualErr)
			return matched
		}); err != nil {
			return actual, nil, false, err
		}
	}
	if rbErr != nil || !matched {
		return actual, nil, false, rbErr
	}
	return actual, actualLines, normalized, nil
}

func (w *Workflow) WriteSource(ctx context.Context, in Input) (any, error) {
	return w.serialize(ctx, func() (any, error) {
		p, err := w.preflight(ctx, in, true)
		if err != nil {
			return nil, markPreWriteRejected(err)
		}
		mainChanged, partsChanged := p.current == nil || !slices.Equal(lines(p.current), p.lines), p.anyClassPartChanged()
		if !mainChanged && !partsChanged {
			return Object{"status": "UNCHANGED", "mutationPerformed": false, "etag": p.current["etag"]}, nil
		}
		var atomicBlocksSkippedReason string
		if p.target.Type == "CLASS" && p.target.Method == "" && p.target.Section == "" && p.current != nil && mainChanged && partsChanged {
			bp, changedParts, skipReason, prepErr := w.prepareAtomicClassBlocks(ctx, p)
			if prepErr != nil {
				return nil, markPreWriteRejected(prepErr)
			}
			if bp != nil {
				return w.writeSourceAtomicBlocks(ctx, p, bp, changedParts)
			}
			atomicBlocksSkippedReason = skipReason
		}
		body, inactive, activeBefore := sourcePutBody(p.lines, p.transport.number, in.PackageName, in.Description), p.target.Type == "FUNCTION", p.activeBefore
		if inactive {
			if p.activeErr != nil {
				return nil, markPreWriteRejected(p.activeErr)
			}
			if activeBefore == nil {
				if activeBefore, err = w.API.Source(ctx, p.target, "ACTIVE"); err != nil {
					return nil, markPreWriteRejected(err)
				}
			}
		}
		phase, sourcePutDone, failedClassPart := "write", false, ""
		var write, shellWrite any
		var writtenClassParts Object
		var writtenClassPartOrder []string
		value, err := runChecked(func() (any, error) {
			path, _ := sourcePath(p.target)
			ifMatch, skipSourcePut := in.ExpectedETag, !mainChanged
			if p.reusedShell {
				ifMatch = str(p.current, "etag")
				delete(body, "packageName")
			}
			var result map[string]any
			if !mainChanged {
				result = Object{"status": "CLASS_PARTS_WRITTEN", "etag": p.current["etag"]}
			}
			if mainChanged && p.current == nil && p.target.Type == "INTERFACE" {
				shellOnly := IsEmptyInterfaceShell(p.target.Name, p.lines)
				shellRes, shellETag, shellErr := w.createEmptyShell(ctx, path, p, in, interfaceShellLines(p.target.Name), append([]string{"DEFINITION_CREATED"}, activeWriteStatuses...), "create_interface_shell", "interface_shell_readback", "interface shell", shellOnly, &phase, &write, &shellWrite)
				abortIf(shellErr)
				if shellOnly {
					result, skipSourcePut = shellRes, true
				} else {
					ifMatch = shellETag
					delete(body, "packageName")
				}
			}
			writtenPartSet, allPartsActivated, bridgeUsed := make(map[string]bool, len(p.classPartOrder)), true, false
			recordWrittenPart := func(pn string, partOut Object) {
				if writtenClassParts == nil {
					writtenClassParts = make(Object, len(p.classPartOrder))
				}
				if actObj, ok := partOut["activation"].(Object); !ok || str(actObj, "status") != "ACTIVATED" || len(list(actObj, "errors")) > 0 {
					allPartsActivated = false
				}
				writtenClassParts[pn], writtenPartSet[pn], writtenClassPartOrder = partOut, true, append(writtenClassPartOrder, pn)
			}
			if !skipSourcePut {
				phase = "write"
				putWrite, putErr := w.API.Request(ctx, "PUT", path, body, map[string]string{"If-Match": ifMatch}, true)
				if putErr != nil {
					putWrite = must(w.recoverClassMainPutError(ctx, path, p, in, body, putErr, atomicBlocksSkippedReason, &phase, &write, &shellWrite, &failedClassPart, &bridgeUsed, writtenPartSet, recordWrittenPart))
				}
				write, sourcePutDone = putWrite, true
				w.cache.InvalidateObject(w.API.Config.System, p.target)
				abortIf(w.API.validateResponse(ctx, "PUT", path, write, sourcePutResponse))
				result = write.(map[string]any)
				failIf((inactive && str(result, "status") != "UPDATED_INACTIVE") || (!inactive && !slices.Contains(activeWriteStatuses, str(result, "status"))), "WRITE_NOT_CONFIRMED", "Backend did not report a supported successful write status", Object{"write": result})
			}
			activationConfirmed := false
			if act := result["activation"]; act != nil {
				if err := checkActivation(act); err != nil {
					phase = "activation"
					return nil, err
				}
				actObj, ok := act.(Object)
				activationConfirmed = ok && str(actObj, "status") == "ACTIVATED" && len(list(actObj, "errors")) == 0
			}
			if len(p.classPartOrder) > 0 && len(writtenPartSet) < len(p.classPartOrder) {
				phase = "write_class_part"
				for _, pn := range p.classPartOrder {
					if writtenPartSet[pn] {
						continue
					}
					partOut, partErr := w.writeSourceClassPart(ctx, p.target, p.transport, pn, p.classParts[pn])
					if partErr != nil {
						failedClassPart = pn
						if bridgeUsed {
							attachToolErrorDetails(partErr, Object{
								"bridgeUsed": true, "bridgeMainUpdated": true, "testClassesPendingRewrite": !writtenPartSet["testclasses"],
								"hint": fmt.Sprintf("CLASS %s MAIN was updated via temporary testclasses (CCAU) bridge, but writing final class part %s failed. Re-write testclasses (CCAU) with the target test source.", p.target.Name, pn),
							})
						}
						return nil, partErr
					}
					recordWrittenPart(pn, partOut)
				}
			}
			activationConfirmed = activationConfirmed && (len(p.classPartOrder) == 0 || allPartsActivated)
			return w.verifyWriteSourceReadback(ctx, p, path, result, activeBefore, inactive, mainChanged, activationConfirmed, shellWrite, bridgeUsed, writtenClassParts, writtenClassPartOrder, &phase)
		})
		if err != nil {
			var pw any
			if write != nil {
				pw = write
			} else if len(writtenClassParts) > 0 {
				pw = writtenClassParts
			}
			err = partial(err, phase, pw)
			extra := Object{}
			setIf(extra, shellWrite != nil && sourcePutDone, "shellWrite", shellWrite)
			setNonEmpty(extra, "failedClassPart", failedClassPart)
			if len(writtenClassParts) > 0 {
				extra["classParts"], extra["writtenClassParts"] = writtenClassParts, writtenClassPartOrder
			}
			attachToolErrorDetails(err, extra)
			return nil, err
		}
		return value, nil
	})
}

func (w *Workflow) verifyWriteSourceReadback(ctx context.Context, p *plan, path string, result, activeBefore Object, inactive, mainChanged, activationConfirmed bool, shellWrite any, bridgeUsed bool, writtenClassParts Object, writtenClassPartOrder []string, phase *string) (Object, error) {
	return runChecked(func() (Object, error) {
		*phase = "readback"
		state := condStr(inactive, "INACTIVE", "")
		var steps []func()
		actF := goFetch(&steps, func() (Object, error) { return w.API.Source(ctx, p.target, state) })
		occF := goFetch(&steps, func() (Object, error) { return w.occupancy(ctx, p.target) })
		var actAfterF, chkF *future[Object]
		var check Object
		var tasksF *future[[]string]
		var tasks []string
		if inactive {
			actAfterF = goFetch(&steps, func() (Object, error) { return w.API.Source(ctx, p.target, "ACTIVE") })
		} else if activationConfirmed {
			check = syntheticActivationCheck(p.target.Name)
		} else {
			chkF = goFetch(&steps, func() (Object, error) { return w.CheckSource(ctx, p.target, nil) })
		}
		if p.transport.number != "" {
			if p.target.Section == "" && len(p.transport.eligibleTasks) > 0 {
				tasks = p.transport.eligibleTasks
			} else {
				tasksF = goFetch(&steps, func() ([]string, error) { return w.eligibleTasksUncached(ctx, p.transport.parent) })
			}
		}
		runParallel(steps...)
		actual, actualLines, normalized, rbErr := w.verifySourceReadbackWithInitial(ctx, p.target, state, p.lines, inactive, path, actF.v, actF.err)
		abortIf(rbErr)
		if inactive {
			abortIf(actAfterF.err)
			failIf(!slices.Equal(lines(activeBefore), lines(actAfterF.v)), "UNEXPECTED_ACTIVE_CHANGE", "Active function source changed during an inactive write")
		}
		failIf(actualLines == nil, "READBACK_MISMATCH", "Source was written but readback differs from the requested text", w.readbackMismatchDetails(result, actual["etag"], p.lines, lines(actual)))
		*phase = "repository_check"
		if !inactive {
			var checkErr error
			if chkF != nil {
				check, checkErr = chkF.v, chkF.err
			}
			if checkErr != nil || !syntaxOK(check) {
				abortIf(w.retryReadback(ctx, func(_ int) bool {
					check, checkErr = w.CheckSource(ctx, p.target, nil)
					return checkErr == nil && syntaxOK(check)
				}))
			}
			abortIf(checkErr)
			failIf(!syntaxOK(check), "POST_WRITE_CHECK_FAILED", "Source was written but repository syntax check failed", Object{"check": check})
		} else if result["syntaxCheck"] != nil {
			abortIf(w.API.validateResponse(ctx, "PUT", path, result["syntaxCheck"], draftResponse))
			check = obj(result, "syntaxCheck")
		}
		*phase = "transport_readback"
		occ, occErr := occF.v, occF.err
		if occErr != nil {
			abortIf(w.retryReadback(ctx, func(_ int) bool { occ, occErr = w.occupancy(ctx, p.target); return occErr == nil }))
			abortIf(occErr)
		}
		var tasksErr error
		if tasksF != nil {
			tasks, tasksErr = tasksF.v, tasksF.err
		}
		var verified bool
		var verifiedOcc Object
		var err error
		if !mainChanged && len(writtenClassPartOrder) > 0 {
			partKeys := make([]string, 0, len(writtenClassPartOrder))
			for _, pn := range writtenClassPartOrder {
				if key := classPartKeys[pn]; key != "" {
					partKeys = append(partKeys, key)
				}
			}
			verified, verifiedOcc, err = w.verifyMembershipKeys(ctx, p.transport, occ, p.target, partKeys, true, fmt.Sprintf(" class parts (%s)", strings.Join(partKeys, ", ")), tasks, tasksErr)
		} else {
			verified, verifiedOcc, err = w.verifyMembershipWithTasksAndOccupancy(ctx, p.transport, occ, p.target, tasks, tasksErr)
		}
		abortIf(err)
		if verifiedOcc != nil {
			occ = verifiedOcc
		}
		failIf(inactive && (check == nil || !boolean(check, "checked") || len(list(check, "errors")) > 0), "DRAFT_NOT_SYNTAX_VERIFIED", "Inactive source was saved but its syntax check did not confirm validity", Object{"write": result, "check": check, "actualEtag": actual["etag"]})
		out := Object{
			"status": result["status"], "mutationPerformed": true, "state": condStr(inactive, "INACTIVE", "ACTIVE"),
			"sourceVerified": true, "etag": actual["etag"], "write": result, "check": check, "transportVerified": verified, "occupancy": occ,
			"note": condStr(inactive, "Inactive draft saved; activation is a separate tool call.", "Active SAP source has changed."),
		}
		attachReadbackFields(out, actual, actualLines, normalized)
		if inactive && actAfterF != nil && actAfterF.v != nil {
			setNonEmpty(out, "readbackActiveEtag", str(actAfterF.v, "etag"))
			if aLines := lines(actAfterF.v); len(aLines) > 0 {
				out["readbackActiveLines"] = aLines
			}
		}
		setIf(out, shellWrite != nil, "shellWrite", shellWrite)
		setIf(out, bridgeUsed, "classPartBridgeUsed", true)
		if len(writtenClassParts) > 0 {
			out["classParts"], out["writtenClassParts"] = writtenClassParts, writtenClassPartOrder
		}
		return out, nil
	})
}
func attachReadbackFields(out, actual Object, actualLines []string, normalized bool) {
	setIf(out, len(actualLines) > 0, "readbackLines", actualLines)
	if locals, ok := actual["locals"].(Object); ok && locals != nil {
		out["readbackLocals"] = locals
	}
	setIf(out, normalized, "normalizedReadback", true)
}
func attachToolErrorDetails(err error, extra Object) {
	var te *ToolError
	if len(extra) == 0 || !errors.As(err, &te) || te == nil {
		return
	}
	if te.Details == nil {
		te.Details = Object{}
	}
	for k, v := range extra {
		te.Details[k] = v
	}
}

func (w *Workflow) recoverClassMainPutError(ctx context.Context, path string, p *plan, in Input, body Object, putErr error, skipReason string, phase *string, writeOut, shellWriteOut *any, failedClassPart *string, bridgeUsed *bool, writtenPartSet map[string]bool, recordWrittenPart func(string, Object)) (any, error) {
	if p.target.Type != "CLASS" || len(p.classPartOrder) == 0 {
		return nil, putErr
	}
	writeParts := func(parts []string, handleErr func(pn string, err error) (stop, ignore bool)) (bool, error) {
		*phase = "write_class_part"
		for _, pn := range parts {
			partOut, partErr := w.writeSourceClassPart(ctx, p.target, p.transport, pn, p.classParts[pn])
			if partErr != nil {
				if handleErr != nil {
					if stop, ignore := handleErr(pn, partErr); stop {
						return true, nil
					} else if ignore {
						continue
					}
				}
				*failedClassPart = pn
				return false, partErr
			}
			recordWrittenPart(pn, partOut)
		}
		return false, nil
	}
	bufferOK := syntaxOK(p.syntax) && str(p.syntax, "checkedSource") == "BUFFER"
	if p.target.Method == "" && p.target.Section == "" && (p.current == nil || p.reusedShell) && isClassActivationRejection(putErr) && !IsEmptyClassShell(p.target.Name, p.lines) && bufferOK {
		preMain := preMainClassParts(p.classPartOrder)
		if len(preMain) == 0 {
			return nil, putErr
		}
		shellReady := false
		if existing, err := w.API.Source(ctx, p.target, ""); p.current == nil && sapObjectAbsent(err) {
			if _, _, shellErr := w.createEmptyShell(ctx, path, p, in, classShellLines(p.target.Name), append([]string{"DEFINITION_CREATED"}, activeWriteStatuses...), "create_class_shell", "class_shell_readback", "class shell", false, phase, writeOut, shellWriteOut); shellErr != nil {
				return nil, shellErr
			}
			shellReady = true
		} else if err == nil && IsEmptyClassShell(p.target.Name, lines(existing)) {
			shellReady = true
		}
		if !shellReady {
			return nil, putErr
		}
		if _, err := writeParts(preMain, func(pn string, err error) (bool, bool) {
			return false, pn == "locals_imp" && isClassActivationRejection(err)
		}); err != nil {
			return nil, err
		}
		*phase = "write"
		freshShell, err := w.API.Source(ctx, p.target, "")
		if err != nil {
			return nil, err
		}
		if !IsEmptyClassShell(p.target.Name, lines(freshShell)) {
			return nil, problem("STALE_SOURCE", "Class shell changed unexpectedly before full MAIN write", Object{"currentEtag": freshShell["etag"]})
		}
		fullMainBody := cloneObject(body)
		delete(fullMainBody, "packageName")
		return w.API.Request(ctx, "PUT", path, fullMainBody, map[string]string{"If-Match": str(freshShell, "etag")}, true)
	}
	if p.current == nil || p.reusedShell {
		return nil, putErr
	}
	origMainETag, origMainLines := str(p.current, "etag"), lines(p.current)
	retryMainAfterParts := func(targetPhase, reason string) (any, error) {
		*phase = targetPhase
		freshMain, err := w.API.Source(ctx, p.target, "")
		if err != nil {
			return nil, err
		}
		if !slices.Equal(lines(freshMain), origMainLines) {
			return nil, staleETag(origMainETag, str(freshMain, "etag"), Object{"reason": reason})
		}
		return w.API.Request(ctx, "PUT", path, body, map[string]string{"If-Match": str(freshMain, "etag")}, true)
	}
	recheckAndBufferCheck := func(parts map[string][]string) (bool, bool) {
		recheck, err := w.API.Source(ctx, p.target, "")
		if err != nil || !slices.Equal(lines(recheck), origMainLines) {
			return false, false
		}
		oldMainText := linesToText(origMainLines)
		recheckETag := cmp.Or(str(recheck, "etag"), origMainETag)
		chk, err := w.checkSourceWithETag(ctx, p.target, &oldMainText, parts, recheckETag)
		return true, err == nil && syntaxOK(chk) && str(chk, "checkedSource") == "BUFFER"
	}
	if refParts, isConflict := detectClassPartActivationConflict(putErr, p.classPartOrder); isConflict {
		var origMainVerified, bridgeAttempted bool
		var bridgeErrorMsg string
		canBridgeCCAU := isAutoBridgeAllowedSkipReason(skipReason) && len(refParts) == 1 && refParts[0] == "testclasses" && bufferOK
		if allReferencedPartsPending(refParts, p.classPartOrder) {
			var bufOK bool
			if origMainVerified, bufOK = recheckAndBufferCheck(mergeSyntaxCheckClassParts(in.SyntaxClassParts, p.classParts)); bufOK {
				stopped, err := writeParts(p.classPartOrder, func(pn string, err error) (bool, bool) {
					return pn == "testclasses" && isClassActivationRejection(err) && canBridgeCCAU, false
				})
				if err != nil {
					return nil, err
				}
				if !stopped {
					if res, err := retryMainAfterParts("write", "main_drifted_after_class_part_write"); err == nil {
						return res, nil
					} else if !isClassActivationRejection(err) {
						return nil, err
					}
				}
			}
		}
		if origMainVerified && canBridgeCCAU && slices.Contains(p.classPartOrder, "testclasses") && !writtenPartSet["testclasses"] {
			if origCCAU, err := w.readClassBlock(ctx, p.target, classBlock{Part: "testclasses"}); err == nil && origCCAU != nil {
				originalCCAULines, originalCCAUETag := slices.Clone(lines(origCCAU)), str(origCCAU, "etag")
				preflightETag := str(p.classPartsBefore["testclasses"], "etag")
				if (preflightETag == "" || strings.EqualFold(preflightETag, originalCCAUETag)) && classPartHasABAPCode(originalCCAULines) {
					bridgeAttempted, *phase = true, "bridge_clear_testclasses"
					if _, stubErr := w.writeSourceClassPartWithETag(ctx, p.target, p.transport, "testclasses", classTestClassesBridgeStub, originalCCAUETag); stubErr != nil {
						if !isClassActivationRejection(stubErr) {
							*failedClassPart = "testclasses"
							return nil, stubErr
						}
						bridgeErrorMsg = stubErr.Error()
					} else if putWrite, mainErr := retryMainAfterParts("bridge_write_main", "main_drifted_after_bridge_stub"); mainErr != nil {
						return nil, w.rollbackCCAUBridge(ctx, p, originalCCAULines, refParts, skipReason, mainErr)
					} else {
						*bridgeUsed = true
						return putWrite, nil
					}
				}
			}
		}
		extra := Object{
			"classPartDeadlock": true, "referencedClassParts": refParts, "pendingClassParts": p.classPartOrder,
			"hint": fmt.Sprintf("CLASS %s MAIN and class-pool parts (%s) have a mutual activation deadlock; atomic /blocks was skipped (%s). Split structural method add/remove via sap_create_class_component/sap_delete_class_component or separate commits.", p.target.Name, strings.Join(refParts, ", "), skipReason),
		}
		setNonEmpty(extra, "atomicBlocksSkippedReason", skipReason)
		setIf(extra, bridgeAttempted, "bridgeAttempted", true)
		setNonEmpty(extra, "bridgeError", bridgeErrorMsg)
		attachToolErrorDetails(putErr, extra)
		if bridgeAttempted && bridgeErrorMsg != "" {
			var te *ToolError
			if errors.As(putErr, &te) && te != nil {
				te.Message = fmt.Sprintf(
					"%s; automatic CCAU bridge (clear testclasses) was also rejected by SAP (%s): both CLASS %s MAIN and CCAU have syntax errors in SAP, so a single REST PUT cannot activate either part — activate MAIN + CCAU together in SE24",
					te.Message, bridgeErrorMsg, p.target.Name,
				)
			}
		}
		return nil, putErr
	}
	if isClassActivationRejection(putErr) {
		if preMain := preMainClassParts(p.classPartOrder); len(preMain) > 0 {
			preMainMap := make(map[string][]string, len(preMain))
			for _, pn := range preMain {
				preMainMap[pn] = p.classParts[pn]
			}
			if _, bufOK := recheckAndBufferCheck(preMainMap); bufOK {
				if _, err := writeParts(preMain, nil); err != nil {
					return nil, err
				}
				return retryMainAfterParts("write", "main_drifted_after_class_part_write")
			}
		}
	}
	return nil, putErr
}

func (w *Workflow) rollbackCCAUBridge(ctx context.Context, p *plan, originalCCAULines, refParts []string, skipReason string, mainErr error) error {
	rollbackCtx := ctx
	if rollbackCtx.Err() != nil {
		var cancel context.CancelFunc
		rollbackCtx, cancel = context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
	}
	rbOut, rbErr := w.writeSourceClassPart(rollbackCtx, p.target, p.transport, "testclasses", originalCCAULines)
	bridgeRollback := Object{"attempted": true, "part": "testclasses", "status": "RESTORED", "restored": true}
	if rbErr == nil {
		bridgeRollback["etag"] = rbOut["etag"]
	} else {
		bridgeRollback["status"], bridgeRollback["restored"], bridgeRollback["error"] = "FAILED", false, rbErr.Error()
	}
	details := Object{"classPartDeadlock": true, "referencedClassParts": refParts, "pendingClassParts": p.classPartOrder, "bridgeUsed": true, "bridgeRollback": bridgeRollback}
	setNonEmpty(details, "atomicBlocksSkippedReason", skipReason)
	var te *ToolError
	if errors.As(mainErr, &te) && te != nil {
		attachToolErrorDetails(mainErr, details)
		return mainErr
	}
	details["atomicBlocksSkippedReason"] = skipReason
	return problem("BRIDGE_MAIN_WRITE_FAILED", fmt.Sprintf("CLASS %s MAIN write failed during testclasses bridge: %v", p.target.Name, mainErr), details)
}

func (w *Workflow) verifyMembership(ctx context.Context, transport selectedTransport, occupancy Object, t Target) (bool, error) {
	v, _, err := w.verifyMembershipWithTasksAndOccupancy(ctx, transport, occupancy, t, nil, nil)
	return v, err
}
func (w *Workflow) verifyMembershipWithTasksAndOccupancy(ctx context.Context, transport selectedTransport, occupancy Object, t Target, prefetchedTasks []string, prefetchedTasksErr error) (bool, Object, error) {
	return w.verifyMembershipKeys(ctx, transport, occupancy, t, classBlock{Method: t.Method, Section: t.Section}.ctsKeys(), false, "", prefetchedTasks, prefetchedTasksErr)
}
func (w *Workflow) verifyMembershipKeys(ctx context.Context, transport selectedTransport, occupancy Object, t Target, keys []string, allowTargetCover bool, targetSuffix string, prefetchedTasks []string, prefetchedTasksErr error) (bool, Object, error) {
	if transport.number == "" {
		return str(occupancy, "packageName") == "$TMP", occupancy, nil
	}
	check := func(occ Object, eligible []string) bool {
		if len(keys) == 0 {
			return w.hasMembership(occ, transport.parent, transport.task, eligible, func(part any) bool { return ctsPartCoversTarget(t, part) })
		}
		return !slices.ContainsFunc(keys, func(key string) bool {
			return !w.hasMembership(occ, transport.parent, transport.task, eligible, func(part any) bool {
				return ctsPartKey(part) == key || (allowTargetCover && ctsPartCoversTarget(t, part)) || (!allowTargetCover && part == nil)
			})
		})
	}
	tasks, tasksErr := prefetchedTasks, prefetchedTasksErr
	if tasks == nil && tasksErr == nil {
		tasks, tasksErr = w.eligibleTasks(ctx, transport.parent)
	}
	if tasksErr == nil && check(occupancy, tasks) {
		return true, occupancy, nil
	}
	if len(prefetchedTasks) > 0 {
		w.cache.InvalidateCTS(transport.parent)
		if freshTasks, freshErr := w.eligibleTasksUncached(ctx, transport.parent); freshErr == nil {
			if tasks, tasksErr = freshTasks, nil; check(occupancy, tasks) {
				return true, occupancy, nil
			}
		} else {
			tasksErr = freshErr
		}
	}
	var occErr error
	if err := w.retryCTSReadback(ctx, t, transport.parent, true, true, &occupancy, &occErr, &tasks, &tasksErr, func() bool {
		return occErr == nil && tasksErr == nil && check(occupancy, tasks)
	}); err != nil {
		return false, occupancy, err
	}
	if occErr == nil && tasksErr == nil && check(occupancy, tasks) {
		return true, occupancy, nil
	}
	if err := cmp.Or(tasksErr, occErr); err != nil {
		return false, occupancy, err
	}
	detail := fmt.Sprintf("Expected modifiable CTS entry in request %s%s for %s %s%s; observed %d occupancy entries.", transport.parent, condStr(transport.task != "", fmt.Sprintf(" (task %s)", transport.task), ""), t.Type, t.Name, targetSuffix, len(list(occupancy, "entries")))
	return false, occupancy, problem("TRANSPORT_READBACK_MISMATCH", "Source operation completed but expected transport membership is not confirmed", Object{"occupancy": occupancy, "expectedTransport": transport.parent, "expectedTask": transport.task, "detail": detail})
}
func (w *Workflow) hasMembership(occupancy Object, parent, task string, eligible []string, covers func(any) bool) bool {
	parent, task, curUser := upperTrim(parent), upperTrim(task), upperTrim(w.API.Config.User)
	if !boolean(occupancy, "supported") || parent == "" {
		return false
	}
	return slices.ContainsFunc(list(occupancy, "entries"), func(item any) bool {
		e, ok := item.(Object)
		if !ok || upperTrim(str(e, "trkorr")) != parent || !boolean(e, "modifiable") || upperTrim(str(e, "owner")) != curUser || !covers(e["part"]) {
			return false
		}
		rt := upperTrim(str(e, "task"))
		return (task == "" && (rt == "" || slices.Contains(eligible, rt))) || (task != "" && rt == task && slices.Contains(eligible, rt))
	})
}

func (w *Workflow) CreateTransport(ctx context.Context, in Input) (any, error) {
	return w.serialize(ctx, func() (any, error) {
		body := Object{"text": in.Text}
		setNonEmpty(body, "packageName", in.PackageName)
		created := mustObj("create_transport", nil)(w.API.validated(ctx, "POST", "/api/ide/transports", body, nil, true, transportResponse))
		w.cache.InvalidateCTS()
		header := mustObj("transport_readback", nil)(w.transportUncached(ctx, str(created, "trkorr")))
		failPIf(str(header, "status") != "D" || str(header, "strkorr") != "", "transport_readback", nil, "TRANSPORT_NOT_CONFIRMED", "Created request did not pass header readback", Object{"header": header})
		return Object{"header": header, "note": "Request created. REST does not return its initial task; inspect the request/task inventory before recording objects."}, nil
	})
}
func (w *Workflow) RecordObject(ctx context.Context, in Input) (any, error) {
	return w.serialize(ctx, func() (any, error) {
		t := must(w.normalizeWritable(in.Target))
		lo, pt := w.parallelPreflight(ctx, t, in.Transport, true)
		selected := must(w.selectTransportPrefetched(ctx, in.Transport, must(lo.validate()).Occupancy, true, allowFirstTask, classEdit{}, pt))
		mustAny("record_object", nil)(w.API.Request(ctx, "POST", "/api/ide/transports/"+url.PathEscape(selected.number)+"/objects", Object{"type": t.Type, "name": t.Name}, nil, true))
		w.cache.InvalidateCTS(selected.number, selected.parent)
		ctsRB := w.parallelCTSReadback(ctx, t, selected, true, true)
		abortP("transport_readback", nil, ctsRB.occErr)
		_, _, err := w.verifyMembershipWithTasksAndOccupancy(ctx, selected, ctsRB.occ, t, ctsRB.tasks, ctsRB.tasksErr)
		abortP("transport_readback", nil, err)
		return Object{"recorded": true, "occupancy": ctsRB.occ}, nil
	})
}
func (w *Workflow) Activate(ctx context.Context, in Input) (any, error) {
	return w.serialize(ctx, func() (any, error) {
		t := must(w.normalizeWritable(in.Target))
		failIf(t.Method != "" || t.Section != "" || in.ExpectedETag == "new", "INVALID_TARGET", "Activate a whole existing object with its current ETag")
		failIf(!etagPattern.MatchString(in.ExpectedETag), "INVALID_ETAG", "Use the exact quoted ETag returned by sap_read_source, or new for explicit creation")
		var steps []func()
		befF := goFetch(&steps, func() (Object, error) { return w.readExpected(ctx, in) })
		lo, pt := w.parallelPreflight(ctx, t, in.Transport, false, steps...)
		abortIf(cmp.Or(befF.err, validateActivationSource(t, befF.v, false)))
		transport := must(w.selectTransportPrefetched(ctx, in.Transport, must(lo.validate()).Occupancy, true, skipWorkbenchCheck, classEdit{}, pt))
		result, _ := mustAny("activate", nil)(w.API.Request(ctx, "POST", "/api/ide/activate/"+t.Type+"/"+url.PathEscape(t.Name), nil, ddicReqHeaders("", transport.number), true)).(Object)
		w.cache.InvalidateObject(w.API.Config.System, t)
		failPIf(!strings.EqualFold(str(result, "name"), t.Name), "activate", nil, "INVALID_RESPONSE", "Activation response does not identify the requested object")
		abortP("activate", nil, checkActivation(result))
		state := condStr(t.Type == "FUNCTION", "ACTIVE", "")
		var rbSteps []func()
		actF := goFetch(&rbSteps, func() (Object, error) { return w.API.Source(ctx, t, state) })
		chkF := goFetch(&rbSteps, func() (Object, error) { return w.CheckSource(ctx, t, nil) })
		runParallel(rbSteps...)
		abortP("active_readback", nil, cmp.Or(actF.err, validateActivationSource(t, actF.v, true)))
		sourceVerified := state == "ACTIVE" || str(result, "status") == "ALREADY_ACTIVE"
		failPIf(sourceVerified && (!slices.Equal(lines(befF.v), lines(actF.v)) || str(befF.v, "etag") != str(actF.v, "etag")), "active_readback", nil, "READBACK_MISMATCH", "Active source differs from the source selected for activation")
		abortP("repository_check", nil, chkF.err)
		failPIf(!syntaxOK(chkF.v) || str(chkF.v, "checkedSource") != "REPOSITORY" || !strings.EqualFold(str(chkF.v, "program"), t.Name), "repository_check", nil, "POST_ACTIVATION_CHECK_FAILED", "SAP did not confirm a successful repository syntax check for the activated object", Object{"check": chkF.v})
		note := "ETag was checked before activation. Backend activation is not an atomic compare-and-swap." + condStr(!sourceVerified, " The backend exposes only the active source for this type, so the selected draft was unavailable for comparison.", "")
		return Object{"activated": true, "activation": result, "sourceVerified": sourceVerified, "activeReadbackVerified": true, "etag": actF.v["etag"], "check": chkF.v, "note": note}, nil
	})
}

func validateActivationSource(t Target, source Object, activeOnly bool) error {
	if source == nil || !strings.EqualFold(str(source, "name"), t.Name) || str(source, "type") != t.Type || !etagPattern.MatchString(str(source, "etag")) {
		return problem("INVALID_RESPONSE", "Source response does not identify the requested activation target and its ETag")
	}
	if t.Type == "FUNCTION" {
		if st := str(obj(source, "function"), "state"); st != "ACTIVE" && (activeOnly || st != "INACTIVE") {
			return problem("INVALID_RESPONSE", "Function source response did not confirm the requested version state")
		}
	} else if !strings.EqualFold(str(source, "etag"), sourceETag(lines(source))) {
		return problem("INVALID_RESPONSE", "Source response ETag does not match the returned source")
	}
	return nil
}
func checkActivation(raw any) error {
	if err := validateResponse(raw, activationResponse); err != nil {
		return err
	}
	if act := raw.(Object); !slices.Contains([]string{"ACTIVATED", "ALREADY_ACTIVE"}, str(act, "status")) || len(list(act, "errors")) > 0 {
		return problem("ACTIVATION_FAILED", "SAP did not confirm activation", Object{"activation": act})
	}
	return nil
}
func sourceReadbackMatches(t Target, expected, actual []string) (bool, bool) {
	if slices.Equal(expected, actual) {
		return true, false
	}
	if t.Method != "" || t.Section != "" {
		return false, false
	}
	if t.Type == "INTERFACE" {
		ok := interfaceReadbackMatches(expected, actual)
		return ok, ok
	}
	if t.Type != "CLASS" {
		return false, false
	}
	expectedText, actualText := abap.SourceText(expected), abap.SourceText(actual)
	ok := abap.AlignClassSourceForCompare(actualText, expectedText) == expectedText || abap.ClassReadbackEquivalent(t.Name, expected, actual)
	return ok, ok
}
func trimTrailingSourceWhitespace(src []string) []string {
	out := make([]string, len(src))
	for i, line := range src {
		out[i] = strings.TrimRight(line, " \t")
	}
	for len(out) > 0 && out[len(out)-1] == "" {
		out = out[:len(out)-1]
	}
	return out
}
func canonicalABAPStatementTokens(src []string) (tokens []string) {
	for _, line := range src {
		for _, field := range strings.Fields(line) {
			if trimmed := strings.TrimRight(field, "."); trimmed != "" {
				tokens = append(tokens, strings.ToUpper(trimmed))
			}
			for range len(field) - len(strings.TrimRight(field, ".")) {
				tokens = append(tokens, ".")
			}
		}
	}
	return
}
func trimBoundaryBlankLines(src []string) []string {
	s, e := 0, len(src)
	for ; s < e && src[s] == ""; s++ {
	}
	for ; e > s && src[e-1] == ""; e-- {
	}
	return src[s:e]
}
func interfaceShellLines(name string) []string {
	return []string{"INTERFACE " + strings.ToLower(name) + " PUBLIC.", "ENDINTERFACE."}
}
func IsEmptyInterfaceShell(name string, src []string) bool {
	return interfaceReadbackMatches(interfaceShellLines(name), src)
}
func classShellLines(name string) []string {
	l := lowerTrim(name)
	return []string{"CLASS " + l + " DEFINITION PUBLIC CREATE PUBLIC.", "ENDCLASS.", "CLASS " + l + " IMPLEMENTATION.", "ENDCLASS."}
}
func IsEmptyClassShell(name string, src []string) bool {
	norm, u := trimBoundaryBlankLines(trimTrailingSourceWhitespace(src)), upperTrim(name)
	if len(norm) == 0 || len(norm) > 6 || u == "" {
		return false
	}
	joined := strings.Join(strings.Fields(strings.ToUpper(strings.Join(norm, " "))), " ")
	return slices.ContainsFunc([]string{"PUBLIC", "PUBLIC CREATE PUBLIC", "PUBLIC FINAL CREATE PUBLIC"}, func(decl string) bool {
		return joined == fmt.Sprintf("CLASS %s DEFINITION %s. ENDCLASS. CLASS %s IMPLEMENTATION. ENDCLASS.", u, decl, u)
	})
}
func findInterfaceEnvelope(src []string) (int, int, int, bool) {
	hdrStart, hdrEnd, footerIdx := -1, -1, -1
	for i, line := range src {
		if code := strings.TrimSpace(stripABAPComments(line)); code != "" {
			if toks := canonicalABAPStatementTokens([]string{code}); len(toks) >= 2 && toks[0] == "INTERFACE" {
				hdrStart = i
				for j := i; j < len(src); j++ {
					if strings.HasSuffix(strings.TrimSpace(stripABAPComments(src[j])), ".") {
						hdrEnd = j
						break
					}
				}
				break
			}
		}
	}
	if hdrStart < 0 || hdrEnd < 0 {
		return 0, 0, 0, false
	}
	for i := len(src) - 1; i > hdrEnd; i-- {
		if code := strings.TrimSpace(stripABAPComments(src[i])); code != "" {
			if toks := canonicalABAPStatementTokens([]string{code}); len(toks) == 2 && toks[0] == "ENDINTERFACE" && toks[1] == "." {
				footerIdx = i
				break
			}
		}
	}
	return hdrStart, hdrEnd, footerIdx, footerIdx >= 0
}
func interfaceReadbackMatches(expected, actual []string) bool {
	normExp, normAct := trimTrailingSourceWhitespace(expected), trimTrailingSourceWhitespace(actual)
	if slices.Equal(normExp, normAct) {
		return true
	}
	eS, eE, eF, eOK := findInterfaceEnvelope(normExp)
	aS, aE, aF, aOK := findInterfaceEnvelope(normAct)
	return eOK && aOK && slices.Equal(trimBoundaryBlankLines(normExp[:eS]), trimBoundaryBlankLines(normAct[:aS])) &&
		slices.Equal(trimBoundaryBlankLines(normExp[eF+1:]), trimBoundaryBlankLines(normAct[aF+1:])) &&
		slices.Equal(canonicalABAPStatementTokens(normExp[eS:eE+1]), canonicalABAPStatementTokens(normAct[aS:aE+1])) &&
		slices.Equal(canonicalABAPStatementTokens([]string{normExp[eF]}), canonicalABAPStatementTokens([]string{normAct[aF]})) &&
		slices.Equal(trimBoundaryBlankLines(normExp[eE+1:eF]), trimBoundaryBlankLines(normAct[aE+1:aF]))
}
func stripABAPComments(line string) string {
	if strings.HasPrefix(line, "*") {
		return ""
	}
	var quote byte
	for i := 0; i < len(line); i++ {
		if ch := line[i]; quote != 0 {
			if ch == quote {
				if i+1 < len(line) && line[i+1] == quote {
					i++
				} else {
					quote = 0
				}
			}
		} else if ch == '\'' || ch == '`' {
			quote = ch
		} else if ch == '"' {
			return line[:i]
		}
	}
	return line
}
func compactReadbackDiff(expected, actual []string) string {
	diff, err := difflib.GetUnifiedDiffString(difflib.UnifiedDiff{A: withNewlines(expected), B: withNewlines(actual), FromFile: "expected", ToFile: "actual", Context: 2})
	if err != nil || strings.TrimSpace(diff) == "" {
		return ""
	}
	dLines := strings.Split(strings.TrimSuffix(diff, "\n"), "\n")
	truncated := len(dLines) > maxCompactDiffLines
	if truncated {
		dLines = dLines[:maxCompactDiffLines]
	}
	out := strings.Join(dLines, "\n")
	if runes := []rune(out); len(runes) > maxCompactDiffRunes {
		return string(runes[:maxCompactDiffRunes-1]) + "…"
	}
	return out + condStr(truncated, "\n… (truncated)", "")
}
func (w *Workflow) readbackMismatchDetails(writeResult, actualEtag any, expected, actual []string) Object {
	firstDiff, limit := 0, min(len(expected), len(actual))
	for i := range limit {
		if expected[i] != actual[i] {
			firstDiff = i + 1
			break
		}
	}
	if firstDiff == 0 && len(expected) != len(actual) {
		firstDiff = limit + 1
	}
	diff := compactReadbackDiff(expected, actual)
	if w != nil && w.API != nil && diff != "" {
		diff = w.API.sanitize(diff)
	}
	out := Object{
		"write": writeResult, "actualEtag": actualEtag, "expectedLines": len(expected), "actualLines": len(actual), "firstDiffLine": firstDiff,
		"detail": fmt.Sprintf("Readback differs at line %d (expected %d lines, actual %d lines).", firstDiff, len(expected), len(actual)),
	}
	setNonEmpty(out, "diff", diff)
	return out
}
