package views

const (
	PostAtcStatusPending        = "pending"
	PostAtcStatusRunning        = "running"
	PostAtcStatusPassed         = "passed"
	PostAtcStatusWarning        = "warning"
	PostAtcStatusActionRequired = "action_required"
	PostAtcStatusError          = "error"
	PostAtcStatusSkipped        = "skipped"

	PostAtcTriggerAuto   = "auto"
	PostAtcTriggerManual = "manual"
)

type SapPostAtcSummary struct {
	P1    int `json:"p1"`
	P2    int `json:"p2"`
	P3    int `json:"p3"`
	Total int `json:"total"`
}

type SapPostAtcFinding struct {
	Priority      string `json:"priority"`
	CheckTitle    string `json:"checkTitle"`
	Message       string `json:"message"`
	ObjectType    string `json:"objectType"`
	ObjectName    string `json:"objectName"`
	Include       string `json:"include,omitempty"`
	Line          int    `json:"line"`
	Column        int    `json:"column"`
	SapURI        string `json:"sapUri"`
	Pragma        string `json:"pragma,omitempty"`
	PseudoComment string `json:"pseudoComment,omitempty"`
	Suppressible  bool   `json:"suppressible"`
}

type SapPostAtcTarget struct {
	Kind       string `json:"kind"`
	ObjectType string `json:"objectType,omitempty"`
	ObjectName string `json:"objectName,omitempty"`
	Package    string `json:"package,omitempty"`
	Trkorr     string `json:"trkorr,omitempty"`
}

type SapPrPostAtcResult struct {
	Status           string              `json:"status"`
	Trigger          string              `json:"trigger"`
	Threshold        string              `json:"threshold,omitempty"`
	Action           string              `json:"action,omitempty"`
	Summary          SapPostAtcSummary   `json:"summary"`
	ViolatingSummary SapPostAtcSummary   `json:"violatingSummary"`
	ViolatingCount   int                 `json:"violatingCount"`
	Variant          string              `json:"variant,omitempty"`
	Scope            SapPostAtcTarget    `json:"scope"`
	TargetLabel      string              `json:"targetLabel,omitempty"`
	Env              string              `json:"env,omitempty"`
	System           string              `json:"system,omitempty"`
	Client           string              `json:"client,omitempty"`
	Findings         []SapPostAtcFinding `json:"findings"`
	Targets          []SapPostAtcTarget  `json:"targets,omitempty"`
	CheckedAt        string              `json:"checkedAt,omitempty"`
	UpdatedAt        string              `json:"updatedAt,omitempty"`
	Error            string              `json:"error,omitempty"`
	ErrorCode        string              `json:"errorCode,omitempty"`
	CommitOID        string              `json:"commitOid,omitempty"`
	PublicationID    string              `json:"publicationId,omitempty"`
}
