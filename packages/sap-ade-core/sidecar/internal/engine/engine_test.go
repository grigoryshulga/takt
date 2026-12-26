package engine

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"sap-ade-sidecar/internal/agentmcp"
	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/sap"
	"sap-ade-sidecar/internal/store"
)

func openTestMemorySQLite(t *testing.T) *store.SQLiteStore {
	t.Helper()
	sq, err := store.OpenMemorySQLiteStore()
	if err != nil {
		t.Fatalf("OpenMemorySQLiteStore: %v", err)
	}
	return sq
}

func openTestFastDiskSQLite(t *testing.T, stateDir string) *store.SQLiteStore {
	t.Helper()
	sq, err := store.OpenFastDiskSQLiteStore(stateDir)
	if err != nil {
		t.Fatalf("OpenFastDiskSQLiteStore(%s): %v", stateDir, err)
	}
	return sq
}

type gitTemplateEntry struct {
	rel   string
	isDir bool
	perm  fs.FileMode
	data  []byte
}

var (
	engineGitTemplateOnce    sync.Once
	engineGitTemplateEntries []gitTemplateEntry
	engineGitTemplateErr     error
)

func loadEngineGitTemplate() ([]gitTemplateEntry, error) {
	engineGitTemplateOnce.Do(func() {
		tmpDir, err := os.MkdirTemp("", "sap-ade-engine-git-tpl-*")
		if err != nil {
			engineGitTemplateErr = err
			return
		}
		defer os.RemoveAll(tmpDir)

		run := func(args ...string) error {
			cmd := exec.Command("git", args...)
			cmd.Dir = tmpDir
			cmd.Env = append(os.Environ(),
				"GIT_AUTHOR_NAME=Test",
				"GIT_AUTHOR_EMAIL=test@example.com",
				"GIT_COMMITTER_NAME=Test",
				"GIT_COMMITTER_EMAIL=test@example.com",
			)
			if out, err := cmd.CombinedOutput(); err != nil {
				return fmt.Errorf("git %v failed: %w\n%s", args, err, string(out))
			}
			return nil
		}
		if err := run("init", "--template=", "-b", "main"); err != nil {
			engineGitTemplateErr = err
			return
		}
		if err := run("config", "user.name", "Test"); err != nil {
			engineGitTemplateErr = err
			return
		}
		if err := run("config", "user.email", "test@example.com"); err != nil {
			engineGitTemplateErr = err
			return
		}
		if err := os.WriteFile(filepath.Join(tmpDir, "zcl_demo.clas.abap"), []byte("CLASS zcl_demo DEFINITION PUBLIC.\nENDCLASS.\nCLASS zcl_demo IMPLEMENTATION.\nMETHOD run.\n  DATA lv_x TYPE i.\nIF lv_x = 1.\n  lv_x = 2.\nENDIF.\nENDMETHOD.\nENDCLASS.\n"), 0o600); err != nil {
			engineGitTemplateErr = err
			return
		}
		if err := run("add", "."); err != nil {
			engineGitTemplateErr = err
			return
		}
		if err := run("commit", "-m", "initial"); err != nil {
			engineGitTemplateErr = err
			return
		}

		var entries []gitTemplateEntry
		err = filepath.WalkDir(tmpDir, func(path string, d fs.DirEntry, walkErr error) error {
			if walkErr != nil {
				return walkErr
			}
			rel, err := filepath.Rel(tmpDir, path)
			if err != nil || rel == "." {
				return err
			}
			info, err := d.Info()
			if err != nil {
				return err
			}
			if d.IsDir() {
				entries = append(entries, gitTemplateEntry{
					rel:   rel,
					isDir: true,
					perm:  info.Mode().Perm(),
				})
				return nil
			}
			data, err := os.ReadFile(path)
			if err != nil {
				return err
			}
			entries = append(entries, gitTemplateEntry{
				rel:  rel,
				perm: info.Mode().Perm(),
				data: data,
			})
			return nil
		})
		if err != nil {
			engineGitTemplateErr = err
			return
		}
		engineGitTemplateEntries = entries
	})
	return engineGitTemplateEntries, engineGitTemplateErr
}

func initTempGitWorktree(t *testing.T) string {
	t.Helper()
	entries, err := loadEngineGitTemplate()
	if err != nil {
		t.Fatalf("init git template: %v", err)
	}
	dir := t.TempDir()
	for _, e := range entries {
		target := filepath.Join(dir, e.rel)
		if e.isDir {
			if err := os.MkdirAll(target, e.perm|0o700); err != nil {
				t.Fatalf("mkdir %s: %v", target, err)
			}
			continue
		}
		if err := os.WriteFile(target, e.data, e.perm); err != nil {
			t.Fatalf("write %s: %v", target, err)
		}
	}
	return dir
}

func startMockSAPServer(t *testing.T, slowCatalogDelay time.Duration) *httptest.Server {
	t.Helper()
	return httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/system/systems":
			if slowCatalogDelay > 0 {
				select {
				case <-time.After(slowCatalogDelay):
				case <-r.Context().Done():
					return
				}
			}
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"id": "DEV", "client": "100", "label": "DEV 100"},
			})
		case strings.HasPrefix(r.URL.Path, "/api/ide/history/") && strings.HasSuffix(r.URL.Path, "/source"):
			trimmed := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/api/ide/history/"), "/source")
			parts := strings.SplitN(trimmed, "/", 2)
			objType, objName := parts[0], parts[1]
			_ = json.NewEncoder(w).Encode(map[string]any{
				"type":  objType,
				"name":  objName,
				"etag":  "",
				"lines": []string{"* Historical " + objType + " " + objName},
			})
		case strings.HasPrefix(r.URL.Path, "/api/ide/history/"):
			trimmed := strings.TrimPrefix(r.URL.Path, "/api/ide/history/")
			parts := strings.SplitN(trimmed, "/", 2)
			objType, objName := parts[0], parts[1]
			_ = json.NewEncoder(w).Encode(map[string]any{
				"type":  objType,
				"name":  objName,
				"total": 1,
				"moments": []map[string]any{{
					"at":          "20261201120000",
					"trkorr":      "DEVK900100",
					"author":      "DEVELOPER",
					"text":        "Demo historical version",
					"parts":       []string{"MAIN"},
					"wholeObject": true,
				}},
			})
		case strings.HasPrefix(r.URL.Path, "/api/ide/source/"):
			trimmed := strings.TrimPrefix(r.URL.Path, "/api/ide/source/")
			parts := strings.Split(trimmed, "/")
			objType, objName := parts[0], parts[1]
			resp := map[string]any{
				"type":  objType,
				"name":  objName,
				"etag":  `"live-etag"`,
				"lines": []string{"* Active " + objType + " " + objName},
			}
			if objType == "FUNCTION" {
				resp["function"] = map[string]any{"state": "ACTIVE"}
			}
			_ = json.NewEncoder(w).Encode(resp)
		case strings.HasPrefix(r.URL.Path, "/api/ide/structures/"):
			objName := strings.TrimPrefix(r.URL.Path, "/api/ide/structures/")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"name":            objName,
				"packageName":     "ZPKG",
				"hash":            strings.Repeat("a", 64),
				"tableClass":      "INTTAB",
				"inactiveVersion": false,
				"description":     "Demo structure",
				"components":      []map[string]any{{"name": "ID", "type": "CHAR10", "description": "Identifier"}},
			})
		case strings.HasPrefix(r.URL.Path, "/api/ide/ddic/"):
			trimmed := strings.TrimPrefix(r.URL.Path, "/api/ide/ddic/")
			parts := strings.SplitN(trimmed, "/", 2)
			objType, objName := parts[0], parts[1]
			_ = json.NewEncoder(w).Encode(map[string]any{
				"type":        objType,
				"name":        objName,
				"packageName": "SUSD",
				"hash":        strings.Repeat("b", 64),
				"tables": map[string]any{
					"DD02V": []map[string]any{{"TABNAME": objName, "TABCLASS": "TRANSP", "DDTEXT": "Clients"}},
					"DD03P": []map[string]any{{"FIELDNAME": "MANDT", "ROLLNAME": "MANDT", "DDTEXT": "Client"}},
				},
			})
		case strings.Contains(r.URL.Path, "/transports"):
			_ = json.NewEncoder(w).Encode([]map[string]any{
				{"number": "DEVK900001", "text": "Demo Transport", "status": "D", "owner": "DEVELOPER"},
			})
		case strings.Contains(r.URL.Path, "/search") || strings.Contains(r.URL.Path, "/objects"):
			// Return a large list (> 10 KiB) so context spilling can be exercised.
			items := make([]map[string]any, 0, 120)
			for i := 0; i < 120; i++ {
				items = append(items, map[string]any{
					"type":        "CLAS",
					"name":        "ZCL_DEMO_LONG_OBJECT_NAME_" + strings.Repeat("A", 4),
					"devclass":    "ZPKG_DEMO",
					"description": "Mock SAP repository object description payload for context spilling test " + strings.Repeat("x", 40),
				})
			}
			_ = json.NewEncoder(w).Encode(items)
		default:
			_ = json.NewEncoder(w).Encode(map[string]any{"ok": true})
		}
	}))
}

type simulatedHost struct {
	mu              sync.Mutex
	secrets         map[string]string
	secretSetCalls  []string
	kv              map[string]json.RawMessage
	streams         map[string][]string
	settings        map[string]json.RawMessage
	projects        []protocol.ProjectRef
	workspaces      []protocol.WorkspaceRef
	focused         *protocol.FocusedContext
	uiEvents        []protocol.UIEventParams
	openedPanels    []string
	openPanelEvents []protocol.UIOpenPanelParams
	statusBarRaw    []json.RawMessage
	statusBarEvents []protocol.UIStatusBarParams
	uiEventCh       chan protocol.UIEventParams
	statusBarCh     chan protocol.UIStatusBarParams
	openPanelCh     chan protocol.UIOpenPanelParams
}

func newSimulatedHost(worktreePath string) *simulatedHost {
	return &simulatedHost{
		secrets:     make(map[string]string),
		kv:          make(map[string]json.RawMessage),
		streams:     make(map[string][]string),
		settings:    make(map[string]json.RawMessage),
		uiEventCh:   make(chan protocol.UIEventParams, 64),
		statusBarCh: make(chan protocol.UIStatusBarParams, 64),
		openPanelCh: make(chan protocol.UIOpenPanelParams, 64),
		projects: []protocol.ProjectRef{{
			ID:            "proj-1",
			Name:          "sap-demo",
			Path:          worktreePath,
			HostId:        "local",
			DefaultBranch: "main",
		}},
		workspaces: []protocol.WorkspaceRef{{
			ID:        "ws-1",
			ProjectId: "proj-1",
			Name:      "demo-wt",
			Path:      worktreePath,
			Branch:    "main",
			HostId:    "local",
		}},
		focused: &protocol.FocusedContext{
			WorkspaceId: "ws-1",
			HostId:      "local",
		},
	}
}

func (h *simulatedHost) attachHandlers(conn *protocol.Conn) {
	conn.HandleRequest("host.secrets.protectionStatus", func(_ context.Context, _ string, _ json.RawMessage) (any, error) {
		return protocol.SecretProtectionStatus{Protected: true, Backend: "keychain"}, nil
	})
	conn.HandleRequest("host.secrets.get", func(_ context.Context, _ string, raw json.RawMessage) (any, error) {
		var p protocol.SecretGetParams
		_ = json.Unmarshal(raw, &p)
		h.mu.Lock()
		v, ok := h.secrets[p.Key]
		h.mu.Unlock()
		if !ok {
			return protocol.SecretGetResult{Value: nil}, nil
		}
		return protocol.SecretGetResult{Value: &v}, nil
	})
	conn.HandleRequest("host.secrets.set", func(_ context.Context, _ string, raw json.RawMessage) (any, error) {
		var p protocol.SecretSetParams
		_ = json.Unmarshal(raw, &p)
		h.mu.Lock()
		h.secrets[p.Key] = p.Value
		h.secretSetCalls = append(h.secretSetCalls, p.Key)
		h.mu.Unlock()
		return protocol.SecretMutationResult{OK: true}, nil
	})
	conn.HandleRequest("host.secrets.delete", func(_ context.Context, _ string, raw json.RawMessage) (any, error) {
		var p protocol.SecretDeleteParams
		_ = json.Unmarshal(raw, &p)
		h.mu.Lock()
		delete(h.secrets, p.Key)
		h.mu.Unlock()
		return protocol.SecretMutationResult{OK: true}, nil
	})
	conn.HandleRequest("host.workspace.listProjects", func(_ context.Context, _ string, _ json.RawMessage) (any, error) {
		h.mu.Lock()
		projects := append([]protocol.ProjectRef(nil), h.projects...)
		h.mu.Unlock()
		return protocol.ListProjectsResult{Projects: projects}, nil
	})
	conn.HandleRequest("host.workspace.listWorkspaces", func(_ context.Context, _ string, _ json.RawMessage) (any, error) {
		h.mu.Lock()
		workspaces := append([]protocol.WorkspaceRef(nil), h.workspaces...)
		h.mu.Unlock()
		return protocol.ListWorkspacesResult{Workspaces: workspaces}, nil
	})
	conn.HandleRequest("host.workspace.readFocusedContext", func(_ context.Context, _ string, _ json.RawMessage) (any, error) {
		h.mu.Lock()
		var focused *protocol.FocusedContext
		if h.focused != nil {
			cp := *h.focused
			focused = &cp
		}
		h.mu.Unlock()
		return focused, nil
	})
	conn.HandleRequest("host.workspace.openWorkspace", func(_ context.Context, _ string, _ json.RawMessage) (any, error) {
		return protocol.OpenWorkspaceResult{Opened: true}, nil
	})

	// Optional host.storage.* & host.settings.*
	conn.HandleRequest("host.storage.get", func(_ context.Context, _ string, raw json.RawMessage) (any, error) {
		var p protocol.StorageGetParams
		_ = json.Unmarshal(raw, &p)
		h.mu.Lock()
		v, ok := h.kv[p.Key]
		h.mu.Unlock()
		return protocol.StorageGetResult{Value: v, Found: ok}, nil
	})
	conn.HandleRequest("host.storage.set", func(_ context.Context, _ string, raw json.RawMessage) (any, error) {
		var p struct {
			Key   string          `json:"key"`
			Value json.RawMessage `json:"value"`
		}
		_ = json.Unmarshal(raw, &p)
		h.mu.Lock()
		h.kv[p.Key] = append(json.RawMessage(nil), p.Value...)
		h.mu.Unlock()
		return protocol.HostOKResult{OK: true}, nil
	})
	conn.HandleRequest("host.storage.delete", func(_ context.Context, _ string, raw json.RawMessage) (any, error) {
		var p protocol.StorageDeleteParams
		_ = json.Unmarshal(raw, &p)
		h.mu.Lock()
		_, ok := h.kv[p.Key]
		delete(h.kv, p.Key)
		h.mu.Unlock()
		return protocol.StorageDeleteResult{Deleted: ok}, nil
	})
	conn.HandleRequest("host.storage.keys", func(_ context.Context, _ string, _ json.RawMessage) (any, error) {
		h.mu.Lock()
		keys := make([]string, 0, len(h.kv))
		for k := range h.kv {
			keys = append(keys, k)
		}
		h.mu.Unlock()
		return protocol.StorageKeysResult{Keys: keys}, nil
	})
	conn.HandleRequest("host.storage.appendLine", func(_ context.Context, _ string, raw json.RawMessage) (any, error) {
		var p protocol.StorageAppendLineParams
		_ = json.Unmarshal(raw, &p)
		h.mu.Lock()
		h.streams[p.Stream] = append(h.streams[p.Stream], p.Line)
		h.mu.Unlock()
		return protocol.HostOKResult{OK: true}, nil
	})
	conn.HandleRequest("host.storage.readLines", func(_ context.Context, _ string, raw json.RawMessage) (any, error) {
		var p protocol.StorageReadLinesParams
		_ = json.Unmarshal(raw, &p)
		h.mu.Lock()
		lines := append([]string(nil), h.streams[p.Stream]...)
		h.mu.Unlock()
		return protocol.StorageReadLinesResult{Lines: lines}, nil
	})
	conn.HandleRequest("host.settings.get", func(_ context.Context, _ string, raw json.RawMessage) (any, error) {
		var p protocol.HostSettingsGetParams
		_ = json.Unmarshal(raw, &p)
		h.mu.Lock()
		v, ok := h.settings[p.Key]
		h.mu.Unlock()
		return protocol.HostSettingsGetResult{Value: v, Found: ok}, nil
	})
	conn.HandleRequest("host.settings.getAll", func(_ context.Context, _ string, _ json.RawMessage) (any, error) {
		h.mu.Lock()
		cp := make(map[string]json.RawMessage, len(h.settings))
		for k, v := range h.settings {
			cp[k] = v
		}
		h.mu.Unlock()
		return protocol.SettingsGetAllResult{Values: cp}, nil
	})
	conn.HandleRequest("host.settings.set", func(_ context.Context, _ string, raw json.RawMessage) (any, error) {
		var p struct {
			Key   string          `json:"key"`
			Value json.RawMessage `json:"value"`
		}
		_ = json.Unmarshal(raw, &p)
		h.mu.Lock()
		h.settings[p.Key] = append(json.RawMessage(nil), p.Value...)
		h.mu.Unlock()
		return protocol.HostOKResult{OK: true}, nil
	})

	conn.HandleNotification("ui.event", func(_ context.Context, _ string, raw json.RawMessage) {
		var p protocol.UIEventParams
		_ = json.Unmarshal(raw, &p)
		h.mu.Lock()
		h.uiEvents = append(h.uiEvents, p)
		h.mu.Unlock()
		select {
		case h.uiEventCh <- p:
		default:
		}
	})
	conn.HandleNotification("ui.openPanel", func(_ context.Context, _ string, raw json.RawMessage) {
		var p protocol.UIOpenPanelParams
		_ = json.Unmarshal(raw, &p)
		h.mu.Lock()
		h.openedPanels = append(h.openedPanels, p.Panel)
		h.openPanelEvents = append(h.openPanelEvents, p)
		h.mu.Unlock()
		select {
		case h.openPanelCh <- p:
		default:
		}
	})
	conn.HandleNotification("ui.statusBar", func(_ context.Context, _ string, raw json.RawMessage) {
		var p protocol.UIStatusBarParams
		_ = json.Unmarshal(raw, &p)
		h.mu.Lock()
		h.statusBarRaw = append(h.statusBarRaw, append(json.RawMessage(nil), raw...))
		h.statusBarEvents = append(h.statusBarEvents, p)
		h.mu.Unlock()
		select {
		case h.statusBarCh <- p:
		default:
		}
	})
}

func startPipeSession(t *testing.T, host *simulatedHost) (*protocol.Conn, *Engine, func()) {
	t.Helper()
	hostToEngineR, hostToEngineW := io.Pipe()
	engineToHostR, engineToHostW := io.Pipe()

	engineConn := protocol.NewConn(hostToEngineR, engineToHostW, protocol.WithIDPrefix("g-"))
	hostConn := protocol.NewConn(engineToHostR, hostToEngineW, protocol.WithIDPrefix("h-"))
	host.attachHandlers(hostConn)

	eng := NewUnstarted(Options{})
	ctx, cancel := context.WithCancel(context.Background())

	engineDone := make(chan error, 1)
	go func() {
		engineDone <- eng.ServeConn(ctx, engineConn)
	}()
	hostDone := make(chan error, 1)
	go func() {
		hostDone <- hostConn.Serve(ctx)
	}()

	cleanup := func() {
		cancel()
		_ = hostToEngineW.Close()
		_ = engineToHostW.Close()
		_ = hostConn.Close()
		_ = engineConn.Close()
		<-engineDone
		<-hostDone
		_ = eng.Close()
	}
	return hostConn, eng, cleanup
}

func callRPC(t *testing.T, hostConn *protocol.Conn, method string, params any, caller *protocol.RpcCaller) protocol.RpcCallResult {
	t.Helper()
	raw, err := json.Marshal(params)
	if err != nil {
		t.Fatal(err)
	}
	var res protocol.RpcCallResult
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := hostConn.Call(ctx, "rpc.call", protocol.RpcCallParams{
		Method: method,
		Params: raw,
		Caller: caller,
	}, &res); err != nil {
		t.Fatalf("rpc.call %s transport error: %v", method, err)
	}
	return res
}

func TestManifestCompleteness(t *testing.T) {
	t.Parallel()
	stateDir := t.TempDir()
	eng, err := New(Options{StateDir: stateDir, HostName: "TestHost", KVStore: openTestMemorySQLite(t)})
	if err != nil {
		t.Fatalf("New failed: %v", err)
	}
	defer eng.Close()

	manifest := protocol.DefaultRPCManifest()
	if len(manifest) != 102 {
		t.Fatalf("expected 102 manifest entries, got %d", len(manifest))
	}

	registered := eng.RegisteredRPCMethods()
	regSet := make(map[string]struct{}, len(registered))
	for _, m := range registered {
		regSet[m] = struct{}{}
	}

	var missing []string
	for _, entry := range manifest {
		if _, ok := regSet[entry.Method]; !ok {
			missing = append(missing, entry.Method)
		}
	}
	if len(missing) > 0 {
		t.Fatalf("missing %d RPC handlers: %v", len(missing), missing)
	}
	if len(registered) != len(manifest) {
		t.Fatalf("registered handler count %d != manifest count %d", len(registered), len(manifest))
	}

	mcpTools := agentmcp.AllToolDescriptors()
	if len(mcpTools) != 28 {
		t.Fatalf("expected 28 agent MCP tools, got %d", len(mcpTools))
	}

	sapTools := sap.ToolCatalog()
	if len(sapTools) != 56 {
		t.Fatalf("expected 56 in-memory SAP tools, got %d", len(sapTools))
	}
}

func TestEndToEndT3CodeHostProtocol(t *testing.T) {
	t.Parallel()
	worktreeDir := initTempGitWorktree(t)
	stateDir := t.TempDir()
	mockSAP := startMockSAPServer(t, 0)
	defer mockSAP.Close()

	host := newSimulatedHost(worktreeDir)
	hostConn, _, cleanup := startPipeSession(t, host)
	defer cleanup()

	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	// 1. Initialize
	var initRes protocol.InitializeResult
	if err := hostConn.Call(ctx, "initialize", protocol.InitializeParams{
		ProtocolVersion: protocol.ProtocolVersion,
		HostName:        "T3Code",
		StateDir:        stateDir,
		Capabilities: protocol.HostCapabilities{
			HostStorage:      false,
			HostSettings:     false,
			FocusViaCaller:   true,
			OpenPanel:        true,
			StatusBar:        true,
			RegisterCommands: false,
		},
		Config: protocol.CorePathsConfig{
			ContextSpillThresholdBytes: 1024, // low threshold to test spilling
		},
	}, &initRes); err != nil {
		t.Fatalf("initialize failed: %v", err)
	}
	if initRes.ProtocolVersion != "1.0" || initRes.CoreVersion != CoreVersion {
		t.Fatalf("unexpected init versions: %+v", initRes)
	}
	if len(initRes.RpcManifest) != 102 {
		t.Fatalf("expected 102 RPCs, got %d", len(initRes.RpcManifest))
	}
	if len(initRes.McpTools) != 28 {
		t.Fatalf("expected 28 MCP tools, got %d", len(initRes.McpTools))
	}
	if len(initRes.Commands) != 0 {
		t.Fatalf("expected no commands when RegisterCommands=false, got %v", initRes.Commands)
	}

	caller := &protocol.RpcCaller{Surface: "panel", ContributionId: "sap", WorkspaceId: "ws-1", ThreadId: "thread-1"}

	// 2. sap.settings
	settingsRes := callRPC(t, hostConn, "sap.settings", map[string]any{}, caller)
	if !settingsRes.OK {
		t.Fatalf("sap.settings failed: %+v", settingsRes)
	}

	// 3. sap.settingsCatalog (loopback mock SAP)
	catRes := callRPC(t, hostConn, "sap.settingsCatalog", map[string]any{"baseUrl": mockSAP.URL, "refresh": true}, caller)
	if !catRes.OK {
		t.Fatalf("sap.settingsCatalog failed: %+v", catRes)
	}

	// 4. sap.settingsSaveProfile (triggers host.secrets.set callback + verifies against mock SAP!)
	saveRes := callRPC(t, hostConn, "sap.settingsSaveProfile", map[string]any{
		"revision": 0,
		"verify":   true,
		"profile": map[string]any{
			"label":       "DEV 100",
			"system":      "DEV",
			"client":      "100",
			"baseUrl":     mockSAP.URL,
			"credentials": map[string]any{"user": "DEVELOPER", "password": "secret-password"},
		},
	}, caller)
	if !saveRes.OK {
		t.Fatalf("sap.settingsSaveProfile failed: %+v", saveRes)
	}
	host.mu.Lock()
	secretCount := len(host.secretSetCalls)
	host.mu.Unlock()
	if secretCount == 0 {
		t.Fatalf("expected host.secrets.set callback to be invoked")
	}

	// Extract saved profile ID
	saveBytes, _ := json.Marshal(saveRes.Data)
	var snap SettingsSnapshot
	_ = json.Unmarshal(saveBytes, &snap)
	if len(snap.Profiles) != 1 {
		t.Fatalf("expected 1 saved profile, got %d", len(snap.Profiles))
	}
	profileID := snap.Profiles[0].ID

	// 5. sap.transportOptions (unbound profileId mode)
	trOptRes := callRPC(t, hostConn, "sap.transportOptions", map[string]any{"profileId": profileID, "status": "D"}, caller)
	if !trOptRes.OK {
		t.Fatalf("sap.transportOptions (unbound) failed: %+v", trOptRes)
	}

	// 6. sap.attach
	attachRes := callRPC(t, hostConn, "sap.attach", map[string]any{
		"workspaceId": "ws-1",
		"profileId":   profileID,
	}, caller)
	if !attachRes.OK {
		t.Fatalf("sap.attach failed: %+v", attachRes)
	}

	// 7. sap.context
	ctxRes := callRPC(t, hostConn, "sap.context", map[string]any{"workspaceId": "ws-1"}, caller)
	if !ctxRes.OK {
		t.Fatalf("sap.context failed: %+v", ctxRes)
	}
	ctxMap, _ := ctxRes.Data.(map[string]any)
	if ctxMap["workspaceId"] != "ws-1" {
		t.Fatalf("expected workspaceId=ws-1 in sap.context, got %+v", ctxMap)
	}
	if _, hasWorkspace := ctxMap["workspace"]; hasWorkspace {
		t.Fatalf("sap.context must not include legacy workspace key, got %+v", ctxMap)
	}
	if _, hasBound := ctxMap["bound"]; hasBound {
		t.Fatalf("sap.context must not include non-JS bound key, got %+v", ctxMap)
	}
	profileMap, _ := ctxMap["profile"].(map[string]any)
	if profileMap["id"] != profileID || profileMap["system"] != "DEV" || profileMap["client"] != "100" {
		t.Fatalf("expected bound profile in sap.context, got %+v", ctxMap)
	}

	// 8. sap.bindings.summary
	bindRes := callRPC(t, hostConn, "sap.bindings.summary", map[string]any{}, caller)
	if !bindRes.OK {
		t.Fatalf("sap.bindings.summary failed: %+v", bindRes)
	}

	// 9. sap.local.format on real temp Git worktree
	fmtRes := callRPC(t, hostConn, "sap.local.format", map[string]any{
		"workspaceId": "ws-1",
		"paths":       []string{"zcl_demo.clas.abap"},
		"write":       true,
		"includeDiff": true,
	}, caller)
	if !fmtRes.OK {
		t.Fatalf("sap.local.format failed: %+v", fmtRes)
	}

	// 12. mcp.request: initialize, tools/list (read-only & full), tools/call (sap_task_context, sap_format, sap_search spill)
	sendMCP := func(roleProfile string, msg map[string]any) map[string]any {
		rawMsg, _ := json.Marshal(msg)
		var out protocol.McpRequestResult
		if err := hostConn.Call(ctx, "mcp.request", protocol.McpRequestParams{
			Identity: protocol.McpIdentity{
				WorktreeRoot: worktreeDir,
				ThreadId:     "thread-1",
				RoleProfile:  roleProfile,
			},
			Message: rawMsg,
		}, &out); err != nil {
			t.Fatalf("mcp.request failed: %v", err)
		}
		var resp map[string]any
		if err := json.Unmarshal(out.Response, &resp); err != nil {
			t.Fatalf("unmarshal mcp response: %v (%s)", err, string(out.Response))
		}
		return resp
	}

	mcpInit := sendMCP("", map[string]any{"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": map[string]any{"protocolVersion": "2025-06-18"}})
	if mcpInit["error"] != nil {
		t.Fatalf("mcp initialize error: %+v", mcpInit)
	}

	roList := sendMCP("read-only", map[string]any{"jsonrpc": "2.0", "id": 2, "method": "tools/list"})
	roTools := roList["result"].(map[string]any)["tools"].([]any)
	fullList := sendMCP("full", map[string]any{"jsonrpc": "2.0", "id": 3, "method": "tools/list"})
	fullTools := fullList["result"].(map[string]any)["tools"].([]any)
	if len(fullTools) != 28 {
		t.Fatalf("expected 28 tools in full profile, got %d", len(fullTools))
	}
	if len(roTools) >= len(fullTools) || len(roTools) == 0 {
		t.Fatalf("expected read-only tool count (%d) to be strictly less than full (%d)", len(roTools), len(fullTools))
	}

	tcResp := sendMCP("full", map[string]any{
		"jsonrpc": "2.0", "id": 4, "method": "tools/call",
		"params": map[string]any{"name": "sap_task_context", "arguments": map[string]any{}},
	})
	if tcResp["error"] != nil || tcResp["result"].(map[string]any)["isError"] == true {
		t.Fatalf("sap_task_context failed: %+v", tcResp)
	}

	fmtMCP := sendMCP("full", map[string]any{
		"jsonrpc": "2.0", "id": 5, "method": "tools/call",
		"params": map[string]any{
			"name":      "sap_format",
			"arguments": map[string]any{"paths": []string{"zcl_demo.clas.abap"}, "write": false},
		},
	})
	if fmtMCP["error"] != nil || fmtMCP["result"].(map[string]any)["isError"] == true {
		t.Fatalf("sap_format MCP failed: %+v", fmtMCP)
	}

	// Trigger context spilling via sap_search returning > 1024 bytes
	searchMCP := sendMCP("full", map[string]any{
		"jsonrpc": "2.0", "id": 6, "method": "tools/call",
		"params": map[string]any{
			"name":      "sap_search",
			"arguments": map[string]any{"query": "ZCL_DEMO*"},
		},
	})
	if searchMCP["error"] != nil || searchMCP["result"].(map[string]any)["isError"] == true {
		t.Fatalf("sap_search MCP failed: %+v", searchMCP)
	}
	spillDir := filepath.Join(worktreeDir, ".sap-ade", "context")
	spillEntries, err := os.ReadDir(spillDir)
	if err != nil || len(spillEntries) == 0 {
		t.Fatalf("expected context spill file in %s, err=%v count=%d", spillDir, err, len(spillEntries))
	}

	// 13. sap.audit.list & audit.query
	auditRPC := callRPC(t, hostConn, "sap.audit.list", map[string]any{"workspaceId": "ws-1"}, caller)
	if !auditRPC.OK {
		t.Fatalf("sap.audit.list failed: %+v", auditRPC)
	}
	var auditRes protocol.AuditQueryResult
	if err := hostConn.Call(ctx, "audit.query", protocol.AuditQuery{WorkspaceId: "ws-1"}, &auditRes); err != nil {
		t.Fatalf("audit.query failed: %v", err)
	}
	if auditRes.Total < 2 {
		t.Fatalf("expected at least 2 audit events recorded from MCP calls, got %d", auditRes.Total)
	}

	// 14. workspace.removed notification
	if err := hostConn.Notify("workspace.removed", protocol.WorkspaceRemovedParams{WorkspaceId: "ws-1"}); err != nil {
		t.Fatalf("notify workspace.removed failed: %v", err)
	}

	// 15. shutdown
	var shutRes protocol.ShutdownResult
	if err := hostConn.Call(ctx, "shutdown", map[string]any{}, &shutRes); err != nil {
		t.Fatalf("shutdown failed: %v", err)
	}
	if !shutRes.OK {
		t.Fatalf("expected shutdown ok=true")
	}
}

func TestCancelInFlightRequest(t *testing.T) {
	t.Parallel()
	worktreeDir := initTempGitWorktree(t)
	stateDir := t.TempDir()
	slowSAP := startMockSAPServer(t, 3*time.Second)
	defer slowSAP.Close()

	host := newSimulatedHost(worktreeDir)
	hostConn, _, cleanup := startPipeSession(t, host)
	defer cleanup()

	initCtx, cancelInit := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancelInit()
	var initRes protocol.InitializeResult
	if err := hostConn.Call(initCtx, "initialize", protocol.InitializeParams{
		ProtocolVersion: protocol.ProtocolVersion,
		HostName:        "T3Code",
		StateDir:        stateDir,
	}, &initRes); err != nil {
		t.Fatalf("initialize failed: %v", err)
	}

	reqCtx, cancelReq := context.WithTimeout(context.Background(), 150*time.Millisecond)
	defer cancelReq()
	rawParams, _ := json.Marshal(map[string]any{"baseUrl": slowSAP.URL, "refresh": true})
	var res protocol.RpcCallResult
	err := hostConn.Call(reqCtx, "rpc.call", protocol.RpcCallParams{
		Method: "sap.settingsCatalog",
		Params: rawParams,
	}, &res)
	if err == nil {
		t.Fatalf("expected cancelled request error, got result: %+v", res)
	}
}

func TestNewStandalone(t *testing.T) {
	t.Parallel()
	worktreeDir := initTempGitWorktree(t)
	stateDir := t.TempDir()

	eng, err := NewStandalone(context.Background(), worktreeDir, stateDir, "read-only")
	if err != nil {
		t.Fatalf("NewStandalone failed: %v", err)
	}
	defer eng.Close()

	rawList, err := eng.MCPDispatcher().HandleRequest(
		context.Background(),
		protocol.McpIdentity{WorktreeRoot: worktreeDir},
		json.RawMessage(`{"jsonrpc":"2.0","id":1,"method":"tools/list"}`),
	)
	if err != nil {
		t.Fatalf("standalone tools/list failed: %v", err)
	}
	if !strings.Contains(string(rawList), "sap_task_context") || strings.Contains(string(rawList), "sap_request_approval") {
		t.Fatalf("unexpected read-only standalone tools/list: %s", string(rawList))
	}

	rawCall, err := eng.MCPDispatcher().HandleRequest(
		context.Background(),
		protocol.McpIdentity{WorktreeRoot: worktreeDir},
		json.RawMessage(`{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"sap_task_context","arguments":{}}}`),
	)
	if err != nil {
		t.Fatalf("standalone sap_task_context failed: %v", err)
	}
	if !strings.Contains(string(rawCall), `"bound":false`) {
		t.Fatalf("expected unbound task context in standalone mode, got: %s", string(rawCall))
	}
}

func TestInitializeDoesNotBlockOnReverseWorkspaceRPC(t *testing.T) {
	t.Parallel()
	stateDir := t.TempDir()
	host := newSimulatedHost(t.TempDir())

	hostToEngineR, hostToEngineW := io.Pipe()
	engineToHostR, engineToHostW := io.Pipe()

	engineConn := protocol.NewConn(hostToEngineR, engineToHostW, protocol.WithIDPrefix("g-"))
	hostConn := protocol.NewConn(engineToHostR, hostToEngineW, protocol.WithIDPrefix("h-"))
	host.attachHandlers(hostConn)

	// Override host.workspace.listWorkspaces to block until initialize has returned (or ctx cancels),
	// proving that initialize does not synchronously block on reverse host RPCs during startup recovery.
	initReturned := make(chan struct{})
	listCalled := make(chan struct{}, 1)
	hostConn.HandleRequest("host.workspace.listWorkspaces", func(ctx context.Context, _ string, _ json.RawMessage) (any, error) {
		select {
		case listCalled <- struct{}{}:
		default:
		}
		select {
		case <-initReturned:
			host.mu.Lock()
			workspaces := append([]protocol.WorkspaceRef(nil), host.workspaces...)
			host.mu.Unlock()
			return protocol.ListWorkspacesResult{Workspaces: workspaces}, nil
		case <-ctx.Done():
			return nil, ctx.Err()
		}
	})

	eng := NewUnstarted(Options{})
	serveCtx, cancelServe := context.WithCancel(context.Background())

	engineDone := make(chan error, 1)
	go func() {
		engineDone <- eng.ServeConn(serveCtx, engineConn)
	}()
	hostDone := make(chan error, 1)
	go func() {
		hostDone <- hostConn.Serve(serveCtx)
	}()

	defer func() {
		cancelServe()
		_ = hostToEngineW.Close()
		_ = engineToHostW.Close()
		_ = hostConn.Close()
		_ = engineConn.Close()
		<-engineDone
		<-hostDone
		_ = eng.Close()
	}()

	initCtx, cancelInit := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancelInit()

	var initRes protocol.InitializeResult
	if err := hostConn.Call(initCtx, "initialize", protocol.InitializeParams{
		ProtocolVersion: protocol.ProtocolVersion,
		HostName:        "T3Code",
		StateDir:        stateDir,
		Capabilities: protocol.HostCapabilities{
			HostStorage:  false,
			HostSettings: false,
		},
	}, &initRes); err != nil {
		t.Fatalf("initialize blocked on reverse workspace RPC: %v", err)
	}
	close(initReturned)

	// Verify background startup recovery still runs and reaches host.workspace.listWorkspaces.
	select {
	case <-listCalled:
	case <-time.After(3 * time.Second):
		t.Fatal("expected background startup recovery to invoke host.workspace.listWorkspaces")
	}
}
