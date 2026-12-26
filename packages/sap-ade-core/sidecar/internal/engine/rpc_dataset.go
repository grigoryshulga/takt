package engine

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"sap-ade-sidecar/internal/dataengine"
	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/store"
)

type DatasetMetaParams struct {
	WorkspaceID   string `json:"workspaceId,omitempty"`
	WorkspaceRoot string `json:"workspaceRoot,omitempty"`
	DatasetID     string `json:"datasetId"`
}

type DatasetPageParams struct {
	WorkspaceID   string                `json:"workspaceId,omitempty"`
	WorkspaceRoot string                `json:"workspaceRoot,omitempty"`
	DatasetID     string                `json:"datasetId"`
	Offset        int                   `json:"offset,omitempty"`
	Limit         int                   `json:"limit,omitempty"`
	SortBy        string                `json:"sortBy,omitempty"`
	SortDir       string                `json:"sortDir,omitempty"`
	Filters       []dataengine.UIFilter `json:"filters,omitempty"`
	Search        string                `json:"search,omitempty"`
}

type DatasetAggregateParams struct {
	WorkspaceID   string                       `json:"workspaceId,omitempty"`
	WorkspaceRoot string                       `json:"workspaceRoot,omitempty"`
	DatasetID     string                       `json:"datasetId"`
	GroupBy       []string                     `json:"groupBy,omitempty"`
	Metrics       []dataengine.AggregateMetric `json:"metrics"`
	Filters       []dataengine.UIFilter        `json:"filters,omitempty"`
	Search        string                       `json:"search,omitempty"`
	SortBy        string                       `json:"sortBy,omitempty"`
	SortDir       string                       `json:"sortDir,omitempty"`
	Limit         int                          `json:"limit,omitempty"`
}

type DatasetDistinctParams struct {
	WorkspaceID   string                `json:"workspaceId,omitempty"`
	WorkspaceRoot string                `json:"workspaceRoot,omitempty"`
	DatasetID     string                `json:"datasetId"`
	Field         string                `json:"field"`
	Filters       []dataengine.UIFilter `json:"filters,omitempty"`
	GlobalSearch  string                `json:"globalSearch,omitempty"`
	Search        string                `json:"search,omitempty"`
	Limit         int                   `json:"limit,omitempty"`
}

type DatasetExportParams struct {
	WorkspaceID   string                `json:"workspaceId,omitempty"`
	WorkspaceRoot string                `json:"workspaceRoot,omitempty"`
	DatasetID     string                `json:"datasetId"`
	Format        string                `json:"format"`
	Filters       []dataengine.UIFilter `json:"filters,omitempty"`
	Search        string                `json:"search,omitempty"`
	SortBy        string                `json:"sortBy,omitempty"`
	SortDir       string                `json:"sortDir,omitempty"`
	MaxBytes      int                   `json:"maxBytes,omitempty"`
	Columns       []string              `json:"columns,omitempty"`
	UseLabels     bool                  `json:"useLabels,omitempty"`
}

func (e *Engine) registerDatasetRPCs() {
	e.registerRPCMap(map[string]rpcHandler{
		"sap.dataset.meta": rpcDatasetHandler(e, "sap.dataset.meta", func(in DatasetMetaParams) (string, string, string) {
			return in.WorkspaceID, in.WorkspaceRoot, in.DatasetID
		}, func(_ context.Context, wsID string, in DatasetMetaParams, _ *protocol.RpcCaller) (any, error) {
			return e.dataEngine.GetDatasetMeta(wsID, in.DatasetID)
		}),
		"sap.dataset.page": rpcDatasetHandler(e, "sap.dataset.page", func(in DatasetPageParams) (string, string, string) {
			return in.WorkspaceID, in.WorkspaceRoot, in.DatasetID
		}, func(ctx context.Context, wsID string, in DatasetPageParams, _ *protocol.RpcCaller) (any, error) {
			return e.dataEngine.PageDataset(ctx, wsID, dataengine.DatasetPageRequest{DatasetID: in.DatasetID, Offset: in.Offset, Limit: in.Limit, SortBy: in.SortBy, SortDir: in.SortDir, Filters: in.Filters, Search: in.Search})
		}),
		"sap.dataset.aggregate": rpcDatasetHandler(e, "sap.dataset.aggregate", func(in DatasetAggregateParams) (string, string, string) {
			return in.WorkspaceID, in.WorkspaceRoot, in.DatasetID
		}, func(ctx context.Context, wsID string, in DatasetAggregateParams, _ *protocol.RpcCaller) (any, error) {
			return e.dataEngine.AggregateDataset(ctx, wsID, dataengine.DatasetAggregateRequest{DatasetID: in.DatasetID, GroupBy: in.GroupBy, Metrics: in.Metrics, Filters: in.Filters, Search: in.Search, SortBy: in.SortBy, SortDir: in.SortDir, Limit: in.Limit})
		}),
		"sap.dataset.distinct": rpcDatasetHandler(e, "sap.dataset.distinct", func(in DatasetDistinctParams) (string, string, string) {
			return in.WorkspaceID, in.WorkspaceRoot, in.DatasetID
		}, func(ctx context.Context, wsID string, in DatasetDistinctParams, _ *protocol.RpcCaller) (any, error) {
			if strings.TrimSpace(in.Field) == "" {
				return nil, errors.New("field is required")
			}
			return e.dataEngine.DistinctDataset(ctx, wsID, dataengine.DatasetDistinctRequest{DatasetID: in.DatasetID, Field: in.Field, Filters: in.Filters, GlobalSearch: in.GlobalSearch, Search: in.Search, Limit: in.Limit})
		}),
		"sap.dataset.export": rpcDatasetHandler(e, "sap.dataset.export", func(in DatasetExportParams) (string, string, string) {
			return in.WorkspaceID, in.WorkspaceRoot, in.DatasetID
		}, e.handleDatasetExport),
	})
}

func rpcDatasetHandler[T any](e *Engine, method string, scopeOf func(T) (string, string, string), fn func(context.Context, string, T, *protocol.RpcCaller) (any, error)) rpcHandler {
	return func(ctx context.Context, raw json.RawMessage, caller *protocol.RpcCaller) (any, error) {
		if e.dataEngine == nil {
			return nil, errors.New("SAP Data Engine is not initialized.")
		}
		in, err := decodeRPCChecked[T](raw, "invalid "+method+" params")
		if err != nil {
			return nil, err
		}
		wsHint, rootHint, dsID := scopeOf(in)
		if strings.TrimSpace(dsID) == "" {
			return nil, errors.New("datasetId is required")
		}
		wsID, err := e.resolveDatasetWorkspaceID(ctx, wsHint, rootHint)
		if err != nil {
			return nil, err
		}
		return fn(ctx, wsID, in, caller)
	}
}

func (e *Engine) lookupWorkspaceByHints(ctx context.Context, wsIDHint, wsRootHint string) (*protocol.WorkspaceRef, error) {
	wsIDHint, wsRootHint = strings.TrimSpace(wsIDHint), strings.TrimSpace(wsRootHint)
	if (wsIDHint != "" || wsRootHint != "") && e.workspace != nil {
		catalog, err := e.workspace.ListWorkspaces(ctx)
		if err != nil {
			return nil, err
		}
		for _, hint := range []string{wsIDHint, wsRootHint} {
			if hint != "" {
				if ws := findFocusedWorkspace(catalog, &protocol.FocusedContext{WorkspaceId: hint, HostId: "local"}); ws != nil {
					return ws, nil
				}
			}
		}
	}
	return nil, nil
}

func (e *Engine) resolveDatasetWorkspaceID(ctx context.Context, wsIDHint, wsRootHint string) (string, error) {
	ws, err := e.lookupWorkspaceByHints(ctx, wsIDHint, wsRootHint)
	if err != nil {
		return "", err
	}
	if ws != nil && strings.TrimSpace(ws.ID) != "" {
		return strings.TrimSpace(ws.ID), nil
	}
	if h := strings.TrimSpace(wsIDHint); h != "" {
		return h, nil
	}
	ws, err = e.currentWorktree(ctx)
	if err != nil {
		return "", err
	}
	if ws == nil || strings.TrimSpace(ws.ID) == "" {
		return "", errors.New("SAP workspace could not be resolved for sap.dataset.*")
	}
	return strings.TrimSpace(ws.ID), nil
}

func (e *Engine) handleDatasetExport(ctx context.Context, wsID string, in DatasetExportParams, caller *protocol.RpcCaller) (any, error) {
	res, err := e.dataEngine.ExportDataset(ctx, wsID, dataengine.DatasetExportRequest{
		DatasetID: in.DatasetID, Format: in.Format, Filters: in.Filters, Search: in.Search,
		SortBy: in.SortBy, SortDir: in.SortDir, MaxBytes: in.MaxBytes, Columns: in.Columns, UseLabels: in.UseLabels,
	})
	if e.audit != nil {
		outcome, errMsg, actor, threadID := "ok", "", "host", ""
		if err != nil {
			outcome, errMsg = "error", err.Error()
		}
		if caller != nil {
			actor, threadID = firstNonEmptyStr(caller.Surface, "host"), strings.TrimSpace(caller.ThreadId)
		}
		meta := map[string]any{"datasetId": in.DatasetID, "format": strings.ToLower(strings.TrimSpace(in.Format)), "useLabels": in.UseLabels}
		if res != nil {
			meta["rowCount"], meta["byteSize"], meta["truncated"] = res.RowCount, res.ByteSize, res.Truncated
		}
		e.audit.Record(ctx, store.AuditEventDraft{
			WorktreeID: wsID, ThreadID: threadID, Kind: "read", Actor: actor,
			Operation: "sap.dataset.export", Outcome: outcome, ErrorMessage: errMsg, Metadata: meta,
		}, store.SanitizeOptions{})
	}
	return res, err
}
