package engine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"regexp"
	"strings"
	"sync"

	"sap-ade-sidecar/internal/domain/abap"
	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/views"
)

var reCompareMethodName = regexp.MustCompile(`^(?:[A-Za-z_/][A-Za-z0-9_/]{0,29}~)?[A-Za-z_][A-Za-z0-9_]{0,29}$`)

type SapCompareEnvsParams struct {
	WorkspaceID string `json:"workspaceId,omitempty"`
	ProfileID   string `json:"profileId,omitempty"`
	System      string `json:"system,omitempty"`
	SourceEnv   string `json:"sourceEnv,omitempty"`
	TargetEnv   string `json:"targetEnv"`
	ObjectType  string `json:"objectType"`
	ObjectName  string `json:"objectName"`
	Method      string `json:"method,omitempty"`
}
type SapCompareEnvsSide struct {
	Env    string `json:"env"`
	System string `json:"system"`
	Client string `json:"client"`
	Exists bool   `json:"exists"`
	Source string `json:"source"`
	Etag   string `json:"etag"`
}
type SapCompareEnvsResult struct {
	ObjectType  string             `json:"objectType"`
	ObjectName  string             `json:"objectName"`
	Method      string             `json:"method,omitempty"`
	SourceEnv   string             `json:"sourceEnv"`
	TargetEnv   string             `json:"targetEnv"`
	Source      SapCompareEnvsSide `json:"source"`
	Target      SapCompareEnvsSide `json:"target"`
	Identical   bool               `json:"identical"`
	Additions   int                `json:"additions"`
	Deletions   int                `json:"deletions"`
	UnifiedDiff string             `json:"unifiedDiff"`
}

func (e *Engine) registerWave2RPCs() {
	e.registerRPCMap(map[string]rpcHandler{"sap.compare.envs": e.rpcCompareEnvs})
}
func (e *Engine) rpcCompareEnvs(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in, err := decodeRPCChecked[SapCompareEnvsParams](raw, "Некорректные параметры запроса сравнения контуров.")
	if err != nil {
		return nil, err
	}
	if e == nil || e.sapBridge == nil {
		return nil, errors.New("SAP bridge is not configured.")
	}
	rawTargetEnv := strings.TrimSpace(in.TargetEnv)
	if rawTargetEnv == "" {
		return nil, errors.New("Укажите целевой контур targetEnv (DEV, TEST или PRD).")
	}
	targetEnv, _, err := parseTargetEnv(rawTargetEnv)
	if err != nil {
		return nil, err
	}
	var sourceEnv policy.Environment
	if s := strings.TrimSpace(in.SourceEnv); s != "" {
		if sourceEnv, _, err = parseTargetEnv(s); err != nil {
			return nil, err
		}
	}
	objType := normalizeSourceObjectTypeForNav(in.ObjectType)
	if objType == "" {
		return nil, fmt.Errorf("Неподдерживаемый тип объекта для сравнения контуров: %q (поддерживаются CLASS, INTERFACE, REPORT, INCLUDE, FUNCTION).", in.ObjectType)
	}
	objName, err := validateSapObjectName(strings.TrimSpace(in.ObjectName), "объекта SAP", 40)
	if err != nil {
		return nil, err
	}
	method := strings.ToUpper(strings.TrimSpace(in.Method))
	if method != "" {
		if objType != "CLASS" {
			return nil, errors.New("Параметр method допустим только для объектов типа CLASS.")
		}
		if !reCompareMethodName.MatchString(method) {
			return nil, fmt.Errorf("Некорректное имя метода класса: %q.", in.Method)
		}
	}
	srcVP, _, _, srcTarget, err := e.resolveProfileForRPCWithEnv(ctx, in.WorkspaceID, in.ProfileID, in.System, string(sourceEnv), "sap.compare.envs")
	if err != nil {
		return nil, err
	}
	tgtVP, _, _, tgtTarget, err := e.resolveProfileForRPCWithEnv(ctx, in.WorkspaceID, in.ProfileID, in.System, string(targetEnv), "sap.compare.envs")
	if err != nil {
		return nil, err
	}
	canonSourceEnv, canonTargetEnv := string(resolvedCanonicalEnv(srcVP, srcTarget)), string(resolvedCanonicalEnv(tgtVP, tgtTarget))
	readArgs := map[string]any{"type": objType, "name": objName}
	setIfNonEmpty(readArgs, "method", method)
	if objType == "FUNCTION" {
		readArgs["state"] = "ACTIVE"
	}
	var srcSide, tgtSide SapCompareEnvsSide
	var srcErr, tgtErr error
	var wg sync.WaitGroup
	goRun(&wg, func() { srcSide, srcErr = e.readCompareEnvSide(ctx, srcVP, canonSourceEnv, maps.Clone(readArgs)) })
	goRun(&wg, func() { tgtSide, tgtErr = e.readCompareEnvSide(ctx, tgtVP, canonTargetEnv, maps.Clone(readArgs)) })
	wg.Wait()
	if srcErr != nil {
		return nil, srcErr
	}
	if tgtErr != nil {
		return nil, tgtErr
	}
	identical := srcSide.Exists == tgtSide.Exists && srcSide.Source == tgtSide.Source
	var unifiedDiff string
	var additions, deletions int
	if !identical {
		diffLabel := objName
		if method != "" {
			diffLabel += "." + method
		}
		unifiedDiff = abap.UnifiedDiffWithFallback(tgtSide.Source, srcSide.Source, diffLabel, abap.DiffBudget{})
		additions, deletions = countUnifiedDiffLines(unifiedDiff)
	}
	return SapCompareEnvsResult{
		ObjectType: objType, ObjectName: objName, Method: method,
		SourceEnv: canonSourceEnv, TargetEnv: canonTargetEnv, Source: srcSide, Target: tgtSide,
		Identical: identical, Additions: additions, Deletions: deletions, UnifiedDiff: unifiedDiff,
	}, nil
}
func (e *Engine) readCompareEnvSide(ctx context.Context, vp views.Profile, env string, args map[string]any) (SapCompareEnvsSide, error) {
	side := SapCompareEnvsSide{Env: env, System: vp.System, Client: vp.Client}
	res, err := e.sapBridge.ReadTool(ctx, vp, "sap_read_source", args)
	if err != nil {
		if isCompareEnvNotFoundError(err) {
			return side, nil
		}
		return side, err
	}
	side.Exists, side.Etag = true, strFromMap(res, "etag")
	if lines := stringSliceFromAny(res["lines"]); lines != nil {
		side.Source = strings.Join(lines, "\n")
	} else if s, ok := res["source"].(string); ok {
		side.Source = s
	}
	return side, nil
}
func isCompareEnvNotFoundError(err error) bool {
	if isSAPNotFoundError(err) {
		return true
	}
	code := extractSAPErrorCode(err)
	return code == "GATEWAY_404" || code == "METHOD_NOT_FOUND" || code == "COMPONENT_NOT_FOUND"
}
func countUnifiedDiffLines(diff string) (additions, deletions int) {
	inHunk := false
	for line := range strings.SplitSeq(diff, "\n") {
		if strings.HasPrefix(line, "@@ ") {
			inHunk = true
		} else if inHunk && !strings.HasPrefix(line, "+++") && !strings.HasPrefix(line, "---") {
			if strings.HasPrefix(line, "+") {
				additions++
			} else if strings.HasPrefix(line, "-") {
				deletions++
			}
		}
	}
	return
}
