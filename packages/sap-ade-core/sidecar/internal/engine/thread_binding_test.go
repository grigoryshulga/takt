package engine

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/domain/policy"
	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/sappr"
	"sap-ade-sidecar/internal/store"
)

type fakeClock struct {
	mu  sync.Mutex
	now time.Time
}

func newFakeClock(t time.Time) *fakeClock { return &fakeClock{now: t} }
func (c *fakeClock) Now() time.Time       { c.mu.Lock(); defer c.mu.Unlock(); return c.now }
func (c *fakeClock) Advance(d time.Duration) {
	c.mu.Lock()
	c.now = c.now.Add(d)
	c.mu.Unlock()
}

type fakeThreadDirectory struct {
	mu      sync.RWMutex
	threads map[string]ThreadInfo
}

func newFakeThreadDirectory(items ...ThreadInfo) *fakeThreadDirectory {
	m := make(map[string]ThreadInfo, len(items))
	for _, it := range items {
		m[it.ID] = it
	}
	return &fakeThreadDirectory{threads: m}
}
func (d *fakeThreadDirectory) Set(info ThreadInfo) {
	d.mu.Lock()
	d.threads[info.ID] = info
	d.mu.Unlock()
}
func (d *fakeThreadDirectory) Delete(id string) { d.mu.Lock(); delete(d.threads, id); d.mu.Unlock() }
func (d *fakeThreadDirectory) GetThread(_ context.Context, threadID string) (*ThreadInfo, error) {
	d.mu.RLock()
	info, ok := d.threads[threadID]
	d.mu.RUnlock()
	if !ok {
		return nil, nil
	}
	cp := info
	return &cp, nil
}

type bindingTestUIEvent struct {
	Topic   string
	Payload map[string]any
}
type bindingTestNotifier struct {
	mu     sync.Mutex
	events []bindingTestUIEvent
}

func (n *bindingTestNotifier) UIEvent(topic string, payload map[string]any) error {
	cp := make(map[string]any, len(payload))
	for k, v := range payload {
		cp[k] = v
	}
	n.mu.Lock()
	n.events = append(n.events, bindingTestUIEvent{Topic: topic, Payload: cp})
	n.mu.Unlock()
	return nil
}
func (n *bindingTestNotifier) UINotify(protocol.UINotifyParams) error           { return nil }
func (n *bindingTestNotifier) UIStatusBar([]protocol.StatusBarItemUpdate) error { return nil }
func (n *bindingTestNotifier) UIOpenPanel(string) error                         { return nil }
func (n *bindingTestNotifier) OpenLocalFile(protocol.OpenLocalFileParams) error { return nil }
func (n *bindingTestNotifier) OpenSapView(protocol.OpenSapViewParams) error     { return nil }
func (n *bindingTestNotifier) Log(string, string, map[string]any) error         { return nil }
func (n *bindingTestNotifier) EventsOf(topic string) []bindingTestUIEvent {
	n.mu.Lock()
	defer n.mu.Unlock()
	var out []bindingTestUIEvent
	for _, ev := range n.events {
		if ev.Topic == topic {
			out = append(out, ev)
		}
	}
	return out
}

func (n *bindingTestNotifier) Reset() {
	n.mu.Lock()
	n.events = nil
	n.mu.Unlock()
}

type bindingTestWorkspace struct {
	workspaces []protocol.WorkspaceRef
	focused    string
}

func (w *bindingTestWorkspace) ListProjects(context.Context) (protocol.ListProjectsResult, error) {
	return protocol.ListProjectsResult{
		Projects: []protocol.ProjectRef{{ID: "proj-1", Name: "SAP Project", Path: w.workspaces[0].Path}},
	}, nil
}

func (w *bindingTestWorkspace) ListWorkspaces(context.Context) (protocol.ListWorkspacesResult, error) {
	return protocol.ListWorkspacesResult{Workspaces: append([]protocol.WorkspaceRef(nil), w.workspaces...)}, nil
}

func (w *bindingTestWorkspace) ReadFocusedContext(context.Context) (*protocol.FocusedContext, error) {
	return &protocol.FocusedContext{WorkspaceId: w.focused, HostId: "local"}, nil
}

func (w *bindingTestWorkspace) CreateWorktree(context.Context, protocol.CreateWorktreeParams) (protocol.CreateWorktreeResult, error) {
	return protocol.CreateWorktreeResult{}, errors.New("unsupported")
}

func (w *bindingTestWorkspace) OpenWorkspace(context.Context, string) (bool, error) {
	return true, nil
}

type bindingTestEnv struct {
	stateDir string
	wtDir    string
	eng      *Engine
	notifier *bindingTestNotifier
	clock    *fakeClock
	threads  *fakeThreadDirectory
	ws       *bindingTestWorkspace
}

func newBindingTestEngine(t *testing.T, stateDir, wtDir, hostName string, optsMut func(*Options)) *bindingTestEnv {
	t.Helper()
	ephemeral := stateDir == ""
	if ephemeral {
		stateDir = t.TempDir()
	}
	if wtDir == "" {
		wtDir = initTempGitWorktree(t)
	}
	notifier := &bindingTestNotifier{}
	clock := newFakeClock(time.UnixMilli(1_700_000_000_000))
	threads := newFakeThreadDirectory(
		ThreadInfo{ID: "th-a", ProjectID: "proj-1", WorkspaceID: "ws-1", Alive: true},
		ThreadInfo{ID: "th-b", ProjectID: "proj-1", WorkspaceID: "ws-1", Alive: true},
		ThreadInfo{ID: "th-c", ProjectID: "proj-1", WorkspaceID: "ws-1", Alive: true},
	)
	ws := &bindingTestWorkspace{
		workspaces: []protocol.WorkspaceRef{{ID: "ws-1", ProjectId: "proj-1", Name: "wt-1", Path: wtDir, Branch: "main", HostId: "local"}},
		focused:    "ws-1",
	}
	var kv store.KVStore
	if ephemeral {
		kv = openTestMemorySQLite(t)
	} else {
		kv = openTestFastDiskSQLite(t, stateDir)
	}
	opts := Options{
		StateDir:     stateDir,
		HostName:     hostName,
		Capabilities: protocol.HostCapabilities{FocusViaCaller: true},
		Secrets:      newFileSecretStore(stateDir),
		Workspace:    ws,
		Notifier:     notifier,
		Threads:      threads,
		Clock:        clock.Now,
		KVStore:      kv,
	}
	if optsMut != nil {
		optsMut(&opts)
	}
	eng, err := New(opts)
	if err != nil {
		t.Fatalf("New engine failed: %v", err)
	}
	t.Cleanup(func() { _ = eng.Close() })
	return &bindingTestEnv{
		stateDir: stateDir,
		wtDir:    wtDir,
		eng:      eng,
		notifier: notifier,
		clock:    clock,
		threads:  threads,
		ws:       ws,
	}
}

func seedProfiles(t *testing.T, eng *Engine, profiles ...ProfileRecord) {
	t.Helper()
	reg := SettingsRegistry{
		SchemaVersion: settingsSchemaVersion,
		Revision:      1,
		Profiles:      profiles,
	}
	raw, err := json.Marshal(reg)
	if err != nil {
		t.Fatalf("marshal settings registry: %v", err)
	}
	if err := eng.kv.Set(context.Background(), settingsRegistryKey, raw); err != nil {
		t.Fatalf("seedProfiles failed: %v", err)
	}
	// Save credentials in secret store for any profile with credential keys.
	for _, p := range profiles {
		if p.CredentialKey != "" {
			_ = eng.secrets.Set(context.Background(), p.CredentialKey, "TESTUSER\nsecret")
		}
		for _, env := range p.Environments {
			if env.CredentialKey != "" {
				_ = eng.secrets.Set(context.Background(), env.CredentialKey, "TESTUSER\nsecret")
			}
		}
	}
}

func devProfile(id, sys, client, url string, verification string) ProfileRecord {
	return ProfileRecord{
		ID:            id,
		Label:         sys + " " + client,
		System:        sys,
		Client:        client,
		BaseURL:       url,
		CredentialKey: "cred-" + id,
		Verification:  verification,
		DefaultEnv:    "DEV",
		Environments: map[string]LandscapeEnvironment{
			"DEV": {Env: "DEV", System: sys, Client: client, BaseURL: url, CredentialKey: "cred-" + id, Enabled: true, Verification: verification},
		},
	}
}

func mixedProfile(id, url string) ProfileRecord {
	return ProfileRecord{
		ID:            id,
		Label:         "MIXED LANDSCAPE",
		System:        "DEV",
		Client:        "100",
		BaseURL:       url,
		CredentialKey: "cred-" + id + "-dev",
		Verification:  "verified",
		DefaultEnv:    "DEV",
		Environments: map[string]LandscapeEnvironment{
			"DEV":  {Env: "DEV", System: "DEV", Client: "100", BaseURL: url, CredentialKey: "cred-" + id + "-dev", Enabled: true, Verification: "verified"},
			"TEST": {Env: "TEST", System: "TEST", Client: "200", BaseURL: url, CredentialKey: "cred-" + id + "-test", Enabled: true, Verification: "verified"},
		},
	}
}

func callBindingRPC(t *testing.T, eng *Engine, method string, params any, caller *protocol.RpcCaller) protocol.RpcCallResult {
	t.Helper()
	raw, err := json.Marshal(params)
	if err != nil {
		t.Fatalf("marshal params: %v", err)
	}
	return eng.CallRPC(context.Background(), method, raw, caller)
}

func decodeBindingView(t *testing.T, data any) ThreadBindingSetResult {
	t.Helper()
	raw, err := json.Marshal(data)
	if err != nil {
		t.Fatalf("marshal binding data: %v", err)
	}
	var res ThreadBindingSetResult
	if err := json.Unmarshal(raw, &res); err != nil {
		t.Fatalf("unmarshal binding data: %v (%s)", err, string(raw))
	}
	return res
}

func assertExactBindingChangedEvent(t *testing.T, ev bindingTestUIEvent, threadID, profileID, source string) {
	t.Helper()
	if len(ev.Payload) != 3 {
		t.Fatalf("sap.binding.changed must have exactly 3 fields, got %+v", ev.Payload)
	}
	if ev.Payload["threadId"] != threadID || ev.Payload["profileId"] != profileID || ev.Payload["source"] != source {
		t.Fatalf("unexpected sap.binding.changed payload: got %+v want threadId=%q profileId=%q source=%q",
			ev.Payload, threadID, profileID, source)
	}
}

func TestThreadBindingMultiSystemRestartAndIsolation(t *testing.T) {
	t.Parallel()
	stateDir := t.TempDir()
	wtDir := initTempGitWorktree(t)
	env := newBindingTestEngine(t, stateDir, wtDir, "Takt", nil)
	seedProfiles(t, env.eng,
		devProfile("prof-a", "DEV", "100", "https://dev-a.example.test", "verified"),
		mixedProfile("prof-b", "https://mixed-b.example.test"),
	)

	callerA := &protocol.RpcCaller{Surface: "panel", ContributionId: "sap", WorkspaceId: "ws-1", ThreadId: "th-a"}
	callerB := &protocol.RpcCaller{Surface: "panel", ContributionId: "sap", WorkspaceId: "ws-1", ThreadId: "th-b"}

	// Multiple verified profiles -> ambiguous on first get (silent, no event).
	getA := callBindingRPC(t, env.eng, "sap.binding.get", map[string]any{"threadId": "th-a"}, callerA)
	if !getA.OK {
		t.Fatalf("getA failed: %+v", getA)
	}
	viewA := decodeBindingView(t, getA.Data)
	if viewA.Mode != "unbound" || viewA.Mixed || viewA.Diagnostic != "ambiguous" || viewA.ProfileID != "" || viewA.Version != 1 {
		t.Fatalf("unexpected ambiguous viewA: %+v", viewA)
	}
	if evs := env.notifier.EventsOf("sap.binding.changed"); len(evs) != 0 {
		t.Fatalf("empty ambiguous init must not emit sap.binding.changed, got %+v", evs)
	}

	// Bind thread A -> prof-a (bound), thread B -> prof-b (mixed).
	setA := callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": "prof-a"}, callerA)
	if !setA.OK {
		t.Fatalf("setA failed: %+v", setA)
	}
	resA := decodeBindingView(t, setA.Data)
	if resA.ProfileID != "prof-a" || resA.Source != "manual" || resA.Mode != "bound" || resA.Mixed || resA.Version != 2 || resA.UndoUntil == nil {
		t.Fatalf("unexpected setA result: %+v", resA)
	}

	setB := callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-b", "profileId": "prof-b"}, callerB)
	if !setB.OK {
		t.Fatalf("setB failed: %+v", setB)
	}
	resB := decodeBindingView(t, setB.Data)
	if resB.ProfileID != "prof-b" || resB.Source != "manual" || resB.Mode != "mixed" || !resB.Mixed || resB.Version != 2 {
		t.Fatalf("unexpected setB result: %+v", resB)
	}

	// Verify exact 3-field events and zero sap.context.changed.
	evs := env.notifier.EventsOf("sap.binding.changed")
	if len(evs) != 2 {
		t.Fatalf("expected 2 sap.binding.changed events, got %+v", evs)
	}
	assertExactBindingChangedEvent(t, evs[0], "th-a", "prof-a", "manual")
	assertExactBindingChangedEvent(t, evs[1], "th-b", "prof-b", "manual")
	if len(env.notifier.EventsOf("sap.context.changed")) != 0 {
		t.Fatalf("sap.binding.set must NOT emit sap.context.changed")
	}

	// Verify sap.context returns distinct profile per thread in the SAME worktree.
	ctxA := callBindingRPC(t, env.eng, "sap.context", map[string]any{"workspaceId": "ws-1"}, callerA)
	ctxB := callBindingRPC(t, env.eng, "sap.context", map[string]any{"workspaceId": "ws-1"}, callerB)
	if !ctxA.OK || !ctxB.OK {
		t.Fatalf("sap.context failed: A=%+v B=%+v", ctxA, ctxB)
	}
	profA := ctxA.Data.(map[string]any)["profile"].(map[string]any)
	profB := ctxB.Data.(map[string]any)["profile"].(map[string]any)
	if profA["id"] != "prof-a" || profB["id"] != "prof-b" {
		t.Fatalf("expected isolated profiles in same worktree: A=%v B=%v", profA["id"], profB["id"])
	}

	// Close and restart Engine on the same SQLite stateDir.
	_ = env.eng.Close()
	env2 := newBindingTestEngine(t, stateDir, wtDir, "Takt", nil)
	seedProfiles(t, env2.eng,
		devProfile("prof-a", "DEV", "100", "https://dev-a.example.test", "verified"),
		mixedProfile("prof-b", "https://mixed-b.example.test"),
	)
	getA2 := callBindingRPC(t, env2.eng, "sap.binding.get", map[string]any{"threadId": "th-a"}, callerA)
	getB2 := callBindingRPC(t, env2.eng, "sap.binding.get", map[string]any{"threadId": "th-b"}, callerB)
	if decodeBindingView(t, getA2.Data).ProfileID != "prof-a" || decodeBindingView(t, getA2.Data).Version != 2 {
		t.Fatalf("thread A state lost across restart: %+v", getA2)
	}
	if decodeBindingView(t, getB2.Data).ProfileID != "prof-b" || !decodeBindingView(t, getB2.Data).Mixed {
		t.Fatalf("thread B state lost across restart: %+v", getB2)
	}

	// Verify profile deletion is blocked when referenced by an archived thread (#91 §4).
	env2.threads.Set(ThreadInfo{ID: "th-a", ProjectID: "proj-1", WorkspaceID: "ws-1", Alive: true, Archived: true})
	delRes := callBindingRPC(t, env2.eng, "sap.settingsDeleteProfile", map[string]any{
		"id":        "prof-a",
		"confirmed": true,
	}, &protocol.RpcCaller{Surface: "panel", WorkspaceId: "ws-1"})
	if delRes.OK {
		t.Fatalf("expected profile deletion blocked by archived thread binding")
	}
}

func TestThreadBindingAutoInitParentSnapshotAndUnbindPersistence(t *testing.T) {
	t.Parallel()
	stateDir := t.TempDir()
	wtDir := initTempGitWorktree(t)
	env := newBindingTestEngine(t, stateDir, wtDir, "Takt", nil)

	// 1. Single verified + one unverified -> auto-bind to verified profile with event.
	seedProfiles(t, env.eng,
		devProfile("prof-ver", "DEV", "100", "https://ver.example.test", "verified"),
		devProfile("prof-unv", "DEV", "200", "https://unv.example.test", "unverified"),
	)
	callerA := &protocol.RpcCaller{Surface: "panel", ContributionId: "sap", WorkspaceId: "ws-1", ThreadId: "th-a"}
	getA := callBindingRPC(t, env.eng, "sap.binding.get", map[string]any{"threadId": "th-a"}, callerA)
	vA := decodeBindingView(t, getA.Data)
	if vA.ProfileID != "prof-ver" || vA.Source != "auto" || vA.Mode != "bound" || vA.Mixed {
		t.Fatalf("expected single verified profile auto-bind, got %+v", vA)
	}
	evs := env.notifier.EventsOf("sap.binding.changed")
	if len(evs) != 1 {
		t.Fatalf("expected 1 sap.binding.changed on auto-bind, got %+v", evs)
	}
	assertExactBindingChangedEvent(t, evs[0], "th-a", "prof-ver", "auto")

	// 2. Child thread inherits parent profile snapshot once with source=auto (even if parent switches/unbinds later).
	childCaller := &protocol.RpcCaller{Surface: "panel", ContributionId: "sap", WorkspaceId: "ws-1", ThreadId: "th-b", ParentThreadId: "th-a"}
	getChild := callBindingRPC(t, env.eng, "sap.binding.get", map[string]any{"threadId": "th-b"}, childCaller)
	vChild := decodeBindingView(t, getChild.Data)
	if vChild.ProfileID != "prof-ver" || vChild.Source != "auto" || vChild.Version != 1 {
		t.Fatalf("expected child to inherit parent snapshot, got %+v", vChild)
	}

	// 3. Explicit manual unbind persists across restart even with a single verified profile!
	unbindRes := callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": ""}, callerA)
	if !unbindRes.OK {
		t.Fatalf("explicit unbind failed: %+v", unbindRes)
	}
	uv := decodeBindingView(t, unbindRes.Data)
	if uv.ProfileID != "" || uv.Source != "manual" || uv.Mode != "unbound" || uv.Mixed || uv.Diagnostic != "" {
		t.Fatalf("unexpected unbind view: %+v", uv)
	}

	_ = env.eng.Close()
	env2 := newBindingTestEngine(t, stateDir, wtDir, "Takt", nil)
	seedProfiles(t, env2.eng, devProfile("prof-ver", "DEV", "100", "https://ver.example.test", "verified"))
	getAAfter := callBindingRPC(t, env2.eng, "sap.binding.get", map[string]any{"threadId": "th-a"}, callerA)
	if decodeBindingView(t, getAAfter.Data).ProfileID != "" || decodeBindingView(t, getAAfter.Data).Source != "manual" {
		t.Fatalf("manual unbind must survive restart, got %+v", getAAfter)
	}
	// Child still has its own inherited snapshot!
	getChildAfter := callBindingRPC(t, env2.eng, "sap.binding.get", map[string]any{"threadId": "th-b"}, childCaller)
	if decodeBindingView(t, getChildAfter.Data).ProfileID != "prof-ver" {
		t.Fatalf("child snapshot must stay intact, got %+v", getChildAfter)
	}
}

func TestThreadBindingDiagnosticsAndLegacyMigration(t *testing.T) {
	t.Parallel()
	// Zero profiles -> missing.
	envMissing := newBindingTestEngine(t, "", "", "Takt", nil)
	callerA := &protocol.RpcCaller{Surface: "panel", WorkspaceId: "ws-1", ThreadId: "th-a"}
	gm := callBindingRPC(t, envMissing.eng, "sap.binding.get", map[string]any{"threadId": "th-a"}, callerA)
	if decodeBindingView(t, gm.Data).Diagnostic != "missing" {
		t.Fatalf("expected missing diagnostic, got %+v", gm)
	}

	// Only unverified -> unverified.
	envUnv := newBindingTestEngine(t, "", "", "Takt", nil)
	seedProfiles(t, envUnv.eng, devProfile("p-unv", "DEV", "100", "https://u.example.test", "unverified"))
	gu := callBindingRPC(t, envUnv.eng, "sap.binding.get", map[string]any{"threadId": "th-a"}, callerA)
	if decodeBindingView(t, gu.Data).Diagnostic != "unverified" {
		t.Fatalf("expected unverified diagnostic, got %+v", gu)
	}

	// Legacy workspace binding with detached=true -> persistent manual unbind.
	envLeg := newBindingTestEngine(t, "", "", "Takt", nil)
	seedProfiles(t, envLeg.eng, devProfile("p-1", "DEV", "100", "https://leg.example.test", "verified"))
	if err := envLeg.eng.saveBindingRecord(context.Background(), "ws-1", WorkspaceBinding{
		Profile:  BindingProfile{ID: "p-1", System: "DEV", Client: "100", BaseURL: "https://leg.example.test"},
		Detached: true,
	}); err != nil {
		t.Fatalf("save legacy binding: %v", err)
	}
	gl := callBindingRPC(t, envLeg.eng, "sap.binding.get", map[string]any{"threadId": "th-a"}, callerA)
	vl := decodeBindingView(t, gl.Data)
	if vl.ProfileID != "" || vl.Source != "manual" || vl.Diagnostic != "" || vl.Mode != "unbound" {
		t.Fatalf("legacy detached must migrate to manual unbound, got %+v", vl)
	}

	// Corrupted v1 JSON -> BINDING_STORE_ERROR.
	envCorrupt := newBindingTestEngine(t, "", "", "Takt", nil)
	_ = envCorrupt.eng.kv.Set(context.Background(), canonical.ThreadBindingKey("th-a"), json.RawMessage(`{broken`))
	gc := callBindingRPC(t, envCorrupt.eng, "sap.binding.get", map[string]any{"threadId": "th-a"}, callerA)
	if gc.OK || gc.Code != ErrCodeBindingStoreError {
		t.Fatalf("expected BINDING_STORE_ERROR for corrupted v1, got %+v", gc)
	}
}

func TestThreadBindingUndoClockAndStaleRaces(t *testing.T) {
	t.Parallel()
	env := newBindingTestEngine(t, "", "", "Takt", nil)
	seedProfiles(t, env.eng,
		devProfile("prof-a", "DEV", "100", "https://a.example.test", "verified"),
		devProfile("prof-b", "DEV", "200", "https://b.example.test", "verified"),
	)
	callerUI := &protocol.RpcCaller{Surface: "panel", ContributionId: "sap", WorkspaceId: "ws-1", ThreadId: "th-a"}
	otherWin := &protocol.RpcCaller{Surface: "panel", ContributionId: "other-window", WorkspaceId: "ws-1", ThreadId: "th-a"}

	// Set A -> B.
	rA := decodeBindingView(t, callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": "prof-a"}, callerUI).Data)
	rB := decodeBindingView(t, callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": "prof-b"}, callerUI).Data)
	if rB.UndoUntil == nil || *rB.UndoUntil != env.clock.Now().UnixMilli()+5000 {
		t.Fatalf("expected undoUntil=now+5000, got %+v", rB)
	}

	// Wrong initiator -> BINDING_STALE.
	wrongInit := callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": "prof-a", "expectedVersion": rB.Version}, otherWin)
	if wrongInit.OK || wrongInit.Code != ErrCodeBindingStale {
		t.Fatalf("expected BINDING_STALE for wrong initiator, got %+v", wrongInit)
	}

	// 4999ms -> Undo succeeds!
	env.clock.Advance(4999 * time.Millisecond)
	env.notifier.Reset()
	undoOK := callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": "prof-a", "expectedVersion": rB.Version}, callerUI)
	if !undoOK.OK {
		t.Fatalf("expected Undo at 4999ms to succeed, got %+v", undoOK)
	}
	uRes := decodeBindingView(t, undoOK.Data)
	if uRes.ProfileID != "prof-a" || uRes.Version != rB.Version+1 || uRes.UndoUntil != nil || uRes.Source != rA.Source {
		t.Fatalf("unexpected Undo result: %+v", uRes)
	}
	if evs := env.notifier.EventsOf("sap.binding.changed"); len(evs) != 1 {
		t.Fatalf("expected 1 sap.binding.changed on Undo, got %+v", evs)
	}

	// Repeating consumed expectedVersion -> BINDING_STALE.
	replay := callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": "prof-a", "expectedVersion": rB.Version}, callerUI)
	if replay.OK || replay.Code != ErrCodeBindingStale {
		t.Fatalf("expected BINDING_STALE on replay, got %+v", replay)
	}

	// 5000ms -> BINDING_UNDO_EXPIRED.
	rB2 := decodeBindingView(t, callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": "prof-b"}, callerUI).Data)
	env.clock.Advance(5000 * time.Millisecond)
	expRes := callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": "prof-a", "expectedVersion": rB2.Version}, callerUI)
	if expRes.OK || expRes.Code != ErrCodeBindingUndoExpired {
		t.Fatalf("expected BINDING_UNDO_EXPIRED at 5000ms, got %+v", expRes)
	}

	// A -> B -> A by agent invalidates Undo snapshot even though current profile matches target!
	rB3 := decodeBindingView(t, callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": "prof-b"}, callerUI).Data)
	if _, err := env.eng.BindSystemForAgent(context.Background(), callerUI, "prof-a"); err != nil {
		t.Fatalf("agent bind back to prof-a failed: %v", err)
	}
	staleABA := callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": "prof-a", "expectedVersion": rB3.Version}, callerUI)
	if staleABA.OK || staleABA.Code != ErrCodeBindingStale {
		t.Fatalf("expected BINDING_STALE after A->B->A, got %+v", staleABA)
	}

	// Undo blocked by BINDING_OWNER_REQUIRED and BINDING_OWNER_UNAVAILABLE even when version matches and now < undoUntil.
	rB4 := decodeBindingView(t, callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": "prof-b"}, callerUI).Data)
	fpB := profileRouteFingerprint(devProfile("prof-b", "DEV", "200", "https://b.example.test", "verified"))
	seedLegacyWorkGroup(t, env.eng, LegacyWorkGroupRecord{
		WorkID:           "wk-undo-req",
		WorkspaceID:      "ws-1",
		ProjectID:        "proj-1",
		ProfileID:        "prof-b",
		ActiveEnv:        "DEV",
		RouteFingerprint: fpB,
		GroupVersion:     1,
	})
	blockedReq := callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": "prof-a", "expectedVersion": rB4.Version}, callerUI)
	if blockedReq.OK || blockedReq.Code != ErrCodeBindingOwnerRequired {
		t.Fatalf("expected BINDING_OWNER_REQUIRED on Undo, got %+v", blockedReq)
	}

	// Assign to th-c, then delete th-c -> Undo returns BINDING_OWNER_UNAVAILABLE.
	_ = callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-c", "profileId": "prof-b"},
		&protocol.RpcCaller{Surface: "panel", WorkspaceId: "ws-1", ThreadId: "th-c"})
	assignRes := callBindingRPC(t, env.eng, "sap.binding.assignOwner", map[string]any{
		"threadId":      "th-a",
		"workId":        "wk-undo-req",
		"ownerThreadId": "th-c",
	}, callerUI)
	if !assignRes.OK {
		t.Fatalf("assignOwner to th-c failed: %+v", assignRes)
	}
	env.threads.Delete("th-c")
	blockedUnavail := callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": "prof-a", "expectedVersion": rB4.Version}, callerUI)
	if blockedUnavail.OK || blockedUnavail.Code != ErrCodeBindingOwnerUnavailable {
		t.Fatalf("expected BINDING_OWNER_UNAVAILABLE on Undo, got %+v", blockedUnavail)
	}
}

func seedLegacyWorkGroup(t *testing.T, eng *Engine, group LegacyWorkGroupRecord) {
	t.Helper()
	if group.GroupVersion < 1 {
		group.GroupVersion = 1
	}
	raw, err := json.Marshal(group)
	if err != nil {
		t.Fatalf("marshal legacy work group: %v", err)
	}
	if err := eng.kv.Set(context.Background(), canonical.WorkGroupKey(group.WorkID), raw); err != nil {
		t.Fatalf("seed legacy work group: %v", err)
	}
}

func TestThreadBindingEmptyDraftPrBlocker(t *testing.T) {
	t.Parallel()
	env := newBindingTestEngine(t, "", "", "Takt", nil)
	seedProfiles(t, env.eng,
		devProfile("prof-a", "DEV", "100", "https://a.example.test", "verified"),
		devProfile("prof-b", "DEV", "200", "https://b.example.test", "verified"),
	)
	callerA := &protocol.RpcCaller{Surface: "panel", ContributionId: "sap", WorkspaceId: "ws-1", ThreadId: "th-a"}
	rA := decodeBindingView(t, callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": "prof-a"}, callerA).Data)

	// Empty draft PR (no paths/steps) blocks switch, unbind, and Undo with BINDING_PR_ACTIVE.
	draftTrue := true
	res, err := env.eng.prMgr.Commit(context.Background(), sappr.CommitRequest{
		WorkspaceID:        "ws-1",
		OwnerThreadID:      "th-a",
		ProfileID:          "prof-a",
		BaseEnv:            "DEV",
		Title:              "Empty draft PR",
		IsDraft:            &draftTrue,
		RequestedTransport: sappr.NewTransportSentinel,
	})
	if err != nil {
		t.Fatalf("create empty draft PR: %v", err)
	}
	if res.PR.ResolvedTransport != "" {
		t.Fatalf("empty draft must not create a CTS transport, got %q", res.PR.ResolvedTransport)
	}

	swPR := callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": "prof-b"}, callerA)
	if swPR.OK || swPR.Code != ErrCodeBindingPrActive {
		t.Fatalf("expected BINDING_PR_ACTIVE on empty draft switch, got %+v", swPR)
	}
	unbindPR := callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": ""}, callerA)
	if unbindPR.OK || unbindPR.Code != ErrCodeBindingPrActive {
		t.Fatalf("expected BINDING_PR_ACTIVE on empty draft unbind, got %+v", unbindPR)
	}
	undoPR := callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": "", "expectedVersion": rA.Version}, callerA)
	if undoPR.OK || undoPR.Code != ErrCodeBindingPrActive {
		t.Fatalf("expected BINDING_PR_ACTIVE on Undo, got %+v", undoPR)
	}
}

func TestThreadBindingCTSAndErrorCodesAndReadOnlyMapping(t *testing.T) {
	t.Parallel()
	var ctsStatus atomic.Value
	ctsStatus.Store("D")

	env := newBindingTestEngine(t, "", "", "Takt", func(o *Options) {
		o.CTSStatusChecker = func(_ context.Context, _ *ProfileRecord, tr string) (CTSReleaseStatus, error) {
			s := ctsStatus.Load().(string)
			switch s {
			case "D":
				return CTSReleaseStatus{Status: "D", RequestReleased: false}, nil
			case "TASK_ONLY":
				return CTSReleaseStatus{Status: "R", RequestReleased: false, TaskOnly: true}, nil
			case "ERR":
				return CTSReleaseStatus{}, errors.New("network timeout")
			case "R":
				return CTSReleaseStatus{Status: "R", RequestReleased: true}, nil
			default:
				return CTSReleaseStatus{}, nil
			}
		}
	})
	seedProfiles(t, env.eng,
		devProfile("prof-a", "DEV", "100", "https://a.example.test", "verified"),
		devProfile("prof-b", "DEV", "200", "https://b.example.test", "verified"),
	)
	callerA := &protocol.RpcCaller{Surface: "panel", WorkspaceId: "ws-1", ThreadId: "th-a"}
	callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": "prof-a"}, callerA)

	// Add a linked transport to thread A's context.
	_ = env.eng.saveEffectiveBinding(withCallerFocus(context.Background(), callerA), "ws-1", WorkspaceBinding{
		Profile:    BindingProfile{ID: "prof-a", System: "DEV", Client: "100", BaseURL: "https://a.example.test"},
		Transports: []string{"DEVK900111"},
	})

	// D -> BINDING_TRANSPORT_OPEN.
	resD := callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": "prof-b"}, callerA)
	if resD.OK || resD.Code != ErrCodeBindingTransportOpen {
		t.Fatalf("expected BINDING_TRANSPORT_OPEN for D, got %+v", resD)
	}
	// Task-only release -> BINDING_TRANSPORT_OPEN.
	ctsStatus.Store("TASK_ONLY")
	resT := callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": "prof-b"}, callerA)
	if resT.OK || resT.Code != ErrCodeBindingTransportOpen {
		t.Fatalf("expected BINDING_TRANSPORT_OPEN for task-only release, got %+v", resT)
	}
	// Network error -> BINDING_STATE_UNKNOWN.
	ctsStatus.Store("ERR")
	resE := callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": "prof-b"}, callerA)
	if resE.OK || resE.Code != ErrCodeBindingStateUnknown {
		t.Fatalf("expected BINDING_STATE_UNKNOWN on CTS error, got %+v", resE)
	}
	// Confirmed request release R -> switch allowed!
	ctsStatus.Store("R")
	resOK := callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": "prof-b"}, callerA)
	if !resOK.OK || decodeBindingView(t, resOK.Data).ProfileID != "prof-b" {
		t.Fatalf("expected switch allowed after CTS R, got %+v", resOK)
	}

	// Verify BINDING_PLAN_PENDING message does NOT contain word "Публикация".
	if strings.Contains(strings.ToLower(bindingCanonicalMessage(ErrCodeBindingPlanPending)), "публикац") {
		t.Fatalf("BINDING_PLAN_PENDING message must not contain 'Публикация': %q", bindingCanonicalMessage(ErrCodeBindingPlanPending))
	}

	// Verify MCP INVALID_BINDING_PARAMS does NOT mention empty string.
	_, mcpErr := env.eng.BindSystemForAgent(context.Background(), callerA, "   ")
	if mcpErr == nil || !sappr.IsCode(mcpErr, ErrCodeInvalidBindingParams) || strings.Contains(strings.ToLower(mcpErr.Error()), "пустую строку") {
		t.Fatalf("unexpected MCP INVALID_BINDING_PARAMS error: %v", mcpErr)
	}

	// Verify agent cannot unbind or pass expectedVersion.
	agentCaller := &protocol.RpcCaller{Surface: "agent", WorkspaceId: "ws-1", ThreadId: "th-a"}
	agUnbind := callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": ""}, agentCaller)
	if agUnbind.OK || agUnbind.Code != ErrCodeBindingForbidden {
		t.Fatalf("expected FORBIDDEN for agent unbind, got %+v", agUnbind)
	}
	agUndo := callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": "prof-a", "expectedVersion": 2}, agentCaller)
	if agUndo.OK || agUndo.Code != ErrCodeBindingForbidden {
		t.Fatalf("expected FORBIDDEN for agent Undo, got %+v", agUndo)
	}

	// Verify TEST_READ_ONLY / PRD_READ_ONLY mapping preserves sourceCode: LANDSCAPE_WRITE_FORBIDDEN.
	testErr := mapLandscapeWriteError(policy.AssertLandscapeWriteAllowed(policy.EnvTEST, "commit"), policy.EnvTEST)
	testDOM := testErr.(*sappr.DomainError)
	if testDOM.Code != ErrCodeTestReadOnly || testDOM.Details["sourceCode"] != policy.CodeLandscapeWriteForbidden {
		t.Fatalf("unexpected TEST_READ_ONLY error: %+v", testDOM)
	}
	prdErr := mapLandscapeWriteError(policy.AssertLandscapeWriteAllowed(policy.EnvPRD, "commit"), policy.EnvPRD)
	prdDOM := prdErr.(*sappr.DomainError)
	if prdDOM.Code != ErrCodePrdReadOnly || prdDOM.Details["sourceCode"] != policy.CodeLandscapeWriteForbidden {
		t.Fatalf("unexpected PRD_READ_ONLY error: %+v", prdDOM)
	}
}

func TestWorkOwnerAssignRollbackReimportAndConcurrency(t *testing.T) {
	t.Parallel()
	failAudit := atomic.Bool{}
	stateDir := t.TempDir()
	wtDir := initTempGitWorktree(t)

	env := newBindingTestEngine(t, stateDir, wtDir, "Takt", func(o *Options) {
		o.BeforeWorkOwnerCommit = func(_ store.KVTx, _, _ string) error {
			if failAudit.Load() {
				return errors.New("simulated audit write failure")
			}
			return nil
		}
	})
	profA := devProfile("prof-a", "DEV", "100", "https://a.example.test", "verified")
	profB := devProfile("prof-b", "DEV", "200", "https://b.example.test", "verified")
	seedProfiles(t, env.eng, profA, profB)
	fpA := profileRouteFingerprint(profA)

	callerA := &protocol.RpcCaller{Surface: "panel", WorkspaceId: "ws-1", ThreadId: "th-a"}
	callerB := &protocol.RpcCaller{Surface: "panel", WorkspaceId: "ws-1", ThreadId: "th-b"}
	callerC := &protocol.RpcCaller{Surface: "panel", WorkspaceId: "ws-1", ThreadId: "th-c"}
	callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": "prof-a"}, callerA)
	callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-b", "profileId": "prof-a"}, callerB)
	callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-c", "profileId": "prof-b"}, callerC)

	// Target unknown -> BINDING_WORK_TARGET_UNKNOWN.
	seedLegacyWorkGroup(t, env.eng, LegacyWorkGroupRecord{
		WorkID: "wk-unk", WorkspaceID: "ws-1", ProjectID: "proj-1", TargetUnknown: true, GroupVersion: 1,
	})
	resUnk := callBindingRPC(t, env.eng, "sap.binding.assignOwner", map[string]any{"threadId": "th-a", "workId": "wk-unk", "ownerThreadId": "th-a"}, callerA)
	if resUnk.OK || resUnk.Code != ErrCodeBindingWorkTargetUnk {
		t.Fatalf("expected BINDING_WORK_TARGET_UNKNOWN, got %+v", resUnk)
	}

	// Register valid group.
	seedLegacyWorkGroup(t, env.eng, LegacyWorkGroupRecord{
		WorkID: "wk-1", WorkspaceID: "ws-1", ProjectID: "proj-1", ProfileID: "prof-a", ActiveEnv: "DEV", RouteFingerprint: fpA, GroupVersion: 1,
	})

	// Mismatch (prof-b thread) -> BINDING_OWNER_MISMATCH.
	resMis := callBindingRPC(t, env.eng, "sap.binding.assignOwner", map[string]any{"threadId": "th-a", "workId": "wk-1", "ownerThreadId": "th-c"}, callerA)
	if resMis.OK || resMis.Code != ErrCodeBindingOwnerMismatch {
		t.Fatalf("expected BINDING_OWNER_MISMATCH, got %+v", resMis)
	}

	// Agent -> FORBIDDEN.
	resAg := callBindingRPC(t, env.eng, "sap.binding.assignOwner", map[string]any{"threadId": "th-a", "workId": "wk-1", "ownerThreadId": "th-a"},
		&protocol.RpcCaller{Surface: "agent", WorkspaceId: "ws-1", ThreadId: "th-a"})
	if resAg.OK || resAg.Code != ErrCodeBindingForbidden {
		t.Fatalf("expected FORBIDDEN for agent assignOwner, got %+v", resAg)
	}

	// Busy PR (state=merging) -> BINDING_BUSY.
	busyDraft := true
	busyPRRes, err := env.eng.prMgr.Commit(context.Background(), sappr.CommitRequest{
		WorkspaceID:   "ws-1",
		OwnerThreadID: "th-a",
		ProfileID:     "prof-a",
		BaseEnv:       "DEV",
		Title:         "Busy PR",
		IsDraft:       &busyDraft,
	})
	if err != nil {
		t.Fatalf("create busy PR: %v", err)
	}
	busyPR, _ := env.eng.prMgr.Get(context.Background(), busyPRRes.PR.ID)
	busyPR.State = sappr.StateMerging
	if err := env.eng.PublicationStore().SavePR(context.Background(), busyPR); err != nil {
		t.Fatalf("save merging PR: %v", err)
	}
	resBusy := callBindingRPC(t, env.eng, "sap.binding.assignOwner", map[string]any{"threadId": "th-a", "workId": "wk-1", "ownerThreadId": "th-a"}, callerA)
	if resBusy.OK || resBusy.Code != ErrCodeBindingBusy {
		t.Fatalf("expected BINDING_BUSY for merging PR, got %+v", resBusy)
	}
	busyPR.State = sappr.StateOpen
	if err := env.eng.PublicationStore().SavePR(context.Background(), busyPR); err != nil {
		t.Fatalf("restore open PR: %v", err)
	}

	// Mandatory audit failure -> rollback (work-owner-v1-* must NOT exist).
	failAudit.Store(true)
	resRb := callBindingRPC(t, env.eng, "sap.binding.assignOwner", map[string]any{"threadId": "th-a", "workId": "wk-1", "ownerThreadId": "th-a"}, callerA)
	if resRb.OK || resRb.Code != ErrCodeBindingStoreError {
		t.Fatalf("expected BINDING_STORE_ERROR on audit failure, got %+v", resRb)
	}
	if _, found, _ := env.eng.loadWorkOwner(context.Background(), "wk-1"); found {
		t.Fatalf("work-owner-v1-* must be rolled back on audit failure")
	}
	failAudit.Store(false)

	// Concurrent assignOwner race: exactly 1 succeeds, the other gets BINDING_OWNER_CONFLICT.
	env.notifier.Reset()
	start := make(chan struct{})
	var wg sync.WaitGroup
	results := make([]protocol.RpcCallResult, 2)
	wg.Add(2)
	go func() {
		defer wg.Done()
		<-start
		results[0] = callBindingRPC(t, env.eng, "sap.binding.assignOwner", map[string]any{"threadId": "th-a", "workId": "wk-1", "ownerThreadId": "th-a"}, callerA)
	}()
	go func() {
		defer wg.Done()
		<-start
		results[1] = callBindingRPC(t, env.eng, "sap.binding.assignOwner", map[string]any{"threadId": "th-b", "workId": "wk-1", "ownerThreadId": "th-b"}, callerB)
	}()
	close(start)
	wg.Wait()

	okCount, conflictCount := 0, 0
	for _, r := range results {
		if r.OK {
			okCount++
		} else if r.Code == ErrCodeBindingOwnerConflict {
			conflictCount++
		}
	}
	if okCount != 1 || conflictCount != 1 {
		t.Fatalf("expected 1 success and 1 BINDING_OWNER_CONFLICT, got %+v", results)
	}
	if len(env.notifier.EventsOf("sap.binding.changed")) != 0 {
		t.Fatalf("assignOwner must NOT emit sap.binding.changed")
	}

	// Verify owner record persisted after assignment.
	ownerRec, hasOwner, _ := env.eng.loadWorkOwner(context.Background(), "wk-1")
	if !hasOwner {
		t.Fatalf("expected owner record after assignment")
	}

	// Repeat to same live owner succeeds idempotently.
	repeatCaller := callerA
	if ownerRec.OwnerThreadID == "th-b" {
		repeatCaller = callerB
	}
	repRes := callBindingRPC(t, env.eng, "sap.binding.assignOwner", map[string]any{
		"threadId":      ownerRec.OwnerThreadID,
		"workId":        "wk-1",
		"ownerThreadId": ownerRec.OwnerThreadID,
	}, repeatCaller)
	if !repRes.OK {
		t.Fatalf("repeat assignOwner to same owner failed: %+v", repRes)
	}

	// Delete assigned owner -> manual reassignment records previousOwnerThreadId.
	deadOwner := ownerRec.OwnerThreadID
	liveReplacement := "th-b"
	liveCaller := callerB
	if deadOwner == "th-b" {
		liveReplacement = "th-a"
		liveCaller = callerA
	}
	env.threads.Delete(deadOwner)

	reassignRes := callBindingRPC(t, env.eng, "sap.binding.assignOwner", map[string]any{
		"threadId":      liveReplacement,
		"workId":        "wk-1",
		"ownerThreadId": liveReplacement,
	}, liveCaller)
	if !reassignRes.OK {
		t.Fatalf("manual reassignment after deleted owner failed: %+v", reassignRes)
	}
	updatedOwner, _, _ := env.eng.loadWorkOwner(context.Background(), "wk-1")
	if updatedOwner.OwnerThreadID != liveReplacement || updatedOwner.PreviousOwnerThreadID != deadOwner {
		t.Fatalf("expected previousOwnerThreadId=%q new=%q, got %+v", deadOwner, liveReplacement, updatedOwner)
	}
	// Verify sanitized audit record preserved actor="human", kind="binding.assignOwner", outcome="ok", and metadata.clientType.
	rawDeliv, foundDeliv, err := env.eng.kv.Get(context.Background(), canonical.AuditDeliveryKey(updatedOwner.AuditEventID))
	if err != nil || !foundDeliv {
		t.Fatalf("expected audit delivery record for %q", updatedOwner.AuditEventID)
	}
	var delivRec AuditDeliveryRecord
	if err := json.Unmarshal(rawDeliv, &delivRec); err != nil {
		t.Fatalf("unmarshal audit delivery: %v", err)
	}
	if delivRec.Event.Actor != "human" || delivRec.Event.Kind != "binding.assignOwner" || delivRec.Event.Outcome != "ok" {
		t.Fatalf("unexpected sanitized assignOwner audit event: actor=%q kind=%q outcome=%q",
			delivRec.Event.Actor, delivRec.Event.Kind, delivRec.Event.Outcome)
	}
	if delivRec.Event.Metadata["clientType"] != "panel" || delivRec.Event.Metadata["previousOwnerThreadId"] != deadOwner {
		t.Fatalf("unexpected audit metadata: %+v", delivRec.Event.Metadata)
	}
}

func TestAttachAndSettingsDetachCompatBoundary(t *testing.T) {
	t.Parallel()
	// 1. Takt without threadId -> THREAD_REQUIRED.
	taktEnv := newBindingTestEngine(t, "", "", "Takt", nil)
	seedProfiles(t, taktEnv.eng, devProfile("prof-a", "DEV", "100", "https://a.example.test", "verified"))
	noThAttach := callBindingRPC(t, taktEnv.eng, "sap.attach", map[string]any{"workspaceId": "ws-1", "profileId": "prof-a"}, &protocol.RpcCaller{Surface: "panel", WorkspaceId: "ws-1"})
	if noThAttach.OK || noThAttach.Code != ErrCodeThreadRequired {
		t.Fatalf("expected THREAD_REQUIRED for Takt sap.attach without threadId, got %+v", noThAttach)
	}
	noThDetach := callBindingRPC(t, taktEnv.eng, "sap.settingsDetach", map[string]any{"workspaceId": "ws-1", "confirmed": true}, &protocol.RpcCaller{Surface: "panel", WorkspaceId: "ws-1"})
	if noThDetach.OK || noThDetach.Code != ErrCodeThreadRequired {
		t.Fatalf("expected THREAD_REQUIRED for Takt sap.settingsDetach without threadId, got %+v", noThDetach)
	}

	// 2. Takt with threadId -> delegates to set, emits ONLY sap.binding.changed, no sap.context.changed.
	callerA := &protocol.RpcCaller{Surface: "panel", WorkspaceId: "ws-1", ThreadId: "th-a"}
	taktEnv.notifier.Reset()
	att := callBindingRPC(t, taktEnv.eng, "sap.attach", map[string]any{"workspaceId": "ws-1", "profileId": "prof-a"}, callerA)
	if !att.OK {
		t.Fatalf("Takt sap.attach with threadId failed: %+v", att)
	}
	if m := att.Data.(map[string]any); m["workspaceId"] != "ws-1" || m["profile"] == nil {
		t.Fatalf("unexpected sap.attach response shape: %+v", m)
	}
	if len(taktEnv.notifier.EventsOf("sap.context.changed")) != 0 {
		t.Fatalf("Takt sap.attach must NOT emit sap.context.changed")
	}
	evs := taktEnv.notifier.EventsOf("sap.binding.changed")
	if len(evs) != 1 {
		t.Fatalf("expected 1 sap.binding.changed, got %+v", evs)
	}
	assertExactBindingChangedEvent(t, evs[0], "th-a", "prof-a", "manual")

	taktEnv.notifier.Reset()
	det := callBindingRPC(t, taktEnv.eng, "sap.settingsDetach", map[string]any{"workspaceId": "ws-1"}, callerA)
	if !det.OK {
		t.Fatalf("Takt sap.settingsDetach failed: %+v", det)
	}
	if dm := det.Data.(map[string]any); dm["detached"] != true || dm["workspaceId"] != "ws-1" {
		t.Fatalf("unexpected sap.settingsDetach response shape: %+v", dm)
	}
	if len(taktEnv.notifier.EventsOf("sap.context.changed")) != 0 {
		t.Fatalf("Takt sap.settingsDetach must NOT emit sap.context.changed")
	}
	devs := taktEnv.notifier.EventsOf("sap.binding.changed")
	if len(devs) != 1 {
		t.Fatalf("expected 1 sap.binding.changed on detach, got %+v", devs)
	}
	assertExactBindingChangedEvent(t, devs[0], "th-a", "", "manual")

	// 3. Standalone without threadId -> strictly legacy workspace-*, zero thread-binding-v1-*.
	saEnv := newBindingTestEngine(t, "", "", "SAP ADE Standalone", func(o *Options) {
		o.Capabilities = protocol.HostCapabilities{FocusViaCaller: false}
	})
	seedProfiles(t, saEnv.eng, devProfile("prof-a", "DEV", "100", "https://a.example.test", "verified"))
	saAtt := callBindingRPC(t, saEnv.eng, "sap.attach", map[string]any{"workspaceId": "ws-1", "profileId": "prof-a"}, &protocol.RpcCaller{Surface: "panel", WorkspaceId: "ws-1"})
	if !saAtt.OK {
		t.Fatalf("standalone sap.attach failed: %+v", saAtt)
	}
	keys, _ := saEnv.eng.kv.Keys(context.Background())
	for _, k := range keys {
		if strings.HasPrefix(k, "thread-binding-v1-") || strings.HasPrefix(k, "work-owner-v1-") {
			t.Fatalf("standalone mode must NOT write v1 thread/owner keys, found %q", k)
		}
	}
	if len(saEnv.notifier.EventsOf("sap.context.changed")) != 1 {
		t.Fatalf("standalone sap.attach must emit sap.context.changed")
	}
}

func TestSQLiteTwoConnectionsAndMemoryStoreRollback(t *testing.T) {
	t.Parallel()
	ctx := context.Background()

	// 1. SQLiteStore two separate connections to same file: rollback on error.
	dir := t.TempDir()
	s1, err := store.OpenFastDiskSQLiteStore(dir)
	if err != nil {
		t.Fatalf("open s1: %v", err)
	}
	defer s1.Close()
	s2, err := store.OpenFastDiskSQLiteStore(filepath.Join(dir))
	if err != nil {
		t.Fatalf("open s2: %v", err)
	}
	defer s2.Close()

	if err := s1.RunInTx(ctx, func(tx store.KVTx) error {
		_ = tx.Set("k-tx", json.RawMessage(`"committed"`))
		return errors.New("abort")
	}); err == nil {
		t.Fatal("expected rollback error")
	}
	if _, found, _ := s2.Get(ctx, "k-tx"); found {
		t.Fatal("rolled-back key must not be visible on second connection")
	}

	// 2. MemoryStore rollback on error.
	ms := store.NewMemoryStore()
	_ = ms.Set(ctx, "k-mem", json.RawMessage(`"old"`))
	if err := ms.RunInTx(ctx, func(tx store.KVTx) error {
		_ = tx.Set("k-mem", json.RawMessage(`"new"`))
		_ = tx.Set("k-mem-2", json.RawMessage(`"extra"`))
		return errors.New("abort")
	}); err == nil {
		t.Fatal("expected rollback error")
	}
	if val, _, _ := ms.Get(ctx, "k-mem"); string(val) != `"old"` {
		t.Fatalf("expected k-mem rolled back to old, got %s", string(val))
	}
	if _, found, _ := ms.Get(ctx, "k-mem-2"); found {
		t.Fatal("expected k-mem-2 rolled back")
	}
}

func TestThreadBindingConcurrentUndoVsAgentSet(t *testing.T) {
	t.Parallel()
	env := newBindingTestEngine(t, "", "", "Takt", nil)
	seedProfiles(t, env.eng,
		devProfile("prof-a", "DEV", "100", "https://a.example.test", "verified"),
		devProfile("prof-b", "DEV", "200", "https://b.example.test", "verified"),
	)
	callerUI := &protocol.RpcCaller{Surface: "panel", ContributionId: "sap", WorkspaceId: "ws-1", ThreadId: "th-a"}
	callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": "prof-a"}, callerUI)
	rB := decodeBindingView(t, callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": "prof-b"}, callerUI).Data)

	start := make(chan struct{})
	var (
		wg       sync.WaitGroup
		undoRes  protocol.RpcCallResult
		agentErr error
	)
	wg.Add(2)
	go func() {
		defer wg.Done()
		<-start
		undoRes = callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{
			"threadId": "th-a", "profileId": "prof-a", "expectedVersion": rB.Version,
		}, callerUI)
	}()
	go func() {
		defer wg.Done()
		<-start
		_, agentErr = env.eng.BindSystemForAgent(context.Background(), callerUI, "prof-a")
	}()
	close(start)
	wg.Wait()

	// Exactly one path wins version rB.Version+1; if agent went first, Undo must return BINDING_STALE.
	if agentErr != nil {
		t.Fatalf("unexpected agent bind error: %v", agentErr)
	}
	if !undoRes.OK && undoRes.Code != ErrCodeBindingStale {
		t.Fatalf("expected Undo either to win or fail with BINDING_STALE, got %+v", undoRes)
	}
	final := decodeBindingView(t, callBindingRPC(t, env.eng, "sap.binding.get", map[string]any{"threadId": "th-a"}, callerUI).Data)
	if final.ProfileID != "prof-a" {
		t.Fatalf("expected final profileId=prof-a, got %+v", final)
	}
}

func TestThreadBindingSaveEffectiveBindingNoDeadlockUnderCallRPC(t *testing.T) {
	t.Parallel()
	env := newBindingTestEngine(t, "", "", "Takt", nil)
	seedProfiles(t, env.eng,
		devProfile("prof-a", "DEV", "100", "https://a.example.test", "verified"),
	)
	caller := &protocol.RpcCaller{Surface: "panel", ContributionId: "sap", WorkspaceId: "ws-1", ThreadId: "th-a"}
	res := callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": "prof-a"}, caller)
	if !res.OK {
		t.Fatalf("set failed: %+v", res)
	}
	// Seed a transport on th-a, then call sap.unbindTransport through CallRPC (which holds workspace mutation lock).
	if err := env.eng.saveEffectiveBinding(withCallerFocus(context.Background(), caller), "ws-1", WorkspaceBinding{
		Transports: []string{"DEVK900123"},
	}); err != nil {
		t.Fatalf("seed transport: %v", err)
	}
	unbindRes := callBindingRPC(t, env.eng, "sap.unbindTransport", map[string]any{"number": "DEVK900123"}, caller)
	if !unbindRes.OK {
		t.Fatalf("sap.unbindTransport failed: %+v", unbindRes)
	}
	rec, err := env.eng.loadThreadBinding(context.Background(), "th-a")
	if err != nil || rec == nil {
		t.Fatalf("loadThreadBinding failed: rec=%+v err=%v", rec, err)
	}
	act := rec.activeContext()
	if act == nil || len(act.Transports) != 0 {
		t.Fatalf("expected DEVK900123 removed from thread active context, got %+v", act)
	}
}

func TestWorkOwnerAssignFreesSiblingThreadForLegacyPR(t *testing.T) {
	t.Parallel()
	env := newBindingTestEngine(t, "", "", "Takt", nil)
	seedProfiles(t, env.eng,
		devProfile("prof-a", "DEV", "100", "https://a.example.test", "verified"),
		devProfile("prof-b", "DEV", "200", "https://b.example.test", "verified"),
	)
	profA := devProfile("prof-a", "DEV", "100", "https://a.example.test", "verified")
	routeA := profileRouteFingerprint(normalizeLandscapeProfile(profA))

	callerA := &protocol.RpcCaller{Surface: "panel", ContributionId: "sap", WorkspaceId: "ws-1", ThreadId: "th-a"}
	callerB := &protocol.RpcCaller{Surface: "panel", ContributionId: "sap", WorkspaceId: "ws-1", ThreadId: "th-b"}
	if r := callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": "prof-a"}, callerA); !r.OK {
		t.Fatalf("set th-a failed: %+v", r)
	}
	if r := callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-b", "profileId": "prof-a"}, callerB); !r.OK {
		t.Fatalf("set th-b failed: %+v", r)
	}

	// Create a legacy PR (OwnerThreadID == "") and import it as a legacy work group.
	legacyDraft := true
	prRes, err := env.eng.prMgr.Commit(context.Background(), sappr.CommitRequest{
		WorkspaceID:        "ws-1",
		ProfileID:          "prof-a",
		BaseEnv:            "DEV",
		Title:              "Legacy PR",
		IsDraft:            &legacyDraft,
		RequestedTransport: sappr.NewTransportSentinel,
	})
	if err != nil {
		t.Fatalf("create legacy pr: %v", err)
	}
	seedLegacyWorkGroup(t, env.eng, LegacyWorkGroupRecord{
		WorkID:           "work-legacy-pr-1",
		WorkspaceID:      "ws-1",
		ProfileID:        "prof-a",
		ActiveEnv:        "DEV",
		RouteFingerprint: routeA,
		GroupVersion:     1,
		PrIDs:            []string{prRes.PR.ID},
		CandidateThreads: []string{"th-a", "th-b"},
	})

	// Assign ownership to th-a.
	assignRes := callBindingRPC(t, env.eng, "sap.binding.assignOwner", map[string]any{
		"threadId":      "th-a",
		"workId":        "work-legacy-pr-1",
		"ownerThreadId": "th-a",
	}, callerA)
	if !assignRes.OK {
		t.Fatalf("assignOwner failed: %+v", assignRes)
	}

	// th-a must still be blocked by the open legacy PR.
	resA := callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": "prof-b"}, callerA)
	if resA.OK || resA.Code != ErrCodeBindingPrActive {
		t.Fatalf("expected assigned owner th-a blocked by BINDING_PR_ACTIVE, got %+v", resA)
	}
	// Sibling th-b must be freed from the legacy PR blocker and allowed to switch.
	resB := callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-b", "profileId": "prof-b"}, callerB)
	if !resB.OK {
		t.Fatalf("expected sibling th-b freed after assignOwner, got %+v", resB)
	}
}

func TestMemoryStoreRunInTxPanicRollbackAndFirstSetRefusalLeavesKVUntouched(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	ms := store.NewMemoryStore()
	_ = ms.Set(ctx, "k-panic", json.RawMessage(`"before"`))

	func() {
		defer func() { _ = recover() }()
		_ = ms.RunInTx(ctx, func(tx store.KVTx) error {
			_ = tx.Set("k-panic", json.RawMessage(`"mutated"`))
			_ = tx.Set("k-panic-new", json.RawMessage(`"extra"`))
			panic("boom")
		})
	}()
	if val, _, _ := ms.Get(ctx, "k-panic"); string(val) != `"before"` {
		t.Fatalf("expected k-panic rolled back on panic, got %s", string(val))
	}
	if _, found, _ := ms.Get(ctx, "k-panic-new"); found {
		t.Fatal("expected k-panic-new rolled back on panic")
	}

	// First sap.binding.set with invalid target must leave KV without a persisted thread-binding-v1-* record.
	env := newBindingTestEngine(t, "", "", "Takt", nil)
	seedProfiles(t, env.eng, devProfile("prof-a", "DEV", "100", "https://a.example.test", "verified"))
	caller := &protocol.RpcCaller{Surface: "panel", ContributionId: "sap", WorkspaceId: "ws-1", ThreadId: "th-a"}
	res := callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": "prof-missing"}, caller)
	if res.OK || res.Code != ErrCodeProfileNotFound {
		t.Fatalf("expected PROFILE_NOT_FOUND, got %+v", res)
	}
	rec, err := env.eng.loadThreadBinding(ctx, "th-a")
	if err != nil {
		t.Fatalf("loadThreadBinding: %v", err)
	}
	if rec != nil {
		t.Fatalf("expected no persisted binding after refused first set, got %+v", rec)
	}
}

func TestVerifyTransportsReleasedHeaderStatusAndFallback(t *testing.T) {
	t.Parallel()
	var headerStatus atomic.Value
	headerStatus.Store("R")

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case strings.HasSuffix(r.URL.Path, "/objects"):
			_ = json.NewEncoder(w).Encode([]any{})
		case strings.HasPrefix(r.URL.Path, "/api/ide/transports/"):
			tr := strings.TrimPrefix(r.URL.Path, "/api/ide/transports/")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"trkorr":  tr,
				"strkorr": nil,
				"text":    "Test transport",
				"status":  headerStatus.Load().(string),
			})
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(srv.Close)

	env := newBindingTestEngine(t, "", "", "Takt", nil)
	prof := devProfile("prof-a", "DEV", "100", srv.URL, "verified")
	seedProfiles(t, env.eng, prof)
	ctx := context.Background()
	if err := env.eng.secrets.Set(ctx, "cred-prof-a", `{"user":"TESTUSER","password":"secret"}`); err != nil {
		t.Fatalf("seed secret: %v", err)
	}

	// header.status = "R" -> released (no error, NOT BINDING_STATE_UNKNOWN).
	headerStatus.Store("R")
	if err := env.eng.verifyTransportsReleased(ctx, &prof, []string{"DEVK900201"}); err != nil {
		t.Fatalf("expected nil for header.status=R, got %v", err)
	}

	// header.status = "D" -> BINDING_TRANSPORT_OPEN (NOT BINDING_STATE_UNKNOWN).
	headerStatus.Store("D")
	errD := env.eng.verifyTransportsReleased(ctx, &prof, []string{"DEVK900202"})
	if errD == nil || !sappr.IsCode(errD, ErrCodeBindingTransportOpen) {
		t.Fatalf("expected BINDING_TRANSPORT_OPEN for header.status=D, got %v", errD)
	}

	// End-to-end: sap.settingsDetach and sap.binding.set("") succeed with a released transport.
	headerStatus.Store("R")
	caller := &protocol.RpcCaller{Surface: "panel", ContributionId: "sap", WorkspaceId: "ws-1", ThreadId: "th-a"}
	if res := callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": "prof-a"}, caller); !res.OK {
		t.Fatalf("bind failed: %+v", res)
	}
	if err := env.eng.saveEffectiveBinding(withCallerFocus(ctx, caller), "ws-1", WorkspaceBinding{
		Profile:    BindingProfile{ID: "prof-a", System: "DEV", Client: "100", BaseURL: srv.URL},
		Transports: []string{"DEVK900203"},
	}); err != nil {
		t.Fatalf("saveEffectiveBinding failed: %v", err)
	}
	if res := callBindingRPC(t, env.eng, "sap.settingsDetach", map[string]any{"threadId": "th-a"}, caller); !res.OK {
		t.Fatalf("expected sap.settingsDetach OK for released transport, got %+v", res)
	}

	if res := callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": "prof-a"}, caller); !res.OK {
		t.Fatalf("re-bind failed: %+v", res)
	}
	if err := env.eng.saveEffectiveBinding(withCallerFocus(ctx, caller), "ws-1", WorkspaceBinding{
		Profile:    BindingProfile{ID: "prof-a", System: "DEV", Client: "100", BaseURL: srv.URL},
		Transports: []string{"DEVK900204"},
	}); err != nil {
		t.Fatalf("saveEffectiveBinding failed: %v", err)
	}
	if res := callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": ""}, caller); !res.OK {
		t.Fatalf("expected sap.binding.set('') OK for released transport, got %+v", res)
	}
}

func TestCollectLocalSwitchBlockersSkipsTerminalPRTransports(t *testing.T) {
	t.Parallel()
	env := newBindingTestEngine(t, "", "", "Takt", nil)
	seedProfiles(t, env.eng, devProfile("prof-a", "DEV", "100", "https://a.example.test", "verified"))
	caller := &protocol.RpcCaller{Surface: "panel", ContributionId: "sap", WorkspaceId: "ws-1", ThreadId: "th-a"}
	if res := callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": "prof-a"}, caller); !res.OK {
		t.Fatalf("bind failed: %+v", res)
	}

	ctx := context.Background()
	createPR := func(title, reqTr, resTr string, state sappr.PrState) {
		t.Helper()
		draftTrue := true
		res, err := env.eng.prMgr.Commit(ctx, sappr.CommitRequest{
			WorkspaceID:        "ws-1",
			ProfileID:          "prof-a",
			OwnerThreadID:      "th-a",
			BaseEnv:            "DEV",
			Title:              title,
			IsDraft:            &draftTrue,
			RequestedTransport: reqTr,
		})
		if err != nil {
			t.Fatalf("create PR %s: %v", title, err)
		}
		if state != sappr.StateOpen {
			if _, _, err := env.eng.prMgr.TransitionState(ctx, res.PR.ID, state, sappr.TransitionOptions{
				ResolvedTransport: resTr,
			}); err != nil {
				t.Fatalf("transition PR %s to %s: %v", title, state, err)
			}
		}
	}

	createPR("merged-pr", "DEVK900301", "DEVK900302", sappr.StateMerged)
	createPR("closed-pr", "DEVK900303", "DEVK900304", sappr.StateClosed)

	rec, err := env.eng.loadThreadBinding(ctx, "th-a")
	if err != nil {
		t.Fatalf("loadThreadBinding: %v", err)
	}
	blockers, err := env.eng.collectLocalSwitchBlockers(ctx, "th-a", "ws-1", rec)
	if err != nil {
		t.Fatalf("collectLocalSwitchBlockers: %v", err)
	}
	if len(blockers.transports) != 0 || blockers.prActive || blockers.busy {
		t.Fatalf("expected no blockers for merged/closed PRs, got %+v", blockers)
	}

	// Detach succeeds without checking CTS for merged/closed PR transports.
	if res := callBindingRPC(t, env.eng, "sap.settingsDetach", map[string]any{"threadId": "th-a"}, caller); !res.OK {
		t.Fatalf("expected sap.settingsDetach OK after merged/closed PRs, got %+v", res)
	}

	// Re-bind and add an open PR: its transport must be collected and prActive set.
	if res := callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": "th-a", "profileId": "prof-a"}, caller); !res.OK {
		t.Fatalf("re-bind failed: %+v", res)
	}
	createPR("open-pr", "DEVK900305", "", sappr.StateOpen)
	rec, err = env.eng.loadThreadBinding(ctx, "th-a")
	if err != nil {
		t.Fatalf("loadThreadBinding: %v", err)
	}
	blockers, err = env.eng.collectLocalSwitchBlockers(ctx, "th-a", "ws-1", rec)
	if err != nil {
		t.Fatalf("collectLocalSwitchBlockers with open PR: %v", err)
	}
	if !blockers.prActive {
		t.Fatalf("expected prActive=true for open PR, got %+v", blockers)
	}
	if len(blockers.transports) != 1 || blockers.transports[0] != "DEVK900305" {
		t.Fatalf("expected open PR transport DEVK900305, got %+v", blockers.transports)
	}
}

func TestSettingsDeleteProfileForceDetachesAndReassignsDefault(t *testing.T) {
	t.Parallel()
	stateDir := t.TempDir()
	wtDir := initTempGitWorktree(t)
	env := newBindingTestEngine(t, stateDir, wtDir, "Takt", nil)
	ctx := context.Background()

	seedProfiles(t, env.eng,
		devProfile("prof-a", "DEV", "100", "https://dev-a.example.test", "verified"),
		devProfile("prof-b", "DEV", "200", "https://dev-b.example.test", "verified"),
	)
	if err := env.eng.settingsStore.Set(ctx, "defaultProfileId", "prof-a"); err != nil {
		t.Fatalf("seed defaultProfileId: %v", err)
	}

	// Bind a subagent thread (thread:subagent:*) while active, then mark it finished/archived, plus a workspace-* record.
	subThreadID := "thread:subagent:child-1"
	env.threads.Set(ThreadInfo{ID: subThreadID, ProjectID: "proj-1", WorkspaceID: "ws-1", Alive: true, Archived: false})
	subCaller := &protocol.RpcCaller{Surface: "panel", ContributionId: "sap", WorkspaceId: "ws-1", ThreadId: subThreadID}
	if res := callBindingRPC(t, env.eng, "sap.binding.set", map[string]any{"threadId": subThreadID, "profileId": "prof-a"}, subCaller); !res.OK {
		t.Fatalf("bind subagent thread failed: %+v", res)
	}
	env.threads.Set(ThreadInfo{ID: subThreadID, ProjectID: "proj-1", WorkspaceID: "ws-1", Alive: false, Archived: true})
	if err := env.eng.saveBindingRecord(ctx, "ws-1", WorkspaceBinding{
		Profile:    BindingProfile{ID: "prof-a", System: "DEV", Client: "100", BaseURL: "https://dev-a.example.test"},
		Transports: []string{},
	}); err != nil {
		t.Fatalf("seed workspace binding: %v", err)
	}

	// 1. Delete without force must fail with PROFILE_IN_USE and exact binding counts.
	caller := &protocol.RpcCaller{Surface: "panel", WorkspaceId: "ws-1"}
	blocked := callBindingRPC(t, env.eng, "sap.settingsDeleteProfile", map[string]any{
		"id":        "prof-a",
		"confirmed": true,
	}, caller)
	if blocked.OK {
		t.Fatalf("expected sap.settingsDeleteProfile without force to fail")
	}
	if blocked.Code != errCodeProfileInUse {
		t.Fatalf("expected code %q, got %+v", errCodeProfileInUse, blocked)
	}
	details, ok := blocked.Data.(map[string]any)
	if !ok {
		t.Fatalf("expected structured details map, got %T (%+v)", blocked.Data, blocked.Data)
	}
	if details["boundThreads"] != 1 || details["boundWorkspaces"] != 1 {
		t.Fatalf("expected boundThreads=1 and boundWorkspaces=1, got %+v", details)
	}

	// 2. Delete with force: true detaches both thread:subagent:* and workspace-*, switches default to prof-b, and deletes prof-a.
	forced := callBindingRPC(t, env.eng, "sap.settingsDeleteProfile", map[string]any{
		"id":        "prof-a",
		"confirmed": true,
		"force":     true,
	}, caller)
	if !forced.OK {
		t.Fatalf("expected forced sap.settingsDeleteProfile to succeed, got %+v", forced)
	}
	snap := decodeRPCData[SettingsSnapshot](t, forced)
	if len(snap.Profiles) != 1 || snap.Profiles[0].ID != "prof-b" {
		t.Fatalf("expected only prof-b to remain, got %+v", snap.Profiles)
	}

	subRec, err := env.eng.loadThreadBinding(ctx, subThreadID)
	if err != nil || subRec == nil || !subRec.Detached || subRec.ProfileID != "" {
		t.Fatalf("expected subagent thread binding detached, got rec=%+v err=%v", subRec, err)
	}
	wsRec, err := env.eng.loadBinding(ctx, "ws-1")
	if err != nil || wsRec == nil || !wsRec.Detached {
		t.Fatalf("expected workspace binding detached, got rec=%+v err=%v", wsRec, err)
	}

	allSettings, err := env.eng.settingsStore.GetAll(ctx)
	if err != nil {
		t.Fatalf("GetAll settingsStore: %v", err)
	}
	if got := decodeSettingString(allSettings, "defaultProfileId", ""); got != "prof-b" {
		t.Fatalf("expected defaultProfileId reassigned to prof-b, got %q", got)
	}
}
