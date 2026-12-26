package engine

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/store"
)

type settingsPort interface {
	Get(ctx context.Context, key string) (json.RawMessage, bool, error)
	GetAll(ctx context.Context) (map[string]json.RawMessage, error)
	Set(ctx context.Context, key string, value any) error
}

type hostStorageAdapter struct{ host protocol.HostStorage }

func newHostStorageAdapter(host protocol.HostStorage) store.KVStore {
	return &hostStorageAdapter{host: host}
}
func (a *hostStorageAdapter) Get(ctx context.Context, key string) (json.RawMessage, bool, error) {
	return a.host.Get(ctx, key)
}
func (a *hostStorageAdapter) Delete(ctx context.Context, key string) (bool, error) {
	return a.host.Delete(ctx, key)
}
func (a *hostStorageAdapter) Keys(ctx context.Context) ([]string, error) { return a.host.Keys(ctx) }
func (a *hostStorageAdapter) Close() error                               { return nil }
func (a *hostStorageAdapter) Set(ctx context.Context, key string, value json.RawMessage) error {
	var parsed any
	if len(value) > 0 && json.Unmarshal(value, &parsed) != nil {
		parsed = value
	}
	return a.host.Set(ctx, key, parsed)
}
func mapAppendLineErr(err error) error {
	var rpcErr *protocol.RPCError
	if err != nil && errors.As(err, &rpcErr) && rpcErr.Code == protocol.CodeMethodNotFound {
		return store.ErrAppendLineUnsupported
	}
	return err
}
func (a *hostStorageAdapter) AppendLine(ctx context.Context, stream, line string) error {
	return mapAppendLineErr(a.host.AppendLine(ctx, stream, line))
}
func (a *hostStorageAdapter) ReadLines(ctx context.Context, stream string, maxLines int) ([]string, error) {
	lines, err := a.host.ReadLines(ctx, stream, maxLines)
	if err := mapAppendLineErr(err); err != nil {
		return nil, err
	}
	return lines, nil
}

type noopNotifier struct{}

func (noopNotifier) UIEvent(string, map[string]any) error               { return nil }
func (noopNotifier) UINotify(protocol.UINotifyParams) error             { return nil }
func (noopNotifier) UIStatusBar([]protocol.StatusBarItemUpdate) error   { return nil }
func (noopNotifier) UIOpenPanel(string) error                           { return nil }
func (noopNotifier) UIOpenPanelScoped(protocol.UIOpenPanelParams) error { return nil }
func (noopNotifier) OpenLocalFile(protocol.OpenLocalFileParams) error   { return nil }
func (noopNotifier) OpenSapView(protocol.OpenSapViewParams) error       { return nil }
func (noopNotifier) Log(string, string, map[string]any) error           { return nil }

type fileSecretStore struct {
	mu   sync.Mutex
	path string
}

func newFileSecretStore(stateDir string) *fileSecretStore {
	return &fileSecretStore{path: filepath.Join(stateDir, "secrets.json")}
}
func (s *fileSecretStore) ProtectionStatus(_ context.Context) (protocol.SecretProtectionStatus, error) {
	return protocol.SecretProtectionStatus{Protected: true, Backend: "file-0600", Detail: "standalone local 0600 secret store"}, nil
}
func (s *fileSecretStore) loadLocked() (map[string]string, error) {
	data, err := os.ReadFile(s.path)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) {
			return map[string]string{}, nil
		}
		return nil, err
	}
	var m map[string]string
	if json.Unmarshal(data, &m) != nil || m == nil {
		return map[string]string{}, nil
	}
	return m, nil
}
func (s *fileSecretStore) mutate(fn func(map[string]string)) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	m, err := s.loadLocked()
	if err != nil {
		return err
	}
	fn(m)
	if err := os.MkdirAll(filepath.Dir(s.path), 0o700); err != nil {
		return err
	}
	b, err := json.Marshal(m)
	if err != nil {
		return err
	}
	return os.WriteFile(s.path, b, 0o600)
}
func (s *fileSecretStore) Get(_ context.Context, key string) (string, bool, error) {
	if envVal, ok := os.LookupEnv("SAP_ADE_SECRET_" + strings.ToUpper(strings.ReplaceAll(key, "-", "_"))); ok {
		return envVal, true, nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	m, err := s.loadLocked()
	if err != nil {
		return "", false, err
	}
	val, ok := m[key]
	return val, ok, nil
}
func (s *fileSecretStore) Set(_ context.Context, key, value string) error {
	return s.mutate(func(m map[string]string) { m[key] = value })
}
func (s *fileSecretStore) Delete(_ context.Context, key string) error {
	return s.mutate(func(m map[string]string) { delete(m, key) })
}

type standaloneWorkspaceProvider struct{ worktreeID, worktreeRoot, name string }

func newStandaloneWorkspaceProvider(worktreeRoot string) *standaloneWorkspaceProvider {
	abs := worktreeRoot
	if resolved, err := filepath.Abs(worktreeRoot); err == nil {
		abs = resolved
	}
	if real, err := filepath.EvalSymlinks(abs); err == nil {
		abs = real
	}
	name := filepath.Base(abs)
	if name == "" || name == "." || name == string(filepath.Separator) {
		name = "workspace"
	}
	return &standaloneWorkspaceProvider{worktreeID: "standalone:" + abs, worktreeRoot: abs, name: name}
}
func (p *standaloneWorkspaceProvider) ListProjects(_ context.Context) (protocol.ListProjectsResult, error) {
	return protocol.ListProjectsResult{Projects: []protocol.ProjectRef{{ID: "standalone-project", Name: p.name, Path: p.worktreeRoot, HostId: "local"}}}, nil
}
func (p *standaloneWorkspaceProvider) ListWorkspaces(_ context.Context) (protocol.ListWorkspacesResult, error) {
	if strings.TrimSpace(p.worktreeRoot) == "" {
		return protocol.ListWorkspacesResult{Workspaces: []protocol.WorkspaceRef{}}, nil
	}
	return protocol.ListWorkspacesResult{Workspaces: []protocol.WorkspaceRef{{ID: p.worktreeID, ProjectId: "standalone-project", Name: p.name, Path: p.worktreeRoot, HostId: "local"}}}, nil
}
func (p *standaloneWorkspaceProvider) ReadFocusedContext(_ context.Context) (*protocol.FocusedContext, error) {
	if strings.TrimSpace(p.worktreeRoot) == "" {
		return nil, nil
	}
	return &protocol.FocusedContext{WorkspaceId: p.worktreeID, HostId: "local"}, nil
}
func (p *standaloneWorkspaceProvider) CreateWorktree(_ context.Context, _ protocol.CreateWorktreeParams) (protocol.CreateWorktreeResult, error) {
	return protocol.CreateWorktreeResult{}, errors.New("creating worktrees is not supported in standalone MCP mode")
}
func (p *standaloneWorkspaceProvider) OpenWorkspace(_ context.Context, _ string) (bool, error) {
	return false, nil
}
