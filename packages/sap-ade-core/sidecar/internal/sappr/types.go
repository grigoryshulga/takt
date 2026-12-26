package sappr

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"

	"sap-ade-sidecar/internal/canonical"
	"sap-ade-sidecar/internal/domain/failure"
	"sap-ade-sidecar/internal/operations/spec"
	"sap-ade-sidecar/internal/sappr/fsm"
)

type PrState string

const (
	StateOpen              PrState = "open"
	StateMerging           PrState = "merging"
	StateReconciling       PrState = "reconciling"
	StateNeedsAttention    PrState = "needs_attention"
	StateCheckpointPending PrState = "checkpoint_pending"
	StateMerged            PrState = "merged"
	StateClosed            PrState = "closed"
)

func (s PrState) IsActive() bool {
	return s == StateOpen || s == StateMerging || s == StateReconciling || s == StateNeedsAttention || s == StateCheckpointPending
}
func (s PrState) IsTerminal() bool                        { return s == StateMerged || s == StateClosed }
func (s PrState) IsValid() bool                           { return s.IsActive() || s.IsTerminal() }
func IsUnverifiableMutation(op string) bool               { return spec.IsUnverifiableMutation(op) }
func UnverifiableMutationReason(op string) (string, bool) { return spec.UnverifiableMutationReason(op) }
func UnverifiableMutations() []string                     { return spec.UnverifiableMutations() }

const (
	BaseEnvDEV                    = "DEV"
	BaseEnvTEST                   = "TEST"
	BaseEnvPRD                    = "PRD"
	InheritParentTransport        = "$INHERIT_PARENT_TRANSPORT"
	NewTransportSentinel          = "$NEW_TRANSPORT"
	DefaultGrantTTL               = 30 * time.Minute
	ErrCodeTargetAmbiguous        = "SAP_PR_TARGET_AMBIGUOUS"
	ErrCodeDependencyCycle        = "SAP_PR_DEPENDENCY_CYCLE"
	ErrCodeParentNotFound         = "SAP_PR_PARENT_NOT_FOUND"
	ErrCodeCrossProfileDependency = "SAP_PR_CROSS_PROFILE_DEPENDENCY"
	ErrCodeParentClosed           = "SAP_PR_PARENT_CLOSED"
	ErrCodeParentNotMerged        = "SAP_PR_PARENT_NOT_MERGED"
	ErrCodeNotFound               = "SAP_PR_NOT_FOUND"
	ErrCodeInvalidState           = "SAP_PR_INVALID_STATE"
	ErrCodeInvalidBaseEnv         = "SAP_PR_INVALID_BASE_ENV"
	ErrCodeBlobNotFound           = "SAP_PR_BLOB_NOT_FOUND"
	ErrCodeHeadShaMismatch        = "SAP_PR_HEAD_SHA_MISMATCH"
	ErrCodeMergeInProgress        = "SAP_PR_MERGE_IN_PROGRESS"
	ErrCodeStaleExecution         = "SAP_PR_STALE_EXECUTION"
	ErrCodeExecutionConflict      = "SAP_PR_EXECUTION_CONFLICT"
	ErrCodeTransportChangeBlocked = "SAP_PR_TRANSPORT_CHANGE_BLOCKED"
	ErrCodeMergeIncomplete        = "MERGE_INCOMPLETE"
	ErrCodeCTSMissing             = "CTS_MISSING"
	ErrCodeCTSUnknown             = "CTS_UNKNOWN"
	ErrCodeGrantInvalid           = "SAP_PR_GRANT_INVALID"
	ErrCodeForbidden              = "FORBIDDEN"
	ErrCodeLockedByOtherTransport = "LOCKED_BY_OTHER_TRANSPORT"
	ErrCodeReconcileUnknown       = "RECONCILE_UNKNOWN"
	ErrCodePendingPublication     = "SAP_PR_PENDING_PUBLICATION"
	ErrCodeCheckpointUpdateFailed = "CHECKPOINT_UPDATE_FAILED"
	ErrCodeCheckpointPending      = "SAP_PR_CHECKPOINT_PENDING"
	ErrCodePostAtcStale           = "SAP_PR_POST_ATC_STALE"
)

type DomainError struct {
	Code    string              `json:"code"`
	Phase   string              `json:"phase,omitempty"`
	Effect  failure.Effect      `json:"effect,omitempty"`
	Retry   failure.RetryPolicy `json:"retry,omitempty"`
	Message string              `json:"message"`
	Details map[string]any      `json:"details,omitempty"`
	Cause   error               `json:"-"`
}

func (e *DomainError) Error() string {
	if e == nil {
		return ""
	}
	if e.Message != "" {
		return e.Code + ": " + e.Message
	}
	return e.Code
}
func (e *DomainError) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.Cause
}
func (e *DomainError) SAPErrorCode() string {
	if e == nil {
		return ""
	}
	return e.Code
}
func (e *DomainError) MutationMayHaveOccurred() *bool {
	if f := e.CoreFailure(); f != nil {
		return f.MutationMayHaveOccurred()
	}
	return nil
}
func (e *DomainError) CoreFailure() *failure.Failure {
	if e == nil {
		return nil
	}
	var inner *failure.Failure
	if e.Cause != nil {
		inner, _ = failure.As(e.Cause)
	}
	phase, eff, retry := strings.TrimSpace(e.Phase), e.Effect, e.Retry
	if phase == "" && e.Details != nil {
		if p, ok := e.Details["phase"].(string); ok {
			phase = strings.TrimSpace(p)
		}
	}
	if phase == "" && inner != nil {
		phase = inner.Phase
	}
	if !eff.IsValid() && e.Details != nil {
		if r, ok := e.Details["effect"].(string); ok && failure.Effect(r).IsValid() {
			eff = failure.Effect(r)
		} else if c, ok := e.Details["sapConfirmed"].(bool); ok && c {
			eff = failure.EffectConfirmed
		} else if m, ok := e.Details["mutationMayHaveOccurred"].(bool); ok {
			eff = failure.EffectFromBool(m)
		}
	}
	if !eff.IsValid() && inner != nil && inner.Effect.IsValid() {
		eff = inner.Effect
	}
	if !retry.IsValid() && e.Details != nil {
		if r, ok := e.Details["retry"].(string); ok && failure.RetryPolicy(r).IsValid() {
			retry = failure.RetryPolicy(r)
		}
	}
	return (&failure.Failure{Code: e.Code, Phase: phase, Effect: eff, Retry: retry, Message: e.Message, Details: e.Details, Cause: e.Cause}).Normalized()
}
func (e *DomainError) As(t any) bool {
	if dst, ok := t.(**failure.Failure); e != nil && ok {
		*dst = e.CoreFailure()
		return true
	}
	return false
}
func (e *DomainError) Is(t error) bool { return e != nil && e.CoreFailure().Is(t) }
func NewDomainError(code, msg string, details map[string]any) *DomainError {
	return NewDomainFailure(code, "", "", "", msg, details)
}
func NewDomainFailure(code, phase string, eff failure.Effect, retry failure.RetryPolicy, msg string, details map[string]any, cause ...error) *DomainError {
	var c error
	if len(cause) > 0 {
		c = cause[0]
	}
	de := &DomainError{code, phase, eff, retry, msg, details, c}
	f := de.CoreFailure()
	de.Phase, de.Effect, de.Retry = f.Phase, f.Effect, f.Retry
	return de
}
func IsCode(err error, code string) bool {
	var de *DomainError
	if errors.As(err, &de) && de != nil {
		return de.Code == code
	}
	return failure.HasCode(err, code)
}
func NormalizeBaseEnv(raw string) (string, error) {
	switch t := strings.ToUpper(strings.TrimSpace(raw)); t {
	case "":
		return BaseEnvDEV, nil
	case BaseEnvDEV, BaseEnvTEST, BaseEnvPRD:
		return t, nil
	default:
		return "", NewDomainError(ErrCodeInvalidBaseEnv, fmt.Sprintf("invalid baseEnv %q: only DEV, TEST, or PRD are allowed", raw), map[string]any{"baseEnv": raw})
	}
}

type SapPrActor struct {
	Kind string `json:"kind,omitempty"`
	ID   string `json:"id,omitempty"`
	Name string `json:"name,omitempty"`
}
type SapPrObjectRef struct {
	ObjectType string   `json:"objectType"`
	ObjectName string   `json:"objectName"`
	ObjectKey  string   `json:"objectKey,omitempty"`
	Methods    []string `json:"methods,omitempty"`
	Paths      []string `json:"paths,omitempty"`
	Package    string   `json:"package,omitempty"`
}
type SapPrCommit struct {
	OID            string            `json:"oid"`
	ParentOID      string            `json:"parentOid,omitempty"`
	ContentHash    string            `json:"contentHash"`
	Title          string            `json:"title,omitempty"`
	Body           string            `json:"body,omitempty"`
	Message        string            `json:"message"`
	Author         SapPrActor        `json:"author,omitempty"`
	CreatedAt      string            `json:"createdAt"`
	BeforeFiles    map[string]string `json:"beforeFiles,omitempty"`
	AfterFiles     map[string]string `json:"afterFiles,omitempty"`
	TouchedObjects []SapPrObjectRef  `json:"touchedObjects,omitempty"`
	Steps          []json.RawMessage `json:"steps,omitempty"`
	ReplaceSteps   bool              `json:"replaceSteps,omitempty"`
	Additions      int               `json:"additions"`
	Deletions      int               `json:"deletions"`
	ChangedFiles   int               `json:"changedFiles"`
}
type SapPrCheck struct {
	Kind      string         `json:"kind"`
	Status    string         `json:"status"`
	Summary   string         `json:"summary,omitempty"`
	Reason    string         `json:"reason,omitempty"`
	Blocking  bool           `json:"blocking,omitempty"`
	CommitOID string         `json:"commitOid,omitempty"`
	UpdatedAt string         `json:"updatedAt,omitempty"`
	Details   map[string]any `json:"details,omitempty"`
}
type SapPrComment struct {
	ID          string     `json:"id"`
	Kind        string     `json:"kind,omitempty"`
	Author      SapPrActor `json:"author,omitempty"`
	Body        string     `json:"body"`
	Path        string     `json:"path,omitempty"`
	ReviewState string     `json:"reviewState,omitempty"`
	CreatedAt   string     `json:"createdAt"`
	UpdatedAt   string     `json:"updatedAt,omitempty"`
}
type SapPrReviewThread struct {
	ID         string         `json:"id"`
	Path       string         `json:"path"`
	Line       int            `json:"line,omitempty"`
	Side       string         `json:"side,omitempty"`
	CommitOID  string         `json:"commitOid,omitempty"`
	Resolved   bool           `json:"resolved"`
	ResolvedBy *SapPrActor    `json:"resolvedBy,omitempty"`
	ResolvedAt string         `json:"resolvedAt,omitempty"`
	Comments   []SapPrComment `json:"comments"`
	CreatedAt  string         `json:"createdAt"`
	UpdatedAt  string         `json:"updatedAt"`
}
type MergeApprovalGrant struct {
	ID                    string     `json:"id"`
	PrID                  string     `json:"prId"`
	CommitOID             string     `json:"commitOid"`
	ContentHash           string     `json:"contentHash"`
	EffectiveTargetDigest string     `json:"effectiveTargetDigest,omitempty"`
	ProfileID             string     `json:"profileId"`
	ApprovedBy            SapPrActor `json:"approvedBy,omitempty"`
	ApprovedAt            string     `json:"approvedAt"`
	ExpiresAt             string     `json:"expiresAt,omitempty"`
	Revoked               bool       `json:"revoked,omitempty"`
	RevokedReason         string     `json:"revokedReason,omitempty"`
}

func (g *MergeApprovalGrant) Validate(pr *SapPullRequest, now time.Time) error {
	switch {
	case g == nil:
		return NewDomainError(ErrCodeInvalidState, "merge approval grant is missing", nil)
	case pr == nil:
		return NewDomainError(ErrCodeNotFound, "pull request is nil", nil)
	case g.Revoked:
		return NewDomainError(ErrCodeInvalidState, "merge approval grant has been revoked", map[string]any{"reason": g.RevokedReason})
	case g.PrID != pr.ID:
		return NewDomainError(ErrCodeInvalidState, "merge approval grant does not match pull request", nil)
	case g.ProfileID != pr.ProfileID:
		return NewDomainError(ErrCodeInvalidState, "merge approval grant does not match SAP profile", nil)
	}
	head := pr.HeadCommit()
	if head == nil {
		return NewDomainError(ErrCodeInvalidState, "pull request has no head commit", nil)
	} else if g.CommitOID != head.OID || g.ContentHash != head.ContentHash {
		return NewDomainError(ErrCodeInvalidState, "merge approval grant is stale for current head commit", map[string]any{"grantCommitOid": g.CommitOID, "headCommitOid": head.OID})
	} else if d := strings.TrimSpace(g.EffectiveTargetDigest); d != "" && !canonical.IsValidHex64(d) {
		return NewDomainError(ErrCodeInvalidState, "merge approval grant has invalid effectiveTargetDigest", map[string]any{"reason": "invalid_effective_target_digest"})
	}
	if s := strings.TrimSpace(g.ExpiresAt); s != "" {
		exp, ok := parseRFC3339Any(s)
		if !ok {
			return NewDomainError(ErrCodeInvalidState, "merge approval grant has invalid expiresAt", nil)
		} else if !now.Before(exp) {
			return NewDomainError(ErrCodeInvalidState, "merge approval grant has expired", map[string]any{"reason": "grant_expired", "expiresAt": g.ExpiresAt})
		}
	}
	return nil
}
func (g *MergeApprovalGrant) ValidateDigest(pr *SapPullRequest, actualDigest string, now time.Time) error {
	if err := g.Validate(pr, now); err != nil {
		return err
	}
	if want, got := strings.TrimSpace(g.EffectiveTargetDigest), strings.TrimSpace(actualDigest); want != "" && (got == "" || want != got) {
		return NewDomainError(ErrCodeInvalidState, "merge approval grant effective target digest mismatch", map[string]any{"reason": "effective_target_digest_mismatch", "grantId": g.ID, "grantDigest": want, "actualDigest": got})
	}
	return nil
}

type SapPrMergeJob struct {
	JobID                      string `json:"jobId"`
	CommitOID                  string `json:"commitOid,omitempty"`
	State                      string `json:"state"`
	Phase                      string `json:"phase,omitempty"`
	Label                      string `json:"label,omitempty"`
	CompletedSteps             int    `json:"completedSteps,omitempty"`
	TotalSteps                 int    `json:"totalSteps,omitempty"`
	Pct                        int    `json:"pct,omitempty"`
	ResumeAttempt              int    `json:"resumeAttempt,omitempty"`
	MaxResumeAttempts          int    `json:"maxResumeAttempts,omitempty"`
	Transport                  string `json:"transport,omitempty"`
	CreatedTransport           string `json:"createdTransport,omitempty"`
	PendingTransportCreate     bool   `json:"pendingTransportCreate,omitempty"`
	TransportCreateAttemptedAt string `json:"transportCreateAttemptedAt,omitempty"`
	StartedAt                  string `json:"startedAt,omitempty"`
	FinishedAt                 string `json:"finishedAt,omitempty"`
	ErrorCode                  string `json:"errorCode,omitempty"`
	ErrorMessage               string `json:"errorMessage,omitempty"`
	PushReportID               string `json:"pushReportId,omitempty"`
}
type ReconcileStepStatus struct {
	StepIndex  int              `json:"stepIndex"`
	Identity   *StepIdentity    `json:"identity,omitempty"`
	ObjectKey  string           `json:"objectKey,omitempty"`
	Path       string           `json:"path,omitempty"`
	Outcome    ReconcileOutcome `json:"outcome,omitempty"`
	State      string           `json:"state"`
	CTS        *CTSEvidence     `json:"cts,omitempty"`
	InE071     bool             `json:"inE071,omitempty"`
	ActualETag string           `json:"actualEtag,omitempty"`
	Reason     string           `json:"reason,omitempty"`
}
type PendingCheckpoint struct {
	CommitOID      string                `json:"commitOid"`
	Transport      string                `json:"transport,omitempty"`
	ConfirmedAt    string                `json:"confirmedAt"`
	MergedBy       *SapPrActor           `json:"mergedBy,omitempty"`
	CompletedSteps int                   `json:"completedSteps,omitempty"`
	TotalSteps     int                   `json:"totalSteps,omitempty"`
	StepStates     []string              `json:"stepStates,omitempty"`
	VerifiedNoOp   bool                  `json:"verifiedNoOp,omitempty"`
	WriteResults   []StepWriteResult     `json:"writeResults,omitempty"`
	UpdatedETags   map[string]string     `json:"updatedEtags,omitempty"`
	StepCTS        map[int]CTSEvidence   `json:"stepCts,omitempty"`
	StepStatuses   []ReconcileStepStatus `json:"stepStatuses,omitempty"`
	PushReported   bool                  `json:"pushReported,omitempty"`
	PushReportID   string                `json:"pushReportId,omitempty"`
	Attempts       int                   `json:"attempts,omitempty"`
	LastAttemptAt  string                `json:"lastAttemptAt,omitempty"`
	LastErrorCode  string                `json:"lastErrorCode,omitempty"`
	LastError      string                `json:"lastError,omitempty"`
}
type ReconcileReport struct {
	Outcome        string                `json:"outcome,omitempty"`
	CheckedAt      string                `json:"checkedAt"`
	CommitOID      string                `json:"commitOid,omitempty"`
	InSync         bool                  `json:"inSync"`
	RecordedSteps  int                   `json:"recordedSteps,omitempty"`
	RemainingSteps int                   `json:"remainingSteps,omitempty"`
	UnknownSteps   int                   `json:"unknownSteps,omitempty"`
	ConflictReason string                `json:"conflictReason,omitempty"`
	DriftedObjects []string              `json:"driftedObjects,omitempty"`
	StepStatuses   []ReconcileStepStatus `json:"stepStatuses,omitempty"`
	Summary        string                `json:"summary,omitempty"`
	Details        map[string]any        `json:"details,omitempty"`
}
type SapPullRequest struct {
	ID                         string              `json:"id"`
	Number                     int                 `json:"number"`
	WorkspaceID                string              `json:"workspaceId"`
	OwnerThreadID              string              `json:"ownerThreadId,omitempty"`
	WorktreePath               string              `json:"worktreePath,omitempty"`
	Branch                     string              `json:"branch,omitempty"`
	ProfileID                  string              `json:"profileId"`
	BaseEnv                    string              `json:"baseEnv"`
	Title                      string              `json:"title"`
	Body                       string              `json:"body,omitempty"`
	State                      PrState             `json:"state"`
	IsDraft                    bool                `json:"isDraft,omitempty"`
	DependsOn                  string              `json:"dependsOn,omitempty"`
	DependsOnNumber            int                 `json:"dependsOnNumber,omitempty"`
	RequestedTransport         string              `json:"requestedTransport,omitempty"`
	ResolvedTransport          string              `json:"resolvedTransport,omitempty"`
	PendingTransportCreate     bool                `json:"pendingTransportCreate,omitempty"`
	TransportCreateAttemptedAt string              `json:"transportCreateAttemptedAt,omitempty"`
	TransportDescription       string              `json:"transportDescription,omitempty"`
	BaseBaseline               map[string]string   `json:"baseBaseline,omitempty"`
	SyncedTargetFiles          map[string]string   `json:"syncedTargetFiles,omitempty"`
	StepBaseETags              map[string]string   `json:"stepBaseEtags,omitempty"`
	StepExpectedAfterETags     map[string]string   `json:"stepExpectedAfterEtags,omitempty"`
	HeadCommitOID              string              `json:"headCommitOid,omitempty"`
	Commits                    []SapPrCommit       `json:"commits"`
	Checks                     []SapPrCheck        `json:"checks,omitempty"`
	Comments                   []SapPrComment      `json:"comments,omitempty"`
	ReviewThreads              []SapPrReviewThread `json:"reviewThreads,omitempty"`
	ReviewDecision             string              `json:"reviewDecision,omitempty"`
	ActiveJobID                string              `json:"activeJobId,omitempty"`
	ExecutionEpoch             uint64              `json:"executionEpoch,omitempty"`
	RecoveryBlock              *RecoveryBlock      `json:"recoveryBlock,omitempty"`
	SapConfirmedAt             string              `json:"sapConfirmedAt,omitempty"`
	PendingCheckpoint          *PendingCheckpoint  `json:"pendingCheckpoint,omitempty"`
	ApprovalGrant              *MergeApprovalGrant `json:"approvalGrant,omitempty"`
	LastMergeJob               *SapPrMergeJob      `json:"lastMergeJob,omitempty"`
	LastReconcile              *ReconcileReport    `json:"lastReconcile,omitempty"`
	PostAtc                    *SapPrPostAtcResult `json:"postAtc,omitempty"`
	LegacyPlanIDs              []string            `json:"legacyPlanIds,omitempty"`
	Author                     SapPrActor          `json:"author,omitempty"`
	MergedBy                   *SapPrActor         `json:"mergedBy,omitempty"`
	CreatedAt                  string              `json:"createdAt"`
	UpdatedAt                  string              `json:"updatedAt"`
	MergedAt                   string              `json:"mergedAt,omitempty"`
	ClosedAt                   string              `json:"closedAt,omitempty"`
}
type StackLayer struct {
	PrID      string  `json:"prId"`
	PrNumber  int     `json:"prNumber"`
	Title     string  `json:"title"`
	State     PrState `json:"state"`
	Depth     int     `json:"depth"`
	DependsOn string  `json:"dependsOn,omitempty"`
	IsCurrent bool    `json:"isCurrent,omitempty"`
}
type PullRequestStack struct {
	Base   string       `json:"base"`
	Layers []StackLayer `json:"layers"`
}
type PullRequestStackMembership struct {
	PrID            string   `json:"prId"`
	RootPrID        string   `json:"rootPrId"`
	Depth           int      `json:"depth"`
	TotalInChain    int      `json:"totalInChain"`
	ParentPrID      string   `json:"parentPrId,omitempty"`
	ParentPrNumber  int      `json:"parentPrNumber,omitempty"`
	ParentState     PrState  `json:"parentState,omitempty"`
	ChildPrIDs      []string `json:"childPrIds,omitempty"`
	BlockedByParent bool     `json:"blockedByParent"`
}

func clonePendingCheckpoint(pc *PendingCheckpoint) *PendingCheckpoint {
	if pc == nil {
		return nil
	}
	cp := *pc
	if pc.MergedBy != nil {
		mb := *pc.MergedBy
		cp.MergedBy = &mb
	}
	cp.StepStates, cp.WriteResults, cp.UpdatedETags, cp.StepCTS, cp.StepStatuses = slices.Clone(pc.StepStates), cloneStepWriteResults(pc.WriteResults), cloneStringMap(pc.UpdatedETags), cloneStepCTSMap(pc.StepCTS), cloneReconcileStepStatuses(pc.StepStatuses)
	return &cp
}
func cloneStepWriteResults(in []StepWriteResult) []StepWriteResult {
	if len(in) == 0 {
		return nil
	}
	out := make([]StepWriteResult, len(in))
	for i, wr := range in {
		if wr.CTS != nil {
			cts := wr.CTS.Normalized()
			wr.CTS = &cts
		}
		wr.ReadbackLines = slices.Clone(wr.ReadbackLines)
		if len(wr.ReadbackLocals) > 0 {
			loc := make(map[string][]string, len(wr.ReadbackLocals))
			for k, v := range wr.ReadbackLocals {
				loc[k] = slices.Clone(v)
			}
			wr.ReadbackLocals = loc
		}
		out[i] = wr
	}
	return out
}
func cloneStepCTSMap(in map[int]CTSEvidence) map[int]CTSEvidence {
	if len(in) == 0 {
		return nil
	}
	out := make(map[int]CTSEvidence, len(in))
	for k, v := range in {
		out[k] = v.Normalized()
	}
	return out
}
func cloneReconcileStepStatuses(in []ReconcileStepStatus) []ReconcileStepStatus {
	if len(in) == 0 {
		return nil
	}
	out := make([]ReconcileStepStatus, len(in))
	for i, st := range in {
		if st.Identity != nil {
			id := *st.Identity
			st.Identity = &id
		}
		if st.CTS != nil {
			cts := st.CTS.Normalized()
			st.CTS = &cts
		}
		out[i] = st
	}
	return out
}
func (pr *SapPullRequest) HeadCommit() *SapPrCommit {
	if pr == nil || len(pr.Commits) == 0 {
		return nil
	}
	for i := len(pr.Commits) - 1; pr.HeadCommitOID != "" && i >= 0; i-- {
		if pr.Commits[i].OID == pr.HeadCommitOID {
			return &pr.Commits[i]
		}
	}
	return &pr.Commits[len(pr.Commits)-1]
}
func (pr *SapPullRequest) fsmSnapshot(grantID string, grantValid bool, block *RecoveryBlock, resumeAttempt, maxResume int) fsm.Snapshot {
	if pr == nil {
		return fsm.Snapshot{}
	}
	var fb *fsm.RecoveryBlock
	if block != nil {
		blocked := make([]int, len(block.BlockedSteps))
		for i, st := range block.BlockedSteps {
			blocked[i] = st.Index
		}
		fb = &fsm.RecoveryBlock{
			Active: block.Active, Reason: fsm.RecoveryBlockReason(block.Reason), ErrorCode: block.ErrorCode,
			Summary: block.Summary, CommitOID: block.CommitOID, Transport: block.Transport, JobID: block.JobID,
			RecordedSteps: block.RecordedSteps, RemainingSteps: block.RemainingSteps, UnknownSteps: block.UnknownSteps, BlockedSteps: blocked,
		}
	}
	return fsm.Snapshot{
		PRID: pr.ID, PRNumber: pr.Number, WorkspaceID: pr.WorkspaceID, ProfileID: pr.ProfileID,
		CommitOID: pr.HeadCommitOID, State: fsm.PrState(pr.State), IsDraft: pr.IsDraft,
		ExecutionEpoch: pr.ExecutionEpoch, ActiveJobID: pr.ActiveJobID,
		ActiveGrantID: strings.TrimSpace(grantID), GrantValid: grantValid,
		RecoveryBlock: fb, HasPendingTransportCreate: pr.PendingTransportCreate,
		RequestedTransport: pr.RequestedTransport, ResolvedTransport: pr.ResolvedTransport,
		ResumeAttempt: resumeAttempt, MaxResumeAttempts: maxResume,
	}
}
