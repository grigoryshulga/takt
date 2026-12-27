package engine

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"maps"
	"os"
	"slices"
	"sort"
	"strings"
	"time"

	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/jobs"
	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/sappr"
	"sap-ade-sidecar/internal/store"
)

const (
	threadBindingSchemaVersion = 1
	bindingUndoWindowMs        = int64(5000)
	maxJSSafeInt               = int64(9007199254740991)
	bindingSourceAuto          = "auto"
	bindingSourceManual        = "manual"
	bindingModeBound           = "bound"
	bindingModeMixed           = "mixed"
	bindingModeUnbound         = "unbound"
	bindingDiagMissing         = "missing"
	bindingDiagUnverified      = "unverified"
	bindingDiagAmbiguous       = "ambiguous"
)

type ThreadInfo struct {
	ID, ProjectID, WorkspaceID string
	Alive, Archived            bool
}

type ThreadDirectory interface {
	GetThread(ctx context.Context, threadID string) (*ThreadInfo, error)
}

type CTSReleaseStatus struct {
	Status          string
	RequestReleased bool
	TaskOnly        bool
}

type CTSStatusChecker func(ctx context.Context, profile *ProfileRecord, transportNumber string) (CTSReleaseStatus, error)

type ThreadBindingContext struct {
	Profile           BindingProfile             `json:"profile"`
	ActiveEnv         string                     `json:"activeEnv,omitempty"`
	RouteFingerprint  string                     `json:"routeFingerprint,omitempty"`
	WorkspaceID       string                     `json:"workspaceId,omitempty"`
	ForkCommit        string                     `json:"forkCommit,omitempty"`
	Transports        []string                   `json:"transports"`
	Baselines         map[string]BindingBaseline `json:"baselines,omitempty"`
	TransportCreation map[string]any             `json:"transportCreation,omitempty"`
	AgentRequests     []map[string]any           `json:"agentRequests,omitempty"`
	PlanRefs          []string                   `json:"planRefs,omitempty"`
	PrRefs            []string                   `json:"prRefs,omitempty"`
}

type ThreadBindingUndoSnapshot struct {
	ProfileID        string `json:"profileId"`
	Source           string `json:"source"`
	ActiveEnv        string `json:"activeEnv,omitempty"`
	RouteFingerprint string `json:"routeFingerprint,omitempty"`
	Detached         bool   `json:"detached,omitempty"`
	WorkspaceID      string `json:"workspaceId,omitempty"`
	Initiator        string `json:"initiator"`
	Version          int64  `json:"version"`
	UndoUntil        int64  `json:"undoUntil"`
}

type ThreadBindingRecord struct {
	SchemaVersion     int                             `json:"schemaVersion"`
	ThreadID          string                          `json:"threadId"`
	Version           int64                           `json:"version"`
	ProfileID         string                          `json:"profileId"`
	Source            string                          `json:"source"`
	Diagnostic        string                          `json:"diagnostic,omitempty"`
	ActiveEnv         string                          `json:"activeEnv,omitempty"`
	RouteFingerprint  string                          `json:"routeFingerprint,omitempty"`
	OriginWorkspaceID string                          `json:"originWorkspaceId,omitempty"`
	Detached          bool                            `json:"detached,omitempty"`
	Contexts          map[string]ThreadBindingContext `json:"contexts,omitempty"`
	Undo              *ThreadBindingUndoSnapshot      `json:"undo,omitempty"`
	UpdatedAt         string                          `json:"updatedAt,omitempty"`
}

type ThreadBindingView struct {
	ThreadID   string `json:"threadId"`
	Version    int64  `json:"version"`
	ProfileID  string `json:"profileId"`
	Source     string `json:"source"`
	Mode       string `json:"mode"`
	Mixed      bool   `json:"mixed"`
	Diagnostic string `json:"diagnostic,omitempty"`
}

type ThreadBindingSetResult struct {
	ThreadBindingView
	UndoUntil *int64 `json:"undoUntil,omitempty"`
}

type setBindingRequest struct {
	ThreadID, ProfileID string
	ExpectedVersion     *int64
}

func (e *Engine) bindingNow() time.Time {
	if e != nil && e.opts.Clock != nil {
		return e.opts.Clock()
	}
	return time.Now()
}
func (e *Engine) bindingNowMs() int64 { return e.bindingNow().UnixMilli() }
func (e *Engine) requiresThreadBinding() bool {
	if e == nil {
		return false
	}
	h := strings.ToLower(strings.TrimSpace(e.hostName))
	return h == "t3code" || strings.Contains(h, "takt")
}
func bindingInitiatorKey(c *protocol.RpcCaller) string {
	if c == nil {
		return ""
	}
	return strings.TrimSpace(c.Surface) + "|" + strings.TrimSpace(c.ContributionId) + "|" + c.ThreadId
}
func isAgentCaller(c *protocol.RpcCaller) bool {
	return c != nil && strings.EqualFold(strings.TrimSpace(c.Surface), "agent")
}
func bindingRouteFingerprint(system, client, baseURL string) string {
	if strings.TrimSpace(system) == "" && strings.TrimSpace(baseURL) == "" {
		return ""
	}
	fp, _ := canonical.DestinationDigest(system, client, baseURL)
	return fp
}
func profileRouteFingerprint(p ProfileRecord) string {
	return bindingRouteFingerprint(p.System, p.Client, p.BaseURL)
}
func bindingProfileFromRecord(p ProfileRecord) BindingProfile {
	return BindingProfile{ID: p.ID, Label: p.Label, System: p.System, Client: p.Client, BaseURL: p.BaseURL}
}
func newThreadBindingContext(norm ProfileRecord, activeEnv, fp, wsID string) ThreadBindingContext {
	return ThreadBindingContext{Profile: bindingProfileFromRecord(norm), ActiveEnv: activeEnv, RouteFingerprint: fp, WorkspaceID: wsID, Transports: []string{}}
}
func threadContextKey(profileID, routeFP, env string) string {
	return profileID + "|" + routeFP + "|" + strings.ToUpper(strings.TrimSpace(env))
}
func (e *Engine) invalidateBindingProfileRoute(p BindingProfile) {
	if e != nil && e.sapBridge != nil && (strings.TrimSpace(p.BaseURL) != "" || strings.TrimSpace(p.System) != "") {
		e.sapBridge.InvalidateRoute(p.BaseURL, p.System, p.Client)
	}
}
func (e *Engine) invalidateProfileRecordRoutes(p ProfileRecord) {
	if e != nil && e.sapBridge != nil {
		for _, r := range p.AllRoutes() {
			e.sapBridge.InvalidateRoute(r.BaseURL, r.System, r.Client)
		}
	}
}
func (e *Engine) resetThreadCaches(workspaceID, workspacePath string) {
	wsID := strings.TrimSpace(workspaceID)
	if wsID == "" {
		return
	}
	if e.localCache != nil {
		e.localCache.Invalidate(wsID, workspacePath)
	}
}
func (e *Engine) lockBindingScope(workspaceID string, threadIDs ...string) func() {
	var unlocks []func()
	if wsID := strings.TrimSpace(workspaceID); wsID != "" {
		unlocks = append(unlocks, e.lockWorkspaceMutation(wsID))
	}
	sorted := uniqueStrings(threadIDs, false, false)
	sort.Strings(sorted)
	for _, th := range sorted {
		unlocks = append(unlocks, e.lockWorkspaceMutation("__thread__:"+th))
	}
	return func() {
		for i := len(unlocks) - 1; i >= 0; i-- {
			unlocks[i]()
		}
	}
}
func (e *Engine) emitBindingChanged(threadID, profileID, source string) {
	if e != nil && e.notifier != nil {
		_ = e.notifier.UIEvent("sap.binding.changed", map[string]any{"threadId": threadID, "profileId": profileID, "source": source})
	}
}
func normalizeLoadedThreadBinding(rec ThreadBindingRecord, found bool, err error, threadID string) (*ThreadBindingRecord, error) {
	if err != nil || !found {
		return nil, err
	}
	rec.ThreadID = firstNonEmptyStr(rec.ThreadID, threadID)
	if rec.Version < 1 {
		rec.Version = 1
	}
	if rec.Source != bindingSourceAuto && rec.Source != bindingSourceManual {
		rec.Source = bindingSourceAuto
	}
	return &rec, nil
}
func loadThreadBindingFromTx(tx store.KVTx, threadID string) (*ThreadBindingRecord, error) {
	rec, found, err := loadKVJSONInTx[ThreadBindingRecord](tx, canonical.ThreadBindingKey(threadID), "corrupted")
	return normalizeLoadedThreadBinding(rec, found, err, threadID)
}
func saveThreadBindingInTx(tx store.KVTx, rec ThreadBindingRecord) error {
	rec.SchemaVersion = threadBindingSchemaVersion
	return saveKVJSONInTx(tx, canonical.ThreadBindingKey(rec.ThreadID), rec)
}
func (e *Engine) loadThreadBinding(ctx context.Context, threadID string) (*ThreadBindingRecord, error) {
	if threadID == "" {
		return nil, nil
	}
	rec, found, err := loadKVJSON[ThreadBindingRecord](ctx, e.kv, canonical.ThreadBindingKey(threadID), "corrupted")
	return normalizeLoadedThreadBinding(rec, found, err, threadID)
}
func profileReadyForAutoAttach(p ProfileRecord) bool {
	return !strings.EqualFold(strings.TrimSpace(p.Verification), "unverified") && len(p.AvailableEnvs()) > 0
}
func classifyAutoAttachProfile(cfg *LoadedSettings) (ProfileRecord, string) {
	if cfg == nil || len(cfg.ProfileList) == 0 {
		return ProfileRecord{}, bindingDiagMissing
	}
	var verified, unverified []ProfileRecord
	for _, p := range cfg.ProfileList {
		if norm := normalizeLandscapeProfile(p); profileReadyForAutoAttach(norm) {
			verified = append(verified, norm)
		} else {
			unverified = append(unverified, norm)
		}
	}
	switch {
	case len(verified) == 1:
		return verified[0], ""
	case len(verified) > 1:
		for _, w := range duplicateProfileLabelWarnings(buildProfileChoices(cfg)) {
			_, _ = os.Stderr.WriteString("[sap-ade-sidecar] " + w + "\n")
		}
		return ProfileRecord{}, bindingDiagAmbiguous
	case len(unverified) > 0:
		return ProfileRecord{}, bindingDiagUnverified
	}
	return ProfileRecord{}, bindingDiagMissing
}
func projectThreadBindingView(rec *ThreadBindingRecord, cfg *LoadedSettings) ThreadBindingView {
	if rec == nil {
		return ThreadBindingView{Version: 1, Source: bindingSourceAuto, Mode: bindingModeUnbound}
	}
	source := rec.Source
	if source != bindingSourceAuto && source != bindingSourceManual {
		source = bindingSourceAuto
	}
	unbound := func(src, diag string) ThreadBindingView {
		return ThreadBindingView{ThreadID: rec.ThreadID, Version: rec.Version, Source: src, Mode: bindingModeUnbound, Diagnostic: diag}
	}
	if rec.Detached {
		return unbound(bindingSourceManual, "")
	}
	if strings.TrimSpace(rec.ProfileID) == "" {
		return unbound(source, rec.Diagnostic)
	}
	if cfg == nil {
		return unbound(source, bindingDiagMissing)
	}
	prof, ok := cfg.Profiles[rec.ProfileID]
	if !ok {
		return unbound(source, bindingDiagMissing)
	}
	norm := normalizeLandscapeProfile(prof)
	if !profileReadyForAutoAttach(norm) || (rec.RouteFingerprint != "" && profileRouteFingerprint(norm) != rec.RouteFingerprint) {
		return unbound(source, bindingDiagUnverified)
	}
	mixed := len(norm.AvailableEnvs()) > 1
	mode := bindingModeBound
	if mixed {
		mode = bindingModeMixed
	}
	return ThreadBindingView{ThreadID: rec.ThreadID, Version: rec.Version, ProfileID: norm.ID, Source: source, Mode: mode, Mixed: mixed}
}
func (rec *ThreadBindingRecord) activeContext() *ThreadBindingContext {
	if rec == nil || rec.Detached || strings.TrimSpace(rec.ProfileID) == "" || rec.Contexts == nil {
		return nil
	}
	c, ok := rec.Contexts[threadContextKey(rec.ProfileID, rec.RouteFingerprint, rec.ActiveEnv)]
	if !ok {
		return nil
	}
	if c.Transports == nil {
		c.Transports = []string{}
	}
	return &c
}
func (rec *ThreadBindingRecord) saveActiveContext(ctxVal ThreadBindingContext) {
	if rec.Contexts == nil {
		rec.Contexts = map[string]ThreadBindingContext{}
	}
	if ctxVal.Transports == nil {
		ctxVal.Transports = []string{}
	}
	rec.Contexts[threadContextKey(ctxVal.Profile.ID, ctxVal.RouteFingerprint, ctxVal.ActiveEnv)] = ctxVal
}
func (rec *ThreadBindingRecord) toWorkspaceBinding(cfg *LoadedSettings) WorkspaceBinding {
	if rec == nil || rec.Detached || strings.TrimSpace(rec.ProfileID) == "" {
		return WorkspaceBinding{Detached: true, Transports: []string{}}
	}
	if ctxVal := rec.activeContext(); ctxVal != nil {
		transports := slices.Clone(ctxVal.Transports)
		if transports == nil {
			transports = []string{}
		}
		return WorkspaceBinding{
			Profile: ctxVal.Profile, Transports: transports, Baselines: cloneBaselines(ctxVal.Baselines),
			TransportCreation: cloneAnyMap(ctxVal.TransportCreation), AgentRequests: cloneMapSlice(ctxVal.AgentRequests), ForkCommit: ctxVal.ForkCommit,
		}
	}
	bp := BindingProfile{ID: rec.ProfileID}
	if cfg != nil {
		if p, ok := cfg.Profiles[rec.ProfileID]; ok {
			bp = bindingProfileFromRecord(p)
		}
	}
	return WorkspaceBinding{Profile: bp, Transports: []string{}}
}
func cloneBaselines(in map[string]BindingBaseline) map[string]BindingBaseline {
	if len(in) == 0 {
		return nil
	}
	out := make(map[string]BindingBaseline, len(in))
	for k, v := range in {
		v.Paths = slices.Clone(v.Paths)
		v.PartEtags = maps.Clone(v.PartEtags)
		out[k] = v
	}
	return out
}
func cloneAnyMap(in map[string]any) map[string]any {
	if len(in) == 0 {
		return nil
	}
	raw, err := json.Marshal(in)
	var out map[string]any
	if err != nil || json.Unmarshal(raw, &out) != nil {
		return nil
	}
	return out
}
func cloneMapSlice(in []map[string]any) []map[string]any {
	if len(in) == 0 {
		return nil
	}
	out := make([]map[string]any, len(in))
	for i, m := range in {
		out[i] = cloneAnyMap(m)
	}
	return out
}
func (e *Engine) verifyCallerThread(ctx context.Context, caller *protocol.RpcCaller, paramsThreadID string) (string, error) {
	if caller == nil || strings.TrimSpace(caller.ThreadId) == "" {
		return "", bindingError(ErrCodeThreadRequired, msgThreadRequired, nil)
	}
	if paramsThreadID != "" && caller.ThreadId != paramsThreadID {
		return "", bindingError(ErrCodeThreadScopeMismatch, msgThreadScopeMismatch, nil)
	}
	if e.threads != nil {
		info, err := e.threads.GetThread(ctx, caller.ThreadId)
		if err != nil || info == nil || !info.Alive || info.Archived {
			return "", bindingError(ErrCodeThreadScopeMismatch, msgThreadScopeMismatch, nil)
		}
		if wsID := strings.TrimSpace(caller.WorkspaceId); wsID != "" && info.WorkspaceID != "" && info.WorkspaceID != wsID {
			if info.ProjectID == "" {
				return "", bindingError(ErrCodeThreadScopeMismatch, msgThreadScopeMismatch, nil)
			}
			if e.workspace != nil {
				if cat, cerr := e.workspace.ListWorkspaces(ctx); cerr == nil && slices.ContainsFunc(cat.Workspaces, func(w protocol.WorkspaceRef) bool {
					return w.ID == wsID && w.ProjectId != "" && w.ProjectId != info.ProjectID
				}) {
					return "", bindingError(ErrCodeThreadScopeMismatch, msgThreadScopeMismatch, nil)
				}
			}
		}
	}
	return caller.ThreadId, nil
}
func (e *Engine) resolveCallerProjectID(ctx context.Context, caller *protocol.RpcCaller) string {
	if caller == nil {
		return ""
	}
	if e.threads != nil && caller.ThreadId != "" {
		if info, err := e.threads.GetThread(ctx, caller.ThreadId); err == nil && info != nil && info.ProjectID != "" {
			return info.ProjectID
		}
	}
	if wsID := strings.TrimSpace(caller.WorkspaceId); e.workspace != nil && wsID != "" {
		if cat, err := e.workspace.ListWorkspaces(ctx); err == nil {
			if idx := slices.IndexFunc(cat.Workspaces, func(w protocol.WorkspaceRef) bool { return w.ID == wsID }); idx >= 0 {
				return cat.Workspaces[idx].ProjectId
			}
		}
	}
	return ""
}
func (e *Engine) loadLegacyWorkspaceBindingRaw(ctx context.Context, tx store.KVTx, workspaceID string) (*WorkspaceBinding, bool, error) {
	wsID := strings.TrimSpace(workspaceID)
	if wsID == "" {
		return nil, false, nil
	}
	var (
		b     WorkspaceBinding
		found bool
		err   error
	)
	if tx != nil {
		b, found, err = loadKVJSONInTx[WorkspaceBinding](tx, WorkspaceStorageKey(wsID), "legacy_corrupted")
	} else {
		b, found, err = loadKVJSON[WorkspaceBinding](ctx, e.kv, WorkspaceStorageKey(wsID), "legacy_corrupted")
	}
	if err != nil || !found {
		return nil, false, err
	}
	if b.Transports == nil {
		b.Transports = []string{}
	}
	return &b, true, nil
}
func (e *Engine) initOrLoadThreadBinding(ctx context.Context, caller *protocol.RpcCaller, threadID string, allowEmit bool) (*ThreadBindingRecord, ThreadBindingView, bool, error) {
	var parentID, wsID string
	if caller != nil {
		parentID, wsID = strings.TrimSpace(caller.ParentThreadId), strings.TrimSpace(caller.WorkspaceId)
	}
	validParent := parentID != "" && parentID != threadID
	if validParent && e.threads != nil {
		childProject := e.resolveCallerProjectID(ctx, caller)
		pInfo, perr := e.threads.GetThread(ctx, parentID)
		validParent = perr == nil && pInfo != nil && pInfo.Alive && (childProject == "" || pInfo.ProjectID == "" || pInfo.ProjectID == childProject)
	}
	lockIDs := []string{threadID}
	if validParent {
		lockIDs = append(lockIDs, parentID)
	}
	defer e.lockBindingScope(wsID, lockIDs...)()

	cfg, err := e.settingsMgr.Load(ctx)
	if err != nil {
		return nil, ThreadBindingView{}, false, err
	}
	var rec *ThreadBindingRecord
	var shouldEmit bool
	nowStr := e.bindingNow().UTC().Format(time.RFC3339Nano)
	err = store.RunInTx(ctx, e.kv, func(tx store.KVTx) error {
		if existing, lerr := loadThreadBindingFromTx(tx, threadID); lerr != nil || existing != nil {
			rec = existing
			return lerr
		}
		var created ThreadBindingRecord
		if validParent {
			parentRec, perr := loadThreadBindingFromTx(tx, parentID)
			if perr != nil {
				return perr
			}
			if parentRec == nil {
				initParent, ierr := e.buildInitialRecordInTx(ctx, tx, cfg, parentID, wsID, nil, nowStr)
				if ierr != nil {
					return ierr
				}
				if err := saveThreadBindingInTx(tx, initParent); err != nil {
					return err
				}
				parentRec = &initParent
			}
			if pv := projectThreadBindingView(parentRec, cfg); pv.ProfileID != "" && !parentRec.Detached {
				if prof, ok := cfg.Profiles[pv.ProfileID]; ok && profileReadyForAutoAttach(prof) {
					created = newAutoBoundRecord(normalizeLandscapeProfile(prof), threadID, nowStr)
				}
			}
			if created.ThreadID == "" {
				created = buildAutoSelectedRecord(cfg, threadID, nowStr)
			}
		} else {
			legacy, _, lerr := e.loadLegacyWorkspaceBindingRaw(ctx, tx, wsID)
			if lerr != nil {
				return lerr
			}
			var cerr error
			if created, cerr = e.buildInitialRecordInTx(ctx, tx, cfg, threadID, wsID, legacy, nowStr); cerr != nil {
				return cerr
			}
		}
		if err := saveThreadBindingInTx(tx, created); err != nil {
			return err
		}
		rec, shouldEmit = &created, allowEmit && created.ProfileID != "" && !created.Detached
		return nil
	})
	if err != nil {
		return nil, ThreadBindingView{}, false, err
	}
	view := projectThreadBindingView(rec, cfg)
	if shouldEmit && view.ProfileID != "" {
		e.emitBindingChanged(threadID, view.ProfileID, view.Source)
	}
	return rec, view, shouldEmit, nil
}
func newAutoBoundRecord(norm ProfileRecord, threadID, nowStr string) ThreadBindingRecord {
	fp, activeEnv := profileRouteFingerprint(norm), string(norm.PrimaryEnv())
	rec := ThreadBindingRecord{
		SchemaVersion: threadBindingSchemaVersion, ThreadID: threadID, Version: 1,
		ProfileID: norm.ID, Source: bindingSourceAuto, ActiveEnv: activeEnv, RouteFingerprint: fp, UpdatedAt: nowStr,
	}
	rec.saveActiveContext(newThreadBindingContext(norm, activeEnv, fp, ""))
	return rec
}
func (e *Engine) buildInitialRecordInTx(_ context.Context, tx store.KVTx, cfg *LoadedSettings, threadID, wsID string, legacy *WorkspaceBinding, nowStr string) (ThreadBindingRecord, error) {
	if legacy == nil {
		return buildAutoSelectedRecord(cfg, threadID, nowStr), nil
	}
	rec := ThreadBindingRecord{SchemaVersion: threadBindingSchemaVersion, ThreadID: threadID, Version: 1, OriginWorkspaceID: wsID, UpdatedAt: nowStr}
	if legacy.Detached {
		rec.Source, rec.Detached = bindingSourceManual, true
		return rec, nil
	}
	legacyFP := bindingRouteFingerprint(legacy.Profile.System, legacy.Profile.Client, legacy.Profile.BaseURL)
	rec.ProfileID, rec.Source, rec.RouteFingerprint = legacy.Profile.ID, bindingSourceAuto, legacyFP
	if cfg == nil {
		rec.Diagnostic = bindingDiagMissing
		return rec, nil
	}
	prof, ok := cfg.Profiles[legacy.Profile.ID]
	if !ok {
		rec.Diagnostic = bindingDiagMissing
		return rec, nil
	}
	norm := normalizeLandscapeProfile(prof)
	fp := profileRouteFingerprint(norm)
	if !profileReadyForAutoAttach(norm) || (legacyFP != "" && fp != legacyFP) {
		rec.Diagnostic = bindingDiagUnverified
		return rec, nil
	}
	activeEnv := string(norm.PrimaryEnv())
	rec.ActiveEnv, rec.RouteFingerprint = activeEnv, fp
	shared, err := hasUnresolvedLegacyGroupInTx(tx, wsID, norm.ID)
	if err != nil {
		return ThreadBindingRecord{}, err
	}
	ctxVal := newThreadBindingContext(norm, activeEnv, fp, wsID)
	if !shared {
		ctxVal.ForkCommit, ctxVal.Transports = legacy.ForkCommit, slices.Clone(legacy.Transports)
		ctxVal.Baselines, ctxVal.TransportCreation, ctxVal.AgentRequests =
			cloneBaselines(legacy.Baselines), cloneAnyMap(legacy.TransportCreation), cloneMapSlice(legacy.AgentRequests)
	}
	rec.saveActiveContext(ctxVal)
	return rec, nil
}
func buildAutoSelectedRecord(cfg *LoadedSettings, threadID, nowStr string) ThreadBindingRecord {
	if prof, diag := classifyAutoAttachProfile(cfg); diag == "" && prof.ID != "" {
		return newAutoBoundRecord(normalizeLandscapeProfile(prof), threadID, nowStr)
	} else {
		return ThreadBindingRecord{SchemaVersion: threadBindingSchemaVersion, ThreadID: threadID, Version: 1, Source: bindingSourceAuto, Diagnostic: diag, UpdatedAt: nowStr}
	}
}
func parseStrictJSONMap(raw json.RawMessage, invalidMsg string, allowedKeys ...string) (map[string]json.RawMessage, error) {
	var rawMap map[string]json.RawMessage
	if len(bytes.TrimSpace(raw)) == 0 || json.Unmarshal(raw, &rawMap) != nil || rawMap == nil {
		return nil, bindingError(ErrCodeInvalidBindingParams, invalidMsg, nil)
	}
	for k := range rawMap {
		if !slices.Contains(allowedKeys, k) {
			return nil, bindingError(ErrCodeInvalidBindingParams, invalidMsg, nil)
		}
	}
	return rawMap, nil
}
func parseStrictOpaqueString(rawMap map[string]json.RawMessage, field string) (string, bool) {
	val, ok := rawMap[field]
	var s string
	return s, ok && !bytes.Equal(bytes.TrimSpace(val), []byte("null")) && json.Unmarshal(val, &s) == nil && s != "" && strings.TrimSpace(s) == s
}
func parseStrictBindingGetParams(raw json.RawMessage) (string, error) {
	rawMap, err := parseStrictJSONMap(raw, msgInvalidSetParamsUI, "threadId")
	if err != nil {
		return "", err
	}
	if threadID, ok := parseStrictOpaqueString(rawMap, "threadId"); ok {
		return threadID, nil
	}
	return "", bindingError(ErrCodeInvalidBindingParams, msgInvalidSetParamsUI, nil)
}
func parseStrictSetBindingParams(raw json.RawMessage, isMCP bool) (setBindingRequest, error) {
	invalidMsg := msgInvalidSetParamsUI
	if isMCP {
		invalidMsg = msgInvalidBindParamsMCP
	}
	invalid := func() (setBindingRequest, error) {
		return setBindingRequest{}, bindingError(ErrCodeInvalidBindingParams, invalidMsg, nil)
	}
	rawMap, err := parseStrictJSONMap(raw, invalidMsg, "threadId", "profileId", "expectedVersion")
	if err != nil {
		return setBindingRequest{}, err
	}
	threadID, ok := parseStrictOpaqueString(rawMap, "threadId")
	if !ok {
		return invalid()
	}
	rawProf, hasProf := rawMap["profileId"]
	var profileID string
	if !hasProf || bytes.Equal(bytes.TrimSpace(rawProf), []byte("null")) || json.Unmarshal(rawProf, &profileID) != nil ||
		(profileID != "" && (strings.TrimSpace(profileID) == "" || strings.ContainsAny(profileID, " \t\r\n"))) {
		return invalid()
	}
	var expVer *int64
	if rawVer, hasVer := rawMap["expectedVersion"]; hasVer {
		dec := json.NewDecoder(bytes.NewReader(rawVer))
		dec.UseNumber()
		var num json.Number
		if bytes.Equal(bytes.TrimSpace(rawVer), []byte("null")) || dec.Decode(&num) != nil || dec.Decode(&struct{}{}) != io.EOF || strings.ContainsAny(num.String(), ".eE") {
			return invalid()
		}
		v, err := num.Int64()
		if err != nil || v < 1 || v > maxJSSafeInt {
			return invalid()
		}
		expVer = &v
	}
	return setBindingRequest{ThreadID: threadID, ProfileID: profileID, ExpectedVersion: expVer}, nil
}
func probeThreadScopeMismatch(raw json.RawMessage, caller *protocol.RpcCaller) error {
	var probe struct {
		ThreadID string `json:"threadId"`
	}
	if json.Unmarshal(raw, &probe) == nil && probe.ThreadID != "" && probe.ThreadID != caller.ThreadId {
		return bindingError(ErrCodeThreadScopeMismatch, msgThreadScopeMismatch, nil)
	}
	return nil
}
func pendingTransportCreationMarker(tc map[string]any) bool {
	if len(tc) == 0 {
		return false
	}
	switch strings.ToLower(strings.TrimSpace(strFromMap(tc, "state"))) {
	case "confirmed", "cancelled", "canceled", "dismissed", "completed", "released":
		return false
	}
	return true
}

type switchBlockers struct {
	ownerRequired, ownerUnavailable, busy, prActive, planPending, transportOpen, stateUnknown bool
	transports                                                                                []string
}

func (b *switchBlockers) addTransport(num string) {
	if t := strings.ToUpper(strings.TrimSpace(num)); t != "" && t != sappr.InheritParentTransport && t != sappr.NewTransportSentinel && !slices.Contains(b.transports, t) {
		b.transports = append(b.transports, t)
	}
}
func (b *switchBlockers) firstError() error {
	for _, c := range []struct {
		hit       bool
		code, msg string
	}{
		{b.ownerRequired, ErrCodeBindingOwnerRequired, msgBindingOwnerRequired},
		{b.ownerUnavailable, ErrCodeBindingOwnerUnavailable, msgBindingOwnerUnavailable},
		{b.busy, ErrCodeBindingBusy, msgBindingBusy},
		{b.prActive, ErrCodeBindingPrActive, msgBindingPrActive},
		{b.planPending, ErrCodeBindingPlanPending, msgBindingPlanPending},
		{b.transportOpen, ErrCodeBindingTransportOpen, msgBindingTransportOpen},
		{b.stateUnknown, ErrCodeBindingStateUnknown, msgBindingStateUnknown},
	} {
		if c.hit {
			return bindingError(c.code, c.msg, nil)
		}
	}
	return nil
}
func matchesThreadOrLegacyOwner(ownerThreadID, itemID, itemWS, itemProfileID string, ownerLookup func(string, string, string) (string, bool), threadID, sourceWS, sourceProfileID string) bool {
	if owner := strings.TrimSpace(ownerThreadID); owner != "" {
		return owner == threadID
	}
	if assigned, ok := ownerLookup(itemID, itemWS, itemProfileID); ok {
		return assigned == threadID
	}
	return sourceProfileID != "" && itemProfileID == sourceProfileID && (sourceWS == "" || itemWS == sourceWS)
}
func (e *Engine) collectLocalSwitchBlockers(ctx context.Context, threadID, callerWS string, rec *ThreadBindingRecord) (b switchBlockers, err error) {
	var sourceWS, sourceProfileID string
	if rec != nil {
		sourceWS, sourceProfileID = strings.TrimSpace(rec.OriginWorkspaceID), strings.TrimSpace(rec.ProfileID)
		if act := rec.activeContext(); act != nil {
			sourceWS = firstNonEmptyStr(sourceWS, act.WorkspaceID)
			for _, tr := range act.Transports {
				b.addTransport(tr)
			}
			for _, bl := range act.Baselines {
				b.addTransport(bl.Transport)
			}
			b.transportOpen = pendingTransportCreationMarker(act.TransportCreation)
		}
	}
	sourceWS = firstNonEmptyStr(sourceWS, callerWS)
	ownership, err := e.checkLegacyOwnershipBlockers(ctx, threadID, sourceWS, sourceProfileID)
	if err != nil {
		return b, err
	}
	b.ownerRequired, b.ownerUnavailable = ownership.ownerRequired, ownership.ownerUnavailable
	for _, tr := range ownership.ownerTransports {
		b.addTransport(tr)
	}
	if e.prMgr != nil {
		if prs, perr := e.prMgr.List(ctx, sappr.ListFilter{}); perr != nil {
			b.stateUnknown = true
		} else {
			for _, pr := range prs {
				if pr == nil || !matchesThreadOrLegacyOwner(pr.OwnerThreadID, pr.ID, pr.WorkspaceID, pr.ProfileID, ownership.ownerForPR, threadID, sourceWS, sourceProfileID) {
					continue
				}
				switch pr.State {
				case sappr.StateMerging, sappr.StateReconciling:
					b.busy = true
				case sappr.StateOpen, sappr.StateNeedsAttention, sappr.StateCheckpointPending:
					b.prActive = true
				}
				if !pr.State.IsTerminal() {
					b.addTransport(pr.RequestedTransport)
					b.addTransport(pr.ResolvedTransport)
				}
			}
		}
	}
	if e.jobRunner != nil {
		if list, jerr := e.jobRunner.List(ctx, jobs.ListFilter{}); jerr != nil {
			b.stateUnknown = true
		} else {
			for _, j := range list {
				if !jobs.IsTerminalState(j.State) && matchesThreadOrLegacyOwner(j.OwnerThreadID, j.ID, j.WorkspaceID, j.ProfileID, ownership.ownerForJob, threadID, sourceWS, sourceProfileID) {
					b.busy = true
				}
			}
		}
	}
	return b, nil
}
func (e *Engine) verifyTransportsReleased(ctx context.Context, prof *ProfileRecord, transports []string) error {
	sort.Strings(transports)
	for _, tr := range transports {
		unkErr, openErr := bindingError(ErrCodeBindingStateUnknown, msgBindingStateUnknown, map[string]any{"transport": tr}), bindingError(ErrCodeBindingTransportOpen, msgBindingTransportOpen, map[string]any{"transport": tr})
		if e.opts.CTSStatusChecker != nil {
			st, err := e.opts.CTSStatusChecker(ctx, prof, tr)
			if err != nil {
				return unkErr
			}
			if st.TaskOnly || !st.RequestReleased || !strings.EqualFold(strings.TrimSpace(st.Status), "R") {
				if strings.TrimSpace(st.Status) == "" && !st.TaskOnly {
					return unkErr
				}
				return openErr
			}
			continue
		}
		if e.sapBridge == nil || prof == nil {
			return unkErr
		}
		target, err := e.resolveLandscapeEnv(ctx, prof, string(prof.PrimaryEnv()))
		if err != nil {
			return unkErr
		}
		res, err := e.sapBridge.ReadTool(ctx, target.Profile, "sap_get_transport", map[string]any{"transport": tr})
		if err != nil || res == nil {
			return unkErr
		}
		header, _ := res["header"].(map[string]any)
		if status := strings.ToUpper(firstNonEmptyStr(strFromMap(header, "status"), strFromMap(res, "status"))); status == "" {
			return unkErr
		} else if status != "R" {
			return openErr
		}
	}
	return nil
}
func validateTargetProfileForBinding(cfg *LoadedSettings, profileID string) (ProfileRecord, error) {
	if cfg == nil {
		return ProfileRecord{}, bindingError(ErrCodeProfileNotFound, msgProfileNotFound, nil)
	}
	p, ok := cfg.Profiles[profileID]
	if !ok {
		return ProfileRecord{}, bindingError(ErrCodeProfileNotFound, msgProfileNotFound, nil)
	}
	norm := normalizeLandscapeProfile(p)
	if strings.EqualFold(strings.TrimSpace(norm.Verification), "unverified") {
		return ProfileRecord{}, bindingError(ErrCodeProfileUnverified, msgProfileUnverified, nil)
	}
	if len(norm.AvailableEnvs()) == 0 {
		return ProfileRecord{}, bindingError(ErrCodeLandscapeEnvNotCfg, msgLandscapeEnvNotCfg, nil)
	}
	return norm, nil
}
func validateBindingUndo(rec *ThreadBindingRecord, expVer int64, initiator, profileID string, nowMs int64) error {
	if rec.Undo == nil || rec.Version != expVer || rec.Undo.Version != expVer || rec.Undo.Initiator != initiator || rec.Undo.ProfileID != profileID {
		return bindingError(ErrCodeBindingStale, msgBindingUndoStale, nil)
	}
	if nowMs >= rec.Undo.UndoUntil {
		return bindingError(ErrCodeBindingUndoExpired, msgBindingUndoExpired, nil)
	}
	return nil
}
func checkBindingCAS(latest, current *ThreadBindingRecord, justInit, isUndo bool, expectedVer int64) (*ThreadBindingRecord, error) {
	if justInit {
		if latest != nil {
			return nil, bindingError(ErrCodeBindingStale, msgBindingStale, nil)
		}
		cp := *current
		return &cp, nil
	}
	if latest == nil || latest.Version != expectedVer {
		msg := msgBindingStale
		if isUndo {
			msg = msgBindingUndoStale
		}
		return nil, bindingError(ErrCodeBindingStale, msg, nil)
	}
	return latest, nil
}
func (e *Engine) setThreadBinding(ctx context.Context, caller *protocol.RpcCaller, req setBindingRequest, isMCP bool) (res ThreadBindingSetResult, outRec *ThreadBindingRecord, err error) {
	threadID, err := e.verifyCallerThread(ctx, caller, req.ThreadID)
	if err != nil {
		return
	}
	if (isMCP || isAgentCaller(caller)) && (req.ExpectedVersion != nil || req.ProfileID == "") {
		return res, nil, bindingError(ErrCodeBindingForbidden, msgBindingForbidden, nil)
	}
	isUndo, wsID, initiator := req.ExpectedVersion != nil, strings.TrimSpace(caller.WorkspaceId), bindingInitiatorKey(caller)
	unlock, locked := e.lockBindingScope(wsID, threadID), true
	releaseLock := func() {
		if locked {
			unlock()
			locked = false
		}
	}
	defer releaseLock()

	cfg, err := e.settingsMgr.Load(ctx)
	if err != nil {
		return
	}
	var current *ThreadBindingRecord
	var justInitialized bool
	nowStr := e.bindingNow().UTC().Format(time.RFC3339Nano)
	if err = store.RunInTx(ctx, e.kv, func(tx store.KVTx) error {
		if ex, lerr := loadThreadBindingFromTx(tx, threadID); lerr != nil || ex != nil {
			current = ex
			return lerr
		}
		justInitialized = true
		legacy, _, rerr := e.loadLegacyWorkspaceBindingRaw(ctx, tx, wsID)
		if rerr != nil {
			return rerr
		}
		created, cerr := e.buildInitialRecordInTx(ctx, tx, cfg, threadID, wsID, legacy, nowStr)
		if cerr == nil {
			current = &created
		}
		return cerr
	}); err != nil {
		return
	}
	if isUndo {
		if err = validateBindingUndo(current, *req.ExpectedVersion, initiator, req.ProfileID, e.bindingNowMs()); err != nil {
			return
		}
	}
	var targetProf ProfileRecord
	var targetRouteFP, targetEnv string
	if req.ProfileID != "" {
		if targetProf, err = validateTargetProfileForBinding(cfg, req.ProfileID); err != nil {
			return
		}
		targetRouteFP, targetEnv = profileRouteFingerprint(targetProf), string(targetProf.PrimaryEnv())
		if isUndo {
			if current.Undo.RouteFingerprint != "" && current.Undo.RouteFingerprint != targetRouteFP {
				return res, nil, bindingError(ErrCodeProfileRouteChanged, msgProfileRouteChanged, nil)
			}
			targetEnv = firstNonEmptyStr(current.Undo.ActiveEnv, targetEnv)
		} else if !current.Detached && current.ProfileID == targetProf.ID && current.RouteFingerprint != "" && current.RouteFingerprint != targetRouteFP {
			return res, nil, bindingError(ErrCodeProfileRouteChanged, msgProfileRouteChanged, nil)
		}
	}
	if !isUndo && !justInitialized && ((current.Detached && req.ProfileID == "") ||
		(!current.Detached && req.ProfileID != "" && current.ProfileID == req.ProfileID && current.RouteFingerprint == targetRouteFP)) {
		return ThreadBindingSetResult{ThreadBindingView: projectThreadBindingView(current, cfg)}, current, nil
	}
	blockers, err := e.collectLocalSwitchBlockers(ctx, threadID, wsID, current)
	if err != nil {
		return
	}
	if err = blockers.firstError(); err != nil {
		return
	}
	expectedCurVer := current.Version
	if len(blockers.transports) > 0 {
		var sourceProf *ProfileRecord
		if cfg != nil && current.ProfileID != "" {
			if sp, ok := cfg.Profiles[current.ProfileID]; ok {
				cp := normalizeLandscapeProfile(sp)
				sourceProf = &cp
			}
		}
		releaseLock()
		if err = e.verifyTransportsReleased(ctx, sourceProf, blockers.transports); err != nil {
			return
		}
		unlock, locked = e.lockBindingScope(wsID, threadID), true
		if cfg, err = e.settingsMgr.Load(ctx); err != nil {
			return
		}
		if req.ProfileID != "" {
			if targetProf, err = validateTargetProfileForBinding(cfg, req.ProfileID); err != nil {
				return
			}
			if profileRouteFingerprint(targetProf) != targetRouteFP {
				return res, nil, bindingError(ErrCodeProfileRouteChanged, msgProfileRouteChanged, nil)
			}
		}
		latestRaw, lerr := e.loadThreadBinding(ctx, threadID)
		if lerr != nil {
			return res, nil, lerr
		}
		latestCheck, cerr := checkBindingCAS(latestRaw, current, justInitialized, isUndo, expectedCurVer)
		if cerr != nil {
			return res, nil, cerr
		}
		if reBlockers, berr := e.collectLocalSwitchBlockers(ctx, threadID, wsID, latestCheck); berr != nil {
			return res, nil, berr
		} else if rerr := reBlockers.firstError(); rerr != nil {
			return res, nil, rerr
		}
	}
	var saved ThreadBindingRecord
	var oldProf BindingProfile
	var undoUntil *int64
	if err = store.RunInTx(ctx, e.kv, func(tx store.KVTx) error {
		latestRaw, lerr := loadThreadBindingFromTx(tx, threadID)
		if lerr != nil {
			return lerr
		}
		latest, cerr := checkBindingCAS(latestRaw, current, justInitialized, isUndo, expectedCurVer)
		if cerr != nil {
			return cerr
		}
		nowMs := e.bindingNowMs()
		if isUndo {
			if uerr := validateBindingUndo(latest, *req.ExpectedVersion, initiator, req.ProfileID, nowMs); uerr != nil {
				return uerr
			}
		}
		next := *latest
		next.Contexts = maps.Clone(latest.Contexts)
		if act := latest.activeContext(); act != nil {
			oldProf = act.Profile
			next.saveActiveContext(*act)
		} else if latest.ProfileID != "" {
			oldProf = BindingProfile{ID: latest.ProfileID}
			if cfg != nil {
				if p, ok := cfg.Profiles[latest.ProfileID]; ok {
					oldProf = bindingProfileFromRecord(p)
				}
			}
		}
		next.Version, next.UpdatedAt, next.Diagnostic = latest.Version+1, time.UnixMilli(nowMs).UTC().Format(time.RFC3339Nano), ""
		if isUndo {
			prev := *latest.Undo
			next.ProfileID, next.Source, next.ActiveEnv, next.RouteFingerprint, next.Detached, next.Undo =
				prev.ProfileID, prev.Source, prev.ActiveEnv, prev.RouteFingerprint, prev.Detached, nil
		} else {
			next.Source = bindingSourceManual
			if req.ProfileID == "" {
				next.ProfileID, next.ActiveEnv, next.RouteFingerprint, next.Detached = "", "", "", true
			} else {
				next.ProfileID, next.ActiveEnv, next.RouteFingerprint, next.Detached = targetProf.ID, targetEnv, targetRouteFP, false
				if next.Contexts == nil {
					next.Contexts = map[string]ThreadBindingContext{}
				}
				if tKey := threadContextKey(targetProf.ID, targetRouteFP, targetEnv); next.Contexts[tKey].Profile.ID == "" {
					next.Contexts[tKey] = newThreadBindingContext(targetProf, targetEnv, targetRouteFP, wsID)
				}
			}
			if !isMCP && !isAgentCaller(caller) {
				until := nowMs + bindingUndoWindowMs
				next.Undo = &ThreadBindingUndoSnapshot{
					ProfileID: latest.ProfileID, Source: latest.Source, ActiveEnv: latest.ActiveEnv, RouteFingerprint: latest.RouteFingerprint,
					Detached: latest.Detached, WorkspaceID: wsID, Initiator: initiator, Version: next.Version, UndoUntil: until,
				}
				undoUntil = &until
			} else {
				next.Undo = nil
			}
		}
		if serr := saveThreadBindingInTx(tx, next); serr != nil {
			return serr
		}
		saved = next
		return nil
	}); err != nil {
		return
	}
	e.invalidateBindingProfileRoute(oldProf)
	if req.ProfileID != "" {
		e.invalidateProfileRecordRoutes(targetProf)
	}
	e.resetThreadCaches(wsID, "")
	view := projectThreadBindingView(&saved, cfg)
	e.emitBindingChanged(saved.ThreadID, view.ProfileID, view.Source)
	return ThreadBindingSetResult{ThreadBindingView: view, UndoUntil: undoUntil}, &saved, nil
}
func (e *Engine) BindSystemForAgent(ctx context.Context, caller *protocol.RpcCaller, profileID string) (ThreadBindingSetResult, error) {
	if caller == nil || strings.TrimSpace(caller.ThreadId) == "" {
		return ThreadBindingSetResult{}, bindingError(ErrCodeThreadRequired, msgThreadRequired, nil)
	}
	if strings.TrimSpace(profileID) == "" || strings.ContainsAny(profileID, " \t\r\n") {
		return ThreadBindingSetResult{}, bindingError(ErrCodeInvalidBindingParams, msgInvalidBindParamsMCP, nil)
	}
	agentCaller := *caller
	agentCaller.Surface = "agent"
	res, _, err := e.setThreadBinding(ctx, &agentCaller, setBindingRequest{ThreadID: caller.ThreadId, ProfileID: profileID}, true)
	return res, err
}
func (e *Engine) registerBindingRPCs() {
	e.registerRPCMap(map[string]rpcHandler{
		"sap.binding.get": e.rpcBindingGet, "sap.binding.set": e.rpcBindingSet, "sap.binding.assignOwner": e.rpcBindingAssignOwner,
	})
}
func withScopeMismatchCheck(raw json.RawMessage, caller *protocol.RpcCaller, err error) error {
	if misErr := probeThreadScopeMismatch(raw, caller); misErr != nil {
		return misErr
	}
	return err
}
func (e *Engine) rpcBindingGet(ctx context.Context, raw json.RawMessage, caller *protocol.RpcCaller) (any, error) {
	if caller == nil || strings.TrimSpace(caller.ThreadId) == "" {
		return nil, bindingError(ErrCodeThreadRequired, msgThreadRequired, nil)
	}
	threadID, err := parseStrictBindingGetParams(raw)
	if err != nil {
		return nil, withScopeMismatchCheck(raw, caller, err)
	}
	verifiedID, err := e.verifyCallerThread(ctx, caller, threadID)
	if err != nil {
		return nil, err
	}
	_, view, _, err := e.initOrLoadThreadBinding(ctx, caller, verifiedID, true)
	return view, err
}
func (e *Engine) rpcBindingSet(ctx context.Context, raw json.RawMessage, caller *protocol.RpcCaller) (any, error) {
	if caller == nil || strings.TrimSpace(caller.ThreadId) == "" {
		return nil, bindingError(ErrCodeThreadRequired, msgThreadRequired, nil)
	}
	isMCP := isAgentCaller(caller)
	req, err := parseStrictSetBindingParams(raw, isMCP)
	if err != nil {
		return nil, withScopeMismatchCheck(raw, caller, err)
	}
	res, _, err := e.setThreadBinding(ctx, caller, req, isMCP)
	return res, err
}
func (e *Engine) ResolveThreadBindingContext(ctx context.Context, ws protocol.WorkspaceRef, threadID string, requireProfile bool) (*ResolvedContext, error) {
	tid := strings.TrimSpace(threadID)
	if tid == "" {
		return nil, bindingError(ErrCodeThreadRequired, msgThreadRequired, nil)
	}
	rec, err := e.loadThreadBinding(ctx, threadID)
	if err != nil {
		return nil, err
	}
	if rec == nil || rec.Detached || strings.TrimSpace(rec.ProfileID) == "" {
		return nil, bindingError(ErrCodeProfileNotFound, msgProfileNotFound, nil)
	}
	cfg, norm, _, err := e.loadValidatedProfile(ctx, rec.ProfileID, rec.RouteFingerprint, nil, nil, nil)
	if err != nil {
		return nil, err
	}
	saved := rec.toWorkspaceBinding(cfg)
	if !requireProfile {
		return &ResolvedContext{Workspace: ws, Saved: saved, ThreadID: tid}, nil
	}
	resolvedProfile, err := e.settingsMgr.CredentialsFor(ctx, norm, false)
	if err != nil {
		return nil, err
	}
	return &ResolvedContext{Workspace: ws, Saved: saved, Profile: &resolvedProfile, TimeoutMs: e.settingsMgr.TimeoutMs(cfg), ThreadID: tid}, nil
}
func (e *Engine) assertWriteAllowedForEnv(prof *ProfileRecord, rawTargetEnv, operation string) error {
	var env policy.Environment
	if strings.TrimSpace(rawTargetEnv) != "" {
		parsed, _, err := parseTargetEnv(rawTargetEnv)
		if err != nil {
			return err
		}
		env = parsed
	} else if prof != nil {
		env = normalizeLandscapeProfile(*prof).PrimaryEnv()
	}
	if err := e.assertWriteTargetAllowed(prof, rawTargetEnv, operation); err != nil {
		return mapLandscapeWriteError(err, env)
	}
	return nil
}
