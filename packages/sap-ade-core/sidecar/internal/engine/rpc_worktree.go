package engine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"

	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/domain/abap"
	"sap-ade-sidecar/internal/gitworktree"
	"sap-ade-sidecar/internal/operations"
	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/sappr"
	"sap-ade-sidecar/internal/views"
)

func (e *Engine) registerWorktreeRPCs() {
	e.registerRPCMap(map[string]rpcHandler{
		"sap.context": e.rpcContext, "sap.attach": e.rpcAttach, "sap.settingsDetach": e.rpcSettingsDetach,
		"sap.transport": e.rpcTransport, "sap.transportPackages": e.rpcTransportPackages,
		"sap.refreshPackageTransport": e.rpcRefreshPackageTransport, "sap.workspacePackages": e.rpcWorkspacePackages,
		"sap.transportOptions": e.rpcTransportOptions, "sap.bindTransport": e.rpcBindTransport,
		"sap.unbindTransport": e.rpcUnbindTransport, "sap.createTransport": e.rpcCreateTransport,
		"sap.checkoutClass": e.rpcCheckoutClass,
	})
}

func (e *Engine) emitContextChanged(wsID string) {
	_ = e.notifier.UIEvent("sap.context.changed", map[string]any{"workspaceId": wsID})
}

func (e *Engine) saveBindingAndEmit(ctx context.Context, wsID, wsPath string, saved WorkspaceBinding, invalidate bool) (map[string]any, error) {
	if err := e.saveEffectiveBinding(ctx, wsID, saved); err != nil {
		return nil, err
	}
	if invalidate {
		e.localCache.Invalidate(wsID, wsPath)
	}
	e.emitContextChanged(wsID)
	return bindingSnapshot(wsID, saved), nil
}

func (e *Engine) rpcContext(ctx context.Context, raw json.RawMessage, caller *protocol.RpcCaller) (any, error) {
	in := decodeRPC[struct {
		WorkspaceID   string `json:"workspaceId"`
		WorkspaceRoot string `json:"workspaceRoot"`
	}](raw)
	ws, err := e.lookupWorkspaceByHints(ctx, in.WorkspaceID, in.WorkspaceRoot)
	if err != nil {
		return nil, err
	}
	if ws == nil && strings.TrimSpace(in.WorkspaceID) == "" && strings.TrimSpace(in.WorkspaceRoot) == "" {
		if ws, err = e.currentWorktree(ctx); err != nil {
			return nil, err
		}
	}
	if ws == nil {
		return nil, nil
	}
	if caller != nil && strings.TrimSpace(caller.ThreadId) != "" {
		e.rememberWorkspaceThread(ws.ID, caller.ThreadId)
	}
	saved, err := e.loadEffectiveBinding(ctx, ws.ID)
	if err != nil {
		return nil, err
	}
	if saved == nil || saved.Detached {
		return map[string]any{
			"workspaceId": ws.ID, "name": firstNonEmptyStr(ws.Name, "Текущее worktree"),
			"branch": ws.Branch, "pendingApprovals": 0, "prWritingStyle": e.currentPrWritingStyle(ctx),
		}, nil
	}
	snap, dispProf := bindingSnapshot(ws.ID, *saved), e.displayProfile(ctx, *saved)
	snap["profile"] = dispProf
	for _, k := range []string{"defaultEnv", "availableEnvs", "environments"} {
		if v, ok := dispProf[k]; ok {
			snap[k] = v
		}
	}
	pendingApprovals := 0
	if e.prMgr != nil {
		if prs, perr := e.prMgr.List(ctx, sappr.ListFilter{WorkspaceID: ws.ID, ActiveOnly: true}); perr == nil {
			pendingApprovals = len(prs)
		}
	}
	snap["pendingApprovals"], snap["prWritingStyle"] = pendingApprovals, e.currentPrWritingStyle(ctx)
	return snap, nil
}

func (e *Engine) currentPrWritingStyle(ctx context.Context) PrWritingStyleConfig {
	if e.settingsMgr != nil {
		if cfg, err := e.settingsMgr.Load(ctx); err == nil && cfg != nil {
			return cfg.PrWritingStyle
		}
	}
	return DefaultPrWritingStyleConfig()
}

func (e *Engine) rpcAttach(ctx context.Context, raw json.RawMessage, caller *protocol.RpcCaller) (any, error) {
	in, err := decodeRPCChecked[struct {
		WorkspaceID   string           `json:"workspaceId"`
		WorkspaceRoot string           `json:"workspaceRoot"`
		ProfileID     string           `json:"profileId"`
		ExpectedRoute *canonical.Route `json:"expectedRoute"`
	}](raw, "Некорректные параметры привязки SAP.")
	if err != nil {
		return nil, err
	}
	wsRef := firstNonEmptyStr(in.WorkspaceID, in.WorkspaceRoot)
	if caller != nil && strings.TrimSpace(caller.ThreadId) != "" {
		ws, err := e.activeWorktree(ctx, wsRef, "worktree")
		if err != nil {
			return nil, err
		}
		if strings.TrimSpace(in.ProfileID) == "" || strings.ContainsAny(in.ProfileID, " \t\r\n") {
			return nil, bindingError(ErrCodeInvalidBindingParams, msgInvalidSetParamsUI, nil)
		}
		if in.ExpectedRoute != nil {
			cfg, lerr := e.settingsMgr.Load(ctx)
			if lerr != nil {
				return nil, lerr
			}
			prof, ok := cfg.Profiles[in.ProfileID]
			if !ok {
				return nil, bindingError(ErrCodeProfileNotFound, msgProfileNotFound, nil)
			}
			if !sameRoute(routeOfProfile(prof), *in.ExpectedRoute) {
				return nil, bindingError(ErrCodeProfileRouteChanged, msgProfileRouteChanged, nil)
			}
		}
		scopedCaller := *caller
		scopedCaller.WorkspaceId = firstNonEmptyStr(scopedCaller.WorkspaceId, ws.ID)
		_, savedRec, err := e.setThreadBinding(ctx, &scopedCaller, setBindingRequest{ThreadID: caller.ThreadId, ProfileID: in.ProfileID}, isAgentCaller(caller))
		if err != nil {
			return nil, err
		}
		cfg, _ := e.settingsMgr.Load(ctx)
		return bindingSnapshot(ws.ID, savedRec.toWorkspaceBinding(cfg)), nil
	}
	if e.requiresThreadBinding() {
		return nil, bindingError(ErrCodeThreadRequired, msgThreadRequired, nil)
	}
	ws, err := e.activeWorktree(ctx, wsRef, "worktree")
	if err != nil {
		return nil, err
	}
	defer e.lockWorkspaceMutation(ws.ID)()
	cfg, err := e.settingsMgr.Load(ctx)
	if err != nil {
		return nil, err
	}
	profile, err := selectProfile(cfg, in.ProfileID, in.ExpectedRoute)
	if err != nil {
		return nil, err
	}
	existing, err := e.loadBinding(ctx, ws.ID)
	if err != nil {
		return nil, err
	}
	sameTarget := existing != nil && sameRoute(routeOfBinding(existing.Profile), routeOfProfile(profile))
	if existing != nil && !(sameTarget && existing.Profile.ID == profile.ID) && (!existing.Detached || (!sameTarget && len(existing.Baselines) > 0)) {
		return nil, errors.New("К этому worktree уже привязана другая SAP-система.")
	}
	if _, err := e.requireFocus(ctx, ws.ID, "worktree"); err != nil {
		return nil, err
	}
	var saved WorkspaceBinding
	if sameTarget {
		saved = *existing
		if saved.Detached {
			saved.Detached, saved.Profile = false, bindingProfileFromRecord(profile)
			if err := e.saveBindingRecord(ctx, ws.ID, saved); err != nil {
				return nil, err
			}
		}
	} else if saved, err = e.saveNewBinding(ctx, ws.ID, profile, ws, ""); err != nil {
		return nil, err
	}
	e.localCache.Invalidate(ws.ID, ws.Path)
	e.emitContextChanged(ws.ID)
	return bindingSnapshot(ws.ID, saved), nil
}

func (e *Engine) rpcSettingsDetach(ctx context.Context, raw json.RawMessage, caller *protocol.RpcCaller) (any, error) {
	in := decodeRPC[struct {
		WorkspaceID string `json:"workspaceId"`
		ProfileID   string `json:"profileId"`
		Confirmed   bool   `json:"confirmed"`
	}](raw)
	if caller != nil && strings.TrimSpace(caller.ThreadId) != "" {
		ws, err := e.activeWorktree(ctx, in.WorkspaceID, "worktree")
		if err != nil {
			return nil, err
		}
		scopedCaller := *caller
		scopedCaller.WorkspaceId = firstNonEmptyStr(scopedCaller.WorkspaceId, ws.ID)
		if _, _, err := e.setThreadBinding(ctx, &scopedCaller, setBindingRequest{ThreadID: caller.ThreadId}, isAgentCaller(caller)); err != nil {
			return nil, err
		}
		return map[string]any{"detached": true, "workspaceId": ws.ID}, nil
	}
	if e.requiresThreadBinding() {
		return nil, bindingError(ErrCodeThreadRequired, msgThreadRequired, nil)
	}
	if !in.Confirmed {
		return nil, errors.New("Подтвердите отвязку SAP-системы от worktree.")
	}
	rc, err := e.activeContext(ctx, in.WorkspaceID, false)
	if err != nil {
		return nil, err
	}
	defer e.lockWorkspaceMutation(rc.Workspace.ID)()
	if in.ProfileID != "" && rc.Saved.Profile.ID != in.ProfileID {
		return nil, errors.New("Привязка SAP изменилась. Обновите окно.")
	}
	detached := rc.Saved
	detached.Detached = true
	if err := e.saveBindingRecord(ctx, rc.Workspace.ID, detached); err != nil {
		return nil, err
	}
	e.handleWorkspaceRemoved(ctx, rc.Workspace.ID)
	e.emitContextChanged(rc.Workspace.ID)
	return map[string]any{"detached": true, "workspaceId": rc.Workspace.ID}, nil
}

func (e *Engine) rpcTransport(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in := decodeRPC[struct {
		WorkspaceID string `json:"workspaceId"`
		Number      string `json:"number"`
		Offset      int    `json:"offset"`
		Refresh     bool   `json:"refresh"`
		TargetEnv   string `json:"targetEnv"`
	}](raw)
	return e.transports.FlatPage(withTargetEnv(ctx, in.TargetEnv, "sap.transport"), in.WorkspaceID, views.FlatPageInput{Number: in.Number, Offset: in.Offset, Refresh: in.Refresh})
}

func (e *Engine) rpcTransportPackages(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in := decodeRPC[struct {
		WorkspaceID string `json:"workspaceId"`
		views.TransportPackagesInput
	}](raw)
	rc, err := e.activeContext(ctx, in.WorkspaceID, true)
	if err != nil {
		return nil, err
	}
	return e.transports.TransportPackages(ctx, rc.Workspace.ID, rc.toViewsContext(), in.TransportPackagesInput)
}

func (e *Engine) rpcRefreshPackageTransport(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in := decodeRPC[struct {
		WorkspaceID string `json:"workspaceId"`
		views.RefreshPackageTransportInput
	}](raw)
	return e.transports.RefreshPackageTransport(ctx, in.WorkspaceID, in.RefreshPackageTransportInput)
}

func (e *Engine) rpcWorkspacePackages(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in := decodeRPC[struct {
		WorkspaceID string `json:"workspaceId"`
		views.PackagePageInput
	}](raw)
	rc, err := e.activeContext(ctx, in.WorkspaceID, false)
	if err != nil {
		return nil, err
	}
	return e.transports.WorkspacePackages(ctx, rc.Workspace.ID, rc.toViewsContext().Saved, in.PackagePageInput)
}

func (e *Engine) rpcTransportOptions(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in := decodeRPC[struct {
		WorkspaceID string `json:"workspaceId"`
		ProfileID   string `json:"profileId"`
		Status      string `json:"status"`
		TargetEnv   string `json:"targetEnv"`
	}](raw)
	var prof *ProfileRecord
	if in.ProfileID != "" && in.WorkspaceID == "" {
		cfg, err := e.settingsMgr.Load(ctx)
		if err != nil {
			return nil, err
		}
		p, ok := cfg.Profiles[in.ProfileID]
		if !ok {
			return nil, errors.New("Профиль SAP не найден.")
		}
		prof = &p
	} else {
		rc, err := e.activeContext(ctx, in.WorkspaceID, true)
		if err != nil {
			return nil, err
		}
		prof = rc.Profile
	}
	target, err := e.resolveReadTarget(ctx, prof, in.TargetEnv, "sap.transportOptions")
	if err != nil {
		return nil, err
	}
	return views.ListTransportsForProfile(ctx, e.sapBridge.Pool(), target.Profile, strings.ToUpper(firstNonEmptyStr(in.Status, "D")))
}

func (e *Engine) rpcBindTransport(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in := decodeRPC[struct {
		WorkspaceID string `json:"workspaceId"`
		Number      string `json:"number"`
	}](raw)
	number := strings.ToUpper(strings.TrimSpace(in.Number))
	if number == "" {
		return nil, errors.New("Укажите номер транспорта SAP.")
	}
	rc, err := e.activeContext(ctx, in.WorkspaceID, true)
	if err != nil {
		return nil, err
	}
	if _, err := e.sapBridge.ReadTool(ctx, rc.toViewsContext().Profile, "sap_get_transport", map[string]any{"transport": number}); err != nil {
		return nil, err
	}
	saved := rc.Saved
	if !slices.Contains(saved.Transports, number) {
		saved.Transports = append(saved.Transports, number)
		return e.saveBindingAndEmit(ctx, rc.Workspace.ID, rc.Workspace.Path, saved, true)
	}
	e.localCache.Invalidate(rc.Workspace.ID, rc.Workspace.Path)
	e.emitContextChanged(rc.Workspace.ID)
	return bindingSnapshot(rc.Workspace.ID, saved), nil
}

func (e *Engine) rpcUnbindTransport(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in := decodeRPC[struct {
		WorkspaceID string `json:"workspaceId"`
		Number      string `json:"number"`
	}](raw)
	number := strings.ToUpper(strings.TrimSpace(in.Number))
	rc, err := e.activeContext(ctx, in.WorkspaceID, false)
	if err != nil {
		return nil, err
	}
	saved := rc.Saved
	saved.Transports = slices.DeleteFunc(slices.Clone(saved.Transports), func(t string) bool { return t == number })
	return e.saveBindingAndEmit(ctx, rc.Workspace.ID, rc.Workspace.Path, saved, true)
}

func (e *Engine) rpcCreateTransport(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in := decodeRPC[struct {
		WorkspaceID string `json:"workspaceId"`
		Text        string `json:"text"`
		PackageName string `json:"packageName"`
	}](raw)
	rc, err := e.activeContext(ctx, in.WorkspaceID, true)
	if err != nil {
		return nil, err
	}
	opCtx, args := rc.toOperationsContext(), map[string]any{"text": strings.TrimSpace(in.Text)}
	setIfNonEmpty(args, "packageName", strings.ToUpper(strings.TrimSpace(in.PackageName)))
	res, err := e.sapBridge.Run(ctx, opCtx, "sap_create_transport", operations.SessionOptions{}, func(sctx context.Context, sess *operations.Session) (any, error) {
		return sess.Call(sctx, "sap_create_transport", args, func(vctx context.Context) error { return e.RequireBoundFocus(vctx, opCtx) })
	})
	if err != nil {
		return nil, err
	}
	m, _ := res.(map[string]any)
	if number := firstNonEmptyStr(strFromMap(m, "number"), strFromMap(m, "transport")); number != "" {
		saved := rc.Saved
		saved.TransportCreation = nil
		if !slices.Contains(saved.Transports, number) {
			saved.Transports = append(saved.Transports, number)
		}
		_, _ = e.saveBindingAndEmit(ctx, rc.Workspace.ID, rc.Workspace.Path, saved, false)
	}
	return res, nil
}

func (e *Engine) rpcCheckoutClass(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in := decodeRPC[struct {
		WorkspaceID     string `json:"workspaceId"`
		Type            string `json:"type"`
		Name            string `json:"name"`
		Transport       string `json:"transport"`
		Repository      bool   `json:"repository"`
		PackageName     string `json:"packageName"`
		RefreshBaseline bool   `json:"refreshBaseline"`
		Force           bool   `json:"force"`
	}](raw)
	return e.checkoutSAPObjectWithOptions(ctx, in.WorkspaceID, strings.ToUpper(firstNonEmptyStr(in.Type, "CLASS")), in.Name, in.Transport, in.Repository, in.PackageName, in.RefreshBaseline, in.Force)
}

func (e *Engine) checkoutSAPObject(ctx context.Context, workspaceID, objType, name, transport string, fromRepo bool, pkgName string) (map[string]any, error) {
	return e.checkoutSAPObjectWithOptions(ctx, workspaceID, objType, name, transport, fromRepo, pkgName, false, false)
}

func (e *Engine) checkoutSAPObjectWithOptions(ctx context.Context, workspaceID, objType, name, transport string, fromRepo bool, pkgName string, refreshBaseline, force bool) (map[string]any, error) {
	rc, err := e.activeContext(ctx, workspaceID, true)
	if err != nil {
		return nil, err
	}
	target, ok := views.ParseSourceTarget(strings.ToUpper(strings.TrimSpace(objType)), strings.ToUpper(strings.TrimSpace(name)))
	if !ok {
		return nil, fmt.Errorf("Неподдерживаемый тип объекта SAP: %s %s.", objType, name)
	}
	return e.checkoutSAPObjectResolvedWithOptions(ctx, rc, target, transport, fromRepo, pkgName, refreshBaseline, force)
}

func (e *Engine) checkoutSAPObjectResolvedWithOptions(ctx context.Context, rc *ResolvedContext, target views.SourceTarget, transport string, fromRepo bool, pkgName string, refreshBaseline, force bool) (map[string]any, error) {
	readArgs := map[string]any{"type": target.Type, "name": target.Name}
	if target.Type == "FUNCTION" {
		readArgs["state"] = "ACTIVE"
	}
	profile := rc.toViewsContext().Profile
	srcRes, err := e.sapBridge.ReadTool(ctx, profile, "sap_read_source", readArgs)
	if err != nil {
		return nil, err
	}
	lines := stringSliceFromAny(srcRes["lines"])
	if lines == nil {
		lines = []string{}
	}
	locals := map[string][]string{}
	partEtags := map[string]string{}
	if target.Type == "CLASS" {
		verifiedParts, partErr := operations.ReadVerifiedClassParts(ctx, func(c context.Context, tool string, args map[string]any) (any, error) {
			return e.sapBridge.ReadTool(c, profile, tool, args)
		}, target.Name, srcRes, operations.ClassPartsReadOptions{RequireETag: true})
		if partErr != nil {
			return nil, partErr
		}
		for _, ent := range abap.PartNames {
			if partRes, ok := verifiedParts[ent.Suffix]; ok && partRes.Present && len(partRes.Lines) > 0 {
				locals[ent.Property] = partRes.Lines
				if et := strings.TrimSpace(partRes.ETag); et != "" {
					partEtags[ent.Suffix] = et
				}
			}
		}
	}
	objectKey := target.Type + ":" + target.Name
	var existingBaseline *gitworktree.Baseline
	if bl, ok := rc.Saved.Baselines[objectKey]; ok {
		existingBaseline = &gitworktree.Baseline{SHA: bl.SHA, Paths: bl.Paths, Etag: bl.Etag, PartEtags: maps.Clone(bl.PartEtags), Hash: bl.Hash, Transport: bl.Transport, System: rc.Saved.Profile.System, Client: rc.Saved.Profile.Client}
	}
	statusRes, _ := e.sapBridge.ReadTool(ctx, profile, "sap_object_status", map[string]any{"type": target.Type, "name": target.Name})
	occMap, _ := statusRes["occupancy"].(map[string]any)
	effectivePkg := strings.ToUpper(firstNonEmptyStr(pkgName, strFromMap(srcRes, "packageName"), strFromMap(occMap, "packageName")))
	coRes, err := gitworktree.CheckoutSources(ctx, rc.Workspace.Path, gitworktree.Target{Type: target.Type, Name: target.Name}, &gitworktree.SapSourcePayload{
		Type: target.Type, Name: target.Name, Etag: strFromMap(srcRes, "etag"), PartEtags: partEtags, Lines: lines, Group: strFromMap(srcRes, "group"), Locals: locals,
	}, existingBaseline, gitworktree.CheckoutOptions{Config: e.gitWorktreeConfig(), PackageName: effectivePkg, RefreshBaseline: refreshBaseline, Force: force})
	if err != nil {
		return nil, err
	}
	if coRes.Baseline != nil {
		saved := rc.Saved
		if saved.Baselines == nil {
			saved.Baselines = map[string]BindingBaseline{}
		}
		saved.Baselines[objectKey] = BindingBaseline{
			SHA: coRes.Baseline.SHA, Paths: coRes.Baseline.Paths, Etag: coRes.Baseline.Etag, PartEtags: maps.Clone(coRes.Baseline.PartEtags), Hash: coRes.Baseline.Hash,
			Transport: transport, Repository: fromRepo, PackageName: firstNonEmptyStr(effectivePkg, pkgName),
		}
		if _, err := e.saveBindingAndEmit(ctx, rc.Workspace.ID, rc.Workspace.Path, saved, true); err != nil {
			return nil, err
		}
	}
	msg := coRes.Message
	if coRes.Status == "blocked" && e.prMgr != nil {
		if activePRs, lErr := e.prMgr.List(ctx, sappr.ListFilter{WorkspaceID: rc.Workspace.ID, ActiveOnly: true}); lErr == nil {
			for _, pr := range activePRs {
				if pr == nil {
					continue
				}
				reasons := computeSapPrReasons(pr)
				if (!reasons.Stale && !reasons.ForeignLock) || pr.HeadCommit() == nil || !slices.ContainsFunc(pr.HeadCommit().TouchedObjects, func(ref sappr.SapPrObjectRef) bool {
					return strings.EqualFold(sappr.CanonicalObjectKey(ref.ObjectType, ref.ObjectName), objectKey)
				}) {
					continue
				}
				switch {
				case reasons.ForeignLock && reasons.ForeignTransport != "":
					msg = strings.TrimSpace(msg) + fmt.Sprintf(" Объект в PR#%d заблокирован другим запросом (%s) — дождитесь освобождения блокировки.", pr.Number, reasons.ForeignTransport)
				case reasons.ForeignLock:
					msg = strings.TrimSpace(msg) + fmt.Sprintf(" Объект в PR#%d заблокирован другим запросом — дождитесь освобождения блокировки.", pr.Number)
				default:
					msg = strings.TrimSpace(msg) + fmt.Sprintf(" Обнаружен устаревший ETag в PR#%d — для безопасной синхронизации baseline без потери правок PR используйте sap.pr.syncBaseline.", pr.Number)
				}
				break
			}
		}
	}
	return map[string]any{
		"object": objectKey, "status": coRes.Status, "created": coRes.Created, "baseline": coRes.Baseline,
		"message": msg, "diff": coRes.Diff, "warnings": e.checkoutLockWarnings(ctx, rc, objectKey, transport, statusRes),
	}, nil
}

func (e *Engine) checkoutLockWarnings(ctx context.Context, rc *ResolvedContext, objectKey, requestedTransport string, statusRes map[string]any) []any {
	warnings := []any{}
	if statusRes == nil {
		return warnings
	}
	ownTransports := map[string]bool{}
	addOwn := func(raw string) {
		if tr := strings.ToUpper(strings.TrimSpace(raw)); tr != "" && !strings.HasPrefix(tr, "$") {
			ownTransports[tr] = true
		}
	}
	addOwn(requestedTransport)
	if rc != nil {
		for _, tr := range rc.Saved.Transports {
			addOwn(tr)
		}
	}
	transportTextCache := map[string]string{}
	if occ, ok := statusRes["occupancy"].(map[string]any); ok && occ != nil {
		if entries, err := operations.CTSRows(occ); err == nil {
			seen := map[string]bool{}
			for _, ent := range entries {
				trkorr := strings.ToUpper(strings.TrimSpace(ent.Trkorr))
				if !ent.Modifiable || trkorr == "" {
					continue
				}
				task, owner := "", strings.TrimSpace(ent.Owner)
				if ent.Task != nil {
					task = strings.ToUpper(strings.TrimSpace(*ent.Task))
				}
				dedupKey := trkorr + "|" + task + "|" + owner
				if ownTransports[trkorr] || (task != "" && ownTransports[task]) || seen[dedupKey] {
					continue
				}
				seen[dedupKey] = true
				trText := strings.TrimSpace(ent.Text)
				if trText == "" {
					trText = e.lookupTransportText(ctx, rc, transportTextCache, trkorr)
				}
				msg := fmt.Sprintf("Object %s is locked in CTS transport %s", objectKey, trkorr)
				if task != "" {
					msg += fmt.Sprintf(" (task %s", task)
					if owner != "" {
						msg += fmt.Sprintf(", owner %s", owner)
					}
					msg += ")"
				} else if owner != "" {
					msg += fmt.Sprintf(" (owner %s)", owner)
				}
				if trText != "" {
					msg += ": " + trText
				}
				warnings = append(warnings, map[string]any{
					"code": "CTS_LOCKED", "message": msg,
					"lock": map[string]any{"transport": trkorr, "task": task, "owner": owner, "text": trText},
				})
			}
		}
	}
	if locks, ok := statusRes["locks"].(map[string]any); ok && locks != nil && boolFromMap(locks, "locked") && !boolFromMap(locks, "own") {
		owner := strings.TrimSpace(strFromMap(locks, "owner"))
		msg := fmt.Sprintf("Object %s is locked in SAP editor (SM12)", objectKey)
		if owner != "" {
			msg += fmt.Sprintf(" by %s", owner)
		}
		warnings = append(warnings, map[string]any{
			"code": "OBJECT_LOCKED", "message": msg,
			"lock": map[string]any{"transport": "", "task": "", "owner": owner, "text": "SM12 editor lock"},
		})
	}
	return warnings
}
