package sap

import (
	"cmp"
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"sync/atomic"
	"unicode"
)

const (
	transportTasksEndpointTemplate = "/api/ide/transports/{request}/tasks"
	transportTasksUnsupportedMsg   = "SAP IDE REST backend does not support POST /api/ide/transports/{request}/tasks; update sap-mcp or create the task in SAP (SE09/SE10)"
	defaultSupportProbeTransport   = "DEVK000000"
)

var (
	workbenchNumber       = regexp.MustCompile(`^[A-Z0-9]{1,20}$`)
	workbenchUser         = regexp.MustCompile(`^[A-Z0-9_.@/-]{1,40}$`)
	repositoryType        = regexp.MustCompile(`^[A-Z0-9]{4}$`)
	packageTransportLayer = regexp.MustCompile(`^[A-Z0-9_]{1,4}$`)
	readPackageResponse   = staticSchema(objS("name=TDEVC,rows:a", Object{"rows": arraySchema(objS("DEVCLASS:s1,PARENTCL:s,PDEVCLASS:s"))}))
	createPackageResponse = staticSchema(objS("packageName:s1,status=PACKAGE_CREATED"))
	bridgeStatusSchema    = staticSchema(objS("group:s1,installed:as,missing:a,capabilities:s", Object{"missing": arraySchema(objS("name:s1,purpose:s")), "capabilities": Object{"type": "object", "additionalProperties": bType}}))
	bridgeInstallResponse = staticSchema(objS("group:s1,installed:as,missing:a,capabilities:s,created:as,groupCreated:b", Object{"capabilities": Object{"type": "object", "additionalProperties": bType}}))
)

func packageKey(name string) string {
	if name = upperTrim(name); len(name) <= 30 && packageNamePattern.MatchString(name) {
		return name
	}
	return ""
}
func (w *Workflow) WorkbenchTasks(ctx context.Context, number string) (Object, error) {
	return w.workbenchTasks(ctx, number, false)
}
func (w *Workflow) workbenchTasks(ctx context.Context, number string, bypassCache bool) (Object, error) {
	return runChecked(func() (Object, error) {
		number, user := strings.ToUpper(number), strings.ToUpper(w.API.Config.User)
		failIf(!workbenchNumber.MatchString(number) || !workbenchUser.MatchString(user), "INVALID_ARGUMENTS", "A valid transport and SAP user are required")
		if !bypassCache {
			if cached, ok := w.cache.getWorkbenchTasks(w.API.Config.System, user, number); ok {
				return cached, nil
			}
			return w.cache.doWorkbenchTasks(w.API.Config.System, user, number, func() (Object, error) {
				if cached, ok := w.cache.getWorkbenchTasks(w.API.Config.System, user, number); ok {
					return cached, nil
				}
				return w.workbenchTasks(ctx, number, true)
			})
		}
		data := must(w.API.tableQuery(ctx, "E070", "TRKORR,TRFUNCTION,TRSTATUS,STRKORR,AS4USER", "TRKORR = '"+number+"' OR ( STRKORR = '"+number+"' AND AS4USER = '"+user+"' )", 100, nil))
		rows, rowsOK := data["rows"].([]any)
		failIf(!rowsOK || str(data, "name") != "E070" || len(rows) >= 100 || boolean(data, "truncated"), "INCOMPLETE_CTS_HEADERS", "Could not verify complete CTS headers")
		seen, tasks := map[string]bool{}, []string{}
		var parentOwner, parentKind, parentStatus string
		for _, item := range rows {
			row, rowOK := item.(Object)
			id, owner, kind, status := strings.TrimSpace(str(row, "TRKORR")), strings.TrimSpace(str(row, "AS4USER")), str(row, "TRFUNCTION"), str(row, "TRSTATUS")
			parent, hasParent := row["STRKORR"].(string)
			failIf(!rowOK || !hasParent || !workbenchNumber.MatchString(id) || !workbenchUser.MatchString(owner) || len(kind) != 1 || len(status) != 1 || seen[id], "INVALID_RESPONSE", "Unexpected CTS header")
			seen[id], parent = true, strings.TrimSpace(parent)
			if id == number {
				failIf(parent != "" || kind != "K" || status != "D", "WORKBENCH_REQUEST_REQUIRED", "Choose a modifiable Workbench request")
				parentOwner, parentKind, parentStatus = strings.ToUpper(owner), kind, status
				continue
			}
			failIf(parent != number || owner != user, "INVALID_RESPONSE", "CTS header does not belong to the selected user and request")
			w.rememberTaskParent(id, number)
			if status == "D" && (kind == "S" || kind == "R" || kind == "X") {
				tasks = append(tasks, id)
			}
		}
		failIf(!seen[number], "WORKBENCH_REQUEST_REQUIRED", "Could not confirm the selected CTS parent")
		res := Object{"transport": number, "user": user, "tasks": tasks}
		setNonEmpty(res, "owner", parentOwner)
		setNonEmpty(res, "type", parentKind)
		setNonEmpty(res, "status", parentStatus)
		w.cache.setWorkbenchTasks(w.API.Config.System, user, number, res)
		return cloneWorkbenchTasksObject(res), nil
	})
}
func unsupportedEndpointError(method, path, message string, status int) *ToolError {
	d := Object{"method": method, "path": path, "mutationMayHaveOccurred": false}
	setIf(d, status > 0, "status", status)
	return &ToolError{Code: "OPERATION_UNSUPPORTED", Message: message, Details: d, preWriteRejected: true}
}
func mapUnsupportedTransportEndpointError(err error, method, path, message string) error {
	var te *ToolError
	if errors.As(err, &te) {
		if st, _ := te.Details["status"].(int); (st == http.StatusNotFound && !te.objectAbsent) || st == http.StatusMethodNotAllowed || st == http.StatusNotImplemented {
			return unsupportedEndpointError(method, path, message, st)
		}
	}
	return err
}
func (w *Workflow) CheckOperationSupport(ctx context.Context, operation, transport string) error {
	if w == nil || w.API == nil || operation != "sap_create_transport_task" {
		return nil
	}
	if err := notCancelled(ctx); err != nil {
		return err
	}
	tr := upperTrim(transport)
	if !workbenchNumber.MatchString(tr) {
		tr = defaultSupportProbeTransport
	}
	path := "/api/ide/transports/" + url.PathEscape(tr) + "/tasks"
	state, st, err := w.probeEndpointSupport(ctx, http.MethodPost, transportTasksEndpointTemplate, path)
	if err == nil && state == endpointSupportNo {
		return unsupportedEndpointError(http.MethodPost, path, transportTasksUnsupportedMsg, st)
	}
	return err
}
func (w *Workflow) CreateTransportTask(ctx context.Context, in Input) (any, error) {
	return w.serialize(ctx, func() (any, error) {
		number, user := upperTrim(in.Transport), strings.ToUpper(w.API.Config.User)
		failIf(!workbenchNumber.MatchString(number) || !workbenchUser.MatchString(user), "INVALID_ARGUMENTS", "A valid Workbench transport request and SAP user are required")
		if existingTasks, _ := must(w.WorkbenchTasks(ctx, number))["tasks"].([]string); len(existingTasks) > 0 {
			w.rememberTaskParent(existingTasks[0], number)
			return Object{"transport": number, "task": existingTasks[0], "type": "S", "user": user, "created": false, "header": Object{"requestId": number, "taskId": existingTasks[0], "created": false}, "tasks": existingTasks}, nil
		}
		raw, err := w.API.Request(ctx, http.MethodPost, "/api/ide/transports/"+url.PathEscape(number)+"/tasks", nil, nil, true)
		if err != nil {
			mapped := mapUnsupportedTransportEndpointError(err, http.MethodPost, "/api/ide/transports/"+number+"/tasks", transportTasksUnsupportedMsg)
			var te *ToolError
			if errors.As(mapped, &te) && te.Code == "OPERATION_UNSUPPORTED" {
				w.cache.setEndpointSupport(w.API.Config.BaseURL, w.API.Config.System, http.MethodPost, transportTasksEndpointTemplate, false)
			}
			abortP("create_transport_task", nil, mapped)
		}
		w.cache.setEndpointSupport(w.API.Config.BaseURL, w.API.Config.System, http.MethodPost, transportTasksEndpointTemplate, true)
		created, ok := raw.(Object)
		failPIf(!ok, "create_transport_task", nil, "INVALID_RESPONSE", "Backend response does not match the required contract")
		var taskID string
		wasCreated := true
		if ownTaskResponse.validate(created) == nil {
			taskID, wasCreated = upperTrim(str(created, "taskId")), boolean(created, "created")
			failPIf(!workbenchNumber.MatchString(taskID) || upperTrim(str(created, "requestId")) != number, "create_transport_task", nil, "TRANSPORT_NOT_CONFIRMED", "Created task response did not confirm a modifiable child task of the selected request", Object{"header": created})
		} else if transportResponse.validate(created) == nil {
			taskID = upperTrim(str(created, "trkorr"))
			failPIf(!workbenchNumber.MatchString(taskID) || str(created, "status") != "D" || upperTrim(str(created, "strkorr")) != number, "create_transport_task", nil, "TRANSPORT_NOT_CONFIRMED", "Created task response did not confirm a modifiable child task of the selected request", Object{"header": created})
		} else {
			failPIf(true, "create_transport_task", nil, "INVALID_RESPONSE", "Backend response does not match the required contract")
		}
		w.cache.InvalidateCTS(number, taskID)
		afterTasks, _ := mustObj("transport_readback", nil)(w.workbenchTasks(ctx, number, true))["tasks"].([]string)
		if !slices.Contains(afterTasks, taskID) {
			abortP("transport_readback", nil, waitRetry(ctx, w.readbackRetryDelay()))
			if retryAfter, retryErr := w.workbenchTasks(ctx, number, true); retryErr == nil {
				afterTasks, _ = retryAfter["tasks"].([]string)
			}
		}
		failPIf(!slices.Contains(afterTasks, taskID), "transport_readback", nil, "TRANSPORT_NOT_CONFIRMED", "Development task was not confirmed in E070 readback", Object{"transport": number, "task": taskID, "tasks": afterTasks})
		w.rememberTaskParent(taskID, number)
		return Object{"transport": number, "task": taskID, "type": "S", "user": user, "created": wasCreated, "header": created, "tasks": afterTasks}, nil
	})
}
func (w *Workflow) patchTransportDescription(ctx context.Context, target, text string) (Object, error) {
	if _, err := w.API.validated(ctx, http.MethodPatch, "/api/ide/transports/"+url.PathEscape(target), Object{"text": text}, nil, true, transportResponse); err != nil {
		return nil, mapUnsupportedTransportEndpointError(err, http.MethodPatch, "/api/ide/transports/"+target, "SAP IDE REST backend does not support PATCH /api/ide/transports/{trkorr}; update sap-mcp to enable renaming transports")
	}
	w.cache.InvalidateCTS(target)
	after, err := w.transportUncached(ctx, target)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(str(after, "text")) != text {
		if err := waitRetry(ctx, w.readbackRetryDelay()); err != nil {
			return nil, err
		}
		if retryAfter, retryErr := w.transportUncached(ctx, target); retryErr == nil {
			after = retryAfter
		}
	}
	if !strings.EqualFold(str(after, "trkorr"), target) || str(after, "status") != "D" || strings.TrimSpace(str(after, "text")) != text {
		return nil, problem("TRANSPORT_NOT_CONFIRMED", "Updated transport description was not confirmed in readback", Object{"transport": target, "expectedText": text, "actualText": strings.TrimSpace(str(after, "text")), "header": after})
	}
	return after, nil
}
func validateOwnedModifiableHeader(header Object, trkorr, user, parent string) error {
	d := Object{"transport": trkorr}
	setNonEmpty(d, "parentTransport", parent)
	if st := upperTrim(str(header, "status")); st != "D" {
		d["status"] = st
		return problem("TRANSPORT_NOT_MODIFIABLE", fmt.Sprintf("Transport %s has status %q; only Modifiable (D) requests and tasks can be renamed", trkorr, st), d)
	}
	if owner := upperTrim(str(header, "user")); owner == "" || owner != user {
		d["owner"], d["user"] = owner, user
		return problem("TRANSPORT_NOT_OWNED", fmt.Sprintf("Transport %s is owned by %s; only the owner (%s) can update its description", trkorr, owner, user), d)
	}
	return nil
}
func (w *Workflow) UpdateTransportDescription(ctx context.Context, in Input) (any, error) {
	return w.serialize(ctx, func() (any, error) {
		number, user, newText := upperTrim(in.Transport), upperTrim(w.API.Config.User), strings.TrimSpace(in.Text)
		failIf(!workbenchNumber.MatchString(number) || !workbenchUser.MatchString(user), "INVALID_ARGUMENTS", "A valid transport number and SAP user are required")
		failIf(newText == "" || utf16CodeUnits(newText) > 60 || strings.IndexFunc(newText, func(r rune) bool { return r < 0x20 || r == 0x7f || r == unicode.ReplacementChar }) >= 0, "INVALID_ARGUMENTS", "Transport description must be 1 to 60 non-control characters")
		header := must(w.transport(ctx, number))
		abortIf(validateOwnedModifiableHeader(header, number, user, ""))
		parent, oldText := upperTrim(str(header, "strkorr")), strings.TrimSpace(str(header, "text"))
		ownTasks, _ := must(w.WorkbenchTasks(ctx, cmp.Or(parent, number)))["tasks"].([]string)
		failIf(parent != "" && !slices.Contains(ownTasks, number), "TRANSPORT_TASK_NOT_OWNED", fmt.Sprintf("Task %s is not a modifiable Workbench task owned by %s under request %s", number, user, parent), Object{"transport": number, "parentTransport": parent, "user": user})
		var taskTargets [][2]string
		if parent == "" && in.UpdateTasks {
			for _, taskID := range ownTasks {
				taskHdr := must(w.transport(ctx, taskID))
				abortIf(validateOwnedModifiableHeader(taskHdr, taskID, user, number))
				taskTargets = append(taskTargets, [2]string{taskID, strings.TrimSpace(str(taskHdr, "text"))})
			}
		}
		phase, updatedTasks := "update_transport_description", make([]Object, 0, len(taskTargets))
		after, patchErr := w.patchTransportDescription(ctx, number, newText)
		for _, tt := range taskTargets {
			if patchErr != nil {
				break
			}
			phase = "update_transport_task_description"
			if afterTask, err := w.patchTransportDescription(ctx, tt[0], newText); err != nil {
				patchErr = err
			} else {
				updatedTasks = append(updatedTasks, Object{"trkorr": tt[0], "oldText": tt[1], "text": newText, "header": afterTask})
			}
		}
		if patchErr != nil {
			var te *ToolError
			if errors.As(patchErr, &te) && te.preWriteRejected && len(updatedTasks) == 0 {
				return nil, patchErr
			}
			abortP(phase, Object{"transport": number, "updatedTasks": updatedTasks}, patchErr)
		}
		return Object{"transport": number, "parentTransport": parent, "isTask": parent != "", "owner": user, "status": "D", "oldText": oldText, "text": newText, "header": after, "updatedTasks": updatedTasks, "descriptionVerified": true}, nil
	})
}

func (w *Workflow) transportPackageParents(ctx context.Context, rows []any) (map[string]string, bool) {
	seen, pending := map[string]bool{}, []string(nil)
	queue := func(name string) {
		if name != "" && !seen[name] {
			seen[name], pending = true, append(pending, name)
		}
	}
	for _, item := range rows {
		if row, ok := item.(map[string]any); ok {
			queue(cmp.Or(packageKey(str(row, "packageName")), packageKey(str(row, "devclass"))))
		}
	}
	parents, incomplete := map[string]string{}, false
	for level := 0; len(pending) > 0 && level < 24 && ctx.Err() == nil; level++ {
		chunks := slices.Collect(slices.Chunk(pending, 20))
		pending = nil
		results, errs := make([]map[string]string, len(chunks)), make([]error, len(chunks))
		runBounded(ctx, len(chunks), max(1, cap(w.API.slots)), func(i int) { results[i], errs[i] = w.readPackageParents(ctx, chunks[i]) })
		for i, names := range chunks {
			if errs[i] != nil {
				w.API.transportLog.Debug(ctx, "transport package parent lookup failed", "chunkSize", len(names), "err", errs[i].Error())
				incomplete = true
				continue
			}
			for child, parent := range results[i] {
				parents[child] = parent
				queue(parent)
			}
			for _, name := range names {
				if _, ok := results[i][name]; !ok && !strings.HasPrefix(name, "$") {
					incomplete = true
				}
			}
		}
	}
	return parents, incomplete || len(pending) > 0
}
func (w *Workflow) readPackageParents(ctx context.Context, names []string) (map[string]string, error) {
	return runChecked(func() (map[string]string, error) {
		conds := make([]string, len(names))
		for i, n := range names {
			conds[i] = "DEVCLASS = '" + n + "'"
		}
		payload := must(w.API.tableQuery(ctx, "TDEVC", "DEVCLASS,PARENTCL", strings.Join(conds, " OR "), len(names), nil))
		rows, okRows := payload["rows"].([]any)
		failIf(!okRows || !strings.EqualFold(str(payload, "name"), "TDEVC"), "INVALID_RESPONSE", "Expected TDEVC package hierarchy")
		res := map[string]string{}
		for _, item := range rows {
			row, ok := item.(map[string]any)
			parent, hasParent := row["PARENTCL"].(string)
			name := packageKey(str(row, "DEVCLASS"))
			failIf(!ok || !hasParent || !slices.Contains(names, name) || (strings.TrimSpace(parent) != "" && packageKey(parent) == ""), "INVALID_RESPONSE", "Unexpected package hierarchy row")
			parent = packageKey(parent)
			failIf(res[name] != "" && res[name] != parent, "INVALID_RESPONSE", "Conflicting parent packages")
			res[name] = parent
		}
		return res, nil
	})
}

type transportPackageKey struct{ kind, name string }

func normalizeTransportPackageKey(kind, name string) (transportPackageKey, bool) {
	name, kind = upperTrim(name), upperTrim(kind)
	if name == "" {
		return transportPackageKey{}, false
	}
	if kind == "FUNCTION" || kind == "FUNC" {
		return transportPackageKey{"FUNCTION", name}, true
	}
	kind = NormalizeATCObjectType(kind)
	return transportPackageKey{kind, name}, repositoryType.MatchString(kind)
}
func (w *Workflow) addTransportPackages(ctx context.Context, rows []any) bool {
	type grp struct {
		key  transportPackageKey
		rows []map[string]any
	}
	byKey, groups := map[transportPackageKey]int{}, []grp(nil)
	for _, item := range rows {
		if row, ok := item.(map[string]any); ok && str(row, "packageName") == "" && str(row, "devclass") == "" {
			if key, valid := normalizeTransportPackageKey(str(row, "type"), str(row, "name")); valid {
				if idx, ok := byKey[key]; ok {
					groups[idx].rows = append(groups[idx].rows, row)
				} else {
					byKey[key], groups = len(groups), append(groups, grp{key, []map[string]any{row}})
				}
			}
		}
	}
	var incomplete atomic.Bool
	runBounded(ctx, len(groups), max(1, cap(w.API.slots)), func(i int) {
		pkg, err := w.lookupNormalizedTransportPackage(ctx, groups[i].key)
		if err != nil {
			w.API.transportLog.Debug(ctx, "transport object package lookup failed", "kind", groups[i].key.kind, "name", groups[i].key.name, "err", err.Error())
			incomplete.Store(true)
		} else if pkg != "" {
			for _, row := range groups[i].rows {
				row["packageName"] = pkg
			}
		}
	})
	return incomplete.Load()
}
func (w *Workflow) transportObjectPackage(ctx context.Context, kind, name string) (string, error) {
	if key, valid := normalizeTransportPackageKey(kind, name); valid {
		return w.lookupNormalizedTransportPackage(ctx, key)
	}
	return "", nil
}
func (w *Workflow) lookupNormalizedTransportPackage(ctx context.Context, key transportPackageKey) (string, error) {
	if key.kind == "FUNCTION" {
		status, err := w.occupancy(ctx, Target{Type: "FUNCTION", Name: key.name})
		return str(status, "packageName"), err
	}
	params := url.Values{"q": {key.name}, "type": {key.kind}, "exact": {"true"}, "max": {"20"}}
	value, err := w.API.Request(ctx, "GET", "/api/ide/objects/search?"+params.Encode(), nil, nil, false)
	if err != nil {
		return "", err
	}
	matches, ok := value.([]any)
	if !ok {
		return "", problem("INVALID_RESPONSE", "Expected repository search results")
	}
	var pkg string
	for _, item := range matches {
		if row, ok := item.(map[string]any); ok && strings.EqualFold(str(row, "name"), key.name) && strings.EqualFold(str(row, "type"), key.kind) {
			if cand := strings.TrimSpace(str(row, "devclass")); cand != "" {
				if pkg != "" && !strings.EqualFold(pkg, cand) {
					return "", problem("INVALID_RESPONSE", "Conflicting packages for the repository object")
				}
				pkg = cand
			}
		}
	}
	return pkg, nil
}
func (w *Workflow) ReadPackage(ctx context.Context, name string) (Object, error) {
	return runChecked(func() (Object, error) {
		name = packageKey(name)
		failIf(name == "", "INVALID_ARGUMENTS", "Enter a valid SAP package name")
		data := must(w.API.tableQuery(ctx, "TDEVC", "DEVCLASS,PARENTCL,PDEVCLASS", "DEVCLASS = '"+name+"'", 2, readPackageResponse))
		rows := list(data, "rows")
		failIf(boolean(data, "truncated") || len(rows) > 1, "INVALID_RESPONSE", "Could not determine a unique SAP package")
		if len(rows) == 0 {
			return Object{"packageName": name, "exists": false}, nil
		}
		row := rows[0].(Object)
		failIf(str(row, "DEVCLASS") != name, "INVALID_RESPONSE", "Backend response does not match the required contract")
		return Object{"packageName": name, "exists": true, "parent": upperTrim(str(row, "PARENTCL")), "transportLayer": upperTrim(str(row, "PDEVCLASS"))}, nil
	})
}
func (w *Workflow) CreatePackage(ctx context.Context, in Input) (any, error) {
	return w.serialize(ctx, func() (any, error) {
		name, parent, layer, desc := packageKey(in.PackageName), packageKey(in.SuperPackage), strings.ToUpper(in.TransportLayer), strings.TrimSpace(in.Description)
		failIf(in.SuperPackage != "" && (parent == "" || parent == name || strings.IndexFunc(in.SuperPackage, unicode.IsControl) >= 0), "INVALID_ARGUMENTS", "Supply a valid superPackage distinct from the new package")
		failIf(!w.API.Config.ownsObjectName(name) || strings.IndexFunc(in.PackageName, unicode.IsControl) >= 0 || !packageTransportLayer.MatchString(layer) || desc == "" || strings.IndexFunc(desc, unicode.IsControl) >= 0, "INVALID_ARGUMENTS", "A customer package name, description and transport layer are required")
		var steps []func()
		pkgF := goFetch(&steps, func() (Object, error) { return w.ReadPackage(ctx, name) })
		reqF := goFetch(&steps, func() (Object, error) { return w.WorkbenchTasks(ctx, in.Transport) })
		runParallel(steps...)
		abortIf(pkgF.err)
		failIf(boolean(pkgF.v, "exists"), "PACKAGE_EXISTS", "The SAP package already exists", pkgF.v)
		abortIf(reqF.err)
		failIf(len(reqF.v["tasks"].([]string)) == 0, "OWN_TASK_REQUIRED", "Choose a Workbench request with a modifiable task owned by the SAP user")
		created := mustObj("create_package", nil)(w.API.validated(ctx, "POST", "/api/ide/packages", Object{"packageName": name, "shortText": desc, "transport": str(reqF.v, "transport"), "transportLayer": layer, "superPackage": parent}, nil, true, createPackageResponse))
		failPIf(str(created, "packageName") != name, "create_package", nil, "INVALID_RESPONSE", "Backend response does not match the required contract")
		actual, err := w.ReadPackage(ctx, name)
		expected := Object{"packageName": name, "exists": true, "transportLayer": layer, "parent": parent}
		vr := NewVerifiedResult("package_readback", expected, actual)
		if fail := checkReadbackObj("package_readback", expected, actual, err, "Package readback returned an empty response"); fail != nil {
			vr = *fail
		} else if !boolean(actual, "exists") || str(actual, "packageName") != name || str(actual, "transportLayer") != layer || str(actual, "parent") != parent {
			vr = NewMismatchResult("package_readback", "PACKAGE_NOT_CONFIRMED", "Created package did not match the requested layer and parent", expected, actual, actual)
		}
		if !vr.Verified() {
			return nil, vr.ToError(created)
		}
		return Object{"status": "PACKAGE_CREATED", "package": actual, "transport": str(reqF.v, "transport"), "verification": vr}, nil
	})
}
func (w *Workflow) InstallBridge(ctx context.Context, in Input) (any, error) {
	return w.serialize(ctx, func() (any, error) {
		number := upperTrim(in.Transport)
		failIf(number == "", "TRANSPORT_REQUIRED", "Supply the modifiable Workbench request/task in transport")
		failIf(!strings.EqualFold(strings.TrimSpace(in.Confirmation), "CONFIRM INSTALL BRIDGE"), "INVALID_ARGUMENTS", "Confirmation must read CONFIRM INSTALL BRIDGE")
		var steps []func()
		hdrF := goFetch(&steps, func() (Object, error) { return w.transport(ctx, number) })
		stF := goFetch(&steps, func() (Object, error) {
			return w.API.validated(ctx, "GET", "/api/ide/bridge/status", nil, nil, false, bridgeStatusSchema)
		})
		runParallel(steps...)
		abortIf(cmp.Or(w.validateModifiableTransportHeader(hdrF.v, hdrF.err), stF.err))
		if len(list(stF.v, "missing")) > 0 {
			parent, task := cmp.Or(upperTrim(str(hdrF.v, "strkorr")), number), condStr(upperTrim(str(hdrF.v, "strkorr")) != "", number, "")
			var vSteps []func()
			tF := goFetch(&vSteps, func() ([]string, error) { return w.eligibleTasks(ctx, parent) })
			oF := goFetch(&vSteps, func() (Object, error) { return w.occupancy(ctx, Target{Type: "FUNCTION_GROUP", Name: "ZMCP_BRIDGE"}) })
			runParallel(vSteps...)
			abortIf(tF.err)
			failIf((task != "" && !slices.Contains(tF.v, task)) || (task == "" && len(tF.v) == 0), "OWN_TASK_REQUIRED", "Choose a Workbench request with a modifiable task owned by the SAP user")
			abortIf(oF.err)
			failIf(!boolean(oF.v, "supported"), "UNKNOWN_CTS_STATUS", "Backend cannot establish CTS occupancy for ZMCP_BRIDGE")
			for _, raw := range list(oF.v, "entries") {
				if holder, _ := raw.(Object); boolean(holder, "modifiable") && upperTrim(str(holder, "trkorr")) != "" && upperTrim(str(holder, "trkorr")) != parent {
					abortIf(transportConflict(parent, holder, classEdit{}))
				}
			}
		}
		w.API.invalidateBridgeStatus(ctx)
		defer w.API.invalidateBridgeStatus(ctx)
		write := mustObj("install_bridge", nil)(w.API.validated(ctx, "POST", "/api/ide/bridge/install", Object{"transport": number, "confirmation": "CONFIRM INSTALL BRIDGE"}, nil, true, bridgeInstallResponse))
		failPIf(str(write, "group") != "ZMCP_BRIDGE", "install_bridge", write, "INVALID_RESPONSE", "Bridge installer returned an unexpected function group")
		created := extractStringSlice(write["created"])
		if created == nil {
			created = []string{}
		}
		after, err := w.API.validated(ctx, "GET", "/api/ide/bridge/status", nil, nil, false, bridgeStatusSchema)
		expected := Object{"group": "ZMCP_BRIDGE", "created": created}
		vr := NewVerifiedResult("bridge_readback", expected, Object{"group": str(after, "group"), "installed": extractStringSlice(after["installed"]), "missing": list(after, "missing")})
		if fail := checkReadbackObj("bridge_readback", expected, after, err, "Bridge status readback returned an empty response"); fail != nil {
			vr = *fail
		} else if str(after, "group") != "ZMCP_BRIDGE" {
			vr = NewUnverifiableResult("bridge_readback", problem("INVALID_RESPONSE", "Bridge status returned an unexpected function group"), expected)
		} else {
			installed, missing := extractStringSlice(after["installed"]), map[string]bool{}
			for _, item := range list(after, "missing") {
				if entry, _ := item.(Object); entry != nil {
					missing[strings.ToUpper(str(entry, "name"))] = true
				}
			}
			for _, name := range created {
				if !slices.ContainsFunc(installed, func(c string) bool { return strings.EqualFold(c, name) }) || missing[strings.ToUpper(name)] {
					vr = NewMismatchResult("bridge_readback", "READBACK_MISMATCH", "The bridge installer did not leave a created module installed", expected, vr.Actual, Object{"module": name, "bridge": after})
					break
				}
			}
		}
		if !vr.Verified() {
			return nil, vr.ToError(write)
		}
		groupCreated := boolean(write, "groupCreated")
		mutated := len(created) > 0 || groupCreated
		return Object{"status": condStr(mutated, "INSTALLED", "ALREADY_INSTALLED"), "mutationPerformed": mutated, "created": created, "groupCreated": groupCreated, "bridge": after, "write": write, "verification": vr}, nil
	})
}
