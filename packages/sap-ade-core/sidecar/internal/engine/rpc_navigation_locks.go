package engine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"regexp"
	"strings"

	"sap-ade-sidecar/internal/abapoutline"
	"sap-ade-sidecar/internal/domain/abap"
	"sap-ade-sidecar/internal/domain/failure"
	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/operations"
	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/sap"
	"sap-ade-sidecar/internal/views"
)

const (
	maxTypeMetadataTargets = 10
	typeMetadataMaxWorkers = 4
	maxOutlineFileBytes    = 4 * 1024 * 1024
)

var (
	reNavSourceName      = regexp.MustCompile(`^(?:/[A-Za-z0-9_]+/)?[A-Za-z0-9_$<>=]+$`)
	reNavDDICName        = regexp.MustCompile(`^(?:/[A-Za-z0-9_]+/)?[A-Za-z_][A-Za-z0-9_]*$`)
	reNavIncludeStmt     = regexp.MustCompile(`(?i)(?:^|[\s.:])INCLUDE\s+([A-Za-z0-9_/<>]+)`)
	reNavCallFuncStmt    = regexp.MustCompile(`(?i)\bCALL\s+FUNCTION\s+'([^']+)'`)
	reNavPerformStmt     = regexp.MustCompile(`(?i)\bPERFORM\s+([A-Za-z0-9_]+)`)
	reNavRefToDecl       = regexp.MustCompile(`(?i)\b(?:TYPE|LIKE)(?:\s+(?:(?:STANDARD|SORTED|HASHED|ANY|INDEX)\s+)?TABLE\s+OF)?\s+REF\s+TO\b`)
	reNavDDICDecl        = regexp.MustCompile(`(?i)\b(?:TYPE\s+(?:(?:STANDARD|SORTED|HASHED|ANY|INDEX)\s+)?TABLE\s+OF|TYPE\s+RANGE\s+OF|TYPE\s+LINE\s+OF|LIKE\s+LINE\s+OF|LIKE\s+TABLE\s+OF|TYPE|LIKE|TABLES|STRUCTURE|LINE\s+OF)\b`)
	reNavDDICAfterKw     = regexp.MustCompile(`(?i)\b(?:TYPE\s+(?:(?:STANDARD|SORTED|HASHED|ANY|INDEX)\s+)?TABLE\s+OF|TYPE\s+RANGE\s+OF|TYPE\s+LINE\s+OF|LIKE\s+LINE\s+OF|LIKE\s+TABLE\s+OF|INCLUDE\s+STRUCTURE|INCLUDE\s+TYPE|TYPE|LIKE|TABLES\s*:?|STRUCTURE)\s+((?:/[A-Za-z0-9_]+/)?[A-Za-z_][A-Za-z0-9_]*(?:-[A-Za-z_][A-Za-z0-9_]*)?)`)
	reNavTableField      = regexp.MustCompile(`(?:^|[^A-Za-z0-9_/>-])((?:/[A-Za-z0-9_]+/)?[A-Za-z_][A-Za-z0-9_]*)-([A-Za-z_][A-Za-z0-9_]*)(?:$|[^A-Za-z0-9_>-])`)
	reNavInterfaceClause = regexp.MustCompile(`(?i)\bINTERFACES\s*:?\s+((?:/[A-Za-z0-9_]+/)?[A-Za-z_][A-Za-z0-9_]*)`)

	ddicDescTables = map[string][2]string{
		"TABL": {"DD02V", "DD03P"}, "DTEL": {"DD04V", ""}, "DOMA": {"DD01V", ""}, "TTYP": {"DD40V", ""}, "VIEW": {"DD25V", "DD27P"},
	}
)

func (e *Engine) registerNavigationLocksRPCs() {
	e.registerRPCMap(map[string]rpcHandler{
		"sap.navigation.outline": e.rpcNavigationOutline, "sap.navigation.resolve": e.rpcNavigationResolve,
		"sap.navigation.typeMetadata": e.rpcNavigationTypeMetadata, "sap.locks.status": e.rpcLocksStatus,
	})
}

func (b *SAPBridge) ReadLockStatus(ctx context.Context, profile views.Profile, objectType, objectName string) (*sap.LockStatusResponse, error) {
	if b == nil || b.pool == nil {
		return nil, errors.New("SAP bridge is not configured.")
	}
	raw, err := b.withViewReadLease(ctx, profile, "", true, func(m string) error { return &operations.SAPError{Message: m} }, func(wf *sap.Workflow, redact func(string) string) (any, error) {
		res, err := wf.API.ReadLockStatus(ctx, objectType, objectName)
		if err != nil {
			var te *sap.ToolError
			if errors.As(err, &te) {
				return nil, &operations.SAPError{SAPCode: te.Code, Message: redact(te.Message), Cause: err}
			}
			return nil, &operations.SAPError{Message: redact(err.Error()), Cause: err}
		}
		return res, nil
	})
	if err != nil {
		return nil, err
	}
	resp, _ := raw.(*sap.LockStatusResponse)
	return resp, nil
}

type SapNavigationOutlineParams struct {
	WorkspaceID string  `json:"workspaceId,omitempty"`
	Source      *string `json:"source,omitempty"`
	Filename    string  `json:"filename,omitempty"`
	ObjectType  string  `json:"objectType,omitempty"`
	ObjectName  string  `json:"objectName,omitempty"`
}
type SapNavigationResolveParams struct {
	WorkspaceID string `json:"workspaceId,omitempty"`
	ProfileID   string `json:"profileId,omitempty"`
	System      string `json:"system,omitempty"`
	TargetEnv   string `json:"targetEnv,omitempty"`
	ObjectType  string `json:"objectType,omitempty"`
	ObjectName  string `json:"objectName,omitempty"`
	Symbol      string `json:"symbol,omitempty"`
	LineText    string `json:"lineText,omitempty"`
	PreferDdic  bool   `json:"preferDdic,omitempty"`
}
type SapNavigationResolveResult struct {
	Found       bool   `json:"found"`
	Source      string `json:"source"`
	Env         string `json:"env"`
	System      string `json:"system"`
	Client      string `json:"client"`
	TargetType  string `json:"targetType,omitempty"`
	TargetName  string `json:"targetName,omitempty"`
	Method      string `json:"method,omitempty"`
	Line        *int   `json:"line,omitempty"`
	Field       string `json:"field,omitempty"`
	Description string `json:"description,omitempty"`
	Reason      string `json:"reason,omitempty"`
}
type SapNavigationTypeMetadataTarget struct {
	ObjectType string `json:"objectType"`
	ObjectName string `json:"objectName"`
}
type SapNavigationTypeMetadataParams struct {
	WorkspaceID   string                            `json:"workspaceId,omitempty"`
	ProfileID     string                            `json:"profileId,omitempty"`
	System        string                            `json:"system,omitempty"`
	TargetEnv     string                            `json:"targetEnv,omitempty"`
	Targets       []SapNavigationTypeMetadataTarget `json:"targets"`
	IncludeSource bool                              `json:"includeSource,omitempty"`
}
type SapNavigationTypeMetadataItem struct {
	ObjectType string   `json:"objectType"`
	ObjectName string   `json:"objectName"`
	Found      bool     `json:"found"`
	Superclass string   `json:"superclass,omitempty"`
	Interfaces []string `json:"interfaces"`
	Source     string   `json:"source,omitempty"`
	Error      string   `json:"error,omitempty"`
}
type SapNavigationTypeMetadataResult struct {
	Env    string                          `json:"env"`
	System string                          `json:"system"`
	Client string                          `json:"client"`
	Items  []SapNavigationTypeMetadataItem `json:"items"`
}
type SapLocksStatusParams struct {
	WorkspaceID string `json:"workspaceId,omitempty"`
	ProfileID   string `json:"profileId,omitempty"`
	System      string `json:"system,omitempty"`
	TargetEnv   string `json:"targetEnv,omitempty"`
	ObjectType  string `json:"objectType"`
	ObjectName  string `json:"objectName"`
}
type SapLocksStatusResult struct {
	Env         string  `json:"env"`
	System      string  `json:"system"`
	Client      string  `json:"client"`
	ObjectType  string  `json:"objectType"`
	ObjectName  string  `json:"objectName"`
	Supported   bool    `json:"supported"`
	Locked      bool    `json:"locked"`
	Ownership   string  `json:"ownership"`
	OwnLock     bool    `json:"ownLock"`
	ForeignLock bool    `json:"foreignLock"`
	Owner       *string `json:"owner"`
	Transaction *string `json:"transaction,omitempty"`
	Since       *string `json:"since,omitempty"`
	LockObject  *string `json:"lockObject,omitempty"`
}

func resolvedCanonicalEnv(vp views.Profile, target *ResolvedLandscapeTarget) policy.Environment {
	raw := vp.Env
	if target != nil && target.Env != "" {
		raw = string(target.Env)
	}
	if norm, ok := policy.NormalizeEnvironment(raw); ok {
		return norm
	}
	return policy.EnvUnknown
}
func (e *Engine) rpcNavigationOutline(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in, err := decodeRPCChecked[SapNavigationOutlineParams](raw, "Некорректные параметры запроса outline.")
	if err != nil {
		return nil, err
	}
	opts := abapoutline.Options{Filename: strings.TrimSpace(in.Filename), ObjectType: strings.TrimSpace(in.ObjectType), ObjectName: strings.TrimSpace(in.ObjectName)}
	if in.Source != nil && *in.Source != "" {
		return abapoutline.ParseCached(*in.Source, opts), nil
	}
	if wsID := strings.TrimSpace(in.WorkspaceID); opts.Filename != "" && wsID != "" {
		src, err := e.readOutlineWorktreeFile(ctx, wsID, opts.Filename)
		if err != nil {
			return nil, err
		}
		return abapoutline.ParseCached(src, opts), nil
	}
	if in.Source != nil {
		return abapoutline.Parse("", opts), nil
	}
	if opts.Filename != "" {
		return nil, errors.New("Укажите workspaceId для чтения локального файла.")
	}
	return nil, errors.New("Укажите source или пару filename и workspaceId для построения outline.")
}
func (e *Engine) readOutlineWorktreeFile(ctx context.Context, workspaceID, relPath string) (string, error) {
	normalized := strings.TrimSpace(relPath)
	if !abap.ValidRelativePath(normalized, 1024) {
		return "", fmt.Errorf("Некорректный относительный путь файла outline: %q.", relPath)
	}
	ws, err := e.findLocalWorkspaceByID(ctx, workspaceID)
	if err != nil {
		return "", err
	}
	f, st, _, closeFn, err := openWorktreeRegularFile(ws.Path, normalized, "Файл outline должен быть обычным файлом внутри worktree.")
	if errors.Is(err, os.ErrNotExist) {
		return "", fmt.Errorf("Файл outline не найден: %q.", normalized)
	}
	if err != nil {
		return "", err
	}
	defer closeFn()
	if st.Size() > maxOutlineFileBytes {
		return "", fmt.Errorf("Файл outline превышает лимит %d байт.", maxOutlineFileBytes)
	}
	data, err := io.ReadAll(io.LimitReader(f, maxOutlineFileBytes+1))
	if err != nil {
		return "", err
	}
	if len(data) > maxOutlineFileBytes {
		return "", fmt.Errorf("Файл outline превышает лимит %d байт.", maxOutlineFileBytes)
	}
	return string(data), nil
}
func (e *Engine) rpcNavigationResolve(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in, err := decodeRPCChecked[SapNavigationResolveParams](raw, "Некорректные параметры запроса навигации.")
	if err != nil {
		return nil, err
	}
	symbol, lineText := strings.TrimSpace(in.Symbol), strings.TrimSpace(in.LineText)
	if symbol == "" && lineText == "" {
		return nil, errors.New("Укажите symbol или lineText для разрешения перехода.")
	}
	if e == nil || e.sapBridge == nil {
		return nil, errors.New("SAP bridge is not configured.")
	}
	vp, _, _, target, err := e.resolveProfileForRPCWithEnv(ctx, in.WorkspaceID, in.ProfileID, in.System, in.TargetEnv, "sap.navigation.resolve")
	if err != nil {
		return nil, err
	}
	base := SapNavigationResolveResult{Env: string(resolvedCanonicalEnv(vp, target)), System: vp.System, Client: vp.Client}
	tryDef := func() (SapNavigationResolveResult, bool, error) {
		args := buildDefinitionToolArgs(in.ObjectType, in.ObjectName, symbol, lineText)
		if len(args) == 0 {
			return base, false, nil
		}
		res, err := e.sapBridge.ReadTool(ctx, vp, "sap_definition", args)
		if err != nil {
			if isSAPNotFoundError(err) {
				return base, false, nil
			}
			return base, false, err
		}
		tType, tName := strings.ToUpper(strings.TrimSpace(strFromMap(res, "targetType"))), strings.ToUpper(strings.TrimSpace(strFromMap(res, "targetName")))
		if tType == "" || tName == "" {
			return base, false, nil
		}
		out := base
		out.Found, out.Source, out.TargetType, out.TargetName, out.Method = true, "definition", tType, tName, strings.TrimSpace(strFromMap(res, "method"))
		if v := intFromAny(res["line"]); v > 0 {
			out.Line = &v
		}
		return out, true, nil
	}
	tryDDIC := func() (SapNavigationResolveResult, bool, error) {
		baseName, fieldName, ok := extractDDICCandidate(symbol, lineText)
		if !ok {
			return base, false, nil
		}
		return e.resolveDDICNavigation(ctx, vp, base, baseName, fieldName)
	}
	steps := []func() (SapNavigationResolveResult, bool, error){tryDef, tryDDIC}
	if !isDefinitionFirstContext(symbol, lineText) && isDDICContext(in.PreferDdic, symbol, lineText) {
		steps = []func() (SapNavigationResolveResult, bool, error){tryDDIC}
	}
	for _, step := range steps {
		if res, found, err := step(); err != nil {
			return nil, err
		} else if found {
			return res, nil
		}
	}
	base.Source, base.Reason = "none", "Символ не найден в репозитории и DDIC."
	return base, nil
}
func (e *Engine) resolveDDICNavigation(ctx context.Context, vp views.Profile, base SapNavigationResolveResult, baseName, fieldName string) (SapNavigationResolveResult, bool, error) {
	kinds := []string{"TABL", "STRUCTURE", "TTYP", "DTEL", "DOMA", "VIEW"}
	if fieldName != "" {
		kinds = []string{"TABL", "STRUCTURE", "VIEW"}
	}
	for _, kind := range kinds {
		if (kind == "TABL" || kind == "VIEW") && len(baseName) > 16 {
			continue
		}
		res, err := e.sapBridge.ReadTool(ctx, vp, "sap_read_ddic", map[string]any{"type": kind, "name": baseName})
		if err != nil {
			if isDDICTryNextError(err) {
				continue
			}
			return base, false, err
		}
		out := base
		out.Found, out.Source, out.TargetType, out.TargetName, out.Field, out.Description = true, "ddic", kind, baseName, fieldName, extractDDICDescription(res, kind, fieldName)
		if kind == "STRUCTURE" {
			out.TargetType = "STRU"
		}
		return out, true, nil
	}
	tblRes, err := e.sapBridge.ReadTool(ctx, vp, "sap_table_definition", map[string]any{"name": baseName})
	if err != nil {
		if isDDICTryNextError(err) {
			return base, false, nil
		}
		return base, false, err
	}
	base.Found, base.Source, base.TargetType, base.TargetName, base.Field, base.Description = true, "ddic", "TABL", baseName, fieldName, findRowDesc(tblRes["fields"], fieldName, "fieldname", "description")
	return base, true, nil
}
func (e *Engine) rpcNavigationTypeMetadata(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in, err := decodeRPCChecked[SapNavigationTypeMetadataParams](raw, "Некорректные параметры запроса метаданных типов.")
	if err != nil {
		return nil, err
	}
	if len(in.Targets) == 0 {
		return nil, errors.New("Укажите хотя бы один целевой объект в targets.")
	}
	if len(in.Targets) > maxTypeMetadataTargets {
		return nil, fmt.Errorf("Превышен лимит targets (%d > %d).", len(in.Targets), maxTypeMetadataTargets)
	}
	if e == nil || e.sapBridge == nil {
		return nil, errors.New("SAP bridge is not configured.")
	}
	deduped, seen := make([]SapNavigationTypeMetadataTarget, 0, len(in.Targets)), map[string]struct{}{}
	for _, tgt := range in.Targets {
		normType, ok := normalizeTypeMetadataObjectType(tgt.ObjectType)
		if !ok {
			return nil, fmt.Errorf("Неподдерживаемый objectType для метаданных типа: %q (поддерживаются CLASS, INTERFACE).", tgt.ObjectType)
		}
		normName := strings.ToUpper(strings.TrimSpace(tgt.ObjectName))
		if normName == "" {
			return nil, errors.New("Поле objectName в targets не может быть пустым.")
		}
		if key := normType + ":" + normName; !hasKey(seen, key) {
			seen[key] = struct{}{}
			deduped = append(deduped, SapNavigationTypeMetadataTarget{ObjectType: normType, ObjectName: normName})
		}
	}
	vp, _, _, target, err := e.resolveProfileForRPCWithEnv(ctx, in.WorkspaceID, in.ProfileID, in.System, in.TargetEnv, "sap.navigation.typeMetadata")
	if err != nil {
		return nil, err
	}
	items := parallelMap(deduped, typeMetadataMaxWorkers, func(_ int, t SapNavigationTypeMetadataTarget) SapNavigationTypeMetadataItem {
		if ctx.Err() != nil {
			return SapNavigationTypeMetadataItem{ObjectType: t.ObjectType, ObjectName: t.ObjectName, Interfaces: []string{}, Error: ctx.Err().Error()}
		}
		return e.fetchTypeMetadataItem(ctx, vp, t.ObjectType, t.ObjectName, in.IncludeSource)
	})
	return SapNavigationTypeMetadataResult{Env: string(resolvedCanonicalEnv(vp, target)), System: vp.System, Client: vp.Client, Items: items}, nil
}
func (e *Engine) fetchTypeMetadataItem(ctx context.Context, vp views.Profile, objType, name string, includeSource bool) SapNavigationTypeMetadataItem {
	item := SapNavigationTypeMetadataItem{ObjectType: objType, ObjectName: name, Interfaces: []string{}}
	readSrc := func(args map[string]any) (string, error) {
		res, err := e.sapBridge.ReadTool(ctx, vp, "sap_read_source", args)
		return joinSourceLines(res["lines"]), err
	}
	if objType == "CLASS" {
		ov, err := e.sapBridge.ReadTool(ctx, vp, "sap_class_overview", map[string]any{"name": name})
		if err != nil {
			if !isSAPNotFoundError(err) {
				item.Error = err.Error()
			}
			return item
		}
		if exists, ok := ov["exists"].(bool); ok && !exists {
			return item
		}
		item.Found, item.Superclass, item.Interfaces = true, strings.ToUpper(strings.TrimSpace(firstNonEmptyStr(strFromMap(ov, "superClass"), strFromMap(ov, "superclass")))), extractNamedList(ov["interfaces"])
		if includeSource {
			var sections []string
			for _, sec := range []string{"public", "protected", "private"} {
				if joined, err := readSrc(map[string]any{"type": "CLASS", "name": name, "section": sec}); err == nil && joined != "" {
					sections = append(sections, joined)
				}
			}
			if len(sections) > 0 {
				item.Source = strings.Join(sections, "\n")
			} else if out, err := e.sapBridge.ReadTool(ctx, vp, "sap_outline", map[string]any{"type": "CLASS", "name": name}); err == nil && boolFromMap(out, "exists") {
				item.Source = buildOutlineDeclarationsSource("CLASS", name, item.Superclass, item.Interfaces, out)
			}
			if item.Source == "" {
				item.Source, _ = readSrc(map[string]any{"type": "CLASS", "name": name})
			}
		}
		return item
	}
	if out, err := e.sapBridge.ReadTool(ctx, vp, "sap_outline", map[string]any{"type": "INTERFACE", "name": name}); err == nil {
		if !boolFromMap(out, "exists") {
			return item
		}
		item.Found, item.Interfaces = true, extractNamedList(out["interfaces"])
		if includeSource {
			if src, sErr := readSrc(map[string]any{"type": "INTERFACE", "name": name}); sErr == nil {
				item.Source = src
				if len(item.Interfaces) == 0 && src != "" {
					item.Interfaces = extractInterfacesFromABAPSource(src)
				}
			} else {
				item.Source = buildOutlineDeclarationsSource("INTERFACE", name, "", item.Interfaces, out)
			}
		}
		return item
	} else if !isSAPNotFoundError(err) {
		item.Error = err.Error()
		return item
	}
	src, sErr := readSrc(map[string]any{"type": "INTERFACE", "name": name})
	if sErr != nil {
		if !isSAPNotFoundError(sErr) {
			item.Error = sErr.Error()
		}
		return item
	}
	item.Found, item.Interfaces = true, extractInterfacesFromABAPSource(src)
	if includeSource {
		item.Source = src
	}
	return item
}
func (e *Engine) rpcLocksStatus(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in, err := decodeRPCChecked[SapLocksStatusParams](raw, "Некорректные параметры запроса статуса блокировок SM12.")
	if err != nil {
		return nil, err
	}
	rawType, objName := strings.ToUpper(strings.TrimSpace(in.ObjectType)), strings.ToUpper(strings.TrimSpace(in.ObjectName))
	if rawType == "" || objName == "" {
		return nil, errors.New("Укажите непустые objectType и objectName для проверки блокировок SM12.")
	}
	if e == nil || e.sapBridge == nil {
		return nil, errors.New("SAP bridge is not configured.")
	}
	vp, _, _, target, err := e.resolveProfileForRPCWithEnv(ctx, in.WorkspaceID, in.ProfileID, in.System, in.TargetEnv, "sap.locks.status")
	if err != nil {
		return nil, err
	}
	env, normType := string(resolvedCanonicalEnv(vp, target)), normalizeSourceObjectTypeForNav(rawType)
	if normType == "" {
		return SapLocksStatusResult{Env: env, System: vp.System, Client: vp.Client, ObjectType: rawType, ObjectName: objName, Ownership: "none"}, nil
	}
	lockResp, err := e.sapBridge.ReadLockStatus(ctx, vp, normType, objName)
	if err != nil {
		return nil, err
	}
	ownLock, foreignLock, ownership := lockResp.Locked && lockResp.Own, lockResp.Locked && !lockResp.Own, "none"
	if ownLock {
		ownership = "own_sap_gui"
	} else if foreignLock {
		ownership = "foreign"
	}
	return SapLocksStatusResult{
		Env: env, System: vp.System, Client: vp.Client, ObjectType: normType, ObjectName: lockResp.Name,
		Supported: true, Locked: lockResp.Locked, Ownership: ownership, OwnLock: ownLock, ForeignLock: foreignLock,
		Owner: lockResp.Owner, Transaction: lockResp.Transaction, Since: lockResp.Since, LockObject: lockResp.LockObject,
	}, nil
}

func hasKey[K comparable, V any](m map[K]V, k K) bool { _, ok := m[k]; return ok }
func normalizeSourceObjectTypeForNav(raw string) string {
	norm, _ := abap.NormalizeSourceType(raw)
	return norm
}
func normalizeTypeMetadataObjectType(raw string) (string, bool) {
	return abap.NormalizeOutlineType(raw)
}
func joinSourceLines(raw any) string {
	return strings.TrimSpace(strings.Join(stringSliceFromAny(raw), "\n"))
}
func sanitizeLineForSchema(s string, maxLen int) string {
	trimmed := strings.TrimSpace(strings.Map(func(r rune) rune {
		if r == '\r' || r == '\n' {
			return ' '
		}
		if r >= 0x20 && r != 0x7f || r == '\t' {
			return r
		}
		return -1
	}, s))
	if len(trimmed) <= maxLen {
		return trimmed
	}
	cut := 0
	for i := range trimmed {
		if i > maxLen {
			break
		}
		cut = i
	}
	return strings.TrimSpace(trimmed[:cut])
}
func buildDefinitionToolArgs(objectType, objectName, symbol, lineText string) map[string]any {
	args := map[string]any{}
	if normType := normalizeSourceObjectTypeForNav(objectType); normType != "" {
		if normName := strings.ToUpper(strings.TrimSpace(objectName)); normName != "" && len(normName) <= 40 && reNavSourceName.MatchString(normName) {
			args["objectType"], args["objectName"] = normType, normName
		}
	}
	setIfNonEmpty(args, "symbol", sanitizeLineForSchema(symbol, 120))
	setIfNonEmpty(args, "lineText", sanitizeLineForSchema(lineText, 2048))
	return args
}
func stripABAPInlineComment(line string) string {
	trimmed := strings.TrimSpace(line)
	if strings.HasPrefix(trimmed, "*") {
		return ""
	}
	var quote byte
	for i := 0; i < len(line); i++ {
		if ch := line[i]; quote != 0 {
			if ch == quote && i+1 < len(line) && line[i+1] == quote {
				i++
			} else if ch == quote {
				quote = 0
			}
		} else if ch == '\'' || ch == '`' {
			quote = ch
		} else if ch == '"' {
			return strings.TrimSpace(line[:i])
		}
	}
	return trimmed
}
func isDefinitionFirstContext(symbol, lineText string) bool {
	if strings.Contains(symbol, "=>") || strings.Contains(symbol, "~") {
		return true
	}
	cleaned := stripABAPInlineComment(lineText)
	if cleaned == "" {
		return false
	}
	if reNavCallFuncStmt.MatchString(cleaned) || reNavPerformStmt.MatchString(cleaned) {
		return true
	}
	m := reNavIncludeStmt.FindStringSubmatch(cleaned)
	return len(m) == 2 && !strings.EqualFold(m[1], "TYPE") && !strings.EqualFold(m[1], "STRUCTURE")
}
func parseTableFieldSymbol(symbol string) (string, string, bool) {
	s := strings.TrimRight(strings.TrimSpace(symbol), ".,:;")
	if s == "" || strings.Contains(s, "->") || strings.Contains(s, "=>") || strings.Contains(s, "~") {
		return "", "", false
	}
	base, field, ok := strings.Cut(s, "-")
	base, field = strings.ToUpper(base), strings.ToUpper(field)
	if !ok || base == "" || field == "" || strings.ContainsAny(field, "- \t") ||
		!reNavDDICName.MatchString(base) || !reNavDDICName.MatchString(field) || len(base) > 30 || len(field) > 30 {
		return "", "", false
	}
	return base, field, true
}
func extractTableFieldFromLine(lineText, symbol string) (string, string, bool) {
	matches := reNavTableField.FindAllStringSubmatch(stripABAPInlineComment(lineText), -1)
	if len(matches) == 0 {
		return "", "", false
	}
	symUpper := strings.ToUpper(strings.TrimRight(strings.TrimSpace(symbol), ".,:;"))
	if symUpper == "" {
		return strings.ToUpper(matches[0][1]), strings.ToUpper(matches[0][2]), true
	}
	var baseB, baseF string
	for _, m := range matches {
		b, f := strings.ToUpper(m[1]), strings.ToUpper(m[2])
		if symUpper == b+"-"+f || symUpper == f {
			return b, f, true
		}
		if symUpper == b && baseB == "" {
			baseB, baseF = b, f
		}
	}
	return baseB, baseF, baseB != ""
}
func matchSymbolAfterPattern(cleanedLine, symbol, prefixPattern string) bool {
	if sym := strings.TrimSpace(symbol); sym != "" && cleanedLine != "" {
		ok, _ := regexp.MatchString(prefixPattern+regexp.QuoteMeta(sym)+`(?:$|[^A-Za-z0-9_/])`, cleanedLine)
		return ok
	}
	return false
}
func isDDICContext(preferDdic bool, symbol, lineText string) bool {
	if preferDdic {
		return true
	}
	if _, _, ok := parseTableFieldSymbol(symbol); ok {
		return true
	}
	if _, _, ok := extractTableFieldFromLine(lineText, symbol); ok {
		return true
	}
	cleaned := stripABAPInlineComment(lineText)
	if cleaned == "" || matchSymbolAfterPattern(cleaned, symbol, `(?i)\bREF\s+TO\s+`) {
		return false
	}
	const nonRefDDIC = `(?i)\b(?:TYPE\s+(?:(?:STANDARD|SORTED|HASHED|ANY|INDEX)\s+)?TABLE\s+OF|TYPE\s+RANGE\s+OF|TYPE\s+LINE\s+OF|LIKE\s+LINE\s+OF|LIKE\s+TABLE\s+OF|INCLUDE\s+STRUCTURE|INCLUDE\s+TYPE|TYPE|LIKE|TABLES\s*:?|STRUCTURE)\s+`
	if reNavRefToDecl.MatchString(cleaned) && (symbol == "" || !matchSymbolAfterPattern(cleaned, symbol, nonRefDDIC)) {
		return false
	}
	return reNavDDICDecl.MatchString(cleaned)
}
func extractDDICCandidate(symbol, lineText string) (string, string, bool) {
	if b, f, ok := parseTableFieldSymbol(symbol); ok {
		return b, f, true
	}
	symUpper := strings.ToUpper(strings.TrimRight(strings.TrimSpace(symbol), ".,:;"))
	if b, f, ok := extractTableFieldFromLine(lineText, symbol); ok {
		if symUpper == "" || symUpper == b+"-"+f || symUpper == f {
			return b, f, true
		}
		if symUpper == b {
			return b, "", true
		}
	}
	if symUpper != "" {
		return symUpper, "", reNavDDICName.MatchString(symUpper) && len(symUpper) <= 30
	}
	if m := reNavDDICAfterKw.FindStringSubmatch(stripABAPInlineComment(lineText)); len(m) == 2 {
		tok := strings.TrimSpace(m[1])
		if b, f, ok := parseTableFieldSymbol(tok); ok {
			return b, f, true
		}
		if cand := strings.ToUpper(tok); reNavDDICName.MatchString(cand) && len(cand) <= 30 {
			return cand, "", true
		}
	}
	return "", "", false
}
func extractSAPErrorCode(err error) string {
	if err == nil {
		return ""
	}
	if f, ok := failure.As(err); ok && f != nil && f.Code != "" {
		return strings.ToUpper(strings.TrimSpace(f.Code))
	}
	if code := views.SAPErrorCode(err); code != "" {
		return strings.ToUpper(strings.TrimSpace(code))
	}
	var se *operations.SAPError
	if errors.As(err, &se) && se.SAPCode != "" {
		return strings.ToUpper(strings.TrimSpace(se.SAPCode))
	}
	return ""
}
func isSAPNotFoundError(err error) bool { return failure.IsNotFoundCode(extractSAPErrorCode(err)) }
func isDDICTryNextError(err error) bool {
	code := extractSAPErrorCode(err)
	return failure.IsNotFoundCode(code) || code == "INVALID_DDIC_KIND" || code == "INVALID_TARGET"
}
func findRowDesc(rawRows any, fieldName, keyField, descField string) string {
	if fieldName == "" {
		return ""
	}
	for _, row := range extractMapRowsOrEmpty(rawRows) {
		k := strFromMap(row, keyField)
		if k == "" && keyField == "FIELDNAME" {
			k = strFromMap(row, "VIEWFIELD")
		}
		if strings.EqualFold(k, fieldName) {
			if d := strings.TrimSpace(strFromMap(row, descField)); d != "" {
				return d
			}
		}
	}
	return ""
}
func extractDDICDescription(res map[string]any, kind, fieldName string) string {
	if res == nil {
		return ""
	}
	if kind == "STRUCTURE" {
		return firstNonEmptyStr(strings.TrimSpace(strFromMap(res, "description")), findRowDesc(res["components"], fieldName, "name", "description"))
	}
	tables, _ := res["tables"].(map[string]any)
	meta, ok := ddicDescTables[kind]
	if tables == nil || !ok {
		return ""
	}
	if rows := extractMapRowsOrEmpty(tables[meta[0]]); len(rows) > 0 {
		if d := strings.TrimSpace(strFromMap(rows[0], "DDTEXT")); d != "" {
			return d
		}
	}
	if meta[1] != "" {
		return findRowDesc(tables[meta[1]], fieldName, "FIELDNAME", "DDTEXT")
	}
	return ""
}
func appendUniqueUpper(out []string, seen map[string]struct{}, raw string) []string {
	if name := strings.ToUpper(strings.TrimSpace(raw)); name != "" && !hasKey(seen, name) {
		seen[name] = struct{}{}
		return append(out, name)
	}
	return out
}
func extractNamedList(raw any) []string {
	list, _ := raw.([]any)
	out, seen := make([]string, 0, len(list)), make(map[string]struct{}, len(list))
	for _, entry := range list {
		switch v := entry.(type) {
		case string:
			out = appendUniqueUpper(out, seen, v)
		case map[string]any:
			out = appendUniqueUpper(out, seen, strFromMap(v, "name"))
		}
	}
	return out
}
func extractInterfacesFromABAPSource(source string) []string {
	out, seen := []string{}, map[string]struct{}{}
	for rawLine := range strings.SplitSeq(source, "\n") {
		if m := reNavInterfaceClause.FindStringSubmatch(stripABAPInlineComment(rawLine)); len(m) == 2 {
			out = appendUniqueUpper(out, seen, m[1])
		}
	}
	return out
}
func buildOutlineDeclarationsSource(objType, name, superclass string, interfaces []string, out map[string]any) string {
	if out == nil {
		return ""
	}
	var lines []string
	endStmt := "ENDINTERFACE."
	if objType == "CLASS" {
		hdr := "CLASS " + strings.ToLower(name) + " DEFINITION PUBLIC"
		if superclass != "" {
			hdr += " INHERITING FROM " + strings.ToLower(superclass)
		}
		lines, endStmt = append(lines, hdr+".", "  PUBLIC SECTION."), "ENDCLASS."
	} else {
		lines = append(lines, "INTERFACE "+strings.ToLower(name)+" PUBLIC.")
	}
	for _, intf := range interfaces {
		lines = append(lines, "    INTERFACES "+strings.ToLower(intf)+".")
	}
	declCount := 0
	for _, key := range []string{"types", "attributes", "events", "methods", "aliases"} {
		for _, cm := range extractMapRowsOrEmpty(out[key]) {
			if decl := strings.TrimSpace(strFromMap(cm, "declaration")); decl != "" {
				lines, declCount = append(lines, "    "+decl), declCount+1
			}
		}
	}
	if declCount == 0 && len(interfaces) == 0 && superclass == "" {
		return ""
	}
	return strings.Join(append(lines, endStmt), "\n")
}
