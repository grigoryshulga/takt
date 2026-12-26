package protocol

import (
	"context"
	"encoding/json"
	"errors"
)

type (
	SecretStore interface {
		ProtectionStatus(ctx context.Context) (SecretProtectionStatus, error)
		Get(ctx context.Context, key string) (string, bool, error)
		Set(ctx context.Context, key, value string) error
		Delete(ctx context.Context, key string) error
	}
	WorkspaceProvider interface {
		ListProjects(ctx context.Context) (ListProjectsResult, error)
		ListWorkspaces(ctx context.Context) (ListWorkspacesResult, error)
		ReadFocusedContext(ctx context.Context) (*FocusedContext, error)
		CreateWorktree(ctx context.Context, params CreateWorktreeParams) (CreateWorktreeResult, error)
		OpenWorkspace(ctx context.Context, workspaceID string) (bool, error)
	}
	Notifier interface {
		UIEvent(topic string, payload map[string]any) error
		UINotify(params UINotifyParams) error
		UIStatusBar(items []StatusBarItemUpdate) error
		UIOpenPanel(panel string) error
		OpenLocalFile(params OpenLocalFileParams) error
		OpenSapView(params OpenSapViewParams) error
		Log(level, message string, meta map[string]any) error
	}
	ScopedPanelNotifier interface {
		UIOpenPanelScoped(params UIOpenPanelParams) error
	}
	HostStorage interface {
		Get(ctx context.Context, key string) (json.RawMessage, bool, error)
		Set(ctx context.Context, key string, value any) error
		Delete(ctx context.Context, key string) (bool, error)
		Keys(ctx context.Context) ([]string, error)
		AppendLine(ctx context.Context, stream, line string) error
		ReadLines(ctx context.Context, stream string, maxLines int) ([]string, error)
	}
	HostSettings interface {
		Get(ctx context.Context, key string) (json.RawMessage, bool, error)
		GetAll(ctx context.Context) (map[string]json.RawMessage, error)
		Set(ctx context.Context, key string, value any) error
	}
)

var emptyObj = map[string]any{}

func rpcCall[T any](ctx context.Context, c *Conn, method string, params any) (T, error) {
	var res T
	err := c.Call(ctx, method, params, &res)
	return res, err
}

func secretMutate(ctx context.Context, c *Conn, method string, params any) error {
	res, err := rpcCall[SecretMutationResult](ctx, c, method, params)
	if err != nil {
		return err
	}
	if !res.OK {
		if res.Error != "" {
			return errors.New(res.Error)
		}
		return errors.New(method + " failed")
	}
	return nil
}

type (
	RemoteSecrets   struct{ conn *Conn }
	RemoteWorkspace struct{ conn *Conn }
	RemoteNotifier  struct{ conn *Conn }
	RemoteStorage   struct{ conn *Conn }
	RemoteSettings  struct{ conn *Conn }
)

func NewRemoteSecrets(conn *Conn) *RemoteSecrets     { return &RemoteSecrets{conn: conn} }
func NewRemoteWorkspace(conn *Conn) *RemoteWorkspace { return &RemoteWorkspace{conn: conn} }
func NewRemoteNotifier(conn *Conn) *RemoteNotifier   { return &RemoteNotifier{conn: conn} }
func NewRemoteStorage(conn *Conn) *RemoteStorage     { return &RemoteStorage{conn: conn} }
func NewRemoteSettings(conn *Conn) *RemoteSettings   { return &RemoteSettings{conn: conn} }

func (r *RemoteSecrets) ProtectionStatus(ctx context.Context) (SecretProtectionStatus, error) {
	return rpcCall[SecretProtectionStatus](ctx, r.conn, "host.secrets.protectionStatus", emptyObj)
}
func (r *RemoteSecrets) Get(ctx context.Context, key string) (string, bool, error) {
	res, err := rpcCall[SecretGetResult](ctx, r.conn, "host.secrets.get", SecretGetParams{Key: key})
	if err != nil || res.Value == nil {
		return "", false, err
	}
	return *res.Value, true, nil
}
func (r *RemoteSecrets) Set(ctx context.Context, key, value string) error {
	return secretMutate(ctx, r.conn, "host.secrets.set", SecretSetParams{Key: key, Value: value})
}
func (r *RemoteSecrets) Delete(ctx context.Context, key string) error {
	return secretMutate(ctx, r.conn, "host.secrets.delete", SecretDeleteParams{Key: key})
}

func (r *RemoteWorkspace) ListProjects(ctx context.Context) (ListProjectsResult, error) {
	return rpcCall[ListProjectsResult](ctx, r.conn, "host.workspace.listProjects", emptyObj)
}
func (r *RemoteWorkspace) ListWorkspaces(ctx context.Context) (ListWorkspacesResult, error) {
	return rpcCall[ListWorkspacesResult](ctx, r.conn, "host.workspace.listWorkspaces", emptyObj)
}
func (r *RemoteWorkspace) ReadFocusedContext(ctx context.Context) (*FocusedContext, error) {
	raw, err := rpcCall[json.RawMessage](ctx, r.conn, "host.workspace.readFocusedContext", emptyObj)
	if err != nil || len(raw) == 0 || string(raw) == "null" {
		return nil, err
	}
	var res FocusedContext
	if err := json.Unmarshal(raw, &res); err != nil {
		return nil, err
	}
	return &res, nil
}
func (r *RemoteWorkspace) CreateWorktree(ctx context.Context, params CreateWorktreeParams) (CreateWorktreeResult, error) {
	return rpcCall[CreateWorktreeResult](ctx, r.conn, "host.workspace.createWorktree", params)
}
func (r *RemoteWorkspace) OpenWorkspace(ctx context.Context, workspaceID string) (bool, error) {
	res, err := rpcCall[OpenWorkspaceResult](ctx, r.conn, "host.workspace.openWorkspace", OpenWorkspaceParams{WorkspaceId: workspaceID})
	return res.Opened, err
}

func (r *RemoteNotifier) UIEvent(topic string, payload map[string]any) error {
	if payload == nil {
		payload = emptyObj
	}
	return r.conn.Notify("ui.event", UIEventParams{Topic: topic, Payload: payload})
}
func (r *RemoteNotifier) UINotify(params UINotifyParams) error {
	return r.conn.Notify("ui.notify", params)
}
func (r *RemoteNotifier) UIStatusBar(items []StatusBarItemUpdate) error {
	return r.conn.Notify("ui.statusBar", UIStatusBarParams{Items: items})
}
func (r *RemoteNotifier) UIOpenPanel(panel string) error {
	return r.UIOpenPanelScoped(UIOpenPanelParams{Panel: panel})
}
func (r *RemoteNotifier) UIOpenPanelScoped(params UIOpenPanelParams) error {
	return r.conn.Notify("ui.openPanel", params)
}
func (r *RemoteNotifier) OpenLocalFile(params OpenLocalFileParams) error {
	return r.conn.Notify("editor.openLocalFile", params)
}
func (r *RemoteNotifier) OpenSapView(params OpenSapViewParams) error {
	return r.conn.Notify("editor.openSapView", params)
}
func (r *RemoteNotifier) Log(level, message string, meta map[string]any) error {
	return r.conn.Notify("host.log", HostLogParams{Level: level, Message: message, Meta: meta})
}

func (r *RemoteStorage) Get(ctx context.Context, key string) (json.RawMessage, bool, error) {
	res, err := rpcCall[StorageGetResult](ctx, r.conn, "host.storage.get", StorageGetParams{Key: key})
	return res.Value, res.Found, err
}
func (r *RemoteStorage) Set(ctx context.Context, key string, value any) error {
	_, err := rpcCall[HostOKResult](ctx, r.conn, "host.storage.set", StorageSetParams{Key: key, Value: value})
	return err
}
func (r *RemoteStorage) Delete(ctx context.Context, key string) (bool, error) {
	res, err := rpcCall[StorageDeleteResult](ctx, r.conn, "host.storage.delete", StorageDeleteParams{Key: key})
	return res.Deleted, err
}
func (r *RemoteStorage) Keys(ctx context.Context) ([]string, error) {
	res, err := rpcCall[StorageKeysResult](ctx, r.conn, "host.storage.keys", emptyObj)
	return res.Keys, err
}
func (r *RemoteStorage) AppendLine(ctx context.Context, stream, line string) error {
	_, err := rpcCall[HostOKResult](ctx, r.conn, "host.storage.appendLine", StorageAppendLineParams{Stream: stream, Line: line})
	return err
}
func (r *RemoteStorage) ReadLines(ctx context.Context, stream string, maxLines int) ([]string, error) {
	res, err := rpcCall[StorageReadLinesResult](ctx, r.conn, "host.storage.readLines", StorageReadLinesParams{Stream: stream, MaxLines: maxLines})
	return res.Lines, err
}

func (r *RemoteSettings) Get(ctx context.Context, key string) (json.RawMessage, bool, error) {
	res, err := rpcCall[HostSettingsGetResult](ctx, r.conn, "host.settings.get", HostSettingsGetParams{Key: key})
	return res.Value, res.Found, err
}
func (r *RemoteSettings) GetAll(ctx context.Context) (map[string]json.RawMessage, error) {
	res, err := rpcCall[SettingsGetAllResult](ctx, r.conn, "host.settings.getAll", emptyObj)
	return res.Values, err
}
func (r *RemoteSettings) Set(ctx context.Context, key string, value any) error {
	_, err := rpcCall[HostOKResult](ctx, r.conn, "host.settings.set", SettingsSetParams{Key: key, Value: value})
	return err
}
