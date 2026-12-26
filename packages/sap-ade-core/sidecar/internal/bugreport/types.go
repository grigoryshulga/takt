package bugreport

type Mode string
type ErrorCode string
type TransportKind string
type CheckGlabStatus string
type Severity string
type Component string
type Status string

const (
	ModeOff, ModeConsent, ModeAuto                                                                                                                                                Mode            = "off", "consent", "auto"
	ErrorCodeNotConfigured, ErrorCodeGlabNotInstalled, ErrorCodeGlabNotAuthenticated, ErrorCodeProjectInaccessible, ErrorCodeNetworkError, ErrorCodeTimeout, ErrorCodeRateLimited ErrorCode       = "not_configured", "glab_not_installed", "glab_not_authenticated", "project_inaccessible", "network_error", "timeout", "rate_limited"
	TransportNone, TransportGlab, TransportProxy                                                                                                                                  TransportKind   = "", "glab", "proxy"
	CheckGlabStatusOK                                                                                                                                                             CheckGlabStatus = "ok"
	SeverityLow, SeverityMedium, SeverityHigh, SeverityCritical                                                                                                                   Severity        = "low", "medium", "high", "critical"
	ComponentUI, ComponentSidecar, ComponentMCP, ComponentPublish, ComponentDDIC, ComponentOther                                                                                  Component       = "ui", "sidecar", "mcp", "publish", "ddic", "other"
	StatusDisabled, StatusPendingConsent, StatusSubmitted, StatusRejected, StatusDeduplicated, StatusRateLimited, StatusFailed                                                    Status          = "disabled", "pending_consent", "submitted", "rejected", "deduplicated", "rate_limited", "failed"
	EnvEndpointPrimary, EnvEndpointLegacy, EnvGitlabHostPrimary, EnvGitlabHostLegacy, EnvGitlabProjectPrimary, EnvGitlabProjectLegacy                                                             = "TAKT_BUG_REPORT_ENDPOINT", "SAP_ADE_BUG_REPORT_ENDPOINT", "TAKT_BUG_REPORT_GITLAB_HOST", "SAP_ADE_BUG_REPORT_GITLAB_HOST", "TAKT_BUG_REPORT_GITLAB_PROJECT", "SAP_ADE_BUG_REPORT_GITLAB_PROJECT"
)

type Config struct {
	Mode          Mode   `json:"mode"`
	GitlabHost    string `json:"gitlabHost,omitempty"`
	GitlabProject string `json:"gitlabProject,omitempty"`
	EndpointURL   string `json:"endpointUrl,omitempty"`
}
type CheckGlabParams struct {
	GitlabHost    string `json:"gitlabHost,omitempty"`
	GitlabProject string `json:"gitlabProject,omitempty"`
}
type CheckGlabResult struct {
	OK            bool            `json:"ok"`
	Status        CheckGlabStatus `json:"status"`
	Username      string          `json:"username,omitempty"`
	GitlabHost    string          `json:"gitlabHost,omitempty"`
	GitlabProject string          `json:"gitlabProject,omitempty"`
	Message       string          `json:"message"`
	Hint          string          `json:"hint,omitempty"`
}
type ReportInput struct {
	Title            string    `json:"title"`
	Summary          string    `json:"summary"`
	StepsToReproduce string    `json:"stepsToReproduce"`
	Expected         string    `json:"expected"`
	Actual           string    `json:"actual"`
	Severity         Severity  `json:"severity"`
	Component        Component `json:"component"`
	ErrorDetails     string    `json:"errorDetails,omitempty"`
}
type Draft struct{ ReportInput }
type Metadata struct {
	TaktVersion    string `json:"taktVersion"`
	SidecarVersion string `json:"sidecarVersion"`
	OS             string `json:"os"`
	Environment    string `json:"environment,omitempty"`
}
type Record struct {
	ReportID          string    `json:"reportId"`
	Status            Status    `json:"status"`
	Mode              Mode      `json:"mode"`
	Fingerprint       string    `json:"fingerprint"`
	Draft             Draft     `json:"draft"`
	Metadata          Metadata  `json:"metadata"`
	RedactionsApplied []string  `json:"redactionsApplied"`
	RedactionCount    int       `json:"redactionCount,omitempty"`
	IssueID           int64     `json:"issueId,omitempty"`
	IssueIid          int64     `json:"issueIid,omitempty"`
	IssueURL          string    `json:"issueUrl,omitempty"`
	Deduplicated      bool      `json:"deduplicated,omitempty"`
	ErrorCode         ErrorCode `json:"errorCode,omitempty"`
	Error             string    `json:"error,omitempty"`
	Hint              string    `json:"hint,omitempty"`
	RejectionReason   string    `json:"rejectionReason,omitempty"`
	WorkspaceID       string    `json:"workspaceId,omitempty"`
	ThreadID          string    `json:"threadId,omitempty"`
	CreatedAt         string    `json:"createdAt"`
	UpdatedAt         string    `json:"updatedAt"`
	SubmittedAt       string    `json:"submittedAt,omitempty"`
}
type ScopeMeta struct{ WorkspaceID, ThreadID string }
type TransportReadiness struct {
	TransportConfigured    bool          `json:"transportConfigured"`
	TransportKind          TransportKind `json:"transportKind,omitempty"`
	TransportErrorCode     ErrorCode     `json:"transportErrorCode,omitempty"`
	TransportHint          string        `json:"transportHint,omitempty"`
	EffectiveGitlabHost    string        `json:"effectiveGitlabHost,omitempty"`
	EffectiveGitlabProject string        `json:"effectiveGitlabProject,omitempty"`
}
type ReportResult struct {
	OK                bool      `json:"ok"`
	Status            Status    `json:"status"`
	Mode              Mode      `json:"mode"`
	ReportID          string    `json:"reportId,omitempty"`
	Fingerprint       string    `json:"fingerprint,omitempty"`
	Draft             *Draft    `json:"draft,omitempty"`
	Metadata          *Metadata `json:"metadata,omitempty"`
	RedactionsApplied []string  `json:"redactionsApplied,omitempty"`
	RedactionCount    int       `json:"redactionCount,omitempty"`
	IssueID           int64     `json:"issueId,omitempty"`
	IssueIid          int64     `json:"issueIid,omitempty"`
	IssueURL          string    `json:"issueUrl,omitempty"`
	Deduplicated      bool      `json:"deduplicated,omitempty"`
	RetryAfterSeconds int       `json:"retryAfterSeconds,omitempty"`
	ErrorCode         ErrorCode `json:"errorCode,omitempty"`
	Error             string    `json:"error,omitempty"`
	Message           string    `json:"message,omitempty"`
	Hint              string    `json:"hint,omitempty"`
	TransportReadiness
	WorkspaceID, ThreadID, CreatedAt string `json:"-"`
	AlreadyPending                   bool   `json:"-"`
}
type ConfirmParams struct {
	ReportID         string  `json:"reportId"`
	Title            *string `json:"title,omitempty"`
	Summary          *string `json:"summary,omitempty"`
	StepsToReproduce *string `json:"stepsToReproduce,omitempty"`
	Expected         *string `json:"expected,omitempty"`
	Actual           *string `json:"actual,omitempty"`
	ErrorDetails     *string `json:"errorDetails,omitempty"`
}
type ConfirmResult struct {
	OK                bool      `json:"ok"`
	Status            Status    `json:"status"`
	ReportID          string    `json:"reportId"`
	IssueID           int64     `json:"issueId,omitempty"`
	IssueIid          int64     `json:"issueIid,omitempty"`
	IssueURL          string    `json:"issueUrl,omitempty"`
	Deduplicated      bool      `json:"deduplicated,omitempty"`
	RetryAfterSeconds int       `json:"retryAfterSeconds,omitempty"`
	ErrorCode         ErrorCode `json:"errorCode,omitempty"`
	Error             string    `json:"error,omitempty"`
	Message           string    `json:"message,omitempty"`
	Hint              string    `json:"hint,omitempty"`
	AgentSignal       string    `json:"agentSignal,omitempty"`
	Record            *Record   `json:"record,omitempty"`
}
type RejectParams struct {
	ReportID string `json:"reportId"`
	Reason   string `json:"reason,omitempty"`
}
type RejectResult struct {
	OK          bool    `json:"ok"`
	Status      Status  `json:"status"`
	ReportID    string  `json:"reportId"`
	Reason      string  `json:"reason,omitempty"`
	AgentSignal string  `json:"agentSignal"`
	Record      *Record `json:"record,omitempty"`
}
type ListResult struct {
	Reports                []Record      `json:"reports"`
	PendingCount           int           `json:"pendingCount"`
	Config                 Config        `json:"config"`
	TransportConfigured    bool          `json:"transportConfigured"`
	TransportKind          TransportKind `json:"transportKind,omitempty"`
	TransportErrorCode     ErrorCode     `json:"transportErrorCode,omitempty"`
	TransportHint          string        `json:"transportHint,omitempty"`
	EffectiveGitlabHost    string        `json:"effectiveGitlabHost,omitempty"`
	EffectiveGitlabProject string        `json:"effectiveGitlabProject,omitempty"`
}
type ProxyPayload struct {
	SchemaVersion int    `json:"schemaVersion"`
	Fingerprint   string `json:"fingerprint"`
	ReportInput
	Metadata          Metadata `json:"metadata"`
	RedactionsApplied []string `json:"redactionsApplied"`
	CreatedAt         string   `json:"createdAt"`
}
type ProxyResponse struct {
	OK                bool   `json:"ok"`
	IssueID           int64  `json:"issueId,omitempty"`
	IssueIid          int64  `json:"issueIid,omitempty"`
	IssueURL          string `json:"issueUrl,omitempty"`
	Deduplicated      bool   `json:"deduplicated,omitempty"`
	Error             string `json:"error,omitempty"`
	Message           string `json:"message,omitempty"`
	RetryAfterSeconds int    `json:"retryAfterSeconds,omitempty"`
}
