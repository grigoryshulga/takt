package engine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"time"

	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/domain/diagnostics"
	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/gitworktree"
	"sap-ade-sidecar/internal/operations"
	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/store"
	"sap-ade-sidecar/internal/views"
)

type (
	callerFocusCtxKey struct{}
	roleProfileCtxKey struct{}
)

func withCallerFocus(ctx context.Context, caller *protocol.RpcCaller) context.Context {
	if caller == nil {
		return ctx
	}
	return context.WithValue(ctx, callerFocusCtxKey{}, caller)
}

func callerFocusFromContext(ctx context.Context) *protocol.RpcCaller {
	if ctx == nil {
		return nil
	}
	c, _ := ctx.Value(callerFocusCtxKey{}).(*protocol.RpcCaller)
	return c
}

func withRoleProfile(ctx context.Context, profile string) context.Context {
	if t := strings.TrimSpace(profile); t != "" {
		return context.WithValue(ctx, roleProfileCtxKey{}, t)
	}
	return ctx
}

func roleProfileFromContext(ctx context.Context) string {
	if ctx == nil {
		return ""
	}
	s, _ := ctx.Value(roleProfileCtxKey{}).(string)
	return s
}

func WorkspaceStorageKey(workspaceID string) string { return canonical.StorageKey(workspaceID) }

type BindingProfile struct {
	ID      string `json:"id"`
	Label   string `json:"label"`
	System  string `json:"system"`
	Client  string `json:"client"`
	BaseURL string `json:"baseUrl"`
}

type BindingBaseline struct {
	SHA         string            `json:"sha,omitempty"`
	Paths       []string          `json:"paths,omitempty"`
	Etag        string            `json:"etag,omitempty"`
	PartEtags   map[string]string `json:"partEtags,omitempty"`
	Hash        string            `json:"hash,omitempty"`
	Transport   string            `json:"transport,omitempty"`
	Repository  bool              `json:"repository,omitempty"`
	PackageName string            `json:"packageName,omitempty"`
}

func (b BindingBaseline) PartEtag(part string) string {
	if len(b.PartEtags) == 0 {
		return ""
	}
	return strings.TrimSpace(b.PartEtags[strings.ToLower(strings.TrimSpace(part))])
}

type WorkspaceBinding struct {
	Profile           BindingProfile             `json:"profile"`
	Transports        []string                   `json:"transports"`
	Baselines         map[string]BindingBaseline `json:"baselines,omitempty"`
	TransportCreation map[string]any             `json:"transportCreation,omitempty"`
	AgentRequests     []map[string]any           `json:"agentRequests,omitempty"`
	ForkCommit        string                     `json:"forkCommit,omitempty"`
	Detached          bool                       `json:"detached,omitempty"`
}

type ResolvedContext struct {
	Workspace protocol.WorkspaceRef
	Saved     WorkspaceBinding
	Profile   *ProfileRecord
	TimeoutMs int
	ThreadID  string
}

func routeOfBinding(p BindingProfile) canonical.Route {
	return canonical.Route{BaseURL: p.BaseURL, System: p.System, Client: p.Client}
}
func routeOfProfile(p ProfileRecord) canonical.Route {
	return canonical.Route{BaseURL: p.BaseURL, System: p.System, Client: p.Client}
}
func defaultHostID(hostID string) string { return firstNonEmptyStr(hostID, "local") }

func normalizeNamespaceSet(items []string) map[string]bool {
	if len(items) == 0 {
		return nil
	}
	ns := make(map[string]bool, len(items))
	for _, item := range items {
		if t := strings.ToUpper(strings.TrimSpace(item)); t != "" {
			ns[t] = true
		}
	}
	return ns
}

func (e *Engine) loadBinding(ctx context.Context, workspaceID string) (*WorkspaceBinding, error) {
	if e.kv == nil || strings.TrimSpace(workspaceID) == "" {
		return nil, nil
	}
	raw, found, err := e.kv.Get(ctx, WorkspaceStorageKey(workspaceID))
	if err != nil || !found || len(raw) == 0 {
		return nil, err
	}
	var b WorkspaceBinding
	if err := json.Unmarshal(raw, &b); err != nil {
		return nil, err
	}
	if b.Transports == nil {
		b.Transports = []string{}
	}
	return &b, nil
}

func (e *Engine) saveBindingRecord(ctx context.Context, workspaceID string, b WorkspaceBinding) error {
	if b.Transports == nil {
		b.Transports = []string{}
	}
	raw, err := json.Marshal(b)
	if err != nil {
		return err
	}
	return e.kv.Set(ctx, WorkspaceStorageKey(workspaceID), raw)
}

func (e *Engine) loadEffectiveBinding(ctx context.Context, workspaceID string) (*WorkspaceBinding, error) {
	if caller := callerFocusFromContext(ctx); caller != nil && strings.TrimSpace(caller.ThreadId) != "" {
		rec, err := e.loadThreadBinding(ctx, caller.ThreadId)
		if err != nil {
			return nil, err
		}
		if rec != nil {
			var cfg *LoadedSettings
			if e.settingsMgr != nil {
				cfg, _ = e.settingsMgr.Load(ctx)
			}
			wb := rec.toWorkspaceBinding(cfg)
			return &wb, nil
		}
	}
	return e.loadBinding(ctx, workspaceID)
}

func (e *Engine) saveEffectiveBinding(ctx context.Context, workspaceID string, b WorkspaceBinding) error {
	if b.Transports == nil {
		b.Transports = []string{}
	}
	if caller := callerFocusFromContext(ctx); caller != nil && strings.TrimSpace(caller.ThreadId) != "" {
		unlock := e.lockBindingScope("", caller.ThreadId)
		defer unlock()
		updatedThread := false
		err := store.RunInTx(ctx, e.kv, func(tx store.KVTx) error {
			rec, lerr := loadThreadBindingFromTx(tx, caller.ThreadId)
			if lerr != nil || rec == nil {
				return lerr
			}
			act := rec.activeContext()
			if act == nil {
				act = &ThreadBindingContext{Profile: b.Profile, ActiveEnv: rec.ActiveEnv, RouteFingerprint: rec.RouteFingerprint, WorkspaceID: workspaceID}
			}
			act.Transports = append([]string(nil), b.Transports...)
			act.Baselines, act.TransportCreation, act.AgentRequests = cloneBaselines(b.Baselines), cloneAnyMap(b.TransportCreation), cloneMapSlice(b.AgentRequests)
			act.ForkCommit, act.WorkspaceID = firstNonEmptyStr(b.ForkCommit, act.ForkCommit), firstNonEmptyStr(act.WorkspaceID, workspaceID)
			rec.saveActiveContext(*act)
			rec.UpdatedAt = e.bindingNow().UTC().Format(time.RFC3339Nano)
			updatedThread = true
			return saveThreadBindingInTx(tx, *rec)
		})
		if err != nil || updatedThread {
			return err
		}
	}
	return e.saveBindingRecord(ctx, workspaceID, b)
}

func (e *Engine) readFocusedContext(ctx context.Context) (*protocol.FocusedContext, error) {
	if e.capabilities.FocusViaCaller {
		if caller := callerFocusFromContext(ctx); caller != nil && strings.TrimSpace(caller.WorkspaceId) != "" {
			return &protocol.FocusedContext{WorkspaceId: strings.TrimSpace(caller.WorkspaceId), HostId: "local"}, nil
		}
	}
	if e.workspace == nil {
		return nil, nil
	}
	return e.workspace.ReadFocusedContext(ctx)
}

func isLocalWorkspace(w protocol.WorkspaceRef) bool { return w.HostId == "" || w.HostId == "local" }

func normalizeWorkspacePath(raw string) string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ""
	}
	cleaned := filepath.Clean(trimmed)
	if resolved, err := filepath.EvalSymlinks(cleaned); err == nil && resolved != "" {
		cleaned = filepath.Clean(resolved)
	}
	return cleaned
}

func normalizedPathsEqual(a, b string) bool {
	if a == "" || b == "" {
		return false
	}
	if runtime.GOOS == "windows" {
		return strings.EqualFold(a, b)
	}
	return a == b
}

func workspaceMatchesIdentifier(w protocol.WorkspaceRef, identifier string) bool {
	id := strings.TrimSpace(identifier)
	return id != "" && (w.ID == id || (strings.TrimSpace(w.Path) != "" && normalizedPathsEqual(normalizeWorkspacePath(w.Path), normalizeWorkspacePath(id))))
}

func findFocusedWorkspace(catalog protocol.ListWorkspacesResult, current *protocol.FocusedContext) *protocol.WorkspaceRef {
	if current == nil {
		return nil
	}
	target := strings.TrimSpace(current.WorkspaceId)
	if target == "" || (current.HostId != "" && current.HostId != "local") || (current.HostId == "" && catalog.Truncated) {
		return nil
	}
	matchUnique := func(pred func(protocol.WorkspaceRef) bool) (*protocol.WorkspaceRef, int) {
		var m []protocol.WorkspaceRef
		for _, w := range catalog.Workspaces {
			if (current.HostId == "" || isLocalWorkspace(w)) && pred(w) {
				m = append(m, w)
			}
		}
		if len(m) == 1 && isLocalWorkspace(m[0]) {
			return &m[0], 1
		}
		return nil, len(m)
	}
	if ws, n := matchUnique(func(w protocol.WorkspaceRef) bool { return w.ID == target }); ws != nil || n > 1 {
		return ws
	}
	if normTarget := normalizeWorkspacePath(target); normTarget != "" {
		ws, _ := matchUnique(func(w protocol.WorkspaceRef) bool {
			return strings.TrimSpace(w.Path) != "" && normalizedPathsEqual(normalizeWorkspacePath(w.Path), normTarget)
		})
		return ws
	}
	return nil
}

func (e *Engine) requireFocus(ctx context.Context, workspaceID, label string) (*protocol.FocusedContext, error) {
	label, targetID := firstNonEmptyStr(label, "worktree"), strings.TrimSpace(workspaceID)
	current, err := e.readFocusedContext(ctx)
	if err != nil {
		return nil, err
	}
	if targetID != "" && current != nil && strings.TrimSpace(current.WorkspaceId) != "" {
		if current.WorkspaceId == targetID && current.HostId == "local" {
			return current, nil
		}
		if e.workspace != nil && (current.HostId == "local" || current.HostId == "") {
			if catalog, err := e.workspace.ListWorkspaces(ctx); err == nil {
				if ws := findFocusedWorkspace(catalog, current); ws != nil {
					if current.WorkspaceId == targetID {
						return current, nil
					}
					if workspaceMatchesIdentifier(*ws, targetID) {
						return &protocol.FocusedContext{WorkspaceId: ws.ID, HostId: "local"}, nil
					}
				}
			}
		}
	}
	return nil, fmt.Errorf("Откройте нужное %s и повторите действие.", label)
}

func (e *Engine) activeWorktree(ctx context.Context, workspaceID, label string) (protocol.WorkspaceRef, error) {
	if e.workspace == nil {
		return protocol.WorkspaceRef{}, errors.New("Для этой операции требуется локальное Git-worktree.")
	}
	catalog, err := e.workspace.ListWorkspaces(ctx)
	if err != nil {
		return protocol.WorkspaceRef{}, err
	}
	current, err := e.readFocusedContext(ctx)
	if err != nil {
		return protocol.WorkspaceRef{}, err
	}
	ws := findFocusedWorkspace(catalog, current)
	if targetID := strings.TrimSpace(workspaceID); targetID != "" && (ws == nil || !workspaceMatchesIdentifier(*ws, targetID)) {
		return protocol.WorkspaceRef{}, fmt.Errorf("Откройте нужное %s и повторите действие.", firstNonEmptyStr(label, "worktree"))
	}
	if ws == nil || strings.TrimSpace(ws.Path) == "" {
		return protocol.WorkspaceRef{}, errors.New("Для этой операции требуется локальное Git-worktree.")
	}
	return *ws, nil
}

func (e *Engine) currentWorktree(ctx context.Context) (*protocol.WorkspaceRef, error) {
	if e.workspace == nil {
		return nil, nil
	}
	current, err := e.readFocusedContext(ctx)
	if err != nil || current == nil || strings.TrimSpace(current.WorkspaceId) == "" {
		return nil, err
	}
	catalog, err := e.workspace.ListWorkspaces(ctx)
	if err != nil {
		return nil, err
	}
	return findFocusedWorkspace(catalog, current), nil
}

func (e *Engine) resolveContextFor(ctx context.Context, ws protocol.WorkspaceRef, saved *WorkspaceBinding, requireProfile bool) (*ResolvedContext, error) {
	if saved == nil || saved.Detached {
		return nil, errors.New(msgThreadProfileNotBound)
	}
	if !requireProfile {
		return &ResolvedContext{Workspace: ws, Saved: *saved}, nil
	}
	cfg, err := e.settingsMgr.Load(ctx)
	if err != nil {
		return nil, err
	}
	profile, ok := cfg.Profiles[saved.Profile.ID]
	if !ok || !sameRoute(routeOfProfile(profile), routeOfBinding(saved.Profile)) {
		return nil, errors.New("Верните исходный профиль SAP для этого треда в настройках плагина.")
	}
	if profile.Verification == "unverified" {
		return nil, errors.New("Проверьте и сохраните профиль этого треда в настройках SAP.")
	}
	resolvedProfile, err := e.settingsMgr.CredentialsFor(ctx, profile, false)
	if err != nil {
		return nil, err
	}
	return &ResolvedContext{Workspace: ws, Saved: *saved, Profile: &resolvedProfile, TimeoutMs: e.settingsMgr.TimeoutMs(cfg)}, nil
}

func (e *Engine) activeContext(ctx context.Context, workspaceID string, requireProfile bool) (*ResolvedContext, error) {
	ws, err := e.activeWorktree(ctx, workspaceID, "SAP-worktree")
	if err != nil {
		return nil, err
	}
	saved, err := e.loadEffectiveBinding(ctx, ws.ID)
	if err != nil {
		return nil, err
	}
	rc, err := e.resolveContextFor(ctx, ws, saved, requireProfile)
	if err != nil {
		return nil, err
	}
	if caller := callerFocusFromContext(ctx); caller != nil {
		rc.ThreadID = strings.TrimSpace(caller.ThreadId)
	}
	return rc, nil
}

func (e *Engine) boundTransportContext(ctx context.Context, workspaceID, number string, requireProfile bool) (*ResolvedContext, error) {
	rc, err := e.activeContext(ctx, workspaceID, requireProfile)
	if err != nil {
		return nil, err
	}
	if !slices.Contains(rc.Saved.Transports, number) {
		return nil, errors.New("Транспорт не привязан к этому треду.")
	}
	return rc, nil
}

func (e *Engine) RequireBoundFocus(ctx context.Context, opCtx *operations.WorkspaceContext) error {
	if opCtx == nil {
		return errors.New("Привязка SAP изменилась. Откройте новый предпросмотр.")
	}
	cur, err := e.activeContext(ctx, opCtx.Workspace.ID, false)
	if err != nil {
		return err
	}
	if cur.Workspace.Path != opCtx.Workspace.Path ||
		(opCtx.Saved != nil && opCtx.Saved.Profile != nil && (cur.Saved.Profile.ID != opCtx.Saved.Profile.ID ||
			!sameRoute(routeOfBinding(cur.Saved.Profile), canonical.Route{BaseURL: opCtx.Saved.Profile.BaseURL, System: opCtx.Saved.Profile.System, Client: opCtx.Saved.Profile.Client}))) {
		return errors.New("Привязка SAP изменилась. Откройте новый предпросмотр.")
	}
	_, err = e.requireFocus(ctx, opCtx.Workspace.ID, "SAP-worktree")
	return err
}

func (e *Engine) saveNewBinding(ctx context.Context, workspaceID string, profile ProfileRecord, ws protocol.WorkspaceRef, expectedFork string) (WorkspaceBinding, error) {
	forkCommit := ""
	if strings.TrimSpace(ws.Path) != "" {
		if repo, err := gitworktree.OpenLocalGit(ctx, ws.Path, gitworktree.OpenGitOptions{Isolated: true}); err == nil {
			if fromReflog, err := gitworktree.BranchCreation(ctx, repo, expectedFork); err == nil && fromReflog != "" {
				forkCommit = fromReflog
			}
		}
	}
	binding := WorkspaceBinding{Profile: bindingProfileFromRecord(profile), Transports: []string{}, ForkCommit: forkCommit}
	if err := e.saveBindingRecord(ctx, workspaceID, binding); err != nil {
		return WorkspaceBinding{}, err
	}
	return binding, nil
}

func bindingSnapshot(workspaceID string, saved WorkspaceBinding) map[string]any {
	baselines, transports := saved.Baselines, saved.Transports
	if baselines == nil {
		baselines = map[string]BindingBaseline{}
	}
	if transports == nil {
		transports = []string{}
	}
	out := map[string]any{
		"workspaceId": workspaceID, "transports": transports, "baselines": baselines,
		"profile": map[string]any{"id": saved.Profile.ID, "label": saved.Profile.Label, "system": saved.Profile.System, "client": saved.Profile.Client},
	}
	if len(saved.TransportCreation) > 0 {
		out["transportCreation"] = saved.TransportCreation
	}
	if len(saved.AgentRequests) > 0 {
		var active []map[string]any
		for _, req := range saved.AgentRequests {
			if st := strFromMap(req, "state"); st != "dismissed" && st != "confirmed" && st != "completed" {
				active = append(active, req)
			}
		}
		if len(active) > 0 {
			out["agentRequests"] = active
		}
	}
	return out
}

func (e *Engine) displayProfile(ctx context.Context, saved WorkspaceBinding) map[string]any {
	prof := ProfileRecord{ID: saved.Profile.ID, Label: saved.Profile.Label, System: saved.Profile.System, Client: saved.Profile.Client, BaseURL: saved.Profile.BaseURL}
	if e.settingsMgr != nil {
		if cfg, err := e.settingsMgr.Load(ctx); err == nil && cfg != nil {
			if configured, ok := cfg.Profiles[saved.Profile.ID]; ok && sameRoute(routeOfProfile(configured), routeOfBinding(saved.Profile)) {
				prof = configured
			}
		}
	}
	norm := normalizeLandscapeProfile(prof)
	return map[string]any{
		"id": norm.ID, "label": norm.Label, "system": norm.System, "client": norm.Client,
		"defaultEnv": string(norm.PrimaryEnv()), "availableEnvs": norm.AvailableEnvs(), "environments": norm.ToPublicEnvironments(),
	}
}

func selectProfile(cfg *LoadedSettings, id string, expectedRoute *canonical.Route) (ProfileRecord, error) {
	p, ok := cfg.Profiles[id]
	if !ok {
		return ProfileRecord{}, errors.New("Выберите профиль SAP.")
	}
	if expectedRoute != nil && !sameRoute(routeOfProfile(p), *expectedRoute) {
		return ProfileRecord{}, errors.New("Цель профиля SAP изменилась. Обновите список профилей.")
	}
	if p.Verification == "unverified" {
		return ProfileRecord{}, errors.New("Проверьте и сохраните профиль в настройках SAP.")
	}
	return p, nil
}

func (rc *ResolvedContext) toOperationsContext() *operations.WorkspaceContext {
	if rc == nil {
		return nil
	}
	var opProfile *operations.ProfileConfig
	if rc.Profile != nil {
		var user, pass string
		if rc.Profile.Credentials != nil {
			user, pass = rc.Profile.Credentials.User, rc.Profile.Credentials.Password
		}
		env := string(rc.Profile.PrimaryEnv())
		opProfile = &operations.ProfileConfig{
			ID: rc.Profile.ID, Label: rc.Profile.Label, System: rc.Profile.System, Client: rc.Profile.Client, BaseURL: rc.Profile.BaseURL,
			Env: env, Environment: env, Credentials: diagnostics.Credentials{User: user, Password: pass},
			UserFile: rc.Profile.UserFile, PasswordFile: rc.Profile.PasswordFile, AllowedNamespaces: rc.Profile.AllowedNamespaces,
			Verification: rc.Profile.Verification, Tier: rc.Profile.Tier,
			ATCGateMode: rc.Profile.ATCGateMode, ATCGateThreshold: rc.Profile.ATCGateThreshold,
			ATCGateAction: rc.Profile.ATCGateAction, DefaultCheckVariant: rc.Profile.DefaultCheckVariant,
		}
	} else if rc.Saved.Profile.ID != "" {
		env := string(policy.ResolveSapEnvironment(rc.toPolicyProfile()))
		opProfile = &operations.ProfileConfig{
			ID: rc.Saved.Profile.ID, Label: rc.Saved.Profile.Label, System: rc.Saved.Profile.System,
			Client: rc.Saved.Profile.Client, BaseURL: rc.Saved.Profile.BaseURL, Env: env, Environment: env,
		}
	}
	baselines := make(map[string]operations.BaselineRecord, len(rc.Saved.Baselines))
	for k, b := range rc.Saved.Baselines {
		baselines[k] = operations.BaselineRecord{SHA: b.SHA, System: rc.Saved.Profile.System, Client: rc.Saved.Profile.Client, ETag: b.Etag, Hash: b.Hash}
	}
	return &operations.WorkspaceContext{
		Workspace: operations.WorkspaceRef{ID: rc.Workspace.ID, Path: rc.Workspace.Path, Kind: "worktree", HostID: defaultHostID(rc.Workspace.HostId)},
		ThreadID:  rc.ThreadID, Profile: opProfile,
		Saved: &operations.SavedWorkspace{Profile: opProfile, Transports: append([]string(nil), rc.Saved.Transports...), Baselines: baselines},
	}
}

func (rc *ResolvedContext) toViewsContext() *views.BoundContext {
	if rc == nil {
		return nil
	}
	vp := views.Profile{
		ID: rc.Saved.Profile.ID, Label: rc.Saved.Profile.Label, System: rc.Saved.Profile.System,
		Client: rc.Saved.Profile.Client, BaseURL: rc.Saved.Profile.BaseURL, Env: string(policy.ResolveSapEnvironment(rc.toPolicyProfile())),
	}
	if rc.Profile != nil {
		vp.ID, vp.Label, vp.System, vp.Client, vp.BaseURL = rc.Profile.ID, rc.Profile.Label, rc.Profile.System, rc.Profile.Client, rc.Profile.BaseURL
		vp.Env, vp.Tier, vp.ReadOnly, vp.AllowWrites = string(rc.Profile.PrimaryEnv()), rc.Profile.Tier, rc.Profile.ReadOnly, rc.Profile.AllowWrites
		if rc.Profile.Credentials != nil {
			vp.User, vp.Password = rc.Profile.Credentials.User, rc.Profile.Credentials.Password
		} else {
			vp.User, _ = readCredentialFile(rc.Profile.UserFile)
			vp.Password, _ = readCredentialFile(rc.Profile.PasswordFile)
		}
		vp.AllowedNamespaces = normalizeNamespaceSet(rc.Profile.AllowedNamespaces)
		if rc.TimeoutMs > 0 {
			vp.Timeout = time.Duration(rc.TimeoutMs) * time.Millisecond
		}
	}
	baselines := make(map[string]views.BaselineRecord, len(rc.Saved.Baselines))
	for k, b := range rc.Saved.Baselines {
		baselines[k] = views.BaselineRecord{
			SHA: b.SHA, Paths: append([]string(nil), b.Paths...), Etag: b.Etag, Hash: b.Hash,
			Transport: b.Transport, Repository: b.Repository, PackageName: b.PackageName,
		}
	}
	return &views.BoundContext{
		Workspace: views.Workspace{ID: rc.Workspace.ID, Name: rc.Workspace.Name, Path: rc.Workspace.Path, Branch: rc.Workspace.Branch, Project: rc.Workspace.ProjectId, Kind: "worktree", HostID: defaultHostID(rc.Workspace.HostId)},
		Profile:   vp, Timeout: vp.Timeout,
		Saved: views.SavedBinding{
			Profile: vp, Transports: append([]string(nil), rc.Saved.Transports...), Baselines: baselines,
			ForkCommit: rc.Saved.ForkCommit, Detached: rc.Saved.Detached,
		},
	}
}

func (rc *ResolvedContext) toPolicyProfile() *policy.ProfileInfo {
	if rc == nil {
		return nil
	}
	if rc.Profile != nil {
		return &policy.ProfileInfo{ID: rc.Profile.ID, Env: string(rc.Profile.PrimaryEnv()), Label: rc.Profile.Label, System: rc.Profile.System, Client: rc.Profile.Client, Tier: rc.Profile.Tier}
	}
	if rc.Saved.Profile.ID != "" {
		return &policy.ProfileInfo{ID: rc.Saved.Profile.ID, Label: rc.Saved.Profile.Label, System: rc.Saved.Profile.System, Client: rc.Saved.Profile.Client}
	}
	return nil
}

func (rc *ResolvedContext) toCredentials() diagnostics.Credentials {
	if rc == nil || rc.Profile == nil || rc.Profile.Credentials == nil {
		return diagnostics.Credentials{}
	}
	return diagnostics.Credentials{User: rc.Profile.Credentials.User, Password: rc.Profile.Credentials.Password}
}

func (rc *ResolvedContext) toGitBinding() gitworktree.WorkspaceBinding {
	baselines := make(map[string]gitworktree.Baseline, len(rc.Saved.Baselines))
	for k, b := range rc.Saved.Baselines {
		baselines[k] = gitworktree.Baseline{
			SHA: b.SHA, Paths: append([]string(nil), b.Paths...), Etag: b.Etag, Hash: b.Hash,
			Transport: b.Transport, PackageName: b.PackageName, System: rc.Saved.Profile.System, Client: rc.Saved.Profile.Client,
		}
	}
	return gitworktree.WorkspaceBinding{
		Profile:  &canonical.Route{ID: rc.Saved.Profile.ID, BaseURL: rc.Saved.Profile.BaseURL, System: rc.Saved.Profile.System, Client: rc.Saved.Profile.Client},
		Detached: rc.Saved.Detached, Baselines: baselines, ForkCommit: rc.Saved.ForkCommit,
	}
}

func (e *Engine) agentWorkspaceForPath(ctx context.Context, rootPath string) (protocol.WorkspaceRef, error) {
	if e.workspace == nil {
		return protocol.WorkspaceRef{}, errors.New("Open the MCP server for one registered local Git worktree.")
	}
	catalog, err := e.workspace.ListWorkspaces(ctx)
	if err != nil {
		return protocol.WorkspaceRef{}, err
	}
	if catalog.Truncated {
		return protocol.WorkspaceRef{}, errors.New("The host returned an incomplete worktree registry.")
	}
	realRoot := normalizeWorkspacePath(rootPath)
	var matches []protocol.WorkspaceRef
	for _, ws := range catalog.Workspaces {
		if isLocalWorkspace(ws) && strings.TrimSpace(ws.Path) != "" && normalizeWorkspacePath(ws.Path) == realRoot {
			matches = append(matches, ws)
		}
	}
	if len(matches) != 1 {
		return protocol.WorkspaceRef{}, errors.New("Open the MCP server for one registered local Git worktree.")
	}
	return matches[0], nil
}

func (e *Engine) findLocalWorkspaceByID(ctx context.Context, workspaceID string) (*protocol.WorkspaceRef, error) {
	if e.workspace == nil || strings.TrimSpace(workspaceID) == "" {
		return nil, errors.New("Для этой операции требуется локальное Git-worktree.")
	}
	catalog, err := e.workspace.ListWorkspaces(ctx)
	if err != nil {
		return nil, err
	}
	for i := range catalog.Workspaces {
		if w := catalog.Workspaces[i]; isLocalWorkspace(w) && strings.TrimSpace(w.Path) != "" && workspaceMatchesIdentifier(w, workspaceID) {
			return &w, nil
		}
	}
	return nil, errors.New("Для этой операции требуется локальное Git-worktree.")
}

func (e *Engine) resolveThreadContextByID(ctx context.Context, workspaceID, threadID string, requireProfile bool) (*ResolvedContext, error) {
	wsID, tid := strings.TrimSpace(workspaceID), strings.TrimSpace(threadID)
	if wsID == "" {
		return nil, errors.New("SAP workspaceId is empty")
	}
	if tid == "" {
		return nil, bindingError(ErrCodeThreadRequired, msgThreadProfileNotBound, nil)
	}
	ws, err := e.findLocalWorkspaceByID(ctx, wsID)
	if err != nil {
		return nil, err
	}
	rec, err := e.loadThreadBinding(ctx, tid)
	if err != nil {
		return nil, err
	}
	if rec == nil || rec.Detached || strings.TrimSpace(rec.ProfileID) == "" {
		return nil, bindingError(ErrCodeProfileNotFound, msgThreadProfileNotBound, nil)
	}
	return e.ResolveThreadBindingContext(ctx, *ws, tid, requireProfile)
}

func parallelMap[In, Out any](items []In, concurrency int, fn func(int, In) Out) []Out {
	out := make([]Out, len(items))
	if len(items) == 0 {
		return out
	}
	if concurrency <= 0 {
		concurrency = 1
	}
	sem := make(chan struct{}, concurrency)
	var wg sync.WaitGroup
	for i, it := range items {
		wg.Add(1)
		go func(idx int, v In) {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			out[idx] = fn(idx, v)
		}(i, it)
	}
	wg.Wait()
	return out
}

func uniqueStrings(items []string, trim, upper bool) []string {
	seen := make(map[string]struct{}, len(items))
	out := make([]string, 0, len(items))
	for _, s := range items {
		if trim {
			s = strings.TrimSpace(s)
		}
		if upper {
			s = strings.ToUpper(s)
		}
		if s == "" {
			continue
		}
		if _, dup := seen[s]; !dup {
			seen[s] = struct{}{}
			out = append(out, s)
		}
	}
	return out
}
