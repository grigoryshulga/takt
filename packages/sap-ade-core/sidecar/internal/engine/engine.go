package engine

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"sap-ade-sidecar/internal/agentmcp"
	"sap-ade-sidecar/internal/bugreport"
	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/codeexec"
	"sap-ade-sidecar/internal/dataengine"
	"sap-ade-sidecar/internal/domain/diagnostics"
	"sap-ade-sidecar/internal/domain/failure"
	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/gitworktree"
	"sap-ade-sidecar/internal/jobs"
	"sap-ade-sidecar/internal/operations"
	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/sap"
	"sap-ade-sidecar/internal/sappr"
	"sap-ade-sidecar/internal/store"
	"sap-ade-sidecar/internal/telemetry"
	"sap-ade-sidecar/internal/views"
)

const (
	CoreVersion            = "dev"
	DefaultShutdownTimeout = 5 * time.Second
)

var (
	ErrEngineClosed   = errors.New("SAP ADE engine is closed")
	activeCoreVersion atomic.Pointer[string]
)

func init() {
	v := CoreVersion
	activeCoreVersion.Store(&v)
}
func CurrentCoreVersion() string {
	if p := activeCoreVersion.Load(); p != nil && *p != "" {
		return *p
	}
	return CoreVersion
}
func SetCoreVersion(version string) {
	v := normalizeCoreVersion(version)
	activeCoreVersion.Store(&v)
}
func normalizeCoreVersion(version string) string {
	v := strings.TrimSpace(version)
	if v == "" || strings.IndexFunc(v, func(r rune) bool { return r < 0x20 || r == 0x7f }) >= 0 {
		return CoreVersion
	}
	return v
}
func (e *Engine) effectiveCoreVersion() string {
	if e != nil {
		if p := e.coreVersion.Load(); p != nil && *p != "" {
			return *p
		}
	}
	return CurrentCoreVersion()
}

type Options struct {
	StateDir, HostName, CoreVersion, TaktVersion string
	Capabilities                                 protocol.HostCapabilities
	Config                                       protocol.CorePathsConfig
	Secrets                                      protocol.SecretStore
	Workspace                                    protocol.WorkspaceProvider
	Notifier                                     protocol.Notifier
	HostStorage                                  protocol.HostStorage
	HostSettings                                 protocol.HostSettings
	Logger                                       *sap.Logger
	Telemetry                                    *telemetry.Config
	PushReportTimeout, ShutdownTimeout           time.Duration
	BugReporting                                 *bugreport.Config
	BugReportOptions                             *bugreport.Options
	Threads                                      ThreadDirectory
	Clock                                        func() time.Time
	CTSStatusChecker                             CTSStatusChecker
	BeforeWorkOwnerCommit                        func(tx store.KVTx, workID, ownerThreadID string) error
	KVStore                                      store.KVStore
}

type rpcHandler func(ctx context.Context, params json.RawMessage, caller *protocol.RpcCaller) (any, error)
type navigationTarget struct {
	WorkspaceID string         `json:"workspaceId,omitempty"`
	Panel       string         `json:"panel,omitempty"`
	Target      map[string]any `json:"target,omitempty"`
}

type Engine struct {
	mu, checkpointMu, wsMuLock, stateMu, postAtcMu sync.Mutex
	opsWG, startupWG, postAtcWG, outboxWG          sync.WaitGroup
	initialized, started                           atomic.Bool
	closed, ownsKV                                 bool
	closeDone                                      chan struct{}
	opts                                           Options
	coreVersion                                    atomic.Pointer[string]
	stateDir, hostName                             string
	capabilities                                   protocol.HostCapabilities
	config                                         protocol.CorePathsConfig
	kv                                             store.KVStore
	settingsStore                                  settingsPort
	secrets                                        protocol.SecretStore
	workspace                                      protocol.WorkspaceProvider
	threads                                        ThreadDirectory
	notifier                                       protocol.Notifier
	logger                                         *sap.Logger
	audit                                          *store.AuditLogger
	sapBridge                                      *SAPBridge
	dataEngine                                     *dataengine.Engine
	settingsMgr                                    *SettingsManager
	telemetry                                      *telemetry.Reporter
	pushReportTimeout                              time.Duration
	classInspectorEnrichTimeout                    time.Duration
	onEnrichReadDone                               func(tool string, args map[string]any)
	bugReports                                     *bugreport.Manager
	localCache                                     *gitworktree.LocalCache
	serverCtx                                      context.Context
	serverCancel                                   context.CancelFunc
	transports                                     *views.TransportReader
	repo                                           *views.RepositoryReader
	mcpDispatcher                                  *agentmcp.Dispatcher
	rpcHandlers                                    map[string]rpcHandler
	wsMu                                           map[string]*sync.Mutex
	navigation                                     *navigationTarget
	threadMu                                       sync.RWMutex
	workspaceThreadIDs                             map[string]string
	postAtcRuns                                    map[string]*postAtcRunState
	pubStore                                       *sappr.PublicationStore
	prMgr                                          *sappr.Manager
	jobRunner                                      *jobs.BackgroundJobRunner
	mergeRunner                                    *sappr.MergeRunner
	outboxWorker                                   *store.OutboxWorker
}

func newBareEngine(opts Options) *Engine {
	return &Engine{
		opts: opts, rpcHandlers: make(map[string]rpcHandler, 120), wsMu: make(map[string]*sync.Mutex),
		workspaceThreadIDs: make(map[string]string),
	}
}
func New(opts Options) (*Engine, error) {
	e := newBareEngine(opts)
	if err := e.initSubsystems(opts); err != nil {
		return nil, err
	}
	return e, nil
}
func NewUnstarted(opts Options) *Engine { return newBareEngine(opts) }
func NewStandalone(ctx context.Context, worktreeRoot, stateDir, roleProfile string) (*Engine, error) {
	return NewStandaloneWithVersion(ctx, worktreeRoot, stateDir, roleProfile, "")
}
func NewStandaloneWithVersion(_ context.Context, worktreeRoot, stateDir, roleProfile, coreVersion string) (*Engine, error) {
	if strings.TrimSpace(stateDir) == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return nil, fmt.Errorf("resolve home directory: %w", err)
		}
		stateDir = filepath.Join(home, ".sap-ade")
	}
	cfg := defaultCorePathsConfig()
	if rp := strings.TrimSpace(roleProfile); rp != "" {
		cfg.McpRoleProfile = rp
	}
	return New(Options{
		StateDir: stateDir, HostName: "SAP ADE Standalone", Config: cfg,
		Secrets: newFileSecretStore(stateDir), Workspace: newStandaloneWorkspaceProvider(worktreeRoot),
		Notifier: noopNotifier{}, CoreVersion: coreVersion,
	})
}
func defaultCorePathsConfig() protocol.CorePathsConfig {
	return protocol.CorePathsConfig{
		McpServerName: agentmcp.DefaultServerName, DiffDirectory: ".sap-ade-diffs", HistoryDirectory: ".sap-ade-history",
		ViewDirectory: ".sap-ade-views", ContextDirectory: ".sap-ade/context", ContextSpillThresholdBytes: 8192,
		ContextSpillMaxFiles: 50, ContextSpillMaxAgeMs: 86400000, McpRoleProfile: "full",
		PublicationGitSubdir: "sap-ade-publications", LegacyPublicationGitSubdirs: []string{"orca-sap-publications"},
		AuditLogFile: "audit.jsonl", PolicyFileName: ".sap-ade-policy.json",
	}
}
func mergeCorePathsConfig(in protocol.CorePathsConfig) protocol.CorePathsConfig {
	def := defaultCorePathsConfig()
	for _, p := range [][2]*string{
		{&in.McpServerName, &def.McpServerName}, {&in.DiffDirectory, &def.DiffDirectory}, {&in.HistoryDirectory, &def.HistoryDirectory},
		{&in.ViewDirectory, &def.ViewDirectory}, {&in.ContextDirectory, &def.ContextDirectory}, {&in.McpRoleProfile, &def.McpRoleProfile},
		{&in.PublicationGitSubdir, &def.PublicationGitSubdir}, {&in.AuditLogFile, &def.AuditLogFile}, {&in.PolicyFileName, &def.PolicyFileName},
	} {
		if *p[0] == "" {
			*p[0] = *p[1]
		}
	}
	if in.ContextSpillThresholdBytes <= 0 {
		in.ContextSpillThresholdBytes = def.ContextSpillThresholdBytes
	}
	if in.ContextSpillMaxFiles <= 0 {
		in.ContextSpillMaxFiles = def.ContextSpillMaxFiles
	}
	if in.ContextSpillMaxAgeMs <= 0 {
		in.ContextSpillMaxAgeMs = def.ContextSpillMaxAgeMs
	}
	if len(in.LegacyPublicationGitSubdirs) == 0 {
		in.LegacyPublicationGitSubdirs = def.LegacyPublicationGitSubdirs
	}
	return in
}
func (e *Engine) initSubsystems(opts Options) error {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.closed {
		return ErrEngineClosed
	}
	if e.initialized.Load() {
		return nil
	}
	e.opts = opts
	cv := CurrentCoreVersion()
	if strings.TrimSpace(opts.CoreVersion) != "" {
		cv = normalizeCoreVersion(opts.CoreVersion)
	}
	e.coreVersion.Store(&cv)
	e.stateDir, e.hostName = strings.TrimSpace(opts.StateDir), firstNonEmptyStr(opts.HostName, "SAP ADE")
	e.capabilities, e.config = opts.Capabilities, mergeCorePathsConfig(opts.Config)
	e.secrets, e.workspace, e.threads, e.logger, e.notifier = opts.Secrets, opts.Workspace, opts.Threads, opts.Logger, opts.Notifier
	if e.notifier == nil {
		e.notifier = noopNotifier{}
	}
	switch {
	case e.capabilities.HostStorage && opts.HostStorage != nil:
		e.kv, e.ownsKV = newHostStorageAdapter(opts.HostStorage), false
	case opts.KVStore != nil:
		e.kv, e.ownsKV = opts.KVStore, true
	case e.stateDir != "":
		sq, err := store.OpenSQLiteStore(e.stateDir)
		if err != nil {
			return fmt.Errorf("open sqlite store: %w", err)
		}
		e.kv, e.ownsKV = sq, true
	default:
		e.kv, e.ownsKV = store.NewMemoryStore(), true
	}
	if e.capabilities.HostSettings && opts.HostSettings != nil {
		e.settingsStore = opts.HostSettings
	} else if e.stateDir != "" {
		ss, err := store.NewSettingsStore(e.stateDir)
		if err != nil {
			if e.ownsKV {
				_ = e.kv.Close()
			}
			return fmt.Errorf("open settings store: %w", err)
		}
		e.settingsStore = ss
	}
	e.audit = store.NewAuditLogger(store.AuditLoggerOptions{
		Storage: e.kv, Stream: e.config.AuditLogFile,
		OnEvent: func(ev store.AuditEvent) {
			if ev.WorktreeID != nil {
				_ = e.notifier.UIEvent("sap.audit.changed", map[string]any{"workspaceId": *ev.WorktreeID})
			}
		},
		Log: func(msg string) { _ = e.notifier.Log("warn", msg, nil) },
	})
	e.sapBridge = NewSAPBridge(sap.NewClientPool())
	e.settingsMgr = newSettingsManager(e.hostName, e.kv, e.settingsStore, e.secrets, e.workspace, e.notifier, e.sapBridge)
	e.sapBridge.SetDefaultTimeoutFunc(func(ctx context.Context) int {
		if cfg, err := e.settingsMgr.Load(ctx); err == nil {
			return e.settingsMgr.TimeoutMs(cfg)
		}
		return int(defaultSAPHTTPTimeout / time.Millisecond)
	})
	e.pushReportTimeout = opts.PushReportTimeout
	e.initTelemetry(opts)
	e.initBugReporting(opts)
	e.localCache = gitworktree.NewLocalCache()
	e.dataEngine = dataengine.NewEngine(dataengine.Options{StateDir: e.stateDir, KV: e.kv})
	requireFocusFn := func(ctx context.Context, workspaceID string) error {
		_, err := e.requireFocus(ctx, workspaceID, "SAP-worktree")
		return err
	}
	applyTargetEnv := func(ctx context.Context, rc *ResolvedContext, bc *views.BoundContext) error {
		if rawEnv, toolOrRPC, ok := targetEnvFromContext(ctx); ok {
			target, err := e.resolveReadTarget(ctx, rc.Profile, rawEnv, toolOrRPC)
			if err != nil {
				return err
			}
			bc.Profile = target.Profile
		}
		return nil
	}
	loadViewCtx := func(ctx context.Context, workspaceID string) (*views.BoundContext, error) {
		rc, err := e.activeContext(ctx, workspaceID, true)
		if err != nil {
			return nil, err
		}
		bc := rc.toViewsContext()
		return bc, applyTargetEnv(ctx, rc, bc)
	}
	e.transports = views.NewTransportReader(views.TransportReaderDeps{
		Storage: e.kv, RequireFocus: requireFocusFn, ReadSap: e.sapBridge.ReadTool,
		LoadBoundContext: func(ctx context.Context, workspaceID, transportNumber string, withCredentials bool) (*views.BoundContext, error) {
			var (
				rc  *ResolvedContext
				err error
			)
			if transportNumber != "" {
				rc, err = e.boundTransportContext(ctx, workspaceID, transportNumber, withCredentials)
			} else {
				rc, err = e.activeContext(ctx, workspaceID, withCredentials)
			}
			if err != nil {
				return nil, err
			}
			bc := rc.toViewsContext()
			if withCredentials {
				return bc, applyTargetEnv(ctx, rc, bc)
			}
			return bc, nil
		},
	})
	e.repo = views.NewRepositoryReader(views.RepositoryReaderDeps{LoadContext: loadViewCtx, RequireFocus: requireFocusFn, ReadSap: e.sapBridge.ReadTool})
	maxFiles, maxAge := e.config.ContextSpillMaxFiles, time.Duration(e.config.ContextSpillMaxAgeMs)*time.Millisecond
	e.mcpDispatcher = agentmcp.NewDispatcher(agentmcp.DispatcherConfig{
		ServerName: strings.TrimSpace(e.config.McpServerName), ServerVersion: e.effectiveCoreVersion(),
		Backend: &engineMCPBackend{engine: e}, Audit: e.audit,
		RoleProfileFunc: func(ctx context.Context, _ *agentmcp.Scope) (agentmcp.RoleProfile, error) {
			if override := roleProfileFromContext(ctx); override != "" {
				return agentmcp.NormalizeRoleProfile(override)
			}
			if e.config.McpRoleProfile != "" && e.config.McpRoleProfile != string(agentmcp.ProfileFull) {
				return agentmcp.NormalizeRoleProfile(e.config.McpRoleProfile)
			}
			if e.settingsMgr != nil {
				if cfg, err := e.settingsMgr.Load(ctx); err == nil && cfg.RoleProfile != "" {
					return agentmcp.NormalizeRoleProfile(cfg.RoleProfile)
				}
			}
			return agentmcp.NormalizeRoleProfile(e.config.McpRoleProfile)
		},
		SpillOptions: &agentmcp.SpillMiddlewareOptions{
			ThresholdBytes: e.config.ContextSpillThresholdBytes, ContextDirectory: e.config.ContextDirectory,
			MaxFiles: &maxFiles, MaxAge: &maxAge,
		},
		TimeoutFunc: func(ctx context.Context, _ *agentmcp.Scope) time.Duration {
			if cfg, err := e.settingsMgr.Load(ctx); err == nil {
				return time.Duration(e.settingsMgr.TimeoutMs(cfg)) * time.Millisecond
			}
			return defaultTimeoutSeconds * time.Second
		},
		OnCacheInvalidate: func(workspaceID, worktreeRoot string) {
			if e.localCache != nil && workspaceID != "" {
				e.localCache.Invalidate(workspaceID, worktreeRoot)
			}
		},
		CodeExec: codeexec.NewManager(codeexec.ManagerOptions{Clock: codeexec.FuncClock(opts.Clock)}),
		Now:      opts.Clock,
	})
	if cat := e.mcpDispatcher.SkillsCatalog(); cat != nil && cat.Warning() != "" {
		_ = e.notifier.Log("warn", cat.Warning(), nil)
	}
	if err := e.initSapPrSubsystems(); err != nil {
		return fmt.Errorf("init sap pr subsystems: %w", err)
	}
	for _, reg := range []func(){
		e.registerSettingsRPCs, e.registerBindingRPCs, e.registerWorktreeRPCs, e.registerContextReadRPCs,
		e.registerDatasetRPCs, e.registerLocalViewRPCs, e.registerCoreMiscRPCs, e.registerV010RPCs,
		e.registerATCRPCs, e.registerNavigationLocksRPCs, e.registerWave2RPCs, e.registerPackageRPCs,
		e.registerSyncRPCs, e.registerBugReportRPCs, e.registerPrRPCs, e.registerJobsRPCs,
	} {
		reg()
	}
	e.initialized.Store(true)
	return nil
}

func (e *Engine) registerCoreMiscRPCs() {
	e.registerRPCMap(map[string]rpcHandler{
		"sap.audit.list": rpcTyped(func(ctx context.Context, q protocol.AuditQuery, _ *protocol.RpcCaller) (any, error) {
			return e.queryAuditProtocol(ctx, q)
		}),
		"sap.bindings.summary":  e.rpcBindingsSummary,
		"sap.navigation.take":   e.rpcNavigationTake,
		"sap.diff.readSnapshot": e.rpcDiffReadSnapshot,
	})
}

func (e *Engine) rpcNavigationTake(_ context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	wsID := strFromMap(decodeMap(raw), "workspaceId")
	e.stateMu.Lock()
	defer e.stateMu.Unlock()
	if e.navigation == nil || (wsID != "" && e.navigation.WorkspaceID != "" && e.navigation.WorkspaceID != wsID) {
		return nil, nil
	}
	out := e.navigation
	e.navigation = nil
	return out, nil
}

func (e *Engine) rpcBindingsSummary(ctx context.Context, raw json.RawMessage, caller *protocol.RpcCaller) (any, error) {
	preferredThreadID := strFromMap(decodeMap(raw), "threadId")
	if preferredThreadID == "" && caller != nil {
		preferredThreadID = strings.TrimSpace(caller.ThreadId)
	}
	return views.CollectBindingsSummary(ctx, views.CollectBindingsSummaryDeps{
		PreferredThreadID: preferredThreadID, Storage: e.kv,
		ListWorkspaces: func(lctx context.Context) ([]views.Workspace, error) {
			if e.workspace == nil {
				return []views.Workspace{}, nil
			}
			res, err := e.workspace.ListWorkspaces(lctx)
			if err != nil {
				return nil, err
			}
			out := make([]views.Workspace, len(res.Workspaces))
			for i, w := range res.Workspaces {
				out[i] = views.Workspace{ID: w.ID, Name: w.Name, Path: w.Path, Branch: w.Branch, Project: w.ProjectId, Kind: "worktree", HostID: defaultHostID(w.HostId)}
			}
			return out, nil
		},
		SettingsAll: func(sctx context.Context) (map[string]json.RawMessage, error) {
			if e.settingsStore == nil {
				return map[string]json.RawMessage{}, nil
			}
			return e.settingsStore.GetAll(sctx)
		},
	})
}

func (e *Engine) rpcDiffReadSnapshot(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in := decodeRPC[struct{ WorkspaceID, Token, Path, SnapshotPath string }](raw)
	ws, err := e.activeWorktree(ctx, in.WorkspaceID, "worktree")
	if err != nil {
		return nil, err
	}
	relPath := firstNonEmptyStr(in.SnapshotPath, in.Path, in.Token)
	diffDir := strings.Trim(strings.ReplaceAll(strings.TrimSpace(e.config.DiffDirectory), "\\", "/"), "/")
	if relPath == "" || !gitworktree.ValidRelativePath(relPath) || (diffDir != "" && !strings.HasPrefix(relPath, diffDir+"/")) {
		return nil, views.ErrSnapshotNotOpen
	}
	read, err := gitworktree.ReadRelativeFile(ctx, ws.Path, relPath, gitworktree.ReadFileOptions{MaxBytes: 8*1024*1024 + gitworktree.DefaultMaxFileBytes})
	if err != nil {
		return nil, views.ErrSnapshotNotOpen
	}
	rawText, err := gitworktree.Text(read.Bytes)
	if err != nil {
		return nil, views.ErrSnapshotNotOpen
	}
	var docMap map[string]any
	_ = json.Unmarshal([]byte(rawText), &docMap)
	return map[string]any{
		"rawText": rawText, "contentBytes": len(rawText), "contentDigest": canonical.Hash(rawText), "document": docMap,
	}, nil
}

func decodeMap(raw json.RawMessage) map[string]any {
	m := map[string]any{}
	if len(raw) > 0 {
		_ = json.Unmarshal(raw, &m)
	}
	return m
}
func strFromMap(m map[string]any, key string) string {
	v, _ := m[key].(string)
	return strings.TrimSpace(v)
}
func boolFromMap(m map[string]any, key string) bool { v, _ := m[key].(bool); return v }
func extractResultETag(result map[string]any) string {
	w, _ := result["write"].(map[string]any)
	return firstNonEmptyStr(strFromMap(result, "etag"), strFromMap(w, "etag"))
}
func extractResultTask(result, receipt map[string]any) string {
	w, _ := result["write"].(map[string]any)
	return firstNonEmptyStr(strFromMap(result, "task"), strFromMap(w, "task"), strFromMap(receipt, "task"))
}
func isNormalizedReadback(result map[string]any) bool {
	w, _ := result["write"].(map[string]any)
	return boolFromMap(result, "normalizedReadback") || boolFromMap(w, "normalizedReadback")
}
func setIfNonEmpty(m map[string]any, key, val string) {
	if val != "" {
		m[key] = val
	}
}
func opProfileToPolicyInfo(p *operations.ProfileConfig) *policy.ProfileInfo {
	if p == nil {
		return nil
	}
	return &policy.ProfileInfo{
		ID: p.ID, Label: p.Label, Name: p.Name, System: p.System, Client: p.Client, Tier: p.Tier, Env: p.Env, Environment: p.Environment,
	}
}

func (e *Engine) agentMcpAndRoleProfile(ctx context.Context) (bool, string) {
	agentMcp, roleProfile := false, firstNonEmptyStr(e.config.McpRoleProfile, "full")
	if e.settingsStore == nil {
		return agentMcp, roleProfile
	}
	all, err := e.settingsStore.GetAll(ctx)
	if err != nil || all == nil {
		return agentMcp, roleProfile
	}
	if raw := all["agentMcp"]; len(raw) > 0 {
		_ = json.Unmarshal(raw, &agentMcp)
	}
	if raw := all["mcpRoleProfile"]; len(raw) > 0 {
		var s string
		if json.Unmarshal(raw, &s) == nil && strings.TrimSpace(s) != "" {
			roleProfile = strings.TrimSpace(s)
		}
	}
	return agentMcp, roleProfile
}

func (e *Engine) emitSettingsChanged(ctx context.Context, key string) {
	if e.settingsMgr != nil {
		e.settingsMgr.InvalidateSnapshotCache()
	}
	if e.notifier == nil {
		return
	}
	agentMcp, roleProfile := e.agentMcpAndRoleProfile(ctx)
	_ = e.notifier.UIEvent("sap.settings.changed", map[string]any{"key": key, "agentMcp": agentMcp, "mcpRoleProfile": roleProfile})
}

func (e *Engine) MCPDispatcher() *agentmcp.Dispatcher { return e.mcpDispatcher }
func (e *Engine) RegisteredRPCMethods() []string      { return slices.Sorted(maps.Keys(e.rpcHandlers)) }
func (e *Engine) registerRPC(method string, h rpcHandler) {
	e.rpcHandlers[method] = h
}
func (e *Engine) registerRPCMap(handlers map[string]rpcHandler) { maps.Copy(e.rpcHandlers, handlers) }
func rpcTyped[T any](fn func(context.Context, T, *protocol.RpcCaller) (any, error)) rpcHandler {
	return func(ctx context.Context, raw json.RawMessage, caller *protocol.RpcCaller) (any, error) {
		return fn(ctx, decodeRPC[T](raw), caller)
	}
}
func (e *Engine) lockWorkspaceMutation(workspaceID string) func() {
	key := firstNonEmptyStr(workspaceID, "__global__")
	e.wsMuLock.Lock()
	mu, ok := e.wsMu[key]
	if !ok {
		mu = &sync.Mutex{}
		e.wsMu[key] = mu
	}
	e.wsMuLock.Unlock()
	mu.Lock()
	return mu.Unlock
}
func (e *Engine) shutdownTimeout() time.Duration {
	if e != nil && e.opts.ShutdownTimeout > 0 {
		return e.opts.ShutdownTimeout
	}
	return DefaultShutdownTimeout
}
func (e *Engine) beginOperation(ctx context.Context) (context.Context, func(), error) {
	if e == nil {
		return ctx, func() {}, ErrEngineClosed
	}
	e.mu.Lock()
	if e.closed {
		e.mu.Unlock()
		return ctx, func() {}, ErrEngineClosed
	}
	serverCtx := e.serverCtx
	e.opsWG.Add(1)
	e.mu.Unlock()
	if ctx == nil {
		ctx = context.Background()
	}
	opCtx := ctx
	var cancel context.CancelFunc
	var stopAfter func() bool
	if serverCtx != nil && serverCtx != ctx {
		opCtx, cancel = context.WithCancel(ctx)
		stopAfter = context.AfterFunc(serverCtx, cancel)
	}
	return opCtx, func() {
		if stopAfter != nil {
			stopAfter()
		}
		if cancel != nil {
			cancel()
		}
		e.opsWG.Done()
	}, nil
}
func (e *Engine) CallRPC(ctx context.Context, method string, rawParams json.RawMessage, caller *protocol.RpcCaller) protocol.RpcCallResult {
	opCtx, endOp, err := e.beginOperation(ctx)
	if err != nil {
		return protocol.RpcCallResult{
			OK: false, Code: "engine_closed", Error: err.Error(),
			Failure: failure.New("ENGINE_CLOSED", "rpc", failure.EffectNone, failure.RetryNone, err.Error()),
		}
	}
	defer endOp()
	entry, known := protocol.LookupRPCManifest(method)
	h, ok := e.rpcHandlers[method]
	if !known || !ok {
		return protocol.RpcCallResult{OK: false, Code: "not_found", Error: fmt.Sprintf("Unknown SAP RPC method: %s", method)}
	}
	callCtx := withCallerFocus(opCtx, caller)
	if len(rawParams) == 0 {
		rawParams = json.RawMessage(`{}`)
	}
	wsID, callerThread := "", ""
	if caller != nil {
		wsID, callerThread = strings.TrimSpace(caller.WorkspaceId), strings.TrimSpace(caller.ThreadId)
	}
	if wsID == "" {
		p := decodeRPC[struct {
			WorkspaceID   string `json:"workspaceId"`
			WorkspaceRoot string `json:"workspaceRoot"`
		}](rawParams)
		wsID = firstNonEmptyStr(p.WorkspaceID, p.WorkspaceRoot)
	}
	isBindingMethod := method == "sap.binding.get" || method == "sap.binding.set" || method == "sap.binding.assignOwner"
	isThreadScopedCompat := (method == "sap.attach" || method == "sap.settingsDetach") && callerThread != ""
	if callerThread != "" && wsID != "" && !isBindingMethod && !isThreadScopedCompat {
		e.rememberWorkspaceThread(wsID, caller.ThreadId)
	}
	if entry.Access == protocol.AccessOperate && !slices.Contains([]string{"sap.attach", "sap.settingsDetach", "sap.binding.set", "sap.binding.assignOwner"}, method) {
		defer e.lockWorkspaceMutation(wsID)()
	}
	if err := callCtx.Err(); err != nil {
		return e.formatRPCError(err, entry.Stateful)
	}
	val, err := h(callCtx, rawParams, caller)
	if err != nil {
		res := e.formatRPCError(err, entry.Stateful)
		e.observeRPCIssueTelemetry(callCtx, method, rawParams, err, res)
		return res
	}
	if callerThread != "" && wsID == "" && !isBindingMethod && !isThreadScopedCompat {
		if m, ok := val.(map[string]any); ok {
			if resultWsID := strings.TrimSpace(strFromMap(m, "workspaceId")); resultWsID != "" {
				e.rememberWorkspaceThread(resultWsID, caller.ThreadId)
			}
		}
	}
	return protocol.RpcCallResult{OK: true, Data: val}
}

type reviewStateError interface{ ReviewStateValue() string }

func shouldExposeSAPErrorCode(sapCode string) bool {
	return strings.HasPrefix(sapCode, "LANDSCAPE_") || strings.HasPrefix(sapCode, "ENV_POLICY_") ||
		slices.Contains([]string{operations.CodeATCGateBlocked, operations.CodeOperationUnresolved, operations.CodeAgentReviewNotFound}, sapCode)
}
func isTransportSAPErrorCode(sapCode string) bool {
	return strings.HasPrefix(sapCode, "HTTP_") || strings.HasPrefix(sapCode, "GATEWAY_")
}
func redactRPCErrorData(v any) any {
	switch x := v.(type) {
	case string:
		return store.RedactAuditText(x, diagnostics.Credentials{}, nil)
	case map[string]any:
		out := make(map[string]any, len(x))
		for k, val := range x {
			out[k] = redactRPCErrorData(val)
		}
		return out
	case []any:
		out := make([]any, len(x))
		for i, val := range x {
			out[i] = redactRPCErrorData(val)
		}
		return out
	default:
		return v
	}
}
func (e *Engine) formatRPCError(err error, stateful bool) protocol.RpcCallResult {
	redactText := func(s string) string { return store.RedactAuditText(s, diagnostics.Credentials{}, nil) }
	msg := firstNonEmptyStr(redactText(err.Error()), "SAP operation failed.")
	var (
		se     *operations.SAPError
		pde    *policy.PolicyDeniedError
		domErr *sappr.DomainError
		rse    reviewStateError
		hasSE  = errors.As(err, &se) && se != nil
		hasPDE = errors.As(err, &pde) && pde != nil
		hasDom = errors.As(err, &domErr) && domErr != nil
	)
	typedFail, hasTypedFail := failure.As(err)
	reviewState := ""
	switch {
	case errors.As(err, &rse):
		reviewState = rse.ReviewStateValue()
	case hasSE && se.ReviewState != "":
		reviewState = se.ReviewState
	case stateful && !((hasSE && se.MutationMayHaveOccur != nil && !*se.MutationMayHaveOccur) || hasPDE || hasDom || (hasTypedFail && typedFail.Effect == failure.EffectNone)):
		reviewState = "unknown"
	}
	code := "rpc_error"
	var errData any
	switch {
	case hasDom && domErr.Code != "":
		code = domErr.Code
		if len(domErr.Details) > 0 {
			errData = redactRPCErrorData(domErr.Details)
		}
	case hasPDE && pde.SAPCode != "":
		code = pde.SAPCode
	case hasSE && se.SAPCode != "" && (shouldExposeSAPErrorCode(se.SAPCode) || (len(se.Details) > 0 && !isTransportSAPErrorCode(se.SAPCode))):
		code = se.SAPCode
		if len(se.Details) > 0 {
			errData = redactRPCErrorData(se.Details)
		}
	}
	if wireFail := failure.From(err).Wire(redactText); wireFail != nil {
		wireFail.Message = msg
		if wireFail.Code == "" {
			wireFail.Code = code
		}
		return protocol.RpcCallResult{OK: false, Data: errData, Code: code, Error: msg, Failure: wireFail, ReviewState: reviewState}
	}
	return protocol.RpcCallResult{OK: false, Data: errData, Code: code, Error: msg, ReviewState: reviewState}
}
func (e *Engine) applySettingsKeyEffects(ctx context.Context, key string) {
	switch key {
	case "telemetry":
		e.refreshTelemetryConfig(ctx)
	case "bugReporting":
		e.refreshBugReportConfig(ctx)
	}
}
func handleInitConnRequest(e *Engine, conn *protocol.Conn, method string, fn func(context.Context, json.RawMessage) (any, error)) {
	conn.HandleRequest(method, func(reqCtx context.Context, _ string, raw json.RawMessage) (any, error) {
		if !e.initialized.Load() {
			return nil, &protocol.RPCError{Code: protocol.CodeInvalidRequest, Message: "Engine not initialized"}
		}
		opCtx, endOp, err := e.beginOperation(reqCtx)
		if err != nil {
			return nil, &protocol.RPCError{Code: protocol.CodeInvalidRequest, Message: err.Error()}
		}
		defer endOp()
		return fn(opCtx, raw)
	})
}
func handleConnNotification(e *Engine, conn *protocol.Conn, method string, fn func(context.Context, json.RawMessage)) {
	conn.HandleNotification(method, func(nCtx context.Context, _ string, raw json.RawMessage) {
		opCtx, endOp, err := e.beginOperation(nCtx)
		if err != nil {
			return
		}
		defer endOp()
		fn(opCtx, raw)
	})
}
func unmarshalConnParams[T any](raw json.RawMessage, allowEmpty bool) (params T, err error) {
	if allowEmpty && len(raw) == 0 {
		return params, nil
	}
	if err = json.Unmarshal(raw, &params); err != nil {
		return params, &protocol.RPCError{Code: protocol.CodeInvalidParams, Message: err.Error()}
	}
	return params, nil
}
func handleInitConnTyped[T any](e *Engine, conn *protocol.Conn, method string, allowEmpty bool, fn func(context.Context, T) (any, error)) {
	handleInitConnRequest(e, conn, method, func(opCtx context.Context, raw json.RawMessage) (any, error) {
		params, err := unmarshalConnParams[T](raw, allowEmpty)
		if err != nil {
			return nil, err
		}
		return fn(opCtx, params)
	})
}
func (e *Engine) ServeConn(ctx context.Context, conn *protocol.Conn) error {
	conn.HandleRequest("initialize", func(reqCtx context.Context, _ string, raw json.RawMessage) (any, error) {
		if err := reqCtx.Err(); err != nil {
			return nil, err
		}
		params, err := unmarshalConnParams[protocol.InitializeParams](raw, true)
		if err != nil {
			return nil, err
		}
		if !e.initialized.Load() {
			opts := e.opts
			opts.StateDir, opts.HostName = firstNonEmptyStr(params.StateDir, opts.StateDir), firstNonEmptyStr(params.HostName, opts.HostName)
			if hv := strings.TrimSpace(params.HostVersion); hv != "" && strings.TrimSpace(opts.TaktVersion) == "" {
				opts.TaktVersion = hv
			}
			opts.Capabilities, opts.Config = params.Capabilities, params.Config
			if opts.Secrets == nil {
				opts.Secrets = protocol.NewRemoteSecrets(conn)
			}
			if opts.Workspace == nil {
				opts.Workspace = protocol.NewRemoteWorkspace(conn)
			}
			if opts.Notifier == nil {
				opts.Notifier = protocol.NewRemoteNotifier(conn)
			}
			if params.Capabilities.HostStorage && opts.HostStorage == nil {
				opts.HostStorage = protocol.NewRemoteStorage(conn)
			}
			if params.Capabilities.HostSettings && opts.HostSettings == nil {
				opts.HostSettings = protocol.NewRemoteSettings(conn)
			}
			if err := e.initSubsystems(opts); err != nil {
				return nil, &protocol.RPCError{Code: protocol.CodeInternalError, Message: err.Error()}
			}
			e.startAsync(ctx)
		}
		if err := reqCtx.Err(); err != nil {
			return nil, err
		}
		return protocol.InitializeResult{
			ProtocolVersion: protocol.ProtocolVersion, CoreVersion: e.effectiveCoreVersion(),
			RpcManifest: protocol.DefaultRPCManifest(), McpTools: agentmcp.AllToolDescriptors(),
		}, nil
	})
	conn.HandleRequest("rpc.call", func(reqCtx context.Context, _ string, raw json.RawMessage) (any, error) {
		if !e.initialized.Load() {
			return nil, &protocol.RPCError{Code: protocol.CodeInvalidRequest, Message: "Engine not initialized"}
		}
		params, err := unmarshalConnParams[protocol.RpcCallParams](raw, false)
		if err != nil {
			return nil, err
		}
		if reqCtx.Err() != nil {
			return nil, reqCtx.Err()
		}
		res := e.CallRPC(reqCtx, params.Method, params.Params, params.Caller)
		if err := reqCtx.Err(); err != nil {
			return nil, err
		}
		return res, nil
	})
	handleInitConnTyped(e, conn, "mcp.request", false, func(opCtx context.Context, params protocol.McpRequestParams) (any, error) {
		resp, err := e.mcpDispatcher.HandleRequest(withRoleProfile(opCtx, params.Identity.RoleProfile), params.Identity, params.Message)
		if err != nil {
			return nil, &protocol.RPCError{Code: protocol.CodeInternalError, Message: err.Error()}
		}
		return protocol.McpRequestResult{Response: resp}, nil
	})
	handleInitConnTyped(e, conn, "audit.query", true, e.queryAuditProtocol)
	handleInitConnRequest(e, conn, "settings.getAll", func(opCtx context.Context, _ json.RawMessage) (any, error) {
		if e.settingsStore == nil {
			return protocol.SettingsGetAllResult{Values: map[string]json.RawMessage{}}, nil
		}
		vals, err := e.settingsStore.GetAll(opCtx)
		if err != nil {
			return nil, err
		}
		if vals == nil {
			vals = map[string]json.RawMessage{}
		}
		return protocol.SettingsGetAllResult{Values: vals}, nil
	})
	handleInitConnTyped(e, conn, "settings.set", false, func(opCtx context.Context, params protocol.SettingsSetParams) (any, error) {
		if e.settingsStore != nil {
			if err := e.settingsStore.Set(opCtx, params.Key, params.Value); err != nil {
				return nil, err
			}
		}
		e.invalidateSettingsCaches()
		e.emitSettingsChanged(opCtx, params.Key)
		e.applySettingsKeyEffects(opCtx, params.Key)
		return protocol.SettingsSetResult{OK: true}, nil
	})
	handleInitConnTyped(e, conn, "command.execute", false, func(_ context.Context, params protocol.CommandExecuteParams) (any, error) {
		return nil, &protocol.RPCError{Code: protocol.CodeMethodNotFound, Message: fmt.Sprintf("Unknown command: %s", params.Name)}
	})
	conn.HandleRequest("shutdown", func(_ context.Context, _ string, _ json.RawMessage) (any, error) {
		if err := e.Close(); err != nil {
			return nil, err
		}
		return protocol.ShutdownResult{OK: true}, nil
	})
	handleConnNotification(e, conn, "workspace.changed", func(_ context.Context, raw json.RawMessage) {
		if e.settingsMgr != nil {
			e.settingsMgr.InvalidateSnapshotCache()
		}
		if wsID := decodeRPC[protocol.WorkspaceChangedParams](raw).WorkspaceId; wsID != "" && e.localCache != nil {
			e.localCache.Invalidate(wsID, "")
		}
	})
	handleConnNotification(e, conn, "workspace.removed", func(opCtx context.Context, raw json.RawMessage) {
		p := decodeRPC[protocol.WorkspaceRemovedParams](raw)
		if e.settingsMgr != nil {
			e.settingsMgr.InvalidateSnapshotCache()
		}
		e.handleWorkspaceRemoved(opCtx, firstNonEmptyStr(p.WorkspaceId, p.WorkspaceListId))
	})
	handleConnNotification(e, conn, "settings.changed", func(opCtx context.Context, raw json.RawMessage) {
		key := decodeRPC[protocol.SettingsChangedParams](raw).Key
		e.invalidateSettingsCaches()
		if slices.Contains([]string{"profiles", "agentMcp", "mcpRoleProfile", "telemetry", "bugReporting"}, key) {
			e.emitSettingsChanged(opCtx, key)
		}
		e.applySettingsKeyEffects(opCtx, key)
	})
	return conn.Serve(ctx)
}
func (e *Engine) invalidateSettingsCaches() {
	if e.settingsMgr != nil {
		e.settingsMgr.InvalidateSnapshotCache()
	}
	if e.sapBridge != nil {
		e.sapBridge.InvalidateTimeoutCache()
	}
}
func (e *Engine) handleWorkspaceRemoved(_ context.Context, workspaceID string) {
	if !e.initialized.Load() || workspaceID == "" {
		return
	}
	e.resetThreadCaches(workspaceID, "")
	e.forgetWorkspaceThread(workspaceID)
}
func (e *Engine) queryAuditProtocol(ctx context.Context, q protocol.AuditQuery) (any, error) {
	res, err := e.audit.Query(ctx, store.AuditQuery{
		WorkspaceID: q.WorkspaceId, ThreadID: q.ThreadId, Env: q.Env, Kind: q.Kind,
		Decision: q.Decision, Outcome: q.Outcome, Tool: q.Tool, Operation: q.Operation,
		ProposalID: q.ProposalId, Search: q.Search, Limit: q.Limit, Offset: q.Offset,
	})
	if err != nil {
		return protocol.AuditQueryResult{}, err
	}
	rawEvents := make([]json.RawMessage, 0, len(res.Events))
	for _, ev := range res.Events {
		if b, err := json.Marshal(ev); err == nil {
			rawEvents = append(rawEvents, json.RawMessage(b))
		}
	}
	return protocol.AuditQueryResult{
		SchemaVersion: res.SchemaVersion, Events: rawEvents, Total: res.Total, HasMore: res.HasMore,
		Facets: &protocol.AuditQueryFacets{Threads: res.Facets.Threads, Tools: res.Facets.Tools, Operations: res.Facets.Operations},
	}, nil
}
func (e *Engine) cancelPostAtcRuns() {
	e.postAtcMu.Lock()
	var cancels []context.CancelFunc
	for _, st := range e.postAtcRuns {
		if st != nil && st.cancel != nil {
			cancels, st.cancel = append(cancels, st.cancel), nil
		}
	}
	e.postAtcMu.Unlock()
	for _, cancel := range cancels {
		cancel()
	}
}
func waitGroupsWithContext(ctx context.Context, wgs ...*sync.WaitGroup) error {
	done := make(chan struct{})
	go func() {
		for _, wg := range wgs {
			if wg != nil {
				wg.Wait()
			}
		}
		close(done)
	}()
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}
func (e *Engine) Close() error {
	if e == nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), e.shutdownTimeout())
	defer cancel()
	return e.CloseWithContext(ctx)
}
func (e *Engine) CloseWithContext(ctx context.Context) error {
	if e == nil {
		return nil
	}
	if ctx == nil {
		ctx = context.Background()
	}
	e.mu.Lock()
	if e.closed {
		done := e.closeDone
		e.mu.Unlock()
		if done != nil {
			<-done
		}
		return nil
	}
	e.closed, e.closeDone = true, make(chan struct{})
	done, mcpDispatcher, sapBridge, dataEngine := e.closeDone, e.mcpDispatcher, e.sapBridge, e.dataEngine
	localCache, audit, kv, ownsKV, jobRunner, serverCancel := e.localCache, e.audit, e.kv, e.ownsKV, e.jobRunner, e.serverCancel
	e.mu.Unlock()
	defer close(done)
	drainCtx := ctx
	if _, hasDeadline := ctx.Deadline(); !hasDeadline {
		var drainCancel context.CancelFunc
		drainCtx, drainCancel = context.WithTimeout(ctx, e.shutdownTimeout())
		defer drainCancel()
	}
	if serverCancel != nil {
		serverCancel()
	}
	e.cancelPostAtcRuns()
	var closeErrs []error
	addErr := func(label string, err error) {
		if err != nil {
			closeErrs = append(closeErrs, fmt.Errorf("%s: %w", label, err))
		}
	}
	if jobRunner != nil {
		addErr("drain job runner", jobRunner.Shutdown(drainCtx))
	}
	if mcpDispatcher != nil {
		mcpDispatcher.Close()
	}
	addErr("drain engine workers", waitGroupsWithContext(drainCtx, &e.opsWG, &e.startupWG, &e.postAtcWG, &e.outboxWG))
	if localCache != nil {
		localCache.InvalidateAll()
	}
	e.closeTelemetry()
	if sapBridge != nil {
		addErr("close sap bridge", sapBridge.Close())
	}
	if dataEngine != nil {
		addErr("close data engine", dataEngine.Close())
	}
	if audit != nil {
		auditCtx, auditCancel := context.WithTimeout(context.Background(), e.shutdownTimeout())
		addErr("flush audit", audit.Flush(auditCtx))
		addErr("dispose audit", audit.Dispose(auditCtx))
		auditCancel()
	}
	if kv != nil && ownsKV {
		addErr("close kv store", kv.Close())
	}
	return errors.Join(closeErrs...)
}
