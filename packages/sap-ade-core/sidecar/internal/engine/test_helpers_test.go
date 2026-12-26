package engine

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"sap-ade-sidecar/internal/agentmcp"
	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/fakesaptest"
	"sap-ade-sidecar/internal/jobs"
	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/sappr"
	"sap-ade-sidecar/internal/store"
)

func init() {
	defaultBridgeRetry503BaseDelay = time.Millisecond
	defaultBridgeReadbackRetryDelay = time.Millisecond
}

func callEngineRPC(t *testing.T, eng *Engine, method string, params any) protocol.RpcCallResult {
	t.Helper()
	raw, err := json.Marshal(params)
	if err != nil {
		t.Fatalf("marshal RPC %s params: %v", method, err)
	}
	return eng.CallRPC(context.Background(), method, raw, &protocol.RpcCaller{
		WorkspaceId: "ws-1", Surface: "sapPanel", ThreadId: "thread-landscape",
	})
}

func decodeRPCData[T any](t *testing.T, res protocol.RpcCallResult) T {
	t.Helper()
	if !res.OK {
		t.Fatalf("expected OK RPC result, got code=%s err=%s", res.Code, res.Error)
	}
	b, err := json.Marshal(res.Data)
	if err != nil {
		t.Fatalf("marshal RPC data: %v", err)
	}
	var out T
	if err := json.Unmarshal(b, &out); err != nil {
		t.Fatalf("unmarshal RPC data (%s): %v", string(b), err)
	}
	return out
}

func mustDecodeMap(t *testing.T, v any) map[string]any {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatalf("marshal: %v", err)
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	return out
}

func takt165SHA(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:])
}

func writeWorktreeFile(t *testing.T, root, rel, content string) {
	t.Helper()
	full := filepath.Join(root, filepath.FromSlash(rel))
	if err := os.MkdirAll(filepath.Dir(full), 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", full, err)
	}
	if err := os.WriteFile(full, []byte(content), 0o644); err != nil {
		t.Fatalf("write %s: %v", full, err)
	}
}

type noFocusWorkspaceProvider struct {
	*standaloneWorkspaceProvider
	allowFocus bool
}

func (p *noFocusWorkspaceProvider) ReadFocusedContext(ctx context.Context) (*protocol.FocusedContext, error) {
	if !p.allowFocus {
		return nil, nil
	}
	return p.standaloneWorkspaceProvider.ReadFocusedContext(ctx)
}

type captureUIEventNotifier struct {
	noopNotifier
	mu      sync.Mutex
	onEvent func(topic string, payload map[string]any)
}

func (n *captureUIEventNotifier) UIEvent(topic string, payload map[string]any) error {
	if n.onEvent != nil {
		n.mu.Lock()
		n.onEvent(topic, payload)
		n.mu.Unlock()
	}
	return nil
}

type recordingPrChangedNotifier struct {
	protocol.Notifier
	mu     sync.Mutex
	events []map[string]any
}

func (n *recordingPrChangedNotifier) UIEvent(topic string, payload map[string]any) error {
	if topic == "sap.pr.changed" {
		cp := make(map[string]any, len(payload))
		for k, v := range payload {
			cp[k] = v
		}
		n.mu.Lock()
		n.events = append(n.events, cp)
		n.mu.Unlock()
	}
	if n.Notifier != nil {
		return n.Notifier.UIEvent(topic, payload)
	}
	return nil
}

func (n *recordingPrChangedNotifier) lastClosedEventForPR(prID string) (map[string]any, bool) {
	n.mu.Lock()
	defer n.mu.Unlock()
	for i := len(n.events) - 1; i >= 0; i-- {
		if ev := n.events[i]; ev["prId"] == prID && ev["state"] == string(sappr.StateClosed) {
			return ev, true
		}
	}
	return nil, false
}

func waitAllActiveJobs(t *testing.T, ctx context.Context, eng *Engine) {
	t.Helper()
	if eng == nil || eng.jobRunner == nil || eng.publicationStore() == nil {
		return
	}
	active, err := eng.publicationStore().ListActiveJobs(ctx)
	if err != nil {
		t.Fatalf("ListActiveJobs: %v", err)
	}
	for _, j := range active {
		if _, wErr := eng.jobRunner.Wait(ctx, j.ID); wErr != nil {
			t.Fatalf("jobRunner.Wait(%s): %v", j.ID, wErr)
		}
	}
}

type landscapeHarness struct {
	eng  *Engine
	host *simulatedHost
	wt   string
	stop func()
}

func newLandscapeHarness(t *testing.T) *landscapeHarness {
	t.Helper()
	return newLandscapeHarnessWithWorktree(t, initTempGitWorktree(t))
}

func newLandscapeHarnessWithWorktree(t *testing.T, wt string) *landscapeHarness {
	t.Helper()
	host := newSimulatedHost(wt)
	clientInR, clientInW := io.Pipe()
	clientOutR, clientOutW := io.Pipe()
	hostConn := protocol.NewConn(clientOutR, clientInW)
	host.attachHandlers(hostConn)
	coreConn := protocol.NewConn(clientInR, clientOutW)
	ctx, cancel := context.WithCancel(context.Background())
	go func() { _ = hostConn.Serve(ctx) }()
	eng := NewUnstarted(Options{StateDir: t.TempDir(), HostName: "SAP ADE"})
	go func() { _ = eng.ServeConn(ctx, coreConn) }()
	var initRes protocol.InitializeResult
	if err := hostConn.Call(ctx, "initialize", protocol.InitializeParams{
		ProtocolVersion: protocol.ProtocolVersion, HostName: "SAP ADE", StateDir: t.TempDir(),
		Capabilities: protocol.HostCapabilities{HostStorage: true, HostSettings: true},
		Config:       protocol.CorePathsConfig{McpRoleProfile: "full"},
	}, &initRes); err != nil {
		cancel()
		t.Fatalf("initialize failed: %v", err)
	}
	stop := func() {
		cancel()
		_ = clientInW.Close()
		_ = clientOutW.Close()
		_ = clientInR.Close()
		_ = clientOutR.Close()
		_ = eng.Close()
	}
	return &landscapeHarness{eng: eng, host: host, wt: wt, stop: stop}
}

func setupEngineForSystem(t *testing.T, sapURL, worktree, label, system, client, _ string) (*Engine, func()) {
	t.Helper()
	h := newLandscapeHarnessWithWorktree(t, worktree)
	saveRes := callEngineRPC(t, h.eng, "sap.settingsSaveProfile", map[string]any{
		"revision": 0, "verify": true,
		"profile": map[string]any{
			"label": label, "system": system, "client": client, "baseUrl": sapURL,
			"credentials": map[string]any{"user": "DEVUSER", "password": "test-password"},
		},
	})
	snap := decodeRPCData[SettingsSnapshot](t, saveRes)
	if len(snap.Profiles) != 1 {
		h.stop()
		t.Fatalf("expected 1 profile, got %d", len(snap.Profiles))
	}
	callEngineRPC(t, h.eng, "sap.settingsSetAgentMcp", map[string]any{"enabled": true})
	if attachRes := callEngineRPC(t, h.eng, "sap.attach", map[string]any{"workspaceId": "ws-1", "profileId": snap.Profiles[0].ID}); !attachRes.OK {
		h.stop()
		t.Fatalf("sap.attach: %s", attachRes.Error)
	}
	return h.eng, h.stop
}

func setupBoundEngineForPackageA(t *testing.T, sapURL, worktree string, focused bool) (*Engine, *simulatedHost, func()) {
	t.Helper()
	h := newLandscapeHarnessWithWorktree(t, worktree)
	callRPC := func(method string, params any) protocol.RpcCallResult {
		t.Helper()
		raw, _ := json.Marshal(params)
		res := h.eng.CallRPC(context.Background(), method, raw, &protocol.RpcCaller{WorkspaceId: "ws-1", Surface: "sapPanel", ThreadId: "thread-pkg-a"})
		if !res.OK {
			t.Fatalf("RPC %s failed: %s", method, res.Error)
		}
		return res
	}
	snap := decodeRPCData[SettingsSnapshot](t, callRPC("sap.settingsSaveProfile", map[string]any{
		"revision": 0, "verify": true,
		"profile": map[string]any{
			"label": "DEV 100", "system": "DEV", "client": "100", "baseUrl": sapURL,
			"credentials": map[string]any{"user": "DEVUSER", "password": "secret"},
		},
	}))
	callRPC("sap.settingsSetAgentMcp", map[string]any{"enabled": true})
	callRPC("sap.attach", map[string]any{"workspaceId": "ws-1", "profileId": snap.Profiles[0].ID})
	invokeMCPForTest(t, h.eng, worktree, "sap_bind_transport", map[string]any{"transport": "DEVK900001"})
	if !focused {
		h.host.mu.Lock()
		h.host.focused = nil
		h.host.mu.Unlock()
	}
	return h.eng, h.host, h.stop
}

func invokeMCPForTest(t *testing.T, eng *Engine, worktree, toolName string, args map[string]any) (map[string]any, string) {
	t.Helper()
	if args == nil {
		args = map[string]any{}
	}
	reqBytes, err := json.Marshal(map[string]any{
		"jsonrpc": "2.0", "id": 1, "method": "tools/call",
		"params": map[string]any{"name": toolName, "arguments": args},
	})
	if err != nil {
		t.Fatal(err)
	}
	resRaw, err := eng.mcpDispatcher.HandleRequest(context.Background(), protocol.McpIdentity{
		WorktreeRoot: worktree, ThreadId: "thread-pkg-a",
	}, reqBytes)
	if err != nil {
		t.Fatalf("%s HandleRequest error: %v", toolName, err)
	}
	var env struct {
		Error *struct {
			Code    int
			Message string
		} `json:"error"`
		Result *struct {
			IsError           bool                    `json:"isError"`
			Content           []struct{ Text string } `json:"content"`
			StructuredContent map[string]any          `json:"structuredContent"`
		} `json:"result"`
	}
	if err := json.Unmarshal(resRaw, &env); err != nil {
		t.Fatalf("%s unmarshal failed: %v", toolName, err)
	}
	if env.Error != nil {
		t.Fatalf("%s JSON-RPC error %d: %s", toolName, env.Error.Code, env.Error.Message)
	}
	if env.Result == nil || env.Result.IsError {
		t.Fatalf("%s returned error result: %s", toolName, string(resRaw))
	}
	if err := agentmcp.ValidateToolOutput(toolName, env.Result.StructuredContent); err != nil {
		t.Fatalf("%s structuredContent failed outputSchema validation: %v", toolName, err)
	}
	text := ""
	if len(env.Result.Content) > 0 {
		text = env.Result.Content[0].Text
	}
	return env.Result.StructuredContent, text
}

func saveTestFileProfile(t *testing.T, eng *Engine, stateDir, label, system, baseURL string) string {
	t.Helper()
	userFile, passFile := filepath.Join(stateDir, "user.txt"), filepath.Join(stateDir, "pass.txt")
	_ = os.WriteFile(userFile, []byte("TESTUSER\n"), 0o600)
	_ = os.WriteFile(passFile, []byte("test-password\n"), 0o600)
	savePayload, _ := json.Marshal(map[string]any{
		"verify": true,
		"profile": map[string]any{
			"label": label, "system": system, "client": "100", "baseUrl": baseURL,
			"tier": "DEV", "userFile": userFile, "passwordFile": passFile,
		},
	})
	snap := decodeRPCData[SettingsSnapshot](t, eng.CallRPC(context.Background(), "sap.settingsSaveProfile", savePayload, &protocol.RpcCaller{Surface: "settings-ui"}))
	return snap.Profiles[0].ID
}

func setupSapPrTestEngine(t *testing.T) (*Engine, string, string, string, *[]map[string]any, *sync.Mutex) {
	t.Helper()
	wsDir, stateDir := initTempGitWorktree(t), t.TempDir()
	writeWorktreeFile(t, wsDir, "src/zcl_demo_pr.clas.abap", "CLASS zcl_demo_pr DEFINITION PUBLIC.\nENDCLASS.\n")
	var evMu sync.Mutex
	var events []map[string]any
	notifier := &captureUIEventNotifier{onEvent: func(topic string, payload map[string]any) {
		evMu.Lock()
		events = append(events, map[string]any{"topic": topic, "payload": payload})
		evMu.Unlock()
	}}
	eng, err := New(Options{
		StateDir: stateDir, HostName: "TestHost", Config: defaultCorePathsConfig(),
		Secrets: newSyncMemorySecrets(), Workspace: newStandaloneWorkspaceProvider(wsDir),
		Notifier: notifier, KVStore: openTestMemorySQLite(t),
	})
	if err != nil {
		t.Fatalf("engine.New: %v", err)
	}
	t.Cleanup(func() { _ = eng.Close() })
	ctx := context.Background()
	wsList, err := eng.workspace.ListWorkspaces(ctx)
	if err != nil || len(wsList.Workspaces) == 0 {
		t.Fatalf("ListWorkspaces: %v", err)
	}
	wsID := wsList.Workspaces[0].ID
	mockSAP := startMockSAPServer(t, 0)
	t.Cleanup(mockSAP.Close)
	profileID := saveTestFileProfile(t, eng, stateDir, "DEV Demo", "D01", mockSAP.URL)
	attachParams, _ := json.Marshal(map[string]any{"workspaceId": wsID, "profileId": profileID, "transports": []string{"D01K900001"}})
	if res := eng.CallRPC(ctx, "sap.attach", attachParams, &protocol.RpcCaller{Surface: "settings-ui"}); !res.OK {
		t.Fatalf("sap.attach: %s", res.Error)
	}
	return eng, wsID, wsDir, profileID, &events, &evMu
}

func setupThreadScopedPREngine(t *testing.T, customSAP *httptest.Server) (*Engine, *noFocusWorkspaceProvider, string, string, string) {
	t.Helper()
	wsDir, stateDir := initTempGitWorktree(t), t.TempDir()
	writeWorktreeFile(t, wsDir, "src/zrep_thr.prog.abap", "REPORT zrep_thr.\nWRITE 'hello'.\n")
	wsProv := &noFocusWorkspaceProvider{standaloneWorkspaceProvider: newStandaloneWorkspaceProvider(wsDir)}
	eng, err := New(Options{
		StateDir: stateDir, HostName: "Takt", Config: defaultCorePathsConfig(),
		Secrets: newSyncMemorySecrets(), Workspace: wsProv, KVStore: openTestMemorySQLite(t),
	})
	if err != nil {
		t.Fatalf("engine.New: %v", err)
	}
	t.Cleanup(func() { _ = eng.Close() })
	wsList, _ := eng.workspace.ListWorkspaces(context.Background())
	wsID := wsList.Workspaces[0].ID
	sapServer := customSAP
	if sapServer == nil {
		sapServer = startMockSAPServer(t, 0)
		t.Cleanup(sapServer.Close)
	}
	return eng, wsProv, wsID, wsDir, saveTestFileProfile(t, eng, stateDir, "DEV THR", "D01", sapServer.URL)
}

func seedTestThreadBinding(t *testing.T, eng *Engine, wsID, threadID string, wb WorkspaceBinding) {
	t.Helper()
	ctx := context.Background()
	routeFP := bindingRouteFingerprint(wb.Profile.System, wb.Profile.Client, wb.Profile.BaseURL)
	activeEnv := "DEV"
	if eng.settingsMgr != nil {
		if cfg, err := eng.settingsMgr.Load(ctx); err == nil && cfg != nil {
			if prof, ok := cfg.Profiles[wb.Profile.ID]; ok {
				norm := normalizeLandscapeProfile(prof)
				if env := string(norm.PrimaryEnv()); env != "" {
					activeEnv = env
				}
				routeFP = profileRouteFingerprint(norm)
				wb.Profile.BaseURL = firstNonEmptyStr(wb.Profile.BaseURL, norm.BaseURL)
				wb.Profile.System = firstNonEmptyStr(wb.Profile.System, norm.System)
				wb.Profile.Client = firstNonEmptyStr(wb.Profile.Client, norm.Client)
				wb.Profile.Label = firstNonEmptyStr(wb.Profile.Label, norm.Label)
			}
		}
	}
	transports := append([]string(nil), wb.Transports...)
	if transports == nil {
		transports = []string{}
	}
	rec := ThreadBindingRecord{
		SchemaVersion: threadBindingSchemaVersion, ThreadID: threadID, Version: 2, ProfileID: wb.Profile.ID,
		Source: bindingSourceManual, ActiveEnv: activeEnv, RouteFingerprint: routeFP, OriginWorkspaceID: wsID,
		Detached: wb.Detached, UpdatedAt: eng.bindingNow().UTC().Format(time.RFC3339Nano),
	}
	rec.saveActiveContext(ThreadBindingContext{
		Profile: wb.Profile, ActiveEnv: activeEnv, RouteFingerprint: routeFP, WorkspaceID: wsID,
		ForkCommit: wb.ForkCommit, Transports: transports, Baselines: cloneBaselines(wb.Baselines),
		TransportCreation: cloneAnyMap(wb.TransportCreation), AgentRequests: cloneMapSlice(wb.AgentRequests),
	})
	raw, _ := json.Marshal(rec)
	if err := eng.kv.Set(ctx, canonical.ThreadBindingKey(threadID), raw); err != nil {
		t.Fatalf("seed ThreadBindingRecord(%s): %v", threadID, err)
	}
}

func bindThreadProfile(t *testing.T, eng *Engine, wsID, threadID, profileID string) {
	t.Helper()
	res := callBindingRPC(t, eng, "sap.binding.set", map[string]any{"threadId": threadID, "profileId": profileID}, &protocol.RpcCaller{
		Surface: "panel", ContributionId: "sap", WorkspaceId: wsID, ThreadId: threadID,
	})
	if !res.OK {
		t.Fatalf("sap.binding.set(%s -> %s) failed: %+v", threadID, profileID, res)
	}
}

type reliabilityHarness struct {
	fake      *fakesaptest.Backend
	eng       *Engine
	faultKV   *fakesaptest.FaultKVStore
	wsID      string
	wsDir     string
	profileID string
	mcp       *engineMCPBackend
	scope     *agentmcp.Scope
	waitMu    sync.Mutex
	prWaiters map[string][]chan *sappr.SapPullRequest
}

func (h *reliabilityHarness) onUIEvent(topic string, payload map[string]any) {
	if topic != "sap.pr.changed" || payload["pr"] == nil {
		return
	}
	var pr sappr.SapPullRequest
	switch v := payload["pr"].(type) {
	case *sappr.SapPullRequest:
		if v == nil {
			return
		}
		pr = *v
	case sappr.SapPullRequest:
		pr = v
	default:
		b, err := json.Marshal(v)
		if err != nil || json.Unmarshal(b, &pr) != nil {
			return
		}
	}
	if pr.ID == "" {
		return
	}
	h.waitMu.Lock()
	ws := append([]chan *sappr.SapPullRequest(nil), h.prWaiters[pr.ID]...)
	h.waitMu.Unlock()
	for _, ch := range ws {
		cp := pr
		select {
		case ch <- &cp:
		default:
		}
	}
}

func (h *reliabilityHarness) subscribePR(prID string) (chan *sappr.SapPullRequest, func()) {
	ch := make(chan *sappr.SapPullRequest, 16)
	h.waitMu.Lock()
	h.prWaiters[prID] = append(h.prWaiters[prID], ch)
	h.waitMu.Unlock()
	return ch, func() {
		h.waitMu.Lock()
		list := h.prWaiters[prID]
		for i, c := range list {
			if c == ch {
				h.prWaiters[prID] = append(list[:i], list[i+1:]...)
				break
			}
		}
		h.waitMu.Unlock()
	}
}

func (h *reliabilityHarness) waitForActiveJobs(t *testing.T, ctx context.Context, prID string) {
	t.Helper()
	for {
		active, err := h.eng.jobRunner.ListActive(ctx)
		if err != nil {
			t.Fatalf("ListActive(%s): %v", prID, err)
		}
		waited := false
		for _, aj := range active {
			if aj.PrID == prID {
				_, _ = h.eng.jobRunner.Wait(ctx, aj.ID)
				waited = true
			}
		}
		if !waited {
			return
		}
	}
}

func (h *reliabilityHarness) waitForPRSettled(t *testing.T, ctx context.Context, prID string) *sappr.SapPullRequest {
	t.Helper()
	ch, unsub := h.subscribePR(prID)
	defer unsub()
	for {
		if active, err := h.eng.jobRunner.ListActive(ctx); err == nil {
			for _, aj := range active {
				if aj.PrID == prID {
					_, _ = h.eng.jobRunner.Wait(ctx, aj.ID)
				}
			}
		}
		pr, err := h.eng.prMgr.Get(ctx, prID)
		if err != nil {
			t.Fatalf("prMgr.Get(%s): %v", prID, err)
		}
		if pr != nil && pr.ActiveJobID == "" {
			switch pr.State {
			case sappr.StateMerged, sappr.StateCheckpointPending, sappr.StateNeedsAttention, sappr.StateOpen, sappr.StateClosed:
				return pr
			}
		}
		select {
		case <-ch:
		case <-ctx.Done():
			t.Fatalf("timed out waiting for PR %s to settle: %v", prID, ctx.Err())
		}
	}
}

func setupReliabilityHarness(t *testing.T, maxResumeAttempts int, backoff []time.Duration) *reliabilityHarness {
	t.Helper()
	fake := fakesaptest.New()
	t.Cleanup(fake.Close)
	wsDir, stateDir := initTempGitWorktree(t), t.TempDir()
	_ = os.MkdirAll(filepath.Join(wsDir, "src"), 0o755)
	h := &reliabilityHarness{fake: fake, wsDir: wsDir, prWaiters: make(map[string][]chan *sappr.SapPullRequest)}
	notifier := &captureUIEventNotifier{onEvent: h.onUIEvent}
	wsProv := &noFocusWorkspaceProvider{standaloneWorkspaceProvider: newStandaloneWorkspaceProvider(wsDir), allowFocus: true}
	eng, err := New(Options{
		StateDir: stateDir, HostName: "TestHost", Config: defaultCorePathsConfig(),
		Secrets: newSyncMemorySecrets(), Workspace: wsProv, Notifier: notifier, KVStore: openTestMemorySQLite(t),
	})
	if err != nil {
		t.Fatalf("engine.New: %v", err)
	}
	fkv := fakesaptest.NewFaultKVStore(eng.kv)
	eng.kv, h.faultKV = fkv, fkv
	eng.pubStore = sappr.NewPublicationStore(eng.kv)
	oldJobs := eng.jobRunner
	prMgr, err := sappr.NewManager(sappr.ManagerOptions{PublicationStore: eng.pubStore, Blobs: eng.prMgr.Blobs()})
	if err != nil {
		_ = eng.Close()
		t.Fatalf("sappr.NewManager: %v", err)
	}
	eng.prMgr = prMgr
	eng.jobRunner = jobs.NewRunner(jobs.RunnerOptions{
		JobStore: eng.pubStore, ServerCtx: eng.serverCtx, MaxReadConcurrency: jobs.DefaultMaxSAPReadConcurrency,
		OnJobChanged: func(job jobs.BackgroundJob) {
			if eng.notifier != nil {
				_ = eng.notifier.UIEvent(jobs.TopicJobChanged, map[string]any{"job": job})
			}
		},
	})
	if oldJobs != nil {
		_ = oldJobs.Shutdown(context.Background())
	}
	if maxResumeAttempts <= 0 {
		maxResumeAttempts = 1
	}
	if len(backoff) == 0 {
		backoff = []time.Duration{time.Millisecond}
	}
	mr, err := sappr.NewMergeRunner(sappr.MergeRunnerOptions{
		Manager: eng.prMgr, Jobs: eng.jobRunner, Backend: &engineMergeBackend{engine: eng},
		MaxResumeAttempts: maxResumeAttempts, BackoffSchedule: backoff,
		JitterFn: func(d time.Duration) time.Duration { return d },
	})
	if err != nil {
		_ = eng.Close()
		t.Fatalf("sappr.NewMergeRunner: %v", err)
	}
	eng.mergeRunner = mr
	t.Cleanup(func() { _ = eng.Close() })
	ctx := context.Background()
	wsList, _ := eng.workspace.ListWorkspaces(ctx)
	h.wsID = wsList.Workspaces[0].ID
	h.profileID = saveTestFileProfile(t, eng, stateDir, "DEV Reliability", "DEV", fake.URL())
	attachParams, _ := json.Marshal(map[string]any{"workspaceId": h.wsID, "profileId": h.profileID, "transports": []string{"DEVK900100"}})
	if res := eng.CallRPC(ctx, "sap.attach", attachParams, &protocol.RpcCaller{Surface: "settings-ui"}); !res.OK {
		t.Fatalf("sap.attach: %s", res.Error)
	}
	if saved, err := eng.loadBinding(ctx, h.wsID); err == nil && saved != nil {
		seedTestThreadBinding(t, eng, h.wsID, "th-rel", *saved)
	}
	h.eng, h.mcp = eng, &engineMCPBackend{engine: eng}
	h.scope = &agentmcp.Scope{WorktreeRoot: wsDir, WorkspaceID: h.wsID, ThreadID: "th-rel"}
	return h
}

type issue276MCPClient struct {
	t        *testing.T
	disp     *agentmcp.Dispatcher
	identity protocol.McpIdentity
	nextID   int
}

func newIssue276MCPClient(t *testing.T, h *reliabilityHarness, role agentmcp.RoleProfile) *issue276MCPClient {
	t.Helper()
	audit := store.NewAuditLogger(store.AuditLoggerOptions{Storage: h.eng.kv})
	disp := agentmcp.NewDispatcher(agentmcp.DispatcherConfig{Backend: h.mcp, Audit: audit, RoleProfile: role, DisableSpill: true})
	t.Cleanup(disp.Close)
	return &issue276MCPClient{t: t, disp: disp, identity: protocol.McpIdentity{WorktreeRoot: h.wsDir, ThreadId: h.scope.ThreadID}}
}

func (c *issue276MCPClient) callRaw(ctx context.Context, identity protocol.McpIdentity, tool string, args map[string]any) (agentmcp.ToolCallResult, *protocol.RPCError) {
	c.t.Helper()
	c.nextID++
	reqRaw, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "id": c.nextID, "method": "tools/call", "params": map[string]any{"name": tool, "arguments": args}})
	respRaw, err := c.disp.HandleRequest(ctx, identity, reqRaw)
	if err != nil {
		c.t.Fatalf("HandleRequest(%s): %v", tool, err)
	}
	var env struct {
		Result agentmcp.ToolCallResult `json:"result"`
		Error  *protocol.RPCError      `json:"error"`
	}
	if err := json.Unmarshal(respRaw, &env); err != nil {
		c.t.Fatalf("unmarshal %s response: %v (%s)", tool, err, string(respRaw))
	}
	return env.Result, env.Error
}

func (c *issue276MCPClient) callOK(ctx context.Context, tool string, args map[string]any) map[string]any {
	c.t.Helper()
	res, rpcErr := c.callRaw(ctx, c.identity, tool, args)
	if rpcErr != nil || res.IsError {
		c.t.Fatalf("%s failed: rpcErr=%+v res=%+v", tool, rpcErr, res)
	}
	if err := agentmcp.ValidateToolOutput(tool, res.StructuredContent); err != nil {
		c.t.Fatalf("%s outputSchema: %v", tool, err)
	}
	return res.StructuredContent.(map[string]any)
}

func (c *issue276MCPClient) callExpectToolErr(ctx context.Context, identity protocol.McpIdentity, tool string, args map[string]any, wantCode string) string {
	c.t.Helper()
	res, rpcErr := c.callRaw(ctx, identity, tool, args)
	if rpcErr != nil || !res.IsError {
		c.t.Fatalf("%s expected tool error %s, got rpcErr=%+v res=%+v", tool, wantCode, rpcErr, res)
	}
	text := ""
	if len(res.Content) > 0 {
		text = res.Content[0].Text
	}
	if wantCode != "" && !strings.Contains(text, wantCode) {
		c.t.Fatalf("%s error = %q, want substring %q", tool, text, wantCode)
	}
	return text
}
