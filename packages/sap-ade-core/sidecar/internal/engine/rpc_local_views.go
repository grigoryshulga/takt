package engine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"sap-ade-sidecar/internal/domain/abap"
	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/gitworktree"
	"sap-ade-sidecar/internal/operations"
	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/sap"
	"sap-ade-sidecar/internal/views"
)

var (
	sapObjectNameRe     = regexp.MustCompile(`(?i)^(?:\/[A-Z0-9_]+\/)?[A-Z0-9_$<>=]+$`)
	sapTableNameRe      = regexp.MustCompile(`(?i)^(?:\/[A-Z0-9_]+\/)?[A-Z0-9_$]+$`)
	sapFieldNameRe      = regexp.MustCompile(`(?i)^(?:\/[A-Z0-9_]+\/)?[A-Z0-9_]+$`)
	sapCSVFieldsRe      = regexp.MustCompile(`(?i)^ *(?:\/[A-Z0-9_]+\/)?[A-Z0-9_]+ *(?:, *(?:\/[A-Z0-9_]+\/)?[A-Z0-9_]+ *)*$`)
	sapControlCharsRe   = regexp.MustCompile(`[\x00-\x08\x0a-\x1f\x7f]`)
	sapRunModeRe        = regexp.MustCompile(`^[A-Za-z]$`)
	sapLanguageKeyRe    = regexp.MustCompile(`^[A-Z0-9]$`)
	sapPrimaryLocalAbap = regexp.MustCompile(`(?i)\.(clas|prog|intf)\.abap$`)
	openSourceParts     = map[string]string{"LOCALS_DEF": "locals_def", "LOCALS_IMP": "locals_imp", "MACROS": "macros", "TESTCLASSES": "testclasses"}
)

func (e *Engine) withActiveRPC(requireBinding bool, fn func(context.Context, *ResolvedContext, json.RawMessage, *protocol.RpcCaller) (any, error)) rpcHandler {
	return func(ctx context.Context, raw json.RawMessage, caller *protocol.RpcCaller) (any, error) {
		rc, err := e.activeContext(ctx, decodeRPC[rpcWSInput](raw).WorkspaceID, requireBinding)
		if err != nil {
			return nil, err
		}
		return fn(ctx, rc, raw, caller)
	}
}

func (e *Engine) withReadView(ctx context.Context, workspaceID, targetEnv, rpcName string, fn func(*ResolvedContext, *ResolvedLandscapeTarget) (any, error)) (any, error) {
	rc, err := e.activeContext(ctx, workspaceID, true)
	if err != nil {
		return nil, err
	}
	target, err := e.resolveReadTarget(ctx, rc.Profile, targetEnv, rpcName)
	if err != nil {
		return nil, err
	}
	res, err := fn(rc, target)
	if err != nil {
		return nil, err
	}
	return res, e.finishViewRead(ctx, rc)
}

func (e *Engine) registerLocalViewRPCs() {
	e.registerRPCMap(map[string]rpcHandler{
		"sap.local.list":   e.withActiveRPC(false, e.handleLocalList),
		"sap.local.format": e.rpcLocalFormat,
		"sap.local.objectChanges": e.withActiveRPC(false, func(ctx context.Context, rc *ResolvedContext, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
			binding, opts := e.buildCollectChangesOpts(ctx, rc, "", decodeRPC[rpcWSInput](raw).Force)
			return gitworktree.ObjectChanges(ctx, rc.Workspace.Path, rc.Workspace.ID, &binding, opts, e.gitWorktreeConfig())
		}),
		"sap.local.uncommitted": e.withActiveRPC(false, func(ctx context.Context, rc *ResolvedContext, _ json.RawMessage, _ *protocol.RpcCaller) (any, error) {
			paths, err := gitworktree.UncommittedChanges(ctx, rc.Workspace.Path, rc.toGitBinding().Baselines)
			return map[string]any{"paths": paths}, err
		}),
		"sap.collisions": e.withActiveRPC(true, func(ctx context.Context, rc *ResolvedContext, _ json.RawMessage, caller *protocol.RpcCaller) (any, error) {
			if caller != nil && strings.TrimSpace(caller.ThreadId) != "" {
				e.rememberWorkspaceThread(rc.Workspace.ID, caller.ThreadId)
			}
			rawCollisions, err := e.scanRawCollisions(ctx, rc, nil)
			if err != nil {
				return nil, err
			}
			return e.applyOverlapOwnership(ctx, rc, rawCollisions), nil
		}),
		"sap.repository.children": e.rpcRepositoryChildren,
		"sap.repository.search": func(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
			in := decodeRPC[struct {
				views.RepositorySearchInput
				TargetEnv string `json:"targetEnv"`
			}](raw)
			return e.repo.Search(withTargetEnv(ctx, in.TargetEnv, "sap.repository.search"), in.RepositorySearchInput)
		},
		"sap.repository.source": func(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
			return e.repo.Source(withTargetEnv(ctx, extractTargetEnvFromRaw(raw), "sap.repository.source"), decodeRepositorySourceInput(raw))
		},
		"sap.repository.checkout": func(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
			in := decodeRPC[rpcScopedObjectInput](raw)
			objType, objName, pkgName := in.resolveObject()
			return e.checkoutSAPObject(ctx, in.WorkspaceID, objType, objName, "", true, pkgName)
		},
		"sap.repository.openSource": e.rpcRepositoryOpenSource,
		"sap.objectDetails":         e.withActiveRPC(true, e.handleObjectDetails),
		"sap.whereUsed":             e.rpcWhereUsed,
		"sap.sourceSearch":          e.rpcSourceSearch,
		"sap.classOverview":         e.rpcClassOverview,
		"sap.table.data":            e.rpcTableData,
		"sap.unit.run":              e.rpcUnitRun,
		"sap.bridge.status": e.withActiveRPC(true, func(ctx context.Context, rc *ResolvedContext, _ json.RawMessage, _ *protocol.RpcCaller) (any, error) {
			return e.sapBridge.ReadTool(ctx, rc.toViewsContext().Profile, "sap_bridge_status", map[string]any{})
		}),
		"sap.bridge.prepareInstall": e.withActiveRPC(true, e.handleBridgePrepareInstall),
	})
}

func (e *Engine) gitWorktreeConfig() *gitworktree.Config {
	cfg := gitworktree.DefaultConfig()
	cfg.DiffDirectory, cfg.HistoryDirectory = e.config.DiffDirectory, e.config.HistoryDirectory
	cfg.PublicationGitSubdir, cfg.LegacyPublicationGitSubdirs = e.config.PublicationGitSubdir, e.config.LegacyPublicationGitSubdirs
	return cfg
}
func decodeRPC[T any](raw json.RawMessage) (in T) { _ = json.Unmarshal(raw, &in); return }
func decodeRPCChecked[T any](raw json.RawMessage, errMsg string) (in T, err error) {
	if len(raw) > 0 && json.Unmarshal(raw, &in) != nil {
		return in, errors.New(errMsg)
	}
	return in, nil
}

type rpcWSInput struct {
	WorkspaceID string `json:"workspaceId"`
	Force       bool   `json:"force"`
}
type rpcTableQueryInput struct {
	Fields  rpcTableFields `json:"fields"`
	Where   string         `json:"where"`
	MaxRows *int           `json:"maxRows"`
}
type rpcTableFields struct {
	present bool
	raw     json.RawMessage
}

func (f *rpcTableFields) UnmarshalJSON(data []byte) error {
	f.present, f.raw = true, slices.Clone(data)
	return nil
}
func (f rpcTableFields) hasValue() bool {
	return f.present && len(f.raw) > 0 && string(f.raw) != "null"
}
func parseSapTableFields(f rpcTableFields) ([]string, error) {
	if !f.hasValue() {
		return nil, nil
	}
	var list []string
	if f.raw[0] == '"' {
		var csv string
		if json.Unmarshal(f.raw, &csv) != nil || len(csv) > 3100 || !sapCSVFieldsRe.MatchString(csv) {
			return nil, errors.New("Укажите список полей таблицы SAP длиной до 3100 символов.")
		}
		for part := range strings.SplitSeq(csv, ",") {
			list = append(list, strings.TrimSpace(part))
		}
	} else {
		var rawList []any
		if json.Unmarshal(f.raw, &rawList) != nil {
			return nil, errors.New("Выберите до 100 полей таблицы SAP.")
		}
		for _, item := range rawList {
			s, ok := item.(string)
			if !ok {
				return nil, errors.New("Имя поля таблицы SAP может содержать буквы, цифры и подчёркивание.")
			}
			list = append(list, s)
		}
	}
	if len(list) < 1 || len(list) > 100 {
		return nil, errors.New("Выберите до 100 полей таблицы SAP.")
	}
	for i, field := range list {
		if field == "" || len(field) > 30 || !sapFieldNameRe.MatchString(field) {
			return nil, errors.New("Имя поля таблицы SAP может содержать буквы, цифры и подчёркивание.")
		}
		list[i] = strings.ToUpper(field)
	}
	return list, nil
}
func validateSapObjectName(value, label string, maximum int) (string, error) {
	if maximum <= 0 {
		maximum = 40
	}
	if value == "" || len(value) > maximum || !sapObjectNameRe.MatchString(value) {
		return "", fmt.Errorf("Укажите корректное имя %s длиной до %d символов.", label, maximum)
	}
	return strings.ToUpper(value), nil
}
func validateSapTableName(value string) (string, error) {
	if value == "" || len(value) > 30 || !sapTableNameRe.MatchString(value) {
		return "", errors.New("Укажите корректное имя таблицы SAP длиной до 30 символов.")
	}
	return strings.ToUpper(value), nil
}
func (q rpcTableQueryInput) validate() ([]string, string, *int, error) {
	if q.Where != "" && (len(q.Where) > 2048 || sapControlCharsRe.MatchString(q.Where)) {
		return nil, "", nil, errors.New("Укажите корректное условие WHERE таблицы SAP длиной до 2048 символов.")
	}
	var limit *int
	if q.MaxRows != nil {
		if *q.MaxRows < 1 || *q.MaxRows > 500 {
			return nil, "", nil, errors.New("Выберите от 1 до 500 строк таблицы SAP.")
		}
		limit = clonePtr(q.MaxRows)
	}
	fields, err := parseSapTableFields(q.Fields)
	return fields, q.Where, limit, err
}
func normalizeUnitKind(raw string) (string, error) {
	switch v := firstNonEmptyStr(strings.ToUpper(strings.TrimSpace(raw)), "CLASS"); v {
	case "CLAS", "INTF":
		return "CLASS", nil
	case "PROG":
		return "REPORT", nil
	case "CLASS", "REPORT", "PROGRAM", "FUGR", "FUNCTION_GROUP":
		return v, nil
	default:
		return "", errors.New("Выберите класс, отчёт, программу или группу функций для ABAP Unit.")
	}
}
func resolvedProfileDisplay(rc *ResolvedContext) (system, client, label string) {
	system, client, label = rc.Saved.Profile.System, rc.Saved.Profile.Client, rc.Saved.Profile.Label
	if rc.Profile != nil {
		system, client, label = firstNonEmptyStr(rc.Profile.System, system), firstNonEmptyStr(rc.Profile.Client, client), firstNonEmptyStr(rc.Profile.Label, label)
	}
	return
}
func (e *Engine) finishViewRead(ctx context.Context, rc *ResolvedContext) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	return e.RequireBoundFocus(ctx, rc.toOperationsContext())
}
func (e *Engine) readTableDefinition(ctx context.Context, profile views.Profile, table string) (map[string]any, error) {
	upperTable := strings.ToUpper(strings.TrimSpace(table))
	var def map[string]any
	if e.sapBridge != nil && e.sapBridge.Pool() != nil {
		raw, err := e.sapBridge.withViewReadLease(ctx, profile, "sap_table_definition", false, func(m string) error { return &views.SAPError{Message: m} }, func(wf *sap.Workflow, redact func(string) string) (any, error) {
			res, reqErr := wf.API.Request(ctx, http.MethodGet, "/api/ide/tables/"+url.PathEscape(upperTable)+"/definition", nil, nil, false)
			if reqErr != nil {
				return nil, viewsSAPErrorFromEnvelope(sap.ErrorResult(reqErr), redact)
			}
			m, ok := res.(map[string]any)
			if !ok {
				return nil, errors.New("SAP вернул определение таблицы в неизвестном формате.")
			}
			return m, nil
		})
		if err != nil {
			return nil, err
		}
		def, _ = raw.(map[string]any)
	} else {
		var err error
		if def, err = e.sapBridge.ReadTool(ctx, profile, "sap_table_definition", map[string]any{"name": upperTable}); err != nil {
			return nil, err
		}
	}
	_, hasFields := def["fields"].([]any)
	if nameStr, ok := def["name"].(string); !ok || !hasFields || !strings.EqualFold(strings.TrimSpace(nameStr), upperTable) {
		return nil, errors.New("SAP вернул определение таблицы в неизвестном формате.")
	}
	return def, nil
}
func (e *Engine) readTableData(ctx context.Context, profile views.Profile, table string, fields []string, where string, maxRows int) (map[string]any, error) {
	args := map[string]any{"table": table}
	if len(fields) > 0 {
		args["fields"] = fields
	}
	setIfNonEmpty(args, "where", where)
	if maxRows > 0 {
		args["maxRows"] = maxRows
	}
	data, err := e.sapBridge.ReadTool(ctx, profile, "sap_table_data", args)
	if err != nil {
		return nil, err
	}
	_, hasFields := data["fields"].([]any)
	_, hasRows := data["rows"].([]any)
	if !hasFields || !hasRows {
		return nil, errors.New("SAP вернул данные таблицы в неизвестном формате.")
	}
	return data, nil
}
func (e *Engine) readUnit(ctx context.Context, profile views.Profile, rawType, rawName, runMode string) (map[string]any, error) {
	kind, err := normalizeUnitKind(rawType)
	if err != nil {
		return nil, err
	}
	if runMode != "" && !sapRunModeRe.MatchString(runMode) {
		return nil, errors.New("Режим ABAP Unit состоит из одной латинской буквы.")
	}
	name, err := validateSapObjectName(rawName, "объекта ABAP Unit", 40)
	if err != nil {
		return nil, err
	}
	args := map[string]any{"type": kind, "name": name}
	setIfNonEmpty(args, "runMode", strings.ToUpper(runMode))
	return e.sapBridge.ReadTool(ctx, profile, "sap_run_unit_tests", args)
}
func openWorktreeRegularFile(wsPath, relPath, notRegularMsg string) (*os.File, os.FileInfo, string, func(), error) {
	realRoot, err := filepath.EvalSymlinks(wsPath)
	if err != nil {
		return nil, nil, "", nil, err
	}
	rootFS, err := os.OpenRoot(realRoot)
	if err != nil {
		return nil, nil, "", nil, err
	}
	st, err := rootFS.Lstat(relPath)
	if err != nil {
		rootFS.Close()
		return nil, nil, "", nil, err
	}
	if !st.Mode().IsRegular() || st.Mode()&os.ModeSymlink != 0 {
		rootFS.Close()
		return nil, nil, "", nil, errors.New(notRegularMsg)
	}
	f, err := rootFS.Open(relPath)
	if err != nil {
		rootFS.Close()
		return nil, nil, "", nil, err
	}
	return f, st, realRoot, func() { f.Close(); rootFS.Close() }, nil
}
func chmodReadonlySnapshotFile(workspacePath, relPath string) error {
	f, _, realRoot, closeFn, err := openWorktreeRegularFile(workspacePath, relPath, "Снимок исходника SAP должен быть обычным файлом.")
	if err != nil {
		return err
	}
	defer closeFn()
	if runtime.GOOS != "windows" {
		return f.Chmod(0o400)
	}
	fullPath := filepath.Join(realRoot, filepath.FromSlash(relPath))
	if realFull, err := filepath.EvalSymlinks(fullPath); err != nil || !strings.HasPrefix(realFull, realRoot+string(filepath.Separator)) {
		return errors.New("Снимок исходника SAP выходит за пределы worktree.")
	}
	return os.Chmod(fullPath, 0o400)
}
func (e *Engine) saveReadonlySourceSnapshot(ctx context.Context, rc *ResolvedContext, expectedName string, lines []string) (string, error) {
	system, client, _ := resolvedProfileDisplay(rc)
	filename := fmt.Sprintf("%s-%s-%s-%s.abap", abap.AbapFileName(expectedName), system, client, uuid.NewString())
	relPath, err := gitworktree.SaveDiffFile(ctx, rc.Workspace.Path, filename, views.SourceText(lines), e.gitWorktreeConfig())
	if err != nil {
		return "", err
	}
	return relPath, chmodReadonlySnapshotFile(rc.Workspace.Path, relPath)
}
func (e *Engine) buildCollectChangesOpts(_ context.Context, rc *ResolvedContext, _ string, force bool) (gitworktree.WorkspaceBinding, *gitworktree.CollectChangesOptions) {
	binding := rc.toGitBinding()
	savedDigest, _ := gitworktree.Digest([]any{rc.Saved.Profile, rc.Saved.Baselines, rc.Saved.ForkCommit})
	stamp := ""
	if e.localCache != nil {
		stamp = e.localCache.WorktreeStamp(rc.Workspace.Path, savedDigest, slices.Sorted(maps.Keys(gitworktree.BaselinesByPath(binding.Baselines))))
	}
	return binding, &gitworktree.CollectChangesOptions{Force: force, Checkpoints: map[string]gitworktree.PublicationCheckpoint{}, Cache: e.localCache, CacheKey: "pr", Stamp: stamp}
}
func (e *Engine) handleLocalList(ctx context.Context, rc *ResolvedContext, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in := decodeRPC[struct {
		Force           bool   `json:"force"`
		Offset          int    `json:"offset"`
		OtherOffset     *int   `json:"otherOffset"`
		CommittedOffset *int   `json:"committedOffset"`
		Object          string `json:"object"`
		Selected        string `json:"selected"`
	}](raw)
	binding, collectOpts := e.buildCollectChangesOpts(ctx, rc, in.Object, in.Force)
	offset, committedOffset := in.Offset, 0
	if in.CommittedOffset != nil {
		committedOffset = *in.CommittedOffset
	}
	var selectedPaths []string
	if in.Selected != "" {
		selectedPaths = []string{in.Selected}
	}
	return gitworktree.ListLocalChanges(ctx, gitworktree.WorkspaceRef{ID: rc.Workspace.ID, Path: rc.Workspace.Path}, &binding, &gitworktree.ListLocalChangesOptions{
		Offset: &offset, OtherOffset: in.OtherOffset, IncludeOther: in.OtherOffset != nil,
		CommittedOffset: &committedOffset, IncludeCommitted: true, FilterObject: in.Object, SelectedPaths: selectedPaths, Collect: collectOpts,
	}, e.gitWorktreeConfig())
}
func (e *Engine) rpcLocalFormat(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in := struct {
		WorkspaceID string `json:"workspaceId"`
		abap.FormatLocalInput
	}{FormatLocalInput: abap.FormatLocalInput{IndentSize: 2, KeywordCase: "preserve"}}
	_ = json.Unmarshal(raw, &in)
	ws, err := e.activeWorktree(ctx, in.WorkspaceID, "worktree")
	if err != nil {
		return nil, err
	}
	res, err := abap.FormatLocalAbapFiles(ctx, ws.Path, in.FormatLocalInput, abap.FormatLocalHooks{
		Locale: "ru", ResolveChangedRanges: e.changedRangesResolver(ws.ID, ws.Path),
		VerifyScope: func(vctx context.Context) error { _, err := e.requireFocus(vctx, ws.ID, "worktree"); return err },
	})
	if err == nil && in.Write {
		e.localCache.Invalidate(ws.ID, ws.Path)
	}
	return res, err
}
func (e *Engine) rpcRepositoryChildren(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in := decodeRPC[struct {
		WorkspaceID string                  `json:"workspaceId"`
		TargetEnv   string                  `json:"targetEnv"`
		Parent      *views.RepositoryParent `json:"parent,omitempty"`
		Type        string                  `json:"type,omitempty"`
		Name        string                  `json:"name,omitempty"`
		PackageName string                  `json:"packageName,omitempty"`
	}](raw)
	parent := in.Parent
	if parent == nil {
		t, n := strings.TrimSpace(in.Type), strings.TrimSpace(in.Name)
		if n == "" && strings.TrimSpace(in.PackageName) != "" {
			n, t = strings.TrimSpace(in.PackageName), firstNonEmptyStr(t, "DEVC")
		}
		if t != "" || n != "" {
			parent = &views.RepositoryParent{Type: t, Name: n}
		}
	}
	return e.repo.Children(withTargetEnv(ctx, in.TargetEnv, "sap.repository.children"), views.RepositoryChildrenInput{WorkspaceID: strings.TrimSpace(in.WorkspaceID), Parent: parent})
}

type rpcObjectRefInput struct{ PgmID, Object, Type, ObjName, Name, PackageName string }
type rpcScopedObjectInput struct {
	WorkspaceID string             `json:"workspaceId"`
	TargetEnv   string             `json:"targetEnv"`
	Object      *rpcObjectRefInput `json:"object"`
	ObjectType  string             `json:"objectType"`
	ObjectName  string             `json:"objectName"`
	Type        string             `json:"type"`
	Name        string             `json:"name"`
	PackageName string             `json:"packageName"`
}

func (in rpcScopedObjectInput) resolveObject() (objType, objName, pkgName string) {
	if in.Object != nil {
		objType, objName, pkgName = firstNonEmptyStr(in.Object.Type, in.Object.Object), firstNonEmptyStr(in.Object.Name, in.Object.ObjName), strings.TrimSpace(in.Object.PackageName)
	}
	return firstNonEmptyStr(objType, in.ObjectType, in.Type), firstNonEmptyStr(objName, in.ObjectName, in.Name), firstNonEmptyStr(pkgName, in.PackageName)
}
func normalizeSourceObjectType(raw string) string {
	if norm, ok := abap.NormalizeSourceType(raw); ok {
		return norm
	}
	return strings.ToUpper(strings.TrimSpace(raw))
}
func normalizeObjectDetailsType(raw string) string {
	switch u := strings.ToUpper(strings.TrimSpace(raw)); u {
	case "TABLE", "TABL":
		return "TABL"
	case "STRUCTURE", "STRU":
		return "STRUCTURE"
	default:
		return u
	}
}
func trimOptionalPtr(p *string) *string {
	if p == nil || strings.TrimSpace(*p) == "" {
		return nil
	}
	return p
}
func extractTargetEnvFromRaw(raw json.RawMessage) string {
	return strings.TrimSpace(decodeRPC[struct{ TargetEnv string }](raw).TargetEnv)
}
func decodeRepositorySourceInput(raw json.RawMessage) views.RepositorySourceInput {
	in := decodeRPC[struct {
		rpcScopedObjectInput
		Method, Part *string
	}](raw)
	objType, objName, _ := in.resolveObject()
	return views.RepositorySourceInput{
		WorkspaceID: strings.TrimSpace(in.WorkspaceID), ObjectType: normalizeSourceObjectType(objType),
		ObjectName: objName, Method: trimOptionalPtr(in.Method), Part: trimOptionalPtr(in.Part),
	}
}
func (e *Engine) openSAPSource(ctx context.Context, rc *ResolvedContext, profile views.Profile, workspaceID, objType, objName string, method, part *string) (map[string]any, error) {
	var partLower string
	if part != nil {
		if method != nil {
			return nil, errors.New("Выберите либо метод, либо локальную часть класса SAP.")
		}
		var ok bool
		if partLower, ok = openSourceParts[strings.ToUpper(strings.TrimSpace(*part))]; !ok {
			return nil, errors.New("Укажите корректную локальную часть класса SAP (LOCALS_DEF, LOCALS_IMP, MACROS, TESTCLASSES).")
		}
	}
	spec, err := views.BuildSourceReadRequest(normalizeSourceObjectType(objType), objName, method)
	if err != nil {
		return nil, err
	}
	var expectedName string
	var lines []string
	if part != nil {
		if spec.Target.Type != "CLASS" {
			return nil, errors.New("Просмотр локальных частей доступен только для классов SAP.")
		}
		reply, err := e.sapBridge.ReadTool(ctx, profile, "sap_read_class_part", map[string]any{"name": spec.Target.Name, "part": partLower})
		if err != nil {
			return nil, err
		}
		if lines, err = extractSourceLines(reply); err != nil {
			return nil, errors.New("SAP вернул неожиданный исходник.")
		}
		expectedName = spec.Target.Name + "." + partLower
	} else {
		reply, err := e.sapBridge.ReadTool(ctx, profile, "sap_read_source", spec.Args)
		if err != nil {
			return nil, err
		}
		if lines, err = views.AssertSourceReply(reply, spec); err != nil {
			return nil, err
		}
		expectedName = spec.ExpectedName
	}
	if err := e.finishViewRead(ctx, rc); err != nil {
		return nil, err
	}
	relPath, err := e.saveReadonlySourceSnapshot(ctx, rc, expectedName, lines)
	if err != nil {
		return nil, err
	}
	if err := e.finishViewRead(ctx, rc); err != nil {
		return nil, err
	}
	if err := e.notifier.OpenLocalFile(protocol.OpenLocalFileParams{WorkspaceId: workspaceID, RelativePath: relPath, Readonly: true}); err != nil {
		return nil, err
	}
	return map[string]any{"path": relPath}, nil
}
func (e *Engine) rpcRepositoryOpenSource(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in := decodeRepositorySourceInput(raw)
	rc, err := e.activeContext(ctx, in.WorkspaceID, true)
	if err != nil {
		return nil, err
	}
	target, err := e.resolveReadTarget(ctx, rc.Profile, extractTargetEnvFromRaw(raw), "sap.repository.openSource")
	if err != nil {
		return nil, err
	}
	return e.openSAPSource(ctx, rc, target.Profile, rc.Workspace.ID, in.ObjectType, in.ObjectName, in.Method, in.Part)
}
func (e *Engine) handleObjectDetails(ctx context.Context, rc *ResolvedContext, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in := decodeRPC[struct {
		rpcScopedObjectInput
		Language string `json:"language"`
	}](raw)
	target, err := e.resolveReadTarget(ctx, rc.Profile, in.TargetEnv, "sap.objectDetails")
	if err != nil {
		return nil, err
	}
	objType, objName, _ := in.resolveObject()
	normType := normalizeObjectDetailsType(objType)
	const msagPrefKey = "sap-msag-language"
	selectedLang := strings.ToUpper(strings.TrimSpace(in.Language))
	if normType == "MSAG" && selectedLang == "" {
		selectedLang = "R"
		if e.kv != nil {
			if rawPref, found, err := e.kv.Get(ctx, msagPrefKey); err == nil && found {
				pref := decodeRPC[struct {
					SchemaVersion int    `json:"schemaVersion"`
					Language      string `json:"language"`
				}](rawPref)
				if pref.SchemaVersion == 1 && sapLanguageKeyRe.MatchString(pref.Language) {
					selectedLang = pref.Language
				}
			}
		}
	}
	details, err := views.ReadObjectDetails(ctx, e.sapBridge.ReadTool, target.Profile, normType, objName, selectedLang)
	if err != nil {
		return nil, err
	}
	if err := e.finishViewRead(ctx, rc); err != nil {
		return nil, err
	}
	if normType == "MSAG" && strings.TrimSpace(in.Language) != "" && sapLanguageKeyRe.MatchString(selectedLang) && e.kv != nil {
		if prefBytes, mErr := json.Marshal(map[string]any{"schemaVersion": 1, "language": selectedLang}); mErr == nil {
			_ = e.kv.Set(ctx, msagPrefKey, prefBytes)
		}
	}
	return details, nil
}
func validateWhereUsedArgs(rawName string, maxResults, contextLines *int) (map[string]any, error) {
	name, err := validateSapObjectName(strings.TrimSpace(rawName), "объекта SAP", 40)
	if err != nil {
		return nil, err
	}
	if maxResults != nil && (*maxResults < 1 || *maxResults > 500) {
		return nil, errors.New("Выберите от 1 до 500 связей объекта SAP.")
	}
	if contextLines != nil && (*contextLines < 1 || *contextLines > 20) {
		return nil, errors.New("Выберите от 1 до 20 строк контекста.")
	}
	args := map[string]any{"name": name}
	if maxResults != nil {
		args["maxResults"] = *maxResults
	}
	if contextLines != nil {
		args["contextLines"] = *contextLines
	}
	return args, nil
}
func (e *Engine) rpcWhereUsed(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in := decodeRPC[struct {
		WorkspaceID, TargetEnv, Name string
		MaxResults, ContextLines     *int
	}](raw)
	args, err := validateWhereUsedArgs(in.Name, in.MaxResults, in.ContextLines)
	if err != nil {
		return nil, err
	}
	return e.withReadView(ctx, in.WorkspaceID, in.TargetEnv, "sap.whereUsed", func(_ *ResolvedContext, target *ResolvedLandscapeTarget) (any, error) {
		res, err := e.sapBridge.ReadTool(ctx, target.Profile, "sap_where_used", args)
		if err != nil {
			return nil, err
		}
		return views.NormalizeWhereUsedHits(res), nil
	})
}
func (e *Engine) rpcSourceSearch(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in := decodeRPC[struct {
		WorkspaceID, TargetEnv, Query string
		Packages                      []string `json:"packages"`
		Regex                         bool     `json:"regex"`
		MaxResults                    *int     `json:"maxResults"`
	}](raw)
	if strings.TrimSpace(in.Query) == "" || len(in.Query) > 512 || strings.ContainsRune(in.Query, '\x00') {
		return nil, errors.New("Укажите строку поиска по исходникам SAP длиной до 512 символов.")
	}
	if len(in.Packages) < 1 || len(in.Packages) > 10 {
		return nil, errors.New("Выберите от одного до десяти пакетов SAP.")
	}
	pkgs := make([]string, len(in.Packages))
	for i, p := range in.Packages {
		if p == "" || len(p) > 30 || !sapTableNameRe.MatchString(p) {
			return nil, errors.New("Выберите от одного до десяти пакетов SAP.")
		}
		pkgs[i] = strings.ToUpper(p)
	}
	if in.MaxResults != nil && (*in.MaxResults < 1 || *in.MaxResults > 500) {
		return nil, errors.New("Выберите от 1 до 500 совпадений.")
	}
	args := map[string]any{"query": in.Query, "packages": pkgs, "regex": in.Regex}
	if in.MaxResults != nil {
		args["maxResults"] = *in.MaxResults
	}
	return e.withReadView(ctx, in.WorkspaceID, in.TargetEnv, "sap.sourceSearch", func(_ *ResolvedContext, target *ResolvedLandscapeTarget) (any, error) {
		res, err := e.sapBridge.ReadTool(ctx, target.Profile, "sap_source_search", args)
		if err != nil {
			return nil, err
		}
		for _, m := range extractMapRowsOrEmpty(res["matches"]) {
			if lineNum, ok := m["line"].(float64); ok && !hasKey(m, "lineNumber") {
				m["lineNumber"] = int(lineNum) + 1
			}
		}
		return res, nil
	})
}
func (e *Engine) readEnrichedClassOverviewWithOpts(ctx context.Context, profile views.Profile, target string, allowTableEnrich bool) (map[string]any, error) {
	return e.readEnrichedClassOverviewCore(ctx, profile, target, classOverviewEnrichOptions{
		allowTableEnrich: allowTableEnrich, populateCache: true, timeout: classOverviewEnrichTimeout,
	})
}
func (e *Engine) readEnrichedClassOverviewCore(ctx context.Context, profile views.Profile, target string, opts classOverviewEnrichOptions) (map[string]any, error) {
	name := strings.ToUpper(strings.TrimSpace(target))
	res, err := e.sapBridge.ReadTool(ctx, profile, "sap_class_overview", map[string]any{"name": name})
	if err != nil || res == nil || !sapTableNameRe.MatchString(name) {
		return res, err
	}
	objType := strings.ToUpper(strings.TrimSpace(strFromMap(res, "objectType")))
	relType, fieldName := "", ""
	switch objType {
	case "CLAS", "CLASS":
		relType, fieldName = "2", "subClasses"
	case "INTF", "INTERFACE":
		relType, fieldName = "1", "implementingClasses"
	default:
		return res, nil
	}
	timeout := opts.timeout
	if timeout <= 0 {
		timeout = classOverviewEnrichTimeout
	}
	enrichCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	sem, declRes := make(chan struct{}, maxClassOverviewEnrichConcurrency), res
	var hierarchyItems []map[string]any
	var hasHierarchy bool
	var wg sync.WaitGroup
	goRun(&wg, func() {
		declRes = e.enrichClassOverviewDeclarationsWithOpts(enrichCtx, profile, name, res, sem, opts.useCache, opts.populateCache)
	})
	if opts.allowTableEnrich {
		goRun(&wg, func() {
			hierarchyItems, hasHierarchy = e.enrichClassHierarchyWithOpts(enrichCtx, profile, objType, name, relType, sem, opts.useCache, opts.populateCache)
		})
	}
	wg.Wait()
	if !hasHierarchy {
		return declRes, nil
	}
	out := maps.Clone(declRes)
	out[fieldName] = hierarchyItems
	return out, nil
}
func (e *Engine) classEnrichOptions(target *ResolvedLandscapeTarget, forInspector bool) classOverviewEnrichOptions {
	opts := classOverviewEnrichOptions{
		allowTableEnrich: target.Env != policy.EnvPRD || target.Capabilities.SE16Read,
		useCache:         forInspector, populateCache: true, timeout: classOverviewEnrichTimeout,
	}
	if forInspector {
		opts.timeout = classInspectorEnrichTimeout
		if e != nil && e.classInspectorEnrichTimeout > 0 {
			opts.timeout = e.classInspectorEnrichTimeout
		}
	}
	return opts
}
func (e *Engine) rpcClassOverview(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in := decodeRPC[struct{ WorkspaceID, TargetEnv, Name string }](raw)
	name := strings.TrimSpace(in.Name)
	if name == "" || len(name) > 30 || !sapTableNameRe.MatchString(name) {
		return nil, errors.New("Укажите корректное имя класса или интерфейса длиной до 30 символов.")
	}
	return e.withReadView(ctx, in.WorkspaceID, in.TargetEnv, "sap.classOverview", func(_ *ResolvedContext, target *ResolvedLandscapeTarget) (any, error) {
		return e.readEnrichedClassOverviewCore(ctx, target.Profile, name, e.classEnrichOptions(target, true))
	})
}
const (
	se16DefaultRFCRowWidthBudget = 480
	se16MaxRFCFieldsPerCall      = 100
)

func parseSE16FieldLength(raw any, dataType string) int {
	var n int
	switch v := raw.(type) {
	case float64:
		n = int(v)
	case int:
		n = v
	case int64:
		n = int(v)
	case json.Number:
		if parsed, err := v.Int64(); err == nil {
			n = int(parsed)
		}
	case string:
		s := strings.TrimSpace(v)
		if parsed, err := strconv.Atoi(s); err == nil {
			n = parsed
		}
	}
	if n < 1 {
		n = 1
	}
	switch strings.ToUpper(strings.TrimSpace(dataType)) {
	case "DEC", "CURR", "QUAN", "FLTP", "DF16_DEC", "DF34_DEC":
		n += 2
	}
	return n
}

func isSE16DeepDataType(dataType string) bool {
	switch strings.ToUpper(strings.TrimSpace(dataType)) {
	case "STRG", "RSTR", "STRING", "RAWSTRING", "LCHR", "LRAW", "SSTR":
		return true
	default:
		return false
	}
}

// selectDefaultSE16Fields returns a safe RFC_READ_TABLE field subset when the caller
// did not specify explicit fields and the full table exceeds the 512-byte row budget
// or contains deep fields unsupported by RFC_READ_TABLE.
func selectDefaultSE16Fields(def map[string]any) []string {
	rawFields, ok := def["fields"].([]any)
	if !ok || len(rawFields) == 0 {
		return nil
	}
	type fieldInfo struct {
		name  string
		width int
		isKey bool
		index int
	}
	var usable []fieldInfo
	totalWidth := 0
	hasDeep := false
	seen := make(map[string]bool, len(rawFields))
	strField := func(m map[string]any, key string) string {
		s, _ := m[key].(string)
		return s
	}
	for _, rf := range rawFields {
		fm, ok := rf.(map[string]any)
		if !ok {
			continue
		}
		name := strings.ToUpper(strings.TrimSpace(strField(fm, "fieldname")))
		if name == "" || strings.HasPrefix(name, ".") || seen[name] {
			continue
		}
		seen[name] = true
		dt := strField(fm, "datatype")
		if isSE16DeepDataType(dt) {
			hasDeep = true
			continue
		}
		w := parseSE16FieldLength(fm["leng"], dt)
		isKey := strings.EqualFold(strings.TrimSpace(strField(fm, "keyflag")), "X")
		usable = append(usable, fieldInfo{name: name, width: w, isKey: isKey, index: len(usable)})
		if totalWidth > 0 {
			totalWidth++
		}
		totalWidth += w
	}
	if len(usable) == 0 {
		return nil
	}
	if !hasDeep && len(usable) <= se16MaxRFCFieldsPerCall && totalWidth <= se16DefaultRFCRowWidthBudget {
		return nil
	}
	picked := make([]bool, len(usable))
	usedWidth := 0
	usedCount := 0
	tryPick := func(f fieldInfo) {
		if picked[f.index] || usedCount >= se16MaxRFCFieldsPerCall {
			return
		}
		add := f.width
		if usedCount > 0 {
			add++
		}
		if usedWidth+add > se16DefaultRFCRowWidthBudget {
			return
		}
		picked[f.index] = true
		usedWidth += add
		usedCount++
	}
	for _, f := range usable {
		if f.isKey {
			tryPick(f)
		}
	}
	for _, f := range usable {
		if !f.isKey {
			tryPick(f)
		}
	}
	out := make([]string, 0, usedCount)
	for _, f := range usable {
		if picked[f.index] {
			out = append(out, f.name)
		}
	}
	return out
}

func (e *Engine) rpcTableData(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in := decodeRPC[struct {
		WorkspaceID, TargetEnv, Name, Table string
		rpcTableQueryInput
	}](raw)
	table, err := validateSapTableName(firstNonEmptyStr(in.Table, in.Name))
	if err != nil {
		return nil, err
	}
	fields, where, maxRows, err := in.validate()
	if err != nil {
		return nil, err
	}
	limit := 0
	if maxRows != nil {
		limit = *maxRows
	}
	return e.withReadView(ctx, in.WorkspaceID, in.TargetEnv, "sap.table.data", func(_ *ResolvedContext, target *ResolvedLandscapeTarget) (any, error) {
		def, err := e.readTableDefinition(ctx, target.Profile, table)
		if err != nil {
			return nil, err
		}
		effectiveFields := fields
		if len(effectiveFields) == 0 {
			effectiveFields = selectDefaultSE16Fields(def)
		}
		data, err := e.readTableData(ctx, target.Profile, table, effectiveFields, where, limit)
		if err != nil {
			return nil, err
		}
		return map[string]any{"env": string(target.Env), "definition": def, "data": data}, nil
	})
}
func (e *Engine) rpcUnitRun(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in := decodeRPC[SapUnitRunParams](raw)
	rawType, rawName := firstNonEmptyStr(in.Type, in.ObjectType), firstNonEmptyStr(in.Name, in.ObjectName)
	var vp views.Profile
	var rc *ResolvedContext
	var target *ResolvedLandscapeTarget
	var err error
	if strings.TrimSpace(in.WorkspaceID) == "" && (strings.TrimSpace(in.ProfileID) != "" || strings.TrimSpace(in.System) != "") {
		vp, _, rc, target, err = e.resolveProfileForRPCWithEnv(ctx, "", in.ProfileID, in.System, in.TargetEnv, "sap.unit.run")
	} else if rc, err = e.activeContext(ctx, in.WorkspaceID, true); err == nil {
		if target, err = e.resolveReadTarget(ctx, rc.Profile, in.TargetEnv, "sap.unit.run"); err == nil {
			vp = target.Profile
		}
	}
	if err != nil {
		return nil, err
	}
	started := time.Now()
	res, err := e.readUnit(ctx, vp, rawType, rawName, strings.TrimSpace(in.RunMode))
	if err != nil {
		return nil, err
	}
	durationMs := time.Since(started).Milliseconds()
	if rc != nil {
		if err := e.finishViewRead(ctx, rc); err != nil {
			return nil, err
		}
	}
	return enrichUnitRunResult(res, string(resolvedCanonicalEnv(vp, target)), vp.System, vp.Client, rawType, rawName, durationMs), nil
}
func (e *Engine) handleBridgePrepareInstall(ctx context.Context, rc *ResolvedContext, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in := decodeRPC[struct {
		Args, Arguments                            map[string]any
		Transport, PackageName, Title, Description string
	}](raw)
	args := in.Args
	if args == nil {
		args = in.Arguments
	}
	if args == nil {
		args = map[string]any{}
	}
	setIfNonEmpty(args, "transport", in.Transport)
	setIfNonEmpty(args, "packageName", in.PackageName)
	opCtx := rc.toOperationsContext()
	return e.sapBridge.Run(ctx, opCtx, "sap_install_bridge", operations.SessionOptions{}, func(sctx context.Context, sess *operations.Session) (any, error) {
		return sess.Call(sctx, "sap_install_bridge", args, func(vctx context.Context) error { return e.RequireBoundFocus(vctx, opCtx) })
	})
}
