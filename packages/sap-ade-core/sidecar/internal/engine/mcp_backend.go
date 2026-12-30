package engine

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"sap-ade-sidecar/internal/abapoutline"
	"sap-ade-sidecar/internal/agentmcp"
	"sap-ade-sidecar/internal/dataengine"
	"sap-ade-sidecar/internal/domain/abap"
	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/gitworktree"
	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/sap"
	"sap-ade-sidecar/internal/sappr"
	"sap-ade-sidecar/internal/views"
)

type engineMCPBackend struct{ engine *Engine }

func (b *engineMCPBackend) OpenScope(ctx context.Context, identity protocol.McpIdentity) (*agentmcp.Scope, error) {
	root := strings.TrimSpace(identity.WorktreeRoot)
	if !filepath.IsAbs(root) {
		return nil, errors.New("The MCP client must supply an absolute worktree root.")
	}
	realRoot, err := filepath.EvalSymlinks(root)
	if err != nil {
		realRoot = filepath.Clean(root)
	}
	ws, err := b.engine.agentWorkspaceForPath(ctx, realRoot)
	if err != nil {
		return nil, err
	}
	thID := strings.TrimSpace(identity.ThreadId)
	if thID != "" {
		ctx = withCallerFocus(ctx, &protocol.RpcCaller{WorkspaceId: ws.ID, ThreadId: thID})
		b.engine.rememberWorkspaceThread(ws.ID, thID)
	}
	saved, err := b.engine.loadEffectiveBinding(ctx, ws.ID)
	if err != nil {
		return nil, err
	}
	scope := &agentmcp.Scope{WorkspaceID: ws.ID, WorktreeRoot: realRoot, ThreadID: thID}
	if saved != nil && !saved.Detached && saved.Profile.ID != "" {
		scope.Profile = &policy.ProfileInfo{ID: saved.Profile.ID, Label: saved.Profile.Label, System: saved.Profile.System, Client: saved.Profile.Client}
		if rc, err := b.engine.resolveContextFor(ctx, ws, saved, true); err == nil {
			scope.Profile, scope.Credentials = rc.toPolicyProfile(), rc.toCredentials()
		}
	}
	return scope, nil
}
func (b *engineMCPBackend) loadBoundAgentContext(ctx context.Context, scope *agentmcp.Scope, requireProfile bool) (*ResolvedContext, error) {
	if scope == nil || strings.TrimSpace(scope.WorktreeRoot) == "" {
		return nil, errors.New("Open the MCP server for one registered local Git worktree.")
	}
	ws, err := b.engine.agentWorkspaceForPath(ctx, scope.WorktreeRoot)
	if err != nil {
		return nil, err
	}
	if scope.ThreadID != "" {
		ctx = withCallerFocus(ctx, &protocol.RpcCaller{WorkspaceId: ws.ID, ThreadId: scope.ThreadID})
	}
	saved, err := b.engine.loadEffectiveBinding(ctx, ws.ID)
	if err != nil {
		return nil, err
	}
	rc, err := b.engine.resolveContextFor(ctx, ws, saved, requireProfile)
	if err != nil {
		return nil, err
	}
	rc.ThreadID = strings.TrimSpace(scope.ThreadID)
	return rc, nil
}
func (b *engineMCPBackend) ListDynamicTools(ctx context.Context, scope *agentmcp.Scope) []protocol.McpToolDescriptor {
	if b == nil || b.engine == nil || b.engine.sapBridge == nil || scope == nil {
		return nil
	}
	rc, err := b.loadBoundAgentContext(ctx, scope, true)
	if err != nil || rc == nil || rc.Profile == nil {
		return nil
	}
	upstream := b.engine.sapBridge.ListPassthroughTools(ctx, rc.toViewsContext().Profile)
	if len(upstream) == 0 {
		return nil
	}
	converted := make([]agentmcp.UpstreamToolDescriptor, len(upstream))
	for i, t := range upstream {
		converted[i] = agentmcp.UpstreamToolDescriptor{Name: t.Name, Description: t.Description, InputSchema: t.InputSchema}
	}
	return agentmcp.BuildPassthroughDescriptors(converted)
}

type simpleReadToolSpec struct {
	upstream, progressFmt, progressKey, argSpec string
}

var mcpSimpleReadTools = map[string]simpleReadToolSpec{
	"sap_search":             {"sap_search_objects", "", "", "query:s type:U limit:i"},
	"sap_table_definition":   {"sap_table_definition", "", "", "name:u"},
	"sap_table_data":         {"sap_table_data", "", "", "table:u fields:R where:S maxRows:i"},
	"sap_where_used":         {"sap_where_used", "Searching where-used references for %s", "name", "name:u type:U maxResults:i contextLines:i"},
	"sap_definition":         {"sap_definition", "", "", "objectType:u objectName:u symbol:s lineText:S"},
	"sap_source_search":      {"sap_source_search", "Searching ABAP source text in packages", "", "query:r packages:r regex:b maxResults:i"},
	"sap_read_message_class": {"sap_read_message_class", "", "", "name:u language:U"},
}

func (b *engineMCPBackend) callSimpleReadTool(ctx context.Context, scope *agentmcp.Scope, tool string, sp simpleReadToolSpec, args map[string]any) (any, error) {
	_, target, err := b.loadReadTarget(ctx, scope, args, tool)
	if err != nil {
		return nil, err
	}
	if sp.progressFmt != "" {
		msg := sp.progressFmt
		if sp.progressKey != "" {
			msg = fmt.Sprintf(sp.progressFmt, strings.ToUpper(strFromMap(args, sp.progressKey)))
		}
		agentmcp.ReportTaskProgress(ctx, 10, 100, msg)
	}
	in := map[string]any{}
	for _, tok := range strings.Fields(sp.argSpec) {
		k, kind, _ := strings.Cut(tok, ":")
		switch kind {
		case "s":
			in[k] = strFromMap(args, k)
		case "u":
			in[k] = strings.ToUpper(strFromMap(args, k))
		case "S":
			setIfNonEmpty(in, k, strFromMap(args, k))
		case "U":
			setIfNonEmpty(in, k, strings.ToUpper(strFromMap(args, k)))
		case "i":
			if v := intFromAny(args[k]); v > 0 {
				in[k] = v
			}
		case "b":
			if v, ok := args[k].(bool); ok {
				in[k] = v
			}
		case "r":
			in[k] = args[k]
		case "R":
			if v := args[k]; v != nil {
				in[k] = v
			}
		}
	}
	return b.engine.sapBridge.ReadTool(ctx, target.Profile, sp.upstream, in)
}
func (b *engineMCPBackend) CallTool(ctx context.Context, scope *agentmcp.Scope, tool string, args map[string]any) (any, error) {
	if args == nil {
		args = map[string]any{}
	}
	if scope != nil && strings.TrimSpace(scope.ThreadID) != "" {
		ctx = withCallerFocus(ctx, &protocol.RpcCaller{Surface: "agent", WorkspaceId: scope.WorkspaceID, ThreadId: strings.TrimSpace(scope.ThreadID)})
	}
	if scope != nil && isMCPMutatingTool(tool, args) {
		defer b.engine.lockWorkspaceMutation(scope.WorkspaceID)()
	}
	if sp, ok := mcpSimpleReadTools[tool]; ok {
		return b.callSimpleReadTool(ctx, scope, tool, sp, args)
	}
	switch tool {
	case "sap_task_context":
		return b.toolTaskContext(ctx, scope)
	case "sap_bind_system":
		return b.toolBindSystem(ctx, scope, args)
	case "sap_pr_commit":
		return b.toolPrCommit(ctx, scope, args)
	case "sap_pr_update":
		return b.toolPrUpdate(ctx, scope, args)
	case "sap_pr_status":
		return b.toolPrStatus(ctx, scope, args)
	case "sap_report_bug":
		return b.engine.toolReportBug(ctx, scope, args)
	case "sap_format":
		return b.toolFormat(ctx, scope, args)
	case "sap_read_source":
		return b.toolReadSource(ctx, scope, args)
	case "sap_check":
		return b.toolCheck(ctx, scope, args)
	case "sap_bind_transport":
		return b.toolBindTransport(ctx, scope, args)
	case "sap_transports":
		switch strFromMap(args, "action") {
		case "inspect":
			return b.toolInspectTransport(ctx, scope, args)
		case "import_history":
			return b.toolTransportImportHistory(ctx, scope, args)
		default:
			return b.toolSearchTransports(ctx, scope, args)
		}
	case "sap_atc":
		if strFromMap(args, "action") == "variants" {
			return b.toolATCVariants(ctx, scope, args)
		}
		return b.toolATCCheck(ctx, scope, args)
	case "sap_operation_read":
		return b.toolOperationRead(ctx, scope, args)
	case "sap_outline":
		return b.toolOutline(ctx, scope, args)
	case "sap_context_pack":
		return b.toolContextPack(ctx, scope, args)
	case agentmcp.ToolDatasetFetch:
		return b.toolDatasetFetch(ctx, scope, args)
	case agentmcp.ToolDatasetTransform:
		if strFromMap(args, "mode") == "compose" {
			return b.toolDatasetCompose(ctx, scope, args)
		}
		return callDataEngineTool(b, ctx, scope, args, b.engine.dataEngine.Query)
	case agentmcp.ToolQueryBenchmark:
		return b.toolQueryBenchmark(ctx, scope, args)
	case "sap_checkout":
		rc, err := b.loadBoundAgentContext(ctx, scope, true)
		if err != nil {
			return nil, err
		}
		return b.engine.checkoutSAPObjectWithContextOptions(ctx, rc, strFromMap(args, "type"), strFromMap(args, "name"), strFromMap(args, "transport"), false, "", boolFromMap(args, "refreshBaseline"), boolFromMap(args, "force"))
	case "sap_run_unit_tests":
		rc, err := b.loadBoundAgentContext(ctx, scope, true)
		if err != nil {
			return nil, err
		}
		objType, objName := strings.ToUpper(strFromMap(args, "type")), strings.ToUpper(strFromMap(args, "name"))
		agentmcp.ReportTaskProgress(ctx, 10, 100, fmt.Sprintf("Running ABAP Unit tests for %s %s", objType, objName))
		in := map[string]any{"type": objType, "name": objName}
		setIfNonEmpty(in, "runMode", strFromMap(args, "runMode"))
		return b.engine.sapBridge.ReadTool(ctx, rc.toViewsContext().Profile, "sap_run_unit_tests", in)
	case "sap_class_overview":
		_, target, err := b.loadReadTarget(ctx, scope, args, tool)
		if err != nil {
			return nil, err
		}
		return b.engine.readEnrichedClassOverviewWithOpts(ctx, target.Profile, strings.ToUpper(strFromMap(args, "name")), target.Env != policy.EnvPRD || target.Capabilities.SE16Read)
	}
	return b.toolPassthrough(ctx, scope, tool, args)
}
func (b *engineMCPBackend) toolPassthrough(ctx context.Context, scope *agentmcp.Scope, tool string, args map[string]any) (any, error) {
	upstreamName, policyOp, disc, ok := agentmcp.ResolvePassthroughRoute(tool, args)
	if !ok {
		return nil, fmt.Errorf("Unknown SAP Worktrees MCP tool: %s", tool)
	}
	rawTargetEnv, upstreamArgs := strFromMap(args, "targetEnv"), make(map[string]any, len(args))
	for k, v := range args {
		if k != disc && k != "targetEnv" && k != "profileId" {
			upstreamArgs[k] = v
		}
	}
	var vp views.Profile
	if policy.IsSandboxExecuteOperation(policyOp) || tool == "sap_sandbox_call" {
		rc, err := b.loadBoundAgentContext(ctx, scope, true)
		if err != nil {
			return nil, err
		}
		if boolFromMap(upstreamArgs, "commit") {
			return nil, bindingError(ErrCodeSandboxCommitUnsupported, msgSandboxCommitUnsupported, nil)
		}
		if err := b.engine.assertWriteTargetAllowed(rc.Profile, rawTargetEnv, policyOp); err != nil {
			return nil, err
		}
		vp = rc.toViewsContext().Profile
	} else {
		_, target, err := b.loadReadTargetWithTool(ctx, scope, args, tool, policyOp)
		if err != nil {
			return nil, err
		}
		vp = target.Profile
	}
	if agentmcp.SupportsBackgroundTask(tool) {
		agentmcp.ReportTaskProgress(ctx, 10, 100, fmt.Sprintf("Calling SAP MCP tool %s", tool))
	}
	return b.engine.sapBridge.CallPassthroughTool(ctx, vp, upstreamName, upstreamArgs)
}
func (b *engineMCPBackend) toolReadSource(ctx context.Context, scope *agentmcp.Scope, args map[string]any) (any, error) {
	_, target, err := b.loadReadTarget(ctx, scope, args, "sap_read_source")
	if err != nil {
		return nil, err
	}
	startLine := max(1, intFromAny(args["startLine"]))
	objType, objName, part := strings.ToUpper(strFromMap(args, "type")), strings.ToUpper(strFromMap(args, "name")), strings.ToUpper(strFromMap(args, "part"))
	singleMethod, symbol := strFromMap(args, "method"), strings.TrimSpace(strFromMap(args, "symbol"))
	if hasKey(args, "symbol") && symbol == "" {
		return nil, errors.New("symbol must not be empty or whitespace-only.")
	}
	var neighborsPtr *int
	if raw, ok := args["contextNeighbors"]; ok && raw != nil {
		v := intFromAny(raw)
		neighborsPtr = &v
	}
	includeContext := neighborsPtr != nil && *neighborsPtr > 0
	if raw, ok := args["includeContext"]; ok {
		includeContext, _ = raw.(bool)
	}
	if rawMethods := stringSliceFromAny(args["methods"]); len(rawMethods) > 0 {
		if part != "" || singleMethod != "" || symbol != "" || objType != "CLASS" {
			return nil, errors.New("methods[] applies only to type=CLASS without symbol, method, or part.")
		}
		methods := uniqueStrings(rawMethods, true, true)
		if includeContext {
			res, err := b.engine.sapBridge.ReadTool(ctx, target.Profile, "sap_read_source", map[string]any{"type": "CLASS", "name": objName})
			if err != nil {
				return nil, err
			}
			return buildBatchMethodSlicesResponse(res, objName, methods, neighborsPtr)
		}
		items := parallelMap(methods, 2, func(_ int, meth string) map[string]any {
			res, mErr := b.engine.sapBridge.ReadTool(ctx, target.Profile, "sap_read_source", map[string]any{"type": "CLASS", "name": objName, "method": meth})
			if mErr != nil {
				return map[string]any{"method": meth, "error": mErr.Error()}
			}
			item := map[string]any{"method": meth}
			setIfNonEmpty(item, "etag", strFromMap(res, "etag"))
			if lines := stringSliceFromAny(res["lines"]); lines != nil {
				item["lines"], item["totalLines"] = lines, len(lines)
			}
			return item
		})
		return map[string]any{"type": "CLASS", "name": objName, "batch": true, "methods": items}, nil
	}
	if part != "" {
		if symbol != "" || includeContext {
			return nil, errors.New("Do not combine part with symbol or includeContext.")
		}
		res, err := b.engine.sapBridge.ReadTool(ctx, target.Profile, "sap_read_class_part", map[string]any{"name": objName, "part": strings.ToLower(part)})
		if err != nil {
			return nil, err
		}
		return paginateReadSourceResult(res, startLine)
	}
	if symbol != "" || includeContext {
		if (singleMethod != "" && objType != "CLASS") || (symbol != "" && singleMethod != "") {
			return nil, errors.New("Supply either symbol or method (type=CLASS only), not both.")
		}
		effSym := cmp.Or(symbol, strings.ToUpper(strings.TrimSpace(singleMethod)))
		if effSym == "" {
			return nil, errors.New("includeContext requires symbol, method, or methods[].")
		}
		res, err := b.engine.sapBridge.ReadTool(ctx, target.Profile, "sap_read_source", map[string]any{"type": objType, "name": objName})
		if err != nil {
			return nil, err
		}
		return sliceReadSourceResult(res, objType, objName, effSym, includeContext, neighborsPtr, startLine)
	}
	in := map[string]any{"type": objType, "name": objName}
	setIfNonEmpty(in, "method", strings.ToUpper(singleMethod))
	res, err := b.engine.sapBridge.ReadTool(ctx, target.Profile, "sap_read_source", in)
	if err != nil {
		return nil, err
	}
	return paginateReadSourceResult(res, startLine)
}
func (b *engineMCPBackend) toolBindTransport(ctx context.Context, scope *agentmcp.Scope, args map[string]any) (any, error) {
	rc, err := b.loadBoundAgentContext(ctx, scope, true)
	if err != nil {
		return nil, err
	}
	number := strings.ToUpper(strFromMap(args, "transport"))
	if number == "" {
		return nil, errors.New("Transport number is required.")
	}
	trRes, err := b.engine.sapBridge.ReadTool(ctx, rc.toViewsContext().Profile, "sap_get_transport", map[string]any{"transport": number})
	if err != nil {
		return nil, err
	}
	if !slices.Contains(rc.Saved.Transports, number) {
		saved := rc.Saved
		saved.Transports = append(saved.Transports, number)
		saveCtx := ctx
		if scope != nil && strings.TrimSpace(scope.ThreadID) != "" {
			saveCtx = withCallerFocus(ctx, &protocol.RpcCaller{WorkspaceId: rc.Workspace.ID, ThreadId: strings.TrimSpace(scope.ThreadID)})
		}
		if err := b.engine.saveEffectiveBinding(saveCtx, rc.Workspace.ID, saved); err != nil {
			return nil, err
		}
		b.engine.emitContextChanged(rc.Workspace.ID)
	}
	return map[string]any{"number": number, "transport": trRes, "bound": true}, nil
}
func (b *engineMCPBackend) resolveTransportReadScope(ctx context.Context, scope *agentmcp.Scope, args map[string]any, tool string) (string, string, error) {
	if rawProfID := strings.TrimSpace(strFromMap(args, "profileId")); rawProfID != "" {
		if scope == nil || strings.TrimSpace(scope.WorktreeRoot) == "" {
			return "", "", errors.New("Open the MCP server for one registered local Git worktree.")
		}
		if _, err := b.engine.agentWorkspaceForPath(ctx, scope.WorktreeRoot); err != nil {
			return "", "", err
		}
		_, err := b.resolveReadProfile(ctx, nil, args, tool)
		return "", rawProfID, err
	}
	rc, err := b.loadBoundAgentContext(ctx, scope, true)
	if err != nil {
		return "", "", err
	}
	return rc.Workspace.ID, "", nil
}
func (b *engineMCPBackend) toolSearchTransports(ctx context.Context, scope *agentmcp.Scope, args map[string]any) (any, error) {
	wsID, rawProfID, err := b.resolveTransportReadScope(ctx, scope, args, "sap_search_transports")
	if err != nil {
		return nil, err
	}
	return b.engine.searchTransports(ctx, TransportSearchParams{
		WorkspaceID: wsID, ProfileID: rawProfID, TargetEnv: strFromMap(args, "targetEnv"), Trkorr: strFromMap(args, "trkorr"),
		Trkorrs: stringSliceFromAny(args["trkorrs"]), Owner: strFromMap(args, "owner"), Status: strFromMap(args, "status"),
		Type: strFromMap(args, "type"), Query: strFromMap(args, "query"), JiraKey: strFromMap(args, "jiraKey"),
		IncludeCopyTransports: boolFromMap(args, "includeCopyTransports"), Limit: intFromAny(args["limit"]), Cursor: strFromMap(args, "cursor"), Sort: strFromMap(args, "sort"),
	})
}
func (b *engineMCPBackend) toolInspectTransport(ctx context.Context, scope *agentmcp.Scope, args map[string]any) (any, error) {
	wsID, rawProfID, err := b.resolveTransportReadScope(ctx, scope, args, "sap_inspect_transport")
	if err != nil {
		return nil, err
	}
	return b.engine.inspectTransport(ctx, TransportInspectParams{
		WorkspaceID: wsID, ProfileID: rawProfID, TargetEnv: strFromMap(args, "targetEnv"),
		Trkorr: cmp.Or(strFromMap(args, "trkorr"), strFromMap(args, "key"), strFromMap(args, "transport")), Refresh: boolFromMap(args, "refresh"), MaxObjects: intFromAny(args["maxObjects"]),
	})
}
func (b *engineMCPBackend) toolTransportImportHistory(ctx context.Context, scope *agentmcp.Scope, args map[string]any) (any, error) {
	_, target, err := b.loadReadTargetWithTool(ctx, scope, args, "sap_transports", "sap_transport_import_history")
	if err != nil {
		return nil, err
	}
	agentmcp.ReportTaskProgress(ctx, 10, 100, "Reading STMS transport import history")
	argKey := "transportNumber"
	if meta := findPassthroughTool(b.engine.sapBridge.ListPassthroughTools(ctx, target.Profile), "transport_import_history"); meta != nil {
		argKey = resolveSingleRequiredArgKey(meta.InputSchema, argKey)
	}
	in := map[string]any{argKey: strings.ToUpper(strings.TrimSpace(strFromMap(args, "trkorr")))}
	setIfNonEmpty(in, "targetSystem", strings.TrimSpace(strFromMap(args, "targetSystem")))
	return b.engine.sapBridge.CallPassthroughTool(ctx, target.Profile, "transport_import_history", in)
}
func (b *engineMCPBackend) toolOperationRead(ctx context.Context, scope *agentmcp.Scope, args map[string]any) (any, error) {
	normReq := maps.Clone(args)
	if rawArguments, hasArguments := normReq["arguments"]; hasArguments {
		if hasKey(normReq, "args") {
			return nil, errors.New("Supply either args or arguments.")
		}
		normReq["args"] = rawArguments
		delete(normReq, "arguments")
	}
	for _, k := range []string{"profileId", "targetEnv"} {
		delete(normReq, k)
	}
	opName := strFromMap(normReq, "name")
	if strings.TrimSpace(strFromMap(args, "profileId")) != "" && policy.IsMutationOrWriteOperation(opName) {
		return nil, bindingError(ErrCodeProfileOverrideForbidden, fmt.Sprintf("Переключение profileId запрещено для мутирующего или записывающего инструмента %s. Используйте profileId только для read-only запросов или перепривяжите тред через sap_bind_system.", opName), nil)
	}
	_, target, err := b.loadReadTargetWithTool(ctx, scope, args, "sap_operation_read", opName)
	if err != nil {
		return nil, err
	}
	if opName == "" {
		return nil, errors.New("Operation name is required.")
	}
	if policy.IsMutationOrWriteOperation(opName) {
		return nil, fmt.Errorf("Operation %s mutates SAP and cannot be called via sap_operation_read; use SAP Pull Request.", opName)
	}
	opArgs, _ := normReq["args"].(map[string]any)
	if opArgs == nil {
		opArgs = map[string]any{}
	}
	return b.engine.sapBridge.ReadTool(ctx, target.Profile, opName, opArgs)
}
func (b *engineMCPBackend) toolTaskContext(ctx context.Context, scope *agentmcp.Scope) (any, error) {
	if scope == nil || strings.TrimSpace(scope.WorktreeRoot) == "" {
		return nil, errors.New("Open the MCP server for one registered local Git worktree.")
	}
	ws, err := b.engine.agentWorkspaceForPath(ctx, scope.WorktreeRoot)
	if err != nil {
		return nil, err
	}
	cfg, err := b.engine.settingsMgr.Load(ctx)
	if err != nil {
		return nil, err
	}
	profiles, threadID := buildProfileChoices(cfg), strings.TrimSpace(scope.ThreadID)
	profileWarnings := duplicateProfileLabelWarnings(profiles)
	var saved *WorkspaceBinding
	var binding ThreadBindingView
	if threadID != "" {
		caller := &protocol.RpcCaller{WorkspaceId: ws.ID, ThreadId: threadID, Surface: "agent"}
		ctx = withCallerFocus(ctx, caller)
		rec, view, _, bErr := b.engine.initOrLoadThreadBinding(ctx, caller, threadID, true)
		if bErr != nil {
			return nil, sanitizeMCPError(bErr)
		}
		binding = view
		if rec != nil && (view.Mode == bindingModeBound || view.Mode == bindingModeMixed) {
			wb := rec.toWorkspaceBinding(cfg)
			saved = &wb
		}
	} else {
		if b.engine.requiresThreadBinding() {
			return nil, bindingError(ErrCodeThreadRequired, msgThreadRequired, nil)
		}
		if saved, err = b.engine.loadEffectiveBinding(ctx, ws.ID); err != nil {
			return nil, sanitizeMCPError(err)
		}
		binding = ThreadBindingView{Version: 1, Source: bindingSourceAuto, Mode: bindingModeUnbound}
		if saved != nil && !saved.Detached && saved.Profile.ID != "" {
			binding.ProfileID, binding.Mode = saved.Profile.ID, bindingModeBound
			if prof, ok := cfg.Profiles[saved.Profile.ID]; ok && len(normalizeLandscapeProfile(prof).AvailableEnvs()) > 1 {
				binding.Mixed, binding.Mode = true, bindingModeMixed
			}
		}
	}
	if saved == nil || saved.Detached || (threadID != "" && binding.Mode == bindingModeUnbound) {
		out := map[string]any{"bound": false, "binding": binding, "profiles": profiles, "workspaceId": ws.ID, "worktreeRoot": scope.WorktreeRoot, "name": ws.Name, "branch": ws.Branch}
		if len(profileWarnings) > 0 {
			out["warnings"] = profileWarnings
		}
		return out, nil
	}
	snap, dispProf := bindingSnapshot(ws.ID, *saved), b.engine.displayProfile(ctx, *saved)
	snap["profile"], snap["bound"], snap["binding"], snap["profiles"] = dispProf, true, binding, profiles
	snap["worktreeRoot"], snap["name"], snap["branch"] = scope.WorktreeRoot, ws.Name, ws.Branch
	for _, k := range []string{"defaultEnv", "availableEnvs", "environments"} {
		if v, ok := dispProf[k]; ok {
			snap[k] = v
		}
	}
	if len(profileWarnings) > 0 {
		snap["warnings"] = profileWarnings
	}
	pendingCount := 0
	if b.engine.prMgr != nil {
		if prs, perr := b.engine.prMgr.List(ctx, sappr.ListFilter{WorkspaceID: ws.ID, ActiveOnly: true}); perr == nil {
			pendingCount = len(prs)
		}
	}
	snap["pendingProposalsCount"] = pendingCount
	rc, _ := b.engine.resolveContextFor(ctx, ws, saved, true)
	transportTasks := make(map[string][]string, len(saved.Transports))
	var capabilities map[string]any
	if rc != nil && rc.Profile != nil && b.engine.sapBridge != nil {
		profile, bootCtx, cancel := rc.toViewsContext().Profile, ctx, context.CancelFunc(func() {})
		bootCtx, cancel = context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		var mu sync.Mutex
		var wg sync.WaitGroup
		goRun(&wg, func() {
			if st, err := b.engine.sapBridge.ReadTool(bootCtx, profile, "sap_bridge_status", map[string]any{}); err == nil && st != nil {
				if caps, ok := st["capabilities"].(map[string]any); ok && caps != nil {
					mu.Lock()
					capabilities = caps
					mu.Unlock()
				}
			}
		})
		for _, number := range uniqueStrings(saved.Transports, true, true) {
			goRun(&wg, func() {
				if res, err := b.engine.sapBridge.ReadTool(bootCtx, profile, "sap_workbench_tasks", map[string]any{"transport": number}); err == nil && res != nil {
					tasks := stringSliceFromAny(res["tasks"])
					if tasks == nil {
						tasks = []string{}
					}
					mu.Lock()
					transportTasks[number] = tasks
					mu.Unlock()
				}
			})
		}
		wg.Wait()
	}
	snap["transportTasks"] = transportTasks
	if capabilities != nil {
		snap["capabilities"] = capabilities
	}
	prof := scope.Profile
	if prof == nil && rc != nil {
		prof = rc.toPolicyProfile()
	}
	if prof == nil {
		prof = &policy.ProfileInfo{ID: saved.Profile.ID, Label: saved.Profile.Label, System: saved.Profile.System, Client: saved.Profile.Client}
	}
	resolvedEnv := policy.ResolveSapEnvironment(prof)
	snap["env"], snap["policy"] = resolvedEnv, map[string]any{"workspaceId": ws.ID, "env": resolvedEnv, "effectivePolicy": policy.DefaultEnvPolicy()}
	if rc != nil && rc.Profile != nil {
		dg := ResolveDatagenTarget(*rc.Profile, resolvedEnv)
		dgMap := map[string]any{
			"available": dg.Available,
			"standId":   dg.StandID,
		}
		if dg.TargetEnv != "" {
			dgMap["sapTargetEnv"] = dg.TargetEnv
		}
		if dg.Reason != "" {
			dgMap["reason"] = dg.Reason
		}
		snap["datagen"] = dgMap
	}
	b.enrichTaskContextWithSapPr(ctx, ws.ID, snap)
	return snap, nil
}
func (b *engineMCPBackend) toolFormat(ctx context.Context, scope *agentmcp.Scope, args map[string]any) (any, error) {
	if scope == nil || strings.TrimSpace(scope.WorktreeRoot) == "" {
		return nil, errors.New("Open the MCP server for one registered local Git worktree.")
	}
	paths, writeMode := stringSliceFromAny(args["paths"]), boolFromMap(args, "write")
	if writeMode && slices.ContainsFunc(paths, func(p string) bool { return gitworktree.IsInternalSapAdePath(p) && !abap.IsSapAdeWorkPath(p) }) {
		return nil, errors.New(sapAdeRefsReadOnlyErr)
	}
	indent := intFromAny(args["indentSize"])
	if indent <= 0 {
		indent = 2
	}
	var lineRanges []abap.LineRange
	for _, m := range extractMapRowsOrEmpty(args["lineRanges"]) {
		lineRanges = append(lineRanges, abap.LineRange{Start: intFromAny(m["start"]), End: intFromAny(m["end"])})
	}
	changedOnly := len(lineRanges) == 0
	if raw, ok := args["changedOnly"]; ok && raw != nil {
		changedOnly = boolFromMap(args, "changedOnly")
	}
	return abap.FormatLocalAbapFiles(ctx, scope.WorktreeRoot, abap.FormatLocalInput{
		Paths: paths, Write: writeMode, IndentSize: indent, KeywordCase: cmp.Or(strFromMap(args, "keywordCase"), "preserve"),
		IncludeDiff: boolFromMap(args, "includeDiff"), ChangedOnly: changedOnly, LineRanges: lineRanges,
	}, abap.FormatLocalHooks{Locale: "en", ResolveChangedRanges: b.engine.changedRangesResolver(scope.WorkspaceID, scope.WorktreeRoot)})
}
func (e *Engine) changedRangesResolver(workspaceID, rootDir string) func(ctx context.Context, relPath string) ([]abap.LineRange, bool, error) {
	return func(ctx context.Context, relPath string) ([]abap.LineRange, bool, error) {
		if strings.TrimSpace(workspaceID) != "" {
			saved, err := e.loadEffectiveBinding(ctx, workspaceID)
			if err != nil {
				return nil, false, err
			}
			if saved != nil {
				baselines := make(map[string]gitworktree.Baseline, len(saved.Baselines))
				for k, bl := range saved.Baselines {
					baselines[k] = gitworktree.Baseline{SHA: bl.SHA, Paths: bl.Paths, Etag: bl.Etag, Hash: bl.Hash, Transport: bl.Transport}
				}
				if link := gitworktree.BaselinesByPath(baselines)[relPath]; link != nil && link.SHA != "" {
					if repo, err := gitworktree.OpenLocalGit(ctx, rootDir, gitworktree.OpenGitOptions{NoLazyFetch: true}); err == nil && repo.Head != "" {
						if _, err := repo.Git(ctx, []string{"merge-base", "--is-ancestor", link.SHA, repo.Head}); err == nil {
							return abap.ResolveGitLineRanges(ctx, rootDir, relPath, link.SHA)
						}
					}
					if ctx.Err() != nil {
						return nil, false, ctx.Err()
					}
				}
			}
		}
		return abap.ResolveGitLineRanges(ctx, rootDir, relPath, "")
	}
}
func intFromAny(v any) int {
	switch n := v.(type) {
	case int:
		return n
	case int64:
		return int(n)
	case float64:
		return int(n)
	default:
		if s, ok := v.(interface{ Int64() (int64, error) }); ok {
			if i, err := s.Int64(); err == nil {
				return int(i)
			}
		}
		return 0
	}
}
func stringSliceFromAny(v any) []string {
	s, _ := toStringSliceAny(v)
	return s
}
func (e *Engine) checkoutSAPObjectWithContextOptions(ctx context.Context, rc *ResolvedContext, objType, name, transport string, fromRepo bool, pkgName string, refreshBaseline, force bool) (map[string]any, error) {
	target, ok := views.ParseSourceTarget(strings.ToUpper(strings.TrimSpace(objType)), strings.ToUpper(strings.TrimSpace(name)))
	if !ok {
		return nil, fmt.Errorf("Unsupported SAP object type: %s %s.", objType, name)
	}
	return e.checkoutSAPObjectResolvedWithOptions(ctx, rc, target, transport, fromRepo, pkgName, refreshBaseline, force)
}

const mcpReadSourcePageMaxBytes = 48 * 1024

func isMCPMutatingTool(tool string, args map[string]any) bool {
	return tool == "sap_checkout" || tool == "sap_bind_transport" || tool == "sap_pr_commit" || tool == "sap_pr_update" || (tool == "sap_format" && boolFromMap(args, "write"))
}
func extractSourceLines(res map[string]any) ([]string, error) {
	if res == nil {
		return nil, errors.New("SAP returned an empty source response.")
	}
	if lines, ok := res["lines"].([]string); ok {
		return lines, nil
	}
	raw, ok := res["lines"].([]any)
	if !ok {
		return nil, errors.New("SAP returned an unexpected source.")
	}
	out := make([]string, len(raw))
	for i, item := range raw {
		s, ok := item.(string)
		if !ok {
			return nil, errors.New("SAP returned an unexpected source.")
		}
		out[i] = s
	}
	return out, nil
}
func paginateReadSourceResult(res map[string]any, startLine int) (map[string]any, error) {
	if res == nil {
		return nil, errors.New("SAP returned an empty source response.")
	}
	if _, ok := res["lines"].([]string); !ok {
		if _, ok2 := res["lines"].([]any); !ok2 {
			return res, nil
		}
	}
	allLines, err := extractSourceLines(res)
	if err != nil {
		return nil, err
	}
	startLine, totalLines, byteCount, idx := max(1, startLine), len(allLines), 0, max(1, startLine)-1
	pageLines := make([]string, 0)
	for ; idx < totalLines; idx++ {
		if byteCount+len(allLines[idx])+1 > mcpReadSourcePageMaxBytes {
			if len(pageLines) == 0 {
				return nil, errors.New("An SAP source line exceeds the MCP response size limit.")
			}
			break
		}
		pageLines, byteCount = append(pageLines, allLines[idx]), byteCount+len(allLines[idx])+1
	}
	out := maps.Clone(res)
	out["startLine"], out["lines"], out["totalLines"], out["nextLine"] = startLine, pageLines, totalLines, nil
	if idx < totalLines {
		out["nextLine"] = idx + 1
	}
	return out, nil
}
func sliceReadSourceResult(res map[string]any, objType, objName, symbol string, includeContext bool, neighbors *int, startLine int) (map[string]any, error) {
	lines, err := extractSourceLines(res)
	if err != nil {
		return nil, err
	}
	sr, err := abapoutline.BuildSourceSlices(strings.Join(lines, "\n"), abapoutline.Options{ObjectType: objType, ObjectName: objName}, abapoutline.SliceOptions{Symbol: symbol, IncludeContext: includeContext, ContextNeighbors: neighbors})
	if err != nil {
		return nil, err
	}
	out := maps.Clone(res)
	out["symbol"], out["sliced"], out["slices"], out["totalLines"], out["lines"], out["startLine"], out["nextLine"] = sr.Symbol, true, abapoutline.SliceRanges(sr.Slices), sr.TotalLines, sr.Lines, 1, nil
	if sr.ContextNeighbors != nil {
		out["contextNeighbors"] = *sr.ContextNeighbors
	}
	pageBytes := 0
	for _, l := range sr.Lines {
		pageBytes += len(l) + 1
	}
	if pageBytes > mcpReadSourcePageMaxBytes || startLine > 1 {
		paged, pErr := paginateReadSourceResult(map[string]any{"lines": sr.Lines}, startLine)
		if pErr != nil {
			return nil, pErr
		}
		out["lines"], out["startLine"], out["nextLine"] = paged["lines"], paged["startLine"], paged["nextLine"]
	}
	return out, nil
}
func buildBatchMethodSlicesResponse(res map[string]any, objName string, methods []string, neighbors *int) (map[string]any, error) {
	lines, err := extractSourceLines(res)
	if err != nil {
		return nil, err
	}
	etag, batchRes := strFromMap(res, "etag"), abapoutline.BuildBatchMethodSlices(strings.Join(lines, "\n"), abapoutline.Options{ObjectType: "CLASS", ObjectName: objName}, methods, true, neighbors)
	items := make([]map[string]any, len(batchRes.Items))
	for i, it := range batchRes.Items {
		if it.Err != nil {
			items[i] = map[string]any{"method": it.Method, "error": it.Err.Error()}
			continue
		}
		item := map[string]any{"method": it.Method, "lines": it.Lines, "totalLines": len(it.Lines), "startLine": it.StartLine, "endLine": it.EndLine}
		setIfNonEmpty(item, "etag", etag)
		items[i] = item
	}
	out := map[string]any{"type": "CLASS", "name": objName, "batch": true, "sliced": true, "totalLines": batchRes.TotalLines, "methods": items}
	setIfNonEmpty(out, "etag", etag)
	if batchRes.ContextNeighbors != nil {
		out["contextNeighbors"] = *batchRes.ContextNeighbors
	}
	if len(batchRes.Slices) > 0 {
		out["slices"], out["source"] = abapoutline.SliceRanges(batchRes.Slices), batchRes.Source
	}
	return out, nil
}
func buildOutlineFromSource(source, objType, objName, relPath string) map[string]any {
	res := abapoutline.ParseCached(source, abapoutline.Options{Filename: relPath, ObjectType: objType, ObjectName: objName})
	out := map[string]any{
		"objectType": cmp.Or(res.ObjectType, abapoutline.NormalizeObjectType(objType)), "objectName": cmp.Or(res.ObjectName, strings.ToUpper(strings.TrimSpace(objName))),
		"exists": true, "status": "OK", "message": nil, "info": nil,
		"methods": []any{}, "attributes": []any{}, "events": []any{}, "types": []any{}, "interfaces": []any{}, "aliases": []any{},
		"methodCount": 0, "attributeCount": 0, "eventCount": 0, "typeCount": 0, "interfaceCount": 0, "aliasCount": 0,
		"engine": res.Engine, "parseMs": res.ParseMs, "totalLines": abapoutline.CountLines(strings.ReplaceAll(strings.ReplaceAll(source, "\r\n", "\n"), "\r", "\n")),
		"nodes": abapoutline.CompactNodes(res.Nodes), "sections": abapoutline.CompactSections(res.Sections),
	}
	setIfNonEmpty(out, "path", relPath)
	return out
}
func (b *engineMCPBackend) toolOutline(ctx context.Context, scope *agentmcp.Scope, args map[string]any) (any, error) {
	relPath, rawType, name := strings.TrimSpace(strFromMap(args, "path")), strings.ToUpper(strFromMap(args, "type")), strings.ToUpper(strFromMap(args, "name"))
	if relPath != "" {
		if strFromMap(args, "profileId") != "" || strFromMap(args, "targetEnv") != "" {
			return nil, errors.New("Do not combine path with profileId or targetEnv; path parses a local worktree file.")
		}
		if scope == nil || strings.TrimSpace(scope.WorktreeRoot) == "" {
			return nil, errors.New("Open the MCP server for one registered local Git worktree.")
		}
		ws, err := b.engine.agentWorkspaceForPath(ctx, scope.WorktreeRoot)
		if err != nil {
			return nil, err
		}
		source, err := b.engine.readOutlineWorktreeFile(ctx, ws.ID, relPath)
		if err != nil {
			return nil, err
		}
		return buildOutlineFromSource(source, rawType, name, relPath), nil
	}
	if name == "" {
		return nil, errors.New("Supply either name (for an active SAP object) or path (for a local worktree file).")
	}
	_, target, err := b.loadReadTarget(ctx, scope, args, "sap_outline")
	if err != nil {
		return nil, err
	}
	if rawType != "" && rawType != "CLASS" && rawType != "INTERFACE" {
		srcRes, err := b.engine.sapBridge.ReadTool(ctx, target.Profile, "sap_read_source", map[string]any{"type": rawType, "name": name})
		if err != nil {
			if isInspectNotFoundError(err) {
				return map[string]any{"objectType": abapoutline.NormalizeObjectType(rawType), "objectName": name, "exists": false, "status": "NOT_FOUND", "message": nil, "info": nil, "methods": []any{}, "attributes": []any{}, "events": []any{}, "types": []any{}, "interfaces": []any{}, "aliases": []any{}, "methodCount": nil, "attributeCount": nil, "eventCount": nil, "typeCount": nil, "interfaceCount": nil, "aliasCount": nil}, nil
			}
			return nil, err
		}
		lines, err := extractSourceLines(srcRes)
		if err != nil {
			return nil, err
		}
		return buildOutlineFromSource(strings.Join(lines, "\n"), rawType, name, ""), nil
	}
	in := map[string]any{"name": name}
	setIfNonEmpty(in, "type", rawType)
	rawOutline, err := b.engine.sapBridge.ReadTool(ctx, target.Profile, "sap_outline", in)
	if err != nil || !boolFromMap(rawOutline, "exists") {
		return rawOutline, err
	}
	srcType := rawType
	if srcType == "" {
		srcType = "CLASS"
		if strings.ToUpper(strFromMap(rawOutline, "objectType")) == "INTF" {
			srcType = "INTERFACE"
		}
	}
	srcRes, srcErr := b.engine.sapBridge.ReadTool(ctx, target.Profile, "sap_read_source", map[string]any{"type": srcType, "name": name})
	if srcErr != nil {
		return rawOutline, nil
	}
	lines, lineErr := extractSourceLines(srcRes)
	if lineErr != nil {
		return rawOutline, nil
	}
	source := strings.Join(lines, "\n")
	parsed := abapoutline.ParseCached(source, abapoutline.Options{ObjectType: srcType, ObjectName: name})
	out, compactNodes, declared := maps.Clone(rawOutline), abapoutline.CompactNodes(parsed.Nodes), map[string]bool{}
	for _, key := range []string{"methods", "attributes", "events", "types", "interfaces", "aliases"} {
		for _, m := range extractMapRowsOrEmpty(rawOutline[key]) {
			if strFromMap(m, "declaration") != "" {
				declared[strings.ToUpper(strFromMap(m, "name"))] = true
			}
		}
	}
	var stripSig func([]abapoutline.CompactNode)
	stripSig = func(ns []abapoutline.CompactNode) {
		for i := range ns {
			if ns[i].Signature != "" && !ns[i].IsLocal && declared[strings.ToUpper(ns[i].Name)] {
				ns[i].Signature = ""
			}
			stripSig(ns[i].Children)
		}
	}
	if len(declared) > 0 {
		stripSig(compactNodes)
	}
	out["engine"], out["parseMs"], out["nodes"], out["sections"] = parsed.Engine, parsed.ParseMs, compactNodes, abapoutline.CompactSections(parsed.Sections)
	out["totalLines"] = abapoutline.CountLines(strings.ReplaceAll(strings.ReplaceAll(source, "\r\n", "\n"), "\r", "\n"))
	return out, nil
}
func resolveCheckedOutBaseline(rc *ResolvedContext, objType, objName string) (string, BindingBaseline, bool) {
	if objType != "" {
		bl, ok := rc.Saved.Baselines[objType+":"+objName]
		return objType + ":" + objName, bl, ok && len(bl.Paths) > 0
	}
	var matches []string
	for k, bl := range rc.Saved.Baselines {
		if strings.HasSuffix(k, ":"+objName) && len(bl.Paths) > 0 {
			matches = append(matches, k)
		}
	}
	if len(matches) == 0 {
		return "CLASS:" + objName, BindingBaseline{}, false
	}
	if len(matches) > 1 {
		if bl, ok := rc.Saved.Baselines["CLASS:"+objName]; ok && len(bl.Paths) > 0 {
			return "CLASS:" + objName, bl, true
		}
		sort.Strings(matches)
	}
	return matches[0], rc.Saved.Baselines[matches[0]], true
}

var (
	abapFileClassRe = regexp.MustCompile(`(?i)^(.+?)\.clas(?:\.(?:locals_def|locals_imp|macros|testclasses))?\.abap$`)
	abapFileIntfRe  = regexp.MustCompile(`(?i)^(.+?)\.intf\.abap$`)
	abapFileProgRe  = regexp.MustCompile(`(?i)^(.+?)\.prog\.abap$`)
	abapFileFugrRe  = regexp.MustCompile(`(?i)^.+?\.fugr\.([^.]+)\.abap$`)
	abapReportHdrRe = regexp.MustCompile(`(?im)^\s*(?:REPORT|PROGRAM)\b`)
)

func detectLocalAbapFileTarget(relPath, content string) (string, string, bool) {
	dec := func(s string) string { return strings.ToUpper(strings.ReplaceAll(strings.TrimSpace(s), "#", "/")) }
	base := filepath.Base(filepath.ToSlash(strings.TrimSpace(relPath)))
	switch {
	case abapFileClassRe.MatchString(base):
		return "CLASS", dec(abapFileClassRe.FindStringSubmatch(base)[1]), true
	case abapFileIntfRe.MatchString(base):
		return "INTERFACE", dec(abapFileIntfRe.FindStringSubmatch(base)[1]), true
	case abapFileProgRe.MatchString(base):
		kind := "INCLUDE"
		if abapReportHdrRe.MatchString(content) {
			kind = "REPORT"
		}
		return kind, dec(abapFileProgRe.FindStringSubmatch(base)[1]), true
	case abapFileFugrRe.MatchString(base):
		return "FUNCTION", dec(abapFileFugrRe.FindStringSubmatch(base)[1]), true
	}
	return "", "", false
}
func (b *engineMCPBackend) checkSinglePath(ctx context.Context, rc *ResolvedContext, relPath string) map[string]any {
	normPath := strings.TrimPrefix(filepath.ToSlash(strings.TrimSpace(relPath)), "./")
	var objType, objName string
	for key, bl := range rc.Saved.Baselines {
		for _, bp := range bl.Paths {
			if strings.TrimPrefix(filepath.ToSlash(strings.TrimSpace(bp)), "./") == normPath {
				if t, n, ok := strings.Cut(key, ":"); ok {
					objType, objName = t, n
				}
			}
		}
	}
	read, err := gitworktree.ReadRelativeFile(ctx, rc.Workspace.Path, normPath, gitworktree.ReadFileOptions{})
	if err != nil {
		return map[string]any{"path": relPath, "ok": false, "error": fmt.Sprintf("Cannot read local file %s: %v", relPath, err)}
	}
	text, err := gitworktree.Text(read.Bytes)
	if err != nil {
		return map[string]any{"path": relPath, "ok": false, "error": fmt.Sprintf("Cannot decode local file %s: %v", relPath, err)}
	}
	if objType == "" || objName == "" {
		var detOK bool
		if objType, objName, detOK = detectLocalAbapFileTarget(normPath, text); !detOK {
			return map[string]any{"path": relPath, "ok": false, "error": fmt.Sprintf("Cannot determine SAP object type/name from path %s.", relPath)}
		}
	}
	chk, chkErr := b.engine.sapBridge.ReadTool(ctx, rc.toViewsContext().Profile, "sap_check_source", map[string]any{"type": objType, "name": objName, "source": text})
	if chkErr != nil {
		return map[string]any{"path": relPath, "type": objType, "name": objName, "ok": false, "error": chkErr.Error()}
	}
	synErr := strFromMap(chk, "status") != "OK"
	item := map[string]any{"path": relPath, "type": objType, "name": objName, "ok": !synErr, "syntaxError": synErr, "syntaxCheck": chk}
	if interrupted, warning, deps := sap.DetectCrossObjectCheckDiagnostic(chk); interrupted {
		item["crossObjectInterrupted"], item["crossObjectWarning"] = true, warning
		if len(deps) > 0 {
			item["inactiveDependencies"] = deps
		}
	}
	return item
}
func (b *engineMCPBackend) toolCheck(ctx context.Context, scope *agentmcp.Scope, args map[string]any) (any, error) {
	rc, err := b.loadBoundAgentContext(ctx, scope, true)
	if err != nil {
		return nil, err
	}
	if rawPaths := stringSliceFromAny(args["paths"]); len(rawPaths) > 0 {
		if err := rejectSapAdePaths(rawPaths); err != nil {
			return nil, err
		}
		results := parallelMap(uniqueStrings(rawPaths, false, false), 2, func(_ int, path string) map[string]any {
			return b.checkSinglePath(ctx, rc, path)
		})
		passed := 0
		for _, r := range results {
			if boolFromMap(r, "ok") {
				passed++
			}
		}
		return map[string]any{"batch": true, "totalCount": len(results), "passedCount": passed, "failedCount": len(results) - passed, "allPassed": passed == len(results), "results": results}, nil
	}
	objType, objName := strings.ToUpper(strFromMap(args, "type")), strings.ToUpper(strFromMap(args, "name"))
	if objName == "" {
		return nil, errors.New("Supply either name (for one checked-out object) or paths[] (for batch checking local files).")
	}
	blKey, bl, ok := resolveCheckedOutBaseline(rc, objType, objName)
	if !ok || len(bl.Paths) == 0 {
		return nil, fmt.Errorf("Object %s is not checked out in this worktree.", blKey)
	}
	item := b.checkSinglePath(ctx, rc, bl.Paths[0])
	if errMsg := strFromMap(item, "error"); errMsg != "" {
		return nil, errors.New(errMsg)
	}
	return map[string]any{
		"toolName": "sap_check_source", "args": map[string]any{"type": item["type"], "name": item["name"]},
		"syntaxError": item["syntaxError"], "syntaxCheck": item["syntaxCheck"],
	}, nil
}

type sapBridgeTableReader struct {
	bridge  *SAPBridge
	profile views.Profile
}

func (r *sapBridgeTableReader) ReadTableDefinition(ctx context.Context, table string) (*dataengine.TableDefinition, error) {
	raw, err := r.bridge.ReadTool(ctx, r.profile, "sap_table_definition", map[string]any{"name": strings.ToUpper(strings.TrimSpace(table))})
	if err != nil {
		return nil, err
	}
	return dataengine.ParseTableDefinitionMap(raw)
}
func (r *sapBridgeTableReader) ReadTableData(ctx context.Context, req dataengine.TableDataRequest) (*dataengine.TableDataResult, error) {
	in := map[string]any{"table": strings.ToUpper(strings.TrimSpace(req.Table))}
	if len(req.Fields) > 0 {
		in["fields"] = req.Fields
	}
	setIfNonEmpty(in, "where", strings.TrimSpace(req.Where))
	if req.MaxRows > 0 {
		in["maxRows"] = req.MaxRows
	}
	raw, err := r.bridge.ReadTool(ctx, r.profile, "sap_table_data", in)
	if err != nil {
		return nil, err
	}
	return dataengine.ParseTableDataMap(raw)
}
func parseFieldsArg(raw any) []string {
	if s, ok := raw.(string); ok {
		var out []string
		for p := range strings.SplitSeq(s, ",") {
			if t := strings.TrimSpace(p); t != "" {
				out = append(out, t)
			}
		}
		return out
	}
	return stringSliceFromAny(raw)
}
func decodeArgsInto[T any](args map[string]any) (out T) {
	if b, err := json.Marshal(args); err == nil {
		_ = json.Unmarshal(b, &out)
	}
	return
}
func callDataEngineTool[Req, Res any](b *engineMCPBackend, ctx context.Context, scope *agentmcp.Scope, args map[string]any, fn func(context.Context, string, Req) (Res, error)) (any, error) {
	if b.engine.dataEngine == nil {
		return nil, errors.New("SAP Data Engine is not initialized.")
	}
	wsID := ""
	if rc, err := b.loadBoundAgentContext(ctx, scope, false); err == nil && rc != nil {
		wsID = rc.Workspace.ID
	} else if scope != nil {
		wsID = strings.TrimSpace(scope.WorkspaceID)
	}
	if wsID == "" {
		return nil, errors.New("Open the MCP server for one registered local Git worktree.")
	}
	return fn(ctx, wsID, decodeArgsInto[Req](args))
}
func dataEngineCacheScope(target *ResolvedLandscapeTarget) string {
	if target == nil {
		return "default"
	}
	return fmt.Sprintf("%s:%s:%s", strings.TrimSpace(target.Profile.ID), strings.TrimSpace(string(target.Env)), strings.TrimSpace(target.Profile.System))
}
func (b *engineMCPBackend) toolDatasetFetch(ctx context.Context, scope *agentmcp.Scope, args map[string]any) (any, error) {
	if b.engine.dataEngine == nil {
		return nil, errors.New("SAP Data Engine is not initialized.")
	}
	rc, target, err := b.loadReadTarget(ctx, scope, args, "sap_table_data")
	if err != nil {
		return nil, err
	}
	req := decodeArgsInto[dataengine.FetchRequest](args)
	req.Fields = parseFieldsArg(args["fields"])
	agentmcp.ReportTaskProgress(ctx, 10, 100, fmt.Sprintf("Analyzing indexes and fetching dataset from %s (%s)", strings.ToUpper(req.Table), target.Env))
	return b.engine.dataEngine.Fetch(ctx, &sapBridgeTableReader{b.engine.sapBridge, target.Profile}, string(target.Env), rc.Workspace.ID, dataEngineCacheScope(target), req)
}
func (b *engineMCPBackend) toolDatasetCompose(ctx context.Context, scope *agentmcp.Scope, args map[string]any) (any, error) {
	normalized := maps.Clone(args)
	if rawGroup, ok := args["groupBy"].([]any); ok {
		gb := make([]any, 0, len(rawGroup))
		for _, item := range rawGroup {
			if s, ok := item.(string); ok {
				gb = append(gb, map[string]any{"column": s})
			} else if item != nil {
				gb = append(gb, item)
			}
		}
		normalized["groupBy"] = gb
	}
	return callDataEngineTool(b, ctx, scope, normalized, b.engine.dataEngine.Compose)
}
func (b *engineMCPBackend) toolQueryBenchmark(ctx context.Context, scope *agentmcp.Scope, args map[string]any) (any, error) {
	if b.engine.dataEngine == nil {
		return nil, errors.New("SAP Data Engine is not initialized.")
	}
	rc, err := b.loadBoundAgentContext(ctx, scope, true)
	if err != nil {
		return nil, err
	}
	prdErr := &dataengine.Error{Code: dataengine.CodeBenchmarkPRDForbidden, Message: "sap_query_benchmark is strictly forbidden on PRD; run benchmarks on DEV or TEST only"}
	rawTargetEnv := strFromMap(args, "targetEnv")
	if rawTargetEnv != "" {
		if env, _, parseErr := parseTargetEnv(rawTargetEnv); parseErr != nil {
			return nil, parseErr
		} else if env == policy.EnvPRD {
			return nil, prdErr
		}
	} else if rc.Profile != nil && rc.Profile.PrimaryEnv() == policy.EnvPRD {
		return nil, prdErr
	}
	target, err := b.engine.resolveReadTarget(ctx, rc.Profile, rawTargetEnv, "sap_table_data")
	if err != nil {
		return nil, err
	}
	if target.Env == policy.EnvPRD {
		return nil, prdErr
	}
	req := decodeArgsInto[dataengine.BenchmarkRequest](args)
	if rawVars := extractMapRowsOrEmpty(args["variants"]); len(rawVars) > 0 {
		req.Variants = make([]dataengine.BenchmarkVariantInput, len(rawVars))
		for i, m := range rawVars {
			req.Variants[i] = dataengine.BenchmarkVariantInput{Name: strFromMap(m, "name"), Where: strFromMap(m, "where"), Fields: parseFieldsArg(m["fields"])}
		}
	}
	agentmcp.ReportTaskProgress(ctx, 10, 100, fmt.Sprintf("Benchmarking %d variants on %s (%s)", len(req.Variants), strings.ToUpper(req.Table), target.Env))
	return b.engine.dataEngine.Benchmark(ctx, &sapBridgeTableReader{b.engine.sapBridge, target.Profile}, string(target.Env), rc.Workspace.ID, dataEngineCacheScope(target), req)
}
