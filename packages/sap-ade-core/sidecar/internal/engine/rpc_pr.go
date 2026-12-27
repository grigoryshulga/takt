package engine

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"

	"sap-ade-sidecar/internal/jobs"
	"sap-ade-sidecar/internal/protocol"
	"sap-ade-sidecar/internal/sappr"
	"sap-ade-sidecar/internal/views"
)

func mapSlice[T, U any](in []T, fn func(T) U) []U {
	out := make([]U, len(in))
	for i, v := range in {
		out[i] = fn(v)
	}
	return out
}

func (e *Engine) registerPrRPCs() {
	e.registerRPCMap(map[string]rpcHandler{
		"sap.pr.list": e.rpcPrList, "sap.pr.get": e.rpcPrGet, "sap.pr.activity": e.rpcPrActivity,
		"sap.pr.diff": e.rpcPrDiff, "sap.pr.diffFileContents": e.rpcPrDiffFileContents,
		"sap.pr.recheck": e.rpcPrRecheck, "sap.pr.syncBaseline": e.rpcPrSyncBaseline,
		"sap.pr.update": e.rpcPrUpdate, "sap.pr.comment": e.rpcPrComment, "sap.pr.submitReview": e.rpcPrSubmitReview,
		"sap.pr.replyThread": e.rpcPrReplyThread, "sap.pr.resolveThread": e.rpcPrResolveThread,
		"sap.pr.close": e.rpcPrClose, "sap.pr.postAtcRerun": e.rpcPrPostAtcRerun,
		"sap.pr.merge": e.rpcPrMerge, "sap.pr.reconcile": e.rpcPrReconcile,
		"sap.pr.resumeMerge": e.rpcPrResumeMerge, "sap.pr.acceptSapState": e.rpcPrAcceptSapState,
	})
}

func requireHumanSurface(caller *protocol.RpcCaller, action string) error {
	if caller == nil {
		return sappr.NewDomainError(sappr.ErrCodeForbidden, fmt.Sprintf("Действие %s доступно только пользователю в интерактивном UI (caller не задан).", action), map[string]any{"action": action, "reason": "missing_caller"})
	}
	if surface := strings.TrimSpace(caller.Surface); surface == "" || strings.EqualFold(surface, "agent") {
		return sappr.NewDomainError(sappr.ErrCodeForbidden, fmt.Sprintf("Действие %s запрещено для агентской поверхности (ADR-0003).", action), map[string]any{"action": action, "surface": surface, "reason": "agent_surface_forbidden"})
	}
	return nil
}

func actorFromCaller(caller *protocol.RpcCaller, fallbackKind, fallbackName string) sappr.SapPrActor {
	if caller == nil {
		return sappr.SapPrActor{Kind: fallbackKind, ID: fallbackName, Name: fallbackName}
	}
	kind := "user"
	if strings.EqualFold(strings.TrimSpace(caller.Surface), "agent") {
		kind = "agent"
	}
	name := cmp.Or(strings.TrimSpace(caller.Surface), fallbackName)
	return sappr.SapPrActor{Kind: kind, ID: name, Name: name}
}

type prLocatorInput struct {
	PrID, Repository, ProfileID, WorkspaceID, WorkspaceRoot string
	Number, PrNumber                                        int
}

func (loc prLocatorInput) effectiveNumber() int { return cmp.Or(loc.Number, loc.PrNumber) }
func (loc prLocatorInput) effectiveProfileID() string {
	return cmp.Or(strings.TrimSpace(loc.ProfileID), parseSapPrProfileID(loc.Repository))
}

func (e *Engine) lookupPR(ctx context.Context, loc prLocatorInput, fallbackProfileID string) (*sappr.SapPullRequest, error) {
	if e.prMgr == nil {
		return nil, errors.New("SAP PR subsystem is not initialized")
	}
	if id := strings.TrimSpace(loc.PrID); id != "" {
		return e.prMgr.Get(ctx, id)
	}
	num := loc.effectiveNumber()
	if num <= 0 {
		return nil, sappr.NewDomainError(sappr.ErrCodeInvalidState, "Укажите prId или number для SAP PR.", nil)
	}
	profID := cmp.Or(loc.effectiveProfileID(), strings.TrimSpace(fallbackProfileID))
	if profID == "" && strings.TrimSpace(loc.WorkspaceID) != "" {
		if saved, err := e.loadBinding(ctx, loc.WorkspaceID); err == nil && saved != nil {
			profID = strings.TrimSpace(saved.Profile.ID)
		}
	}
	if profID != "" {
		return e.prMgr.GetByNumber(ctx, profID, num)
	}
	all, err := e.prMgr.List(ctx, sappr.ListFilter{})
	if err != nil {
		return nil, err
	}
	var match *sappr.SapPullRequest
	for _, pr := range all {
		if pr != nil && pr.Number == num {
			if match != nil {
				return nil, sappr.NewDomainError(sappr.ErrCodeTargetAmbiguous, fmt.Sprintf("Найдено несколько PR#%d в разных SAP-профилях; укажите profileId или prId.", num), nil)
			}
			match = pr
		}
	}
	if match == nil {
		return nil, sappr.NewDomainError(sappr.ErrCodeNotFound, fmt.Sprintf("SAP PR #%d не найден.", num), nil)
	}
	return match, nil
}

func (e *Engine) resolvePR(ctx context.Context, loc prLocatorInput, caller *protocol.RpcCaller) (*sappr.SapPullRequest, error) {
	effectiveCaller := cmp.Or(caller, callerFocusFromContext(ctx))
	resolved, err := e.ResolvePRInScope(ctx, PRScopeRequest{
		Locator:                    loc,
		Caller:                     effectiveCaller,
		Mode:                       PRScopeExecute,
		RequireProfile:             true,
		RequireCallerContext:       true,
		AllowDifferentCallerThread: !isAgentCaller(effectiveCaller),
	})
	if err != nil {
		return nil, err
	}
	return resolved.PR, nil
}

type (
	sapPrActorWire struct {
		Login     string `json:"login"`
		Name      string `json:"name,omitempty"`
		AvatarURL string `json:"avatarUrl,omitempty"`
		IsBot     bool   `json:"isBot,omitempty"`
	}
	sapPrTouchedObjectWire struct {
		Pgmid       string `json:"pgmid,omitempty"`
		ObjectType  string `json:"objectType"`
		ObjectName  string `json:"objectName"`
		PackageName string `json:"packageName,omitempty"`
	}
	sapPrCommitWire struct {
		OID            string                   `json:"oid"`
		ContentHash    string                   `json:"contentHash"`
		Seq            int                      `json:"seq"`
		ParentOID      string                   `json:"parentOid,omitempty"`
		Title          string                   `json:"title"`
		Body           string                   `json:"body,omitempty"`
		Timestamp      string                   `json:"timestamp"`
		Author         *sapPrActorWire          `json:"author"`
		TouchedObjects []sapPrTouchedObjectWire `json:"touchedObjects"`
		ReplaceSteps   bool                     `json:"replaceSteps,omitempty"`
		Additions      int                      `json:"additions"`
		Deletions      int                      `json:"deletions"`
		ChangedFiles   int                      `json:"changedFiles"`
	}
	sapPrCheckWire struct {
		ID          string         `json:"id"`
		Name        string         `json:"name"`
		Status      string         `json:"status"`
		Description string         `json:"description,omitempty"`
		Reason      string         `json:"reason,omitempty"`
		URL         string         `json:"url,omitempty"`
		Required    bool           `json:"required"`
		Log         string         `json:"log,omitempty"`
		Details     map[string]any `json:"details,omitempty"`
		Rerunnable  bool           `json:"rerunnable"`
	}
	sapPrReasonsWire struct {
		Stale                  bool     `json:"stale"`
		Conflict               bool     `json:"conflict,omitempty"`
		ForeignLock            bool     `json:"foreignLock,omitempty"`
		LockedByOtherTransport bool     `json:"lockedByOtherTransport,omitempty"`
		BlockedReason          string   `json:"blockedReason,omitempty"`
		ForeignTransport       string   `json:"foreignTransport,omitempty"`
		ConflictingObjects     []string `json:"conflictingObjects,omitempty"`
	}
	sapPrCommentWire struct {
		ID          string          `json:"id"`
		Kind        string          `json:"kind,omitempty"`
		Author      *sapPrActorWire `json:"author"`
		Body        string          `json:"body"`
		CreatedAt   string          `json:"createdAt"`
		EditedAt    string          `json:"editedAt,omitempty"`
		Path        string          `json:"path,omitempty"`
		ReviewState string          `json:"reviewState,omitempty"`
	}
	sapPrReviewThreadWire struct {
		ID         string             `json:"id"`
		Path       string             `json:"path"`
		Line       int                `json:"line"`
		Side       string             `json:"side"`
		IsResolved bool               `json:"isResolved"`
		IsOutdated bool               `json:"isOutdated"`
		Comments   []sapPrCommentWire `json:"comments"`
		CanResolve bool               `json:"canResolve"`
	}
	sapPrMergeJobWire struct {
		JobID                      string `json:"jobId"`
		State                      string `json:"state"`
		Phase                      string `json:"phase,omitempty"`
		Label                      string `json:"label,omitempty"`
		CompletedSteps             int    `json:"completedSteps,omitempty"`
		TotalSteps                 int    `json:"totalSteps,omitempty"`
		Pct                        int    `json:"pct,omitempty"`
		ResumeAttempt              int    `json:"resumeAttempt,omitempty"`
		MaxResumeAttempts          int    `json:"maxResumeAttempts,omitempty"`
		CreatedTransport           string `json:"createdTransport,omitempty"`
		PendingTransportCreate     bool   `json:"pendingTransportCreate,omitempty"`
		TransportCreateAttemptedAt string `json:"transportCreateAttemptedAt,omitempty"`
		ErrorCode                  string `json:"errorCode,omitempty"`
		ErrorMessage               string `json:"errorMessage,omitempty"`
		PushReportID               string `json:"pushReportId,omitempty"`
	}
	sapPrReconcileReportWire struct {
		Outcome        string `json:"outcome,omitempty"`
		Summary        string `json:"summary,omitempty"`
		RecordedSteps  int    `json:"recordedSteps,omitempty"`
		RemainingSteps int    `json:"remainingSteps,omitempty"`
		UnknownSteps   int    `json:"unknownSteps,omitempty"`
		ConflictReason string `json:"conflictReason,omitempty"`
		CheckedAt      string `json:"checkedAt"`
	}
	sapPrPendingCheckpointWire struct {
		CommitOID      string `json:"commitOid,omitempty"`
		Transport      string `json:"transport,omitempty"`
		ConfirmedAt    string `json:"confirmedAt"`
		CompletedSteps int    `json:"completedSteps,omitempty"`
		TotalSteps     int    `json:"totalSteps,omitempty"`
		Attempts       int    `json:"attempts,omitempty"`
		LastAttemptAt  string `json:"lastAttemptAt,omitempty"`
		LastErrorCode  string `json:"lastErrorCode,omitempty"`
		LastError      string `json:"lastError,omitempty"`
	}
	sapPrStackWire struct {
		Base       string                            `json:"base"`
		Layers     []sappr.StackLayer                `json:"layers"`
		Membership *sappr.PullRequestStackMembership `json:"membership,omitempty"`
	}
	sapPullRequestRecordWire struct {
		SchemaVersion              int                         `json:"schemaVersion"`
		ID                         string                      `json:"id"`
		Number                     int                         `json:"number"`
		Repository                 string                      `json:"repository"`
		WorkspaceID                string                      `json:"workspaceId"`
		OwnerThreadID              string                      `json:"ownerThreadId,omitempty"`
		WorktreePath               string                      `json:"worktreePath,omitempty"`
		Branch                     string                      `json:"branch,omitempty"`
		BaseEnv                    string                      `json:"baseEnv"`
		ProfileID                  string                      `json:"profileId"`
		DependsOnPrID              *string                     `json:"dependsOnPrId"`
		DependsOnNumber            int                         `json:"dependsOnNumber,omitempty"`
		Title                      string                      `json:"title"`
		Body                       string                      `json:"body"`
		State                      string                      `json:"state"`
		IsDraft                    bool                        `json:"isDraft"`
		Transport                  string                      `json:"transport,omitempty"`
		ResolvedTransport          string                      `json:"resolvedTransport,omitempty"`
		PendingTransportCreate     bool                        `json:"pendingTransportCreate,omitempty"`
		TransportCreateAttemptedAt string                      `json:"transportCreateAttemptedAt,omitempty"`
		HeadCommitOID              string                      `json:"headCommitOid"`
		Commits                    []sapPrCommitWire           `json:"commits"`
		Checks                     []sapPrCheckWire            `json:"checks"`
		Comments                   []sapPrCommentWire          `json:"comments"`
		ReviewThreads              []sapPrReviewThreadWire     `json:"reviewThreads"`
		ActiveJobID                string                      `json:"activeJobId,omitempty"`
		SapConfirmedAt             string                      `json:"sapConfirmedAt,omitempty"`
		PendingCheckpoint          *sapPrPendingCheckpointWire `json:"pendingCheckpoint,omitempty"`
		MergeJob                   *sapPrMergeJobWire          `json:"mergeJob,omitempty"`
		ReconcileReport            *sapPrReconcileReportWire   `json:"reconcileReport,omitempty"`
		PostAtc                    *views.SapPrPostAtcResult   `json:"postAtc,omitempty"`
		BlockedByPostAtc           *sappr.SapPrPostAtcBlocker  `json:"blockedByPostAtc,omitempty"`
		Reasons                    *sapPrReasonsWire           `json:"reasons,omitempty"`
		Stack                      *sapPrStackWire             `json:"stack,omitempty"`
		Author                     *sapPrActorWire             `json:"author"`
		MergedBy                   *sapPrActorWire             `json:"mergedBy,omitempty"`
		Additions                  int                         `json:"additions"`
		Deletions                  int                         `json:"deletions"`
		ChangedFiles               int                         `json:"changedFiles"`
		PlanStepCount              int                         `json:"planStepCount,omitempty"`
		ReviewDecision             string                      `json:"reviewDecision,omitempty"`
		CreatedAt                  string                      `json:"createdAt"`
		UpdatedAt                  string                      `json:"updatedAt"`
		MergedAt                   string                      `json:"mergedAt,omitempty"`
		ClosedAt                   string                      `json:"closedAt,omitempty"`
	}
	sapPrReviewInlineCommentWire struct {
		ThreadID string `json:"threadId"`
		Path     string `json:"path"`
		Line     int    `json:"line"`
		Side     string `json:"side"`
		Body     string `json:"body"`
	}
)

func toSapPrActorWire(a *sappr.SapPrActor) *sapPrActorWire {
	if a == nil {
		return nil
	}
	fallback := "user"
	if a.Kind == "agent" || a.Kind == "system" {
		fallback = a.Kind
	}
	login := cmp.Or(strings.TrimSpace(a.ID), strings.TrimSpace(a.Name), fallback)
	return &sapPrActorWire{Login: login, Name: cmp.Or(strings.TrimSpace(a.Name), login), IsBot: a.Kind == "agent" || a.Kind == "system"}
}

func toSapPrCommitWire(c sappr.SapPrCommit, seq int) sapPrCommitWire {
	author := c.Author
	return sapPrCommitWire{
		OID: c.OID, ContentHash: c.ContentHash, Seq: seq, ParentOID: c.ParentOID,
		Title: cmp.Or(strings.TrimSpace(c.Title), strings.TrimSpace(c.Message)), Body: c.Body, Timestamp: c.CreatedAt,
		Author: toSapPrActorWire(&author), ReplaceSteps: c.ReplaceSteps, Additions: c.Additions, Deletions: c.Deletions, ChangedFiles: c.ChangedFiles,
		TouchedObjects: mapSlice(c.TouchedObjects, func(o sappr.SapPrObjectRef) sapPrTouchedObjectWire {
			return sapPrTouchedObjectWire{ObjectType: o.ObjectType, ObjectName: o.ObjectName, PackageName: o.Package}
		}),
	}
}

func applyPrReasonsFromSignal(out *sapPrReasonsWire, code, summary string, details map[string]any, fallbackObjKey bool) bool {
	if sappr.IsForeignLockReason(code) || boolFromMap(details, "foreignLock") || sappr.IsForeignLockReason(summary) {
		out.ForeignLock, out.LockedByOtherTransport, out.BlockedReason, out.ForeignTransport = true, true, sappr.CheckReasonForeignLock, strFromMap(details, "foreignTransport")
		return true
	}
	if sappr.IsStaleSourceReason(code) || boolFromMap(details, "stale") || sappr.IsStaleSourceReason(summary) {
		out.Stale, out.BlockedReason = true, sappr.CheckReasonStaleSource
		if boolFromMap(details, "conflict") {
			out.Conflict, out.BlockedReason = true, "conflict"
		}
		if details != nil {
			out.ConflictingObjects = uniqueStrings(stringSliceFromAny(details["conflictingObjects"]), true, false)
			if fallbackObjKey && len(out.ConflictingObjects) == 0 {
				if objKey := strFromMap(details, "objectKey"); objKey != "" {
					out.ConflictingObjects = []string{objKey}
				}
			}
		}
		return true
	}
	return false
}

func computeSapPrReasons(pr *sappr.SapPullRequest) *sapPrReasonsWire {
	out := &sapPrReasonsWire{}
	if pr == nil {
		return out
	}
	hasFreshPreflight := false
	for _, c := range pr.Checks {
		if c.Kind != sappr.CheckKindPreflightEtag || (c.CommitOID != "" && pr.HeadCommitOID != "" && c.CommitOID != pr.HeadCommitOID) {
			continue
		}
		if c.Status == sappr.CheckStatusFailure && applyPrReasonsFromSignal(out, c.Reason, c.Summary, c.Details, true) {
			return out
		}
		if c.Status == sappr.CheckStatusSuccess || c.Status == sappr.CheckStatusSkipped {
			hasFreshPreflight = true
		}
	}
	if hasFreshPreflight {
		return out
	}
	if r := pr.LastReconcile; r != nil && (r.CommitOID == "" || r.CommitOID == pr.HeadCommitOID) && applyPrReasonsFromSignal(out, r.ConflictReason, r.Summary, r.Details, false) {
		return out
	}
	if j := pr.LastMergeJob; j != nil && (j.CommitOID == "" || j.CommitOID == pr.HeadCommitOID) {
		applyPrReasonsFromSignal(out, j.ErrorCode, j.ErrorMessage, nil, false)
	}
	return out
}

func mapCheckStatusToWire(status string, blocking bool) string {
	switch s := strings.ToLower(strings.TrimSpace(status)); s {
	case sappr.CheckStatusPending, sappr.CheckStatusRunning:
		return "pending"
	case sappr.CheckStatusSuccess, sappr.CheckStatusFailure, sappr.CheckStatusSkipped, "action-required", "cancelled", "neutral":
		return s
	case sappr.CheckStatusWarning:
		if blocking {
			return "action-required"
		}
	}
	return "neutral"
}

func toSapPrCheckWire(c sappr.SapPrCheck) sapPrCheckWire {
	logText := ""
	if len(c.Details) > 0 {
		if raw, err := json.Marshal(c.Details); err == nil {
			logText = string(raw)
		}
	}
	name := cmp.Or(map[string]string{
		sappr.CheckKindSyntaxArch: "Синтаксис и архитектура", sappr.CheckKindPreflightEtag: "Актуальность в SAP (ETag)",
		sappr.CheckKindATCGate: "ATC-проверка", sappr.CheckKindWorktreeOverlap: "Пересечение с другими PR",
		sappr.CheckKindStackDependency: "Зависимость стека PR",
	}[c.Kind], c.Kind)
	return sapPrCheckWire{
		ID: c.Kind, Name: name, Status: mapCheckStatusToWire(c.Status, c.Blocking),
		Description: c.Summary, Reason: c.Reason, Required: c.Blocking, Log: logText, Details: c.Details, Rerunnable: true,
	}
}

func toSapPrCommentWire(c sappr.SapPrComment) sapPrCommentWire {
	author, editedAt := c.Author, ""
	if c.UpdatedAt != "" && c.UpdatedAt != c.CreatedAt {
		editedAt = c.UpdatedAt
	}
	return sapPrCommentWire{ID: c.ID, Kind: c.Kind, Author: toSapPrActorWire(&author), Body: c.Body, CreatedAt: c.CreatedAt, EditedAt: editedAt, Path: c.Path, ReviewState: c.ReviewState}
}

func normalizeReviewSide(side string) string {
	if s := strings.ToLower(strings.TrimSpace(side)); s == "left" || s == "old" {
		return "left"
	}
	return "right"
}

func toSapPrReviewThreadWire(t sappr.SapPrReviewThread, headCommitOID string) sapPrReviewThreadWire {
	return sapPrReviewThreadWire{
		ID: t.ID, Path: t.Path, Line: t.Line, Side: normalizeReviewSide(t.Side), IsResolved: t.Resolved,
		IsOutdated: t.CommitOID != "" && headCommitOID != "" && t.CommitOID != headCommitOID,
		Comments:   mapSlice(t.Comments, toSapPrCommentWire), CanResolve: true,
	}
}

func toSapPullRequestRecord(pr *sappr.SapPullRequest) sapPullRequestRecordWire {
	if pr == nil {
		return sapPullRequestRecordWire{SchemaVersion: 1}
	}
	commits := make([]sapPrCommitWire, len(pr.Commits))
	for i, c := range pr.Commits {
		commits[i] = toSapPrCommitWire(c, i+1)
	}
	var mergeJob *sapPrMergeJobWire
	activeJobID := pr.ActiveJobID
	if mj := pr.LastMergeJob; mj != nil {
		mergeJob = &sapPrMergeJobWire{
			JobID: mj.JobID, State: mj.State, Phase: mj.Phase, Label: mj.Label, CompletedSteps: mj.CompletedSteps,
			TotalSteps: mj.TotalSteps, Pct: mj.Pct, ResumeAttempt: mj.ResumeAttempt, MaxResumeAttempts: mj.MaxResumeAttempts,
			CreatedTransport: mj.CreatedTransport, PendingTransportCreate: mj.PendingTransportCreate,
			TransportCreateAttemptedAt: mj.TransportCreateAttemptedAt, ErrorCode: mj.ErrorCode,
			ErrorMessage: mj.ErrorMessage, PushReportID: mj.PushReportID,
		}
		if activeJobID == "" && (mj.State == "queued" || mj.State == "running") {
			activeJobID = mj.JobID
		}
	}
	var rec *sapPrReconcileReportWire
	if r := pr.LastReconcile; r != nil {
		rec = &sapPrReconcileReportWire{Outcome: r.Outcome, Summary: r.Summary, RecordedSteps: r.RecordedSteps, RemainingSteps: r.RemainingSteps, UnknownSteps: r.UnknownSteps, ConflictReason: r.ConflictReason, CheckedAt: r.CheckedAt}
	}
	var pendingCP *sapPrPendingCheckpointWire
	if pc := pr.PendingCheckpoint; pc != nil {
		pendingCP = &sapPrPendingCheckpointWire{CommitOID: pc.CommitOID, Transport: pc.Transport, ConfirmedAt: pc.ConfirmedAt, CompletedSteps: pc.CompletedSteps, TotalSteps: pc.TotalSteps, Attempts: pc.Attempts, LastAttemptAt: pc.LastAttemptAt, LastErrorCode: pc.LastErrorCode, LastError: pc.LastError}
	}
	var additions, deletions, changedFiles int
	if head := pr.HeadCommit(); head != nil {
		additions, deletions, changedFiles = head.Additions, head.Deletions, head.ChangedFiles
	}
	author := pr.Author
	return sapPullRequestRecordWire{
		SchemaVersion: 1, ID: pr.ID, Number: pr.Number, Repository: sapPrRepositoryForProfile(pr.ProfileID),
		WorkspaceID: pr.WorkspaceID, OwnerThreadID: pr.OwnerThreadID, WorktreePath: pr.WorktreePath, Branch: pr.Branch,
		BaseEnv: pr.BaseEnv, ProfileID: pr.ProfileID, DependsOnPrID: nonEmptyStrPtr(pr.DependsOn), Title: pr.Title, Body: pr.Body,
		State: string(pr.State), IsDraft: pr.IsDraft, Transport: pr.RequestedTransport, ResolvedTransport: pr.ResolvedTransport,
		PendingTransportCreate: pr.PendingTransportCreate, TransportCreateAttemptedAt: pr.TransportCreateAttemptedAt,
		HeadCommitOID: pr.HeadCommitOID, Commits: commits, Checks: mapSlice(pr.Checks, toSapPrCheckWire),
		Comments: mapSlice(pr.Comments, toSapPrCommentWire),
		ReviewThreads: mapSlice(pr.ReviewThreads, func(th sappr.SapPrReviewThread) sapPrReviewThreadWire {
			return toSapPrReviewThreadWire(th, pr.HeadCommitOID)
		}),
		ActiveJobID: activeJobID, SapConfirmedAt: pr.SapConfirmedAt, PendingCheckpoint: pendingCP, MergeJob: mergeJob,
		ReconcileReport: rec, PostAtc: pr.PostAtc, Reasons: computeSapPrReasons(pr), Author: toSapPrActorWire(&author),
		MergedBy: toSapPrActorWire(pr.MergedBy), Additions: additions, Deletions: deletions, ChangedFiles: changedFiles,
		ReviewDecision: pr.ReviewDecision, CreatedAt: pr.CreatedAt, UpdatedAt: pr.UpdatedAt, MergedAt: pr.MergedAt, ClosedAt: pr.ClosedAt,
	}
}

func unmarshalRPCParams(raw json.RawMessage, dst any) error {
	if trimmed := strings.TrimSpace(string(raw)); trimmed == "" || trimmed == "null" {
		return nil
	}
	if err := json.Unmarshal(raw, dst); err != nil {
		return sappr.NewDomainError(sappr.ErrCodeInvalidState, fmt.Sprintf("Некорректные параметры RPC: %v", err), nil)
	}
	return nil
}

type nullableString struct {
	Set   bool
	Value string
}

func (n *nullableString) UnmarshalJSON(data []byte) error {
	n.Set = true
	trimmed := strings.TrimSpace(string(data))
	if trimmed == "null" || trimmed == "" {
		n.Value = ""
		return nil
	}
	var s string
	if json.Unmarshal(data, &s) == nil {
		n.Value = s
		return nil
	}
	var num int
	if json.Unmarshal(data, &num) == nil {
		n.Value = strconv.Itoa(num)
		return nil
	}
	return fmt.Errorf("expected string, number, or null, got %s", trimmed)
}

func normalizeWireReviewDecision(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "approve", "approved":
		return "approved"
	case "request_changes", "request-changes", "changes_requested", "changes-requested":
		return "changes-requested"
	case "review_required", "review-required", "comment", "commented":
		return "review-required"
	default:
		return strings.TrimSpace(raw)
	}
}

func (e *Engine) buildPRRecord(ctx context.Context, pr *sappr.SapPullRequest, allByID map[string]*sappr.SapPullRequest, byProfile map[string]map[string]*sappr.SapPullRequest, missingParents map[string]struct{}, includePostAtcBlocker bool) sapPullRequestRecordWire {
	rec := toSapPullRequestRecord(pr)
	var stack *sappr.PullRequestStack
	var mem *sappr.PullRequestStackMembership
	if pr != nil && e.prMgr != nil {
		rec.Additions, rec.Deletions, rec.ChangedFiles = e.prMgr.DiffPRStats(ctx, pr)
		if depID := strings.TrimSpace(pr.DependsOn); depID != "" {
			if allByID != nil {
				if parent := allByID[depID]; parent != nil {
					rec.DependsOnNumber = parent.Number
				} else if _, missed := missingParents[depID]; !missed {
					if parent, err := e.prMgr.Get(ctx, depID); err == nil && parent != nil {
						allByID[depID], rec.DependsOnNumber = parent, parent.Number
					} else if missingParents != nil {
						missingParents[depID] = struct{}{}
					}
				}
			} else if parent, err := e.prMgr.Get(ctx, depID); err == nil && parent != nil {
				rec.DependsOnNumber = parent.Number
			}
		}
		if byProfile != nil {
			if profilePRs := byProfile[pr.ProfileID]; len(profilePRs) > 0 {
				stack, mem, _ = sappr.ComputeStackFromMap(profilePRs, pr.ID)
			}
		} else {
			stack, mem, _ = e.prMgr.ComputeStack(ctx, pr.ID)
		}
		if includePostAtcBlocker {
			if blocker, _ := e.postAtcBlockerForPR(ctx, pr); blocker != nil {
				rec.BlockedByPostAtc = blocker
			}
		}
	}
	if stack != nil && mem != nil && mem.TotalInChain > 1 {
		rec.Stack = &sapPrStackWire{Base: stack.Base, Layers: stack.Layers, Membership: mem}
	}
	if rec.ReviewDecision != "" {
		rec.ReviewDecision = normalizeWireReviewDecision(rec.ReviewDecision)
	}
	return rec
}

func (e *Engine) toSapPullRequestRecordWithParent(ctx context.Context, pr *sappr.SapPullRequest) sapPullRequestRecordWire {
	return e.buildPRRecord(ctx, pr, nil, nil, nil, true)
}

func (e *Engine) prWireResp(ctx context.Context, pr *sappr.SapPullRequest, extra map[string]any) map[string]any {
	rec := e.toSapPullRequestRecordWithParent(ctx, pr)
	out := map[string]any{"pr": rec, "pullRequest": rec}
	maps.Copy(out, extra)
	return out
}

func (e *Engine) reloadAndEmitPR(ctx context.Context, pr *sappr.SapPullRequest) *sappr.SapPullRequest {
	updated, _ := e.prMgr.Get(ctx, pr.ID)
	if updated == nil {
		updated = pr
	}
	e.emitPrChanged(updated)
	return updated
}

func (e *Engine) closePRWithReason(ctx context.Context, prID string, actor sappr.SapPrActor, reason string, strictCommentErr bool) (*sappr.SapPullRequest, error) {
	updated, affectedChildren, err := e.prMgr.Close(ctx, prID)
	if err != nil {
		return nil, err
	}
	if r := strings.TrimSpace(reason); r != "" {
		if _, cErr := e.prMgr.AddComment(ctx, prID, actor, r); cErr != nil && strictCommentErr {
			return nil, cErr
		}
		if reloaded, rErr := e.prMgr.Get(ctx, prID); rErr != nil && strictCommentErr {
			return nil, rErr
		} else if reloaded != nil {
			updated = reloaded
		}
	}
	e.emitPrChangedWithActor(updated, actor.Kind)
	for _, childID := range affectedChildren {
		if childPR, cErr := e.prMgr.Get(ctx, childID); cErr != nil && strictCommentErr && !sappr.IsCode(cErr, sappr.ErrCodeNotFound) {
			return nil, cErr
		} else if childPR != nil {
			e.emitPrChanged(childPR)
		}
	}
	return updated, nil
}

func (e *Engine) resolvePRFromRPC(ctx context.Context, raw json.RawMessage, dst any, getLoc func() prLocatorInput, caller *protocol.RpcCaller, mode PRScopeMode) (*ResolvedPRScope, error) {
	if err := unmarshalRPCParams(raw, dst); err != nil {
		return nil, err
	}
	return e.ResolvePRInScope(ctx, PRScopeRequest{Locator: getLoc(), Caller: caller, Mode: mode})
}

func (e *Engine) rpcPrList(ctx context.Context, raw json.RawMessage, _ *protocol.RpcCaller) (any, error) {
	var in struct {
		Repository, ProfileID, WorkspaceID, State, Query, Search, Branch string
		States                                                           []string
		IncludeClosed                                                    *bool
		Limit                                                            int
	}
	if err := unmarshalRPCParams(raw, &in); err != nil {
		return nil, err
	}
	if e.prMgr == nil {
		return map[string]any{"prs": []sapPullRequestRecordWire{}, "total": 0, "truncated": false}, nil
	}
	profID := cmp.Or(strings.TrimSpace(in.ProfileID), parseSapPrProfileID(in.Repository))
	var stateExact sappr.PrState
	activeOnly := false
	switch sf := strings.ToLower(strings.TrimSpace(in.State)); sf {
	case "", "all":
		activeOnly = in.IncludeClosed != nil && !*in.IncludeClosed
	case "open":
		activeOnly = true
	default:
		stateExact = sappr.PrState(sf)
	}
	allPRs, err := e.prMgr.List(ctx, sappr.ListFilter{ProfileID: profID})
	if err != nil {
		return nil, err
	}
	allByID, byProfile := make(map[string]*sappr.SapPullRequest, len(allPRs)), map[string]map[string]*sappr.SapPullRequest{}
	for _, pr := range allPRs {
		if pr == nil {
			continue
		}
		allByID[pr.ID] = pr
		if byProfile[pr.ProfileID] == nil {
			byProfile[pr.ProfileID] = map[string]*sappr.SapPullRequest{}
		}
		byProfile[pr.ProfileID][pr.ID] = pr
	}
	wsFilter, branchFilter, searchQuery := strings.TrimSpace(in.WorkspaceID), strings.TrimSpace(in.Branch), strings.ToLower(strings.TrimSpace(cmp.Or(in.Query, in.Search)))
	out, missingParents, truncated := make([]sapPullRequestRecordWire, 0, len(allPRs)), map[string]struct{}{}, false
	for _, pr := range allPRs {
		if pr == nil || (wsFilter != "" && pr.WorkspaceID != wsFilter) || (stateExact != "" && pr.State != stateExact) ||
			(activeOnly && !pr.State.IsActive()) || (branchFilter != "" && pr.Branch != branchFilter) ||
			(len(in.States) > 0 && !slices.Contains(in.States, string(pr.State))) ||
			(searchQuery != "" && !strings.Contains(strings.ToLower(fmt.Sprintf("#%d %s %s %s %s", pr.Number, pr.Title, pr.Body, pr.Branch, pr.ResolvedTransport)), searchQuery)) {
			continue
		}
		if in.Limit > 0 && len(out) >= in.Limit {
			truncated = true
			break
		}
		out = append(out, e.buildPRRecord(ctx, pr, allByID, byProfile, missingParents, false))
	}
	return map[string]any{"prs": out, "total": len(out), "truncated": truncated}, nil
}

func (e *Engine) rpcPrGet(ctx context.Context, raw json.RawMessage, caller *protocol.RpcCaller) (any, error) {
	var in struct {
		prLocatorInput
		IncludeSteps bool `json:"includeSteps,omitempty"`
	}
	resolved, err := e.resolvePRFromRPC(ctx, raw, &in, func() prLocatorInput { return in.prLocatorInput }, caller, PRScopeRead)
	if err != nil {
		return nil, err
	}
	rec := e.toSapPullRequestRecordWithParent(ctx, resolved.PR)
	var steps *sappr.SapPrStepsView
	var planStepCount int
	if in.IncludeSteps {
		view := sappr.BuildPRStepsView(resolved.PR)
		steps = &view
		planStepCount = len(view.Plan)
	} else {
		planStepCount = sappr.CountPRPlanSteps(resolved.PR)
	}
	rec.PlanStepCount = planStepCount
	resp := map[string]any{"pr": rec}
	if planStepCount > 0 {
		resp["planStepCount"] = planStepCount
	}
	if steps != nil {
		resp["steps"] = steps
	}
	return resp, nil
}

func (e *Engine) rpcPrActivity(ctx context.Context, raw json.RawMessage, caller *protocol.RpcCaller) (any, error) {
	var in struct {
		prLocatorInput
		Limit int `json:"limit"`
	}
	resolved, err := e.resolvePRFromRPC(ctx, raw, &in, func() prLocatorInput { return in.prLocatorInput }, caller, PRScopeRead)
	if err != nil {
		return nil, err
	}
	rec := e.toSapPullRequestRecordWithParent(ctx, resolved.PR)
	type activityEntry struct {
		ID        string          `json:"id"`
		Kind      string          `json:"kind"`
		Author    *sapPrActorWire `json:"author,omitempty"`
		Body      string          `json:"body,omitempty"`
		Timestamp string          `json:"timestamp"`
	}
	entries := make([]activityEntry, 0, len(rec.Commits)+len(rec.Comments))
	for _, c := range rec.Commits {
		entries = append(entries, activityEntry{ID: c.OID, Kind: "commit", Author: c.Author, Body: c.Title, Timestamp: c.Timestamp})
	}
	for _, cm := range rec.Comments {
		entries = append(entries, activityEntry{ID: cm.ID, Kind: "comment", Author: cm.Author, Body: cm.Body, Timestamp: cm.CreatedAt})
	}
	comments, commentsTruncated := rec.Comments, false
	if in.Limit > 0 && len(comments) > in.Limit {
		comments, commentsTruncated = comments[:in.Limit], true
	}
	return map[string]any{
		"prId": resolved.PR.ID, "prNumber": resolved.PR.Number, "author": rec.Author, "pr": rec, "pullRequest": rec,
		"commits": rec.Commits, "comments": comments, "commentCount": len(rec.Comments),
		"commentsTruncated": commentsTruncated, "reviewThreads": rec.ReviewThreads, "checks": rec.Checks, "entries": entries,
	}, nil
}

func (e *Engine) rpcPrDiff(ctx context.Context, raw json.RawMessage, caller *protocol.RpcCaller) (any, error) {
	var in struct {
		prLocatorInput
		CommitOID, Commit, Path, Cursor string
		Offset, Limit                   int
	}
	resolved, err := e.resolvePRFromRPC(ctx, raw, &in, func() prLocatorInput { return in.prLocatorInput }, caller, PRScopeRead)
	if err != nil {
		return nil, err
	}
	pr, commitOID, offset := resolved.PR, cmp.Or(strings.TrimSpace(in.CommitOID), strings.TrimSpace(in.Commit)), in.Offset
	if offset <= 0 {
		offset = parseCursorOffset(in.Cursor)
	}
	pathFilter, reqOffset, reqLimit := strings.TrimSpace(in.Path), offset, in.Limit
	if pathFilter != "" {
		reqOffset, reqLimit = 0, 0
	}
	var page *sappr.DiffPage
	if commitOID != "" {
		page, err = e.prMgr.DiffCommit(ctx, pr.ID, commitOID, reqOffset, reqLimit)
	} else {
		page, err = e.prMgr.DiffPR(ctx, pr.ID, reqOffset, reqLimit)
		commitOID = pr.HeadCommitOID
	}
	if err != nil {
		return nil, err
	}
	type diffFileWire struct {
		Path        string `json:"path"`
		OldPath     string `json:"oldPath"`
		NewPath     string `json:"newPath"`
		Status      string `json:"status"`
		Additions   int    `json:"additions"`
		Deletions   int    `json:"deletions"`
		IsBinary    bool   `json:"isBinary"`
		Patch       string `json:"patch,omitempty"`
		DiffUnified string `json:"diffUnified,omitempty"`
	}
	files, unifiedParts, totalAdd, totalDel := make([]diffFileWire, 0, len(page.Files)), make([]string, 0, len(page.Files)), 0, 0
	for _, f := range page.Files {
		if pathFilter != "" && f.Path != pathFilter {
			continue
		}
		files = append(files, diffFileWire{Path: f.Path, OldPath: f.Path, NewPath: f.Path, Status: cmp.Or(f.Status, "modified"), Additions: f.Additions, Deletions: f.Deletions, Patch: f.Unified, DiffUnified: f.Unified})
		totalAdd, totalDel = totalAdd+f.Additions, totalDel+f.Deletions
		if f.Unified != "" {
			unifiedParts = append(unifiedParts, f.Unified)
		}
	}
	totalFiles, hasMore := page.TotalFiles, page.HasMore
	if pathFilter != "" {
		totalFiles, hasMore = len(files), false
	}
	var nextCursor any
	if hasMore {
		nextCursor = strconv.Itoa(offset + len(files))
	}
	patchStr := strings.Join(unifiedParts, "\n")
	return map[string]any{
		"prId": pr.ID, "prNumber": pr.Number, "number": pr.Number, "commitOid": commitOID,
		"patch": patchStr, "unifiedDiff": patchStr, "files": files, "totalFiles": totalFiles,
		"changedFiles": len(files), "additions": totalAdd, "deletions": totalDel,
		"truncated": hasMore, "hasMore": hasMore, "nextCursor": nextCursor,
	}, nil
}

func normalizeDiffFilePath(p string) string {
	p = strings.ReplaceAll(strings.TrimSpace(p), "\\", "/")
	for strings.HasPrefix(p, "./") || strings.HasPrefix(p, "/") {
		p = strings.TrimPrefix(strings.TrimPrefix(p, "./"), "/")
	}
	if strings.HasPrefix(p, "a/") {
		return strings.TrimPrefix(p, "a/")
	}
	return strings.TrimPrefix(p, "b/")
}

func lookupFileSHA(files map[string]string, rawPath string) (string, bool) {
	if len(files) == 0 || rawPath == "" {
		return "", false
	}
	if sha, ok := files[rawPath]; ok {
		return sha, true
	}
	norm := normalizeDiffFilePath(rawPath)
	if norm == "" {
		return "", false
	}
	if sha, ok := files[norm]; ok {
		return sha, true
	}
	var bestKey, bestSHA string
	for k, sha := range files {
		if normalizeDiffFilePath(k) == norm && (bestKey == "" || k < bestKey) {
			bestKey, bestSHA = k, sha
		}
	}
	return bestSHA, bestKey != ""
}

func normalizeDiffFileContent(s string) string {
	if s == "" {
		return ""
	}
	s = strings.ReplaceAll(strings.ReplaceAll(s, "\r\n", "\n"), "\r", "\n")
	if !strings.HasSuffix(s, "\n") {
		s += "\n"
	}
	return s
}

func (e *Engine) rpcPrDiffFileContents(ctx context.Context, raw json.RawMessage, caller *protocol.RpcCaller) (any, error) {
	var in struct {
		prLocatorInput
		CommitOID, Commit, Path, OldPath, NewPath, ChangeType string
	}
	resolved, err := e.resolvePRFromRPC(ctx, raw, &in, func() prLocatorInput { return in.prLocatorInput }, caller, PRScopeRead)
	if err != nil {
		return nil, err
	}
	pr, targetPath := resolved.PR, cmp.Or(strings.TrimSpace(in.Path), strings.TrimSpace(in.NewPath), strings.TrimSpace(in.OldPath))
	if targetPath == "" {
		return nil, sappr.NewDomainError(sappr.ErrCodeInvalidState, "path обязателен для sap.pr.diffFileContents.", nil)
	}
	oldPath, newPath, commitOID := cmp.Or(strings.TrimSpace(in.OldPath), targetPath), cmp.Or(strings.TrimSpace(in.NewPath), targetPath), cmp.Or(strings.TrimSpace(in.CommitOID), strings.TrimSpace(in.Commit))
	var beforeSHA, afterSHA string
	var beforeFound, afterFound bool
	scopeLabel := "PR (все коммиты)"
	if commitOID != "" {
		scopeLabel = fmt.Sprintf("коммите %s", commitOID)
		idx := slices.IndexFunc(pr.Commits, func(c sappr.SapPrCommit) bool { return c.OID == commitOID })
		if idx < 0 {
			return nil, sappr.NewDomainError(sappr.ErrCodeNotFound, fmt.Sprintf("Коммит %s не найден в PR#%d.", commitOID, pr.Number), nil)
		}
		found := &pr.Commits[idx]
		afterSHA, afterFound = lookupFileSHA(found.AfterFiles, newPath)
		beforeSHA, beforeFound = lookupFileSHA(found.BeforeFiles, oldPath)
		if !beforeFound {
			if found.ParentOID != "" {
				if pIdx := slices.IndexFunc(pr.Commits, func(c sappr.SapPrCommit) bool { return c.OID == found.ParentOID }); pIdx >= 0 {
					beforeSHA, beforeFound = lookupFileSHA(pr.Commits[pIdx].AfterFiles, oldPath)
				}
			} else {
				beforeSHA, beforeFound = lookupFileSHA(pr.BaseBaseline, oldPath)
			}
		}
	} else {
		commitOID = pr.HeadCommitOID
		beforeSHA, beforeFound = lookupFileSHA(pr.BaseBaseline, oldPath)
		if head := pr.HeadCommit(); head != nil {
			afterSHA, afterFound = lookupFileSHA(head.AfterFiles, newPath)
		}
	}
	ct := strings.ToLower(strings.TrimSpace(in.ChangeType))
	needBefore := slices.Contains([]string{"deleted", "change", "modified", "rename-pure", "rename-changed"}, ct)
	needAfter := slices.Contains([]string{"new", "added", "change", "modified", "rename-pure", "rename-changed"}, ct)
	if (needBefore && beforeSHA == "") || (needAfter && afterSHA == "") {
		side, p, label := "before", oldPath, "исходной"
		if !needBefore || beforeSHA != "" {
			side, p, label = "after", newPath, "новой"
		}
		return nil, sappr.NewDomainError(sappr.ErrCodeNotFound, fmt.Sprintf("Не найден blob %s версии файла %s в %s PR#%d.", label, p, scopeLabel, pr.Number), map[string]any{"prId": pr.ID, "commitOid": commitOID, "path": p, "side": side})
	}
	if !needBefore && !needAfter && ((!beforeFound && !afterFound) || (beforeSHA == "" && afterSHA == "")) {
		return nil, sappr.NewDomainError(sappr.ErrCodeNotFound, fmt.Sprintf("Содержимое файла %s недоступно в %s PR#%d.", targetPath, scopeLabel, pr.Number), map[string]any{"prId": pr.ID, "commitOid": commitOID, "path": targetPath})
	}
	readDiffBlob := func(sha, side, p, label string) ([]byte, error) {
		if sha == "" {
			return nil, nil
		}
		data, rErr := e.prMgr.ReadBlob(ctx, sha)
		if rErr != nil {
			return nil, sappr.NewDomainError(sappr.ErrCodeBlobNotFound, fmt.Sprintf("Не удалось прочитать %s версию файла %s (sha=%s) в %s PR#%d: %v", label, p, sha, scopeLabel, pr.Number, rErr), map[string]any{"prId": pr.ID, "commitOid": commitOID, "path": p, "sha": sha, "side": side})
		}
		return data, nil
	}
	oldBytes, err := readDiffBlob(beforeSHA, "before", oldPath, "исходную")
	if err != nil {
		return nil, err
	}
	newBytes, err := readDiffBlob(afterSHA, "after", newPath, "новую")
	if err != nil {
		return nil, err
	}
	isBinary := (len(oldBytes) > 0 && !utf8.Valid(oldBytes)) || (len(newBytes) > 0 && !utf8.Valid(newBytes))
	oldContent, newContent := "", ""
	if !isBinary {
		oldContent, newContent = normalizeDiffFileContent(string(oldBytes)), normalizeDiffFileContent(string(newBytes))
	}
	return map[string]any{
		"prId": pr.ID, "commitOid": commitOID, "path": targetPath,
		"oldContents": oldContent, "newContents": newContent, "oldContent": oldContent, "newContent": newContent,
		"beforeContent": oldContent, "afterContent": newContent, "oldHash": beforeSHA, "newHash": afterSHA,
		"binary": isBinary, "isBinary": isBinary, "truncated": false,
	}, nil
}

func (e *Engine) rpcPrRecheck(ctx context.Context, raw json.RawMessage, caller *protocol.RpcCaller) (any, error) {
	var in struct {
		prLocatorInput
		Checks, CheckNames []string
	}
	if err := unmarshalRPCParams(raw, &in); err != nil {
		return nil, err
	}
	resolved, err := e.ResolvePRInScope(ctx, PRScopeRequest{Locator: in.prLocatorInput, Caller: caller, Mode: PRScopeExecute, AllowDifferentCallerThread: true, DeferExecutionBindingToJob: true})
	if err != nil {
		return nil, err
	}
	checks := in.Checks
	if len(checks) == 0 {
		checks = in.CheckNames
	}
	job, err := e.StartPrChecks(resolved.Ctx, resolved.PR.ID, checks)
	if err != nil {
		return nil, err
	}
	rec := e.toSapPullRequestRecordWithParent(ctx, resolved.PR)
	return map[string]any{"jobId": job.ID, "job": job, "checks": rec.Checks, "pr": rec, "pullRequest": rec}, nil
}

func (e *Engine) rpcPrUpdate(ctx context.Context, raw json.RawMessage, caller *protocol.RpcCaller) (any, error) {
	var in struct {
		prLocatorInput
		Title, Body, TransportDescription                       *string
		IsDraft, Draft                                          *bool
		Transport, RequestedTransport, DependsOnPrID, DependsOn nullableString
	}
	resolved, err := e.resolvePRFromRPC(ctx, raw, &in, func() prLocatorInput { return in.prLocatorInput }, caller, PRScopeWrite)
	if err != nil {
		return nil, err
	}
	pickNS := func(a, b nullableString) *string {
		if a.Set {
			return &a.Value
		}
		if b.Set {
			return &b.Value
		}
		return nil
	}
	patch := sappr.UpdatePatch{
		Title: in.Title, Body: in.Body, IsDraft: cmp.Or(in.IsDraft, in.Draft), TransportDescription: in.TransportDescription,
		RequestedTransport: pickNS(in.RequestedTransport, in.Transport), DependsOn: pickNS(in.DependsOn, in.DependsOnPrID),
	}
	updated, err := e.prMgr.Update(ctx, resolved.PR.ID, patch)
	if err != nil {
		return nil, err
	}
	e.emitPrChanged(updated)
	if patch.DependsOn != nil || patch.RequestedTransport != nil {
		_, _ = e.StartPrChecks(resolved.Ctx, updated.ID, nil)
	}
	return e.prWireResp(ctx, updated, nil), nil
}

func (e *Engine) rpcPrComment(ctx context.Context, raw json.RawMessage, caller *protocol.RpcCaller) (any, error) {
	var in struct {
		prLocatorInput
		Body, Path, Side string
		Line             int
	}
	resolved, err := e.resolvePRFromRPC(ctx, raw, &in, func() prLocatorInput { return in.prLocatorInput }, caller, PRScopeWrite)
	if err != nil {
		return nil, err
	}
	pr, actor := resolved.PR, actorFromCaller(caller, "user", "user")
	if strings.TrimSpace(in.Path) != "" && in.Line > 0 {
		thread, err := e.prMgr.CreateReviewThread(ctx, pr.ID, sappr.CreateReviewThreadRequest{
			Path: in.Path, Line: in.Line, Side: normalizeReviewSide(in.Side), CommitOID: pr.HeadCommitOID, Author: actor, Body: in.Body,
		})
		if err != nil {
			return nil, err
		}
		updated := e.reloadAndEmitPR(ctx, pr)
		return e.prWireResp(ctx, updated, map[string]any{"thread": toSapPrReviewThreadWire(*thread, updated.HeadCommitOID)}), nil
	}
	comment, err := e.prMgr.AddComment(ctx, pr.ID, actor, in.Body)
	if err != nil {
		return nil, err
	}
	return e.prWireResp(ctx, e.reloadAndEmitPR(ctx, pr), map[string]any{"comment": toSapPrCommentWire(*comment)}), nil
}

func (e *Engine) rpcPrSubmitReview(ctx context.Context, raw json.RawMessage, caller *protocol.RpcCaller) (any, error) {
	type reviewCommentDraft struct {
		Path, Side, Body string
		Line             int
		Position         *struct {
			Kind, Side       string
			OldLine, NewLine int
		}
	}
	var in struct {
		prLocatorInput
		Verdict, Decision, Body, ExpectedHeadSHA, CommitOID string
		Comments, InlineComments                            []reviewCommentDraft
	}
	resolved, err := e.resolvePRFromRPC(ctx, raw, &in, func() prLocatorInput { return in.prLocatorInput }, caller, PRScopeWrite)
	if err != nil {
		return nil, err
	}
	pr := resolved.PR
	if expectedHead := cmp.Or(strings.TrimSpace(in.ExpectedHeadSHA), strings.TrimSpace(in.CommitOID)); expectedHead != "" && pr.HeadCommitOID != expectedHead {
		return nil, sappr.NewDomainError(sappr.ErrCodeHeadShaMismatch, fmt.Sprintf("В PR#%d появился новый коммит (%s != %s).", pr.Number, pr.HeadCommitOID, expectedHead), map[string]any{"expectedHeadSha": expectedHead, "actualHeadSha": pr.HeadCommitOID})
	}
	rawVerdict := cmp.Or(strings.TrimSpace(in.Verdict), strings.TrimSpace(in.Decision))
	var wireDecision, canonicalVerdict string
	switch strings.ToLower(rawVerdict) {
	case "approve", "approved":
		wireDecision, canonicalVerdict = "approved", "approve"
	case "request_changes", "request-changes", "changes_requested", "changes-requested":
		wireDecision, canonicalVerdict = "changes-requested", "request-changes"
	case "comment", "commented", "":
		wireDecision, canonicalVerdict = "review-required", "comment"
	default:
		return nil, sappr.NewDomainError(sappr.ErrCodeInvalidState, fmt.Sprintf("Неизвестное решение ревью: %q (ожидается approve, request-changes или comment).", rawVerdict), nil)
	}
	allDrafts := append(slices.Clone(in.Comments), in.InlineComments...)
	type inlineKey struct {
		path, side, body string
		line             int
	}
	seenInline, actor := make(map[inlineKey]struct{}, len(allDrafts)), actorFromCaller(caller, "user", "user")
	createdThreads, inlineComments := make([]sapPrReviewThreadWire, 0, len(allDrafts)), make([]sapPrReviewInlineCommentWire, 0, len(allDrafts))
	for _, ic := range allDrafts {
		line, side := ic.Line, ic.Side
		if ic.Position != nil {
			side = cmp.Or(side, ic.Position.Side)
			if line <= 0 && ic.Position.NewLine > 0 {
				line, side = ic.Position.NewLine, cmp.Or(side, "right")
			} else if line <= 0 && ic.Position.OldLine > 0 {
				line, side = ic.Position.OldLine, cmp.Or(side, "left")
			}
		}
		trimmedPath, trimmedBody, normSide := strings.TrimSpace(ic.Path), strings.TrimSpace(ic.Body), normalizeReviewSide(side)
		key := inlineKey{path: trimmedPath, line: line, side: normSide, body: trimmedBody}
		if _, dup := seenInline[key]; dup || trimmedPath == "" || line <= 0 || trimmedBody == "" {
			continue
		}
		seenInline[key] = struct{}{}
		th, tErr := e.prMgr.CreateReviewThread(ctx, pr.ID, sappr.CreateReviewThreadRequest{
			Path: trimmedPath, Line: line, Side: normSide, CommitOID: pr.HeadCommitOID, Author: actor, Body: trimmedBody,
		})
		if tErr != nil {
			return nil, tErr
		}
		if th != nil {
			thWire, commentBody := toSapPrReviewThreadWire(*th, pr.HeadCommitOID), trimmedBody
			if len(th.Comments) > 0 && strings.TrimSpace(th.Comments[0].Body) != "" {
				commentBody = th.Comments[0].Body
			}
			createdThreads = append(createdThreads, thWire)
			inlineComments = append(inlineComments, sapPrReviewInlineCommentWire{ThreadID: thWire.ID, Path: thWire.Path, Line: thWire.Line, Side: thWire.Side, Body: commentBody})
		}
	}
	trimmedBody := strings.TrimSpace(in.Body)
	updated, reviewComment, err := e.prMgr.SetReviewDecision(ctx, pr.ID, wireDecision, actor, trimmedBody)
	if err != nil {
		return nil, err
	}
	e.emitPrChanged(updated)
	reviewID, reviewCreatedAt := "", updated.UpdatedAt
	if reviewComment != nil {
		reviewID, reviewCreatedAt = strings.TrimSpace(reviewComment.ID), cmp.Or(strings.TrimSpace(reviewComment.CreatedAt), reviewCreatedAt)
	}
	reviewID = cmp.Or(reviewID, "rev-"+uuid.NewString())
	threadID, repo := strings.TrimSpace(updated.OwnerThreadID), sapPrRepositoryForProfile(updated.ProfileID)
	reviewWire := map[string]any{"id": reviewID, "verdict": canonicalVerdict, "decision": wireDecision, "body": trimmedBody, "author": toSapPrActorWire(&actor), "createdAt": reviewCreatedAt, "commitOid": updated.HeadCommitOID, "headCommitOid": updated.HeadCommitOID}
	agentSignal := map[string]any{"kind": "sap_pr_review", "repository": repo, "profileId": updated.ProfileID, "workspaceId": updated.WorkspaceID, "prId": updated.ID, "prNumber": updated.Number, "decision": wireDecision, "verdict": canonicalVerdict, "summary": trimmedBody, "inlineCount": len(createdThreads)}
	setIfNonEmpty(agentSignal, "threadId", threadID)
	if e.notifier != nil {
		ev := map[string]any{"repository": repo, "profileId": updated.ProfileID, "workspaceId": updated.WorkspaceID, "prId": updated.ID, "prNumber": updated.Number, "decision": wireDecision, "verdict": canonicalVerdict, "review": reviewWire, "inlineComments": inlineComments, "threads": createdThreads, "agentSignal": agentSignal}
		setIfNonEmpty(ev, "ownerThreadId", threadID)
		_ = e.notifier.UIEvent("sap.pr.reviewSubmitted", ev)
	}
	return e.prWireResp(ctx, updated, map[string]any{"reviewDecision": wireDecision, "review": reviewWire, "inlineComments": inlineComments, "threads": createdThreads, "agentSignal": agentSignal}), nil
}

func (e *Engine) rpcPrReplyThread(ctx context.Context, raw json.RawMessage, caller *protocol.RpcCaller) (any, error) {
	var in struct {
		prLocatorInput
		ThreadID, Body string
		Resolve        bool
	}
	resolved, err := e.resolvePRFromRPC(ctx, raw, &in, func() prLocatorInput { return in.prLocatorInput }, caller, PRScopeWrite)
	if err != nil {
		return nil, err
	}
	pr, actor := resolved.PR, actorFromCaller(caller, "user", "user")
	thread, err := e.prMgr.ReplyReviewThread(ctx, pr.ID, in.ThreadID, actor, in.Body)
	if err != nil {
		return nil, err
	}
	if in.Resolve {
		if rt, rErr := e.prMgr.ResolveReviewThread(ctx, pr.ID, in.ThreadID, true, actor); rErr == nil && rt != nil {
			thread = rt
		}
	}
	updated := e.reloadAndEmitPR(ctx, pr)
	return e.prWireResp(ctx, updated, map[string]any{"thread": toSapPrReviewThreadWire(*thread, updated.HeadCommitOID)}), nil
}

func (e *Engine) rpcPrResolveThread(ctx context.Context, raw json.RawMessage, caller *protocol.RpcCaller) (any, error) {
	var in struct {
		prLocatorInput
		ThreadID string
		Resolved bool
	}
	resolved, err := e.resolvePRFromRPC(ctx, raw, &in, func() prLocatorInput { return in.prLocatorInput }, caller, PRScopeWrite)
	if err != nil {
		return nil, err
	}
	thread, err := e.prMgr.ResolveReviewThread(ctx, resolved.PR.ID, in.ThreadID, in.Resolved, actorFromCaller(caller, "user", "user"))
	if err != nil {
		return nil, err
	}
	updated := e.reloadAndEmitPR(ctx, resolved.PR)
	return e.prWireResp(ctx, updated, map[string]any{"thread": toSapPrReviewThreadWire(*thread, updated.HeadCommitOID)}), nil
}

func (e *Engine) emitPrChangedWithActor(pr *sappr.SapPullRequest, actorKind string) {
	if pr == nil || e.notifier == nil {
		return
	}
	payload := map[string]any{
		"repository": sapPrRepositoryForProfile(pr.ProfileID), "profileId": pr.ProfileID, "workspaceId": pr.WorkspaceID,
		"prId": pr.ID, "prNumber": pr.Number, "state": string(pr.State), "pr": e.toSapPullRequestRecordWithParent(e.serverBackgroundContext(), pr),
	}
	setIfNonEmpty(payload, "actorKind", strings.TrimSpace(actorKind))
	_ = e.notifier.UIEvent("sap.pr.changed", payload)
}

func (e *Engine) rpcPrClose(ctx context.Context, raw json.RawMessage, caller *protocol.RpcCaller) (any, error) {
	var in struct {
		prLocatorInput
		Reason string `json:"reason"`
	}
	resolved, err := e.resolvePRFromRPC(ctx, raw, &in, func() prLocatorInput { return in.prLocatorInput }, caller, PRScopeWrite)
	if err != nil {
		return nil, err
	}
	updated, err := e.closePRWithReason(ctx, resolved.PR.ID, actorFromCaller(caller, "user", "user"), in.Reason, false)
	if err != nil {
		return nil, err
	}
	return e.prWireResp(ctx, updated, nil), nil
}

func (e *Engine) startOrResumePrMerge(ctx context.Context, raw json.RawMessage, caller *protocol.RpcCaller, resume bool) (any, error) {
	action := "sap.pr.merge"
	if resume {
		action = "sap.pr.resumeMerge"
	}
	if err := requireHumanSurface(caller, action); err != nil {
		return nil, err
	}
	var in struct {
		prLocatorInput
		ExpectedHeadSHA, ExpectedHeadCommitOID, HeadCommitOID, Transport string
	}
	if err := unmarshalRPCParams(raw, &in); err != nil {
		return nil, err
	}
	resolved, err := e.ResolvePRInScope(ctx, PRScopeRequest{Locator: in.prLocatorInput, Caller: caller, Mode: PRScopeExecute, RequireCallerContext: resume, AllowDifferentCallerThread: !resume, DeferExecutionBindingToJob: !resume})
	if err != nil {
		return nil, err
	}
	pr := resolved.PR
	if expectedHead := cmp.Or(strings.TrimSpace(in.ExpectedHeadSHA), strings.TrimSpace(in.ExpectedHeadCommitOID), strings.TrimSpace(in.HeadCommitOID)); expectedHead != "" && pr.HeadCommitOID != expectedHead {
		if resume {
			return nil, sappr.NewDomainError(sappr.ErrCodeHeadShaMismatch, fmt.Sprintf("В PR#%d изменился HEAD (%s != %s).", pr.Number, pr.HeadCommitOID, expectedHead), nil)
		}
		return nil, sappr.NewDomainError(sappr.ErrCodeHeadShaMismatch, fmt.Sprintf("В PR#%d появился новый коммит (%s != %s). Обновите diff перед публикацией.", pr.Number, pr.HeadCommitOID, expectedHead), map[string]any{"expectedHeadSha": expectedHead, "actualHeadSha": pr.HeadCommitOID})
	}
	if !resume && (pr.State == sappr.StateMerging || pr.State == sappr.StateReconciling) {
		return nil, sappr.NewDomainError(sappr.ErrCodeMergeInProgress, fmt.Sprintf("Для PR#%d уже выполняется публикация или сверка состояния.", pr.Number), nil)
	}
	req := sappr.MergeStartRequest{
		PrID: pr.ID, ExpectedHeadSha: pr.HeadCommitOID, TransportOverride: strings.TrimSpace(in.Transport),
		ApprovedBy: actorFromCaller(caller, "user", "user"), CallerThreadID: resolved.LegacyCallerID, GrantTTL: sappr.DefaultGrantTTL,
	}
	var refreshed *sappr.SapPullRequest
	var job *jobs.BackgroundJob
	if resume {
		refreshed, job, err = e.mergeRunner.ResumeMerge(ctx, req)
	} else {
		refreshed, job, err = e.mergeRunner.StartMerge(ctx, req)
	}
	if err != nil {
		return nil, err
	}
	approvalGrantID := ""
	if refreshed != nil && refreshed.ApprovalGrant != nil {
		approvalGrantID = refreshed.ApprovalGrant.ID
	}
	return e.prWireResp(ctx, refreshed, map[string]any{"jobId": job.ID, "job": job, "approvalGrantId": approvalGrantID}), nil
}

func (e *Engine) rpcPrMerge(ctx context.Context, raw json.RawMessage, caller *protocol.RpcCaller) (any, error) {
	return e.startOrResumePrMerge(ctx, raw, caller, false)
}
func (e *Engine) rpcPrResumeMerge(ctx context.Context, raw json.RawMessage, caller *protocol.RpcCaller) (any, error) {
	return e.startOrResumePrMerge(ctx, raw, caller, true)
}

func (e *Engine) resolveHumanExecPR(ctx context.Context, raw json.RawMessage, caller *protocol.RpcCaller, action string) (*ResolvedPRScope, error) {
	if err := requireHumanSurface(caller, action); err != nil {
		return nil, err
	}
	var loc prLocatorInput
	if err := unmarshalRPCParams(raw, &loc); err != nil {
		return nil, err
	}
	return e.ResolvePRInScope(ctx, PRScopeRequest{Locator: loc, Caller: caller, Mode: PRScopeExecute, RequireCallerContext: true})
}

func (e *Engine) rpcPrReconcile(ctx context.Context, raw json.RawMessage, caller *protocol.RpcCaller) (any, error) {
	resolved, err := e.resolveHumanExecPR(ctx, raw, caller, "sap.pr.reconcile")
	if err != nil {
		return nil, err
	}
	refreshed, job, err := e.mergeRunner.StartReconcile(resolved.Ctx, resolved.PR.ID, "manual_rpc", actorFromCaller(caller, "user", "user"), 0, 0)
	if err != nil {
		return nil, err
	}
	return e.prWireResp(ctx, refreshed, map[string]any{"jobId": job.ID, "job": job}), nil
}

func (e *Engine) rpcPrAcceptSapState(ctx context.Context, raw json.RawMessage, caller *protocol.RpcCaller) (any, error) {
	resolved, err := e.resolveHumanExecPR(ctx, raw, caller, "sap.pr.acceptSapState")
	if err != nil {
		return nil, err
	}
	updated, err := e.mergeRunner.AcceptSapState(resolved.Ctx, resolved.PR.ID, actorFromCaller(caller, "user", "user"))
	if err != nil {
		return nil, err
	}
	return e.prWireResp(ctx, updated, nil), nil
}

func (e *Engine) rpcPrSyncBaseline(ctx context.Context, raw json.RawMessage, caller *protocol.RpcCaller) (any, error) {
	var loc prLocatorInput
	if err := unmarshalRPCParams(raw, &loc); err != nil {
		return nil, err
	}
	resolved, err := e.ResolvePRInScope(ctx, PRScopeRequest{Locator: loc, Caller: caller, Mode: PRScopeExecute, RequireProfile: true, RequireCallerContext: true})
	if err != nil {
		return nil, err
	}
	pr := resolved.PR
	if pr.State.IsTerminal() || pr.State == sappr.StateMerging || pr.State == sappr.StateReconciling || pr.State == sappr.StateCheckpointPending {
		return nil, sappr.NewDomainError(sappr.ErrCodeInvalidState, fmt.Sprintf("Нельзя синхронизировать baseline для PR#%d в состоянии %q.", pr.Number, pr.State), map[string]any{"prId": pr.ID, "state": pr.State})
	}
	scope, rc, syncCtx := resolved.Scope, resolved.Context, resolved.Ctx
	opCtx, ownTransports, steps := rc.toOperationsContext(), e.ownTransportsForPR(ctx, pr, rc), e.extractPRStepsWithBlobs(ctx, pr)

	checkedStatus, transportTextCache := map[string]bool{}, map[string]string{}
	var lockConflicts []map[string]any
	for _, st := range steps {
		ts := parseTypedStep(st)
		if isNonObjectPreflightStep(ts.opName, st) || strings.EqualFold(st.ExpectedETag, "new") {
			continue
		}
		checkKey := st.ObjectKey
		if ts.method != "" {
			checkKey += "|METH:" + ts.method
		}
		if checkedStatus[checkKey] {
			continue
		}
		checkedStatus[checkKey] = true
		_, lockInfo, _, sErr := e.checkStepStatusAndLock(ctx, opCtx, rc, pr, st, ts, ownTransports, transportTextCache, st.ObjectType, false)
		if sErr != nil {
			return nil, fmt.Errorf("Не удалось проверить блокировки объекта %s в SAP: %s", st.ObjectKey, formatReadableSapError(sErr))
		}
		if lockInfo.Foreign {
			lockConflicts = append(lockConflicts, foreignLockConflictEntry(st, lockInfo))
		}
	}
	if len(lockConflicts) > 0 {
		return nil, sappr.BuildLockedObjectsDomainError(lockConflicts)
	}

	newStepETags, etagCache, syncedSet := map[string]string{}, map[string]string{}, map[string]struct{}{}
	var baselineUpdates []sappr.StepWriteResult
	updatedSteps := 0
	for _, st := range steps {
		ts := parseTypedStep(st)
		if isNonObjectPreflightStep(ts.opName, st) || strings.EqualFold(st.ExpectedETag, "new") || ts.method != "" || (ts.isPart && ts.normPath == "") {
			continue
		}
		cacheKey := st.ObjectKey
		if ts.isPart {
			cacheKey = st.ObjectKey + "#part:" + ts.part
		}
		currentETag, cached := etagCache[cacheKey]
		if !cached {
			var extraCalls int
			var rErr error
			if currentETag, extraCalls, rErr = e.readStepCurrentETag(ctx, opCtx, st); rErr != nil {
				return nil, fmt.Errorf("Не удалось прочитать актуальный ETag объекта %s из SAP: %s", st.ObjectKey, formatReadableSapError(rErr))
			}
			if extraCalls == 0 {
				continue
			}
			if strings.TrimSpace(currentETag) == "" {
				return nil, fmt.Errorf("SAP не вернул актуальный ETag для объекта %s.", st.ObjectKey)
			}
			etagCache[cacheKey] = currentETag
		}
		if ts.normPath != "" {
			newStepETags[ts.normPath] = currentETag
		}
		if !ts.isPart && st.ObjectKey != "" {
			newStepETags[st.ObjectKey] = currentETag
			baselineUpdates = append(baselineUpdates, sappr.StepWriteResult{StepIndex: st.Index, ObjectKey: st.ObjectKey, Path: ts.normPath, ActualETag: currentETag})
		}
		if key := cmp.Or(st.ObjectKey, ts.normPath); key != "" {
			syncedSet[key] = struct{}{}
		}
		if !strings.EqualFold(st.ExpectedETag, currentETag) {
			updatedSteps++
		}
	}
	syncedObjects := slices.Sorted(maps.Keys(syncedSet))
	if syncedObjects == nil {
		syncedObjects = []string{}
	}
	if _, sErr := e.ResolvePRInScope(syncCtx, PRScopeRequest{PR: pr, Mode: PRScopeExecute, RequireCallerContext: true}); sErr != nil {
		return nil, sErr
	}
	updated, err := e.prMgr.SyncBaseline(ctx, pr.ID, newStepETags)
	if err != nil {
		return nil, err
	}
	blocked := sappr.ActiveRecoveryBlock(updated) != nil
	if blocked {
		syncedObjects, updatedSteps = []string{}, 0
	} else if len(baselineUpdates) > 0 && strings.TrimSpace(updated.WorkspaceID) != "" {
		if err := e.updateBindingBaselineETags(syncCtx, scope, baselineUpdates); err != nil {
			return nil, err
		}
	}
	e.emitPrChanged(updated)
	checksJobID := ""
	if !blocked {
		if job, jErr := e.StartPrChecks(syncCtx, updated.ID, nil); jErr == nil && job != nil {
			checksJobID = job.ID
		}
	}
	return e.prWireResp(ctx, updated, map[string]any{"syncedObjects": syncedObjects, "updatedSteps": updatedSteps, "checksJobId": checksJobID}), nil
}
