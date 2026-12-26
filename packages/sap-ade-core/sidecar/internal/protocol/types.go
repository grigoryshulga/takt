package protocol

import (
	"encoding/json"
	"fmt"

	"sap-ade-sidecar/internal/domain/failure"
)

const (
	JSONRPCVersion       = "2.0"
	ProtocolVersion      = "1.0"
	MaxFrameSize         = 16 << 20
	CodeParseError       = -32700
	CodeInvalidRequest   = -32600
	CodeMethodNotFound   = -32601
	CodeInvalidParams    = -32602
	CodeInternalError    = -32603
	CodeRequestCancelled = -32800
)

type RPCError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
	Data    any    `json:"data,omitempty"`
}

func (e *RPCError) Error() string {
	if e == nil {
		return ""
	}
	return fmt.Sprintf("jsonrpc error %d: %s", e.Code, e.Message)
}

type (
	CancelRequestParams struct {
		ID json.RawMessage `json:"id"`
	}
	HostCapabilities struct {
		HostStorage      bool `json:"hostStorage"`
		HostSettings     bool `json:"hostSettings"`
		FocusViaCaller   bool `json:"focusViaCaller"`
		OpenPanel        bool `json:"openPanel"`
		StatusBar        bool `json:"statusBar"`
		RegisterCommands bool `json:"registerCommands"`
	}
	CorePathsConfig struct {
		McpServerName               string   `json:"mcpServerName,omitempty"`
		DiffDirectory               string   `json:"diffDirectory,omitempty"`
		HistoryDirectory            string   `json:"historyDirectory,omitempty"`
		ViewDirectory               string   `json:"viewDirectory,omitempty"`
		ContextDirectory            string   `json:"contextDirectory,omitempty"`
		ContextSpillThresholdBytes  int      `json:"contextSpillThresholdBytes,omitempty"`
		ContextSpillMaxFiles        int      `json:"contextSpillMaxFiles,omitempty"`
		ContextSpillMaxAgeMs        int64    `json:"contextSpillMaxAgeMs,omitempty"`
		McpRoleProfile              string   `json:"mcpRoleProfile,omitempty"`
		PublicationGitSubdir        string   `json:"publicationGitSubdir,omitempty"`
		LegacyPublicationGitSubdirs []string `json:"legacyPublicationGitSubdirs,omitempty"`
		AuditLogFile                string   `json:"auditLogFile,omitempty"`
		PolicyFileName              string   `json:"policyFileName,omitempty"`
	}
	InitializeParams struct {
		ProtocolVersion string           `json:"protocolVersion"`
		HostName        string           `json:"hostName"`
		HostVersion     string           `json:"hostVersion,omitempty"`
		StateDir        string           `json:"stateDir"`
		Capabilities    HostCapabilities `json:"capabilities"`
		Config          CorePathsConfig  `json:"config"`
	}
	RpcManifestEntry struct {
		Method   string `json:"method"`
		Access   string `json:"access"`
		Stateful bool   `json:"stateful"`
	}
	McpToolExecution struct {
		TaskSupport string `json:"taskSupport,omitempty"`
	}
	McpToolDescriptor struct {
		Name         string            `json:"name"`
		Description  string            `json:"description,omitempty"`
		InputSchema  any               `json:"inputSchema,omitempty"`
		OutputSchema any               `json:"outputSchema,omitempty"`
		Annotations  any               `json:"annotations,omitempty"`
		Execution    *McpToolExecution `json:"execution,omitempty"`
		Meta         map[string]any    `json:"_meta,omitempty"`
	}
	InitializeResult struct {
		ProtocolVersion string              `json:"protocolVersion"`
		CoreVersion     string              `json:"coreVersion"`
		RpcManifest     []RpcManifestEntry  `json:"rpcManifest"`
		McpTools        []McpToolDescriptor `json:"mcpTools"`
		Commands        []string            `json:"commands,omitempty"`
	}
	CommandExecuteParams struct {
		Name string          `json:"name"`
		Args json.RawMessage `json:"args,omitempty"`
	}
	RpcCaller struct {
		Surface        string `json:"surface,omitempty"`
		ContributionId string `json:"contributionId,omitempty"`
		WorkspaceId    string `json:"workspaceId,omitempty"`
		ThreadId       string `json:"threadId,omitempty"`
		ParentThreadId string `json:"parentThreadId,omitempty"`
	}
	RpcCallParams struct {
		Method string          `json:"method"`
		Params json.RawMessage `json:"params,omitempty"`
		Caller *RpcCaller      `json:"caller,omitempty"`
	}
	RpcCallResult struct {
		OK          bool             `json:"ok"`
		Data        any              `json:"data,omitempty"`
		Code        string           `json:"code,omitempty"`
		Error       string           `json:"error,omitempty"`
		Failure     *failure.Failure `json:"failure,omitempty"`
		ReviewState string           `json:"reviewState,omitempty"`
	}
	McpIdentity struct {
		WorktreeRoot string `json:"worktreeRoot"`
		ThreadId     string `json:"threadId,omitempty"`
		RoleProfile  string `json:"roleProfile,omitempty"`
	}
	McpRequestParams struct {
		Identity McpIdentity     `json:"identity"`
		Message  json.RawMessage `json:"message"`
	}
	McpRequestResult struct {
		Response json.RawMessage `json:"response"`
	}
	AuditQuery struct {
		WorkspaceId string `json:"workspaceId,omitempty"`
		ThreadId    string `json:"threadId,omitempty"`
		Env         string `json:"env,omitempty"`
		Kind        string `json:"kind,omitempty"`
		Decision    string `json:"decision,omitempty"`
		Outcome     string `json:"outcome,omitempty"`
		Tool        string `json:"tool,omitempty"`
		Operation   string `json:"operation,omitempty"`
		ProposalId  string `json:"proposalId,omitempty"`
		Search      string `json:"search,omitempty"`
		Limit       int    `json:"limit,omitempty"`
		Offset      int    `json:"offset,omitempty"`
	}
	AuditQueryFacets struct {
		Threads    []string `json:"threads"`
		Tools      []string `json:"tools"`
		Operations []string `json:"operations"`
	}
	AuditQueryResult struct {
		SchemaVersion int               `json:"schemaVersion"`
		Events        []json.RawMessage `json:"events"`
		Total         int               `json:"total"`
		HasMore       bool              `json:"hasMore"`
		Facets        *AuditQueryFacets `json:"facets,omitempty"`
	}
	SettingsGetAllResult struct {
		Values map[string]json.RawMessage `json:"values"`
	}
	SettingsSetParams struct {
		Key   string `json:"key"`
		Value any    `json:"value"`
	}
	WorkspaceChangedParams struct {
		WorkspaceId string `json:"workspaceId,omitempty"`
	}
	WorkspaceRemovedParams struct {
		WorkspaceId     string `json:"workspaceId,omitempty"`
		WorkspaceListId string `json:"workspaceListId,omitempty"`
	}
	SecretProtectionStatus struct {
		Protected bool   `json:"protected"`
		Backend   string `json:"backend"`
		Detail    string `json:"detail,omitempty"`
	}
	KeyParams struct {
		Key string `json:"key"`
	}
	OKResult struct {
		OK bool `json:"ok"`
	}
	KeyValueParams struct {
		Key   string `json:"key"`
		Value any    `json:"value"`
	}
	RawValueResult struct {
		Value json.RawMessage `json:"value"`
		Found bool            `json:"found"`
	}
	SecretGetResult struct {
		Value *string `json:"value"`
	}
	SecretSetParams struct {
		Key   string `json:"key"`
		Value string `json:"value"`
	}
	SecretMutationResult struct {
		OK    bool   `json:"ok"`
		Error string `json:"error,omitempty"`
	}
	ProjectRef struct {
		ID            string `json:"id"`
		Name          string `json:"name,omitempty"`
		Path          string `json:"path,omitempty"`
		HostId        string `json:"hostId,omitempty"`
		DefaultBranch string `json:"defaultBranch,omitempty"`
	}
	WorkspaceRef struct {
		ID        string `json:"id"`
		ProjectId string `json:"projectId,omitempty"`
		Name      string `json:"name,omitempty"`
		Path      string `json:"path,omitempty"`
		Branch    string `json:"branch,omitempty"`
		HostId    string `json:"hostId,omitempty"`
	}
	ListProjectsResult struct {
		Projects  []ProjectRef `json:"projects"`
		Truncated bool         `json:"truncated"`
	}
	ListWorkspacesResult struct {
		Workspaces []WorkspaceRef `json:"workspaces"`
		Truncated  bool           `json:"truncated"`
	}
	FocusedContext struct {
		WorkspaceId string `json:"workspaceId,omitempty"`
		HostId      string `json:"hostId,omitempty"`
	}
	CreateWorktreeParams struct {
		ProjectId  string `json:"projectId"`
		HostId     string `json:"hostId,omitempty"`
		Name       string `json:"name"`
		BaseBranch string `json:"baseBranch,omitempty"`
	}
	CreateWorktreeResult struct {
		WorkspaceId  string `json:"workspaceId"`
		WorktreePath string `json:"worktreePath,omitempty"`
		Branch       string `json:"branch,omitempty"`
	}
	OpenWorkspaceParams struct {
		WorkspaceId string `json:"workspaceId"`
	}
	OpenWorkspaceResult struct {
		Opened bool `json:"opened"`
	}
	StorageDeleteResult struct {
		Deleted bool `json:"deleted"`
	}
	StorageKeysResult struct {
		Keys []string `json:"keys"`
	}
	StorageAppendLineParams struct {
		Stream string `json:"stream"`
		Line   string `json:"line"`
	}
	StorageReadLinesParams struct {
		Stream   string `json:"stream"`
		MaxLines int    `json:"maxLines,omitempty"`
	}
	StorageReadLinesResult struct {
		Lines []string `json:"lines"`
	}
	UIEventParams struct {
		Topic   string         `json:"topic"`
		Payload map[string]any `json:"payload"`
	}
	UINotifyParams struct {
		Title string `json:"title"`
		Body  string `json:"body,omitempty"`
		Tone  string `json:"tone,omitempty"`
	}
	StatusBarItemUpdate struct {
		ID      string `json:"id"`
		Text    string `json:"text,omitempty"`
		Visible bool   `json:"visible"`
		Tooltip string `json:"tooltip,omitempty"`
		Tone    string `json:"tone,omitempty"`
		Command string `json:"command,omitempty"`
	}
	UIStatusBarParams struct {
		Items []StatusBarItemUpdate `json:"items"`
	}
	UIOpenPanelParams struct {
		Panel       string `json:"panel"`
		WorkspaceId string `json:"workspaceId,omitempty"`
		ThreadId    string `json:"threadId,omitempty"`
	}
	OpenLocalFileParams struct {
		WorkspaceId  string `json:"workspaceId"`
		RelativePath string `json:"relativePath"`
		Readonly     bool   `json:"readonly,omitempty"`
	}
	OpenSapViewParams struct {
		WorkspaceId  string `json:"workspaceId"`
		ViewKind     string `json:"viewKind"`
		SnapshotPath string `json:"snapshotPath"`
		ViewId       string `json:"viewId,omitempty"`
		Token        string `json:"token,omitempty"`
		Document     any    `json:"document,omitempty"`
	}
	HostLogParams struct {
		Level   string         `json:"level"`
		Message string         `json:"message"`
		Meta    map[string]any `json:"meta,omitempty"`
	}

	ShutdownResult        = OKResult
	SettingsSetResult     = OKResult
	HostOKResult          = OKResult
	SettingsChangedParams = KeyParams
	SecretGetParams       = KeyParams
	SecretDeleteParams    = KeyParams
	StorageGetParams      = KeyParams
	StorageDeleteParams   = KeyParams
	HostSettingsGetParams = KeyParams
	StorageSetParams      = KeyValueParams
	StorageGetResult      = RawValueResult
	HostSettingsGetResult = RawValueResult
)

func (r RpcCallResult) MarshalJSON() ([]byte, error) {
	if r.OK {
		return json.Marshal(struct {
			OK   bool `json:"ok"`
			Data any  `json:"data"`
		}{OK: true, Data: r.Data})
	}
	type alias RpcCallResult
	return json.Marshal(alias(r))
}
