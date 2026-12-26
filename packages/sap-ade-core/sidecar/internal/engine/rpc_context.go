package engine

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"sap-ade-sidecar/internal/agentmcp"
	"sap-ade-sidecar/internal/protocol"
)

type ContextReadParams struct {
	WorkspaceID   string `json:"workspaceId,omitempty"`
	WorkspaceRoot string `json:"workspaceRoot,omitempty"`
	FilePath      string `json:"filePath"`
}

func (e *Engine) registerContextReadRPCs() { e.registerRPC("sap.context.read", e.rpcContextRead) }

func (e *Engine) rpcContextRead(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	in, err := decodeRPCChecked[ContextReadParams](raw, "invalid sap.context.read params")
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(in.FilePath) == "" {
		return nil, errors.New("filePath is required")
	}
	wsIDHint, wsRootHint := strings.TrimSpace(in.WorkspaceID), strings.TrimSpace(in.WorkspaceRoot)
	var ws *protocol.WorkspaceRef
	if wsIDHint != "" || wsRootHint != "" {
		ws, err = e.lookupWorkspaceByHints(ctx, wsIDHint, wsRootHint)
	} else {
		ws, err = e.currentWorktree(ctx)
	}
	if err != nil {
		return nil, err
	}
	worktreeRoot := wsRootHint
	if ws != nil && strings.TrimSpace(ws.Path) != "" {
		worktreeRoot = strings.TrimSpace(ws.Path)
	}
	if worktreeRoot == "" {
		return nil, errors.New("SAP worktree root could not be resolved for sap.context.read")
	}
	return agentmcp.ReadContextArtifact(worktreeRoot, in.FilePath, agentmcp.ContextReadOptions{ContextDirectory: e.config.ContextDirectory})
}
