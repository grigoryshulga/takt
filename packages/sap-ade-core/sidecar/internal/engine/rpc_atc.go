package engine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	"sap-ade-sidecar/internal/agentmcp"
	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/sap"
	"sap-ade-sidecar/internal/views"
)

func (e *Engine) registerATCRPCs() {
	e.registerRPCMap(map[string]rpcHandler{"sap.atc.variants": e.rpcATCVariants, "sap.atc.check": e.rpcATCCheck})
}

func (e *Engine) resolveDefaultATCVariant(prof *ProfileRecord) string {
	_, _, variant := e.resolvePostATCPolicy(prof)
	return variant
}

func (e *Engine) rpcATCVariants(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in, err := decodeRPCChecked[struct{ WorkspaceID, ProfileID, System, TargetEnv string }](raw, "Некорректные параметры запроса вариантов ATC.")
	if err != nil {
		return nil, err
	}
	vp, profRec, _, target, err := e.resolveProfileForRPCWithEnv(ctx, in.WorkspaceID, in.ProfileID, in.System, in.TargetEnv, "sap.atc.variants")
	if err != nil {
		return nil, err
	}
	if target == nil || !policy.IsValidEnvironment(string(target.Env)) {
		return nil, policy.NewLandscapeEnvUnknownError("", "sap.atc.variants")
	}
	return e.fetchATCVariants(ctx, vp, target.Env, profRec)
}

type atcCheckRequest struct {
	WorkspaceID  string                                               `json:"workspaceId"`
	ProfileID    string                                               `json:"profileId"`
	System       string                                               `json:"system"`
	TargetEnv    string                                               `json:"targetEnv"`
	ObjectType   string                                               `json:"objectType"`
	ObjectName   string                                               `json:"objectName"`
	Type         string                                               `json:"type"`
	Name         string                                               `json:"name"`
	Object       *struct{ ObjectType, ObjectName, Type, Name string } `json:"object"`
	Package      string                                               `json:"package"`
	PackageName  string                                               `json:"packageName"`
	Trkorr       string                                               `json:"trkorr"`
	Transport    string                                               `json:"transport"`
	CheckVariant string                                               `json:"checkVariant"`
	Variant      string                                               `json:"variant"`
	Priorities   []string                                             `json:"priorities"`
	MaxPriority  any                                                  `json:"maxPriority"`
}

func parseATCCheckScope(in atcCheckRequest) (sap.ATCScope, error) {
	objType, objName := firstNonEmptyStr(in.ObjectType, in.Type), firstNonEmptyStr(in.ObjectName, in.Name)
	if in.Object != nil {
		objType = firstNonEmptyStr(objType, in.Object.ObjectType, in.Object.Type)
		objName = firstNonEmptyStr(objName, in.Object.ObjectName, in.Object.Name)
	}
	pkg, trkorr := firstNonEmptyStr(in.Package, in.PackageName), firstNonEmptyStr(in.Trkorr, in.Transport)
	hasObj, hasPkg, hasTr := objType != "" || objName != "", pkg != "", trkorr != ""
	scopeCount := 0
	for _, b := range []bool{hasObj, hasPkg, hasTr} {
		if b {
			scopeCount++
		}
	}
	if scopeCount == 0 {
		return sap.ATCScope{}, errors.New("Укажите область проверки ATC: objectType + objectName, package или trkorr.")
	}
	if scopeCount > 1 {
		return sap.ATCScope{}, errors.New("Укажите ровно одну область проверки ATC: object (objectType + objectName), package или trkorr.")
	}
	switch {
	case hasObj:
		if objType == "" || objName == "" {
			return sap.ATCScope{}, errors.New("Для объектной ATC-проверки требуются оба параметра: objectType и objectName.")
		}
		return sap.ATCScope{Kind: sap.ATCScopeObject, ObjectType: sap.NormalizeATCObjectType(objType), ObjectName: strings.ToUpper(strings.TrimSpace(objName))}, nil
	case hasPkg:
		return sap.ATCScope{Kind: sap.ATCScopePackage, Package: strings.ToUpper(strings.TrimSpace(pkg))}, nil
	default:
		tr := strings.ToUpper(strings.TrimSpace(trkorr))
		if !canonical.IsValidTransport(tr) {
			return sap.ATCScope{}, fmt.Errorf("Некорректный номер транспорта CTS для ATC-проверки: %q.", trkorr)
		}
		return sap.ATCScope{Kind: sap.ATCScopeTransport, Trkorr: tr}, nil
	}
}

func (e *Engine) rpcATCCheck(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in, err := decodeRPCChecked[atcCheckRequest](raw, "Некорректные параметры ATC-проверки.")
	if err != nil {
		return nil, err
	}
	scope, err := parseATCCheckScope(in)
	if err != nil {
		return nil, err
	}
	vp, profRec, _, target, err := e.resolveProfileForRPCWithEnv(ctx, in.WorkspaceID, in.ProfileID, in.System, in.TargetEnv, "sap.atc.check")
	if err != nil {
		return nil, err
	}
	if target == nil || !policy.IsValidEnvironment(string(target.Env)) {
		return nil, policy.NewLandscapeEnvUnknownError("", "sap.atc.check")
	}
	return e.runATCCheck(ctx, vp, target.Env, profRec, scope, firstNonEmptyStr(in.CheckVariant, in.Variant), in.Priorities, in.MaxPriority)
}

func (e *Engine) fetchATCVariants(ctx context.Context, vp views.Profile, env policy.Environment, profRec *ProfileRecord) (sap.ATCVariantsResult, error) {
	if e == nil || e.sapBridge == nil {
		return sap.ATCVariantsResult{}, errors.New("SAP bridge is not configured.")
	}
	var (
		rawRes  any
		callErr error
	)
	if toolMeta := findUpstreamTool(e.sapBridge.ListPassthroughTools(ctx, vp), "list_check_variants", "atc_check_variants", "get_check_variants", "sap_list_check_variants"); toolMeta != nil {
		rawRes, callErr = e.sapBridge.CallPassthroughTool(ctx, vp, toolMeta.Name, map[string]any{})
	} else {
		rawRes, callErr = e.sapBridge.CallATCVariantsREST(ctx, vp)
	}
	if callErr != nil {
		return sap.ATCVariantsResult{}, callErr
	}
	return sap.NormalizeATCVariantsResult(rawRes, string(env), vp.System, vp.Client, e.resolveDefaultATCVariant(profRec)), nil
}

func (e *Engine) runATCCheck(ctx context.Context, vp views.Profile, env policy.Environment, profRec *ProfileRecord, scope sap.ATCScope, requestedVariant string, priorities []string, maxPriority any) (sap.ATCCheckResult, error) {
	if e == nil || e.sapBridge == nil {
		return sap.ATCCheckResult{}, errors.New("SAP bridge is not configured.")
	}
	filter, err := sap.BuildATCPriorityFilter(priorities, maxPriority)
	if err != nil {
		return sap.ATCCheckResult{}, err
	}
	effectiveVariant := firstNonEmptyStr(strings.TrimSpace(requestedVariant), e.resolveDefaultATCVariant(profRec))
	rawFindings, detectedVariant, err := e.executeRawATCCheck(ctx, vp, scope, effectiveVariant)
	if err != nil {
		return sap.ATCCheckResult{}, err
	}
	filtered := sap.FilterAndSortATCFindings(rawFindings, filter)
	return sap.ATCCheckResult{
		Summary: sap.ComputeATCSummary(filtered), Variant: firstNonEmptyStr(effectiveVariant, detectedVariant, sap.DefaultATCVariant),
		Scope: scope, Env: string(env), System: vp.System, Client: vp.Client, Findings: filtered,
	}, nil
}

func (e *Engine) executeRawATCCheck(ctx context.Context, vp views.Profile, scope sap.ATCScope, checkVariant string) ([]sap.ATCFinding, string, error) {
	if toolMeta := selectUpstreamATCTool(e.sapBridge.ListPassthroughTools(ctx, vp), scope.Kind); toolMeta != nil {
		if scope.Kind == sap.ATCScopeTransport && !schemaSupportsTransport(toolMeta.InputSchema) {
			return e.runObjectFanoutATC(ctx, vp, toolMeta, "sap_get_transport", map[string]any{"transport": scope.Trkorr}, "inspect transport "+scope.Trkorr, checkVariant)
		}
		if scope.Kind == sap.ATCScopePackage && !schemaSupportsPackage(toolMeta.InputSchema) && (!schemaSupportsObject(toolMeta.InputSchema) || schemaSupportsObjectsArray(toolMeta.InputSchema)) {
			return e.runObjectFanoutATC(ctx, vp, toolMeta, "sap_repository_children", map[string]any{"type": "DEVC", "name": scope.Package}, "list package "+scope.Package, checkVariant)
		}
		rawRes, err := e.sapBridge.CallPassthroughTool(ctx, vp, toolMeta.Name, buildUpstreamATCArgs(toolMeta.InputSchema, scope, checkVariant))
		if err != nil {
			return nil, "", err
		}
		findings, detected := sap.NormalizeATCFindings(rawRes, scope)
		return findings, detected, nil
	}
	rawRes, err := e.sapBridge.CallATCCheckREST(ctx, vp, scope, checkVariant)
	if err != nil {
		return nil, "", err
	}
	findings, detected := sap.NormalizeATCFindings(rawRes, scope)
	return findings, detected, nil
}

func findUpstreamTool(tools []sap.MCPPassthroughTool, names ...string) *sap.MCPPassthroughTool {
	for _, want := range names {
		for i := range tools {
			if tools[i].Name == want {
				t := tools[i]
				return &t
			}
		}
	}
	return nil
}

func selectUpstreamATCTool(tools []sap.MCPPassthroughTool, scopeKind string) *sap.MCPPassthroughTool {
	if t := findUpstreamTool(tools, "atc_check", "run_atc_check"); t != nil {
		return t
	}
	var pred func(map[string]any) bool
	if scopeKind == sap.ATCScopeTransport {
		pred = schemaSupportsTransport
	} else if scopeKind == sap.ATCScopePackage {
		pred = schemaSupportsPackage
	}
	if pred != nil {
		for _, name := range []string{"code_inspector_check", "atc_result"} {
			if t := findUpstreamTool(tools, name); t != nil && pred(t.InputSchema) {
				return t
			}
		}
	}
	return findUpstreamTool(tools, "code_inspector_check", "atc_result")
}

func schemaHasAnyProp(schema map[string]any, keys ...string) bool {
	props, _ := schema["properties"].(map[string]any)
	for _, k := range keys {
		if _, ok := props[k]; ok {
			return true
		}
	}
	return false
}

func schemaSupportsTransport(s map[string]any) bool {
	return schemaHasAnyProp(s, "trkorr", "transport", "transportNumber", "request", "transportRequest")
}
func schemaSupportsPackage(s map[string]any) bool {
	return schemaHasAnyProp(s, "package", "packageName", "devclass")
}
func schemaSupportsObjectsArray(s map[string]any) bool {
	return schemaHasAnyProp(s, "objects") && !schemaHasAnyProp(s, "objectName", "objName", "name")
}
func schemaSupportsObject(s map[string]any) bool {
	return schemaHasAnyProp(s, "objectName", "objName", "name") || schemaSupportsObjectsArray(s)
}

func buildUpstreamATCArgs(schema map[string]any, scope sap.ATCScope, checkVariant string) map[string]any {
	args := map[string]any{}
	setObj := func(objType, objName string) {
		if schemaSupportsObjectsArray(schema) {
			args["objects"] = []map[string]any{{"objectType": objType, "objectName": objName}}
		} else {
			args[resolveSchemaParamKey(schema, "objectType", "objectType", "objType", "objtype", "type")] = objType
			args[resolveSchemaParamKey(schema, "objectName", "objectName", "objName", "objname", "name")] = objName
		}
	}
	switch scope.Kind {
	case sap.ATCScopeObject:
		setObj(sap.NormalizeATCObjectType(scope.ObjectType), strings.ToUpper(strings.TrimSpace(scope.ObjectName)))
	case sap.ATCScopePackage:
		if schemaSupportsPackage(schema) || len(schema) == 0 {
			args[resolveSchemaParamKey(schema, "package", "package", "packageName", "devclass")] = strings.ToUpper(strings.TrimSpace(scope.Package))
		} else {
			setObj("DEVC", strings.ToUpper(strings.TrimSpace(scope.Package)))
		}
	case sap.ATCScopeTransport:
		args[resolveSchemaParamKey(schema, "trkorr", "trkorr", "transport", "transportNumber", "request", "transportRequest")] = strings.ToUpper(strings.TrimSpace(scope.Trkorr))
	}
	if v := strings.TrimSpace(checkVariant); v != "" {
		args[resolveSchemaParamKey(schema, "checkVariant", "checkVariant", "variant", "check_variant", "chkvname")] = v
	}
	return args
}

func (e *Engine) runObjectFanoutATC(ctx context.Context, vp views.Profile, toolMeta *sap.MCPPassthroughTool, listTool string, listArgs map[string]any, errCtx, checkVariant string) ([]sap.ATCFinding, string, error) {
	listRes, err := e.sapBridge.ReadTool(ctx, vp, listTool, listArgs)
	if err != nil {
		return nil, "", fmt.Errorf("failed to %s for ATC check: %w", errCtx, err)
	}
	rows := extractMapRowsOrEmpty(listRes["objects"])
	targets, seen := make([]sap.ATCScope, 0, len(rows)), make(map[string]bool, len(rows))
	for _, om := range rows {
		t := sap.NormalizeATCObjectType(firstNonEmptyStr(strFromMap(om, "object"), strFromMap(om, "type"), strFromMap(om, "objectType")))
		n := strings.ToUpper(firstNonEmptyStr(strFromMap(om, "objName"), strFromMap(om, "name"), strFromMap(om, "objectName")))
		if t == "" || n == "" || t == "DEVC" || seen[t+":"+n] {
			continue
		}
		seen[t+":"+n] = true
		targets = append(targets, sap.ATCScope{Kind: sap.ATCScopeObject, ObjectType: t, ObjectName: n})
	}
	return e.fanoutATCCheckObjects(ctx, vp, toolMeta, targets, checkVariant)
}

func (e *Engine) fanoutATCCheckObjects(ctx context.Context, vp views.Profile, toolMeta *sap.MCPPassthroughTool, targets []sap.ATCScope, checkVariant string) ([]sap.ATCFinding, string, error) {
	if len(targets) == 0 {
		return []sap.ATCFinding{}, checkVariant, nil
	}
	var (
		all      []sap.ATCFinding
		detected string
		firstErr error
	)
	if schemaSupportsObjectsArray(toolMeta.InputSchema) {
		varKey, trimmedVariant := resolveSchemaParamKey(toolMeta.InputSchema, "checkVariant", "checkVariant", "variant", "check_variant", "chkvname"), strings.TrimSpace(checkVariant)
		for chunk := range slices.Chunk(targets, 50) {
			objs := make([]map[string]any, len(chunk))
			for i, tgt := range chunk {
				objs[i] = map[string]any{"objectType": sap.NormalizeATCObjectType(tgt.ObjectType), "objectName": strings.ToUpper(strings.TrimSpace(tgt.ObjectName))}
			}
			args := map[string]any{"objects": objs}
			setIfNonEmpty(args, varKey, trimmedVariant)
			rawRes, err := e.sapBridge.CallPassthroughTool(ctx, vp, toolMeta.Name, args)
			if err != nil {
				if firstErr == nil {
					firstErr = err
				}
				continue
			}
			fallbackScope := sap.ATCScope{}
			if len(chunk) == 1 {
				fallbackScope = chunk[0]
			}
			fList, det := sap.NormalizeATCFindings(rawRes, fallbackScope)
			all, detected = append(all, fList...), firstNonEmptyStr(detected, det)
		}
	} else {
		type itemRes struct {
			findings []sap.ATCFinding
			det      string
			err      error
		}
		results := parallelMap(targets, 4, func(_ int, sc sap.ATCScope) itemRes {
			rawRes, err := e.sapBridge.CallPassthroughTool(ctx, vp, toolMeta.Name, buildUpstreamATCArgs(toolMeta.InputSchema, sc, checkVariant))
			if err != nil {
				return itemRes{err: err}
			}
			fList, det := sap.NormalizeATCFindings(rawRes, sc)
			return itemRes{findings: fList, det: det}
		})
		for _, r := range results {
			if r.err != nil {
				if firstErr == nil {
					firstErr = r.err
				}
				continue
			}
			all, detected = append(all, r.findings...), firstNonEmptyStr(detected, r.det)
		}
	}
	if firstErr != nil && len(all) == 0 {
		return nil, "", firstErr
	}
	return all, detected, nil
}

func (b *engineMCPBackend) toolATCVariants(ctx context.Context, scope *agentmcp.Scope, args map[string]any) (any, error) {
	_, target, err := b.loadReadTarget(ctx, scope, args, "sap_atc_variants")
	if err != nil {
		return nil, err
	}
	return b.engine.fetchATCVariants(ctx, target.Profile, target.Env, target.ProfileRec)
}

func (b *engineMCPBackend) toolATCCheck(ctx context.Context, scope *agentmcp.Scope, args map[string]any) (any, error) {
	in := atcCheckRequest{
		ObjectType: strFromMap(args, "objectType"), ObjectName: strFromMap(args, "objectName"),
		Package: strFromMap(args, "package"), Trkorr: strFromMap(args, "trkorr"), CheckVariant: strFromMap(args, "checkVariant"),
		Priorities: stringSliceFromAny(args["priorities"]), MaxPriority: args["maxPriority"], TargetEnv: strFromMap(args, "targetEnv"),
	}
	atcScope, err := parseATCCheckScope(in)
	if err != nil {
		return nil, err
	}
	_, target, err := b.loadReadTarget(ctx, scope, args, "sap_atc_check")
	if err != nil {
		return nil, err
	}
	agentmcp.ReportTaskProgress(ctx, 10, 100, fmt.Sprintf("Running ATC check (%s) on %s", atcScope.Kind, target.Env))
	return b.engine.runATCCheck(ctx, target.Profile, target.Env, target.ProfileRec, atcScope, in.CheckVariant, in.Priorities, in.MaxPriority)
}
